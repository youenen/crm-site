-- ============================================================================
-- 【2026-12-08 核验结论：本脚本作废，请勿执行】
--   实测 39 张订单共 12 条旧料明细，已全部带 type，且 12/12 与 980 规则吻合、
--   金额 12/12 勾稽无误，无需迁移。
--   另：本脚本按「整单均价」判档，会误标 ORD2026120161343
--   （均价 951.33 但三条明细克价均为 1020，实为换货），务必不要运行。
--   核验脚本见 db/orders_tradein_verify_20261208.sql
-- ============================================================================
-- 历史订单旧料分类修正 · 按克价 980 元划线
-- 项目：CRM_ZB（周大福 · 永嘉县双塔路珠宝店）
-- 日期：2026-12-08
--
-- 【背景】
--   旧料回收模块上线前，所有旧料都只当"抵扣货款"处理，trade_in_details 里没有
--   type 字段。现在要按克价把历史数据拆开：
--       克价 <  980  →  type='recycle'（按回收价收的，属回收料）
--       克价 >= 980  →  type='exchange'（按换货价折算，属换货）
--
-- 【重要：本脚本只补 type 标记，不动任何金额字段】
--   total_amount / trade_in_amount / trade_in_weight 全部保持原样。
--   原因：历史单的 total_amount 是按"旧料全额抵扣货款"算出来的，
--         如果现在改金额，会和历史实收对不上，提成快照也会失真。
--   标记 type 只影响台账视图 v_gold_recycle_summary 的统计口径，
--   不会触发提成重算（提成触发器只在 status / commissions 变更时才跑）。
--
-- 【执行顺序】
--   第 0 步：只读预览，先看清楚会怎么分
--   第 1 步：备份
--   第 2 步：执行标记
--   第 3 步：校验
--   回滚脚本在最后
-- ============================================================================


-- ============================================================================
-- 0. 只读预览（先跑这段，看数据分布，确认 980 这条线切得对不对）
-- ============================================================================
WITH parsed AS (
  SELECT
    o.id AS order_id,
    o.order_no,
    x.e AS d,
    COALESCE(
      -- 优先用 price 字段
      CASE WHEN COALESCE(x.e->>'price', '') ~ '^[0-9]+(\.[0-9]+)?$'
                AND (x.e->>'price')::numeric > 0
           THEN (x.e->>'price')::numeric END,
      -- price 缺失时用 金额 / 净重 反推克价
      CASE WHEN COALESCE((x.e->>'weight')::numeric, 0) > 0
                AND COALESCE((x.e->>'discount')::numeric, 0) < 100
           THEN COALESCE((x.e->>'amount')::numeric, 0)
                / ((x.e->>'weight')::numeric
                   * (1 - COALESCE((x.e->>'discount')::numeric, 0) / 100))
      END,
      0
    ) AS per_gram
  FROM public.orders o
  CROSS JOIN LATERAL jsonb_array_elements(o.trade_in_details) WITH ORDINALITY AS x(e, ord)
  WHERE COALESCE(o.is_deleted, false) = false
    AND jsonb_typeof(o.trade_in_details) = 'array'
)
SELECT
  CASE
    WHEN per_gram >= 980 THEN 'A. ≥980 → 换货'
    WHEN per_gram >  0   THEN 'B. <980 → 回收'
    ELSE                      'C. 克价算不出来（price/weight 都缺）'
  END                              AS 分档,
  count(*)                         AS 明细条数,
  count(DISTINCT order_id)         AS 涉及订单,
  round(sum((d->>'weight')::numeric), 3)  AS 合计克重,
  round(sum((d->>'amount')::numeric), 2)  AS 合计金额,
  round(min(per_gram), 2)          AS 最低克价,
  round(max(per_gram), 2)          AS 最高克价
FROM parsed
WHERE COALESCE(d->>'type', '') = ''      -- 只看还没打过标记的
GROUP BY 1
ORDER BY 1;


-- --- 再按克价区间细看分布，确认 980 是自然分界（可选，但建议看一眼） ---
-- WITH parsed AS (... 同上 ...)
-- SELECT width_bucket(per_gram, 0, 1500, 15) AS 价格段,
--        round(min(per_gram),0) AS 段内最低, round(max(per_gram),0) AS 段内最高,
--        count(*) AS 条数
--   FROM parsed WHERE per_gram > 0 AND COALESCE(d->>'type','') = ''
--  GROUP BY 1 ORDER BY 1;


-- ============================================================================
-- 1. 备份（整表快照，出问题能一键还原）
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.orders_tradein_bak_20261208 AS
SELECT
  id,
  order_no,
  trade_in_details,
  trade_in_amount,
  trade_in_weight,
  total_amount,
  now() AS bak_at
FROM public.orders
WHERE trade_in_details IS NOT NULL;

