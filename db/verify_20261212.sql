-- =====================================================================
--  加固结果总检（只读，一条查询看全）
--  用法：整段贴进 Supabase SQL Editor 执行，把结果表发我
--  期望：全部 ok；出现 ⚠️ 的那行告诉我，我给出对应补救语句
-- =====================================================================
with t as (
  select 1 as 序, '护照双参函数 get_customer_passport(bigint,text)' as 检查项, '>=1' as 期望,
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'get_customer_passport'
        and pg_get_function_identity_arguments(p.oid) = 'bigint, text') as 实际
  union all
  select 2, '护照旧单参函数已删除', '0',
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'get_customer_passport'
        and pg_get_function_identity_arguments(p.oid) = 'bigint')
  union all
  select 3, '发令牌函数 issue_passport_token(bigint,integer)', '>=1',
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'issue_passport_token'
        and pg_get_function_identity_arguments(p.oid) = 'bigint, integer')
  union all
  select 4, '私有密钥表 private.app_secrets', '1',
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'private' and c.relname = 'app_secrets')
  union all
  select 5, '员工表触发器 trg_guard_staff_roles', '1',
    (select count(*) from pg_trigger
      where tgname = 'trg_guard_staff_roles' and not tgisinternal)
  union all
  select 6, '客户表新策略 customers_select', '1',
    (select count(*) from pg_policies
      where schemaname = 'public' and tablename = 'customers' and policyname = 'customers_select')
  union all
  select 7, '客户表旧策略残留（cust_select_policy / select_customers）', '0',
    (select count(*) from pg_policies
      where schemaname = 'public' and tablename = 'customers'
        and policyname in ('cust_select_policy', 'select_customers'))
  union all
  select 8, '查客审计表策略 customer_query_logs', '>=2',
    (select count(*) from pg_policies
      where schemaname = 'public' and tablename = 'customer_query_logs')
  union all
  select 9, '系统设置表策略 system_settings', '>=2',
    (select count(*) from pg_policies
      where schemaname = 'public' and tablename = 'system_settings')
  union all
  select 10, '视图未设 security_invoker 的数量', '0',
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'v'
        and coalesce(array_to_string(c.reloptions, ','), '') not like '%security_invoker=true%')
  union all
  select 11, 'staff_roles 业务索引数量', '>=1',
    (select count(*) from pg_indexes
      where schemaname = 'public' and tablename = 'staff_roles' and indexname like 'idx_%')
)
select 序, 检查项, 期望, 实际,
       case when (期望 = '0'   and 实际 = 0)
              or (期望 = '1'   and 实际 = 1)
              or (期望 = '>=1' and 实际 >= 1)
              or (期望 = '>=2' and 实际 >= 2)
            then 'ok' else '⚠️ 需处理' end as 结论
from t
order by 序;

-- =====================================================================
--  附：客户表现在到底是哪条策略在生效（核对归属规则是否符合预期）
-- =====================================================================
select policyname as 策略名, cmd as 命令, qual as 读条件
from pg_policies
where schemaname = 'public' and tablename = 'customers'
order by policyname;