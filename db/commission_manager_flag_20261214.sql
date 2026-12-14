-- ============================================================
-- 店长/管理岗「是否计个人业绩」开关
-- 背景：店长亲自成单时，这单的提成不应落到店长个人头上，
--       而是要分给当班/参与的销售顾问；店长只按全店业绩计提
--       （见 v_monthly_manage_commissions）。
--       规则以后可能再变，所以做成配置项，不在代码里写死。
-- 影响：只新增一列，默认 false = 店长不拿个人提成。
-- 执行方式：Supabase SQL Editor 整段粘贴执行，可重复跑。
-- ============================================================

alter table public.commission_settings
  add column if not exists manager_take_personal boolean not null default false;

comment on column public.commission_settings.manager_take_personal is
  '店长/超管亲自成单时是否照样拿该单的个人提成；false=只算全店业绩，该单提成必须分给销售顾问';

-- 核对：应为 1 行，manager_take_personal = false（默认）
select id, rate_store_manager, rate_admin, manager_take_personal, updated_at
from public.commission_settings
where id = 1;
