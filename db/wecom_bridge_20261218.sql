-- ============================================================
-- 企业微信侧边栏「接口预留」 2026-12-18
-- 目的：现在就把结构留好，等企业微信认证/管理员权限到位后，
--       只需要配置 CorpID/Secret、在企微后台登记应用，代码不用再改。
--
-- 三步结构：
--   ① wecom_contacts：external_userid ↔ 客户 的映射表（人工绑定或将来回调自动写）
--   ② wecom_sidebar_lookup()：侧边栏页面用匿名 key 就能查到「这个企微客户是谁」，
--      只返回一个客户的最小资料，不暴露全表
--   ③ system_settings 里预留 corp_id / agent_id / 启用开关
--
-- ⚠️ Supabase SQL Editor 批量执行多条语句容易整体不执行，
--    请按下面 ①②③ 一段一段执行，每段跑完再跑下一段。
-- ============================================================


-- ① 映射表 + 索引 + 行级权限（整段可一次性执行）
create table if not exists public.wecom_contacts (
  external_userid text primary key,
  customer_id     bigint references public.customers(id) on delete cascade,
  remark          text,
  added_by_userid text,
  created_at      timestamptz default now(),
  updated_at      timestamptz default now()
);
create index if not exists idx_wecom_contacts_customer on public.wecom_contacts(customer_id);
alter table public.wecom_contacts enable row level security;

drop policy if exists wecom_contacts_read on public.wecom_contacts;
create policy wecom_contacts_read on public.wecom_contacts
  for select to authenticated
  using (exists (select 1 from public.staff_roles s
                 where s.user_id = auth.uid() and coalesce(s.is_active, true)));

drop policy if exists wecom_contacts_admin on public.wecom_contacts;
create policy wecom_contacts_admin on public.wecom_contacts
  for all to authenticated
  using (exists (select 1 from public.staff_roles s
                 where s.user_id = auth.uid() and s.role in ('超级管理员','店长')))
  with check (exists (select 1 from public.staff_roles s
                 where s.user_id = auth.uid() and s.role in ('超级管理员','店长')));


-- ② 侧边栏查询函数（security definer：不登录也能查这一条，但只返回最小字段）
create or replace function public.wecom_sidebar_lookup(p_external_userid text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare r jsonb;
begin
  if p_external_userid is null or length(trim(p_external_userid)) = 0 then
    return '{}'::jsonb;
  end if;

  select to_jsonb(x) into r from (
    select c.id,
           c.name,
           c.phone,
           c.wechat_id,
           c.wechat_remark,
           c.lifecycle,
           c.rfm,
           c.last_visit,
           c.birthday,
           s.full_name as owner_name,
           (select count(*) from sop_tasks t
             where t.customer_id = c.id and t.status = '待完成') as pending_tasks,
           (select t.task_name from sop_tasks t
             where t.customer_id = c.id and t.status = '待完成'
             order by t.task_date asc limit 1) as next_task
    from wecom_contacts m
    join customers c on c.id = m.customer_id
    left join staff_roles s on s.user_id = c.owner_id
    where m.external_userid = trim(p_external_userid)
      and coalesce(c.is_deleted, false) = false
    limit 1
  ) x;

  return coalesce(r, '{}'::jsonb);
end $$;

grant execute on function public.wecom_sidebar_lookup(text) to anon, authenticated;


-- ③ 配置项预留（不填就不启用，填了页面自动切换状态）
insert into public.system_settings (key, value, description) values
  ('wecom_corp_id',        '', '企业微信 CorpID（侧边栏启用后填写）'),
  ('wecom_agent_id',       '', '企业微信自建应用 AgentId'),
  ('wecom_sidebar_enabled','0', '企业微信侧边栏启用开关：1=启用')
on conflict (key) do nothing;


-- 自检：应返回 1 张表 + 1 个函数 + 3 个配置
select 'table' as kind, count(*)::text as n from information_schema.tables
 where table_schema='public' and table_name='wecom_contacts'
union all
select 'function', count(*)::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='wecom_sidebar_lookup'
union all
select 'settings', count(*)::text from public.system_settings
 where key in ('wecom_corp_id','wecom_agent_id','wecom_sidebar_enabled');
