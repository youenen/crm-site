-- ============================================================
-- 客户「最近更新」筛选：为 customers 增加 updated_at 并自动维护
--
-- 用途：客户列表「🕒 最近更新（近7天）」按资料最后更新时间筛选并倒序展示。
-- 触发时机：新增客户时写入默认值；之后任何对 customers 的更新
--          （编辑资料、转移归属、跟进/接待回写 last_visit、积分变动等）
--          都会自动刷新 updated_at。
--
-- 幂等：可重复执行；已有 updated_at 列不会覆盖历史值，只补 NULL。
-- 执行位置：Supabase → SQL Editor → 运行一次即可。
-- ============================================================

alter table public.customers
  add column if not exists updated_at timestamptz;

-- 存量客户：没有更新时间的先用建档时间兜底，避免出现 NULL 无法比较
update public.customers
   set updated_at = coalesce(created_at, now())
 where updated_at is null;

alter table public.customers
  alter column updated_at set default now();

create or replace function public.fn_customers_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_customers_touch_updated_at on public.customers;
create trigger trg_customers_touch_updated_at
before update on public.customers
for each row execute function public.fn_customers_touch_updated_at();

create index if not exists idx_customers_updated_at
  on public.customers (updated_at desc)
  where is_deleted = false;

-- 让 PostgREST 立即识别新列/索引
notify pgrst, 'reload schema';

-- 执行结果核对（预期 has_updated_at = true，trigger 存在）
select
  exists(
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'customers' and column_name = 'updated_at'
  ) as has_updated_at,
  exists(
    select 1 from pg_trigger
     where tgname = 'trg_customers_touch_updated_at' and not tgisinternal
  ) as has_trigger;