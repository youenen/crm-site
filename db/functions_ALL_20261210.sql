-- ============================================================================
--  周大福 · 永嘉县双塔路珠宝店 CRM —— 数据库函数最终快照
--  导出日期：2026-12-10（清理僵尸函数后）
--  来源：pg_proc / pg_get_functiondef(oid)
--  项目域：https://ktdhpejnuueosmyiynzg.supabase.co
--
--  函数总数：21 个（从 25 清理 4 个僵尸后）
--
--  本文件 = 线上数据库 public schema 所有函数的完整可执行定义
--  重建数据库时，先执行本表结构，再执行本文件，再执行末尾的触发器绑定
--
--  历史清理记录：
--    2026-12-10 DROP FUNCTION fn_t_order_state_change()       （引用 t_order + skus 不存在）
--    2026-12-10 DROP FUNCTION fn_t_order_sync_commission()    （引用 t_order + skus 不存在）
--    2026-12-10 DROP FUNCTION fn_sync_order_commission()       （绑 orders 表与 fn_orders_audit_commission_snapshot 功能重叠，用 order_no 而非 order_id 做主键）
--    2026-12-10 DROP FUNCTION fn_update_updated_at()           （只剩 t_order 绑着，表本身 DROP 了）
--    2026-12-10 DROP TRIGGER trg_sync_order_commission ON orders（冲突触发器，两个提成函数同时绑在 orders 上）
--    2026-12-10 DROP TABLE t_order, t_order_item, t_order_idempotent（全 0 行空壳）
--    2026-12-10 REVOKE EXECUTE create/update/transfer_order_staff FROM anon, authenticated（前端绕过风险）
-- ============================================================================


-- ============================================================
--  ✅ 1. 核心触发器函数（绑定 orders / gold_recycle / sop_rules / sop_tasks）
-- ============================================================

