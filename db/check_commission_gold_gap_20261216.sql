-- ============================================================
-- 提成对账：定位「计价 1% 与系统 391.92 差 11.08」的那一笔
--
-- 现象：按克计价合计 ¥403（= 40300 × 1%），系统给 ¥391.92，差 ¥11.08
-- 推断：11.08 = 2216 × (1% − 0.5%)，即有一笔约 ¥2216 的行被归为「金条」按 0.5% 计提
--
-- 判定规则（见触发器 fn_orders_audit_commission_snapshot）：
--   pricing_mode = 'gold'                    → gold（0.5%）
--   pricing_mode 为计价/按克，且 product_name 含「金条」或「金豆」 → gold（0.5%）
--   其余计价 → weight（1.00%）、计件 → piece（1.00%）
--
-- 用法：改下面的 d0 / d1（左闭右开）为你要核的月份，整段执行
-- ============================================================

-- ① 先看这笔被按 0.5% 计提的行（重点看「差额」列）
with p as (
  select date '2026-10-01' as d0, date '2026-11-01' as d1
)
select ci.order_no,
       ci.order_date,
       ci.product_name            as 商品,
       ci.category               as 品类,
       ci.item_amount            as 计提基数,
       ci.commission_rate        as 实际费率,
       ci.commission_amount      as 实提成,
       round(ci.item_amount * 0.01, 2)                          as 若按1pct,
       round(ci.item_amount * 0.01 - ci.commission_amount, 2)   as 差额
  from public.commission_items ci, p
 where ci.order_date >= p.d0
   and ci.order_date <  p.d1
   and ci.category = 'gold'
 order by ci.order_date, ci.order_no, ci.product_name;

-- ② 三类口径合计，验证是否 = 391.92
with p as (
  select date '2026-10-01' as d0, date '2026-11-01' as d1
)
select case ci.category when 'weight' then '计价 1%'
                        when 'piece'  then '计件 1%'
                        when 'gold'   then '金条 0.5%'
                        else '其他 0%' end as 口径,
       count(*)                                 as 行数,
       round(sum(ci.item_amount), 2)            as 计提基数,
       round(sum(ci.commission_amount), 2)      as 提成,
       round(sum(case when ci.category = 'gold' then ci.item_amount * 0.01 - ci.commission_amount else 0 end), 2) as 因0点5差出的钱
  from public.commission_items ci, p
 where ci.order_date >= p.d0
   and ci.order_date <  p.d1
 group by ci.category
 order by 口径;

-- ③ 反向查：商品名里带「金条 / 金豆」但当时没按金条计的（漏计提的反例）
with p as (
  select date '2026-10-01' as d0, date '2026-11-01' as d1
)
select oi.order_id, o.order_no, o.order_date,
       oi.product_name, oi.pricing_mode, oi.subtotal
  from public.order_items oi
  join public.orders o on o.id = oi.order_id, p
 where o.order_date >= p.d0
   and o.order_date <  p.d1
   and o.is_deleted = false
   and o.status = '已完成'
   and (oi.product_name ilike '%金条%' or oi.product_name ilike '%金豆%')
 order by o.order_date, o.order_no;

-- ============================================================
-- 读结果怎么判断
--   ① 里出现一行 计提基数 ≈ 2216、实际费率 0.50、差额 11.08
--      → 说明差额就是这笔金条，口径本身没错（金条按 0.5%）。
--
--   ② 三类合计的「提成」应等于报表里的 391.92。
--
--   ③ 如果 ③ 查出「名字里明明有金条/金豆，却没按 0.5% 计」的单子，那才是真 bug（漏计提）。
--
-- 想改成 1% 的话只有两条路，别直接改报表数字：
--   A. 这笔确实是金条 → 接受 0.5%，不用动。
--   B. 这笔不该算金条（例如名字写错、定价方式选错）→ 先改 order_items 的
--      product_name / pricing_mode，再跑 db/recalc_commission_month_20261215.sql 重算该月。
-- ============================================================
