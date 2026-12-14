-- ============================================================
-- 体检三项非零问题的明细与处理（④ 同名同生日 3 组 / ⑨ 订单明细重复 1 组 / ⑮ 待办堆积 2 组）
-- 全部只读在前，清理语句在后并默认注释。按 ① → ② → ③ 顺序看。
-- ============================================================


-- ============================================================
-- 一、④ 同名同生日疑似重复（3 组）—— 先看清是不是同一个人
-- ============================================================
with dup as (
  select name, birthday
  from public.customers
  where coalesce(is_deleted, false) = false
    and coalesce(trim(name), '') <> ''
    and birthday is not null
  group by name, birthday
  having count(*) > 1
)
select c.id, c.name, c.birthday, c.phone, c.owner_id,
       c.created_at::date       as 建档日,
       c.last_visit             as 最近到店,
       c.total_spend            as 累计消费,
       c.current_points         as 当前积分,
       (select count(*) from public.orders o where o.customer_id = c.id and coalesce(o.is_deleted, false) = false) as 订单数,
       (select count(*) from public.followups f where f.customer_id = c.id) as 跟进数
from public.customers c
join dup d on d.name = c.name and d.birthday = c.birthday
where coalesce(c.is_deleted, false) = false
order by c.name, c.birthday, c.id;

-- 判读：
--   · 手机号相同 → 几乎肯定是同一个人被录了两次，需要合并（把订单/跟进/积分/标签挪到保留的那条上）
--   · 手机号不同 → 可能是同名的两个人（尤其常见姓），**不要动**，最多在备注里区分
-- 合并不做自动 SQL：涉及 6 张表的外键搬迁，建议确认后我按具体 id 写一份一对一脚本给你审。


-- ============================================================
-- 二、⑨ 订单明细完全重复（1 组）—— 先看这单的金额有没有把重复行算进去
-- ============================================================
-- 2.1 重复的明细行是哪几行
with dupitem as (
  select order_id, product_name, quantity, subtotal
  from public.order_items
  group by order_id, product_name, quantity, subtotal
  having count(*) > 1
)
select i.id as 明细id, i.order_id, o.order_no, c.name as 客户, o.order_date,
       i.product_name, i.quantity, i.subtotal
from public.order_items i
join dupitem d on d.order_id = i.order_id and d.product_name = i.product_name
               and d.quantity = i.quantity and d.subtotal = i.subtotal
left join public.orders o on o.id = i.order_id
left join public.customers c on c.id = o.customer_id
order by i.order_id, i.id;

-- 2.2 这单的主单金额 vs 明细合计（判断重复行是否已经计进总额）
with duporder as (
  select order_id from public.order_items
  group by order_id, product_name, quantity, subtotal
  having count(*) > 1
)
select o.id as 订单id, o.order_no, o.total_amount as 主单金额,
       round(coalesce(sum(i.subtotal), 0), 2) as 明细合计,
       round(o.total_amount - coalesce(sum(i.subtotal), 0), 2) as 差额
from public.orders o
join duporder d on d.order_id = o.id
left join public.order_items i on i.order_id = o.id
group by o.id, o.order_no, o.total_amount;

-- 判读：
--   差额 = 0  → 重复行已经计入总额，删掉一行后主单金额要同步减，否则账不平
--   差额 ≠ 0  → 主单金额本来就没算重复那行，直接删多出来的明细行即可
-- 清理（确认后再放开，先保留 id 最小的那条）：
-- delete from public.order_items t
-- using (
--   select id, row_number() over (
--     partition by order_id, product_name, quantity, subtotal order by id
--   ) as rn
--   from public.order_items
-- ) d
-- where t.id = d.id and d.rn > 1;


-- ============================================================
-- 三、⑮ 待办任务跨日期堆积（2 组）—— 同一客户同一任务名有多条未完成
-- ============================================================
select s.customer_id, s.customer_name, s.task_name,
       count(*) as 条数,
       string_agg(s.id::text || '@' || s.task_date::text || '/' || coalesce(s.assignee_email, '无归属'), ' ｜ ' order by s.task_date) as 明细,
       max(c.owner_id::text) as 客户当前归属
from public.sop_tasks s
left join public.customers c on c.id = s.customer_id
where s.status = '待完成'
group by s.customer_id, s.customer_name, s.task_name
having count(*) > 1
order by 条数 desc;

-- 判读：
--   同客户同任务名多条 → 属于冗余，留最近那条（或最早那条），其余删掉。
--   若客户已换归属（客户当前归属 ≠ 任务的 assignee_user_id），说明旧归属的任务没清，
--   这类删掉更合理，业务上不会丢跟进。
-- 清理（确认后再放开，保留 task_date 最新的那条）：
-- delete from public.sop_tasks t
-- using (
--   select id, row_number() over (
--     partition by customer_id, task_name order by task_date desc, id desc
--   ) as rn
--   from public.sop_tasks where status = '待完成'
-- ) d
-- where t.id = d.id and d.rn > 1;
