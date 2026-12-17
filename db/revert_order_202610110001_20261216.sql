-- ============================================================
-- 撤销审核：把已完成的订单 ORD202610110001 退回成「已驳回」以便修改
--
-- 为什么退成「已驳回」而不是「草稿」：
--   1) 触发器 handle_order_state_change 只在 NEW.status ∈ (已驳回, 已取消) 时
--      才回滚客户积分、累计消费、订单数；改成「草稿」这三项不回滚，账会歪。
--   2) 触发器 fn_orders_audit_commission_snapshot 也只在 (待审核, 已驳回) 时
--      删除 commission_items 提成快照；留着旧快照，重审时会算错。
--
-- 脚本顺序：
--   ① 改前快照（订单 / 提成 / 客户 / 积分流水）
--   ② 备份订单行与提成快照到临时表
--   ③ 先解除财务结算（is_settled 为真时，BEFORE 触发器会直接拒绝改状态）
--   ④ 状态改为「已驳回」，触发器自动：回滚积分、回滚累计消费与订单数、删提成快照
--   ⑤ 统一核对结果
--
-- 执行位置：Supabase → SQL Editor，整段执行（事务内，出错整体回滚）
-- 执行人：超级管理员 / 店长
-- ============================================================

begin;

-- ① 改前快照 -------------------------------------------------

-- 改前：订单
select id, order_no, order_date, status, is_settled, is_deleted,
       total_amount, points_deducted, points_discount_amount, customer_id
from public.orders
where order_no = 'ORD202610110001';

-- 改前：本单提成快照
select staff_user_id, product_name, category,
       item_amount, commission_rate, commission_amount
from public.commission_items
where order_no = 'ORD202610110001'
order by staff_user_id, product_name;

-- 改前：客户数值 + 本单积分流水
select c.id, c.name, c.total_spend, c.order_count,
       c.current_points, c.total_points_earned
from public.customers c
where c.id = (select customer_id from public.orders where order_no = 'ORD202610110001');

select id, change_amount, reason, created_at
from public.points_history
where related_order_no = 'ORD202610110001'
order by created_at;

-- ② 备份（可重复执行，已存在则跳过） ---------------------------
create table if not exists public.bak_order_202610110001_20261216 as
select * from public.orders where order_no = 'ORD202610110001';

create table if not exists public.bak_commission_202610110001_20261216 as
select * from public.commission_items where order_no = 'ORD202610110001';

-- ③ 解除财务结算（未结算时这条不命中任何行） -------------------
update public.orders
   set is_settled = false
 where order_no = 'ORD202610110001'
   and is_settled = true;

-- ④ 状态退回「已驳回」：积分/累计消费/订单数/提成快照由触发器回滚
update public.orders
   set status = '已驳回'
 where order_no = 'ORD202610110001'
   and status = '已完成';

commit;

-- ⑤ 统一核对（这条是最后一条，结果一定可见） -------------------
select '订单状态' as 检查项,
       o.status || ' / is_settled=' || coalesce(o.is_settled::text, 'null') || ' / 实收 ' || coalesce(o.total_amount::text, '0') as 结果
  from public.orders o
 where o.order_no = 'ORD202610110001'
union all
select '提成快照剩余行数',
       (select count(*)::text from public.commission_items where order_no = 'ORD202610110001')
union all
select '客户数值（消费/单数/积分）',
       c.total_spend || ' / ' || c.order_count || ' / ' || c.current_points
  from public.customers c
 where c.id = (select customer_id from public.orders where order_no = 'ORD202610110001')
union all
select '最近一条积分流水',
       coalesce((select change_amount::text || ' · ' || reason
                   from public.points_history
                  where related_order_no = 'ORD202610110001'
                  order by created_at desc limit 1), '无');

-- ============================================================
-- 执行后怎么继续
--   1) 前端「订单管理 → 筛选：已驳回」找到这一单 → 点开 → 🛒 改商品 → 重新提交审核。
--   2) 重新审核通过后，提成快照与积分会重新生成；转介绍奖励有幂等保护，不会重复发。
--
-- 需要撤回这次操作时：
--   update public.orders set status = '已完成'
--    where order_no = 'ORD202610110001' and status = '已驳回';
--   注意：撤回成「已完成」会重新发积分、重新累计消费，并按当前费率重建提成快照。
--
-- 备注：
--   · 若这张单已参与 10 月提成结算（BI 报表里能看到它的提成），
--     改完记得跑一次 db/recalc_commission_month_20261215.sql 重算该月，避免报表对不上。
--   · 转介绍奖励（若该单是被推荐客户的首单）退回时不自动扣回，属既定口径。
-- ============================================================
