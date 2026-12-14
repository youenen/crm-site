-- =====================================================================
--  退款并发原子校验（根治 TOCTOU）
--  日期：2026-12-12（v2：修复首轮编译报错）
--  背景：
--    Edge 的 refundGuard 是「先 SELECT 算已退 → 再 INSERT 售后单」两步，
--    两个并发请求可能都读到 already=0、都通过校验、都写入，导致同一原单
--    累计退款超过实付。Edge 层（PostgREST）做不到原子 CAS，必须在数据库
--    函数里用 SELECT ... FOR UPDATE 锁住原订单行，把「查 + 校验 + 写」放进
--    同一个事务，让并发退款串行化。
--
--  设计要点：
--    · 两个函数：create_aftersale_with_guard / update_aftersale_with_guard
--    · 入参用 jsonb；落库前先 jsonb_populate_record 成表行类型，由列类型
--      完成 text→bigint/uuid 等转换，避免 INSERT...SELECT 的隐式转换坑；
--      INSERT 用显式业务列清单，不碰 id/created_at 等 GENERATED 系统列。
--    · id 用 %L 动态 SQL 兼容 bigint/uuid 两种线上形态。
--    · SECURITY DEFINER + SET search_path=public,pg_temp；只授权 service_role，
--      撤销 public/anon/authenticated 的执行权 —— 前端拿 anon key 也调不到。
--    · 校验不通过不抛异常，而是返回 { ok:false, reason }，Edge 据此回 400，
--      保留「最多可退 ¥X」的友好提示；DB 底层错误才由 Edge 收敛。
--    · 已退金额口径与 Edge 一致：status <> 'rejected' 都算占用；
--      更新时排除自身 id。
--    · 信任边界：created_by / creator_name 由 Edge（已鉴权）传入，函数不再
--      复核调用者身份；因此必须确保 service_role key 只留在服务端，切勿下发前端。
--
--  v2 修复（对应线上报错 42601: "v_payload" is not a known variable）：
--    1) 两个函数都补上 `v_payload jsonb` 声明并在 begin 处初始化为 p_payload；
--       update 的 USING 改为传 v_payload，让服务端重算的 net_amount 真正生效。
--    2) EXECUTE 不会设置 FOUND（plpgsql 的已知行为），原 `if not found` 会
--       永远判空 → 改为「多取一个命中标记 v_hit」/「判主键 v_cur.id is null」。
--    3) INSERT 改走 jsonb_populate_record + values(v_row.xxx)，字段类型由表定义
--       保证；jsonb_array_elements 用 `as e(item)` 显式列名。
--
--  执行前请确认 aftersale_orders 有列：id, source_order_id, refund_amount,
--  status, created_at（0.2 诊断 SQL 可复核）；本脚本幂等，可重复执行。
--  注意：plpgsql 建函数时只校验语法，不校验 SQL 里的列是否存在——列名/类型
--  不匹配要到第一次调用函数时才报错，务必按末尾回归步骤在测试库跑一遍。
-- =====================================================================


-- ---------------------------------------------------------------------
--  0. 前置诊断（可选）：跑一下看列是否齐全
-- ---------------------------------------------------------------------
-- select column_name, data_type from information_schema.columns
-- where table_schema='public' and table_name='aftersale_orders'
--   and column_name in ('id','source_order_id','refund_amount','status','created_at');


