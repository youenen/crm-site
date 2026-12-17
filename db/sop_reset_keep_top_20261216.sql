-- ============================================================
-- SOP 待办一次性压降：2363 条 → 约 40 条
-- 2026-12-16
-- 现状：待完成 2363 条 / 涉及客户 1582 / 5 个顾问 → 人均 472 条
-- 目标：每人每天只留 8 条高分，生日节日不占额度
--
-- ★ 执行顺序：先把 edge/sop_scan_engine.ts 部署好，再跑这个脚本。
--   反过来的话，当天晚些的定时任务会按老逻辑再灌满一次。
--
-- ★ 只删「待完成」的待办本身，不动客户档案、不动跟进记录。
--   删掉的任务引擎下一轮会按配额重新生成。
-- ============================================================


-- ------------------------------------------------------------
-- 第 1 步：分布诊断（只查）
-- ------------------------------------------------------------
select case when task_date = current_date then 'A 今天'
            when task_date > current_date - 7 then 'B 近 7 天'
            when task_date > current_date - 30 then 'C 8-30 天前'
            else 'D 更早' end as 区间,
       count(*) as 条数
  from public.sop_tasks
 where status = '待完成'
 group by 1
 order by 1;

-- 期望：看清 2363 条里有多少是今天堆的


-- ------------------------------------------------------------
-- 第 2 步：按顾问分布（只查）
-- ------------------------------------------------------------
select coalesce(s.full_name, t.assignee_user_id::text, '未分配') as 顾问,
       count(*) as 条数,
       count(*) filter (where t.task_date = current_date) as 其中今天
  from public.sop_tasks t
  left join public.staff_roles s on s.user_id = t.assignee_user_id
 where t.status = '待完成'
 group by 1
 order by 2 desc;

-- 期望：5 行左右，每行都是几百条


-- ------------------------------------------------------------
-- 第 3 步：预览瘦身后剩多少（只查，这一步不出结果就别往下走）
-- 规则：同客户同一天只留一条（生日/节日优先）
--       然后每人每天只留 8 条高分（生日/节日直通，不占这 8 条）
-- 打分口径与引擎 scoreCandidate 完全一致
-- ------------------------------------------------------------
with scored as (
  select t.id,
         t.customer_id,
         t.task_date,
         coalesce(t.assignee_user_id::text, 'pool') as uid,
         case when t.task_name like '%生日%' or t.task_name like '%节日%'
              then 1 else 0 end as is_event,
         ( case when t.task_name like '%生日%' then 30
                when t.task_name like '%节日%' then 28
                when t.task_name like '%积分%' then 28
                when t.task_name like '%升级%' then 22
                else 0 end
         + case when c.rfm like '%重要价值%' then 25
                when c.rfm like '%重要发展%' then 20
                when c.rfm like '%重要保持%' then 18
                when c.rfm like '%重要挽留%' then 15
                when c.rfm is null then 0
                else 5 end
         + case when coalesce(c.total_spend, 0) >= 50000 then 20
                when coalesce(c.total_spend, 0) >= 20000 then 12
                when coalesce(c.total_spend, 0) > 0 then 6
                else 0 end
         + case when c.last_visit is null then 0
                when current_date - c.last_visit::date between 61 and 120 then 20
                when current_date - c.last_visit::date between 30 and 60 then 15
                when current_date - c.last_visit::date > 120 then 10
                else 0 end
         ) as score
    from public.sop_tasks t
    left join public.customers c on c.id = t.customer_id
   where t.status = '待完成'
),
dedup as (
  select distinct on (customer_id, task_date)
         id, uid, task_date, is_event, score
    from scored
   order by customer_id, task_date, is_event desc, score desc, id
),
ranked as (
  select id, uid, task_date, is_event,
         case when is_event = 1 then 0
              else row_number() over (
                     partition by uid, task_date, is_event
                     order by score desc, id
                   ) end as rn
    from dedup
)
select (select count(*) from dedup)                            as 同客户去重后,
       (select count(*) from ranked where is_event = 1 or rn <= 8) as 预计保留,
       (select count(*) from ranked where is_event = 0 and rn > 8) as 预计删除;

