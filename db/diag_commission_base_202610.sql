-- ============================================================
-- 诊断：2026-10 计价提成为什么是 391.92，而不是 398
--
-- 当前计提口径（触发器 fn_orders_audit_commission_snapshot）：
--   提成基数 base = 实收(total_amount) + 积分抵现(points_discount_amount)
--   单行 item_amount = 行小计 ÷ 本单商品小计合计 × base × 该人比例
--                    （也就是把整单实收按「各商品小计占比」分摊到每一行）
--   计价提成 = item_amount × 费率1.00%
--
-- 所以：旧料抵扣、抹零 会直接把这部分基数吃掉；积分抵现会被加回。
--   391.92 ÷ 1% = 39,192 元基数
--   398.00 ÷ 1% = 39,800 元基数
--   差额 608 元 —— 就是某一单（或几单）的旧料抵扣 / 抹零 / 手工改过的比例。
--
-- 用法：Supabase → SQL Editor → 整段执行 → 把「差异明细」那张表贴回来
-- 执行人：超管 / 店长（需要能读 commission_items）
-- ============================================================

-- 石菊红 12d65582-a943-4550-a20e-14f4cc239a00
-- 若要看别人，把下面两处的 staff_user_id 换掉即可

with period as (
  select date '2026-10-01' as d1, date '2026-11-01' as d2
),
-- 按触发器同一套规则给商品行打品类
cat as (
  select oi.order_id, oi.subtotal,
         case
           when oi.pricing_mode in ('piece','price','计件') then 'piece'
           when oi.pricing_mode in ('gold','金条') then 'gold'
           when oi.pricing_mode in ('weight','计价(按克)')
                and (coalesce(oi.product_name,'') ilike '%金条%' or coalesce(oi.product_name,'') ilike '%金豆%')
                then 'gold'
           when oi.pricing_mode in ('weight','计价(按克)') then 'weight'
           else 'other'
         end as cat
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
   cross join period p
   where o.order_date >= p.d1 and o.order_date < p.d2
     and o.is_deleted = false and o.status = '已完成'
),
item_sum as (
  select order_id,
         round(sum(case when cat='weight' then subtotal else 0 end),2) as 计价小计,
         round(sum(case when cat='piece'  then subtotal else 0 end),2) as 计件小计,
         round(sum(case when cat='gold'   then subtotal else 0 end),2) as 金条小计,
         round(sum(subtotal),2) as 商品合计
    from cat group by order_id
),
snap as (
  select order_id,
         round(sum(case when category='weight' then item_amount       else 0 end),2) as 计价基数,
         round(sum(case when category='weight' then commission_amount else 0 end),2) as 计价提成,
         round(sum(case when category='piece'  then commission_amount else 0 end),2) as 计件提成,
         round(sum(case when category='gold'   then commission_amount else 0 end),2) as 金条提成
    from public.commission_items
   where staff_user_id = '12d65582-a943-4550-a20e-14f4cc239a00'
     and order_date >= date '2026-10-01' and order_date < date '2026-11-01'
   group by order_id
)

-- ① 差异明细：哪几单的计价基数比商品计价小计少了钱
select o.order_no                                as 订单号,
       o.order_date                              as 日期,
       i.计价小计,
       i.计件小计,
       i.金条小计,
       i.商品合计,
       o.total_amount                            as 实收,
       o.trade_in_amount                          as 旧料抵扣,
       o.rounding_amount                          as 抹零,
       o.points_discount_amount                   as 积分抵现,
       o.points_deducted                          as 抵扣积分,
       s.计价基数,
       s.计价提成,
       round(coalesce(i.计价小计,0) - coalesce(s.计价基数,0), 2) as 计价基数差额
  from public.orders o
  join snap s on s.order_id = o.id
  left join item_sum i on i.order_id = o.id
 where o.is_deleted = false
 order by 计价基数差额 desc, o.order_date;

-- ② 合计对账：合计应等于 391.92 与 39,192，差额应等于 608
with period as (select date '2026-10-01' as d1, date '2026-11-01' as d2),
cat as (
  select oi.order_id, oi.subtotal,
         case
           when oi.pricing_mode in ('piece','price','计件') then 'piece'
           when oi.pricing_mode in ('gold','金条') then 'gold'
           when oi.pricing_mode in ('weight','计价(按克)')
                and (coalesce(oi.product_name,'') ilike '%金条%' or coalesce(oi.product_name,'') ilike '%金豆%')
                then 'gold'
           when oi.pricing_mode in ('weight','计价(按克)') then 'weight'
           else 'other'
         end as cat
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
   cross join period p
   where o.order_date >= p.d1 and o.order_date < p.d2
     and o.is_deleted = false and o.status = '已完成'
)
select round(sum(case when cat='weight' then subtotal else 0 end),2) as 商品计价小计合计,
       (select round(sum(item_amount),2) from public.commission_items
         where staff_user_id='12d65582-a943-4550-a20e-14f4cc239a00'
           and category='weight'
           and order_date >= date '2026-10-01' and order_date < date '2026-11-01') as 提成计价基数合计,
       (select round(sum(commission_amount),2) from public.commission_items
         where staff_user_id='12d65582-a943-4550-a20e-14f4cc239a00'
           and category='weight'
           and order_date >= date '2026-10-01' and order_date < date '2026-11-01') as 计价提成合计
  from cat;

-- ============================================================
-- 看完之后通常有三种结论，对应三种处理：
--
-- A. 差额来自旧料抵扣 / 抹零  → 属现行口径（按实收计提），不用改。
--    若你认为「应该按商品标价计提，旧料和抹零不冲减提成基数」，
--    那就得改触发器 + 重算历史月份，属于口径变更，要先确认再动。
--
-- B. 差额来自某单手工改过提成比例（commissions 里 percent 不是 100/0）
--    → 查那张单的业绩分配是否填错。
--
-- C. 差额来自 commission_items 少行（某单缺快照）
--    → 用 db/recalc_commission_month_20261215.sql 重算 2026-10。
-- ============================================================
