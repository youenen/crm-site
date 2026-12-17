-- ============================================================================
-- 旧料回收单：给「财务」开放只读
-- 背景：BI 业绩提成报表现在会把旧料回收提成一起算进「提成合计」，
--       而 gold_recycle_orders 的 SELECT 策略只放行 本人 / 超级管理员 / 店长，
--       财务打开 BI 会看到回收提成恒为 ¥0（RLS 拒绝时不报错，只回空数组）。
-- 影响：只加一条 SELECT 策略，不放宽任何写权限。
-- 执行位置：Supabase → SQL Editor → 整段粘贴运行
-- ============================================================================

-- 1) 先看现状（应只有 recycle_orders_select / recycle_orders_write）
select policyname, cmd, qual
from pg_policies
where schemaname = 'public' and tablename = 'gold_recycle_orders'
order by policyname;

-- 2) 财务 / 行政 只读
drop policy if exists recycle_orders_select_finance on public.gold_recycle_orders;
create policy recycle_orders_select_finance on public.gold_recycle_orders
  for select to authenticated
  using (
    exists (
      select 1 from public.staff_roles sr
      where sr.user_id = auth.uid()
        and sr.role in ('财务', '行政')
    )
  );

-- 3) 明细表同步放行（财务在回收页要看旧料明细）
drop policy if exists recycle_items_select_finance on public.gold_recycle_items;
create policy recycle_items_select_finance on public.gold_recycle_items
  for select to authenticated
  using (
    exists (
      select 1 from public.gold_recycle_orders r
      where r.id = recycle_id
        and exists (
          select 1 from public.staff_roles sr
          where sr.user_id = auth.uid()
            and sr.role in ('财务', '行政')
        )
    )
  );

-- 4) 验证：确认策略已建好
select policyname, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('gold_recycle_orders', 'gold_recycle_items')
order by tablename, policyname;

-- 注意：SQL Editor 以 postgres 身份执行会绕过 RLS，
--       真正的验证要回前端用财务账号打开 BI → 提成报表，看「♻️ 旧料回收提成」是否有金额。
