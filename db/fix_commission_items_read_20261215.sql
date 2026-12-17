-- =====================================================================
-- commission_items 读取权限（RLS）修复
-- 背景：数据本身是齐的（已完成单 73 张，提成明细 128 行，73 张单都有明细），
--       但前端「一键数据体检」的 ⑤ 项读到 0 行，全部显示成「缺明细」。
--       原因是 commission_items 开了行级安全（RLS），而当前账号没有 SELECT 策略，
--       RLS 挡掉读请求时 PostgREST 不报错、只返回空数组 —— 看起来就像表里没数据。
-- 做法：给「超级管理员 / 店长 / 财务」开只读策略（只能读，不能改），
--      再给销售顾问开「只看自己那几行」。写完前端体检才不会误报。
-- 用法：Supabase → SQL Editor → 先跑第 1 步看现状，再跑第 2 步，最后跑第 3 步验证。
-- =====================================================================

-- ---------- 第 1 步：先看现状（当前有哪些策略） ----------
select policyname, cmd, roles::text as roles, qual
  from pg_policies
 where schemaname = 'public' and tablename = 'commission_items'
 order by cmd, policyname;

-- ---------- 第 2 步：开读取策略（可重复执行） ----------
drop policy if exists ci_read_managers on public.commission_items;
create policy ci_read_managers on public.commission_items
  for select to authenticated
  using (
    exists (
      select 1
        from public.staff_roles sr
       where sr.user_id = auth.uid()
         and sr.role in ('超级管理员', '店长', '财务')
    )
  );

-- 销售顾问只看自己的提成行（如果 commission_items 没有 staff_user_id 列，
-- 这一句会报错，直接跳过即可，不影响上面的管理角色策略）
drop policy if exists ci_read_self on public.commission_items;
create policy ci_read_self on public.commission_items
  for select to authenticated
  using (staff_user_id = auth.uid());

-- ---------- 第 3 步：验证 ----------
-- 期望：策略列表里出现 ci_read_managers（以及可能的 ci_read_self），cmd = SELECT
select policyname, cmd, roles::text as roles
  from pg_policies
 where schemaname = 'public' and tablename = 'commission_items'
 order by cmd, policyname;

-- 注意：SQL Editor 是以 postgres 身份跑的，绕过 RLS，所以这里数出来始终是 128 行，
-- 不能用来判断权限是否生效。真正的验证方式是回 CRM 设置页点「重新体检」，
-- ⑤ 变成「✅ 正常」就说明读取通了。
