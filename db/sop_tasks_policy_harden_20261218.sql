-- ============================================================
-- sop_tasks 策略收口：{public} → authenticated（2026-12-18）
--
-- 问题：6 条老策略的适用角色是 {public}，也就是连未登录的 anon 都算「适用」。
--   现在的 USING 条件里都带 get_user_role() 或 auth.uid()，anon 进来拿不到角色、
--   查不到任何行，所以目前没漏数据。但「门是开着的、只是屋里没人」这种状态很危险：
--   以后谁改条件时漏掉一次 auth.uid() 判断，就立刻变成未登录可读。
--
-- 做法：把 6 条策略按【原条件 1:1】重建成 to authenticated，业务规则一个字不改，
--   只把适用角色收窄。anon 从此连判断机会都没有。
--
-- 注意：整段是一个 DO 块（单条语句），在 SQL Editor 里不会被批量执行截断；
--   中途任何一步失败会整体回滚，不会出现「旧策略删了、新策略没建」的裸奔状态。
--   可重复执行。
-- ============================================================

do $harden$
begin
  execute $q$drop policy if exists "店长超管管理SOP任务" on public.sop_tasks$q$;
  execute $q$drop policy if exists "销售生成自己相关SOP任务" on public.sop_tasks$q$;
  execute $q$drop policy if exists "销售查看自己相关SOP任务" on public.sop_tasks$q$;
  execute $q$drop policy if exists "销售查看被指派SOP任务" on public.sop_tasks$q$;
  execute $q$drop policy if exists "销售完成自己相关SOP任务" on public.sop_tasks$q$;
  execute $q$drop policy if exists "销售完成被指派SOP任务" on public.sop_tasks$q$;

  -- ① 店长 / 超管：增删改查全部
  execute $q$
    create policy "店长超管管理SOP任务" on public.sop_tasks
    for all to authenticated
    using (get_user_role() = any (array['店长','超级管理员']))
    with check (get_user_role() = any (array['店长','超级管理员']))
  $q$;

  -- ② 销售：只能给自己相关客户（归属自己 / 最近接待是自己）生成任务
  execute $q$
    create policy "销售生成自己相关SOP任务" on public.sop_tasks
    for insert to authenticated
    with check (
      get_user_role() = '销售顾问'
      and (
        customer_id in (select id from public.customers where owner_id = auth.uid())
        or customer_id in (select id from public.customers where last_visit_staff_id = auth.uid())
      )
    )
  $q$;

  -- ③ 销售：查看自己相关客户的任务
  execute $q$
    create policy "销售查看自己相关SOP任务" on public.sop_tasks
    for select to authenticated
    using (
      get_user_role() = '销售顾问'
      and (
        customer_id in (select id from public.customers where owner_id = auth.uid())
        or customer_id in (select id from public.customers where last_visit_staff_id = auth.uid())
      )
    )
  $q$;

  -- ④ 销售：查看指派给自己的任务（按 user_id 或 email 命中，兼容老数据只填了 email）
  execute $q$
    create policy "销售查看被指派SOP任务" on public.sop_tasks
    for select to authenticated
    using (
      get_user_role() = '销售顾问'
      and (
        assignee_user_id = auth.uid()
        or assignee_email = (select email from public.staff_roles where user_id = auth.uid() limit 1)
      )
    )
  $q$;

  -- ⑤ 销售：完成自己相关客户的任务
  execute $q$
    create policy "销售完成自己相关SOP任务" on public.sop_tasks
    for update to authenticated
    using (
      get_user_role() = '销售顾问'
      and (
        customer_id in (select id from public.customers where owner_id = auth.uid())
        or customer_id in (select id from public.customers where last_visit_staff_id = auth.uid())
      )
    )
    with check (
      get_user_role() = '销售顾问'
      and (
        customer_id in (select id from public.customers where owner_id = auth.uid())
        or customer_id in (select id from public.customers where last_visit_staff_id = auth.uid())
      )
    )
  $q$;

  -- ⑥ 销售：完成指派给自己的任务
  execute $q$
    create policy "销售完成被指派SOP任务" on public.sop_tasks
    for update to authenticated
    using (
      get_user_role() = '销售顾问'
      and (
        assignee_user_id = auth.uid()
        or assignee_email = (select email from public.staff_roles where user_id = auth.uid() limit 1)
      )
    )
    with check (
      get_user_role() = '销售顾问'
      and (
        assignee_user_id = auth.uid()
        or assignee_email = (select email from public.staff_roles where user_id = auth.uid() limit 1)
      )
    )
  $q$;
end
$harden$;

-- 自检：7 条策略的「适用角色」应全部是 {authenticated}，不应再出现 {public}
select policyname as 策略名, cmd as 动作, roles as 适用角色
from pg_policies
where schemaname = 'public' and tablename = 'sop_tasks'
order by cmd, policyname;
