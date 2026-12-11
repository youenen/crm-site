-- ============================================================
-- 客户增强迁移（#2 品类偏好结构化 + #7 生日/纪念日自动打标）
-- 说明：订单状态变为「已完成」时自动处理；重复执行安全（幂等）
-- ============================================================

-- ---------- #2 客户品类偏好：新增 JSONB 字段 ----------
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS category_prefs jsonb;

-- 商品名 → 品类（关键词识别，按计价/计件在聚合时另计）
CREATE OR REPLACE FUNCTION public.fn_item_category(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE
    WHEN p_name IS NULL OR btrim(p_name) = '' THEN '其他'
    WHEN p_name ~ '(戒指|戒)'           THEN '戒指'
    WHEN p_name ~ '(项链|吊坠|挂坠)'     THEN '项链'
    WHEN p_name ~ '(耳环|耳钉|耳饰|耳线)' THEN '耳饰'
    WHEN p_name ~ '手镯'                THEN '手镯'
    WHEN p_name ~ '(手链|脚链)'         THEN '手链'
    WHEN p_name ~ '(金条|金豆|投资金)'   THEN '金条'
    WHEN p_name ~ '摆件'                THEN '摆件'
    WHEN p_name ~ '钻'                  THEN '钻石'
    WHEN p_name ~ '(绳|配件|链扣|耳堵|扣头)' THEN '配件'
    ELSE '其他'
  END
$fn$;

-- 商品名 → 材质（关键词识别，按优先级取第一个命中）
CREATE OR REPLACE FUNCTION public.fn_item_material(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE
    WHEN p_name IS NULL OR btrim(p_name) = '' THEN '其他'
    WHEN p_name ~ '(足金|千足金|万足金|999|古法金|5G|硬金|3D)' THEN '足金'
    WHEN p_name ~ '(18K|22K|750|K金)'        THEN 'K金'
    WHEN p_name ~ '(铂金|PT950|PT900|白金)'   THEN '铂金'
    WHEN p_name ~ '(纯银|S925|925|银)'        THEN '银饰'
    WHEN p_name ~ '钻'                        THEN '钻石'
    WHEN p_name ~ '翡翠'                      THEN '翡翠'
    WHEN p_name ~ '(和田玉|玉石|玉)'           THEN '玉石'
    WHEN p_name ~ '珍珠'                      THEN '珍珠'
    WHEN p_name ~ '(彩宝|红宝石|蓝宝石|碧玺)'  THEN '彩宝'
    ELSE '其他'
  END
$fn$;

-- 判断某个日期(MM-DD)是否落在参考日 ±N 天内（处理跨年）
CREATE OR REPLACE FUNCTION public._near_mmdd(p_ann date, p_ref date, p_days int)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE a int; b int; d int;
BEGIN
  IF p_ann IS NULL OR p_ref IS NULL THEN RETURN false; END IF;
  a := date_part('doy', make_date(2000, EXTRACT(MONTH FROM p_ann)::int, EXTRACT(DAY FROM p_ann)::int));
  b := date_part('doy', make_date(2000, EXTRACT(MONTH FROM p_ref)::int, EXTRACT(DAY FROM p_ref)::int));
  d := abs(a - b);
  IF d > 183 THEN d := 366 - d; END IF;
  RETURN d <= p_days;
END $fn$;

-- 重算某客户的品类偏好（category_prefs）
CREATE OR REPLACE FUNCTION public.fn_refresh_customer_category_prefs(p_customer_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $fn$
DECLARE v_cats jsonb; v_mats jsonb; v_pricing jsonb;
BEGIN
  BEGIN
    WITH items AS (
      SELECT oi.product_name, oi.pricing_mode, oi.subtotal, o.order_date
      FROM public.order_items oi
      JOIN public.orders o ON o.id = oi.order_id
      WHERE o.customer_id = p_customer_id AND o.status = '已完成' AND o.is_deleted = false
    ), cat AS (
      SELECT public.fn_item_category(product_name) AS c,
             count(*) AS cnt,
             max(order_date) AS last_buy,
             sum(coalesce(subtotal, 0)) AS amt
      FROM items GROUP BY 1
    )
    SELECT coalesce(jsonb_object_agg(c, jsonb_build_object(
             'count', cnt, 'last_buy', last_buy, 'total_amount', amt)), '{}'::jsonb)
      INTO v_cats FROM cat;

    WITH items AS (
      SELECT oi.product_name, oi.subtotal, o.order_date
      FROM public.order_items oi
      JOIN public.orders o ON o.id = oi.order_id
      WHERE o.customer_id = p_customer_id AND o.status = '已完成' AND o.is_deleted = false
    ), mat AS (
      SELECT public.fn_item_material(product_name) AS m,
             count(*) AS cnt,
             max(order_date) AS last_buy,
             sum(coalesce(subtotal, 0)) AS amt
      FROM items GROUP BY 1
    )
    SELECT coalesce(jsonb_object_agg(m, jsonb_build_object(
             'count', cnt, 'last_buy', last_buy, 'total_amount', amt)), '{}'::jsonb)
      INTO v_mats FROM mat;

    WITH items AS (
      SELECT coalesce(oi.pricing_mode, 'piece') AS pm
      FROM public.order_items oi
      JOIN public.orders o ON o.id = oi.order_id
      WHERE o.customer_id = p_customer_id AND o.status = '已完成' AND o.is_deleted = false
    )
    SELECT jsonb_build_object(
      'piece',  count(*) FILTER (WHERE pm <> 'weight'),
      'weight', count(*) FILTER (WHERE pm =  'weight')
    ) INTO v_pricing FROM items;

    UPDATE public.customers
       SET category_prefs = jsonb_build_object(
             'categories', v_cats, 'materials', v_mats, 'pricing', v_pricing, 'updated_at', now())
     WHERE id = p_customer_id;
  EXCEPTION WHEN OTHERS THEN
    NULL;  -- 偏好统计失败不影响订单主流程
  END;
END $fn$;

-- ---------- #7 生日/纪念日自动打标 ----------
CREATE OR REPLACE FUNCTION public.fn_auto_tag_festival(p_customer_id bigint, p_ref_date date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $fn$
DECLARE v_bd date; v_ann date; v_ref date; v_tag bigint;
BEGIN
  IF p_customer_id IS NULL THEN RETURN; END IF;
  v_ref := coalesce(p_ref_date, current_date);
  BEGIN
    SELECT birthday, anniversary INTO v_bd, v_ann FROM public.customers WHERE id = p_customer_id;

    IF public._near_mmdd(v_bd, v_ref, 30) THEN
      SELECT id INTO v_tag FROM public.tags WHERE name = '生日特辑' LIMIT 1;
      IF v_tag IS NULL THEN
        INSERT INTO public.tags(name, category) VALUES ('生日特辑', '节点关怀') RETURNING id INTO v_tag;
      END IF;
      INSERT INTO public.customer_tags(customer_id, tag_id)
      SELECT p_customer_id, v_tag
      WHERE NOT EXISTS (SELECT 1 FROM public.customer_tags
                        WHERE customer_id = p_customer_id AND tag_id = v_tag);
    END IF;

    IF public._near_mmdd(v_ann, v_ref, 30) THEN
      SELECT id INTO v_tag FROM public.tags WHERE name = '纪念日关怀' LIMIT 1;
      IF v_tag IS NULL THEN
        INSERT INTO public.tags(name, category) VALUES ('纪念日关怀', '节点关怀') RETURNING id INTO v_tag;
      END IF;
      INSERT INTO public.customer_tags(customer_id, tag_id)
      SELECT p_customer_id, v_tag
      WHERE NOT EXISTS (SELECT 1 FROM public.customer_tags
                        WHERE customer_id = p_customer_id AND tag_id = v_tag);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;  -- 打标失败不影响订单主流程
  END;
END $fn$;

-- ---------- 订单完成后统一触发 ----------
CREATE OR REPLACE FUNCTION public.fn_trg_order_post() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.customer_id IS NOT NULL THEN
      PERFORM public.fn_refresh_customer_category_prefs(OLD.customer_id);
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.status = '已完成' THEN
    PERFORM public.fn_refresh_customer_category_prefs(NEW.customer_id);
    PERFORM public.fn_auto_tag_festival(NEW.customer_id, coalesce(NEW.order_date, CURRENT_DATE));
  END IF;
  RETURN NEW;
END $fn$;

DROP TRIGGER IF EXISTS trg_order_post_enhance ON public.orders;
CREATE TRIGGER trg_order_post_enhance
AFTER INSERT OR UPDATE OF status OR DELETE ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.fn_trg_order_post();

-- ---------- 一次性回填：已有「已完成」订单的客户 ----------
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT DISTINCT customer_id FROM public.orders
    WHERE status = '已完成' AND is_deleted = false AND customer_id IS NOT NULL
  LOOP
    PERFORM public.fn_refresh_customer_category_prefs(r.customer_id);
  END LOOP;
END $$;
