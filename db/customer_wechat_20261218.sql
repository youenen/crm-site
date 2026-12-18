-- ============================================================
-- 客户微信可找到性升级 2026-12-18
-- 痛点：系统与个人微信/企业微信都不通，联系客户时在微信里搜不到人。
-- 解决：把「你在微信里怎么存他」这件事记到档案里，并能被搜索到。
--   wechat_remark  ：微信备注名（如「张姐-老凤祥」），跟客户真名对不上时的桥梁
--   wechat_channel ：这个客户是加在个人微信、企业微信，还是两个都加了
-- 说明：单个语句，可在 Supabase SQL Editor 直接整段执行。
-- ============================================================

alter table public.customers
  add column if not exists wechat_remark text,
  add column if not exists wechat_channel text;

comment on column public.customers.wechat_remark is '微信备注名：员工手机微信里存的名字，用于反查客户';
comment on column public.customers.wechat_channel is '微信渠道：个人微信 / 企业微信 / 两个都加 / 未加微信';

-- 自检：应返回 2 行
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'customers'
  and column_name in ('wechat_remark', 'wechat_channel')
order by column_name;
