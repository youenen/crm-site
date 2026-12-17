-- ============================================================================
-- create_order_with_items：补写 is_special_audit（特价审批标记）
-- 背景：临时接待开单走 app_api 的 orders/create → 这个 RPC，
--       而该函数原来只写 16 个字段，没有 is_special_audit，
--       于是「低折扣/大克减」的临时单即使标记了特价，库里的 is_special_audit 仍是 false，
--       店长审核时看不到特价提示（正式开单走 edge 的 create_order_with_customer，不受影响）。
-- 改动：只加一列 is_special_audit，其余字段与逻辑完全不变。
-- 执行位置：Supabase → SQL Editor → 整段粘贴运行（可重复执行）
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_order_with_items(p_customer_id bigint, p_order jsonb, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE
  v_order_id bigint; v_staff_uid uuid; v_row record; v_comm_row record; v_order_no text;
BEGIN
  IF p_customer_id IS NULL THEN RAISE EXCEPTION 'customer_id 不能为空'; END IF;
  IF NOT EXISTS (SELECT 1 FROM customers WHERE id = p_customer_id AND is_deleted = false) THEN
    RAISE EXCEPTION '客户不存在或者已经被删除，禁止开单'; END IF;
  v_order_no := trim(p_order ->> 'order_no');
  IF v_order_no IS NULL OR v_order_no = '' THEN RAISE EXCEPTION '订单号order_no不能为空'; END IF;
  v_staff_uid := (p_order ->> 'staff_user_id')::uuid;

  INSERT INTO orders (customer_id, order_no, order_date, total_amount, original_amount,
    trade_in_amount, trade_in_weight, trade_in_details, rounding_amount, rounding_strategy,
    points_deducted, points_discount_amount, status, remark, staff_user_id, commissions,
    is_special_audit)
  VALUES (p_customer_id, v_order_no, (p_order ->> 'order_date')::date,
    (p_order ->> 'total_amount')::numeric, (p_order ->> 'original_amount')::numeric,
    (p_order ->> 'trade_in_amount')::numeric, (p_order ->> 'trade_in_weight')::numeric,
    p_order -> 'trade_in_details', (p_order ->> 'rounding_amount')::numeric, p_order ->> 'rounding_strategy',
    (p_order ->> 'points_deducted')::int, (p_order ->> 'points_discount_amount')::numeric,
    p_order ->> 'status', p_order ->> 'remark', v_staff_uid, p_order -> 'commissions',
    COALESCE((p_order ->> 'is_special_audit')::boolean, false))
  RETURNING id INTO v_order_id;

  FOR v_row IN SELECT * FROM jsonb_to_recordset(p_items)
    AS x(product_name text, product_moldno text, pricing_mode text, quantity numeric,
         unit_price numeric, weight_gram numeric, subtotal numeric,
         discount_rate numeric, gram_discount numeric, labor_cost numeric)
  LOOP
    INSERT INTO order_items (order_id, product_name, product_moldno, pricing_mode,
      quantity, unit_price, weight_gram, subtotal, discount_rate, gram_discount, labor_cost)
    VALUES (v_order_id, v_row.product_name, v_row.product_moldno, v_row.pricing_mode,
      v_row.quantity, v_row.unit_price, v_row.weight_gram, v_row.subtotal,
      v_row.discount_rate, v_row.gram_discount, v_row.labor_cost);
  END LOOP;

  FOR v_comm_row IN SELECT * FROM jsonb_to_recordset(p_order -> 'commissions')
    AS x(staff_user_id uuid, commission_rate numeric, commission_amount numeric, role text)
  LOOP
    INSERT INTO order_staff_commissions (order_id, staff_user_id, commission_rate, commission_amount, role)
    VALUES (v_order_id, v_comm_row.staff_user_id, v_comm_row.commission_rate, v_comm_row.commission_amount, v_comm_row.role);
  END LOOP;

  RETURN jsonb_build_object('order_id', v_order_id, 'order_no', v_order_no);
END; $function$;

COMMENT ON FUNCTION public.create_order_with_items(bigint, jsonb, jsonb) IS
  '开单 RPC（app_api orders/create 使用）：写 orders + order_items + order_staff_commissions；含 is_special_audit 特价标记';

-- 验证：函数已更新
select proname, pg_get_function_identity_arguments(oid) as args
from pg_proc
where proname = 'create_order_with_items';

-- 验证：最近 5 张临时单的特价标记（有低折扣的单应该是 true）
-- select id, order_no, status, is_special_audit, created_at
-- from public.orders order by id desc limit 5;
