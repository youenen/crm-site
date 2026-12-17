-- ============================================================
-- 退回订单 ORD2026121477832 —— 分步版（v2）
--
-- 为什么重发：上一版把 7 步塞在一个事务里，中途任一步失败会整体回滚，
-- 连备份表也一起消失，于是后面再查 public.bak_order_... 就会报
-- 42P01 relation does not exist。这一版拆成 4 段，一段一段跑，
-- 每段后面都写了「期望结果」，出问题能立刻定位是哪一段。
--
-- 执行位置：Supabase → SQL Editor（选中一段执行，别整段跑）
-- 执行人：超级管理员
-- ============================================================


-- ============================================================
-- 第 1 段：只读体检（不改任何数据）
-- ============================================================
select id, order_no, order_date, status,
       coalesce(is_settled,false) as is_settled,
       total_amount, points_deducted, points_discount_amount,
       trade_in_amount, customer_id, staff_user_id
  from public.orders
 where order_no = 'ORD2026121477832';

select count(*) as 提成快照行数,
       coalesce(sum(commission_amount),0) as 提成合计
  from public.commission_items
 where order_no = 'ORD2026121477832';

select c.id, c.name, c.total_spend, c.order_count,
       c.current_points, c.total_points_earned
  from public.customers c
 where c.id = (select customer_id from public.orders where order_no = 'ORD2026121477832');

select id, change_amount, reason, created_at
  from public.points_history
 where related_order_no = 'ORD2026121477832'
 order by created_at;

-- 期望：第 1 条查出 1 行，status 是「已完成」或「待审核」。
--   · 查不到行 → 单号不对或已删除，先别往下走，把结果发我。
--   · status 已经是「已驳回 / 已取消」→ 说明之前那次其实成功了（或已被人退回），
--     直接跳到第 4 段核对，不要重复执行第 3 段。


-- ============================================================
-- 第 2 段：备份（建表 + 写入，可重复执行不会重复插）
--   用 create table ... (like ...) 而不是 create table as select，
--   避免上一种写法在某些连接/权限下失败后连表都留不下。
-- ============================================================
create table if not exists public.bak_order_ORD2026121477832_20261216
  (like public.orders);

insert into public.bak_order_ORD2026121477832_20261216
select o.* from public.orders o
 where o.order_no = 'ORD2026121477832'
   and not exists (select 1 from public.bak_order_ORD2026121477832_20261216);

create table if not exists public.bak_commission_ORD2026121477832_20261216
  (like public.commission_items);

-- 注意：commission_items 没有 id 列（主键是 order_id + item_id 之类），
-- 所以这里用「备份表为空才插」判重，不依赖任何主键列。
insert into public.bak_commission_ORD2026121477832_20261216
select ci.* from public.commission_items ci
 where ci.order_no = 'ORD2026121477832'
   and not exists (select 1 from public.bak_commission_ORD2026121477832_20261216);

select (select count(*) from public.bak_order_ORD2026121477832_20261216) as 订单备份行数,
       (select count(*) from public.bak_commission_ORD2026121477832_20261216) as 提成备份行数;

-- 期望：订单备份行数 = 1，提成备份行数 = 第 1 段查到的行数（可能是 0 到几行）。
-- 若本段报 42501 permission denied → 当前连接没有建表权限，跳过备份直接走第 3 段
-- （金额原始值在第 1 段已经打印出来，手工留档即可）。


-- ============================================================
-- 第 3 段：执行退回（事务内，出错整体回滚，不会改一半）
--   默认：退回修改 → 已驳回
--   客户退货不再重做 → 把这条改成 '已取消'（见段末注释）
-- ============================================================
begin;

update public.orders
   set is_settled = false
 where order_no = 'ORD2026121477832'
   and coalesce(is_settled,false) = true;

update public.orders
   set status = '已驳回'
 where order_no = 'ORD2026121477832'
   and status in ('已完成','待审核');

delete from public.commission_items
 where order_no = 'ORD2026121477832';

commit;

-- 整单作废（客户退货）请把上面那条 update 换成：
-- update public.orders
--    set status = '已取消'
--  where order_no = 'ORD2026121477832'
--    and status in ('已完成','待审核');

-- 说明：
--   · 改 status 会触发 handle_order_state_change，自动退还抵扣积分、
--     扣回消费积分 / total_spend / order_count。
--   · 触发器只在 (待审核, 已驳回) 时删提成快照，走「已取消」它不删，
--     所以这里统一 delete 一次兜底。
--   · 这段不会抛异常：单号不存在时两条 update 各影响 0 行，安全。


-- ============================================================
-- 第 4 段：核对（顺便把 2026-09 提成按新口径重算）
-- ============================================================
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
select '客户数值（累计消费 / 单数 / 当前积分）',
       c.total_spend || ' / ' || c.order_count || ' / ' || c.current_points
  from public.customers c
 where c.id = (select customer_id from public.orders where order_no = 'ORD2026121477832')
union all
select '最近一条积分流水',
       coalesce((select change_amount::text || ' · ' || reason
                   from public.points_history
                  where related_order_no = 'ORD2026121477832'
                  order by created_at desc limit 1), '无');

-- 期望：订单状态 = 已驳回（或已取消）、提成快照剩余行数 = 0、
--       最近一条积分流水出现「订单退回/取消…」字样。

-- 9 月提成重算（这单是 2026-09-11，重算后再看 BI 提成报表）
select public.recalc_commission_month('2026-09-01','2026-10-01',false);

-- ============================================================
-- 后续
--   退回修改：订单管理 → 筛选「已驳回」→ 打开这单 → 改商品/金额 → 重新提交审核。
--             重审通过后提成快照与积分会自动重建；转介绍奖励有幂等保护，不会重复发。
--   需要撤回：update public.orders set status = '已完成'
--              where order_no = 'ORD2026121477832' and status in ('已驳回','已取消');
--             注意会重新发积分、重新累计消费、按当前费率重建快照。
-- ============================================================
