-- ==========================================
-- followups（跟进记录）读取权限：给 超级管理员 / 店长 开全量 select
--
-- 背景：BI 页新增「👀 团队跟进动态」，店长要看到今天谁跟进过哪些客户、聊了什么。
-- 前端走的是普通 select + created_by 过滤，如果 RLS 只允许「本人」或「自己名下客户」，
-- 店长打开就只看到自己的记录。
--
-- 说明：
-- 1. 这是「追加」策略。Postgres 里多条 permissive 策略之间是 OR，所以不会削弱
--    销售看自己客户的原策略，只是多给管理层一条全量读取的口子。
-- 2. 只放开 select，不给 insert / update / delete。
-- 3. 财务不在名单里：财务看订单和提成，不看销售跟进对话。
-- 4. 可重复执行（先 drop if exists）。
--
-- 执行位置：Supabase → SQL Editor → 整段执行
-- ==========================================

alter table public.followups enable row level security;

drop policy if exists followups_admin_read on public.followups;

create policy followups_admin_read on public.followups
for select
to authenticated
using (
  exists (
    select 1
    from public.staff_roles r
    where r.user_id = auth.uid()
      and coalesce(r.is_active, true)
      and r.role in ('超级管理员', '店长')
  )
);

-- ==========================================
-- 执行后自检（两条都要看）
-- ==========================================

-- ① 策略是否生效
select policyname, cmd, roles::text, qual
from pg_policies
where schemaname = 'public' and tablename = 'followups'
order by policyname;

-- ② 有没有 RESTRICTIVE 策略在挡路（restrictive 是 AND 关系，会把上面的口子重新收紧）
--    预期：permissive 里能看到 followups_admin_read；
--    若出现 permissive = 'Restrictive' 且条件里不含管理员判断，需要把它改成 permissive 或补上管理员分支。
select policyname, permissive, cmd
from pg_policies
where schemaname = 'public' and tablename = 'followups';

-- ③ 确认账号角色是否正确（把常登的两个号都查一下）
select user_id, full_name, role, is_active
from public.staff_roles
where role in ('超级管理员', '店长');
