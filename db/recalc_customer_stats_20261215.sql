-- =====================================================================
-- 重算 customers.total_spend / order_count
-- 用途：设置页「🩺 一键数据体检」里 ⑦⑧ 两项对不上时，跑这个把客户表的统计字段
--       按订单表重算一遍（触发器漏跑、历史导入脏数据都能修回来）。
-- 口径：只算「已完成」且未删除的订单，与订单页/业绩报表完全一致；
--       待审核、已驳回、草稿一律不计入——算进去会把客单价和复购率全带偏。
-- 用法：Supabase → SQL Editor → 整段粘贴 → Run，返回重算了几行。
-- 安全：只改 total_spend / order_count 两列，不动客户任何其它字段，可反复执行。
-- =====================================================================

create or replace function public.recalc_customer_stats()
returns table (updated_rows bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n bigint := 0;
begin
  with agg as (
    select c.id,
           coalesce(sum(o.total_amount), 0) as s,
           count(o.id)                     as c
      from public.customers c
      left join public.orders o
             on o.customer_id = c.id
            and o.is_deleted = false
            and o.status = '已完成'
     group by c.id
  )
  update public.customers cu
     set total_spend = round(agg.s, 2),
         order_count = agg.c
    from agg
   where cu.id = agg.id
     and (coalesce(cu.total_spend, 0) <> round(agg.s, 2)
          or coalesce(cu.order_count, 0) <> agg.c);

  get diagnostics n = row_count;
  return query select n;
end;
$$;

-- 只有管理员级别的连接才需要执行；前端不调用这个函数
revoke all on function public.recalc_customer_stats() from public, anon, authenticated;

-- 执行后看返回的数字：0 表示本来就一致，>0 表示修好了这么多位客户
select * from public.recalc_customer_stats();
