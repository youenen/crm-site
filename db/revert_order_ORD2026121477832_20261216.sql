-- ============================================================
-- 退回订单 ORD2026121477832（订单日期 2026-09-11，原价 15733.60 / 实收 3234.60 / 随单回收 129.00）
--
-- 两种口径，本脚本默认走第 1 种，需要第 2 种时按注释改一行：
--   ① 退回修改（默认）：状态改「已驳回」，顾问在订单管理里改完重新提交审核。
--   ② 整单作废（客户退货）：状态改「已取消」，不再重做。
--
-- 为什么要退回，而不是改成「草稿」：
--   1) handle_order_state_change 只在 NEW.status ∈ (已驳回, 已取消) 时回滚
--      客户积分 / 累计消费 / 订单数，改「草稿」这三项不回滚，账会歪。
--   2) fn_orders_audit_commission_snapshot 只在 (待审核, 已驳回) 时删提成快照；
--      走「已取消」它不删 —— 所以本脚本第 ⑤ 步统一再删一次兜底。
--
-- 执行位置：Supabase → SQL Editor，整段执行（事务内，任一步报错整体回滚）
-- 执行人：超级管理员
-- ============================================================

begin;

-- ① 前置校验：单据必须存在、且不是已完成/待审核之外的状态 ----------
do $$
declare v_id bigint; v_status text; v_settled boolean;
begin
  select id, status, coalesce(is_settled,false)
    into v_id, v_status, v_settled
    from public.orders
   where order_no = 'ORD2026121477832'
     and coalesce(is_deleted,false) = false;

  if v_id is null then
    raise exception '找不到订单 ORD2026121477832（不存在或已删除）';
  end if;
  if v_status not in ('已完成','待审核') then
    raise exception '该单当前状态是「%」，本脚本只处理「已完成 / 待审核」，已中止', v_status;
  end if;
  if v_settled then
    raise notice '提示：该单已财务结算，第 ④ 步会先解除结算再退回';
  end if;
end $$;

-- ② 改前快照（先看清楚将要被回滚的是哪些数字） --------------------
select id, order_no, order_date, status, is_settled,
       total_amount, points_deducted, points_discount_amount,
       trade_in_amount, customer_id, staff_user_id
  from public.orders
 where order_no = 'ORD2026121477832';

select staff_user_id, product_name, category,
       item_amount, commission_rate, commission_amount
  from public.commission_items
 where order_no = 'ORD2026121477832'
 order by staff_user_id, product_name;

select c.id, c.name, c.total_spend, c.order_count,
       c.current_points, c.total_points_earned
  from public.customers c
 where c.id = (select customer_id from public.orders where order_no = 'ORD2026121477832');

select id, change_amount, reason, created_at
  from public.points_history
 where related_order_no = 'ORD2026121477832'
 order by created_at;

-- ③ 备份订单行与提成快照（可重复执行，已存在则跳过） ----------------
create table if not exists public.bak_order_ORD2026121477832_20261216 as
select * from public.orders where order_no = 'ORD2026121477832';

create table if not exists public.bak_commission_ORD2026121477832_20261216 as
select * from public.commission_items where order_no = 'ORD2026121477832';

-- ④ 解除财务结算（未结算时这条不命中任何行；已结算时必须先解除，否则会被触发器拒绝）
update public.orders
   set is_settled = false
 where order_no = 'ORD2026121477832'
   and coalesce(is_settled,false) = true;

-- ⑤ 状态退回 ------------------------------------------------------
--   默认：退回修改（已驳回）
update public.orders
   set status = '已驳回'
 where order_no = 'ORD2026121477832'
   and status in ('已完成','待审核');

--   整单作废（客户退货）请改用下面这条，把上面那条注释掉：
-- update public.orders
--    set status = '已取消'
--  where order_no = 'ORD2026121477832'
--    and status in ('已完成','待审核');

-- ⑥ 清除本单提成快照（触发器已删时这条不命中；走「已取消」时靠这一步兜底）
delete from public.commission_items
 where order_no = 'ORD2026121477832';

commit;

-- ⑦ 统一核对（最后一条，结果一定可见） -----------------------------
select '订单状态' as 检查项,
       o.status || ' / is_settled=' || coalesce(o.is_settled::text,'null')
       || ' / 实收 ' || coalesce(o.total_amount::text,'0')
       || ' / 换货 ' || coalesce(o.trade_in_amount::text,'0') as 结果
  from public.orders o
 where o.order_no = 'ORD2026121477832'
union all
select '提成快照剩余行数',
       (select count(*)::text from public.commission_items where order_no = 'ORD2026121477832')
union all
select '客户数值（累计消费 / 单数 / 当前积分 / 累计获得）',
       c.total_spend || ' / ' || c.order_count || ' / ' || c.current_points || ' / ' || c.total_points_earned
  from public.customers c
 where c.id = (select customer_id from public.orders where order_no = 'ORD2026121477832')
union all
select '最近一条积分流水',
       coalesce((select change_amount::text || ' · ' || reason
                   from public.points_history
                  where related_order_no = 'ORD2026121477832'
                  order by created_at desc limit 1), '无');

-- ============================================================
-- 执行后怎么继续
--   1) 退回修改：订单管理 → 筛选「已驳回」→ 找到这单 → 改商品/金额 → 重新提交审核。
--      重审通过后，提成快照与积分会重新生成；转介绍奖励有幂等保护，不会重复发。
--   2) 整单作废：到这单详情确认状态是「已取消」，单据保留可查（不要删除，删了回收料记录会一起丢）。
--   3) 这张单在 2026-09，若 9 月已经做过提成结算/报表核过数，执行完跑一次：
--        select public.recalc_commission_month('2026-09-01','2026-10-01',false);
--      让 9 月提成快照与本单退回后的状态对齐。
--
-- 关于这张单的旧料回收（随单回收 129.00）
--   · 退回修改：回收记录不用动，重新提交时会按新明细重算。
--   · 整单作废且旧料已退还给客户：需要额外把这张单的回收料做冲正（gold_recycle_orders 里
--     若挂了独立回收单，或 trade_in_details 里有 type='recycle' 的行），这部分请先说一声，
--     我按实际回收记录单独出一条冲正脚本，不要直接删回收单。
--
-- 需要撤回本次退回：
--   update public.orders set status = '已完成'
--    where order_no = 'ORD2026121477832' and status in ('已驳回','已取消');
--   注意：撤回成「已完成」会重新发积分、重新累计消费，并按当前费率重建提成快照。
-- ============================================================
