-- ============================================================
-- CRM 安全加固 · 剩余修复脚本
-- 日期：2026-12-11
-- 前提：已完成以下修复（本脚本不重复执行）
--   1) staff_roles_update 的 WITH CHECK 改为仅超管
--   2) 删除 orders / commission_items 上的 authenticated can * 策略
--   3) v_gold_recycle_summary 设置 security_invoker=true
-- 说明：先在测试库整段执行，观察前端功能再上生产。
--       本脚本只改策略/函数，不改任何业务数据。
-- ============================================================


-- ------------------------------------------------------------
-- 0. 执行前复核（只读，可选）
-- ------------------------------------------------------------
SELECT tablename, policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('staff_roles','orders','commission_items','customers')
ORDER BY tablename, policyname;

SELECT relname, reloptions FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relname = 'v_gold_recycle_summary';


-- ------------------------------------------------------------
-- 1. audit_logs：禁止任意员工伪造审计日志
--    原两条 INSERT 策略 with_check 均为 true。
--    前端 app-core.js:322 写入的 operator_id 就是 auth.uid()，不受影响；
--    Edge 走 service_role，天然绕过 RLS，也不受影响。
-- ------------------------------------------------------------
DROP POLICY IF EXISTS "Audit secure insert" ON audit_logs;
DROP POLICY IF EXISTS "insert_audit_logs" ON audit_logs;

CREATE POLICY "audit_insert_self" ON audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (operator_id = auth.uid());


-- ------------------------------------------------------------
-- 2. points_history：禁止给任意客户伪造积分流水
--    保留已有的 admin_insert_points_history，它本身是正确的。
-- ------------------------------------------------------------
DROP POLICY IF EXISTS "Points history secure insert" ON points_history;

CREATE POLICY "points_insert_admin_or_owner" ON points_history
  FOR INSERT TO authenticated
  WITH CHECK (
    get_user_role() = ANY (ARRAY['超级管理员','店长'])
    OR customer_id IN (SELECT id FROM customers WHERE owner_id = auth.uid())
  );


-- ------------------------------------------------------------
-- 3. customer_tags：补 SELECT 策略
--    现状只有 INSERT/DELETE，导致客户档案标签一直为空
--    （app-customer.js:908）。
-- ------------------------------------------------------------
DROP POLICY IF EXISTS "customer_tags_select" ON customer_tags;

CREATE POLICY "customer_tags_select" ON customer_tags
  FOR SELECT TO authenticated
  USING (
    get_user_role() = ANY (ARRAY['超级管理员','店长','财务'])
    OR customer_id IN (SELECT id FROM customers WHERE owner_id = auth.uid())
  );


-- ------------------------------------------------------------
-- 4. 补齐三张「RLS 已开启但零策略」的业务表
--    零策略 = 默认拒绝，属于功能故障而非安全漏洞。
--    这里只开必要的最小权限，写入仍由 Edge / SECURITY DEFINER 函数负责。
-- ------------------------------------------------------------

-- 4.1 aftersale_orders
DROP POLICY IF EXISTS "aftersale_orders_select" ON aftersale_orders;
DROP POLICY IF EXISTS "aftersale_orders_delete" ON aftersale_orders;

CREATE POLICY "aftersale_orders_select" ON aftersale_orders
  FOR SELECT TO authenticated
  USING (
    get_user_role() = ANY (ARRAY['超级管理员','店长','财务'])
    OR source_order_staff_id = auth.uid()
    OR (source_order_staff_id IS NULL AND created_by = auth.uid())
  );

-- 彻底删除客户时需要能删售后单；仅管理员可删
CREATE POLICY "aftersale_orders_delete" ON aftersale_orders
  FOR DELETE TO authenticated
  USING (get_user_role() = ANY (ARRAY['超级管理员','店长']));

-- 4.2 after_sales_tickets
DROP POLICY IF EXISTS "aftersale_tickets_select" ON after_sales_tickets;
DROP POLICY IF EXISTS "aftersale_tickets_delete" ON after_sales_tickets;

CREATE POLICY "aftersale_tickets_select" ON after_sales_tickets
  FOR SELECT TO authenticated
  USING (
    get_user_role() = ANY (ARRAY['超级管理员','店长','财务'])
    OR created_by = auth.uid()
    OR assigned_to = auth.uid()
    OR customer_id IN (SELECT id FROM customers WHERE owner_id = auth.uid())
  );

CREATE POLICY "aftersale_tickets_delete" ON after_sales_tickets
  FOR DELETE TO authenticated
  USING (
    get_user_role() = ANY (ARRAY['超级管理员','店长'])
    OR created_by = auth.uid()
  );

-- 4.3 order_staff_commissions
--    只读即可：写入由 functions_ALL 中的 create/update/transfer 函数完成。
DROP POLICY IF EXISTS "order_commissions_select" ON order_staff_commissions;

