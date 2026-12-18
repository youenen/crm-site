-- ============================================================
-- 补齐节日 SOP 2026-12-18
-- 缺的节日：元旦、2.14 情人节、3.8 女神节、5.1 劳动节、520、端午、七夕、冬至、元宵
--
-- 两类数据要一起补，缺一个都不会派任务：
--   ① marketing_events（营销日历）：auto_sop = true，决定「到点自动生成任务」
--   ② sop_rules（trigger_type='holiday'）：target_value 必须和日历里的 title 一模一样
--
-- 日期按 2027 年（下一个循环）填，农历日期已核对：
--   元旦 2027-01-01｜春节 2027-02-05｜元宵 2027-02-19｜2.14 情人节 2027-02-14
--   3.8 2027-03-08｜劳动节 2027-05-01｜520 2027-05-20｜端午 2027-06-09
--   七夕 2027-08-08｜中秋 2027-09-15｜国庆 2027-10-01｜冬至 2027-12-22
--
-- 两句都是幂等的（已存在同名活动/同 rule_code 的规则会自动跳过），
-- 可以重复执行，不会造成重复过节。请在 SQL Editor 分两段跑。
-- ============================================================


-- ① 营销日历：补齐 9 个节日（auto_sop=true 才会自动派 SOP）
insert into public.marketing_events (title, event_date, end_date, content, auto_sop, advance_days)
select v.title, v.d::date, v.d::date, v.content, true, v.adv
from (values
  ('元旦',       '2027-01-01', '元旦开年礼遇：到店送开年红包，足金满额赠礼', 7),
  ('情人节',     '2027-02-14', '情人节对戒/项链推荐，情侣款工费减免',       10),
  ('元宵节',     '2027-02-19', '元宵团圆：全家福金饰、宝宝金推荐',           7),
  ('女神节',     '2027-03-08', '3.8 女神节：为自己挑一件，专属工费礼',       7),
  ('劳动节',     '2027-05-01', '五一黄金周：克减活动，提前锁客预约到店',     10),
  ('520表白日',  '2027-05-20', '520 表白季：情侣款/对戒，限时礼遇',          7),
  ('端午节',     '2027-06-09', '端午安康：到店领粽子礼盒，顺带看新款',       7),
  ('七夕',       '2027-08-08', '七夕浪漫：情侣对戒/项链，提前预约试戴',      10),
  ('冬至',       '2027-12-22', '冬至温暖：进店暖礼，冬季新款推荐',           7)
) as v(title, d, content, adv)
where not exists (
  select 1 from public.marketing_events e where e.title = v.title
);


-- ② SOP 规则：一条节日对应一条 holiday 规则，target_value 与上面 title 完全一致
insert into public.sop_rules
  (rule_name, rule_code, trigger_type, target_value, delay_days, task_name, default_status, is_active)
select v.rule_name, v.rule_code, 'holiday', v.target_value, v.delay_days, v.task_name, '待完成', true
from (values
  ('元旦关怀',   'HOLIDAY_NEWYEAR',   '元旦',      7,  '元旦祝福：新年礼遇邀约到店，送开年红包'),
  ('情人节关怀', 'HOLIDAY_VALENTINE', '情人节',    10, '情人节礼物推荐：对戒/项链，情侣款工费减免'),
  ('元宵关怀',   'HOLIDAY_YUANXIAO',  '元宵节',    7,  '元宵团圆：全家福金饰、宝宝金推荐'),
  ('女神节关怀', 'HOLIDAY_WOMEN',     '女神节',    7,  '3.8 女神节：为自己挑一件，专属工费礼'),
  ('劳动节关怀', 'HOLIDAY_LABOR',     '劳动节',    10, '五一黄金周：克减活动邀约，提前锁客'),
  ('520表白季',  'HOLIDAY_520',       '520表白日', 7,  '520 表白季：情侣款/对戒推荐，限时礼遇'),
  ('端午关怀',   'HOLIDAY_DUANWU',    '端午节',    7,  '端午安康：到店领粽子礼盒，顺带看新款'),
  ('七夕关怀',   'HOLIDAY_QIXI',      '七夕',      10, '七夕浪漫：情侣对戒/项链，提前预约试戴'),
  ('冬至关怀',   'HOLIDAY_DONGZHI',   '冬至',      7,  '冬至温暖：进店暖礼，冬季新款推荐')
) as v(rule_name, rule_code, target_value, delay_days, task_name)
where not exists (
  select 1 from public.sop_rules r where r.rule_code = v.rule_code
);


-- ③ 自检：节日活动与规则是否成对（应返回 9 行，两边都有值）
select e.title                        as 节日,
       to_char(e.event_date,'YYYY-MM-DD') as 日期,
       e.advance_days                 as 提前天数,
       e.auto_sop                     as 自动派单,
       r.rule_code                    as 规则代码,
       r.is_active                    as 规则启用
from public.marketing_events e
left join public.sop_rules r
  on r.trigger_type = 'holiday' and r.target_value = e.title
where e.title in ('元旦','情人节','元宵节','女神节','劳动节','520表白日','端午节','七夕','冬至')
order by e.event_date;