-- 期望：预计保留 40-80 条左右（40 = 5 人 × 8 条，多出来的是生日节日）


-- ------------------------------------------------------------
-- 第 4 步：执行瘦身（真删，删的就是第 3 步算出来的那批）
-- ------------------------------------------------------------
delete from public.sop_tasks t
using (
  with scored as (
    select t.id,
           t.customer_id,
           t.task_date,
           coalesce(t.assignee_user_id::text, 'pool') as uid,
           case when t.task_name like '%生日%' or t.task_name like '%节日%'
                then 1 else 0 end as is_event,
           ( case when t.task_name like '%生日%' then 30
                  when t.task_name like '%节日%' then 28
                  when t.task_name like '%积分%' then 28
                  when t.task_name like '%升级%' then 22
                  else 0 end
           + case when c.rfm like '%重要价值%' then 25
                  when c.rfm like '%重要发展%' then 20
                  when c.rfm like '%重要保持%' then 18
                  when c.rfm like '%重要挽留%' then 15
                  when c.rfm is null then 0
                  else 5 end
           + case when coalesce(c.total_spend, 0) >= 50000 then 20
                  when coalesce(c.total_spend, 0) >= 20000 then 12
                  when coalesce(c.total_spend, 0) > 0 then 6
                  else 0 end
           + case when c.last_visit is null then 0
                  when current_date - c.last_visit::date between 61 and 120 then 20
                  when current_date - c.last_visit::date between 30 and 60 then 15
                  when current_date - c.last_visit::date > 120 then 10
                  else 0 end
           ) as score
      from public.sop_tasks t
      left join public.customers c on c.id = t.customer_id
     where t.status = '待完成'
  ),
  dedup as (
    select distinct on (customer_id, task_date)
           id, uid, task_date, is_event, score
      from scored
     order by customer_id, task_date, is_event desc, score desc, id
  ),
  ranked as (
    select id, uid, task_date, is_event,
           case when is_event = 1 then 0
                else row_number() over (
                       partition by uid, task_date, is_event
                       order by score desc, id
                     ) end as rn
      from dedup
  )
  select id from ranked where is_event = 0 and rn > 8
) d
where t.id = d.id;

-- 期望：Delete 2200+ rows


-- ------------------------------------------------------------
-- 第 5 步：收尾核对
-- ------------------------------------------------------------
select count(*) as 待完成总数,
       count(distinct customer_id) as 涉及客户数,
       count(distinct assignee_user_id) as 涉及顾问,
       round(count(*)::numeric / greatest(count(distinct assignee_user_id), 1), 1) as 人均条数
  from public.sop_tasks
 where status = '待完成';

-- 期望：待完成总数 40-80，人均条数 8-16


-- ------------------------------------------------------------
-- 第 6 步（可选）：确认配额已生效
-- ------------------------------------------------------------
select key, value from public.system_settings where key = 'sop_daily_cap';

-- 没有这行就跑：
-- insert into public.system_settings (key, value) values ('sop_daily_cap', '8')
-- on conflict (key) do update set value = excluded.value;


-- ============================================================
-- 为什么可以放心删
-- 待办是引擎生成的派生数据：规则还开着、客户还在池子里，下一轮就会重新生成。
-- 删掉的风险只是「这几十个客户这两天没人提醒」，不是丢客户、丢跟进记录、丢成交。
-- 真正要担心的是反过来的情况：池子 1582 人、容量 40 人/天，
-- 转一轮要 40 天，比「30-60 天未开单」的触发窗口还长 —— 不先收窄规则，
-- 就算今天删干净，两周后又会长回三位数。
-- ============================================================
