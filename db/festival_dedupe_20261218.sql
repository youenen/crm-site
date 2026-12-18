-- ============================================================
-- 节日规则收口：去重、补任务标题、补圣诞日历
-- 2026-12-18
--
-- 自检暴露的问题：
--   ① 「中秋」有两条规则：老的 HOLIDAY_MID（target='中秋'，任务标题空）
--      和新的 HOLIDAY_MIDAUTUMN（target='中秋节'）—— 两条都生效，客户会收两份
--   ② HOLIDAY_SPRING、HOLIDAY_XMAS、HOLIDAY_MID 三条任务标题是空
--      （老规则，靠系统拼「XX关怀」兜底，面板上改不了）
--   ③ 圣诞规则有，但营销日历里不一定有圣诞活动 → 规则空转，不派单
--
-- 本脚本：停用重复的中秋老规则 → 补任务标题 → 平移到已有待办 → 补圣诞日历。
-- 每一步都可重复执行。
-- ============================================================


-- ① 先看一眼日历里到底有哪些活动（这一步只读，结果决定第 ④ 步要不要补）
select title as 节日, count(*) as 条数,
       min(event_date) as 最早, max(event_date) as 最晚
from public.marketing_events
group by title
order by 节日;


-- ② 停用重复的中秋老规则（保留新的 HOLIDAY_MIDAUTUMN，target='中秋节'）
update public.sop_rules
set is_active = false
where rule_code = 'HOLIDAY_MID';


-- ③ 给任务标题为空的三条老规则补上名字
--    名字故意用回它们现在实际生成的名字（「春节关怀」等），
--    这样 Edge 改用 task_name 当去重键时，键不变、不会重复派单。
update public.sop_rules set task_name = '春节关怀'
  where rule_code = 'HOLIDAY_SPRING' and (task_name is null or task_name = '');
update public.sop_rules set task_name = '圣诞关怀'
  where rule_code = 'HOLIDAY_XMAS' and (task_name is null or task_name = '');


-- ④ 已有的节日待办跟着改名，避免下一轮扫描把它们当成「另一条规则」重派一遍
update public.sop_tasks t
set task_name = m.new_name
from (values
  ('元旦关怀',   '元旦祝福：新年礼遇邀约到店，送开年红包'),
  ('情人节关怀', '情人节礼物推荐：对戒/项链，情侣款工费减免'),
  ('元宵节关怀', '元宵团圆：全家福金饰、宝宝金推荐'),
  ('劳动节关怀', '五一黄金周：克减活动邀约，提前锁客'),
  ('520表白日关怀', '520 表白季：情侣款/对戒推荐，限时礼遇'),
  ('端午节关怀', '端午安康：到店领粽子礼盒，顺带看新款'),
  ('七夕关怀',   '七夕浪漫：情侣对戒/项链，提前预约试戴'),
  ('冬至关怀',   '冬至温暖：进店暖礼，冬季新款推荐'),
  ('国庆节关怀', '国庆邀约：克减活动+满额赠，婚嫁季锁客'),
  ('中秋节关怀', '中秋祝福：月饼礼盒邀约到店，送长辈金饰推荐'),
  ('春节关怀',   '春节祝福：新年礼遇邀约，压岁金/生肖金推荐'),
  ('圣诞关怀',   '圣诞关怀：节日礼遇邀约，情侣款/礼盒推荐')
) as m(old_name, new_name)
where t.task_name = m.old_name
  and t.status = '待完成';


-- ⑤ 圣诞活动补进营销日历（2027–2031）
insert into public.marketing_events (title, event_date, end_date, content, auto_sop, advance_days)
select '圣诞', v.d::date, v.d::date, '圣诞礼遇：情侣款/礼盒推荐，节日限定包装', true, 7
from (values ('2027-12-25'), ('2028-12-25'), ('2029-12-25'),
             ('2030-12-25'), ('2031-12-25')) as v(d)
where not exists (
  select 1 from public.marketing_events e
  where e.title = '圣诞' and e.event_date = v.d::date
);


-- ⑥ 自检：节日规则 ↔ 日历是否成对（「规则节日」和「日历节日」两列都要有值）
select r.rule_code              as 规则代码,
       r.target_value           as 规则节日,
       r.gender_scope           as 发给谁,
       r.delay_days             as 提前天数,
       r.task_name              as 任务标题,
       count(e.id)              as 日历条数,
       min(e.event_date)        as 最近一次,
       r.is_active              as 启用
from public.sop_rules r
left join public.marketing_events e
  on e.title = r.target_value and e.event_date >= current_date
where r.trigger_type = 'holiday'
group by r.rule_code, r.target_value, r.gender_scope, r.delay_days, r.task_name, r.is_active
order by r.target_value, r.gender_scope;
