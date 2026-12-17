-- ============================================================
-- 诊断：新建订单报「保存失败：total_amount 非法」
-- 场景：旧料抵扣 > 商品原价 → 负单（应退客户），被服务端拦下
-- 用法：Supabase → SQL Editor → 整段执行 → 把三个结果块都贴回来
-- ============================================================

-- 【1】orders 表上跟 total_amount 有关的 CHECK 约束
select
  '①约束' as 分类,
  conname as 名称,
  pg_get_constraintdef(oid) as 定义
from pg_constraint
where conrelid = 'public.orders'::regclass
order by conname;

-- 【2】orders 表上的触发器（非内部）
select
  '②触发器' as 分类,
  tgname as 名称,
  pg_get_triggerdef(oid) as 定义
from pg_trigger
where tgrelid = 'public.orders'::regclass
  and not tgisinternal
order by tgname;

-- 【3】开单相关函数里出现 total_amount 或「非法」的源码行（一眼看出是谁在拦）
select
  '③函数源码' as 分类,
  p.proname as 名称,
  line as 定义
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
cross join lateral unnest(string_to_array(pg_get_functiondef(p.oid), E'\n')) as line
where n.nspname = 'public'
  and p.proname in ('create_order_with_items', 'fn_create_order', 'fn_save_order',
                    'fn_orders_guard', 'fn_orders_audit_commission_snapshot',
                    'fn_commission_base')
  and (line ilike '%非法%' or line ilike '%total_amount%' or line ilike '%raise%' or line ilike '%greatest%')
order by p.proname, line;
