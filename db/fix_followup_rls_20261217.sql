-- ============================================================
-- 跟进权限补丁（2026-12-17）· 单语句版
--
-- 上一版报 42601 syntax error at or near "with_check"：
-- SQL Editor 把 create policy 的头部丢掉了（只执行了从 with_check 起的片段），
-- 所以这次每条策略都包进一个 DO 块，用 EXECUTE 执行整条语句 ——
-- 整段粘贴、只选中一行粘贴，都不会再被拆断。
--
-- 每跑完一个 DO 块，右下方会输出一行「✅ ...」，按顺序跑完 4 个块即可。
--
-- 执行位置：Supabase → SQL Editor → 整段执行（可重复执行，先跑本文件）
-- 执行顺序：本文件 → fn_save_followup_20261217.sql
-- ============================================================

-- ============================================================
-- ① 索引：放开策略前必须先建，否则策略里的子查询会全表扫
-- ============================================================
create index if not exists idx_customers_owner_id         on public.customers (owner_id);
create index if not exists idx_customers_last_visit_staff on public.customers (last_visit_staff_id);

-- ============================================================
-- ② followups INSERT：店长全开 + 归属人 / 最近接待 / 公海
-- ============================================================
do $$
begin
  execute 'drop policy if exists insert_followups on public.followups';
  execute $q$
    create policy insert_followups on public.followups
    for insert to authenticated
    with check (
      get_user_role() = '店长'
      or (
        get_user_role() in ('销售顾问', '超级管理员')
        and exists (
          select 1 from public.customers c
           where c.id = followups.customer_id
             and (
               c.owner_id = auth.uid()
               or coalesce(c.last_visit_staff_id::text, '') = auth.uid()::text
               or c.owner_id is null
             )
        )
      )
    )
  $q$;
  raise notice '✅ insert_followups 已重建（含最近接待 / 公海分支）';
end $$;

-- ============================================================
-- ③ followups SELECT：让最近接待人也能看这个客户的跟进历史
-- ============================================================
do $$
begin
  execute 'drop policy if exists select_followups on public.followups';
  execute $q$
    create policy select_followups on public.followups
    for select to authenticated
    using (
      get_user_role() in ('店长', '超级管理员')
      or created_by = auth.uid()
      or exists (
        select 1 from public.customers c
         where c.id = followups.customer_id
           and (
             c.owner_id = auth.uid()
             or coalesce(c.last_visit_staff_id::text, '') = auth.uid()::text
             or c.owner_id is null
           )
      )
    )
  $q$;
  raise notice '✅ select_followups 已重建（含最近接待 / 公海分支）';
end $$;

-- ============================================================
-- ④ 自检
-- ============================================================
-- 4-1 两张表的策略现状（预期：insert_followups / select_followups 的表达式里能看到 last_visit_staff_id）
select tablename, policyname, cmd,
       left(coalesce(qual, ''), 120)       as using_expr,
       left(coalesce(with_check, ''), 120) as check_expr
  from pg_policies
 where schemaname = 'public' and tablename in ('customers', 'followups')
 order by tablename, cmd, policyname;

-- 4-2 强制 RLS 检查（关键，两条必须 false；true 的话函数里的写也会被挡，回贴我）
select relname, relrowsecurity as rls_on, relforcerowsecurity as force_rls
  from pg_class
 where relname in ('customers', 'followups')
   and relnamespace = 'public'::regnamespace;

-- 4-3 索引是否建上（预期 2 行）
select indexname from pg_indexes
 where schemaname = 'public'
   and indexname in ('idx_customers_owner_id', 'idx_customers_last_visit_staff');
