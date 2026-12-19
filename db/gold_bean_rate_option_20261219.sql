-- ============================================================================
-- 金豆提成口径可选调整：改前必备的两份底稿
--
-- 背景：代码里 pricing_mode = 'weight' 且商品名含「金豆/金条」→ 归金条按 0.5%。
--       全店近 10 个月金豆只有 10 行 / 6 单，改按 1% 累计多提 51.95 元。
--
-- 本文件全部是只读查询，跑多少次都不改数据。用来决定「改还是不改」。
-- ============================================================================


-- ---------------------------------------------------------------------------
-- ① 补发清单：如果金豆改按计价 1%，该补给谁、哪个月、多少
--    （给财务用的对账底稿，按人按月的数字直接能付）
-- ---------------------------------------------------------------------------
with cfg as (
  select rate_by_weight, rate_by_gold from public.commission_settings where id = 1
)
select coalesce(s.full_name, ci.staff_user_id::text)              as 员工,
       to_char(ci.order_date, 'YYYY-MM')                          as 月份,
       count(*)                                                    as 行数,
       round(sum(ci.item_amount), 2)                               as 计提基数,
       round(sum(ci.commission_amount), 2)                         as 已提成,
       round(sum(ci.item_amount * cfg.rate_by_weight / 100), 2)     as 应提成,
       round(sum(ci.item_amount * (cfg.rate_by_weight - cfg.rate_by_gold) / 100), 2) as 应补
  from public.commission_items ci
  cross join cfg
  left join public.staff_roles s on s.user_id = ci.staff_user_id
 where ci.product_name ilike '%金豆%'
   and ci.order_date >= date '2025-03-01'
 group by 1, 2
 order by 1, 2 desc;


-- ---------------------------------------------------------------------------
-- ② 逐单明细：上面每个数字的来源，单号能查到原件
-- ---------------------------------------------------------------------------
select ci.order_date              as 下单日期,
       ci.order_no                as 单号,
       coalesce(s.full_name,'?')  as 员工,
       ci.product_name            as 商品,
       ci.item_amount             as 计提基数,
       ci.commission_rate         as 实际费率pct,
       ci.commission_amount       as 已提成,
       round(ci.item_amount * 0.01, 2)                          as 若按计价1pct,
       round(ci.item_amount * 0.01 - ci.commission_amount, 2)    as 应补
  from public.commission_items ci
  left join public.staff_roles s on s.user_id = ci.staff_user_id
 where ci.product_name ilike '%金豆%'
   and ci.order_date >= date '2025-03-01'
 order by ci.order_date, ci.order_no;


-- ---------------------------------------------------------------------------
-- ③ 关键一步：把线上触发器的「当前真实定义」取出来
--    改规则必须 create or replace 整个函数，必须先确认现网版本，
--    否则会把这期间别的改动覆盖掉。
--    跑完把结果整段贴回来，据它给准确的改写脚本。
-- ---------------------------------------------------------------------------
select pg_get_functiondef(p.oid) as 当前触发器函数定义
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname = 'fn_orders_audit_commission_snapshot';


-- ---------------------------------------------------------------------------
-- ④ 顺带确认这两个函数是否存在、签名是否一致（重算要用）
-- ---------------------------------------------------------------------------
select p.proname as 函数名,
       pg_get_function_identity_arguments(p.oid) as 参数
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('recalc_commission_month','fn_commission_base')
 order by 1;
