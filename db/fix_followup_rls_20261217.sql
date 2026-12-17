-- ============================================================
-- 跟进权限补丁（2026-12-17）
--
-- 诊断结论：最近接待的销售保存跟进，会被两道 RLS 挡，不是一道。
--
--   ① followups INSERT  —— 命中这里就报
--      "new row violates row-level security policy for table followups"
--      现有策略：店长 或（销售顾问 且 客户 owner_id = 我）
--      → 最近接待人插入不了任何记录，公海客户也插不了。
--
--   ② customers UPDATE —— 就算跟进存上了，这一步也会静默失败，
--      表现是「记录有了，但最近接待没变成我」。
--      现有策略：店长 或（销售顾问 且 owner_id = 我）
--      → 这一道不放开，改由 fn_save_followup 函数代劳（只动两个字段，不提权）。
--
--   ③ followups SELECT（顺带）—— 销售只能读自己名下客户的跟进，
--      所以 B 打开 A 的客户，时间轴是空的。不修等于只能写不能看。
--
-- 本文件做的事：
--   1. 加两个索引（放开策略前必须先加，否则策略里的子查询会全表扫）
--   2. 重建 insert_followups：加「最近接待」「公海客户」两个分支
--   3. 重建 select_followups：同上；店长分支保留原样
--   4. update_customers / update_followups 一概不动（避免非归属人改客户资料）
--   5. 末尾附 FORCE RLS 检查 —— 若为 true，函数里的写也会被挡，要先告诉我
--
-- 执行位置：Supabase → SQL Editor → 整段执行（可重复执行）
-- 执行顺序：先跑本文件，再跑 fn_save_followup_20261217.sql
-- ============================================================

-- ---------- 1. 索引（缺了会让策略子查询退化成全表扫，之前吃过一次亏） ----------
create index if not exists idx_customers_owner_id         on public.customers (owner_id);
create index if not exists idx_customers_last_visit_staff on public.customers (last_visit_staff_id);

-- ---------- 2. followups INSERT：加最近接待 + 公海分支 ----------
drop policy if exists insert_followups on public.followups;

create policy insert_followups on public.followups
for insert
to authenticated
with_check (
  get_user_role() = '店长'
  or (
    get_user_role() in ('销售顾问', '超级管理员')
    and exists (
      select 1 from public.customers c
       where c.id = followups.customer_id
         and (
           c.owner_id = auth.uid()
           or coalesce(c.last_visit_staff_id::text, '') = auth.uid()::text
           or c.owner_id is null            -- 公海客户：谁接待谁登记
         )
    )
  )
);

-- ---------- 3. followups SELECT：让最近接待人也能看这个客户的跟进历史 ----------
drop policy if exists select_followups on public.followups;

create policy select_followups on public.followups
for select
to authenticated
using (
  get_user_role() = '店长'
  or get_user_role() = '超级管理员'
  or created_by = auth.uid()               -- 自己写的永远看得见
  or exists (
    select 1 from public.customers c
     where c.id = followups.customer_id
       and (
         c.owner_id = auth.uid()
         or coalesce(c.last_visit_staff_id::text, '') = auth.uid()::text
         or c.owner_id is null
       )
  )
);

-- ---------- 4. 自检 ----------
-- ① 三张表的策略现在长什么样（预期：insert_followups / select_followups 里能看到 last_visit_staff_id 分支）
select tablename, policyname, cmd, qual as using_expr, with_check
from pg_policies
where schemaname = 'public' and tablename in ('customers', 'followups')
order by tablename, cmd, policyname;

-- ② 强制 RLS 检查（关键，两条都必须 false）
--    若 relforcerowsecurity = true，连 security definer 函数里的写也会被策略挡，务必回贴结果
select relname, relrowsecurity as rls_on, relforcerowsecurity as force_rls
from pg_class
where relname in ('customers', 'followups') and relnamespace = 'public'::regnamespace;

-- ③ 索引是否建上（预期 2 行）
select indexname from pg_indexes
where schemaname = 'public'
  and indexname in ('idx_customers_owner_id', 'idx_customers_last_visit_staff');
