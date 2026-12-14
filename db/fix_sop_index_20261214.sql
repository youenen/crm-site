-- ============================================================
-- SOP 任务防重复索引 —— 核对记录（2026-12-14 已在线上确认存在）
--
-- 线上实际定义：
--   CREATE UNIQUE INDEX uq_sop_tasks_open
--     ON public.sop_tasks USING btree (customer_id, task_name, task_date)
--     WHERE (status = '待完成');
--
-- 为什么保留 task_date：
--   · 日报类任务（生日当天、节日当天等）每天一条，带日期才不会因为
--     昨天那条没完成，把今天该生成的任务挡掉；
--   · 生命周期类任务「有未完成任务就不再生成」由扫描引擎自己的查重查询兜住，
--     不需要靠索引去拦。
--   所以这个定义比去掉 task_date 的版本更稳妥，不需要改。
--
-- 本文件只保留核对用途，不需要再执行建索引。重复数据也不可能存在：
-- 唯一索引建表时若已有重复行会直接创建失败。
-- ============================================================

-- 核对索引是否在位
select indexname, indexdef
from pg_indexes
where schemaname = 'public' and tablename = 'sop_tasks'
order by indexname;

-- 如果哪天怀疑引擎重复建了任务，跑这段（正常应该返回 0 行）
select customer_id,
       task_name,
       task_date,
       count(*) as 条数
from public.sop_tasks
where status = '待完成'
  and customer_id is not null
group by customer_id, task_name, task_date
having count(*) > 1;
