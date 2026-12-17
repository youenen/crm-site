-- ============================================================
-- 排查「计价提成对不上」：391.92 vs 403（差 11.08）从哪来
--
-- 系统口径（触发器 fn_orders_audit_commission_snapshot）：
--   提成基数 base = 实收 total_amount + 积分抵现 points_discount_amount
--   行业绩 item_amount = 行小计 / 订单小计合计 × base × 分配比例%
--   行提成 commission  = item_amount × 品类费率（计价 1% / 计件 1% / 金条 0.5%）
--
-- 关键：系统按「实收」分摊业绩，不是按「商品标价小计」。
-- 抹零、旧料抵扣都会让实收变小 → 提成基数跟着变小。
-- 差额 11.08 = 1108 × 1%，基本可以锁定是某几单被冲减了 1108 元。
--
-- 用法：① ② ③ 三段分别执行，每段开头把月份改成要核对的那个月。
-- ============================================================

-- ① 合计对比：系统提成 vs 按商品小计×费率
select sum(ci.commission_amount)                                    as 系统计价提成,
       sum(round(oi.subtotal * ci.commission_rate / 100.0, 2))      as 按商品小计应提,
       sum(round(oi.subtotal * ci.commission_rate / 100.0, 2))
         - sum(ci.commission_amount)                                as 差额
from commission_items ci
join orders o       on o.id = ci.order_id
join order_items oi on oi.id = ci.item_id
where ci.category = 'weight'
  and o.order_date >= date '2026-11-01'      -- ← 月初（含）
  and o.order_date <  date '2026-12-01'      -- ← 下月月初（不含）
  and o.is_deleted = false;

-- ② 逐行差异：哪几行被摊薄了，按差额从大到小
select o.order_no,
       o.order_date,
       oi.product_name,
       oi.subtotal                                              as 商品小计,
       ci.commission_rate                                       as 费率,
       ci.item_amount                                           as 计提业绩,
       ci.commission_amount                                     as 系统提成,
       round(oi.subtotal * ci.commission_rate / 100.0, 2)       as 按小计应提,
       round(round(oi.subtotal * ci.commission_rate / 100.0, 2)
             - ci.commission_amount, 2)                        as 差额
from commission_items ci
join orders o       on o.id = ci.order_id
join order_items oi on oi.id = ci.item_id
where ci.category = 'weight'
  and o.order_date >= date '2026-11-01'      -- ← 同上
  and o.order_date <  date '2026-12-01'
  and o.is_deleted = false
  and abs(round(oi.subtotal * ci.commission_rate / 100.0, 2) - ci.commission_amount) > 0.01
order by 差额 desc
limit 50;

-- ③ 这些订单的实收为什么比商品小计小：抹零 / 旧料抵扣 / 积分抵现
select o.order_no,
       o.order_date,
       sum(oi.subtotal)                      as 商品小计合计,
       o.original_amount                     as 原价,
       o.total_amount                        as 实收,
       coalesce(o.rounding_amount, 0)        as 抹零,
       coalesce(o.trade_in_amount, 0)        as 旧料抵扣,
       coalesce(o.points_discount_amount, 0) as 积分抵现,
       sum(oi.subtotal) - o.total_amount     as 小计与实收差
from orders o
join order_items oi on oi.order_id = o.id
where o.order_date >= date '2026-11-01'      -- ← 同上
  and o.order_date <  date '2026-12-01'
  and o.is_deleted = false
  and o.status = '已完成'
group by o.id, o.order_no, o.order_date, o.original_amount, o.total_amount,
         o.rounding_amount, o.trade_in_amount, o.points_discount_amount
having sum(oi.subtotal) - o.total_amount <> 0
order by 9 desc
limit 50;

-- ============================================================
-- 看完怎么判断
--   · 1108 出现在「抹零」：实收口径差异。要按标价计提，得改触发器把 base
--     从 total_amount 换成 order_items.subtotal 合计 —— 影响全店所有单，需要你点头。
--   · 1108 出现在「旧料抵扣」：换货冲减了实收。很多店的口径是「换货按商品全额计提」，
--     算不算业绩要你定。
--   · 1108 出现在「积分抵现」：触发器已把积分抵现加回基数，理论上不该差；
--     若确实差了，说明那单 points_discount_amount 记成 0 了，需要单独查那一单。
--   · 若差额都是几毛几分、散在很多行：那是「行小计/订单小计 × 基数」的分摊
--     四舍五入，属正常误差，不是口径问题。
-- ============================================================
