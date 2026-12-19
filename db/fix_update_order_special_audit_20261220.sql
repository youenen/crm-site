-- ============================================================================
-- update_order_with_items：补写 is_special_audit（特价审批标记）
--
-- 背景：这个函数被「编辑订单」使用（edge create_order_with_customer → 这里）。
--       原版本 UPDATE orders 只写 16 列，没有 is_special_audit，
--       于是编辑订单时勾/取消「特价」都不会落库，库里一直保持新建时的值。
--       新建订单走 create_order_with_items（已由 fix_create_order_special_audit_20261215.sql 修好）。
--
-- 改动：只在 UPDATE orders 的列清单里加一行，其余字段与全部逻辑一字未动：
--    只在 UPDATE 列清单里加了 is_special_audit 一个字段，其余一字未动。
--   含义：前端带了就按前端的改；没带（NULL 或空串）就保持库里原值，不会被清成 false。
--
-- 执行位置：Supabase → SQL Editor → 整段粘贴运行（CREATE OR REPLACE，可重复执行）
-- 前置：edge create_order_with_customer 已重新部署（它需要把 is_special_audit 传进来）
-- ============================================================================
CREATE OR REPLACE FUNCTION public.update_order_with_items(p_order_id bigint, p_customer_id bigint, p_order jsonb, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE
  v_staff_uid uuid; v_row record; v_comm_row record; v_order_no text; v_old_customer bigint;
BEGIN
  IF p_order_id IS NULL THEN RAISE EXCEPTION 'order_id 不能为空'; END IF;
  IF p_customer_id IS NULL THEN RAISE EXCEPTION 'customer_id 不能为空'; END IF;
  SELECT customer_id INTO v_old_customer FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到该订单（id=%）', p_order_id; END IF;
  IF v_old_customer <> p_customer_id THEN
    RAISE EXCEPTION '不允许修改订单所属客户（原客户ID=%，新客户ID=%）', v_old_customer, p_customer_id; END IF;
  IF NOT EXISTS (SELECT 1 FROM customers WHERE id = p_customer_id AND is_deleted = false) THEN
    RAISE EXCEPTION '客户不存在或者已经被删除，禁止更新订单'; END IF;
  v_order_no := trim(p_order ->> 'order_no');
  IF v_order_no IS NULL OR v_order_no = '' THEN RAISE EXCEPTION '订单号order_no不能为空'; END IF;
  v_staff_uid := (p_order ->> 'staff_user_id')::uuid;

  UPDATE orders SET
    customer_id = p_customer_id, order_no = v_order_no,
    order_date = (p_order ->> 'order_date')::date,
    total_amount = (p_order ->> 'total_amount')::numeric,
    original_amount = (p_order ->> 'original_amount')::numeric,
    trade_in_amount = (p_order ->> 'trade_in_amount')::numeric,
    trade_in_weight = (p_order ->> 'trade_in_weight')::numeric,
    trade_in_details = p_order -> 'trade_in_details',
    rounding_amount = (p_order ->> 'rounding_amount')::numeric,
    rounding_strategy = p_order ->> 'rounding_strategy',
    points_deducted = (p_order ->> 'points_deducted')::int,
    points_discount_amount = (p_order ->> 'points_discount_amount')::numeric,
    status = p_order ->> 'status',
    remark = p_order ->> 'remark',
    staff_user_id = v_staff_uid,
    commissions = p_order -> 'commissions',
    is_special_audit = COALESCE(NULLIF(p_order ->> 'is_special_audit', '')::boolean, is_special_audit)
  WHERE id = p_order_id;

  DELETE FROM order_items WHERE order_id = p_order_id;
  FOR v_row IN SELECT * FROM jsonb_to_recordset(p_items)
    AS x(product_name text, product_moldno text, pricing_mode text, quantity numeric,
         unit_price numeric, weight_gram numeric, subtotal numeric,
         discount_rate numeric, gram_discount numeric, labor_cost numeric)
  LOOP
    INSERT INTO order_items (order_id, product_name, product_moldno, pricing_mode,
      quantity, unit_price, weight_gram, subtotal, discount_rate, gram_discount, labor_cost)
    VALUES (p_order_id, v_row.product_name, v_row.product_moldno, v_row.pricing_mode,
      v_row.quantity, v_row.unit_price, v_row.weight_gram, v_row.subtotal,
      v_row.discount_rate, v_row.gram_discount, v_row.labor_cost);
  END LOOP;

  DELETE FROM order_staff_commissions WHERE order_id = p_order_id;
  FOR v_comm_row IN SELECT * FROM jsonb_to_recordset(p_order -> 'commissions')
    AS x(staff_user_id uuid, commission_rate numeric, commission_amount numeric, role text)
  LOOP
    INSERT INTO order_staff_commissions (order_id, staff_user_id, commission_rate, commission_amount, role, created_at)
    VALUES (p_order_id, v_comm_row.staff_user_id, v_comm_row.commission_rate,
      v_comm_row.commission_amount, v_comm_row.role, now());
  END LOOP;
  RETURN jsonb_build_object('order_id', p_order_id, 'order_no', v_order_no);
END; $function$;

-- ============================================================================
-- 执行后自检（可选，单独运行）
-- 1) 确认函数体里已经包含这一列：
--    SELECT pg_get_functiondef('public.update_order_with_items(bigint,bigint,jsonb,jsonb)'::regprocedure) LIKE '%is_special_audit%';
--    期望：t
-- 2) 抽查最近编辑过的订单，is_special_audit 是否与界面勾选一致：
--    SELECT id, order_no, is_special_audit, special_approved_at FROM orders ORDER BY id DESC LIMIT 10;
-- ============================================================================
