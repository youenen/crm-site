-- ============================================================================
-- 按当前提成系数，重算某个月的提成快照（commission_items）
-- 用途：改了「提成系数」（例如金条费率）之后，历史月份的 commission_items
--       是审核当时快照下来的旧费率，不会自动跟着变，需要跑一次重算。
-- 口径：与触发器 fn_orders_audit_commission_snapshot 完全一致
--       业绩基数 = GREATEST(实收 + 积分抵现, 0)
--       单行业绩 = 行小计/订单小计合计 × 业绩基数 × 该顾问百分比
--       提成     = 单行业绩 × 品类费率（计价/计件/金条）
-- 安全：只动 order_date 在区间内、status='已完成'、未删除、且 is_settled=false 的订单；
--       已财务结算（is_settled=true）的一律跳过，避免改到已封账的工资。
-- 执行位置：Supabase → SQL Editor → 整段运行（可重复执行，幂等）
-- ============================================================================

CREATE OR REPLACE FUNCTION public.recalc_commission_month(p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  cfg RECORD; v_del int := 0; v_ins int := 0; v_skip int := 0;
BEGIN
  SELECT rate_by_weight/100 AS rw, rate_by_piece/100 AS rp, rate_by_gold/100 AS rg
    INTO cfg FROM commission_settings WHERE id = 1;
  IF cfg IS NULL THEN RAISE EXCEPTION 'commission_settings 缺少 id=1 的配置'; END IF;

  SELECT count(*) INTO v_skip
    FROM orders
   WHERE order_date >= p_from AND order_date < p_to
     AND status = '已完成' AND COALESCE(is_deleted,false) = false
     AND COALESCE(is_settled,false) = true;

  DELETE FROM commission_items ci
   USING orders o
   WHERE ci.order_id = o.id
     AND o.order_date >= p_from AND o.order_date < p_to
     AND o.status = '已完成' AND COALESCE(o.is_deleted,false) = false
     AND COALESCE(o.is_settled,false) = false;
  GET DIAGNOSTICS v_del = ROW_COUNT;

  INSERT INTO commission_items (order_id, order_no, order_date, item_id, product_name,
    item_amount, commission_rate, item_points_amount, commission_amount, category, staff_user_id)
  SELECT o.id, o.order_no, o.order_date, oi.id, oi.product_name,
    ROUND(oi.subtotal / NULLIF(oi.sum_subtotal, 0)
          * GREATEST(COALESCE(o.total_amount,0) + COALESCE(o.points_discount_amount,0), 0)
          * COALESCE((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100, 2),
    CASE oi.cat WHEN 'weight' THEN cfg.rw * 100 WHEN 'piece' THEN cfg.rp * 100 WHEN 'gold' THEN cfg.rg * 100 ELSE 0 END,
    0.00,
    ROUND(oi.subtotal / NULLIF(oi.sum_subtotal, 0)
          * GREATEST(COALESCE(o.total_amount,0) + COALESCE(o.points_discount_amount,0), 0)
          * COALESCE((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100
          * CASE oi.cat WHEN 'weight' THEN cfg.rw WHEN 'piece' THEN cfg.rp WHEN 'gold' THEN cfg.rg ELSE 0 END, 2),
    oi.cat, (p->>'staff_user_id')::uuid
  FROM orders o
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.commissions, '[]'::jsonb)) p
  CROSS JOIN LATERAL (
    SELECT oi2.*, SUM(oi2.subtotal) OVER () AS sum_subtotal,
      CASE
        WHEN oi2.pricing_mode IN ('piece','price') THEN 'piece'
        WHEN oi2.pricing_mode = 'gold' THEN 'gold'
        WHEN oi2.pricing_mode = 'weight'
             AND (COALESCE(oi2.product_name,'') ILIKE '%金条%' OR COALESCE(oi2.product_name,'') ILIKE '%金豆%') THEN 'gold'
        WHEN oi2.pricing_mode = 'weight' THEN 'weight'
        WHEN oi2.pricing_mode = '计价(按克)'
             THEN CASE WHEN COALESCE(oi2.product_name,'') ILIKE '%金条%' OR COALESCE(oi2.product_name,'') ILIKE '%金豆%' THEN 'gold' ELSE 'weight' END
        WHEN oi2.pricing_mode = '计件' THEN 'piece'
        WHEN oi2.pricing_mode = '金条' THEN 'gold'
        ELSE 'other' END AS cat
    FROM order_items oi2 WHERE oi2.order_id = o.id
  ) oi
  WHERE o.order_date >= p_from AND o.order_date < p_to
    AND o.status = '已完成' AND COALESCE(o.is_deleted,false) = false
    AND COALESCE(o.is_settled,false) = false;
  GET DIAGNOSTICS v_ins = ROW_COUNT;

  RETURN jsonb_build_object('from', p_from, 'to', p_to,
    'deleted', v_del, 'inserted', v_ins, 'skipped_settled', v_skip);
END; $$;

COMMENT ON FUNCTION public.recalc_commission_month(date, date) IS
  '按当前 commission_settings 重算指定月份（[p_from, p_to)）的 commission_items；跳过已财务结算订单';

-- ============================================================================
-- 用法：先改设置（例如把金条提成系数改成与计价一致），再执行重算
-- ============================================================================
-- 1) 看改后的系数
select rate_by_weight as 计价, rate_by_piece as 计件, rate_by_gold as 金条
from public.commission_settings where id = 1;

-- 2) 重算 2026 年 11 月（只影响 11-01 ~ 12-01 且未结算的已完成单）
-- select public.recalc_commission_month(date '2026-11-01', date '2026-12-01');

-- 3) 重算后核对这两位 11 月的提成（销售部分）
-- select sr.full_name, sum(ci.item_amount) as 业绩, sum(ci.commission_amount) as 提成
-- from public.commission_items ci
-- join public.orders o on o.id = ci.order_id
-- join public.staff_roles sr on sr.user_id = ci.staff_user_id
-- where o.order_date >= date '2026-11-01' and o.order_date < date '2026-12-01'
-- group by 1 order by 3 desc;