-- 备份了多少单
-- SELECT count(*) AS 备份单数 FROM public.orders_tradein_bak_20261208;


-- ============================================================================
-- 2. 执行标记
--    只处理还没 type 字段的明细，已打过标记的跳过（幂等，可重复跑）
-- ============================================================================
WITH parsed AS (
  SELECT
    o.id AS order_id,
    x.e  AS d,
    x.ord,
    COALESCE(
      CASE WHEN COALESCE(x.e->>'price', '') ~ '^[0-9]+(\.[0-9]+)?$'
                AND (x.e->>'price')::numeric > 0
           THEN (x.e->>'price')::numeric END,
      CASE WHEN COALESCE((x.e->>'weight')::numeric, 0) > 0
                AND COALESCE((x.e->>'discount')::numeric, 0) < 100
           THEN COALESCE((x.e->>'amount')::numeric, 0)
                / ((x.e->>'weight')::numeric
                   * (1 - COALESCE((x.e->>'discount')::numeric, 0) / 100))
      END,
      0
    ) AS per_gram
  FROM public.orders o
  CROSS JOIN LATERAL jsonb_array_elements(o.trade_in_details) WITH ORDINALITY AS x(e, ord)
  WHERE COALESCE(o.is_deleted, false) = false
    AND jsonb_typeof(o.trade_in_details) = 'array'
),
agg AS (
  SELECT
    order_id,
    jsonb_agg(
      CASE
        WHEN jsonb_typeof(d) <> 'object' THEN d
        ELSE d || jsonb_build_object(
               'type',
               CASE WHEN per_gram >= 980 THEN 'exchange' ELSE 'recycle' END
             )
      END
      ORDER BY ord
    ) AS new_details
  FROM parsed
  GROUP BY order_id
)
UPDATE public.orders o
   SET trade_in_details = agg.new_details
  FROM agg
 WHERE o.id = agg.order_id
   AND EXISTS (
     SELECT 1
       FROM jsonb_array_elements(o.trade_in_details) y
      WHERE COALESCE(y->>'type', '') = ''
   );


-- ============================================================================
-- 3. 校验
-- ============================================================================
-- 3.1 还有没有漏标的（应该返回 0）
SELECT count(*) AS 未打标记的明细条数
  FROM public.orders o
  CROSS JOIN LATERAL jsonb_array_elements(o.trade_in_details) y
 WHERE COALESCE(o.is_deleted, false) = false
   AND jsonb_typeof(o.trade_in_details) = 'array'
   AND COALESCE(y->>'type', '') = '';

-- 3.2 标记结果分布
SELECT
  y->>'type'                         AS 类型,
  count(*)                           AS 明细条数,
  round(sum((y->>'weight')::numeric), 3) AS 合计克重,
  round(sum((y->>'amount')::numeric), 2) AS 合计金额
FROM public.orders o
CROSS JOIN LATERAL jsonb_array_elements(o.trade_in_details) y
WHERE COALESCE(o.is_deleted, false) = false
  AND jsonb_typeof(o.trade_in_details) = 'array'
GROUP BY 1 ORDER BY 1;

-- 3.3 台账视图现在能不能看到历史回收料（recycle_order 仍为 0，order 应该有数）
SELECT source_type,
       count(*)                                AS 明细行数,
       round(sum(weight), 3)                   AS 总克重,
       round(sum(amount), 2)                   AS 总金额
  FROM public.v_gold_recycle_summary
 GROUP BY source_type;

-- 3.4 抽查 5 张单，肉眼看一眼分得对不对
SELECT o.order_no,
       o.total_amount,
       y->>'purity'  AS 成色,
       y->>'weight'  AS 克重,
       y->>'price'   AS 克价,
       y->>'amount'  AS 金额,
       y->>'type'    AS 标记
  FROM public.orders o
  CROSS JOIN LATERAL jsonb_array_elements(o.trade_in_details) y
 WHERE COALESCE(o.is_deleted, false) = false
   AND jsonb_typeof(o.trade_in_details) = 'array'
 ORDER BY o.id DESC, y->>'type'
 LIMIT 30;


-- ============================================================================
-- 回滚（万一 980 这条线不对，整表还原）
-- ============================================================================
-- UPDATE public.orders o
--    SET trade_in_details = b.trade_in_details
--   FROM public.orders_tradein_bak_20261208 b
--  WHERE o.id = b.id;
--
-- 只回滚回收标记（保留其他改动时用这个）
-- UPDATE public.orders o
--    SET trade_in_details = (
--          SELECT jsonb_agg((y - 'type') ORDER BY ord)
--            FROM jsonb_array_elements(o.trade_in_details) WITH ORDINALITY AS x(y, ord)
--        )
--  WHERE jsonb_typeof(o.trade_in_details) = 'array';