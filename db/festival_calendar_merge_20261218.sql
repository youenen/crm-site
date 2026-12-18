-- ============================================================
-- 营销日历收口：同一节日两个名字 → 合并成一个
-- 2026-12-18
--
-- 现象：日历里「中秋」9 条 + 「中秋节」5 条，同一天出现两个中秋。
-- 原因：老的节日数据用的是简称（中秋/国庆/元宵/端午…），我补的是全称，
--      按「标题同名」判重，所以两套并存。规则侧已经收口（HOLIDAY_MID 已停用），
--      但日历侧还要合并，否则日历页会一直显示两次。
--
-- 做法：统一改成全称（团队已经在用的名字），再把「同一天同名」的重复删掉。
-- 每一步都可重复执行。
-- ============================================================


-- ① 先看现状：同一天有多个节日的，就是要处理的行
select event_date as 日期, string_agg(title, ' + ' order by title) as 同一天的节日, count(*) as 条数
from public.marketing_events
group by event_date
having count(*) > 1
order by event_date;


-- ② 标题统一成全称（简称 → 全称，只改名字，不动日期）
update public.marketing_events set title = '中秋节'   where title = '中秋';
update public.marketing_events set title = '元宵节'   where title = '元宵';
update public.marketing_events set title = '端午节'   where title = '端午';
update public.marketing_events set title = '国庆节'   where title in ('国庆', '国庆日');
update public.marketing_events set title = '劳动节'   where title in ('五一', '五一劳动节');
update public.marketing_events set title = '女神节'   where title in ('三八女神节', '3.8女神节', '妇女节');
update public.marketing_events set title = '520表白日' where title in ('520', '表白日');
update public.marketing_events set title = '冬至'     where title = '冬至节';
-- 注意：圣诞不改成「圣诞节」，规则的 target_value 就是「圣诞」，改了会匹配不上。


-- ③ 删掉「同一天 + 同一个名字」的重复，只保留最早建的那条
delete from public.marketing_events a
using public.marketing_events b
where a.title = b.title
  and a.event_date = b.event_date
  and a.id > b.id;


-- ④ 规则侧对齐：停用的老中秋规则删掉（保险起见先确认它是停用状态）
--    如果不想删，把这条注释掉即可，反正 is_active=false 不会派单。
delete from public.sop_rules
where rule_code = 'HOLIDAY_MID' and is_active = false;


-- ⑤ 自检：日历每个节日只剩一个名字、没有同日重复
select title as 节日, count(*) as 条数,
       min(event_date) as 最早, max(event_date) as 最晚
from public.marketing_events
group by title
order by 最晚 desc, 节日;
