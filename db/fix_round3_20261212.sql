-- =====================================================================
--  第 3 轮安全/回归补丁  ·  2026-12-12
--  修复两处 SQL 遗留问题，幂等，可重复执行：
--    1) get_user_role() 不判 is_active —— 停用员工的旧 token 仍能通过 RLS
--    2) 客户金额列写保护触发器误伤系统积分回写 —— 带积分抵扣的订单提交会失败
--  执行方式：Supabase SQL Editor 整段运行，或在测试库先跑一遍。
-- =====================================================================


-- ---------------------------------------------------------------------
--  1. get_user_role() 加 is_active 判断 + 固定 search_path
-- ---------------------------------------------------------------------
-- 原来：SELECT role FROM staff_roles WHERE user_id = auth.uid() LIMIT 1;
-- 问题：停用员工只是 staff_roles.is_active=false，Auth 会话还在时旧 token 调 RLS，
--       get_user_role() 照样返回角色，所有依赖它的策略继续放行。
-- 现在：只有 is_active 未显式置 false 的员工才算有效角色（NULL 视为启用，兼容存量数据），
--       并固定 search_path 防止 SECURITY DEFINER 被 schema 劫持。
-- 副作用：停用员工用旧 token 直连表时角色解析为 NULL，读不到业务数据（符合预期）。
--         云函数用 service_role 绕过 RLS，不受影响。
CREATE OR REPLACE FUNCTION public.get_user_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT role FROM public.staff_roles
  WHERE user_id = auth.uid() AND COALESCE(is_active, true) = true
  LIMIT 1; $function$;


-- ---------------------------------------------------------------------
--  2. guard_customers_money_cols() 豁免嵌套触发器（系统积分回写）
-- ---------------------------------------------------------------------
-- 问题：销售提交带积分抵扣的订单 → trg_order_state_change 触发 handle_order_state_change
--       → 该函数内部 UPDATE customers SET current_points/total_spend
--       → guard_customers_money_cols 再次被触发，销售身份不匹配店长/超管，抛异常
--         "积分和累计贡献只能由系统或店长调整"，导致订单提交/审核失败。
-- 修复：pg_trigger_depth() > 1 说明这是其他触发器内部引发的连锁 UPDATE（系统回写），
--       直接放行。销售在前端直接 UPDATE 客户金额列时 depth=1，仍会被拦。
-- 安全性：嵌套回写的积分变动量由服务端函数按订单金额计算，不取客户端输入，
--         放行不会给销售凭空造分的口子。
CREATE OR REPLACE FUNCTION public.guard_customers_money_cols()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
declare
  v_claims   text;
  v_jwt_role text;
  v_my_role  text;
begin
  -- 绝大多数更新不碰这两列，先短路，开销可忽略
  if new.current_points is not distinct from old.current_points
     and new.total_spend  is not distinct from old.total_spend then
    return new;
  end if;

  -- 【新增】嵌套触发器引发的连锁更新（订单状态变化 → 系统回写积分/消费额）直接放行。
  -- 销售自己直接改金额列时 depth=1，走不到这里，仍会被下面的角色判断拦住。
  if pg_trigger_depth() > 1 then
    return new;
  end if;

  -- SQL Editor / 迁移脚本
  if session_user in ('postgres', 'supabase_admin', 'supabase_storage_admin') then
    return new;
  end if;

  -- 云函数走 service_role（下单加积分、BI 回写、掉公海）天然可信
  v_claims := current_setting('request.jwt.claims', true);
  if v_claims is not null and length(v_claims) > 2 then
    v_jwt_role := v_claims::jsonb ->> 'role';
  end if;
  if v_jwt_role = 'service_role' then
    return new;
  end if;

  -- 店长 / 超管可以人工调整积分
  v_my_role := public.get_user_role();
  if v_my_role in ('超级管理员', '店长') then
    return new;
  end if;

  raise exception '积分和累计贡献只能由系统或店长调整，请联系店长操作';
end;
$$;

-- 触发器无需重建（函数体已更新即生效），这里保留 drop/create 以便全新库一次成型
drop trigger if exists trg_guard_customers_money on public.customers;
create trigger trg_guard_customers_money
  before update on public.customers
  for each row execute function public.guard_customers_money_cols();


-- =====================================================================
--  自检（合并成一条查询：Supabase SQL Editor 只显示最后一条 SELECT 的结果）
-- =====================================================================
select
  coalesce((select array_to_string(proconfig, ',')
            from pg_proc where proname = 'get_user_role'
              and pronamespace = 'public'::regnamespace), '未找到函数') as gr_search_path,
  coalesce((select case when prosrc like '%is_active%' then 'ok' else '未包含 is_active' end
            from pg_proc where proname = 'get_user_role'
              and pronamespace = 'public'::regnamespace), '未找到函数') as gr_isactive,
  coalesce((select case when prosrc like '%pg_trigger_depth() > 1%' then 'ok' else '未生效' end
            from pg_proc where proname = 'guard_customers_money_cols'
              and pronamespace = 'public'::regnamespace), '未找到函数') as depth_exempt,
  (select count(*) from pg_trigger
   where tgname = 'trg_guard_customers_money' and not tgisinternal) as trigger_count;


-- =====================================================================
--  回归验证（务必用真实账号在前端操作，不要用 SQL Editor 跑）
--  1) 销售提交一单「使用积分抵扣」的订单 → 应成功提交，不再报"积分只能由店长调整"
--  2) 店长审核该单通过 → 积分/消费额回写正常
--  3) 销售在控制台执行 update customers set current_points=999999 → 仍应被拒绝
--  4) 停用某员工后，用其旧 token 调任意接口 → 应拿到 ACCOUNT_DISABLED / RLS 拒绝
-- =====================================================================