CREATE OR REPLACE FUNCTION public.handle_order_state_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE
  v_rate_piece NUMERIC; v_rate_weight NUMERIC;
  v_pts INT := 0; v_piece_pts INT := 0; v_weight_pts INT := 0;
  v_piece_amt NUMERIC := 0; v_weight_amt NUMERIC := 0; v_total_sub NUMERIC := 0;
  v_old_pts INT := 0; v_deducted_pts INT := 0; v_cur_pts INT := 0;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = '待审核' AND COALESCE(OLD.points_deducted, 0) > 0 THEN
      v_deducted_pts := COALESCE(OLD.points_deducted, 0);
      UPDATE public.customers SET current_points = COALESCE(current_points, 0) + v_deducted_pts WHERE id = OLD.customer_id;
      INSERT INTO public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      SELECT OLD.customer_id, v_deducted_pts, COALESCE(current_points, 0),
             '订单 [' || COALESCE(OLD.order_no, OLD.id::text) || '] 删除订单退还抵扣积分', OLD.id, OLD.order_no
      FROM public.customers WHERE id = OLD.customer_id;
    ELSIF OLD.status = '已完成' THEN
      SELECT change_amount INTO v_old_pts FROM public.points_history
       WHERE related_order_id = OLD.id AND reason = '订单完成发积分' ORDER BY created_at ASC LIMIT 1;
      v_old_pts := COALESCE(v_old_pts, 0);
      UPDATE public.customers
         SET current_points = GREATEST(0, COALESCE(current_points, 0) - v_old_pts),
             total_points_earned = GREATEST(0, COALESCE(total_points_earned, 0) - v_old_pts),
             total_spend = GREATEST(0, COALESCE(total_spend, 0) - OLD.total_amount),
             order_count = GREATEST(0, COALESCE(order_count, 0) - 1) WHERE id = OLD.customer_id;
      IF v_old_pts > 0 THEN
        INSERT INTO public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
        SELECT OLD.customer_id, -v_old_pts, COALESCE(current_points, 0),
               '订单 [' || COALESCE(OLD.order_no, OLD.id::text) || '] 删除订单扣回消费积分', OLD.id, OLD.order_no
        FROM public.customers WHERE id = OLD.customer_id;
      END IF;
    END IF;
    RETURN NULL;
  END IF;

  IF NEW.status = '待审核' AND (TG_OP = 'INSERT' OR OLD.status IN ('草稿', '已驳回')) THEN
    v_deducted_pts := COALESCE(NEW.points_deducted, 0);
    IF v_deducted_pts > 0 THEN
      UPDATE public.customers SET current_points = COALESCE(current_points, 0) - v_deducted_pts
        WHERE id = NEW.customer_id AND COALESCE(current_points, 0) >= v_deducted_pts;
      IF NOT FOUND THEN
        SELECT COALESCE(current_points, 0) INTO v_cur_pts FROM public.customers WHERE id = NEW.customer_id;
        RAISE EXCEPTION '积分抵扣失败：订单 % 需抵扣 % 分，客户（ID=%）当前仅 % 分',
          COALESCE(NEW.order_no, NEW.id::text), v_deducted_pts, NEW.customer_id, v_cur_pts;
      END IF;
      INSERT INTO public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      SELECT NEW.customer_id, -v_deducted_pts, COALESCE(current_points, 0),
             '订单 [' || COALESCE(NEW.order_no, NEW.id::text) || '] 提交审核冻结积分', NEW.id, NEW.order_no
      FROM public.customers WHERE id = NEW.customer_id;
    END IF;
  ELSIF NEW.status = '已完成' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM '已完成') THEN
    SELECT value::numeric INTO v_rate_piece FROM public.system_settings WHERE key = 'points_rate_piece';
    SELECT value::numeric INTO v_rate_weight FROM public.system_settings WHERE key = 'points_rate_weight';
    IF v_rate_piece IS NULL OR v_rate_piece <= 0 THEN v_rate_piece := 1; END IF;
    IF v_rate_weight IS NULL OR v_rate_weight <= 0 THEN v_rate_weight := 0.5; END IF;

    SELECT
      COALESCE(SUM(CASE WHEN pricing_mode = 'piece' THEN subtotal ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN pricing_mode = 'weight' THEN subtotal ELSE 0 END), 0),
      COALESCE(SUM(subtotal), 0)
    INTO v_piece_amt, v_weight_amt, v_total_sub FROM public.order_items WHERE order_id = NEW.id;

    IF v_total_sub > 0 THEN
      v_piece_amt := GREATEST(COALESCE(NEW.total_amount, 0), 0) * v_piece_amt / v_total_sub;
      v_weight_amt := GREATEST(COALESCE(NEW.total_amount, 0), 0) * v_weight_amt / v_total_sub;
    ELSE v_piece_amt := 0; v_weight_amt := 0; END IF;

    v_piece_pts := CAST(FLOOR(v_piece_amt * v_rate_piece) AS INT);
    v_weight_pts := CAST(FLOOR(v_weight_amt * v_rate_weight) AS INT);
    v_pts := v_piece_pts + v_weight_pts;

    UPDATE public.customers
       SET current_points = COALESCE(current_points, 0) + v_pts,
           total_points_earned = COALESCE(total_points_earned, 0) + v_pts,
           total_spend = COALESCE(total_spend, 0) + GREATEST(COALESCE(NEW.total_amount, 0), 0),
           order_count = COALESCE(order_count, 0) + 1 WHERE id = NEW.customer_id;

    IF v_pts > 0 THEN
      INSERT INTO public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      SELECT NEW.customer_id, v_pts, COALESCE(current_points, 0),
             '订单完成发积分', NEW.id, NEW.order_no FROM public.customers WHERE id = NEW.customer_id;
    END IF;
  ELSIF NEW.status IN ('已驳回', '已取消') AND OLD.status NOT IN ('已取消', '已驳回', '草稿') THEN
    v_deducted_pts := COALESCE(OLD.points_deducted, 0);
    IF v_deducted_pts > 0 THEN
      UPDATE public.customers SET current_points = COALESCE(current_points, 0) + v_deducted_pts WHERE id = NEW.customer_id;
      INSERT INTO public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      SELECT NEW.customer_id, v_deducted_pts, COALESCE(current_points, 0),
             '订单退回/取消退还抵扣积分', NEW.id, NEW.order_no
      FROM public.customers WHERE id = NEW.customer_id;
    END IF;
    IF OLD.status = '已完成' THEN
      SELECT change_amount INTO v_old_pts FROM public.points_history
       WHERE related_order_id = NEW.id AND reason = '订单完成发积分' ORDER BY created_at ASC LIMIT 1;
      v_old_pts := COALESCE(v_old_pts, 0);
      UPDATE public.customers
         SET current_points = GREATEST(0, COALESCE(current_points, 0) - v_old_pts),
             total_points_earned = GREATEST(0, COALESCE(total_points_earned, 0) - v_old_pts),
             total_spend = GREATEST(0, COALESCE(total_spend, 0) - OLD.total_amount),
             order_count = GREATEST(0, COALESCE(order_count, 0) - 1) WHERE id = NEW.customer_id;
      IF v_old_pts > 0 THEN
        INSERT INTO public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
        SELECT NEW.customer_id, -v_old_pts, COALESCE(current_points, 0),
               '订单退回/取消扣回消费积分', NEW.id, NEW.order_no
        FROM public.customers WHERE id = NEW.customer_id;
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END; $function$;

