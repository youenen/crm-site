-- =====================================================================
--  BI 客户画像聚合 RPC  ·  2026-12-15
--  目的：BI 页原来每次进页面都要把 customers 整表（2300+ 行 × 14 列，分 3 次请求）
--        和 followups 整表拉到前端再算 RFM / 渠道 / 活跃度五档，首屏要等好几秒。
--        改成一次 RPC：数据库内部算完，只回传「列式数组」，体积约为原来的 1/4，
--        且只有 1 次往返，活跃度判定也不用前端再解析日期。
--
--  口径（与前端原逻辑保持一致）：
--    · 最后动作时间 = max(最后成交(order_date/created_at), 最后到店(last_visit))
--      注：最后到店只认 last_visit_staff_id 非空，避免存量导入的迁移日期被当成真实到店
--    · 待开发：没有任何动作时间 且 order_count = 0
--    · 活跃 ≤ ACTIVE_DAYS，待跟进 ≤ FOLLOW_DAYS，沉睡 ≤ LOST_DAYS，其余流失
--    · 有成交但拿不到订单日期 → 归「活跃」（保守，不误判成待开发）
--
--  权限：SECURITY DEFINER + 函数内自己判角色。
--        销售顾问无论传什么参数，只能看到 owner_id = 自己 的客户；
--        非销售（店长/超管/财务）可看全店或按 p_staff 过滤。
--
--  执行方式：Supabase SQL Editor 整段运行。前端会先探测本函数：
--            函数不存在时自动回退旧的整表拉取，功能不会坏，只是慢。
-- =====================================================================

