-- ============================================================
-- 纯回收单「提成平分」升级 · 2026-12-17
--
-- 背景：gold_recycle_orders 原来只有一个 staff_user_id 和一笔 commission_amount，
--       店里两个人一起收的旧料，提成只能全记一个人头上。
-- 改法：加一列 commission_shares（jsonb），存 [{staff_user_id, ratio}]，ratio 为百分比、合计 100。
--       NULL 或空数组 = 提成全额归经办人（老单不用动，语义完全兼容）。
-- 口径：只拆提成，回收克重与回收金额仍算经办人（按你的选择）。
--       「纯收购不产生销售业绩」这条规则不变，所以不影响任何业绩报表。
-- ============================================================


-- ============================================================
-- 第 1 步：加列（可重复执行）
-- ============================================================
alter table public.gold_recycle_orders
  add column if not exists commission_shares jsonb;

comment on column public.gold_recycle_orders.commission_shares is
  '提成分摊：[{"staff_user_id":"uuid","ratio":50}]，ratio 为百分比、合计 100；NULL/空数组表示提成全额归 staff_user_id';

-- 期望：Success. No rows returned


-- ============================================================
-- 第 2 步：放宽 SELECT 策略，让分摊人也能看到这张单
-- （否则 B 顾问分到一半提成，却在报表里看不见这单）
-- ============================================================
drop policy if exists recycle_orders_select on public.gold_recycle_orders;
create policy recycle_orders_select on public.gold_recycle_orders
  for select to authenticated
  using (
    staff_user_id = auth.uid()
    or exists (
      select 1
        from jsonb_array_elements(coalesce(commission_shares, '[]'::jsonb)) e
       where e->>'staff_user_id' = auth.uid()::text
    )
    or exists (
      select 1 from public.staff_roles sr
       where sr.user_id = auth.uid()
         and sr.role in ('超级管理员', '店长')
    )
  );

-- 期望：Success. No rows returned
-- 注意：写入策略 recycle_orders_write 不动——分摊人只读，不能改别人的单。


-- ============================================================
-- 第 3 步：核对
-- ============================================================
select column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public'
   and table_name = 'gold_recycle_orders'
   and column_name = 'commission_shares';

-- 期望：1 行，jsonb，YES
--
-- 再看一眼分摊人现在能不能读到别人的单（把下面 uuid 换成某个分摊人的 user_id）：
-- select count(*) from public.gold_recycle_orders
--  where commission_shares @> '[{"staff_user_id":"把这里换成分摊人uuid"}]'::jsonb;


-- ============================================================
-- 附：紧急回滚（会丢掉已录的分摊信息）
-- ============================================================
-- alter table public.gold_recycle_orders drop column if exists commission_shares;
-- （策略里引用了该列，要先 drop policy recycle_orders_select 再重建回老版本）
