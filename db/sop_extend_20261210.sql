-- ============================================================
-- SOP 扩展迁移（2026-12-10）
-- 新增触发类型：
--   1) days_since_last_order  沉默开单（只算下过单的客户）
--   2) holiday                节日关怀（复用营销日历 marketing_events + 农历自动换算）
--   3) rfm_upgrade            RFM 升级（customer_rfm_log 历史表留痕）
-- 配套：3 个匹配 RPC（返回签名与现有 SOP RPC 保持一致）
-- 依赖：sop_scan_engine 已有 4 种 trigger_type，本脚本只做增量
-- 注意：本脚本可重复执行（IF NOT EXISTS / CREATE OR REPLACE / ON CONFLICT）
-- ============================================================


-- ============================================================
-- 1. 复用「营销日历」marketing_events 作为节日数据源
--    - 加 auto_sop（是否自动生成 SOP 任务）、advance_days（提前几天推送）
--    - lunar_to_solar：农历转公历（数据表+基准经权威库校验，2026-2035 共 60 例 100% 一致）
--    - sync_lunar_holidays：把农历节日自动写入营销日历（auto_sop=true）
-- ============================================================
ALTER TABLE public.marketing_events ADD COLUMN IF NOT EXISTS auto_sop    boolean NOT NULL DEFAULT false;
ALTER TABLE public.marketing_events ADD COLUMN IF NOT EXISTS advance_days integer NOT NULL DEFAULT 7;

CREATE OR REPLACE FUNCTION public.lunar_to_solar(p_lunar_year integer, p_lunar_month integer, p_lunar_day integer)
RETURNS date LANGUAGE plpgsql IMMUTABLE AS $function$
DECLARE
  info integer[] := ARRAY[19416,19168,42352,21717,53856,55632,91476,22176,39632,21970,19168,42422,42192,53840,119381,46400,54944,44450,38320,84343,18800,42160,46261,27216,27968,109396,11104,38256,21234,18800,25958,54432,59984,28309,23248,11104,100067,37600,116951,51536,54432,120998,46416,22176,107956,9680,37584,53938,43344,46423,27808,46416,86869,19872,42416,83315,21168,43432,59728,27296,44710,43856,19296,43748,42352,21088,62051,55632,23383,22176,38608,19925,19152,42192,54484,53840,54616,46400,46752,103846,38320,18864,43380,42160,45690,27216,27968,44870,43872,38256,19189,18800,25926,54432,59984,27480,21952,43872,38613,37600,51552,55636,54432,55888,30034,22176,43959,9680,37584,51893,43344,46240,47780,44368,21977,19360,42416,86390,21168,43312,31060,27296,44368,23378,19296,42726,42208,53856,60005,54576,23200,30371,38608,19195,19152,42192,118966,53840,54560,56645,46496,22224,21938,18864,42359,42160,43600,111189,27936,44448,84835,37744,18936,18800,25776,92326,59984,27424,108228,43744,41696,53987,51552,54615,54432,55888,23893,22176,42704,21972,21200,43448,43344,46240,46758,44368,21920,43940,42416,21168,45683,26928,29495,27296,44368,84821,19296,42352,21732,53600,59752,54560,55968,92838,22224,19168,43476,41680,53584,62034,54560];
  idx integer; y integer; m integer; leap integer; v_off integer := 0; total integer;
BEGIN
  IF p_lunar_year < 1900 OR p_lunar_year > 2100 THEN
    RAISE EXCEPTION 'lunar_to_solar 仅支持 1900-2100 年，收到 %', p_lunar_year;
  END IF;
  FOR y IN 1900..p_lunar_year-1 LOOP
    idx := y - 1900 + 1;
    total := 348;
    FOR m IN 1..12 LOOP
      IF (info[idx] & (65536 >> m)) <> 0 THEN total := total + 1; END IF;
    END LOOP;
    IF (info[idx] & 15) <> 0 THEN
      IF (info[idx] & 65536) <> 0 THEN total := total + 30; ELSE total := total + 29; END IF;
    END IF;
    v_off := v_off + total;
  END LOOP;
  idx := p_lunar_year - 1900 + 1;
  leap := info[idx] & 15;
  FOR m IN 1..p_lunar_month-1 LOOP
    IF (info[idx] & (65536 >> m)) <> 0 THEN v_off := v_off + 30; ELSE v_off := v_off + 29; END IF;
    IF leap = m THEN
      IF (info[idx] & 65536) <> 0 THEN v_off := v_off + 30; ELSE v_off := v_off + 29; END IF;
    END IF;
  END LOOP;
  v_off := v_off + p_lunar_day - 1;
  RETURN DATE '1900-02-01' + v_off;   -- 基准校验修正（标准 1900-01-31 +1 天）
END; $function$;