CREATE OR REPLACE FUNCTION public.bi_customer_facts(
  p_staff       uuid DEFAULT NULL,   -- 非销售视角按顾问过滤，NULL = 全店
  p_active_days int  DEFAULT 90,
  p_follow_days int  DEFAULT 180,
  p_lost_days   int  DEFAULT 365
) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
WITH me AS (
  SELECT auth.uid() AS uid,
         EXISTS (
           SELECT 1 FROM public.staff_roles r
           WHERE r.user_id = auth.uid()
             AND r.role = '销售顾问'
             AND COALESCE(r.is_active, true) = true
         ) AS is_sales,
         -- 只有店长/超管/财务能看全店；没有 staff_roles 记录的登录用户一律看不到数据
         EXISTS (
           SELECT 1 FROM public.staff_roles r
           WHERE r.user_id = auth.uid()
             AND r.role IN ('超级管理员', '店长', '财务')
             AND COALESCE(r.is_active, true) = true
         ) AS is_privileged
),
base AS (
  SELECT c.id, c.name, c.rfm, c.lifecycle, c.source, c.order_count,
         c.total_spend, c.last_visit, c.last_visit_staff_id,
         c.referrer_customer_id, c.owner_id
  FROM public.customers c, me
  WHERE c.is_deleted = false
    AND (
      (me.is_sales AND c.owner_id = me.uid)
      OR (NOT me.is_sales AND me.is_privileged AND (p_staff IS NULL OR c.owner_id = p_staff))
    )
),
lo AS (
  SELECT o.customer_id, max(COALESCE(o.order_date, o.created_at)) AS last_at
  FROM public.orders o
  WHERE o.is_deleted = false
  GROUP BY o.customer_id
),
fu AS (
  SELECT DISTINCT f.customer_id FROM public.followups f WHERE f.customer_id IS NOT NULL
),
j AS (
  SELECT b.*, l.last_at, (f.customer_id IS NOT NULL) AS followed
  FROM base b
  LEFT JOIN lo l ON l.customer_id = b.id
  LEFT JOIN fu f ON f.customer_id = b.id
),
k AS (
  SELECT j.*,
         greatest(
           CASE WHEN j.last_visit_staff_id IS NOT NULL AND j.last_visit IS NOT NULL
                THEN j.last_visit::timestamptz
                ELSE 'epoch'::timestamptz END,
           COALESCE(j.last_at, 'epoch'::timestamptz)
         ) AS last_act
  FROM j
),
v AS (
  SELECT k.*,
         CASE
           WHEN k.last_act = 'epoch'::timestamptz
             THEN (CASE WHEN COALESCE(k.order_count, 0) > 0 THEN 1 ELSE 0 END)
           WHEN now() - k.last_act <= make_interval(days => greatest(p_active_days, 0)) THEN 1
           WHEN now() - k.last_act <= make_interval(days => greatest(p_follow_days, 0)) THEN 2
           WHEN now() - k.last_act <= make_interval(days => greatest(p_lost_days, 0)) THEN 3
           ELSE 4
         END AS act
  FROM k
)
SELECT jsonb_build_object(
  'total',   (SELECT count(*) FROM v),
  -- 列式数组，全部按 id 升序，前端按下标一一对应
  'ids',     COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM v), '[]'::jsonb),
  -- name / total_spend：BCG 客户价值四象限（散点图）画点用，缺了它图会是空的
  'nm',      COALESCE((SELECT jsonb_agg(COALESCE(name, '') ORDER BY id) FROM v), '[]'::jsonb),
  'ts',      COALESCE((SELECT jsonb_agg(COALESCE(total_spend, 0) ORDER BY id) FROM v), '[]'::jsonb),
  -- owner：顾问对比图点击下钻需要按归属过滤，缺了它点柱子会查出 0 人
  'ow',      COALESCE((SELECT jsonb_agg(COALESCE(owner_id::text, '') ORDER BY id) FROM v), '[]'::jsonb),
  'rfm',     COALESCE((SELECT jsonb_agg(COALESCE(rfm, '')       ORDER BY id) FROM v), '[]'::jsonb),
  'lc',      COALESCE((SELECT jsonb_agg(COALESCE(lifecycle, '') ORDER BY id) FROM v), '[]'::jsonb),
  'src',     COALESCE((SELECT jsonb_agg(COALESCE(source, '')    ORDER BY id) FROM v), '[]'::jsonb),
  'oc',      COALESCE((SELECT jsonb_agg(COALESCE(order_count, 0) ORDER BY id) FROM v), '[]'::jsonb),
  'act',     COALESCE((SELECT jsonb_agg(act ORDER BY id) FROM v), '[]'::jsonb),
  'flw',     COALESCE((SELECT jsonb_agg(followed ORDER BY id) FROM v), '[]'::jsonb),
  -- 转介绍：只需要人数、累计贡献和 id 列表（用于图表下钻）
  'ref_cnt', (SELECT count(*) FROM v WHERE referrer_customer_id IS NOT NULL),
  'ref_sum', (SELECT COALESCE(sum(total_spend), 0) FROM v WHERE referrer_customer_id IS NOT NULL),
  'ref_ids', COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM v WHERE referrer_customer_id IS NOT NULL), '[]'::jsonb)
);
$function$;

REVOKE ALL ON FUNCTION public.bi_customer_facts(uuid, int, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bi_customer_facts(uuid, int, int, int) TO authenticated;


-- ---------------------------------------------------------------------
--  验证
--  注意：Supabase SQL Editor 里没有登录态，auth.uid() 为 NULL，
--        权限收紧后直接调用会返回 0 个客户，这是正常的，不代表函数坏了。
--  模拟一个超管登录态后调用（两条语句放在同一次 Run 里执行）：
--   select set_config('request.jwt.claims',
--     json_build_object('sub', (select user_id::text from public.staff_roles where role='超级管理员' and user_id is not null limit 1),
--                       'role','authenticated')::text, false);
--   SELECT public.bi_customer_facts(NULL, 90, 180, 365);
-- ---------------------------------------------------------------------
-- SELECT count(*) FROM public.customers WHERE is_deleted = false;
