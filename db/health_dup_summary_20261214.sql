-- ============================================================
-- 数据体检 · 一屏汇总版
-- 一张结果表看完 20 项，问题数 > 0 的再回 health_dup_check_20261214.sql 里看明细
-- 只读查询，不改数据。
-- ============================================================

select '① 客户手机号重复' as 检查项, count(*) as 问题数 from (
  select phone from public.customers
  where coalesce(is_deleted, false) = false and coalesce(phone, '') <> ''
  group by phone having count(*) > 1
) t

union all select '② 手机号格式不对' as 检查项, count(*) from public.customers
where coalesce(is_deleted, false) = false and coalesce(phone, '') <> ''
  and phone !~ '^1[3-9][0-9]{9}$'

union all select '③ 客户名是空/占位符', count(*) from public.customers
where coalesce(is_deleted, false) = false
  and (coalesce(trim(name), '') = '' or name in ('未知客户', '散客', '临时客户'))

union all select '④ 同名同生日疑似重复', count(*) from (
  select name, birthday from public.customers
  where coalesce(is_deleted, false) = false
    and coalesce(trim(name), '') <> '' and birthday is not null
  group by name, birthday having count(*) > 1
) t

union all select '⑤ 员工账号重复', count(*) from (
  select user_id from public.staff_roles group by user_id having count(*) > 1
) t

union all select '⑥ 订单号重复', count(*) from (
  select order_no from public.orders group by order_no having count(*) > 1
) t

union all select '⑦ 同客户同日同额多单', count(*) from (
  select customer_id, order_date, total_amount from public.orders
  where coalesce(is_deleted, false) = false and status <> '草稿'
  group by customer_id, order_date, total_amount having count(*) > 1
) t

union all select '⑧ 订单挂在不存在客户上', count(*) from public.orders o
left join public.customers c on c.id = o.customer_id
where o.customer_id is not null and c.id is null

union all select '⑨ 订单明细完全重复', count(*) from (
  select order_id, product_name, quantity, subtotal from public.order_items
  group by order_id, product_name, quantity, subtotal having count(*) > 1
) t

union all select '⑩ 明细挂在不存在订单上', count(*) from public.order_items i
left join public.orders o on o.id = i.order_id
where o.id is null

union all select '⑪ 回收单号重复', count(*) from (
  select order_no from public.gold_recycle_orders group by order_no having count(*) > 1
) t

union all select '⑫ 回收单疑似重复录入', count(*) from (
  select customer_id, recycle_date, total_weight, total_amount from public.gold_recycle_orders
  where coalesce(is_deleted, false) = false
  group by customer_id, recycle_date, total_weight, total_amount having count(*) > 1
) t

union all select '⑬ 回收明细孤儿', count(*) from public.gold_recycle_items i
left join public.gold_recycle_orders r on r.id = i.recycle_id
where r.id is null

union all select '⑭ 回收单金额不平', count(*) from (
  select r.id from public.gold_recycle_orders r
  left join public.gold_recycle_items i on i.recycle_id = r.id
  where coalesce(r.is_deleted, false) = false
  group by r.id, r.total_amount
  having abs(r.total_amount - coalesce(sum(i.amount), 0)) > 0.01
) t

union all select '⑮ 待办任务跨日期堆积', count(*) from (
  select customer_id, task_name from public.sop_tasks
  where status = '待完成'
  group by customer_id, task_name having count(*) > 1
) t

union all select '⑯ 跟进记录完全重复', count(*) from (
  select customer_id, visit_date, content from public.followups
  where coalesce(trim(content), '') <> ''
  group by customer_id, visit_date, content having count(*) > 1
) t

union all select '⑰ 积分流水重复', count(*) from (
  select customer_id, created_at, change_amount from public.points_history
  group by customer_id, created_at, change_amount having count(*) > 1
) t

union all select '⑱ 提醒重复', count(*) from (
  select customer_id, title, due_date from public.reminders
  group by customer_id, title, due_date having count(*) > 1
) t

union all select '⑲ 已删客户仍挂数据', count(*) from public.customers c
where coalesce(c.is_deleted, false) = true
  and (
        exists (select 1 from public.orders o where o.customer_id = c.id and coalesce(o.is_deleted, false) = false)
     or exists (select 1 from public.followups f where f.customer_id = c.id)
     or exists (select 1 from public.sop_tasks s where s.customer_id = c.id and s.status = '待完成')
  )

union all select '⑳ 客户标签关系重复', count(*) from (
  select customer_id, tag_id from public.customer_tags group by customer_id, tag_id having count(*) > 1
) t

union all select '㉑ 标签同名', count(*) from (
  select name from public.tags group by name having count(*) > 1
) t

order by 检查项;
