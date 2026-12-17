-- =====================================================================
--  BI 趋势图聚合 RPC  ·  2026-12-15
--  目的：趋势图（近12月 / 近8周）原来是在前端把订单行逐条按区间累加，
--        订单量一多，切一次 tab 就要几千次比较。改成数据库按「天」汇总后，
--        只回传 366 组小数字，前端再把天并成月/周，纯粹画图。
--
--  口径（与前端 fetchValidOrders + isValidOrder 完全对齐）：
--    · 订单日期 = coalesce(order_date, created_at)，按 Asia/Shanghai 取日期
--      （前端是按本地 0 点切分区间，这里必须同样用 UTC+8，否则跨零点会错一天）
--    · 排除 is_deleted = true
--    · 排除状态：待处理 / 待审核 / pending / pending_review / 已取消 / cancelled
--      （status 为空视为有效单，和前端一致）
--
--  权限：SECURITY DEFINER + 函数内判角色。销售顾问只能统计自己 staff_user_id 的单；
--        店长/超管/财务可看全店或按 p_staff 过滤。
--
--  执行方式：Supabase SQL Editor 整段运行。前端探测不到本函数会自动回退前端聚合。
-- =====================================================================

CREATE OR REPLACE FUNCTION public.bi_order_daily(
  p_from  date,
  p_to    date,
  p_staff uuid DEFAULT NULL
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
v AS (
  SELECT (COALESCE(o.order_date, o.created_at) AT TIME ZONE 'Asia/Shanghai')::date AS d,
         COALESCE(o.total_amount, 0) AS amt
  FROM public.orders o, me
  WHERE o.is_deleted = false
    AND COALESCE(o.status, '') NOT IN ('待处理', '待审核', 'pending', 'pending_review', '已取消', 'cancelled')
    AND (COALESCE(o.order_date, o.created_at) AT TIME ZONE 'Asia/Shanghai')::date BETWEEN p_from AND p_to
    AND (
      (me.is_sales AND o.staff_user_id = me.uid)
      OR (NOT me.is_sales AND me.is_privileged AND (p_staff IS NULL OR o.staff_user_id = p_staff))
    )
),
g AS (
  SELECT d, sum(amt) AS s, count(*) AS c
  FROM v
  GROUP BY d
)
SELECT jsonb_build_object(
  'd', COALESCE((SELECT jsonb_agg(to_char(d, 'YYYY-MM-DD') ORDER BY d) FROM g), '[]'::jsonb),
  's', COALESCE((SELECT jsonb_agg(round(s, 2) ORDER BY d) FROM g), '[]'::jsonb),
  'c', COALESCE((SELECT jsonb_agg(c ORDER BY d) FROM g), '[]'::jsonb)
);
$function$;

REVOKE ALL ON FUNCTION public.bi_order_daily(date, date, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bi_order_daily(date, date, uuid) TO authenticated;


-- ---------------------------------------------------------------------
--  自检
--  注意：Supabase SQL Editor 里没有登录态，auth.uid() 为 NULL，
--        权限收紧后直接调用会返回 {"d":[],"s":[],"c":[]}，这是正常的，不代表函数坏了。
--  验证方式一：模拟一个超管登录态后调用（两条语句放在同一次 Run 里执行）
-- ---------------------------------------------------------------------
-- select set_config('request.jwt.claims',
--   json_build_object('sub', (select user_id::text from public.staff_roles where role='超级管理员' and user_id is not null limit 1),
--                     'role','authenticated')::text, false);
-- SELECT public.bi_order_daily(
--          (date_trunc('month', now() - interval '11 months'))::date,
--          now()::date,
--          NULL
--        );
--
-- ---------------------------------------------------------------------
--  验证方式二：不经过函数，直接查底表看该区间到底有没有数据
-- ---------------------------------------------------------------------
-- SELECT (coalesce(order_date, created_at) at time zone 'Asia/Shanghai')::date AS d,
--        sum(coalesce(total_amount, 0)) AS s, count(*) AS c
-- FROM public.orders
-- WHERE is_deleted = false
--   AND coalesce(status, '') NOT IN ('待处理','待审核','pending','pending_review','已取消','cancelled')
--   AND (coalesce(order_date, created_at) at time zone 'Asia/Shanghai')::date
--       BETWEEN (date_trunc('month', now() - interval '11 months'))::date AND now()::date
-- GROUP BY 1 ORDER BY 1;