CREATE POLICY "order_commissions_select" ON order_staff_commissions
  FOR SELECT TO authenticated
  USING (
    get_user_role() = ANY (ARRAY['超级管理员','店长','财务'])
    OR staff_user_id = auth.uid()
    OR order_id IN (SELECT id FROM orders WHERE staff_user_id = auth.uid())
  );

-- 说明：operation_logs / sop_rules / customer_claim_logs 也是零策略表。
--       当前前端未直连这三张表，暂不开策略；如需使用请先确认字段后补最小只读策略。


-- ------------------------------------------------------------
-- 5. customers：角色判断改回 auth.uid() 体系
--    原 cust_select_policy 依赖会话 GUC app.current_role，
--    该 GUC 由 set_current_user_role() 写入，来源脆弱。
--    Edge 走 service_role 不受影响。
-- ------------------------------------------------------------
DROP POLICY IF EXISTS "cust_select_policy" ON customers;

CREATE POLICY "cust_select_policy" ON customers
  FOR SELECT TO authenticated
  USING (
    owner_id = auth.uid()
    OR get_user_role() = ANY (ARRAY['超级管理员','店长','财务'])
  );


-- ------------------------------------------------------------
-- 6. get_user_role() 固定 search_path（防 search_path 劫持）
-- ------------------------------------------------------------
ALTER FUNCTION public.get_user_role() SET search_path = public;


-- ------------------------------------------------------------
-- 7. 可选：公海认领时禁止顺手篡改客户关键字段
--    现有策略 USING(owner_id IS NULL) + WITH CHECK(owner_id = auth.uid())
--    只能保证不转给他人，但仍可在认领同时改姓名/积分/累计消费。
--    如业务允许「认领同时编辑资料」，不要执行这一段。
-- ------------------------------------------------------------
/*
CREATE OR REPLACE FUNCTION public.fn_guard_pool_claim()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.owner_id IS NULL AND NEW.owner_id IS NOT NULL THEN
    IF NEW.name        IS DISTINCT FROM OLD.name
       OR NEW.phone       IS DISTINCT FROM OLD.phone
       OR NEW.current_points IS DISTINCT FROM OLD.current_points
       OR NEW.total_spend    IS DISTINCT FROM OLD.total_spend THEN
      RAISE EXCEPTION '认领公海客户时不得修改姓名/手机号/积分/累计消费';
    END IF;
  END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_guard_pool_claim ON customers;
CREATE TRIGGER trg_guard_pool_claim
  BEFORE UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_pool_claim();
*/


-- ------------------------------------------------------------
-- 8. 仍需改代码（本 SQL 无法解决，按优先级）
--    文件位置基于 F:/备份/crm-site - 副本/
-- ------------------------------------------------------------
-- P0  app_api_full.ts:245-259
--     staff_update 对店长开放且直接写请求体 role。
--     修法：改 role 仅允许当前操作者为超管；禁止改自己的 user_id/role；
--           其他字段按角色白名单写入。
--
-- P0  staff_manager.ts:143-151 + app_api_full.ts:247
--     店长可重置任意 user_id 密码，且 staff_list 返回全部员工（含超管）。
--     修法：reset_password 仅超管；或限制目标角色低于操作者角色。
--
-- P0  app_api_full.ts:122-130（及所有 Edge 入口）
--     查出了 is_active 但从未判断。修法：统一在鉴权后校验，
--     停用时同步封禁 Auth 用户（app_metadata / banned）。
--
-- P0  functions_ALL_20261210.sql:422 + h5.html
--     get_customer_passport 为 SECURITY DEFINER 且无身份校验，
--     h5.html 用可枚举 ?cid= 调用，可批量泄露客户信息 + 存储型 XSS。
--     修法：改为「一次性签名令牌」——服务端签发短时 token，H5 携带 token 调用，
--           函数校验签名与过期时间；输出全部走 esc()。
--
-- P0  app_api_full.ts:1610 / 1496-1512 / 1738-1740
--     售后工单归属过滤被注释；销售可完工任意工单并自填维修费；
--     退款金额直接信任前端。修法：恢复归属过滤，
--     服务端按原订单实付 - 已退款总额复核 refund_amount / net_amount。
--
-- 中  sop_scan_engine.ts:8-11,29
--     直接以 service_role 建客户端且无 token/cron secret 校验；
--     确认部署网关是否验 JWT，否则补 cron secret。
--
-- 中  h5.html / app-shared.js:1143-1147,1186,1229 / app-aftersales.js:539-542
--     多处 innerHTML 拼接未转义：H5 输出、右键菜单 onClick 属性、
--     售后订单搜索的单引号 onclick。统一用 esc()/jsAttr()。
-- ============================================================