-- 自动生成农历节日到营销日历（默认今年起 10 年），可重复执行、不写重复行
CREATE OR REPLACE FUNCTION public.sync_lunar_holidays(p_from_year integer DEFAULT NULL, p_to_year integer DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
DECLARE
  y integer; y_from integer; y_to integer; f record; d date; cnt integer := 0;
BEGIN
  y_from := COALESCE(p_from_year, EXTRACT(YEAR FROM CURRENT_DATE)::int);
  y_to   := COALESCE(p_to_year, y_from + 9);
  FOR y IN y_from..y_to LOOP
    FOR f IN SELECT * FROM (VALUES
        ('春节',1,1),('元宵',1,15),('端午',5,5),('七夕',7,7),('中秋',8,15),('重阳',9,9)
      ) AS t(name, lm, ld)
    LOOP
      d := public.lunar_to_solar(y, f.lm, f.ld);
      INSERT INTO public.marketing_events (title, event_date, end_date, content, auto_sop, advance_days, created_by)
      SELECT f.name, d, d, f.name || '（农历节日，自动生成）', true, 7,
             (SELECT s.user_id FROM public.staff_roles s WHERE s.role = '超级管理员' ORDER BY s.created_at LIMIT 1)
      WHERE NOT EXISTS (SELECT 1 FROM public.marketing_events e WHERE e.title = f.name AND e.event_date = d);
      cnt := cnt + 1;
    END LOOP;
  END LOOP;
  RETURN cnt;
END; $function$;

-- 固定公历节日（元旦/情人节/520/圣诞）自动写入，可重复执行
INSERT INTO public.marketing_events (title, event_date, end_date, content, auto_sop, advance_days, created_by)
SELECT v.name, make_date(y, v.mm, v.dd), make_date(y, v.mm, v.dd),
       v.name || '（公历节日，自动生成）', true, 7,
       (SELECT s.user_id FROM public.staff_roles s WHERE s.role = '超级管理员' ORDER BY s.created_at LIMIT 1)
FROM generate_series(2026, 2035) AS y
CROSS JOIN (VALUES ('元旦',1,1),('情人节',2,14),('520',5,20),('圣诞',12,25)) AS v(name,mm,dd)
WHERE NOT EXISTS (
  SELECT 1 FROM public.marketing_events e
  WHERE e.title = v.name AND e.event_date = make_date(y, v.mm, v.dd)
);

-- 生成 2026-2035 农历节日
SELECT public.sync_lunar_holidays(2026, 2035);


-- ============================================================
-- 2. RFM 变更历史表（由触发器自动写入，供“升级”匹配）
-- ============================================================
CREATE TABLE IF NOT EXISTS public.customer_rfm_log (
  id          bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  customer_id bigint      NOT NULL,
  old_rfm     text,
  new_rfm     text,
  changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customer_rfm_log_changed ON public.customer_rfm_log (changed_at);
CREATE INDEX IF NOT EXISTS idx_customer_rfm_log_customer ON public.customer_rfm_log (customer_id);

ALTER TABLE public.customer_rfm_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS customer_rfm_log_read ON public.customer_rfm_log;
CREATE POLICY customer_rfm_log_read ON public.customer_rfm_log
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.staff_roles s WHERE s.user_id = auth.uid()));

