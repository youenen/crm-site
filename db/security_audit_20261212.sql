-- =====================================================================
--  安全体检（只读，不改任何东西）
--  在 Supabase SQL Editor 里整段执行，把结果发我，再决定加固脚本跑哪几段
--  日期：2026-12-12
-- =====================================================================

-- ① 哪些表开了 RLS？哪些根本没开？
select
  c.relname                                            as 表名,
  c.relrowsecurity                                     as RLS已开启,
  c.relforcerowsecurity                                as 强制RLS,
  (select count(*) from pg_policies p
    where p.schemaname = 'public' and p.tablename = c.relname) as 策略数,
  case when not c.relrowsecurity then '⚠️ 未开启，anon key 可直读直写'
       when c.relrowsecurity and not exists (
         select 1 from pg_policies p
         where p.schemaname='public' and p.tablename=c.relname) then '⚠️ 开了但零策略，等于全锁'
       else 'ok' end                                   as 状态
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by c.relrowsecurity, c.relname;

-- ② 每张表的策略明细
select tablename as 表名, policyname as 策略名, cmd as 命令,
       roles as 适用角色, qual as 读条件, with_check as 写校验
from pg_policies
where schemaname = 'public'
order by tablename, cmd, policyname;

-- ③ 哪些表给了 anon 读写权限（前端用的是 publishable key，等于 anon 角色）
select table_name as 表名,
       string_agg(distinct privilege_type, ', ' order by privilege_type) as anon可做
from information_schema.role_table_grants
where table_schema = 'public' and grantee = 'anon'
group by table_name
order by table_name;

-- ④ 视图是否走调用者权限（security_invoker），false = 用创建者权限，会绕过 RLS
select c.relname as 视图名,
       coalesce(array_to_string(c.reloptions, ','), '(默认)') as 选项,
       case when coalesce(array_to_string(c.reloptions, ','), '') like '%security_invoker=true%'
            then 'ok' else '⚠️ 绕过 RLS' end as 状态
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'v'
order by c.relname;

-- ⑤ SECURITY DEFINER 函数里，谁没设 search_path（可被 schema 劫持）
select p.proname as 函数名,
       pg_get_function_identity_arguments(p.oid) as 参数,
       coalesce(array_to_string(p.proconfig, ','), '(未设置)') as 配置,
       case when p.proconfig is null or not exists (
              select 1 from unnest(p.proconfig) x where x like 'search_path=%')
            then '⚠️ 缺 search_path' else 'ok' end as 状态
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef = true
order by 状态, p.proname;

-- ⑥ 护照接口当前状态：旧签名是否还在
select p.proname as 函数名,
       pg_get_function_identity_arguments(p.oid) as 参数,
       p.prosecdef as 是SECURITY_DEFINER,
       array_to_string(p.proacl, ' | ') as 执行权限
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('get_customer_passport', 'issue_passport_token');

-- ⑦ 最近有没有人用 anon 身份直接读过客户表（有 pg_stat 才有数据，没有就算了）
select relname as 表名, seq_scan as 全表扫描次数, n_tup_ins as 插入, n_tup_upd as 更新, n_tup_del as 删除
from pg_stat_user_tables
where schemaname = 'public'
order by seq_scan desc
limit 20;