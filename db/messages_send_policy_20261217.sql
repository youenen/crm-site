-- ============================================================
-- 站内消息：放开「在职员工可发单条消息」
-- 场景：销售顾问也能在 🔔 面板里给店里某一个人发消息
--       但前端限制：一次只发给一个人（不能群发）、名单不含超管与财务
-- 说明：本脚本只做「补策略」，不删除你原有的任何策略（PERMISSIVE 是 OR 关系）
-- 执行方式：Supabase → SQL Editor → 整段贴入 → Run（一次性执行，不要拆成多段）
-- ============================================================

alter table if exists public.messages enable row level security;

-- 1) 发送：在职员工都可以插入一条给自己以外的人（真正的收件人范围由前端名单控制）
do $outer$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'messages' and policyname = 'messages_insert_staff'
  ) then
    execute $q$
      create policy messages_insert_staff on public.messages
        for insert to authenticated
        with check (
          exists (
            select 1 from public.staff_roles r
            where r.user_id = auth.uid()
              and coalesce(r.is_active, true)
          )
        )
    $q$;
  end if;
end
$outer$;

-- 2) 读自己的：按登录邮箱匹配 to_email
do $outer$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'messages' and policyname = 'messages_read_own'
  ) then
    execute $q$
      create policy messages_read_own on public.messages
        for select to authenticated
        using (
          lower(to_email) = lower(coalesce(
            (select r.email from public.staff_roles r where r.user_id = auth.uid()),
            ''
          ))
        )
    $q$;
  end if;
end
$outer$;

-- 3) 标记已读：只能改自己的
do $outer$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'messages' and policyname = 'messages_update_own'
  ) then
    execute $q$
      create policy messages_update_own on public.messages
        for update to authenticated
        using (
          lower(to_email) = lower(coalesce(
            (select r.email from public.staff_roles r where r.user_id = auth.uid()),
            ''
          ))
        )
        with check (true)
    $q$;
  end if;
end
$outer$;

-- 4) 删除：只能删自己收件箱里的
do $outer$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'messages' and policyname = 'messages_delete_own'
  ) then
    execute $q$
      create policy messages_delete_own on public.messages
        for delete to authenticated
        using (
          lower(to_email) = lower(coalesce(
            (select r.email from public.staff_roles r where r.user_id = auth.uid()),
            ''
          ))
        )
    $q$;
  end if;
end
$outer$;

-- ============================================================
-- 5) 兜底：如果 staff_roles 上完全没有 SELECT 策略，销售端读不到员工名单，
--    「发消息」的收件人下拉会是空的。只有在这种情况下才补一条只读策略
--   （能读到的只是姓名/邮箱/角色，前端已把超管与财务从名单里剔掉）
-- ============================================================
do $outer$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'staff_roles' and cmd = 'SELECT'
  ) then
    execute $q$
      create policy staff_roles_read_basic on public.staff_roles
        for select to authenticated
        using (true)
    $q$;
  end if;
end
$outer$;

-- ============================================================
-- 自检：执行完看下面这张表，四条策略（insert_staff / read_own / update_own / delete_own）都要在
-- ============================================================
select policyname, cmd, permissive, roles::text, qual, with_check
from pg_policies
where schemaname = 'public' and tablename = 'messages'
order by cmd, policyname;