-- ---------------------------------------------------------------------
--  1. 新建售后单（原子）
--     入参：p_payload 为整条售后单字段的 jsonb；p_return_items 为退货明细数组
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_aftersale_with_guard(
  p_payload      jsonb,
  p_return_items jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
declare
  v_row       public.aftersale_orders%rowtype;
  v_payload   jsonb;
  v_items_arr jsonb;
  v_source    text;
  v_paid      numeric := 0;
  v_already   numeric := 0;
  v_items     numeric := 0;
  v_cap       numeric := 0;
  v_req       numeric := 0;
  v_add       numeric := 0;
  v_hit       int;
begin
  v_payload   := p_payload;
  v_source    := nullif(v_payload ->> 'source_order_id', '');
  v_req       := coalesce((v_payload ->> 'refund_amount')::numeric, 0);
  v_add       := coalesce((v_payload ->> 'add_amount')::numeric, 0);
  v_items_arr := case
                   when jsonb_typeof(coalesce(p_return_items, '[]'::jsonb)) = 'array'
                     then coalesce(p_return_items, '[]'::jsonb)
                   else '[]'::jsonb
                 end;

  -- 有原单：锁住原订单行，串行化同一订单上的所有退款写入。
  -- 动态 SQL + %L，让 id 按 orders.id 的真实类型解析（bigint / uuid 均可）。
  if v_source is not null then
    execute format(
      'select coalesce(total_amount, 0), 1 from public.orders
        where id = %L and is_deleted = false for update',
      v_source) into v_paid, v_hit;
    -- EXECUTE 不设置 FOUND，用命中标记判断
    if v_hit is null then
      return jsonb_build_object('ok', false,
        'reason', '原销售订单不存在或已删除');
    end if;

    execute format(
      'select coalesce(sum(refund_amount), 0) from public.aftersale_orders
        where source_order_id = %L and status <> %L',
      v_source, 'rejected') into v_already;

    select coalesce(sum(
             coalesce((e.item ->> 'item_amount')::numeric, 0)
             * coalesce((e.item ->> 'quantity')::numeric, 1)
           ), 0) into v_items
      from jsonb_array_elements(v_items_arr) as e(item);

    if v_req > 0 and v_items <= 0 then
      return jsonb_build_object('ok', false,
        'reason', '退款必须至少选择一件退回商品，且明细金额大于 0');
    end if;

    v_cap := round(least(greatest(v_paid - v_already, 0),
                         case when v_items > 0 then v_items else 0 end), 2);

    if v_req > v_cap + 0.05 then
      return jsonb_build_object(
        'ok', false,
        'reason', format(
          '退款金额超出上限：原单实付 ¥%s，已退 ¥%s，本次最多可退 ¥%s',
          to_char(v_paid, 'FM999999990.00'),
          to_char(v_already, 'FM999999990.00'),
          to_char(v_cap, 'FM999999990.00')),
        'paid', v_paid, 'already', v_already, 'cap', v_cap);
    end if;

  -- 无原单：不允许退款
  else
    if v_req > 0 then
      return jsonb_build_object('ok', false,
        'reason', '无关联订单的售后不能退款');
    end if;
  end if;

  -- 服务端重算净额，覆盖客户端传值（不信任前端 net_amount）
  v_payload := jsonb_set(v_payload, '{net_amount}',
                to_jsonb(round((v_add - v_req), 2)));

  -- 先按表行类型解析 jsonb，列类型转换由 PostgreSQL 完成；
  -- 再只写明确的业务列，不碰 id / created_at（可能是 GENERATED ALWAYS）。
  v_row := jsonb_populate_record(null::public.aftersale_orders, v_payload);
  v_row.status        := coalesce(v_row.status, 'pending_review');
  v_row.refund_amount := round(v_req, 2);
  v_row.add_amount    := round(v_add, 2);
  v_row.net_amount    := round(v_add - v_req, 2);

  insert into public.aftersale_orders (
      aftersale_no, customer_id, source_order_id, source_order_no, aftersale_type,
      return_items, exchange_items, refund_amount, add_amount, net_amount,
      remark, status, created_by, creator_name, source_order_staff_id
  ) values (
      v_row.aftersale_no,
      v_row.customer_id,
      v_row.source_order_id,
      v_row.source_order_no,
      v_row.aftersale_type,
      v_row.return_items,
      v_row.exchange_items,
      v_row.refund_amount,
      v_row.add_amount,
      v_row.net_amount,
      v_row.remark,
      v_row.status,
      v_row.created_by,
      v_row.creator_name,
      v_row.source_order_staff_id
  ) returning * into v_row;

  return jsonb_build_object('ok', true, 'result', to_jsonb(v_row),
                            'paid', v_paid, 'already', v_already, 'cap', v_cap);
end;
$fn$;

revoke all on function public.create_aftersale_with_guard(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_aftersale_with_guard(jsonb, jsonb) to service_role;


-- ---------------------------------------------------------------------
--  2. 更新售后单（原子）：先锁自身行，再锁原单，重算时排除自身
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_aftersale_with_guard(
  p_id           text,
  p_payload      jsonb,
  p_return_items jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
declare
  v_cur       public.aftersale_orders%rowtype;
  v_payload   jsonb;
  v_items_arr jsonb;
  v_source    text;
  v_paid      numeric := 0;
  v_already   numeric := 0;
  v_items     numeric := 0;
  v_cap       numeric := 0;
  v_req       numeric := 0;
  v_add       numeric := 0;
  v_hit       int;
begin
  v_payload   := p_payload;
  v_req       := coalesce((v_payload ->> 'refund_amount')::numeric, 0);
  v_add       := coalesce((v_payload ->> 'add_amount')::numeric, 0);
  v_items_arr := case
                   when jsonb_typeof(coalesce(p_return_items, '[]'::jsonb)) = 'array'
                     then coalesce(p_return_items, '[]'::jsonb)
                   else '[]'::jsonb
                 end;

  -- 锁住售后单自身，防止并发改同一条（id 用动态 SQL 兼容 bigint/uuid）
  execute format(
    'select * from public.aftersale_orders where id = %L for update',
    p_id) into v_cur;
  -- 主键不为空即命中；不能用 FOUND（EXECUTE 不设置）
  if v_cur.id is null then
    return jsonb_build_object('ok', false, 'reason', '售后单不存在');
  end if;
  if v_cur.status = 'approved' then
    return jsonb_build_object('ok', false,
      'reason', '已审核通过的售后单不能再改金额，请另建冲销单');
  end if;

  v_source := nullif(v_cur.source_order_id::text, '');

  if v_source is not null then
    execute format(
      'select coalesce(total_amount, 0), 1 from public.orders
        where id = %L and is_deleted = false for update',
      v_source) into v_paid, v_hit;                 -- 锁原单，串行化
    if v_hit is null then
      return jsonb_build_object('ok', false, 'reason', '原销售订单不存在或已删除');
    end if;

    execute format(
      'select coalesce(sum(refund_amount), 0) from public.aftersale_orders
        where source_order_id = %L and status <> %L and id <> %L',
      v_source, 'rejected', p_id) into v_already;  -- 排除自身

    select coalesce(sum(
             coalesce((e.item ->> 'item_amount')::numeric, 0)
             * coalesce((e.item ->> 'quantity')::numeric, 1)
           ), 0) into v_items
      from jsonb_array_elements(v_items_arr) as e(item);

    if v_req > 0 and v_items <= 0 then
      return jsonb_build_object('ok', false,
        'reason', '退款必须至少选择一件退回商品，且明细金额大于 0');
    end if;

    v_cap := round(least(greatest(v_paid - v_already, 0),
                         case when v_items > 0 then v_items else 0 end), 2);

    if v_req > v_cap + 0.05 then
      return jsonb_build_object(
        'ok', false,
        'reason', format(
          '退款金额超出上限：原单实付 ¥%s，已退 ¥%s，本单最多可退 ¥%s',
          to_char(v_paid, 'FM999999990.00'),
          to_char(v_already, 'FM999999990.00'),
          to_char(v_cap, 'FM999999990.00')),
        'paid', v_paid, 'already', v_already, 'cap', v_cap);
    end if;
  else
    if v_req > 0 then
      return jsonb_build_object('ok', false, 'reason', '无关联订单的售后不能退款');
    end if;
  end if;

  -- 服务端重算净额；update 的 USING 传 v_payload（不是 p_payload）
  v_payload := jsonb_set(v_payload, '{net_amount}',
                to_jsonb(round((v_add - v_req), 2)));

  -- 只允许改这些字段，id / source_order_id / status / created_by 不可通过本函数改
  -- 动态 SQL 的 USING 参数从 $1 开始编号（%L 内联的 p_id 不占位）：
  -- $1=v_payload, $2=v_req, $3=v_add
  execute format(
    'update public.aftersale_orders set
       aftersale_type = coalesce($1 ->> ''aftersale_type'', aftersale_type),
       return_items    = coalesce($1 -> ''return_items'', return_items),
       exchange_items  = coalesce($1 -> ''exchange_items'', exchange_items),
       refund_amount   = $2,
       add_amount      = $3,
       net_amount      = coalesce(($1 ->> ''net_amount'')::numeric, net_amount),
       remark          = coalesce($1 ->> ''remark'', remark)
     where id = %L
     returning *',
    p_id) into v_cur using v_payload, round(v_req, 2), round(v_add, 2);

  return jsonb_build_object('ok', true, 'result', to_jsonb(v_cur),
                            'paid', v_paid, 'already', v_already, 'cap', v_cap);
end;
$fn$;

revoke all on function public.update_aftersale_with_guard(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.update_aftersale_with_guard(text, jsonb, jsonb) to service_role;


-- =====================================================================
--  自检（单条查询，SQL Editor 只显示最后一条 SELECT）
-- =====================================================================
select
  (select count(*) from pg_proc p
     where p.proname in ('create_aftersale_with_guard','update_aftersale_with_guard')
       and p.pronamespace = 'public'::regnamespace) as guard_fn_count,
  (select coalesce(string_agg(p.proname || ':' || array_to_string(p.proconfig, ','), ' | '), '')
     from pg_proc p
     where p.proname in ('create_aftersale_with_guard','update_aftersale_with_guard')
       and p.pronamespace = 'public'::regnamespace) as guard_fn_detail,
  (select count(*) from information_schema.role_routine_grants g
     where g.routine_schema = 'public'
       and g.routine_name in ('create_aftersale_with_guard','update_aftersale_with_guard')
       and g.grantee = 'service_role'
       and g.privilege_type = 'EXECUTE') as service_role_grants;

-- 预期：guard_fn_count=2；guard_fn_detail 两条都含 search_path=public, pg_temp；
--       service_role_grants=2。


-- =====================================================================
--  回归验证（在测试库做，不要在生产制造真实退款）
--  0) 先跑一次「冒烟调用」确认列名/类型没问题（plpgsql 建函数时不校验列）：
--     select public.create_aftersale_with_guard(
--       '{"aftersale_no":"TEST001","customer_id":"<真实客户id>","aftersale_type":"return",
--         "refund_amount":0,"add_amount":0,"remark":"冒烟"}'::jsonb, '[]'::jsonb);
--     期望 ok=true；若报 column/type 错误，按线上真实列名/类型调整 INSERT 列清单。
--  1) 建一笔实付 1000 的订单，明细一件 1000。
--  2) 两个会话同时调用 create_aftersale_with_guard，各申请退款 1000：
--     应恰好一笔 ok=true，另一笔 ok=false（提示最多可退 ¥0.00）。
--  3) 第一笔审核通过后，再申请退款 0.01：应被拒。
--  4) 更新售后单把退款额改到超额：应被拒并提示上限。
--  5) 前端用 anon key 直调两个函数：应报权限不足（无 EXECUTE）。
--  6) 验证 net_amount = add_amount - refund_amount，且已审核单不可改。
-- =====================================================================
