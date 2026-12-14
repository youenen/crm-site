-- ============================================================
-- 数据体检：重复 / 冗余 / 孤儿数据
-- 用法：Supabase Dashboard → SQL Editor 整段执行（有 service 权限，不受 RLS 限制）
-- 判读：每一段「返回 0 行 = 健康」；有行就说明那类问题存在。
-- 说明：只读查询，不改任何数据。清理语句单独标了注释，确认后再放开。
-- ============================================================


-- ① 客户手机号重复（最要紧：现在按手机号识别老客户，重复会把老客户判成散客 / 档案分裂）
select phone,
       count(*) as 条数,
       string_agg(id::text || ' ' || coalesce(name, '') || ' 归属' || coalesce(owner_id::text, '-'), ' ｜ ' order by id) as 明细
from public.customers
where coalesce(is_deleted, false) = false
  and coalesce(phone, '') <> ''
group by phone
having count(*) > 1
order by 条数 desc, phone;


-- ② 客户手机号格式异常（不是 11 位、含空格横线、全是占位符）
select id, name, phone, owner_id, created_at
from public.customers
where coalesce(is_deleted, false) = false
  and coalesce(phone, '') <> ''
  and phone !~ '^1[3-9][0-9]{9}$'
order by id;


-- ③ 客户名是占位符或为空（这类档案在列表里认不出是谁）
select id, name, phone, owner_id, created_at
from public.customers
where coalesce(is_deleted, false) = false
  and (coalesce(trim(name), '') = '' or name in ('未知客户', '散客', '临时客户'))
order by id;


-- ④ 同姓名 + 同生日，但手机号不同的客户（疑似同一人被录了两次）
select name, birthday, count(*) as 条数,
       string_agg(id::text || '/' || coalesce(phone, '无手机') || '/归属' || coalesce(owner_id::text, '-'), ' ｜ ' order by id) as 明细
from public.customers
where coalesce(is_deleted, false) = false
  and coalesce(trim(name), '') <> ''
  and birthday is not null
group by name, birthday
having count(*) > 1
order by 条数 desc;


-- ⑤ 员工账号重复（同一 auth 用户挂了多条 staff_roles）
select user_id, count(*) as 条数,
       string_agg(id::text || '/' || coalesce(full_name, '') || '/' || coalesce(role, '') || '/active=' || coalesce(is_active::text, '?'), ' ｜ ' order by id) as 明细
from public.staff_roles
group by user_id
having count(*) > 1
order by 条数 desc;


-- ⑥ 订单号重复（正常应该有唯一约束，这里看有没有漏）
select order_no, count(*) as 条数, string_agg(id::text, ',' order by id) as 订单id
from public.orders
group by order_no
having count(*) > 1
order by 条数 desc;


-- ⑦ 同一客户同一天、金额相同、多张有效订单（最常见的重复录入）
select customer_id, order_date, total_amount, count(*) as 条数,
       string_agg(order_no, ' ｜ ' order by order_no) as 单号
from public.orders
where coalesce(is_deleted, false) = false
  and status <> '草稿'
group by customer_id, order_date, total_amount
having count(*) > 1
order by 条数 desc
limit 100;


-- ⑧ 订单挂在不存在的客户上（孤儿单，客户被硬删过会出现）
select o.id, o.order_no, o.customer_id, o.total_amount, o.order_date
from public.orders o
left join public.customers c on c.id = o.customer_id
where o.customer_id is not null and c.id is null
order by o.id;


-- ⑨ 订单明细完全重复（同单同商品同数量同金额，点两次「加一行」会造成）
select order_id, product_name, quantity, subtotal, count(*) as 条数
from public.order_items
group by order_id, product_name, quantity, subtotal
having count(*) > 1
order by 条数 desc, order_id
limit 100;


-- ⑩ 订单明细挂在不存在的订单上
select i.id, i.order_id, i.product_name, i.subtotal
from public.order_items i
left join public.orders o on o.id = i.order_id
where o.id is null
order by i.id;


-- ⑪ 回收单号重复 + 同客户同日同重量同金额的重复单
select '单号重复' as 类型, order_no as 键, count(*) as 条数, string_agg(id::text, ',' order by id) as 单据id
from public.gold_recycle_orders
group by order_no having count(*) > 1

union all

select '疑似重复录入' as 类型,
       customer_id::text || '@' || recycle_date::text as 键,
       count(*) as 条数,
       string_agg(id::text || '/' || round(total_amount, 2) || '元/' || round(total_weight, 2) || 'g', ' ｜ ' order by id) as 单据id
