-- ============================================================
-- 快捷作废「已完成」订单 —— 一次建函数，以后一行调用
--
-- 为什么需要：
--   界面上把 已完成 的单手动改成 已取消 / 已驳回 时，
--   触发器 handle_order_state_change 会退回积分、扣回 total_spend 和 order_count，
--   但提成快照 fn_orders_audit_commission_snapshot 只在「待审核 / 已驳回」时删
--   commission_items —— 走「已取消」不删，于是单子作废了、业绩还挂在报表里。
--   （ORD20261103225710 就是这么漏的：单已取消，业绩 2,402.24 还在，店长提成多算 9.6 元）
--
-- 这个函数把「备份 → 解结算 → 改状态 → 删快照 → 按单月份重算」一次做完。
--
-- 用法：
--   1) 第 1 步建函数（只需跑一次，可重复跑，幂等）
--   2) 以后作废任何一张已完成单：select public.fn_void_order('单号');
--      要按「退回」归类：select public.fn_void_order('单号', '已驳回');
-- ============================================================


-- ============================================================
-- 第 1 步：建函数（只跑一次）
-- ============================================================
create or replace function public.fn_void_order(
  p_order_no text,
  p_status   text default '已取消'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id        bigint;
  v_status    text;
  v_after     text;
  v_settled   boolean;
  v_date      date;
  v_tbl       text;
  v_old_rows  int := 0;
  v_del_rows  int := 0;
  v_rec_cnt   int := 0;
  v_from      date;
  v_to        date;
  v_recalc    jsonb;
begin
  if p_status not in ('已取消', '已驳回') then
    raise exception '第二个参数只能是 已取消 或 已驳回，收到：%', p_status;
  end if;

  select id, status, coalesce(is_settled, false), order_date
    into v_id, v_status, v_settled, v_date
    from public.orders
   where order_no = p_order_no
     and coalesce(is_deleted, false) = false;

  if v_id is null then
    raise exception '找不到订单 %（不存在或已删除）', p_order_no;
  end if;

  select count(*) into v_old_rows from public.commission_items where order_id = v_id;

  -- ① 备份订单行 + 提成快照（表名带单号；失败只提示，不阻断作废）
  v_tbl := 'bak_void_' || regexp_replace(p_order_no, '[^A-Za-z0-9_]', '_', 'g');
  begin
    execute format('create table if not exists public.%I (like public.orders)', v_tbl);
    execute format(
      'insert into public.%I select o.* from public.orders o
        where o.id = $1 and not exists (select 1 from public.%I)', v_tbl, v_tbl) using v_id;
  exception when others then
    raise notice '订单备份跳过：%', sqlerrm;
  end;

  begin
    execute format('create table if not exists public.%I (like public.commission_items)', v_tbl || '_comm');
    execute format(
      'insert into public.%I select ci.* from public.commission_items ci
        where ci.order_id = $1 and not exists (select 1 from public.%I)',
      v_tbl || '_comm', v_tbl || '_comm') using v_id;
  exception when others then
    raise notice '快照备份跳过：%', sqlerrm;
  end;

  -- ② 解除财务结算（否则 prevent_settled_order_update 拒绝改状态）
  update public.orders set is_settled = false
   where id = v_id and coalesce(is_settled, false) = true;

  -- ③ 改状态（触发器自动退积分 / 扣累计消费 / 扣单数）
  if v_status in ('已完成', '待审核') then
    update public.orders set status = p_status
     where id = v_id and status in ('已完成', '待审核');
  end if;

  -- ④ 兜底删提成快照（走「已取消」触发器不删，这一步是关键）
  delete from public.commission_items where order_id = v_id;
  get diagnostics v_del_rows = row_count;

  -- ⑤ 按这单自身月份重算（不用手填月份）
  v_from := date_trunc('month', v_date)::date;
  v_to   := (date_trunc('month', v_date) + interval '1 month')::date;
  v_recalc := public.recalc_commission_month(v_from, v_to, false);

  -- ⑥ 顺手提示这张单挂着的旧料回收单（只报数，不动数据）
  select count(*) into v_rec_cnt
    from public.gold_recycle_orders
   where linked_order_id = v_id and coalesce(is_deleted, false) = false;

  -- ⑦ 回读改完的真实状态：别再回显 p_status，否则「本来就是已取消」的单会被误读成改成功了
  select status into v_after from public.orders where id = v_id;

  return jsonb_build_object(
    'order_no',          p_order_no,
    'order_date',        v_date,
    'from_status',       v_status,
    'requested_status',  p_status,
    'status_after',      v_after,
    'status_changed',    (v_after is distinct from v_status),
    'is_settled_before', v_settled,
    'comm_rows_before',  v_old_rows,
    'comm_rows_deleted', v_del_rows,
    'recalc',            v_recalc,
    'linked_recycle',    v_rec_cnt
  );
end $$;

comment on function public.fn_void_order(text, text) is
  '作废一张已完成订单：备份 → 解结算 → 改状态 → 删提成快照 → 按单月份重算；仅限 SQL Editor 调用';

-- 仅允许 postgres / service_role 调用，防止前端 RPC 越权作废订单
revoke all on function public.fn_void_order(text, text) from public;
revoke all on function public.fn_void_order(text, text) from anon;
revoke all on function public.fn_void_order(text, text) from authenticated;

-- 期望：建函数成功，两条 revoke 无报错。


-- ============================================================
-- 第 2 步：以后每次作废，只跑这一行（改单号即可）
-- ============================================================
-- select public.fn_void_order('ORD2026121477832');            -- 作废 → 已取消
-- select public.fn_void_order('ORD2026121477832', '已驳回');   -- 作废 → 已驳回（客户退货用这个）

-- 返回示例：
-- {"order_no":"ORD20261103225710","order_date":"2026-09-01","from_status":"已完成",
--  "requested_status":"已取消","status_after":"已取消","status_changed":true,
--  "is_settled_before":false,"comm_rows_before":2,
--  "comm_rows_deleted":2,
--  "recalc":{"from":"2026-09-01","to":"2026-10-01","deleted":47,"inserted":47,
--            "include_settled":false,"skipped_settled":0},
--  "linked_recycle":0}
--
-- 看四个关键值：
--   status_changed         → false 说明这单本来就是这个状态，什么也没干（幂等，不是报错）
--   comm_rows_deleted > 0  → 提成快照确实被清掉了（这是以前手工漏的那步）
--   recalc.inserted        → 重算后该月提成行数
--   linked_recycle > 0     → 这张单上还挂着旧料回收单，用第 4 段核对


-- ============================================================
-- 第 3 步：核对（作废后跑一次）
-- ============================================================
-- select o.order_no, o.order_date, o.status,
--        coalesce(o.is_settled,false) as 已结算,
--        o.total_amount               as 实收,
--        (select count(*) from public.commission_items ci where ci.order_id = o.id) as 剩余快照行
--   from public.orders o
--  where o.order_no = 'ORD2026121477832';
--
-- 期望：status = 已取消 / 已驳回，已结算 = false，剩余快照行 = 0。


-- ============================================================
-- 第 4 步：如果 linked_recycle > 0，顺手看看挂了哪些回收单（只查不删）
-- ============================================================
-- select r.order_no as 回收单号, r.recycle_date as 日期, r.total_weight as 克重,
--        r.total_amount as 回收款, r.pay_method as 付款方式,
--        r.commission_amount as 回收提成, coalesce(r.is_deleted,false) as 已删除
--   from public.gold_recycle_orders r
--  where r.linked_order_id = (select id from public.orders where order_no = 'ORD2026121477832');
--
-- 如果这些回收单也是重复的，软删除后再重算当月：
-- update public.gold_recycle_orders set is_deleted = true
--  where linked_order_id = (select id from public.orders where order_no = 'ORD2026121477832');
-- select public.recalc_commission_month('2026-09-01','2026-10-01',false);


-- ============================================================
-- 撤回（作废错了）
-- ============================================================
-- update public.orders set status = '已完成'
--  where order_no = 'ORD2026121477832' and status in ('已取消','已驳回');
-- 注意：会重新发积分、重新累计消费；提成快照要再重算一次才会回来：
-- select public.recalc_commission_month('2026-09-01','2026-10-01',false);
-- ============================================================
