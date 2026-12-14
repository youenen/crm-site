-- ============================================================
-- SOP 任务防重复：只在「待完成」上做部分唯一索引
-- 背景：sop_scan_engine 是「先查重、再插入」两步走，
--       两个定时任务撞车、或上一轮超时重跑时，仍可能插出两条一模一样的任务。
-- 影响面：同一客户 + 同一任务名，未完成任务最多只允许一条。
-- 用法：Supabase Dashboard → SQL Editor，按 ①→②→③→④ 顺序执行。
-- ============================================================

-- ① 先看现在有没有重复（第③步建索引会因重复数据失败，先看这里）
select customer_id,
       task_name,
       count(*)        as 条数,
       min(task_date)  as 最早日期,
       max(task_date)  as 最晚日期
from public.sop_tasks
where status = '待完成'
  and customer_id is not null
group by customer_id, task_name
having count(*) > 1
order by 条数 desc, customer_id;

-- ② 清理重复：每组只保留 id 最小的那条（先跑①确认真的是重复，再放开注释执行）
-- delete from public.sop_tasks t
-- using (
--   select id,
--          row_number() over (partition by customer_id, task_name order by id) as rn
--   from public.sop_tasks
--   where status = '待完成' and customer_id is not null
-- ) d
-- where t.id = d.id and d.rn > 1;

-- ③ 建部分唯一索引
create unique index if not exists uq_sop_tasks_open
  on public.sop_tasks (customer_id, task_name)
  where status = '待完成' and customer_id is not null;

-- ④ 验证
select indexname, indexdef
from pg_indexes
where schemaname = 'public' and tablename = 'sop_tasks'
order by indexname;
