-- ============================================================
-- 清理 SOP「待完成」任务的跨日期重复（实测 2 组 6 条）
--   · 客户 4010「杨」  任务：重要发展客户二次转化：售后回访+搭配推荐
--     1140@12-11 / 1210@12-12 / 2215@12-13 / 2304@12-14  → 留 2304
--   · 客户 8「黄」     任务：重要保持客户唤醒：发送保养提醒或到店礼邀约
--     2298@12-13 / 2358@12-14                            → 留 2358
-- 成因：holiday / rfm_upgrade 规则按「回看 delay_days 天」去重，delay_days 很小时
--       日期窗口每天前移，未完成的任务落在窗口外，于是每天又生成一条。
--       引擎已加「有未完成任务就不再生成」的补丁，本脚本只清理历史遗留。
-- ============================================================

-- ① 先看要处理哪些（执行前确认：应返回 6 行 —— 其中 2 行保留、4 行待删）
--    保留：2358(黄@12-14)、2304(杨@12-14)    删除：2298(黄@12-13)、2215、1210、1140(杨@12-13/12/11)
select id, customer_id, customer_name, task_name, task_date, assignee_email
from public.sop_tasks
where status = '待完成'
  and (customer_id, task_name) in (
    select customer_id, task_name
    from public.sop_tasks
    where status = '待完成'
    group by customer_id, task_name
    having count(*) > 1
  )
order by customer_id, task_name, task_date desc;


-- ② 清理：同客户同任务名只保留 task_date 最新的一条，其余删除
begin;

delete from public.sop_tasks t
using (
  select id,
         row_number() over (
           partition by customer_id, task_name
           order by task_date desc, id desc
         ) as rn
  from public.sop_tasks
  where status = '待完成'
) d
where t.id = d.id
  and d.rn > 1;

-- 确认删完没有残留（应返回 0 行）
select customer_id, task_name, count(*) as 剩余条数
from public.sop_tasks
where status = '待完成'
group by customer_id, task_name
having count(*) > 1;

-- 上面两步都符合预期再执行这一行提交；否则改成 rollback;
commit;
