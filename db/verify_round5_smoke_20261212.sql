-- =====================================================================
--  round5 退款原子函数：冒烟调用 + 并发回归脚本
--  日期：2026-12-12
--  说明：
--    · plpgsql 建函数时只校验语法，SQL 里的列名/类型到第一次调用才校验，
--      所以部署完函数、部署 Edge 之前，必须先跑本文件 A 段冒烟。
--    · A 段整体包在事务里并 rollback，不产生任何真实售后单。
--    · B 段是只读的负向校验（函数在写库前就返回），同样不产生数据。
--    · C/D 段是并发回归步骤，需两个 SQL Editor 标签页，建议在测试库做。
-- =====================================================================


-- ---------------------------------------------------------------------
-- A. 正向冒烟：create + update 各调一次，验证列名/类型/net_amount 重算
--    预期：两条 NOTICE 都是 "ok": true；最后 rollback。
-- ---------------------------------------------------------------------
begin;
do $do$
declare
  v_payload jsonb;
  v_res     jsonb;
  v_id      text;
  v_up      jsonb;
begin
  -- 用一条真实售后单行做模板，保证所有 NOT NULL 列都带合法值
  select (to_jsonb(t) - 'id' - 'created_at' - 'updated_at')
         || jsonb_build_object(
              'aftersale_no',    'SMOKE' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS'),
              'source_order_id', null,
              'source_order_no', null,
              'return_items',    '[]'::jsonb,
              'exchange_items',  '[]'::jsonb,
              'refund_amount',   0,
              'add_amount',      12.5,
              'net_amount',      0,       -- 故意传错，验证服务端重算
              'remark',          '冒烟测试-事务回滚',
              'status',          'pending_review')
    into v_payload
    from public.aftersale_orders t limit 1;

  -- 表为空时的兜底 payload
  if v_payload is null then
    select jsonb_build_object(
        'aftersale_no',    'SMOKE' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS'),
        'customer_id',     (select id::text from public.customers limit 1),
        'aftersale_type',  'return',
        'return_items',    '[]'::jsonb,
        'exchange_items',  '[]'::jsonb,
        'refund_amount',   0,
        'add_amount',      12.5,
        'net_amount',      0,
        'remark',          '冒烟测试-事务回滚',
        'status',          'pending_review',
        'created_by',      (select user_id::text from public.staff_roles where user_id is not null limit 1),
        'creator_name',    '冒烟')
      into v_payload;
  end if;

  v_res := public.create_aftersale_with_guard(v_payload, '[]'::jsonb);
  raise notice 'CREATE => %', v_res;
  if v_res ->> 'ok' <> 'true' then
    raise exception '冒烟失败(create)：%', coalesce(v_res ->> 'reason', '未知原因');
  end if;
  if (v_res #>> '{result,net_amount}')::numeric <> 12.5 then
    raise exception 'create 未按 add-refund 重算 net_amount：%', v_res #>> '{result,net_amount}';
  end if;

  v_id := v_res #>> '{result,id}';
  v_up := jsonb_build_object(
      'aftersale_type', v_payload ->> 'aftersale_type',
      'return_items',   '[]'::jsonb,
      'exchange_items', '[]'::jsonb,
      'refund_amount',  0,
      'add_amount',     20,
      'net_amount',     0,
      'remark',         '冒烟-更新');
  v_res := public.update_aftersale_with_guard(v_id, v_up, '[]'::jsonb);
  raise notice 'UPDATE => %', v_res;
  if v_res ->> 'ok' <> 'true' then
    raise exception '冒烟失败(update)：%', coalesce(v_res ->> 'reason', '未知原因');
  end if;
  if (v_res #>> '{result,net_amount}')::numeric <> 20 then
    raise exception 'update 未重算 net_amount（USING 可能仍传了 p_payload）';
  end if;
end $do$;
rollback;

-- 确认没留下脏数据（应为 0 行）
-- select count(*) from public.aftersale_orders where remark like '冒烟%';


-- ---------------------------------------------------------------------
-- B. 负向冒烟：拿一笔真实原单申请天价退款
--    预期 ok=false、reason 含「退款金额超出上限」，且不写库。
--    如果返回「退款必须至少选择一件退回商品」，说明明细字段名与线上不一致，
--    需按真实 return_items 结构（item_amount / quantity）核对前端传参。
-- ---------------------------------------------------------------------
select public.create_aftersale_with_guard(
  jsonb_build_object(
    'aftersale_no',    'SMOKE-NEG-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS'),
    'customer_id',     (select id::text from public.customers limit 1),
    'source_order_id', (select id::text from public.orders where is_deleted = false limit 1),
    'aftersale_type',  'return',
    'return_items',    '[{"item_amount":99999999,"quantity":1}]'::jsonb,
    'exchange_items',  '[]'::jsonb,
    'refund_amount',   99999999,
    'add_amount',      0,
    'net_amount',      0,
    'status',          'pending_review',
    'remark',          '冒烟-负向'),
  '[{"item_amount":99999999,"quantity":1}]'::jsonb
) as neg_result;


-- ---------------------------------------------------------------------
-- C. 并发回归（两个 SQL Editor 标签页，测试库执行）
--    前置：造一笔 total_amount=1000、is_deleted=false 的订单，
--          记为 <OID>；取一个真实客户 id 记为 <CID>。
--    退款单 payload 两个标签页除 aftersale_no 外完全一致：
--      {"aftersale_no":"CONC-A","customer_id":"<CID>",
--       "source_order_id":"<OID>","aftersale_type":"return",
--       "return_items":[{"item_amount":1000,"quantity":1}],
--       "exchange_items":[],"refund_amount":1000,"add_amount":0,
--       "net_amount":0,"status":"pending_review","remark":"并发回归"}
--
--  标签页 1（先执行，占住 orders 行锁 10 秒）：
--    begin;
--    select public.create_aftersale_with_guard('<上面的 payload>'::jsonb,
--           '[{"item_amount":1000,"quantity":1}]'::jsonb);
--    select pg_sleep(10);
--    commit;
--
--  标签页 2（立刻执行，aftersale_no 改 CONC-B）：
--    select public.create_aftersale_with_guard('<同样 payload，单号改 CONC-B>'::jsonb,
--           '[{"item_amount":1000,"quantity":1}]'::jsonb);
--
--  预期：页 2 被阻塞到页 1 commit 才返回，且 ok=false、cap=0，
--        reason 为「已退 ¥1000.00，本次最多可退 ¥0.00」。
--        最终 select sum(refund_amount) from aftersale_orders
--        where source_order_id='<OID>' and status<>'rejected' 应恰好 = 1000。
-- ---------------------------------------------------------------------

-- D. 其余回归点
--  1) 已审核通过的单据再审核：Edge 的 aftersale_audit 加了 .eq('status','pending_review')
--     乐观锁，应返回 409「仅待审核的售后单可审核」。否则驳回会释放占用额度。
--  2) 更新售后单把退款额改到超额：update_aftersale_with_guard 应返回 ok=false 并提示上限。
--  3) 用 anon key 直调两个函数（PostgREST /functions/v1 或 /rpc/）：
--     应报权限不足，因为已 revoke public/anon/authenticated、只 grant service_role。
--  4) net_amount 恒等于 add_amount - refund_amount，客户端传的 net_amount 被覆盖。
-- =====================================================================
