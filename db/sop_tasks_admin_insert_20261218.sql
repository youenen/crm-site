-- ============================================================
-- 允许店长/超管手动创建 SOP 待办（生日指派用）2026-12-18
--
-- 背景：生日卡上新增「👤 指派」，店长点一下就给销售生成一条带话术的待办。
--   sop_tasks 原来是 Edge 用 service_role 写的，前端账号没有 insert 权限，
--   店长点指派会报「new row violates row-level security policy」。
--
-- 本脚本补一条 insert 策略：只有超级管理员和店长能建。
-- 可重复执行（先 drop 再建）。
-- ============================================================

drop policy if exists sop_tasks_admin_insert on public.sop_tasks;

create policy sop_tasks_admin_insert on public.sop_tasks
for insert to authenticated
with check (
  exists (
    select 1 from public.staff_roles sr
    where sr.user_id = auth.uid()
      and sr.role in ('超级管理员', '店长')
  )
);

-- 自检：应看到 sop_tasks_admin_insert 这一行 的 cmd = INSERT
select policyname as 策略名, cmd as 动作, roles as 适用角色
from pg_policies
where schemaname = 'public' and tablename = 'sop_tasks'
order by cmd, policyname;
