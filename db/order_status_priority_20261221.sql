-- ============================================================
-- 订单列表：未审核 / 草稿订单置顶
--
-- 排序权重 status_priority（生成列，随 status 自动变化）：
--   1 草稿（draft / 草稿）
--   2 待审核（pending_review / 待审核；兼容历史 pending / 待处理）
--   3 已驳回（rejected / 已驳回，销售需修改后重新提交）
--   4 其他（已完成 / 已取消 / 未知）
-- 同权重内仍按 created_at 倒序（最新的在前）。
--
-- 为什么用生成列：订单列表带 count=exact + range 分页，必须在数据库端
-- 全局排序，前端只能重排当前页，无法把第 2 页的草稿/待审核单提到第 1 页。
--
-- 幂等：可重复执行。
-- 执行位置：Supabase → SQL Editor → 运行一次即可。
-- ============================================================

alter table public.orders
  add column if not exists status_priority smallint
  generated always as (
    case
      when lower(coalesce(status, '')) in ('draft', '草稿') then 1
      when lower(coalesce(status, '')) in ('pending_review', '待审核', 'pending', '待处理') then 2
      when lower(coalesce(status, '')) in ('rejected', '已驳回') then 3
      else 4
    end
  ) stored;

create index if not exists idx_orders_status_priority_created
  on public.orders (status_priority asc, created_at desc)
  where is_deleted = false;

notify pgrst, 'reload schema';

-- 执行结果核对（预期 has_status_priority = true）
select
  exists(
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'orders' and column_name = 'status_priority'
  ) as has_status_priority;