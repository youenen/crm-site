-- ============================================================
-- 节日收尾：补重阳规则 + 把 3 个固定日期节日排到 2035
-- 2026-12-18
--
-- 合并后的现状（10 条满档的是原有数据，5 条的是我后补的）：
--   满 10 条（2026–2035）：圣诞、重阳、中秋节、七夕、端午节、520、元宵节、情人节、春节、元旦
--   只有 5 条（2027–2031）：冬至、国庆节、劳动节、女神节
--   问题①：重阳有 10 条日历活动，但 sop_rules 里没有重阳规则 → 日历建了不派单，白搭
--   问题②：女神节/劳动节/国庆节是固定公历日期，没必要只排到 2031
-- ============================================================


-- ① 重阳节补规则（重阳本是敬老节，目标客群就是「给爸妈买」的那批人）
insert into public.sop_rules
  (rule_name, rule_code, trigger_type, target_value, delay_days, task_name, default_status, is_active, gender_scope)
select '重阳关怀', 'HOLIDAY_CHONGYANG', 'holiday', '重阳', 7,
       '重阳敬老：送长辈金饰/平安扣推荐', '待完成', true, 'ALL'
where not exists (
  select 1 from public.sop_rules r where r.rule_code = 'HOLIDAY_CHONGYANG'
);

update public.marketing_events set auto_sop = true where title = '重阳';


-- ② 女神节 / 劳动节 / 国庆节 排到 2035（固定日期，可直接生成）
insert into public.marketing_events (title, event_date, end_date, content, auto_sop, advance_days)
select v.title, v.d::date, v.d::date, v.content, true, v.adv
from (values
  ('女神节', '2032-03-08', '3.8 女神节：为自己挑一件，专属工费礼',   7),
  ('女神节', '2033-03-08', '3.8 女神节：为自己挑一件，专属工费礼',   7),
  ('女神节', '2034-03-08', '3.8 女神节：为自己挑一件，专属工费礼',   7),
  ('女神节', '2035-03-08', '3.8 女神节：为自己挑一件，专属工费礼',   7),
  ('劳动节', '2032-05-01', '五一黄金周：克减活动，提前锁客预约到店', 10),
  ('劳动节', '2033-05-01', '五一黄金周：克减活动，提前锁客预约到店', 10),
  ('劳动节', '2034-05-01', '五一黄金周：克减活动，提前锁客预约到店', 10),
  ('劳动节', '2035-05-01', '五一黄金周：克减活动，提前锁客预约到店', 10),
  ('国庆节', '2032-10-01', '国庆黄金周：克减+满额赠，婚嫁季锁客',     7),
  ('国庆节', '2033-10-01', '国庆黄金周：克减+满额赠，婚嫁季锁客',     7),
  ('国庆节', '2034-10-01', '国庆黄金周：克减+满额赠，婚嫁季锁客',     7),
  ('国庆节', '2035-10-01', '国庆黄金周：克减+满额赠，婚嫁季锁客',     7)
) as v(title, d, content, adv)
where not exists (
  select 1 from public.marketing_events e
  where e.title = v.title and e.event_date = v.d::date
);


-- ③ 自检：所有节日规则都能在日历里找到活动（日历条数应全部 > 0）
select r.rule_code       as 规则代码,
       r.target_value    as 节日,
       r.gender_scope    as 发给谁,
       r.task_name       as 任务标题,
       count(e.id)       as 日历条数,
       max(e.event_date) as 排到哪年,
       r.is_active       as 启用
from public.sop_rules r
left join public.marketing_events e on e.title = r.target_value
where r.trigger_type = 'holiday'
group by r.rule_code, r.target_value, r.gender_scope, r.task_name, r.is_active
order by r.target_value, r.gender_scope;
