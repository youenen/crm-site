-- ============================================================================
--  周大福 · 永嘉县双塔路珠宝店 CRM —— 数据库函数快照
--  生成日期：2026-12-08
--  项目域：https://ktdhpejnuueosmyiynzg.supabase.co
--
--  【重要说明】
--  1. 本文件记录的是 2026-12-08 修复后「下发」的函数版本，用于版本留档与灾备还原。
--  2. 使用前请先执行文末【核对脚本】，确认数据库中的实际定义与本文件一致。
--  3. 本文件包含 4 个函数 + 2 个触发器绑定 + 1 组权限加固语句。
--
--  【本次修复要点】
--  · handle_order_state_change
--      - 扣减抵扣积分时增加余额下限校验，不足则报错拦截
--      - 发分/扣分流水回填 related_order_no
--      - INSERT 直接以「已完成」建单也能正常发分
--      - 修复 v_old_pts 为 NULL 导致 GREATEST(0, x-NULL)=0 清空客户积分的致命缺陷
--      - 增加 DELETE 分支，避免物理删单时触发器报错 + 积分残留
--      - 积分基数改为 total_amount（实付），按品类占比等比分摊
--  · fn_orders_audit_commission_snapshot
--      - pricing_mode 判断由中文改为英文（weight/piece），保留中文兼容
--      - 金条/金豆按商品名识别（与前端 app-order.js:965 口径一致）
--      - 分配比例兼容 percent 与 commission_rate 两种 key
--      - 提成基数 = total_amount + points_discount_amount（积分抵扣计入业绩）
--  · create_order_with_items / update_order_with_items
--      - 回滚误加的积分扣减逻辑（积分由触发器统一处理）
--      - 保留 update 中的「禁止修改订单所属客户」校验
-- ============================================================================


-- ============================================================================
--  1. 积分触发器函数：订单状态变更
--     绑定：trg_order_state_change ON public.orders (AFTER INSERT OR DELETE OR UPDATE)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.handle_order_state_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
DECLARE
  v_rate_piece   NUMERIC;
  v_rate_weight  NUMERIC;
  v_pts          INT := 0;
  v_piece_pts    INT := 0;
  v_weight_pts   INT := 0;
  v_piece_amt    NUMERIC := 0;
  v_weight_amt   NUMERIC := 0;
  v_total_sub    NUMERIC := 0;
  v_old_pts      INT := 0;
  v_deducted_pts INT := 0;
  v_cur_pts      INT := 0;
