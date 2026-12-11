-- =====================================================================
--  安全加固脚本  ·  2026-12-12（修订版 v2，修 42883 类型报错 + 加索引段）
--  整份可重复执行（幂等）。顺序：第 0 段看类型 → 1 → 2 → 3/4 → 5 → 6
--  在 Supabase SQL Editor 执行。执行前先跑 security_audit_20261212.sql
-- =====================================================================


-- =====================================================================
--  第 0 段：先确认列类型（只读，跑完看一眼结果再继续）
--  起因：员工 ID 在不同表里既有 uuid 也有 text，直接比较会报
--        42883 operator does not exist: text = uuid
-- =====================================================================
select table_name as 表名, column_name as 列名, data_type as 类型
from information_schema.columns
where table_schema = 'public'
  and (   (table_name = 'staff_roles'         and column_name = 'user_id')
       or (table_name = 'customers'           and column_name in ('owner_id', 'last_visit_staff_id'))
       or (table_name = 'customer_query_logs' and column_name = 'operator_id')
       or (table_name = 'orders'              and column_name in ('staff_user_id', 'source_order_staff_id')))
order by table_name, column_name;

-- 顺便确认护照函数装到哪一步了（上一轮报错是否把第 1 段回滚了）
select p.proname as 函数名,
       pg_get_function_identity_arguments(p.oid) as 参数
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('get_customer_passport', 'issue_passport_token')
order by 1, 2;


-- =====================================================================
--  第 1 段：客户护照改签名令牌（最重要，防止遍历客户 ID 拖库）
--  改动后老链接 h5.html?cid=123 立即失效，必须重新生成带 t= 的新链接
-- =====================================================================

-- 1.1 私有 schema 存签名密钥（anon / authenticated 都读不到）
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to postgres, service_role;

create table if not exists private.app_secrets (
  name       text primary key,
  value      text not null,
  created_at timestamptz not null default now()
);
revoke all on private.app_secrets from public, anon, authenticated;

insert into private.app_secrets (name, value)
select 'passport_hmac', encode(gen_random_bytes(32), 'hex')
where not exists (select 1 from private.app_secrets where name = 'passport_hmac');

-- 1.2 HMAC 计算（只在 private schema 内可见）
create or replace function private.hmac_hex(p_msg text)
returns text
language sql
security definer
set search_path = public, extensions, pg_temp
as $$
  select encode(
    hmac(p_msg, (select value from private.app_secrets where name = 'passport_hmac'), 'sha256'),
    'hex'
  );
$$;
revoke all on function private.hmac_hex(text) from public, anon, authenticated;

-- 1.3 发令牌：只有该客户的归属顾问 / 接待顾问 / 管理角色能拿到
drop function if exists public.issue_passport_token(bigint, integer);
create or replace function public.issue_passport_token(p_id bigint, p_days integer default 7)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_exp  bigint;
  v_role text;
  v_ok   boolean;
  v_days integer;
begin
  if auth.uid() is null then
    raise exception '未登录，无法生成护照链接';
  end if;

  select role into v_role
  from public.staff_roles
  where user_id = auth.uid() and is_active is not false;

  if v_role is null then
    raise exception '账号不可用';
  end if;

  select exists (
    select 1 from public.customers c
    where c.id = p_id
      and c.is_deleted = false
      and (
        c.owner_id = auth.uid()
        or coalesce(c.last_visit_staff_id::text, '') = auth.uid()::text
        or v_role in ('超级管理员', '店长', '财务')
      )
  ) into v_ok;

  if not v_ok then
    raise exception '无权为该客户生成护照链接';
  end if;

  v_days := greatest(1, least(coalesce(p_days, 7), 365));
  v_exp := extract(epoch from (now() + make_interval(days => v_days)))::bigint;

  return v_exp::text || '.' || private.hmac_hex(p_id::text || '|' || v_exp::text);
end;
$$;

revoke all on function public.issue_passport_token(bigint, integer) from public, anon;
grant execute on function public.issue_passport_token(bigint, integer) to authenticated;

-- 1.4 护照读取：必须先验令牌，验不过直接报错，不再返回任何数据行
drop function if exists public.get_customer_passport(bigint);