from public.gold_recycle_orders
where coalesce(is_deleted, false) = false
group by customer_id, recycle_date, total_weight, total_amount
having count(*) > 1;


-- ⑫ 回收明细挂在不存在的回收单上
select i.id, i.recycle_id, i.purity, i.weight, i.amount
from public.gold_recycle_items i
left join public.gold_recycle_orders r on r.id = i.recycle_id
where r.id is null
order by i.id;


-- ⑬ 回收单「主单金额 ≠ 明细合计」（凑整记 0 克明细之后应该严格相等，不等就是账不平）
select r.id, r.order_no, r.recycle_date,
       round(r.total_amount, 2) as 主单金额,
       round(coalesce(sum(i.amount), 0), 2) as 明细合计,
       round(r.total_amount - coalesce(sum(i.amount), 0), 2) as 差额
from public.gold_recycle_orders r
left join public.gold_recycle_items i on i.recycle_id = r.id
where coalesce(r.is_deleted, false) = false
group by r.id, r.order_no, r.recycle_date, r.total_amount
having abs(r.total_amount - coalesce(sum(i.amount), 0)) > 0.01
order by abs(r.total_amount - coalesce(sum(i.amount), 0)) desc;


-- ⑭ 同一个客户、同一个任务名，有多条「待完成」任务（跨日期堆积，属于冗余）
select customer_id, task_name, count(*) as 条数,
       string_agg(id::text || '@' || task_date::text, ',' order by task_date) as 任务id
from public.sop_tasks
where status = '待完成'
group by customer_id, task_name
having count(*) > 1
order by 条数 desc
limit 100;

-- 清理（确认后再放开）：同一客户同一任务名只留最早那条待完成
-- delete from public.sop_tasks t
-- using (
--   select id, row_number() over (partition by customer_id, task_name order by id) as rn
--   from public.sop_tasks where status = '待完成'
-- ) d
-- where t.id = d.id and d.rn > 1;


-- ⑮ 跟进记录完全重复（同客户同拜访日同内容，多因连点保存）
select customer_id, visit_date, content, count(*) as 条数,
       string_agg(id::text, ',' order by id) as 记录id
from public.followups
where coalesce(trim(content), '') <> ''
group by customer_id, visit_date, content
having count(*) > 1
order by 条数 desc
limit 100;


-- ⑯ 积分流水重复（同客户同一时刻同一变动，多因重复提交）
select customer_id, created_at, change_amount, count(*) as 条数
from public.points_history
group by customer_id, created_at, change_amount
having count(*) > 1
order by 条数 desc
limit 100;


-- ⑰ 提醒重复（同客户同标题同到期日）
select customer_id, title, due_date, count(*) as 条数,
       string_agg(id::text, ',' order by id) as 提醒id
from public.reminders
group by customer_id, title, due_date
having count(*) > 1
order by 条数 desc
limit 100;


-- ⑲ 两张客户标签表各有多少行（代码里前端写 customer_tags、app_api 读 customer_tags_rel，
--    如果 rel 是空的或行数差很多，说明有一张是历史残留，接口里返回的标签会一直是空）
select 'customer_tags' as 表, count(*) as 行数 from public.customer_tags
union all
select 'customer_tags_rel', count(*) from public.customer_tags_rel;


-- ⑳ customer_tags 内部重复的「客户-标签」对
select customer_id, tag_id, count(*) as 条数
from public.customer_tags
group by customer_id, tag_id
having count(*) > 1
order by 条数 desc
limit 100;


-- ㉑ 标签表里同名标签（会造成同一个标签出现两次、筛选分裂）
select name, count(*) as 条数, string_agg(id::text, ',' order by id) as 标签id
from public.tags
group by name
having count(*) > 1
order by 条数 desc;


-- ㉒ 已软删除的客户还挂着未删订单 / 跟进 / 任务（删客户没删干净会留冗余）
select c.id, c.name, c.phone,
       (select count(*) from public.orders o where o.customer_id = c.id and coalesce(o.is_deleted, false) = false) as 有效订单数,
       (select count(*) from public.followups f where f.customer_id = c.id) as 跟进数,
       (select count(*) from public.sop_tasks s where s.customer_id = c.id and s.status = '待完成') as 待办数
from public.customers c
where coalesce(c.is_deleted, false) = true
order by 有效订单数 desc, 跟进数 desc
limit 100;