BEGIN
  ----------------------------------------------------------------------------
  -- [D] 物理删除订单：先退分，避免账目残留 / 触发器报错
  ----------------------------------------------------------------------------
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = '待审核' AND COALESCE(OLD.points_deducted, 0) > 0 THEN
      v_deducted_pts := COALESCE(OLD.points_deducted, 0);
      UPDATE public.customers
         SET current_points = COALESCE(current_points, 0) + v_deducted_pts
       WHERE id = OLD.customer_id;
      INSERT INTO public.points_history
        (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      SELECT OLD.customer_id, v_deducted_pts, COALESCE(current_points, 0),
             '订单 [' || COALESCE(OLD.order_no, OLD.id::text) || '] 删除订单退还抵扣积分',
             OLD.id, OLD.order_no
      FROM public.customers WHERE id = OLD.customer_id;

    ELSIF OLD.status = '已完成' THEN
      SELECT change_amount INTO v_old_pts
        FROM public.points_history
       WHERE related_order_id = OLD.id AND reason = '订单完成发积分'
       ORDER BY created_at ASC LIMIT 1;
      v_old_pts := COALESCE(v_old_pts, 0);          -- 防 NULL 导致清零

      UPDATE public.customers
         SET current_points      = GREATEST(0, COALESCE(current_points, 0) - v_old_pts),
             total_points_earned = GREATEST(0, COALESCE(total_points_earned, 0) - v_old_pts),
             total_spend         = GREATEST(0, COALESCE(total_spend, 0) - OLD.total_amount),
             order_count         = GREATEST(0, COALESCE(order_count, 0) - 1)
       WHERE id = OLD.customer_id;

      IF v_old_pts > 0 THEN
        INSERT INTO public.points_history
          (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
        SELECT OLD.customer_id, -v_old_pts, COALESCE(current_points, 0),
               '订单 [' || COALESCE(OLD.order_no, OLD.id::text) || '] 删除订单扣回消费积分',
               OLD.id, OLD.order_no
        FROM public.customers WHERE id = OLD.customer_id;
      END IF;
    END IF;
    RETURN NULL;
  END IF;

  ----------------------------------------------------------------------------
  -- 场景 1：变为【待审核】→ 冻结抵扣积分
  ----------------------------------------------------------------------------
  IF NEW.status = '待审核' AND (TG_OP = 'INSERT' OR OLD.status IN ('草稿', '已驳回')) THEN
    v_deducted_pts := COALESCE(NEW.points_deducted, 0);

    IF v_deducted_pts > 0 THEN
      -- 带余额下限，扣不动就报错拦单
      UPDATE public.customers
         SET current_points = COALESCE(current_points, 0) - v_deducted_pts
       WHERE id = NEW.customer_id
         AND COALESCE(current_points, 0) >= v_deducted_pts;

      IF NOT FOUND THEN
        SELECT COALESCE(current_points, 0) INTO v_cur_pts
          FROM public.customers WHERE id = NEW.customer_id;
        RAISE EXCEPTION '积分抵扣失败：订单 % 需抵扣 % 分，客户（ID=%）当前仅 % 分',
          COALESCE(NEW.order_no, NEW.id::text), v_deducted_pts, NEW.customer_id, v_cur_pts;
      END IF;

      INSERT INTO public.points_history
        (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      SELECT NEW.customer_id, -v_deducted_pts, COALESCE(current_points, 0),
             '订单 [' || COALESCE(NEW.order_no, NEW.id::text) || '] 提交审核冻结积分',
             NEW.id, NEW.order_no
      FROM public.customers WHERE id = NEW.customer_id;
    END IF;

  ----------------------------------------------------------------------------
  -- 场景 2：变为【已完成】→ 发放消费积分（基数 = 实付总额）
  ----------------------------------------------------------------------------
  ELSIF NEW.status = '已完成' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM '已完成') THEN
    SELECT value::numeric INTO v_rate_piece  FROM public.system_settings WHERE key = 'points_rate_piece';
    SELECT value::numeric INTO v_rate_weight FROM public.system_settings WHERE key = 'points_rate_weight';
    IF v_rate_piece  IS NULL OR v_rate_piece  <= 0 THEN v_rate_piece  := 1;   END IF;
    IF v_rate_weight IS NULL OR v_rate_weight <= 0 THEN v_rate_weight := 0.5; END IF;

    -- 先汇总各品类明细金额，再按占比缩放到实付总额
    SELECT
      COALESCE(SUM(CASE WHEN pricing_mode = 'piece'  THEN subtotal ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN pricing_mode = 'weight' THEN subtotal ELSE 0 END), 0),
      COALESCE(SUM(subtotal), 0)
    INTO v_piece_amt, v_weight_amt, v_total_sub
    FROM public.order_items
    WHERE order_id = NEW.id;

    IF v_total_sub > 0 THEN
      v_piece_amt  := COALESCE(NEW.total_amount, 0) * v_piece_amt  / v_total_sub;
      v_weight_amt := COALESCE(NEW.total_amount, 0) * v_weight_amt / v_total_sub;
    ELSE
      v_piece_amt  := 0;
      v_weight_amt := 0;
    END IF;

    v_piece_pts  := CAST(FLOOR(v_piece_amt  * v_rate_piece)  AS INT);
    v_weight_pts := CAST(FLOOR(v_weight_amt * v_rate_weight) AS INT);
    v_pts        := v_piece_pts + v_weight_pts;

    UPDATE public.customers
       SET current_points      = COALESCE(current_points, 0) + v_pts,
           total_points_earned = COALESCE(total_points_earned, 0) + v_pts,
           total_spend         = COALESCE(total_spend, 0) + COALESCE(NEW.total_amount, 0),
           order_count         = COALESCE(order_count, 0) + 1
     WHERE id = NEW.customer_id;

    IF v_pts > 0 THEN
      INSERT INTO public.points_history
        (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      SELECT NEW.customer_id, v_pts, COALESCE(current_points, 0),
             '订单完成发积分', NEW.id, NEW.order_no
      FROM public.customers WHERE id = NEW.customer_id;
    END IF;

  ----------------------------------------------------------------------------
  -- 场景 3：变为【已驳回 / 已取消】→ 退还抵扣积分
  ----------------------------------------------------------------------------
  ELSIF NEW.status IN ('已驳回', '已取消')
        AND OLD.status NOT IN ('已取消', '已驳回', '草稿') THEN

    v_deducted_pts := COALESCE(OLD.points_deducted, 0);
    IF v_deducted_pts > 0 THEN
      UPDATE public.customers
         SET current_points = COALESCE(current_points, 0) + v_deducted_pts
       WHERE id = NEW.customer_id;
      INSERT INTO public.points_history
        (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      SELECT NEW.customer_id, v_deducted_pts, COALESCE(current_points, 0),
             '订单退回/取消退还抵扣积分', NEW.id, NEW.order_no
      FROM public.customers WHERE id = NEW.customer_id;
    END IF;

    IF OLD.status = '已完成' THEN
      SELECT change_amount INTO v_old_pts
        FROM public.points_history
       WHERE related_order_id = NEW.id AND reason = '订单完成发积分'
       ORDER BY created_at ASC LIMIT 1;
      v_old_pts := COALESCE(v_old_pts, 0);          -- 关键：防 NULL 清零

      UPDATE public.customers
         SET current_points      = GREATEST(0, COALESCE(current_points, 0) - v_old_pts),
             total_points_earned = GREATEST(0, COALESCE(total_points_earned, 0) - v_old_pts),
             total_spend         = GREATEST(0, COALESCE(total_spend, 0) - OLD.total_amount),
             order_count         = GREATEST(0, COALESCE(order_count, 0) - 1)
       WHERE id = NEW.customer_id;

      IF v_old_pts > 0 THEN
        INSERT INTO public.points_history
          (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
        SELECT NEW.customer_id, -v_old_pts, COALESCE(current_points, 0),
               '订单退回/取消扣回消费积分', NEW.id, NEW.order_no
        FROM public.customers WHERE id = NEW.customer_id;
      END IF;
    END IF;
  END IF;

  RETURN NULL;
END;
$function$;


-- ============================================================================
--  2. 佣金快照触发器函数
--     绑定：trg_orders_audit_commission ON public.orders (AFTER UPDATE OF status, commissions)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_orders_audit_commission_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  cfg  RECORD;
  base NUMERIC;
BEGIN
  SELECT rate_by_weight/100 AS rate_weight,
         rate_by_piece /100 AS rate_piece,
         rate_by_gold  /100 AS rate_gold
  INTO cfg FROM commission_settings WHERE id = 1;

  IF cfg IS NULL THEN
    RAISE WARNING 'commission_settings 缺少 id=1 的配置，提成将按 0 计算';
  END IF;

  -- 提成基数 = 现金实付 + 积分抵扣（积分抵扣视同业绩）
  base := COALESCE(NEW.total_amount, 0) + COALESCE(NEW.points_discount_amount, 0);

  IF NEW.status = '已完成' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM '已完成') THEN

    DELETE FROM commission_items WHERE order_id = NEW.id;

    INSERT INTO commission_items (
      order_id, order_no, order_date, item_id, product_name,
      item_amount, commission_rate, item_points_amount, commission_amount,
      category, staff_user_id
    )
    SELECT
      NEW.id,
      NEW.order_no,
      NEW.order_date,
      oi.id,
      oi.product_name,

      ROUND(oi.subtotal / NULLIF(oi.sum_subtotal, 0)
            * base
            * COALESCE((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100, 2),

      CASE oi.cat
        WHEN 'weight' THEN cfg.rate_weight * 100
        WHEN 'piece'  THEN cfg.rate_piece  * 100
        WHEN 'gold'   THEN cfg.rate_gold   * 100
        ELSE 0
      END,

      0.00,

      ROUND(oi.subtotal / NULLIF(oi.sum_subtotal, 0)
            * base
            * COALESCE((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100
            * CASE oi.cat
                WHEN 'weight' THEN cfg.rate_weight
                WHEN 'piece'  THEN cfg.rate_piece
                WHEN 'gold'   THEN cfg.rate_gold
                ELSE 0
              END, 2),

      oi.cat,

      (p->>'staff_user_id')::uuid

    FROM jsonb_array_elements(NEW.commissions) p
    CROSS JOIN (
      SELECT oi2.*,
             SUM(oi2.subtotal) OVER () AS sum_subtotal,
             -- 品类判定：先分计价/计件，计价里再按品名分金条
             CASE
               WHEN oi2.pricing_mode = 'piece' THEN 'piece'
               WHEN oi2.pricing_mode = 'price'  THEN 'piece'
               WHEN oi2.pricing_mode = 'gold'   THEN 'gold'
               WHEN oi2.pricing_mode = 'weight'
                    AND (COALESCE(oi2.product_name,'') LIKE '%金条%'
                      OR COALESCE(oi2.product_name,'') LIKE '%金豆%') THEN 'gold'
               WHEN oi2.pricing_mode = 'weight' THEN 'weight'
               -- 兼容历史中文值
               WHEN oi2.pricing_mode = '计件' THEN 'piece'
               WHEN oi2.pricing_mode = '计价(按克)' THEN
                    CASE WHEN COALESCE(oi2.product_name,'') LIKE '%金条%'
                           OR COALESCE(oi2.product_name,'') LIKE '%金豆%'
                         THEN 'gold' ELSE 'weight' END
               WHEN oi2.pricing_mode = '金条' THEN 'gold'
               ELSE 'other'
             END AS cat
      FROM order_items oi2
      WHERE oi2.order_id = NEW.id
    ) oi;
  END IF;

  IF NEW.status IN ('待审核','已驳回') AND OLD.status = '已完成' THEN
    DELETE FROM commission_items WHERE order_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$function$;


-- ============================================================================
--  3. 建单函数（RPC）
--     注：已移除误加的积分扣减逻辑，积分统一由触发器处理
-- ============================================================================
CREATE OR REPLACE FUNCTION public.create_order_with_items(
  p_customer_id bigint,
  p_order       jsonb,
  p_items       jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
DECLARE
  v_order_id bigint;
  v_staff_uid uuid;
  v_row record;
  v_comm_row record;
  v_order_no text;
BEGIN
  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'customer_id 不能为空';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM customers WHERE id = p_customer_id AND is_deleted = false
  ) THEN
    RAISE EXCEPTION '客户不存在或者已经被删除，禁止开单';
  END IF;

  v_order_no := trim(p_order ->> 'order_no');
  IF v_order_no IS NULL OR v_order_no = '' THEN
    RAISE EXCEPTION '订单号order_no不能为空，禁止创建订单';
  END IF;

  v_staff_uid := (p_order ->> 'staff_user_id')::uuid;

  INSERT INTO orders (
    customer_id, order_no, order_date, total_amount, original_amount,
    trade_in_amount, trade_in_weight, trade_in_details, rounding_amount,
    rounding_strategy, points_deducted, points_discount_amount, status,
    remark, staff_user_id, commissions
  ) VALUES (
    p_customer_id,
    v_order_no,
    (p_order ->> 'order_date')::date,
    (p_order ->> 'total_amount')::numeric,
    (p_order ->> 'original_amount')::numeric,
    (p_order ->> 'trade_in_amount')::numeric,
    (p_order ->> 'trade_in_weight')::numeric,
    p_order -> 'trade_in_details',
    (p_order ->> 'rounding_amount')::numeric,
    p_order ->> 'rounding_strategy',
    (p_order ->> 'points_deducted')::int,
    (p_order ->> 'points_discount_amount')::numeric,
    p_order ->> 'status',
    p_order ->> 'remark',
    v_staff_uid,
    p_order -> 'commissions'
  )
  RETURNING id INTO v_order_id;

  FOR v_row IN
    SELECT * FROM jsonb_to_recordset(p_items)
    AS x(
      product_name   text,
      product_moldno text,
      pricing_mode   text,
      quantity       numeric,
      unit_price     numeric,
      weight_gram    numeric,
      subtotal       numeric,
      discount_rate  numeric,
      gram_discount  numeric,
      labor_cost     numeric
    )
  LOOP
    INSERT INTO order_items (
      order_id, product_name, product_moldno, pricing_mode,
      quantity, unit_price, weight_gram, subtotal,
      discount_rate, gram_discount, labor_cost
    ) VALUES (
      v_order_id, v_row.product_name, v_row.product_moldno, v_row.pricing_mode,
      v_row.quantity, v_row.unit_price, v_row.weight_gram, v_row.subtotal,
      v_row.discount_rate, v_row.gram_discount, v_row.labor_cost
    );
  END LOOP;

  FOR v_comm_row IN
    SELECT * FROM jsonb_to_recordset(p_order -> 'commissions')
    AS x(
      staff_user_id    uuid,
      commission_rate  numeric,
      commission_amount numeric,
      role             text
    )
  LOOP
    INSERT INTO order_staff_commissions (
      order_id, staff_user_id, commission_rate, commission_amount, role
    ) VALUES (
      v_order_id, v_comm_row.staff_user_id, v_comm_row.commission_rate,
      v_comm_row.commission_amount, v_comm_row.role
    );
  END LOOP;

  RETURN jsonb_build_object('order_id', v_order_id, 'order_no', v_order_no);
END;
$function$;


-- ============================================================================
--  4. 改单函数（RPC）
--     注：已移除积分差额结算；保留「禁止修改订单所属客户」校验
-- ============================================================================
CREATE OR REPLACE FUNCTION public.update_order_with_items(
  p_order_id    bigint,
  p_customer_id bigint,
  p_order       jsonb,
  p_items       jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
DECLARE
  v_staff_uid    uuid;
  v_row          record;
  v_comm_row     record;
  v_order_no     text;
  v_old_customer bigint;
BEGIN
  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'order_id 不能为空';
  END IF;
  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'customer_id 不能为空';
  END IF;

  SELECT customer_id INTO v_old_customer
    FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '未找到该订单（id=%）', p_order_id;
  END IF;

  IF v_old_customer <> p_customer_id THEN
    RAISE EXCEPTION '不允许修改订单所属客户（原客户ID=%，新客户ID=%）',
      v_old_customer, p_customer_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM customers WHERE id = p_customer_id AND is_deleted = false
  ) THEN
    RAISE EXCEPTION '客户不存在或者已经被删除，禁止更新订单';
  END IF;

  v_order_no := trim(p_order ->> 'order_no');
  IF v_order_no IS NULL OR v_order_no = '' THEN
    RAISE EXCEPTION '订单号order_no不能为空，禁止更新订单';
  END IF;

  v_staff_uid := (p_order ->> 'staff_user_id')::uuid;

  UPDATE orders SET
    customer_id            = p_customer_id,
    order_no               = v_order_no,
    order_date             = (p_order ->> 'order_date')::date,
    total_amount           = (p_order ->> 'total_amount')::numeric,
    original_amount        = (p_order ->> 'original_amount')::numeric,
    trade_in_amount        = (p_order ->> 'trade_in_amount')::numeric,
    trade_in_weight        = (p_order ->> 'trade_in_weight')::numeric,
    trade_in_details       = p_order -> 'trade_in_details',
    rounding_amount        = (p_order ->> 'rounding_amount')::numeric,
    rounding_strategy      = p_order ->> 'rounding_strategy',
    points_deducted        = (p_order ->> 'points_deducted')::int,
    points_discount_amount = (p_order ->> 'points_discount_amount')::numeric,
    status                 = p_order ->> 'status',
    remark                 = p_order ->> 'remark',
    staff_user_id          = v_staff_uid,
    commissions            = p_order -> 'commissions'
  WHERE id = p_order_id;

  DELETE FROM order_items WHERE order_id = p_order_id;

  FOR v_row IN
    SELECT * FROM jsonb_to_recordset(p_items)
    AS x(
      product_name   text,
      product_moldno text,
      pricing_mode   text,
      quantity       numeric,
      unit_price     numeric,
      weight_gram    numeric,
      subtotal       numeric,
      discount_rate  numeric,
      gram_discount  numeric,
      labor_cost     numeric
    )
  LOOP
    INSERT INTO order_items (
      order_id, product_name, product_moldno, pricing_mode,
      quantity, unit_price, weight_gram, subtotal,
      discount_rate, gram_discount, labor_cost
    ) VALUES (
      p_order_id, v_row.product_name, v_row.product_moldno, v_row.pricing_mode,
      v_row.quantity, v_row.unit_price, v_row.weight_gram, v_row.subtotal,
      v_row.discount_rate, v_row.gram_discount, v_row.labor_cost
    );
  END LOOP;

  DELETE FROM order_staff_commissions WHERE order_id = p_order_id;

  FOR v_comm_row IN
    SELECT * FROM jsonb_to_recordset(p_order -> 'commissions')
    AS x(
      staff_user_id     uuid,
      commission_rate   numeric,
      commission_amount numeric,
      role              text
    )
  LOOP
    INSERT INTO order_staff_commissions (
      order_id, staff_user_id, commission_rate, commission_amount, role, created_at
    ) VALUES (
      p_order_id, v_comm_row.staff_user_id, v_comm_row.commission_rate,
      v_comm_row.commission_amount, v_comm_row.role, now()
    );
  END LOOP;

  RETURN jsonb_build_object('order_id', p_order_id, 'order_no', v_order_no);
END;
$function$;


-- ============================================================================
--  5. 触发器绑定（当前库中已存在，此处留档；重建时才需要执行）
-- ============================================================================
-- DROP TRIGGER IF EXISTS trg_order_state_change ON public.orders;
-- CREATE TRIGGER trg_order_state_change
--   AFTER INSERT OR DELETE OR UPDATE ON public.orders
--   FOR EACH ROW EXECUTE FUNCTION handle_order_state_change();
--
-- DROP TRIGGER IF EXISTS trg_orders_audit_commission ON public.orders;
-- CREATE TRIGGER trg_orders_audit_commission
--   AFTER UPDATE OF status, commissions ON public.orders
--   FOR EACH ROW EXECUTE FUNCTION fn_orders_audit_commission_snapshot();


-- ============================================================================
--  6. 权限加固（建议执行，SHOULD BE RUN）
--     这两个函数是 SECURITY DEFINER，默认对 anon/authenticated 开放 EXECUTE，
--     前端可直接 rpc() 绕过 edge 层校验，必须收紧到 service_role。
-- ============================================================================
-- REVOKE EXECUTE ON FUNCTION public.create_order_with_items(bigint, jsonb, jsonb)
--   FROM anon, authenticated;
-- REVOKE EXECUTE ON FUNCTION public.update_order_with_items(bigint, bigint, jsonb, jsonb)
--   FROM anon, authenticated;
-- GRANT EXECUTE ON FUNCTION public.create_order_with_items(bigint, jsonb, jsonb)
--   TO service_role;
-- GRANT EXECUTE ON FUNCTION public.update_order_with_items(bigint, bigint, jsonb, jsonb)
--   TO service_role;


-- ============================================================================
--  7. 核对脚本：确认数据库实际定义与本文件一致
--     用法：在 Supabase SQL Editor 执行，将输出与本文件逐段比对；
--           或保存输出为 functions_actual_YYYYMMDD.sql 做 diff。
-- ============================================================================
-- SELECT proname, pg_get_functiondef(oid)
-- FROM pg_proc
-- WHERE proname IN (
--   'handle_order_state_change',
--   'fn_orders_audit_commission_snapshot',
--   'create_order_with_items',
--   'update_order_with_items'
-- )
-- ORDER BY proname;