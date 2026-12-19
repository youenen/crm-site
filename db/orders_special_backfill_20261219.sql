-- ============================================================================
-- 特价审批标记：一次性回填（2026-12-19）
-- 症状：大克减 / 低折扣的单在「订单管理」列表里只有「待审核」，没有 🔥特价待批
-- 原因：正式开单和临时开单都走 RPC create_order_with_items，这个函数原版
--       只写 16 个字段、不写 is_special_audit，所以在跑
--       db\fix_create_order_special_audit_20261215.sql 之前，
--       所有单的标记都是 false（前端标记算对了，落库时丢了）。
-- 本脚本：按 order_items 明细把「待审核」的单重新判一遍，命中就回填 true。
-- 口径与开单页一致：计价 gram_discount >= 克减审批线；计件 discount_rate < 折扣审批线。
-- 执行位置：Supabase → SQL Editor → 先跑【第 1 段看清单】，确认无误再跑【第 2 段】。
-- 可重复执行。
-- ============================================================================

-- ── 第 1 段：先看清单（不写库） ─────────────────────────────────────────────
WITH th AS (
  SELECT
    COALESCE((SELECT NULLIF(value, '')::numeric FROM public.system_settings WHERE key = 'audit_discount_piece'),  6)  AS piece_line,
    COALESCE((SELECT NULLIF(value, '')::numeric FROM public.system_settings WHERE key = 'audit_discount_weight'), 50) AS weight_line
),
hit AS (
  SELECT DISTINCT oi.order_id, th.piece_line, th.weight_line
  FROM public.order_items oi CROSS JOIN th
  WHERE (oi.pricing_mode = 'piece'
         AND oi.discount_rate IS NOT NULL AND oi.discount_rate > 0 AND oi.discount_rate < th.piece_line)
     OR (oi.pricing_mode = 'weight'
         AND oi.gram_discount IS NOT NULL AND oi.gram_discount >= th.weight_line)
)
SELECT o.id, o.order_no, o.status, o.total_amount, o.order_date, o.created_at,
       h.piece_line AS 折扣线_折, h.weight_line AS 克减线_元每克
FROM public.orders o
JOIN hit h ON h.order_id = o.id
WHERE o.is_deleted = false
  AND o.is_special_audit IS NOT TRUE
  AND o.status IN ('待审核', 'pending_review')
ORDER BY o.created_at DESC;

-- ── 第 2 段：确认清单没问题后，跑这一段回填 ────────────────────────────────
WITH th AS (
  SELECT
    COALESCE((SELECT NULLIF(value, '')::numeric FROM public.system_settings WHERE key = 'audit_discount_piece'),  6)  AS piece_line,
    COALESCE((SELECT NULLIF(value, '')::numeric FROM public.system_settings WHERE key = 'audit_discount_weight'), 50) AS weight_line
),
hit AS (
  SELECT DISTINCT oi.order_id
  FROM public.order_items oi CROSS JOIN th
  WHERE (oi.pricing_mode = 'piece'
         AND oi.discount_rate IS NOT NULL AND oi.discount_rate > 0 AND oi.discount_rate < th.piece_line)
     OR (oi.pricing_mode = 'weight'
         AND oi.gram_discount IS NOT NULL AND oi.gram_discount >= th.weight_line)
)
UPDATE public.orders o
SET is_special_audit = true
FROM hit h
WHERE h.order_id = o.id
  AND o.is_deleted = false
  AND o.is_special_audit IS NOT TRUE
  AND o.status IN ('待审核', 'pending_review');

-- 验证：还剩多少待审核单没标记（正常应接近 0，除非明细里确实没有低折扣/大克减）
SELECT count(*) AS 待审核未标特价
FROM public.orders o
WHERE o.is_deleted = false AND o.status IN ('待审核', 'pending_review') AND o.is_special_audit IS NOT TRUE;

-- 验证：回填后待审核里的特价单
SELECT id, order_no, status, is_special_audit, total_amount, created_at
FROM public.orders
WHERE is_deleted = false AND status IN ('待审核', 'pending_review') AND is_special_audit IS TRUE
ORDER BY created_at DESC
LIMIT 20;

-- ── 第 3 段（可选）：已完成的特价单也要留灰标「特价」 ──────────────────────
-- 说明：列表里状态不是「待审核」的特价单会显示灰色「特价」标，用来事后追溯。
--       但历史单的 is_special_audit 也丢了，所以这些单连灰标都没有。
--       下面这段按同样口径回填「已完成」的单，默认只回填近 90 天，避免动到远古账。
--       90 天与前端 app-order-list.js 里 _backfillSpecialFlags 的兜底范围保持一致，
--       否则会出现「SQL 补了灰标、前端却认为超期不补」的口径差。
--       日期取 COALESCE(order_date, created_at::date)：老单 order_date 可能为空，
--       直接用 order_date 比较会把它们整批漏掉。
--       想全量回填就把下面两个日期条件删掉。
WITH th AS (
  SELECT
    COALESCE((SELECT NULLIF(value, '')::numeric FROM public.system_settings WHERE key = 'audit_discount_piece'),  6)  AS piece_line,
    COALESCE((SELECT NULLIF(value, '')::numeric FROM public.system_settings WHERE key = 'audit_discount_weight'), 50) AS weight_line
),
hit AS (
  SELECT DISTINCT oi.order_id
  FROM public.order_items oi CROSS JOIN th
  WHERE (oi.pricing_mode = 'piece'
         AND oi.discount_rate IS NOT NULL AND oi.discount_rate > 0 AND oi.discount_rate < th.piece_line)
     OR (oi.pricing_mode = 'weight'
         AND oi.gram_discount IS NOT NULL AND oi.gram_discount >= th.weight_line)
)
UPDATE public.orders o
SET is_special_audit = true
FROM hit h
WHERE h.order_id = o.id
  AND o.is_deleted = false
  AND o.is_special_audit IS NOT TRUE
  AND o.status = '已完成'
  AND COALESCE(o.order_date, o.created_at::date) >= CURRENT_DATE - INTERVAL '90 days';

-- 验证：近 90 天已完成单里的特价单
SELECT id, order_no, status, is_special_audit, total_amount, order_date
FROM public.orders
WHERE is_deleted = false AND status = '已完成' AND is_special_audit IS TRUE
  AND COALESCE(order_date, created_at::date) >= CURRENT_DATE - INTERVAL '90 days'
ORDER BY COALESCE(order_date, created_at::date) DESC
LIMIT 30;
