-- ============================================================
-- 诊断 2：全库找「total_amount 非法」这句话的出处
-- 上一轮已排除：create_order_with_items 函数里没有这句、orders 无相关 CHECK
-- 这一轮：全库扫函数/约束/policies，含「非法」字样的全部列出来
-- 用法：SQL Editor 整段执行，把每个结果块贴回来（空也要说空）
-- ============================================================

-- 【A】所有业务函数里含「非法」的（不含系统 schema）
select
  'A函数' as 分类,
  n.nspname || '.' || p.proname as 名称,
  p.proargnames::text as 参数名
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
  and p.prokind = 'f'
  and pg_get_functiondef(p.oid) ilike '%非法%';

-- 【B】所有 CHECK 约束里含「非法」的
select
  'B约束' as 分类,
  conrelid::regclass::text as 表,
  conname as 名称,
  pg_get_constraintdef(oid) as 定义
from pg_constraint
where pg_get_constraintdef(oid) ilike '%非法%';

-- 【C】所有跟订单有关的 CHECK 约束（看有没有拦负数的）
select
  'C订单约束' as 分类,
  conrelid::regclass::text as 表,
  conname as 名称,
  pg_get_constraintdef(oid) as 定义
from pg_constraint
where contype = 'c'
  and conrelid::regclass::text like '%order%'
order by 表, 名称;

-- 【D】orders 金额列的物理定义（有没有 unsigned 之类的限制）
select
  'D列定义' as 分类,
  column_name as 列,
  data_type as 类型,
  numeric_precision as 精度,
  numeric_scale as 小数位,
  is_nullable as 可空,
  column_default as 默认值
from information_schema.columns
where table_schema = 'public'
  and table_name = 'orders'
  and column_name in ('total_amount', 'original_amount', 'trade_in_amount', 'rounding_amount');

-- 【E】orders 表的 RLS 策略（WITH CHECK 是否卡金额）
select
  'E策略' as 分类,
  policyname as 名称,
  cmd as 动作,
  with_check as with_check
from pg_policies
where schemaname = 'public' and tablename = 'orders'
order by cmd, policyname;
