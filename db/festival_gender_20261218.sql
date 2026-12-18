-- ============================================================
-- 节日差异化（按性别分流）+ 补齐 春节/中秋/国庆
-- 2026-12-18
--
-- 要做的事：
--   ① sop_rules 加 gender_scope 列（ALL 全部 / F 仅女 / M 仅男）
--   ② 春节、中秋节、国庆节 三个节日补进营销日历（2027–2031）
--   ③ 三条对应 SOP 规则
--   ④ 3.8 女神节拆成两条：女客户「节日问好」，男客户「该给太太/妈妈备礼了」
--
-- ⚠️ 顺序很关键：先跑第 ①，再跑 ②③④，最后跑自检。
-- ⚠️ 前端面板和 Edge 也要同步更新，否则 gender_scope 不生效（见文末说明）。
-- ============================================================


-- ① 加列（可重复执行）
alter table public.sop_rules add column if not exists gender_scope text default 'ALL';

update public.sop_rules set gender_scope = 'ALL' where gender_scope is null;


-- ② 春节 / 中秋 / 国庆 进营销日历（2027–2031）
insert into public.marketing_events (title, event_date, end_date, content, auto_sop, advance_days)
select v.title, v.d::date, v.d::date, v.content, true, v.adv
from (values
  ('春节',   '2027-02-06', '春节团圆：新年礼遇，压岁金/生肖金主推', 10),
  ('中秋节', '2027-09-15', '中秋团圆：月饼礼盒+金饰礼赠，送长辈首选', 10),
  ('国庆节', '2027-10-01', '国庆黄金周：克减+满额赠，婚嫁季锁客',     7),
  ('春节',   '2028-01-26', '春节团圆：新年礼遇，压岁金/生肖金主推', 10),
  ('中秋节', '2028-10-03', '中秋团圆：月饼礼盒+金饰礼赠，送长辈首选', 10),
  ('国庆节', '2028-10-01', '国庆黄金周：克减+满额赠，婚嫁季锁客',     7),
  ('春节',   '2029-02-13', '春节团圆：新年礼遇，压岁金/生肖金主推', 10),
  ('中秋节', '2029-09-22', '中秋团圆：月饼礼盒+金饰礼赠，送长辈首选', 10),
  ('国庆节', '2029-10-01', '国庆黄金周：克减+满额赠，婚嫁季锁客',     7),
  ('春节',   '2030-02-03', '春节团圆：新年礼遇，压岁金/生肖金主推', 10),
  ('中秋节', '2030-09-12', '中秋团圆：月饼礼盒+金饰礼赠，送长辈首选', 10),
  ('国庆节', '2030-10-01', '国庆黄金周：克减+满额赠，婚嫁季锁客',     7),
  ('春节',   '2031-01-23', '春节团圆：新年礼遇，压岁金/生肖金主推', 10),
  ('中秋节', '2031-10-01', '中秋团圆：月饼礼盒+金饰礼赠，送长辈首选', 10),
  ('国庆节', '2031-10-01', '国庆黄金周：克减+满额赠，婚嫁季锁客',     7)
) as v(title, d, content, adv)
where not exists (
  select 1 from public.marketing_events e
  where e.title = v.title and e.event_date = v.d::date
);


-- ③ 三条新规则（春节 / 中秋 / 国庆）
insert into public.sop_rules
  (rule_name, rule_code, trigger_type, target_value, delay_days, task_name, default_status, is_active, gender_scope)
select v.rule_name, v.rule_code, 'holiday', v.target_value, v.delay_days, v.task_name, '待完成', true, 'ALL'
from (values
  ('春节关怀',   'HOLIDAY_SPRING',    '春节',   10, '春节祝福：新年礼遇邀约，压岁金/生肖金推荐'),
  ('中秋关怀',   'HOLIDAY_MIDAUTUMN', '中秋节', 10, '中秋祝福：月饼礼盒邀约到店，送长辈金饰推荐'),
  ('国庆关怀',   'HOLIDAY_NATIONAL',  '国庆节', 7,  '国庆邀约：克减活动+满额赠，婚嫁季锁客')
) as v(rule_name, rule_code, target_value, delay_days, task_name)
where not exists (
  select 1 from public.sop_rules r where r.rule_code = v.rule_code
);


-- ④ 3.8 女神节拆两条：女客户问好 / 男客户送礼提醒
--   女版沿用已存在的 HOLIDAY_WOMEN，只改性别范围；男版新建 HOLIDAY_WOMEN_M
update public.sop_rules
set gender_scope = 'F',
    task_name = '3.8女神节：女神专属问候＋专属工费礼'
where rule_code = 'HOLIDAY_WOMEN';

insert into public.sop_rules
  (rule_name, rule_code, trigger_type, target_value, delay_days, task_name, default_status, is_active, gender_scope)
select '女神节·家属送礼提醒', 'HOLIDAY_WOMEN_M', 'holiday', '女神节', 7,
       '3.8女神节：提醒男客户给太太/妈妈备礼', '待完成', true, 'M'
where not exists (
  select 1 from public.sop_rules r where r.rule_code = 'HOLIDAY_WOMEN_M'
);


-- ⑤ 自检：节日规则 + 性别范围（女神节应有两条，F 和 M）
select r.rule_code          as 规则代码,
       r.target_value       as 节日,
       r.delay_days         as 提前天数,
       r.gender_scope       as 发给谁,
       r.task_name          as 任务标题,
       r.is_active          as 启用
from public.sop_rules r
where r.trigger_type = 'holiday'
order by r.target_value, r.gender_scope;