create or replace function public.get_customer_passport(p_id bigint, p_token text)
returns table(
  id bigint, name text, current_points integer, member_card_no text,
  gender text, vip_level text, recent_items text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_exp_text text;
  v_sig      text;
  v_exp      bigint;
begin
  if coalesce(p_token, '') = '' then
    raise exception '链接不完整，请联系您的专属顾问重新获取';
  end if;

  v_exp_text := split_part(p_token, '.', 1);
  v_sig      := split_part(p_token, '.', 2);

  if v_exp_text !~ '^[0-9]{1,12}$' or v_sig !~ '^[0-9a-f]{64}$' then
    raise exception '链接无效，请联系您的专属顾问重新获取';
  end if;

  v_exp := v_exp_text::bigint;
  if v_exp < extract(epoch from now())::bigint then
    raise exception '链接已过期，请联系您的专属顾问重新获取';
  end if;

  if v_sig <> private.hmac_hex(p_id::text || '|' || v_exp_text) then
    raise exception '链接无效，请联系您的专属顾问重新获取';
  end if;

  return query
  select c.id,
         c.name::text,
         coalesce(c.current_points, 0)::integer,
         c.member_card_no::text,
         c.gender::text,
         (case when c.total_spend >= 50000 then '黑金 VIP'
               when c.total_spend >= 20000 then '白金 VIP'
               else '黄金 VIP' end)::text,
         coalesce((select string_agg(product_name, '、')
                   from (select product_name from order_items oi
                         join orders o on oi.order_id = o.id
                         where o.customer_id = c.id and o.status = '已完成'
                         order by oi.id desc limit 3) t), '暂无购买记录')::text
  from public.customers c
  where c.id = p_id and c.is_deleted = false;
end;
$$;

revoke all on function public.get_customer_passport(bigint, text) from public;
grant execute on function public.get_customer_passport(bigint, text) to anon, authenticated;


-- =====================================================================
--  第 2 段：员工表写保护（防前端直连把自己改成超管）
--  背景：app-system.js / app-message.js 会直接 update staff_roles，
--        没有这道触发器，销售拿着 anon key 就能把 role 改成超级管理员
-- =====================================================================
create or replace function public.guard_staff_roles_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claims   text;
  v_jwt_role text;
  v_my_role  text;
begin
  -- SQL Editor / 迁移脚本 / 内部角色：放行
  if session_user in ('postgres', 'supabase_admin', 'supabase_storage_admin') then
    return new;
  end if;

  -- 云函数用 service_role，天然可信
  v_claims := current_setting('request.jwt.claims', true);
  if v_claims is not null and length(v_claims) > 2 then
    v_jwt_role := v_claims::jsonb ->> 'role';
  end if;
  if v_jwt_role = 'service_role' then
    return new;
  end if;

  select role into v_my_role from public.staff_roles where user_id = auth.uid();
  if v_my_role = '超级管理员' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    raise exception '无权新增员工账号，请用员工管理';
  end if;

  if new.role is distinct from old.role then
    raise exception '无权修改员工角色';
  end if;
  if new.is_active is distinct from old.is_active then
    raise exception '无权启用或停用账号';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_staff_roles on public.staff_roles;
create trigger trg_guard_staff_roles
before insert or update on public.staff_roles
for each row execute function public.guard_staff_roles_write();


-- =====================================================================
--  第 3 段：视图改 security_invoker（不再用创建者权限绕过 RLS）
--  跑完请验证：旧料回收汇总页、BI 相关页面数据是否还在
--  回滚：alter view 视图名 reset (security_invoker);
-- =====================================================================
do $$
declare r record;
begin
  for r in select schemaname, viewname from pg_views where schemaname = 'public' loop
    execute format('alter view %I.%I set (security_invoker = true)', r.schemaname, r.viewname);
    raise notice '已设置 security_invoker：%', r.viewname;
  end loop;
end $$;


-- =====================================================================
--  第 4 段：SECURITY DEFINER 函数统一补 search_path
--  防的是「有人建个同名函数/表劫持执行路径」
-- =====================================================================
do $$
declare
  r record;
  v_path text := 'public, extensions, pg_temp';
begin
  for r in
    select p.oid::regprocedure as sig, p.proname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.prokind = 'f'
      and (p.proconfig is null
           or not exists (select 1 from unnest(p.proconfig) x where x like 'search_path=%'))
  loop
    execute format('alter function %s set search_path = %s', r.sig, v_path);
    raise notice '已补 search_path：%', r.proname;
  end loop;
end $$;


-- =====================================================================
--  第 5 段：核心表 RLS（逐条确认后再跑，跑完必须回归对应页面）
--  说明：云函数走 service_role，不受 RLS 约束；
--        这一段只影响「前端拿 publishable key 直连」的读写。
--  注意：策略里写成 coalesce((select get_user_role()), '')，
--        外层套一层子查询会让它变成一次性求值（InitPlan），
--        而不是每行都调一次 —— 这是 staff_roles 被扫 1 亿次的根因。
-- =====================================================================

-- 5.1 操作日志：只许超管/店长看，写入仍由云函数负责
alter table if exists public.operation_logs enable row level security;
drop policy if exists operation_logs_select_admin on public.operation_logs;
create policy operation_logs_select_admin on public.operation_logs
  for select to authenticated
  using (coalesce((select get_user_role()), '') in ('超级管理员', '店长'));

-- 5.2 查客审计：谁能看谁看自己的，管理角色看全店
alter table if exists public.customer_query_logs enable row level security;
drop policy if exists customer_query_logs_select on public.customer_query_logs;
create policy customer_query_logs_select on public.customer_query_logs
  for select to authenticated
  using (
    coalesce(operator_id::text, '') = (select auth.uid())::text
    or coalesce((select get_user_role()), '') in ('超级管理员', '店长')
  );
drop policy if exists customer_query_logs_insert on public.customer_query_logs;
create policy customer_query_logs_insert on public.customer_query_logs
  for insert to authenticated
  with check (coalesce(operator_id::text, '') = (select auth.uid())::text);

-- 5.3 系统设置：所有人都要读（BI/下单要取系数），只有管理角色能改
alter table if exists public.system_settings enable row level security;
drop policy if exists system_settings_select on public.system_settings;
create policy system_settings_select on public.system_settings
  for select to authenticated using (true);
drop policy if exists system_settings_write_admin on public.system_settings;
create policy system_settings_write_admin on public.system_settings
  for all to authenticated
  using (coalesce((select get_user_role()), '') in ('超级管理员', '店长'))
  with check (coalesce((select get_user_role()), '') in ('超级管理员', '店长'));

-- 5.4 客户表：清掉语义重复的那条策略，只留一条读规则
drop policy if exists cust_select_policy on public.customers;
drop policy if exists select_customers on public.customers;
create policy customers_select on public.customers
  for select to authenticated
  using (
    coalesce((select get_user_role()), '') in ('超级管理员', '店长', '财务')
    or (is_deleted = false and owner_id = (select auth.uid()))
    or (is_deleted = false and coalesce(last_visit_staff_id::text, '') = (select auth.uid())::text)
    or (is_deleted = false and owner_id is null)
  );


-- =====================================================================
--  第 6 段：性能——staff_roles 被全表扫描 1.04 亿次
--  原因：每条 RLS 策略都会调 get_user_role() → select ... where user_id = auth.uid()
--        staff_roles.user_id 上没有索引，每调一次就顺序扫一遍
--  建索引即可，业务代码不用动。列不存在的会跳过，不会中断脚本
-- =====================================================================
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('staff_roles', 'user_id'),
      ('messages',    'user_id'),
      ('reminders',   'user_id'),
      ('sop_tasks',   'staff_id'),
      ('customers',   'owner_id'),
      ('customers',   'last_visit_staff_id'),
      ('orders',      'customer_id'),
      ('orders',      'staff_user_id')
    ) as t(tbl, col)
  loop
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = r.tbl and column_name = r.col
    ) then
      execute format('create index if not exists idx_%s_%s on public.%I (%I)',
                     r.tbl, r.col, r.tbl, r.col);
      raise notice '已建索引：%.%', r.tbl, r.col;
    else
      raise notice '跳过（列不存在）：%.%', r.tbl, r.col;
    end if;
  end loop;
end $$;

-- staff_roles 是 uuid 列时，再补一个表达式索引兜住 ::text 比较
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'staff_roles'
      and column_name = 'user_id' and data_type = 'uuid'
  ) then
    execute 'create index if not exists idx_staff_roles_user_id_tx on public.staff_roles ((user_id::text))';
    raise notice '已建表达式索引：staff_roles(user_id::text)';
  end if;
end $$;


-- =====================================================================
--  跑完自检
-- =====================================================================
select '护照旧签名已删除' as 检查项,
       case when count(*) = 0 then 'ok' else '⚠️ 仍存在单参数版本' end as 结果
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'get_customer_passport'
  and pg_get_function_identity_arguments(p.oid) = 'bigint';

select '员工表触发器' as 检查项,
       case when count(*) = 1 then 'ok' else '⚠️ 触发器没建上' end as 结果
from pg_trigger where tgname = 'trg_guard_staff_roles';

-- 让新建的索引立刻生效（不等 autovacuum）
analyze public.staff_roles;
analyze public.customers;
analyze public.orders;

select '客户表策略' as 检查项, policyname as 策略名, qual as 读条件
from pg_policies where schemaname = 'public' and tablename = 'customers';