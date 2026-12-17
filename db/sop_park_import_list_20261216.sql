-- ============================================================
-- 把 11 月导入的 2318 人划出每日待办，转成单独外呼名单
-- 2026-12-16
-- 判断依据：2026-11 一次性导入 2318 人，12 月新增 23 人；
--          全部客户 2341，只有 49 人有 90 天内到店、42 人累计消费 ≥5000
-- 结论：这 2318 人没有交易历史，所有沉默/潜客类规则对他们全部成立，
--       所以一天能堆出 2363 条待办。他们需要的是外呼节奏，不是每日待办。
--
-- 口径：建档早于 sop_no_order_cutoff（默认 2026-12-01）且从未成交 → 划出
--       生日 / 纪念日 / 节日 类任务不受影响（该祝福的照常祝福）
--
-- 一次跑一段，①③⑤ 是只查不改，②④ 会改数据
-- ============================================================


-- ------------------------------------------------------------
-- ① 先落配置：引擎读它来决定谁被划出（只写一行配置，不动业务数据）
-- ------------------------------------------------------------
insert into public.system_settings (key, value)
values ('sop_no_order_cutoff', '2026-12-01')
on conflict (key) do update set value = excluded.value;

select key, value from public.system_settings
 where key in ('sop_daily_cap', 'sop_no_order_cutoff');

-- 期望：2 行，8 和 2026-12-01
-- 想把他们放回来：把 value 改成 '2000-01-01'，或删掉这行配置


-- ------------------------------------------------------------
-- ② 预览：有多少待办属于这批名单（只查不改）
-- ------------------------------------------------------------
select count(*) as 将划走的待办数,
       count(distinct t.customer_id) as 涉及客户数
  from public.sop_tasks t
  join public.customers c on c.id = t.customer_id
 where t.status = '待完成'
   and coalesce(c.order_count, 0) = 0
   and c.created_at::date < date '2026-12-01'
   and t.task_name not like '%生日%'
   and t.task_name not like '%节日%';

-- 期望：2200 左右（占 2363 的绝大部分）


-- ------------------------------------------------------------
-- ③ 预览：划走之后还剩多少待办（只查不改）
-- ------------------------------------------------------------
select task_name as 任务名, count(*) as 条数
  from public.sop_tasks t
  join public.customers c on c.id = t.customer_id
 where t.status = '待完成'
   and not (
         coalesce(c.order_count, 0) = 0
     and c.created_at::date < date '2026-12-01'
     and t.task_name not like '%生日%'
     and t.task_name not like '%节日%'
   )
 group by 1
 order by 2 desc;

-- 期望：只剩几十条，都是真正有交易或节点的客户


-- ------------------------------------------------------------
-- ④ 执行划走（真删待办，不动客户档案）
-- ------------------------------------------------------------
delete from public.sop_tasks t
using public.customers c
where c.id = t.customer_id
  and t.status = '待完成'
  and coalesce(c.order_count, 0) = 0
  and c.created_at::date < date '2026-12-01'
  and t.task_name not like '%生日%'
  and t.task_name not like '%节日%';

-- 期望：Delete 2200+ rows


-- ------------------------------------------------------------
-- ⑤ 外呼名单：按顾问分组，带序号（只查）
-- 每人按序号往下打，一天 20 个，2318 人 / 5 人 ≈ 每人 464 条＝23 个工作日
-- ------------------------------------------------------------
select s.full_name as 归属顾问,
       count(*) as 名单人数,
       count(*) filter (where c.last_visit is null) as 从没来过
  from public.customers c
  left join public.staff_roles s on s.user_id = c.owner_id
 where coalesce(c.is_deleted, false) = false
   and coalesce(c.order_count, 0) = 0
   and c.created_at::date < date '2026-12-01'
 group by 1
 order by 2 desc;

-- 期望：5 行左右，看到每个人手里压了多少存量


-- ------------------------------------------------------------
-- ⑥ 外呼名单明细（导出用：结果区右上角 → 下载 CSV）
-- ------------------------------------------------------------
select s.full_name as 归属顾问,
       row_number() over (partition by c.owner_id order by c.id) as 序号,
       c.name as 客户姓名,
       c.phone as 手机号,
       case when c.last_visit is null then '从没来过'
            else c.last_visit::text end as 上次到店,
       coalesce(c.total_spend, 0) as 累计消费
  from public.customers c
  left join public.staff_roles s on s.user_id = c.owner_id
 where coalesce(c.is_deleted, false) = false
   and coalesce(c.order_count, 0) = 0
   and c.created_at::date < date '2026-12-01'
 order by 1, 2
 limit 500;

-- 先导 500 条够打一个月，打完再导下一批（改 limit / 加 offset）


-- ------------------------------------------------------------
-- ⑦ 收尾核对
-- ------------------------------------------------------------
select count(*) as 待完成总数,
       count(distinct customer_id) as 涉及客户数,
       count(distinct assignee_user_id) as 涉及顾问
  from public.sop_tasks
 where status = '待完成';

-- 期望：几十条


-- ============================================================
-- 说明
-- ① 这次删的是「待办」，客户档案、跟进记录、订单全部不动。
-- ② 引擎侧已加同口径闸门：以后每轮扫描，这批人不再生成日常待办，
--    但生日 / 纪念日 / 节日照常生成 —— 不会因为划去外呼就漏掉客户生日。
-- ③ 想撤回来：把 ① 里 value 改成 '2000-01-01'，下一轮扫描他们就回来了。
-- ============================================================
