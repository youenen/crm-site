-- ============================================================
-- SOP 待办为什么这么多：定位到具体是哪条规则在灌水
-- 2026-12-16
-- 背景：2341 个客户，只有 49 人 90 天内到店、42 人累计消费 ≥5000、8 人带 RFM
-- 猜测：绝大多数客户是「只有名字和手机号」的存量名单，
--       没有到店/成交记录 → 所有沉默类、潜客类规则对他们全部成立
-- 这 5 段一次跑一段，把结果贴回来，我按数字砍规则
-- ============================================================


-- ------------------------------------------------------------
-- ① 谁在灌水：待办按任务名分布（最关键的一段）
-- ------------------------------------------------------------
select task_name as 任务名,
       count(*) as 条数,
       count(distinct customer_id) as 涉及客户,
       round(100.0 * count(*) / sum(count(*)) over (), 1) as 占比百分比
  from public.sop_tasks
 where status = '待完成'
 group by 1
 order by 2 desc;

-- 期望：能一眼看出前 2 条是不是占了 80%
-- 如果「潜客首次联系」「潜客三日跟进」「30-60天未开单」排前面 → 就是它们


-- ------------------------------------------------------------
-- ② 客户档案到底空到什么程度
-- ------------------------------------------------------------
select count(*) as 客户总数,
       count(*) filter (where coalesce(total_spend, 0) = 0
                          and coalesce(order_count, 0) = 0) as 从未成交,
       count(*) filter (where last_visit is null) as 没到店记录,
       count(*) filter (where rfm is null or rfm = '') as 没RFM标签,
       count(*) filter (where birthday is null) as 没生日,
       count(*) filter (where lifecycle is null or lifecycle = '') as 没生命周期,
       count(*) filter (where phone is null or phone = '') as 没手机号
  from public.customers
 where coalesce(is_deleted, false) = false;


-- ------------------------------------------------------------
-- ③ 生命周期分布：多少人卡在「潜客期」出不去
-- ------------------------------------------------------------
select coalesce(nullif(lifecycle, ''), '(空)') as 生命周期,
       count(*) as 人数
  from public.customers
 where coalesce(is_deleted, false) = false
 group by 1
 order by 2 desc;


-- ------------------------------------------------------------
-- ④ 真正有成交的客户有多少（这是 SOP 该服务的真实盘子）
-- ------------------------------------------------------------
select count(distinct customer_id) as 有已完成单的客户数,
       count(*) as 已完成单数,
       min(order_date) as 最早单,
       max(order_date) as 最近单
  from public.orders
 where status = '已完成';


-- ------------------------------------------------------------
-- ⑤ 名单是按月批量导进来的吗（看 created_at 分布）
-- ------------------------------------------------------------
select to_char(created_at, 'YYYY-MM') as 导入月份,
       count(*) as 人数
  from public.customers
 where coalesce(is_deleted, false) = false
 group by 1
 order by 1 desc
 limit 12;

-- 期望：如果某一两个月集中几千人 → 是导入名单，不是自然积累
-- ============================================================
