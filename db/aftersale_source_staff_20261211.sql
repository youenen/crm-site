-- ============================================================
-- 售后业绩改按「原订单销售」归属
-- 背景：原来 aftersale_orders 只记 created_by（谁录的单），
--       导致 A 给 B 的客户办退款，退款扣在 A 头上。
-- 变更：新增 source_order_staff_id，创建时从原订单带过来，
--       统计与列表都按它走；没有原单的「直接售后」留空，仍按录单人算。
-- 执行位置：Supabase SQL Editor
-- ============================================================

-- 1. 加列
ALTER TABLE public.aftersale_orders
  ADD COLUMN IF NOT EXISTS source_order_staff_id uuid;

-- 2. 回填历史数据（按关联的原订单取销售）
UPDATE public.aftersale_orders a
SET source_order_staff_id = o.staff_user_id
FROM public.orders o
WHERE a.source_order_id = o.id
  AND a.source_order_staff_id IS NULL;

-- 3. 索引（统计按这一列过滤）
CREATE INDEX IF NOT EXISTS idx_aftersale_source_staff
  ON public.aftersale_orders (source_order_staff_id);

-- 4. 核对结果
SELECT count(*)                                                        AS 售后单总数,
       count(source_order_staff_id)                                    AS 已归属原单销售,
       count(*) FILTER (WHERE source_order_id IS NULL)                 AS 无原单直接售后,
       count(*) FILTER (WHERE source_order_id IS NOT NULL
                          AND source_order_staff_id IS NULL)           AS 有原单但销售为空
FROM public.aftersale_orders;