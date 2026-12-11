-- ============================================================
-- CRM_ZB 修复脚本  2026-12-11
-- 前置：customer_enhance_20261211.sql、pool_claim_logs_20261211.sql 已执行
-- 内容：
--   1. 补 fn_order_similar_stat（开单页「历史同类」提示依赖它，此前缺失 → 提示静默失效）
--   2. 重写 fn_trg_order_post（订单取消/驳回时也重算品类偏好）
--   3. 两个统计函数去掉静默吞错，改为写告警日志
--   4. 新增 fn_expire_festival_tags（生日/纪念日标签过期移除）
--   5. 全量重算一次 category_prefs，清掉历史脏数据
-- 幂等，可重复执行。
-- ============================================================

-- ------------------------------------------------------------
-- 1. 「历史同类」统计：一次往返返回两个整数
-- ------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_order_items_pname_trgm
  ON public.order_items USING gin (product_name gin_trgm_ops);

CREATE OR REPLACE FUNCTION public.fn_order_similar_stat(p_kw text)
RETURNS TABLE(similar_cust integer, repeat_cust integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  WITH pat AS (
    SELECT '%' ||
           replace(replace(replace(coalesce(p_kw, ''), '\', '\\'), '%', '\%'), '_', '\_')
           || '%' AS p
  ),
  hit AS (
    SELECT DISTINCT o.customer_id
    FROM public.order_items i
    JOIN public.orders o ON o.id = i.order_id
    CROSS JOIN pat
    WHERE i.product_name ILIKE pat.p
      AND o.customer_id IS NOT NULL
      AND o.status = '已完成'
      AND coalesce(o.is_deleted, false) = false
    LIMIT 20000
  ),
  cnt AS (
    SELECT o.customer_id, count(*)::int AS n
    FROM public.orders o
    WHERE o.status = '已完成' AND coalesce(o.is_deleted, false) = false
    GROUP BY o.customer_id
  )
  SELECT
    (SELECT count(*)::int FROM hit) AS similar_cust,
    (SELECT count(*)::int FROM hit h JOIN cnt c ON c.customer_id = h.customer_id
      WHERE c.n >= 2) AS repeat_cust;
$fn$;

COMMENT ON FUNCTION public.fn_order_similar_stat(text) IS
  '开单页输入商品名时的历史参考：买过同类商品的客户数、其中累计下单≥2次的人数';

-- ------------------------------------------------------------
-- 2. 品类偏好重算（吞错改为告警）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_refresh_customer_category_prefs(p_customer_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE v_cats jsonb; v_mats jsonb; v_pricing jsonb;
BEGIN
  WITH items AS (
    SELECT oi.product_name, oi.pricing_mode, oi.subtotal, o.order_date
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    WHERE o.customer_id = p_customer_id AND o.status = '已完成' AND coalesce(o.is_deleted,false) = false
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
    WHERE o.customer_id = p_customer_id AND o.status = '已完成' AND coalesce(o.is_deleted,false) = false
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
    WHERE o.customer_id = p_customer_id AND o.status = '已完成' AND coalesce(o.is_deleted,false) = false
  )
  SELECT jsonb_build_object(
    'piece',  count(*) FILTER (WHERE pm <> 'weight'),
    'weight', count(*) FILTER (WHERE pm =  'weight')
  ) INTO v_pricing FROM items;

  UPDATE public.customers
     SET category_prefs = jsonb_build_object(
           'categories', v_cats, 'materials', v_mats,
           'pricing', v_pricing, 'updated_at', now())
   WHERE id = p_customer_id;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '品类偏好刷新失败 customer_id=% err=%', p_customer_id, SQLERRM;
END $fn$;

-- ------------------------------------------------------------
-- 3. 生日/纪念日打标（吞错改为告警）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_auto_tag_festival(p_customer_id bigint, p_ref_date date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE v_bd date; v_ann date; v_ref date; v_tag bigint;
BEGIN
  IF p_customer_id IS NULL THEN RETURN; END IF;
  v_ref := coalesce(p_ref_date, CURRENT_DATE);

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
  RAISE WARNING '节点打标失败 customer_id=% err=%', p_customer_id, SQLERRM;
END $fn$;

-- ------------------------------------------------------------
-- 4. 节点标签过期移除：不再落在生日/纪念日前后 30 天窗口内就摘掉
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_expire_festival_tags(p_ref_date date DEFAULT CURRENT_DATE)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE v_ref date := coalesce(p_ref_date, CURRENT_DATE);
        n_bd int := 0; n_ann int := 0;
BEGIN
  DELETE FROM public.customer_tags ct
   WHERE ct.tag_id = (SELECT id FROM public.tags WHERE name = '生日特辑' LIMIT 1)
     AND EXISTS (
       SELECT 1 FROM public.customers c
       WHERE c.id = ct.customer_id
         AND NOT public._near_mmdd(c.birthday, v_ref, 30)
     );
  GET DIAGNOSTICS n_bd = ROW_COUNT;

  DELETE FROM public.customer_tags ct
   WHERE ct.tag_id = (SELECT id FROM public.tags WHERE name = '纪念日关怀' LIMIT 1)
     AND EXISTS (
       SELECT 1 FROM public.customers c
       WHERE c.id = ct.customer_id
         AND NOT public._near_mmdd(c.anniversary, v_ref, 30)
     );
  GET DIAGNOSTICS n_ann = ROW_COUNT;

  RAISE NOTICE '节点标签清理：生日特辑 % 条，纪念日关怀 % 条', n_bd, n_ann;
  RETURN n_bd + n_ann;
END $fn$;

-- 若已启用 pg_cron，每天凌晨 3:30 自动清理一次；未启用则跳过
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'expire-festival-tags') THEN
      PERFORM cron.unschedule('expire-festival-tags');
    END IF;
    PERFORM cron.schedule('expire-festival-tags', '30 3 * * *',
                          'SELECT public.fn_expire_festival_tags();');
    RAISE NOTICE '已注册每日 03:30 的节点标签清理任务';
  ELSE
    RAISE NOTICE 'pg_cron 未启用，跳过定时注册；可手动执行 SELECT public.fn_expire_festival_tags();';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron 注册跳过：%', SQLERRM;
END $$;

-- ------------------------------------------------------------
-- 5. 订单触发器：只要涉及「已完成」任一侧就重算，取消/驳回也会清掉旧统计
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_trg_order_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.customer_id IS NOT NULL THEN
      PERFORM public.fn_refresh_customer_category_prefs(OLD.customer_id);
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status = '已完成' AND NEW.customer_id IS NOT NULL THEN
      PERFORM public.fn_refresh_customer_category_prefs(NEW.customer_id);
      PERFORM public.fn_auto_tag_festival(NEW.customer_id, coalesce(NEW.order_date, CURRENT_DATE));
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    IF OLD.customer_id IS NOT NULL THEN
      PERFORM public.fn_refresh_customer_category_prefs(OLD.customer_id);
    END IF;
    IF NEW.customer_id IS NOT NULL THEN
      PERFORM public.fn_refresh_customer_category_prefs(NEW.customer_id);
    END IF;
    RETURN NEW;
  END IF;

  -- 状态在「已完成」与非已完成之间来回，两个方向都要重算
  IF NEW.status IS DISTINCT FROM OLD.status
     AND (NEW.status = '已完成' OR OLD.status = '已完成') THEN
    PERFORM public.fn_refresh_customer_category_prefs(NEW.customer_id);
  END IF;

  -- 仅在本次变成已完成时打标，避免每次改单都重复跑
  IF NEW.status = '已完成' AND OLD.status IS DISTINCT FROM '已完成' THEN
    PERFORM public.fn_auto_tag_festival(NEW.customer_id, coalesce(NEW.order_date, CURRENT_DATE));
  END IF;

  RETURN NEW;
END $fn$;

DROP TRIGGER IF EXISTS trg_order_post_enhance ON public.orders;
CREATE TRIGGER trg_order_post_enhance
AFTER INSERT OR UPDATE OF status, customer_id OR DELETE ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.fn_trg_order_post();

-- ------------------------------------------------------------
-- 6. 全量重算 category_prefs（清掉历史「取消单残留」）
--    2332 个客户，逐条重算，预计几十秒到一两分钟，期间可正常使用系统
-- ------------------------------------------------------------
DO $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN SELECT id FROM public.customers ORDER BY id LOOP
    PERFORM public.fn_refresh_customer_category_prefs(r.id);
    n := n + 1;
  END LOOP;
  RAISE NOTICE '品类偏好重算完成，共 % 个客户', n;
END $$;

-- 立即清理一次过期节点标签
SELECT public.fn_expire_festival_tags();

-- ------------------------------------------------------------
-- 自检：跑完确认三件事
-- ------------------------------------------------------------
-- a) 函数在不在
SELECT proname FROM pg_proc
WHERE proname IN ('fn_order_similar_stat','fn_expire_festival_tags','fn_trg_order_post');

-- b) 提示有没有数据（拿一个真实商品名前 4 字试）
SELECT * FROM public.fn_order_similar_stat((SELECT left(product_name,4) FROM public.order_items
                                            WHERE product_name IS NOT NULL LIMIT 1));

-- c) 偏好覆盖了多少客户
SELECT count(*) FILTER (WHERE category_prefs IS NOT NULL) AS 有偏好,
       count(*) AS 总数
FROM public.customers;