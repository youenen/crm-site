-- ============================================================================
-- 历史旧料 type 标记 · 核验与留档
-- 项目：CRM_ZB（周大福 · 永嘉县双塔路珠宝店）
-- 日期：2026-12-08
--
-- 【结论：不需要迁移，db/orders_tradein_fix_20261208.sql 作废，请勿执行】
--
--   实测 39 张订单，trade_in_details 全部为 jsonb 数组（无 NULL），
--   其中 7 张共 12 条明细，且 12 条已全部带 type 字段：
--       exchange  9 条
--       recycle   3 条（ORD2026120135677 0.14g / ORD2026120144651 0.08g /
--                       ORD2026120821995 0.93g）
--   标记结果 12/12 与「克价 >= 980 → exchange，< 980 → recycle」完全吻合，
--   金额 12/12 精确勾稽（克重 × 克价 × (1 - 扣损/100) = 抵扣额）。
--
-- 【一个反面教材，记在这里防止以后重犯】
--   ORD2026120161343 整单均价 951.33（< 980），看起来像回收，
--   实际三条明细克价都是 1020，是换货。均价被拉低的原因是其中一条
--   18K 金扣损 25%，有效克价只有 765：
--       1.34 × 1020        = 1366.80
--       3.11 × 1020        = 3172.20
--       1.64 × 1020 × 0.75 = 1254.60   ← 拉低均价的就是这条
--       5793.60 ÷ 6.09g    = 951.33
--   所以：判档必须逐条看 price，不能用 trade_in_amount / trade_in_weight
--   算整单均价来判。fix 脚本当初就是用均价判的，跑下去会把这张单标错。
--
-- 【数据现状】
--   8 张单有旧料克重，其中 7 张有明细、1 张没有明细：
--       ORD20261103225710  11.43g / 12353 元 / 均价 1080.75 / 明细 0 条
--   这张按均价属换货，且前端对「无明细」的单本来就回落为
--   按 trade_in_amount 全额算换货，行为正确，因此也不补明细
--   （补明细要猜成色，反而引入不确定性）。
--   其余 32 张单 trade_in_details 为 []（本来就没有旧料）。
--
-- 【本脚本用途】
--   只读核验，可以随时重复执行，不改任何数据。
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. 总账核验
--    预期：明细总数 12 / 缺标记 0 / 换货 9 / 回收 3 / 回收总克重 1.150
-- ---------------------------------------------------------------------------
SELECT count(*)                                                          AS 明细总数,
       count(*) FILTER (WHERE COALESCE(e->>'type', '') = '')             AS 缺标记,
       count(*) FILTER (WHERE e->>'type' = 'exchange')                   AS 换货,
       count(*) FILTER (WHERE e->>'type' = 'recycle')                    AS 回收,
       round(sum((e->>'weight')::numeric)
             FILTER (WHERE e->>'type' = 'recycle'), 3)                   AS 回收总克重,
       round(sum((e->>'weight')::numeric), 3)                            AS 旧料总克重
  FROM public.orders o,
       jsonb_array_elements(o.trade_in_details) e
 WHERE COALESCE(o.is_deleted, false) = false
   AND jsonb_typeof(o.trade_in_details) = 'array';


-- ---------------------------------------------------------------------------
-- 2. 分档一致性
--    逐条比对「克价判档」与「库里现有 type」，不一致条数应为 0
-- ---------------------------------------------------------------------------
SELECT count(*) AS 分档不一致条数
  FROM public.orders o,
       jsonb_array_elements(o.trade_in_details) e
 WHERE COALESCE(o.is_deleted, false) = false
   AND jsonb_typeof(o.trade_in_details) = 'array'
   AND COALESCE(e->>'type', '') <> ''
   AND (
         ( (e->>'price')::numeric >= 980 AND e->>'type' <> 'exchange' )
      OR ( (e->>'price')::numeric <  980 AND e->>'type' <> 'recycle'  )
   );


-- ---------------------------------------------------------------------------
-- 3. 逐条明细 + 金额勾稽
--    差额应全部为 0.00（amount 存的是浮点序列化结果，故统一 round 到分）
-- ---------------------------------------------------------------------------
SELECT o.order_no,
       e->>'purity'                                                AS 成色,
       (e->>'weight')::numeric                                     AS 克重,
       (e->>'price')::numeric                                      AS 克价,
       (e->>'discount')::numeric                                   AS 扣损,
       round((e->>'weight')::numeric * (e->>'price')::numeric
             * (1 - (e->>'discount')::numeric / 100), 2)           AS 应得金额,
       round((e->>'amount')::numeric, 2)                           AS 库中金额,
       round((e->>'weight')::numeric * (e->>'price')::numeric
             * (1 - (e->>'discount')::numeric / 100)
             - (e->>'amount')::numeric, 2)                         AS 差额,
       COALESCE(e->>'type', '(无)')                                AS 类型
  FROM public.orders o,
       jsonb_array_elements(o.trade_in_details) e
 WHERE COALESCE(o.is_deleted, false) = false
   AND jsonb_typeof(o.trade_in_details) = 'array'
   AND jsonb_array_length(o.trade_in_details) > 0
 ORDER BY o.order_no, (e->>'weight')::numeric DESC;


-- ---------------------------------------------------------------------------
-- 4. 有旧料克重但没有明细的单
--    预期 1 条：ORD20261103225710 / 11.43g / 12353 / 均价 1080.75
--    这张不需要处理，仅作留档说明
-- ---------------------------------------------------------------------------
SELECT order_no,
       trade_in_weight,
       trade_in_amount,
       round(trade_in_amount / NULLIF(trade_in_weight, 0), 2) AS 整单均价,
       jsonb_array_length(trade_in_details)                   AS 明细条数
  FROM public.orders
 WHERE COALESCE(is_deleted, false) = false
   AND COALESCE(trade_in_weight, 0) > 0
   AND (jsonb_typeof(trade_in_details) <> 'array'
        OR jsonb_array_length(trade_in_details) = 0);


-- ---------------------------------------------------------------------------
-- 5. 明细完整性总表（39 张单全景，一眼看完哪些单有旧料哪些没有）
-- ---------------------------------------------------------------------------
SELECT count(*)                                                        AS 订单总数,
       count(*) FILTER (WHERE jsonb_typeof(trade_in_details) IS DISTINCT FROM 'array')
                                                                       AS 非数组,
       count(*) FILTER (WHERE jsonb_typeof(trade_in_details) = 'array'
                          AND jsonb_array_length(trade_in_details) = 0) AS 空数组,
       count(*) FILTER (WHERE jsonb_typeof(trade_in_details) = 'array'
                          AND jsonb_array_length(trade_in_details) > 0) AS 有明细,
       count(*) FILTER (WHERE COALESCE(trade_in_weight, 0) > 0)        AS 有旧料克重,
       count(*) FILTER (WHERE COALESCE(trade_in_amount, 0) > 0)        AS 有旧料金额
  FROM public.orders
 WHERE COALESCE(is_deleted, false) = false;


-- ---------------------------------------------------------------------------
-- 6. 回收台账视图核对（订单来源的回收料是否已按新口径统计）
--    v_gold_recycle_summary 的 source_type 应能区分订单来源与独立回收单
-- ---------------------------------------------------------------------------
SELECT *
  FROM public.v_gold_recycle_summary
 ORDER BY 1
 LIMIT 50;