-- ============================================================
-- SOP 待办过多：每日配额 + 同客户去重（存量清理）
-- 2026-12-16
-- 目的：解决「一个客户挂 3-5 条待办」和「一个人名下几百条」
-- 说明：引擎侧改造已写进 edge/sop_scan_engine.ts；
--       这个文件只管两件事：① 设置每日上限  ② 清掉已经堆出来的存量
-- 执行方式：Supabase SQL Editor，一次只跑一段，看到结果再跑下一段
-- ============================================================


-- ------------------------------------------------------------
-- 第 1 步：先看清现状（只查不改）
-- ------------------------------------------------------------
select '当前待完成总数' as 指标, count(*)::text as 数值
  from public.sop_tasks where status = '待完成'
union all
select '分到人头的待完成数',
       count(*)::text
  from public.sop_tasks where status = '待完成' and assignee_user_id is not null
union all
select '被同一客户挂了多条的人数',
       count(*)::text
  from (
    select customer_id
      from public.sop_tasks
     where status = '待完成'
     group by customer_id
    having count(*) > 1
  ) x
union all
select '任务日期跨度（最早）',
       coalesce(min(task_date)::text, '-')
  from public.sop_tasks where status = '待完成';

-- 期望：能直接看出「待完成总数 ÷ 顾问人数」大概是多少条/人


-- ------------------------------------------------------------
-- 第 2 步：设置每人每天上限（默认 8，想多就改数字）
-- 生日 / 纪念日 / 节日 / 积分临期不占这个额度，照常生成
-- ------------------------------------------------------------
insert into public.system_settings (key, value)
values ('sop_daily_cap', '8')
on conflict (key) do update set value = excluded.value;

-- 改完自检
select key, value from public.system_settings where key = 'sop_daily_cap';
-- 期望：1 行，value = 8


-- ------------------------------------------------------------
-- 第 3 步：预览「7 天前还没做完」的过期待办有多少（只查不改）
-- 这些单子早就过了该联系的时候，留着只会淹没今天的待办
-- ------------------------------------------------------------
select count(*) as 将清理条数,
       min(task_date) as 最早日期,
       max(task_date) as 最晚日期
  from public.sop_tasks
 where status = '待完成'
   and task_date < current_date - 7;

-- 期望：得到一个数字，心里有底再删


-- ------------------------------------------------------------
-- 第 4 步：清理过期未完成（做完这一步总量会明显下降）
-- 客户档案、历史跟进记录都不受影响，只删过期的待办本身
-- ------------------------------------------------------------
delete from public.sop_tasks
 where status = '待完成'
   and task_date < current_date - 7;

-- 期望：Delete N rows


-- ------------------------------------------------------------
-- 第 5 步：同客户同一天只留一条（保留优先级最高的那条）
-- 优先级：生日 > 节日 > 积分 > 致谢 > 其他；同级保留 id 最小（最早生成）的那条
-- ------------------------------------------------------------
delete from public.sop_tasks t
using (
  select id,
         row_number() over (
           partition by customer_id, task_date
           order by case
                      when task_name like '%生日%' then 0
                      when task_name like '%节日%' then 1
                      when task_name like '%积分%' then 2
                      when task_name like '%致谢%' then 3
                      else 5
                    end,
                    id
         ) as rn
    from public.sop_tasks
   where status = '待完成'
) d
where t.id = d.id
  and d.rn > 1;

-- 期望：Delete M rows（M 就是「多出来的重复条数」）


-- ------------------------------------------------------------
-- 第 6 步：收尾核对（只查）
-- ------------------------------------------------------------
select count(*) as 待完成总数,
       count(distinct customer_id) as 涉及客户数,
       round(count(*)::numeric / greatest(count(distinct assignee_user_id), 1), 1) as 人均条数
  from public.sop_tasks
 where status = '待完成';

-- 期望：待完成总数 明显下降，人均条数 8 左右或更低


-- ------------------------------------------------------------
-- 回滚说明
-- 第 4、5 步是物理删除，删掉的待办找不回来。
-- 但这些待办本身是引擎生成的派生数据：只要规则还开着、客户还在池子里，
-- 下一轮扫描会重新生成（这次按配额生成，不会再堆）。
-- 所以清理的风险是「短期少了几条提醒」，不是丢客户、丢跟进记录。
-- ------------------------------------------------------------