CREATE OR REPLACE FUNCTION public.fn_orders_audit_commission_snapshot()
RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE cfg RECORD; base NUMERIC;
BEGIN
  SELECT rate_by_weight/100 AS rate_weight, rate_by_piece/100 AS rate_piece, rate_by_gold/100 AS rate_gold
  INTO cfg FROM commission_settings WHERE id = 1;
  IF cfg IS NULL THEN RAISE WARNING 'commission_settings 缺少 id=1 的配置'; END IF;
  base := GREATEST(COALESCE(NEW.total_amount, 0) + COALESCE(NEW.points_discount_amount, 0), 0);

  IF NEW.status = '已完成' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM '已完成') THEN
    DELETE FROM commission_items WHERE order_id = NEW.id;
    INSERT INTO commission_items (order_id, order_no, order_date, item_id, product_name,
      item_amount, commission_rate, item_points_amount, commission_amount, category, staff_user_id)
    SELECT NEW.id, NEW.order_no, NEW.order_date, oi.id, oi.product_name,
      ROUND(oi.subtotal / NULLIF(oi.sum_subtotal, 0) * base
            * COALESCE((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100, 2),
      CASE oi.cat WHEN 'weight' THEN cfg.rate_weight * 100 WHEN 'piece' THEN cfg.rate_piece * 100 WHEN 'gold' THEN cfg.rate_gold * 100 ELSE 0 END,
      0.00,
      ROUND(oi.subtotal / NULLIF(oi.sum_subtotal, 0) * base
            * COALESCE((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100
            * CASE oi.cat WHEN 'weight' THEN cfg.rate_weight WHEN 'piece' THEN cfg.rate_piece WHEN 'gold' THEN cfg.rate_gold ELSE 0 END, 2),
      oi.cat, (p->>'staff_user_id')::uuid
    FROM jsonb_array_elements(NEW.commissions) p
    CROSS JOIN (
      SELECT oi2.*, SUM(oi2.subtotal) OVER () AS sum_subtotal,
      CASE
        WHEN oi2.pricing_mode = 'piece' OR oi2.pricing_mode = 'price' THEN 'piece'
        WHEN oi2.pricing_mode = 'gold' THEN 'gold'
        WHEN oi2.pricing_mode = 'weight' AND (COALESCE(oi2.product_name,'') ILIKE '%金条%' OR COALESCE(oi2.product_name,'') ILIKE '%金豆%') THEN 'gold'
        WHEN oi2.pricing_mode = 'weight' THEN 'weight'
        WHEN oi2.pricing_mode = '计价(按克)' THEN CASE WHEN COALESCE(oi2.product_name,'') ILIKE '%金条%' OR COALESCE(oi2.product_name,'') ILIKE '%金豆%' THEN 'gold' ELSE 'weight' END
        WHEN oi2.pricing_mode = '计件' THEN 'piece'
        WHEN oi2.pricing_mode = '金条' THEN 'gold'
        ELSE 'other' END AS cat
      FROM order_items oi2 WHERE oi2.order_id = NEW.id
    ) oi;
  END IF;
  IF NEW.status IN ('待审核','已驳回') AND OLD.status = '已完成' THEN
    DELETE FROM commission_items WHERE order_id = NEW.id;
  END IF;
  RETURN NEW;
END; $function$;

CREATE OR REPLACE FUNCTION public.prevent_settled_order_update()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF OLD.is_settled = true AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.commissions IS DISTINCT FROM OLD.commissions) THEN
    RAISE EXCEPTION '该订单已财务结算，禁止修改订单状态与业绩分配';
  END IF;
  RETURN NEW;
END; $function$;

CREATE OR REPLACE FUNCTION public.fn_recycle_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN NEW.updated_at := now(); RETURN NEW; END $function$;

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN NEW.updated_at = now(); RETURN NEW; END $function$;


-- ============================================================
--  ✅ 2. 建单/改单/转移 RPC（Edge Function 调，已加 EXECUTE 权限加固）
-- ============================================================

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
    points_deducted, points_discount_amount, status, remark, staff_user_id, commissions)
  VALUES (p_customer_id, v_order_no, (p_order ->> 'order_date')::date,
    (p_order ->> 'total_amount')::numeric, (p_order ->> 'original_amount')::numeric,
    (p_order ->> 'trade_in_amount')::numeric, (p_order ->> 'trade_in_weight')::numeric,
    p_order -> 'trade_in_details', (p_order ->> 'rounding_amount')::numeric, p_order ->> 'rounding_strategy',
    (p_order ->> 'points_deducted')::int, (p_order ->> 'points_discount_amount')::numeric,
    p_order ->> 'status', p_order ->> 'remark', v_staff_uid, p_order -> 'commissions')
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
    commissions = p_order -> 'commissions'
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

CREATE OR REPLACE FUNCTION public.transfer_order_staff(v_p_order_id bigint, v_p_new_staff_user_id uuid, v_p_remark text DEFAULT ''::text)
RETURNS jsonb LANGUAGE plpgsql AS $function$
DECLARE v_order_rec RECORD; v_comm_json jsonb;
BEGIN
  SELECT id, total_amount, is_settled INTO v_order_rec FROM orders WHERE id = v_p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '订单不存在'; END IF;

  DELETE FROM order_staff_commissions WHERE order_id = v_p_order_id;
  INSERT INTO order_staff_commissions (order_id, staff_user_id, commission_rate, commission_amount, role, created_at)
  VALUES (v_p_order_id, v_p_new_staff_user_id, 100, v_order_rec.total_amount, 'main', now());

  v_comm_json := jsonb_build_array(jsonb_build_object(
    'staff_user_id', v_p_new_staff_user_id, 'commission_rate', 100,
    'commission_amount', v_order_rec.total_amount, 'role', 'main'));

  UPDATE orders SET staff_user_id = v_p_new_staff_user_id, commissions = v_comm_json, updated_at = now()
  WHERE id = v_p_order_id;

  RETURN jsonb_build_object('success', true, 'order_id', v_p_order_id, 'new_staff_user_id', v_p_new_staff_user_id, 'remark', v_p_remark);
END; $function$;


-- ============================================================
--  ✅ 3. SOP 引擎 RPC（Edge Function 定时调）
--    依赖列：customers.lifecycle_start_at, points_history.expire_at（已确认存在 ✅）
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_lifecycle_matched_customers(
  p_lifecycle text, p_rule_code text, p_delay_days integer
) RETURNS TABLE(id bigint, name text, owner_id uuid, total_expiring_points numeric)
LANGUAGE plpgsql AS $function$
BEGIN
  RETURN QUERY SELECT c.id, c.name, c.owner_id, 0::numeric
  FROM public.customers c WHERE c.lifecycle = p_lifecycle AND c.is_deleted = false
    AND CURRENT_DATE >= (COALESCE(c.lifecycle_start_at::date, c.created_at::date) + p_delay_days);
END; $function$;

CREATE OR REPLACE FUNCTION public.get_anniversary_matched_customers(
  p_date_field text, p_target_mmdd text, p_rule_code text
) RETURNS TABLE(id bigint, name text, owner_id uuid, total_expiring_points numeric)
LANGUAGE plpgsql SECURITY DEFINER AS $function$
BEGIN
  IF p_date_field = 'birthday' THEN
    RETURN QUERY SELECT c.id, c.name, c.owner_id, 0::numeric
      FROM public.customers c WHERE to_char(c.birthday, 'MM-DD') = p_target_mmdd AND c.is_deleted = false;
  ELSIF p_date_field = 'anniversary' THEN
    RETURN QUERY SELECT c.id, c.name, c.owner_id, 0::numeric
      FROM public.customers c WHERE to_char(c.anniversary, 'MM-DD') = p_target_mmdd AND c.is_deleted = false;
  END IF;
END; $function$;

CREATE OR REPLACE FUNCTION public.get_points_expiring_customers(p_days_before integer)
RETURNS TABLE(id bigint, name text, owner_id uuid, total_expiring_points numeric)
LANGUAGE plpgsql SECURITY DEFINER AS $function$
BEGIN
  RETURN QUERY
  SELECT c.id, c.name, c.owner_id, COALESCE(SUM(ph.change_amount), 0)::numeric AS total_expiring_points
  FROM customers c JOIN points_history ph ON c.id = ph.customer_id
  WHERE c.is_deleted = false AND ph.change_amount > 0
    AND ph.expire_at IS NOT NULL
    AND ph.expire_at::date <= (CURRENT_DATE + p_days_before)
    AND ph.expire_at::date >= CURRENT_DATE
  GROUP BY c.id, c.name, c.owner_id HAVING SUM(ph.change_amount) > 0;
END; $function$;


-- ============================================================
--  ✅ 4. 前端直接调用 RPC（带 auth.uid 动态查询）
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_customers_count(
  p_is_sales boolean DEFAULT false, p_search text DEFAULT NULL,
  p_lc text DEFAULT NULL, p_rfm text DEFAULT NULL,
  p_source text DEFAULT NULL, p_group text DEFAULT 'all'
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE v_count bigint; v_uid uuid; v_sql text;
BEGIN
  v_uid := auth.uid();
  v_sql := 'SELECT count(*) FROM public.customers WHERE is_deleted = false';
  IF p_is_sales THEN v_sql := v_sql || format(' AND owner_id = %L', v_uid); END IF;
  IF p_lc IS NOT NULL AND p_lc != '' THEN v_sql := v_sql || format(' AND lifecycle = %L', p_lc); END IF;
  IF p_rfm IS NOT NULL AND p_rfm != '' THEN v_sql := v_sql || format(' AND rfm = %L', p_rfm); END IF;
  IF p_source IS NOT NULL AND p_source != '' AND p_source != '未填写' THEN v_sql := v_sql || format(' AND source = %L', p_source); END IF;
  IF p_group = 'new' THEN v_sql := v_sql || ' AND lifecycle IN (''潜客期'',''新客期'',''成长期'')';
  ELSIF p_group = 'old' THEN v_sql := v_sql || ' AND lifecycle = ''成熟期''';
  ELSIF p_group = 'sleep' THEN v_sql := v_sql || ' AND lifecycle IN (''衰退期'',''流失期'')';
  END IF;
  IF p_search IS NOT NULL AND p_search != '' THEN
    v_sql := v_sql || format(' AND (name ILIKE %L OR phone = %L OR member_card_no ILIKE %L)',
      '%'||p_search||'%', p_search, '%'||p_search||'%');
  END IF;
  EXECUTE v_sql INTO v_count;
  RETURN v_count;
END; $function$;

CREATE OR REPLACE FUNCTION public.get_orders_count(
  p_is_sales boolean DEFAULT false, p_search text DEFAULT NULL,
  p_status text DEFAULT NULL, p_start_date text DEFAULT NULL, p_end_date text DEFAULT NULL
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE v_count bigint; v_uid uuid; v_sql text;
BEGIN
  v_uid := auth.uid();
  v_sql := 'SELECT count(*) FROM public.orders o LEFT JOIN public.customers c ON o.customer_id = c.id WHERE 1=1';
  IF p_is_sales THEN v_sql := v_sql || format(' AND o.staff_user_id = %L', v_uid); END IF;
  IF p_status IS NOT NULL AND p_status != '' AND p_status != '全部状态' THEN v_sql := v_sql || format(' AND o.status = %L', p_status); END IF;
  IF p_start_date IS NOT NULL AND p_start_date != '' THEN v_sql := v_sql || format(' AND o.order_date >= %L', p_start_date); END IF;
  IF p_end_date IS NOT NULL AND p_end_date != '' THEN v_sql := v_sql || format(' AND o.order_date <= %L', p_end_date); END IF;
  IF p_search IS NOT NULL AND p_search != '' THEN
    v_sql := v_sql || format(' AND (o.order_no ILIKE %L OR c.name ILIKE %L OR c.phone = %L)',
      '%'||p_search||'%', '%'||p_search||'%', p_search);
  END IF;
  EXECUTE v_sql INTO v_count;
  RETURN v_count;
END; $function$;

CREATE OR REPLACE FUNCTION public.get_customer_passport(p_id bigint)
RETURNS TABLE(id bigint, name text, current_points integer, member_card_no text, gender text, vip_level text, recent_items text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  RETURN QUERY
  SELECT c.id, c.name::TEXT, COALESCE(c.current_points, 0)::INT, c.member_card_no::TEXT, c.gender::TEXT,
    (CASE WHEN c.total_spend >= 50000 THEN '黑金 VIP' WHEN c.total_spend >= 20000 THEN '白金 VIP' ELSE '黄金 VIP' END)::TEXT,
    COALESCE((SELECT string_agg(product_name, '、') FROM order_items oi JOIN orders o ON oi.order_id = o.id
      WHERE o.customer_id = c.id AND o.status = '已完成' LIMIT 3), '暂无购买记录')::TEXT
  FROM public.customers c WHERE c.id = p_id AND c.is_deleted = false;
END; $function$;


-- ============================================================
--  ✅ 5. 运维/定时任务（建议 Edge Function 每日 0 点跑）
-- ============================================================

CREATE OR REPLACE FUNCTION public.auto_update_rfm() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $function$
BEGIN
  WITH order_stats AS (
    SELECT customer_id,
           COUNT(*) FILTER (WHERE status != '已取消') AS order_cnt_12m,
           COALESCE(SUM(total_amount) FILTER (WHERE status != '已取消'), 0) AS spend_12m
    FROM orders WHERE order_date >= CURRENT_DATE - INTERVAL '12 months' GROUP BY customer_id
  ),
  rfm_flags AS (
    SELECT c2.id,
      CASE WHEN c2.last_visit >= CURRENT_DATE - INTERVAL '90 days' THEN '高R' ELSE '低R' END AS r_flag,
      CASE WHEN COALESCE(os.order_cnt_12m, 0) >= 2 THEN '高F' ELSE '低F' END AS f_flag,
      CASE WHEN COALESCE(os.spend_12m, 0) >= 20000 THEN '高M' ELSE '低M' END AS m_flag,
      c2.total_spend AS history_spend
    FROM customers c2 LEFT JOIN order_stats os ON os.customer_id = c2.id
  )
  UPDATE customers c SET
    rfm = CASE
      WHEN f.r_flag='高R' AND f.f_flag='高F' AND f.m_flag='高M' THEN '重要价值客户'
      WHEN f.r_flag='高R' AND f.f_flag='低F' AND f.m_flag='高M' THEN '重要发展客户'
      WHEN f.r_flag='高R' AND f.f_flag='高F' AND f.m_flag='低M' THEN '重要保持客户'
      WHEN f.r_flag='高R' AND f.f_flag='低F' AND f.m_flag='低M' THEN '一般发展客户'
      WHEN f.r_flag='低R' AND f.f_flag='高F' AND f.m_flag='高M' THEN '重要挽留客户'
      WHEN f.r_flag='低R' AND f.f_flag='高F' AND f.m_flag='低M' THEN '一般保持客户'
      WHEN f.r_flag='低R' AND f.f_flag='低F' AND f.m_flag='高M' THEN '一般价值客户'
      ELSE '一般挽留客户' END,
    churn_warning = CASE WHEN f.r_flag='低R' AND (f.history_spend >= 10000 OR f.m_flag='高M') THEN true ELSE false END
  FROM rfm_flags f WHERE c.id = f.id AND c.is_deleted = false;
END; $function$;

CREATE OR REPLACE FUNCTION public.update_customer_lifecycle() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $function$
BEGIN
  -- 只在“生命周期阶段真正发生变化”时重置 lifecycle_start_at，
  -- 否则基于“阶段开始 + delay_days”的 SOP 规则永远算不到天数。
  WITH calc AS (
    SELECT c.id,
      CASE
        WHEN (c.last_visit IS NOT NULL AND (CURRENT_DATE - c.last_visit::date) > 270)
          OR (c.last_visit IS NULL AND (CURRENT_DATE - c.created_at::date) > 180) THEN '流失期'
        WHEN c.last_visit IS NOT NULL AND (CURRENT_DATE - c.last_visit::date) > 180 THEN '衰退期'
        WHEN c.order_count >= 2 AND (c.last_visit IS NULL OR (CURRENT_DATE - c.last_visit::date) <= 180) THEN '成熟期'
        WHEN c.order_count = 1 AND (c.last_visit IS NULL OR (CURRENT_DATE - c.last_visit::date) <= 180) THEN '成长期'
        WHEN (CURRENT_DATE - c.created_at::date) <= 30 AND (c.order_count = 0 OR c.order_count IS NULL) THEN '新客期'
        ELSE '潜客期' END AS new_lc
    FROM customers c
    WHERE c.is_deleted = false
  )
  UPDATE customers c
     SET lifecycle = calc.new_lc,
         lifecycle_start_at = CASE
           WHEN c.lifecycle IS DISTINCT FROM calc.new_lc THEN NOW()
           ELSE c.lifecycle_start_at END
    FROM calc
   WHERE c.id = calc.id;
END; $function$;

CREATE OR REPLACE FUNCTION public.drop_customers_to_pool() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE v_days int; v_cutoff_date date;
BEGIN
  SELECT value::int INTO v_days FROM system_settings WHERE key = 'pool_drop_days';
  IF v_days IS NULL OR v_days <= 0 THEN v_days := 30; END IF;
  v_cutoff_date := CURRENT_DATE - v_days;

  UPDATE customers SET owner_id = NULL, last_visit_staff_id = NULL
  WHERE owner_id IS NOT NULL AND is_deleted = false
    -- 取「最近一次跟进 / 认领 / 建档」里最新的一天作为计时基准
    AND GREATEST(
          COALESCE(last_visit::date, DATE '1900-01-01'),
          COALESCE(claimed_at::date, DATE '1900-01-01'),
          COALESCE(created_at::date, DATE '1900-01-01')
        ) < v_cutoff_date
    AND id NOT IN (SELECT customer_id FROM orders WHERE status IN ('待处理', '待审核'));
END; $function$;

-- 转介绍首单奖励：被推荐客户完成首单时，给推荐人发放积分（幂等，COALESCE 默认 5000）
CREATE OR REPLACE FUNCTION public.fn_award_referral_bonus() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE v_ref bigint; v_bonus int; v_completed int;
BEGIN
  IF NEW.status <> '已完成' THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = '已完成' THEN RETURN NULL; END IF;

  SELECT referrer_customer_id INTO v_ref FROM public.customers WHERE id = NEW.customer_id;
  IF v_ref IS NULL OR v_ref = NEW.customer_id THEN RETURN NULL; END IF;

  -- 只在被推荐客户的“首单”完成时奖励
  SELECT count(*) INTO v_completed FROM public.orders
   WHERE customer_id = NEW.customer_id AND status = '已完成' AND is_deleted = false;
  IF v_completed <> 1 THEN RETURN NULL; END IF;

  -- 幂等：该订单已发过转介绍奖励则跳过
  IF EXISTS (SELECT 1 FROM public.points_history WHERE related_order_id = NEW.id AND reason LIKE '转介绍%') THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(value::int, 5000) INTO v_bonus FROM public.system_settings WHERE key = 'referral_bonus_points';
  IF v_bonus IS NULL OR v_bonus <= 0 THEN v_bonus := 5000; END IF;

  UPDATE public.customers
     SET current_points = COALESCE(current_points, 0) + v_bonus,
         total_points_earned = COALESCE(total_points_earned, 0) + v_bonus
   WHERE id = v_ref;

  INSERT INTO public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
  SELECT v_ref, v_bonus, COALESCE(current_points, 0),
         '转介绍奖励：被推荐客户 [' || COALESCE(NEW.order_no, NEW.id::text) || '] 首单完成',
         NEW.id, NEW.order_no
  FROM public.customers WHERE id = v_ref;

  RETURN NULL;
END; $function$;

DROP TRIGGER IF EXISTS trg_award_referral_bonus ON public.orders;
CREATE TRIGGER trg_award_referral_bonus AFTER INSERT OR UPDATE OF status ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.fn_award_referral_bonus();

CREATE OR REPLACE FUNCTION public.refresh_daily_stats() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $function$
BEGIN
  INSERT INTO daily_stats (stat_date, total_orders, total_amount)
  SELECT order_date::date, COUNT(id), COALESCE(SUM(total_amount), 0)
  FROM orders WHERE is_deleted = false AND status IN ('已完成', 'completed')
  GROUP BY order_date::date
  ON CONFLICT (stat_date) DO UPDATE SET total_orders = EXCLUDED.total_orders, total_amount = EXCLUDED.total_amount, updated_at = NOW();
END; $function$;


-- ============================================================
--  ✅ 6. 权限工具函数（前端直接 rpc 取角色/管理员判断）
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $function$
  SELECT role FROM staff_roles WHERE user_id = auth.uid() LIMIT 1; $function$;

CREATE OR REPLACE FUNCTION public.is_business_super_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT EXISTS (SELECT 1 FROM public.staff_roles WHERE user_id = auth.uid() AND role = '超级管理员'); $function$;

CREATE OR REPLACE FUNCTION public.set_current_user_role() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE v_role text;
BEGIN SELECT role INTO v_role FROM staff_roles WHERE user_id = auth.uid();
  PERFORM set_config('app.current_role', coalesce(v_role,''), true); END; $function$;


-- ============================================================
--  触发器绑定（重建数据库时需要执行）
-- ============================================================
DROP TRIGGER IF EXISTS trg_order_state_change ON public.orders;
CREATE TRIGGER trg_order_state_change AFTER INSERT OR DELETE OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.handle_order_state_change();

DROP TRIGGER IF EXISTS trg_orders_audit_commission ON public.orders;
CREATE TRIGGER trg_orders_audit_commission AFTER UPDATE OF status, commissions ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.fn_orders_audit_commission_snapshot();

DROP TRIGGER IF EXISTS trg_prevent_settled_update ON public.orders;
CREATE TRIGGER trg_prevent_settled_update BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.prevent_settled_order_update();

DROP TRIGGER IF EXISTS trg_recycle_touch_updated_at ON public.gold_recycle_orders;
CREATE TRIGGER trg_recycle_touch_updated_at BEFORE UPDATE ON public.gold_recycle_orders
  FOR EACH ROW EXECUTE FUNCTION public.fn_recycle_touch_updated_at();

DROP TRIGGER IF EXISTS trg_sop_rules_updated ON public.sop_rules;
CREATE TRIGGER trg_sop_rules_updated BEFORE UPDATE ON public.sop_rules
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS trg_sop_tasks_updated ON public.sop_tasks;
CREATE TRIGGER trg_sop_tasks_updated BEFORE UPDATE ON public.sop_tasks
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


-- ============================================================
--  🛡️ 权限加固（2026-12-10 已执行：防止前端绕过 Edge 层 RPC 建单改单）
-- ============================================================
-- （执行日志已记入上方 header，此行留档备查）