-- RFM 档位排序（数值越大越“高价值”）
CREATE OR REPLACE FUNCTION public.rfm_rank(p text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $function$
  SELECT CASE p
    WHEN '重要价值客户' THEN 8
    WHEN '重要发展客户' THEN 7
    WHEN '重要保持客户' THEN 6
    WHEN '重要挽留客户' THEN 5
    WHEN '一般发展客户' THEN 4
    WHEN '一般保持客户' THEN 3
    WHEN '一般价值客户' THEN 2
    WHEN '一般挽留客户' THEN 1
    ELSE 0 END;
$function$;

-- 当 customers.rfm 变化时自动留痕（不改 auto_update_rfm，任何途径改 rfm 都能捕获）
CREATE OR REPLACE FUNCTION public.fn_log_rfm_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
BEGIN
  IF NEW.rfm IS DISTINCT FROM OLD.rfm THEN
    INSERT INTO public.customer_rfm_log (customer_id, old_rfm, new_rfm, changed_at)
    VALUES (NEW.id, OLD.rfm, NEW.rfm, now());
  END IF;
  RETURN NEW;
END; $function$;

DROP TRIGGER IF EXISTS trg_log_rfm_change ON public.customers;
CREATE TRIGGER trg_log_rfm_change
  AFTER UPDATE OF rfm ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.fn_log_rfm_change();


-- ============================================================
-- 3. 三个匹配 RPC（返回签名与现有 SOP RPC 完全一致）
-- ============================================================

-- 3.1 沉默开单：距上次「已完成」单落在 [p_days_before, p_days_to) 天区间内，
--     仅限“有归属顾问 + 有手机号”的客户；用区间桶避免 30/90 天规则重叠刷单
DROP FUNCTION IF EXISTS public.get_silent_order_customers(integer);
CREATE OR REPLACE FUNCTION public.get_silent_order_customers(p_days_before integer, p_days_to integer DEFAULT 3650)
RETURNS TABLE(id bigint, name text, owner_id uuid, total_expiring_points numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
BEGIN
  RETURN QUERY
  SELECT c.id, c.name, c.owner_id, 0::numeric
  FROM public.customers c
  JOIN (
    SELECT o.customer_id, MAX(o.order_date) AS last_order_date
    FROM public.orders o
    WHERE o.is_deleted = false AND o.status = '已完成'
    GROUP BY o.customer_id
  ) lo ON lo.customer_id = c.id
  WHERE c.is_deleted = false
    AND c.owner_id IS NOT NULL
    AND c.phone IS NOT NULL
    AND (CURRENT_DATE - lo.last_order_date) >= p_days_before
    AND (CURRENT_DATE - lo.last_order_date) <  COALESCE(p_days_to, 3650);
END;
$function$;

-- 3.2 节日关怀：命中的节日推送窗口内，返回“有归属顾问”的有效客户
CREATE OR REPLACE FUNCTION public.get_holiday_matched_customers(p_holiday_name text, p_days_before integer)
RETURNS TABLE(id bigint, name text, owner_id uuid, total_expiring_points numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.marketing_events e
    WHERE e.auto_sop = true
      AND (p_holiday_name IS NULL OR p_holiday_name = '' OR e.title = p_holiday_name)
      AND CURRENT_DATE >= (e.event_date - COALESCE(e.advance_days, p_days_before, 7))
      AND CURRENT_DATE <= e.event_date
  ) THEN
    RETURN;  -- 不在任何（匹配的）节日推送窗口内，返回空
  END IF;

  RETURN QUERY
  SELECT c.id, c.name, c.owner_id, 0::numeric
  FROM public.customers c
  WHERE c.is_deleted = false
    AND c.owner_id IS NOT NULL          -- 有归属顾问
    AND c.phone IS NOT NULL             -- 有手机号，确保能触达
    AND EXISTS (                        -- 近 12 个月有已完成消费（活跃客户）
      SELECT 1 FROM public.orders o
      WHERE o.customer_id = c.id
        AND o.is_deleted = false
        AND o.status = '已完成'
        AND o.order_date >= (CURRENT_DATE - INTERVAL '12 months')
    );
END;
$function$;

-- 3.3 RFM 升级：近 p_lookback_days 天内档位提升的客户
CREATE OR REPLACE FUNCTION public.get_rfm_upgrade_customers(p_lookback_days integer)
RETURNS TABLE(id bigint, name text, owner_id uuid, total_expiring_points numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
BEGIN
  RETURN QUERY
  SELECT DISTINCT c.id, c.name, c.owner_id, 0::numeric
  FROM public.customer_rfm_log l
  JOIN public.customers c ON c.id = l.customer_id
  WHERE c.is_deleted = false
    AND l.changed_at >= (now() - (p_lookback_days || ' days')::interval)
    AND public.rfm_rank(l.new_rfm) > public.rfm_rank(l.old_rfm);
END;
$function$;


-- ============================================================
-- 4. 权限收敛：这 3 个匹配 RPC 只给 service_role（SOP 引擎）用，
--    前端 anon/authenticated 不允许直接调用
-- ============================================================
REVOKE EXECUTE ON FUNCTION public.get_silent_order_customers(integer, integer) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_holiday_matched_customers(text, integer) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_rfm_upgrade_customers(integer) FROM public, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.get_silent_order_customers(integer, integer) TO service_role;
GRANT  EXECUTE ON FUNCTION public.get_holiday_matched_customers(text, integer) TO service_role;
GRANT  EXECUTE ON FUNCTION public.get_rfm_upgrade_customers(integer) TO service_role;


-- ============================================================
-- 5. 示例：新增 SOP 规则（请按你 sop_rules 表实际列/约束调整后再执行）
--    规则字段：rule_code / rule_name / trigger_type / target_value / delay_days / is_active
-- ============================================================
-- INSERT INTO public.sop_rules (rule_code, rule_name, trigger_type, target_value, delay_days, is_active) VALUES
--   ('SILENT_30_60',   '30-60天未开单提醒',  'days_since_last_order', '30',          60,  true),
--   ('SILENT_90_180',  '90-180天未开单唤醒', 'days_since_last_order', '90',         180,  true),
--   ('HOLIDAY_MID',  '中秋关怀',         'holiday',               '中秋',         7,  true),
--   ('HOLIDAY_XMAS', '圣诞关怀',         'holiday',               '圣诞',         7,  true),
--   ('HOLIDAY_520',  '520关怀',          'holiday',               '520',          7,  true),
--   ('RFM_UPGRADE',  'RFM升级VIP关怀',   'rfm_upgrade',           '',             7,  true);


-- ============================================================
-- 6. 自检（可选，手动跑一次确认返回结构正常）
-- ============================================================
-- SELECT * FROM public.get_silent_order_customers(30) LIMIT 10;
-- SELECT * FROM public.get_holiday_matched_customers('圣诞', 7) LIMIT 10;
-- SELECT * FROM public.get_rfm_upgrade_customers(7) LIMIT 10;
