-- ============================================================================
-- 旧料回收：给财务开只读权限，可看全部历史
--
-- 背景：recycle_2m_window_20261219.sql 落地后，店长/销售被锁在近 2 个月，
--       但财务要按月对账，需要全量。当前库层只有 4 条策略，没有任何一条放行财务：
--       财务在回收页的列表一直只能看到自己开的单（基表走 RLS），
--       统计卡却有数（走 v_gold_recycle_summary，视图里已放行财务）。
--
-- 本脚本做一件事：给两张表各加一条「财务全量只读」的 SELECT 策略。
--   1. gold_recycle_orders.recycle_orders_select_finance
--   2. gold_recycle_items.recycle_items_select_finance
--
-- 为什么是「加」而不是「改」：
--   PostgreSQL 多条 SELECT 策略是 OR 关系。原有的 recycle_orders_select
--   （本人 or 店长，近 2 个月）保持不变，财务命中新策略即拿到全量；
--   店长/销售仍然只受 2 个月限制，互不影响。
--
-- 只给读，不给写：recycle_orders_write / recycle_items_write 一行未动。
--
-- 行政角色：视图里已经放行（原定义就有），但表策略按本次需求只给财务。
--           若以后也要给行政，把下面两处 sr.role = '财务' 改成
--           sr.role in ('财务', '行政') 重跑即可。
--
-- 执行位置：Supabase → SQL Editor → 整段粘贴运行（可重复执行）
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. 回收单：财务全量只读
-- ---------------------------------------------------------------------------
drop policy if exists recycle_orders_select_finance on public.gold_recycle_orders;
create policy recycle_orders_select_finance on public.gold_recycle_orders
  for select to authenticated
  using (
    exists (
      select 1 from public.staff_roles sr
      where sr.user_id = auth.uid()
        and sr.role = '财务'
    )
  );


-- ---------------------------------------------------------------------------
-- 2. 明细表：财务全量只读
--    明细一定有对应订单（外键 ON DELETE CASCADE），所以只判角色即可。
-- ---------------------------------------------------------------------------
drop policy if exists recycle_items_select_finance on public.gold_recycle_items;
create policy recycle_items_select_finance on public.gold_recycle_items
  for select to authenticated
  using (
    exists (
      select 1 from public.staff_roles sr
      where sr.user_id = auth.uid()
        and sr.role = '财务'
    )
  );


-- ---------------------------------------------------------------------------
-- 3. 验证：应看到 6 条策略
--    · recycle_orders_select          SELECT  限近 2 个月
--    · recycle_orders_select_finance  SELECT  不限时间（财务）
--    · recycle_orders_write           ALL     无时间闸
--    · recycle_items_select           SELECT  限近 2 个月
--    · recycle_items_select_finance   SELECT  不限时间（财务）
--    · recycle_items_write            ALL     无时间闸
-- ---------------------------------------------------------------------------
select tablename, policyname, cmd,
       case
         when coalesce(qual, '') like '%2 mons%' then '限近 2 个月'
         when coalesce(qual, '') like '%财务%'    then '不限时间（财务）'
         else '— 无时间闸'
       end as 口径
from pg_policies
where schemaname = 'public'
  and tablename in ('gold_recycle_orders', 'gold_recycle_items')
order by tablename, policyname;


-- ---------------------------------------------------------------------------
-- 4. 回滚：只删新增的两条，原有 4 条不受影响
-- ---------------------------------------------------------------------------
-- drop policy if exists recycle_orders_select_finance on public.gold_recycle_orders;
-- drop policy if exists recycle_items_select_finance on public.gold_recycle_items;


-- 备注：前端 js/app-recycle.js 的 _rcAdminAll() 已同步放行 isFinance()，
--       否则库层给了全量，界面上的日期框还锁在 2 个月，等于白给。
--       两处要一起生效：先跑本脚本，再上传带新版 app-recycle.js 的前端包。
