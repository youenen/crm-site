-- ============================================================================
-- 负单支持补丁：积分 / 提成基数不允许为负
-- 项目：CRM_ZB（周大福 · 永嘉县双塔路珠宝店）
-- 日期：2026-12-08
--
-- 【为什么需要】
--   旧料回收模块上线后，订单允许出现负数（旧料价值 > 货款，差额退客户）。
--   但两个触发函数直接拿 NEW.total_amount 当基数，负单会算出负积分、负提成：
--     1. fn_orders_audit_commission_snapshot  → 提成基数可能为负，销售倒扣钱
--     2. handle_order_state_change            → 积分为负时 IF v_pts > 0 不写流水，
--                                                但 customers 余额已被静默扣掉
--                                                （这是最危险的地方，不报错、查不出）
--
-- 【实现方式】
--   不重写函数体，而是从 pg_get_functiondef 取出线上真实定义，
--   用正则做精准替换后再 EXECUTE 回去。
--   好处：无论线上函数是否和本地备份一致，都不会丢失你自己改过的逻辑。
--   幂等：已经改过的会跳过，重复执行安全。
--
-- 执行：Supabase SQL Editor → 整段粘贴 → Run
-- ============================================================================


-- ============================================================================
-- 0. 先把两个函数的原始定义备份下来（万一要回滚）
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.function_bak_20261208 AS
SELECT
  p.proname                                  AS func_name,
  pg_get_functiondef(p.oid)                  AS func_def,
  now()                                      AS bak_at
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('fn_orders_audit_commission_snapshot', 'handle_order_state_change');

-- 备份了几条（应为 2）
-- SELECT func_name, length(func_def) AS 定义长度, bak_at
--   FROM public.function_bak_20261208 ORDER BY func_name;


-- ============================================================================
-- 1. 提成函数：base 加 GREATEST(..., 0)
--    before: base := COALESCE(NEW.total_amount, 0) + COALESCE(NEW.points_discount_amount, 0);
--    after : base := GREATEST(COALESCE(NEW.total_amount, 0) + COALESCE(NEW.points_discount_amount, 0), 0);
-- ============================================================================
DO $$
DECLARE
  v_def  text;
  v_new  text;
BEGIN
  IF to_regprocedure('public.fn_orders_audit_commission_snapshot()') IS NULL THEN
    RAISE NOTICE '⚠️ 未找到 fn_orders_audit_commission_snapshot()，跳过';
    RETURN;
  END IF;

  v_def := pg_get_functiondef('public.fn_orders_audit_commission_snapshot()'::regprocedure);

  IF v_def LIKE '%GREATEST(COALESCE(NEW.total_amount, 0) + COALESCE(NEW.points_discount_amount, 0), 0)%' THEN
    RAISE NOTICE '✅ 提成函数已是负单安全版本，跳过';
    RETURN;
  END IF;

  -- 容忍任意空格，匹配「两个 COALESCE 相加」这个整体表达式
  v_new := regexp_replace(
    v_def,
    'COALESCE\(\s*NEW\.total_amount\s*,\s*0\s*\)\s*\+\s*COALESCE\(\s*NEW\.points_discount_amount\s*,\s*0\s*\)',
    'GREATEST(COALESCE(NEW.total_amount, 0) + COALESCE(NEW.points_discount_amount, 0), 0)'
  );

  IF v_new = v_def THEN
    RAISE NOTICE '⚠️ 提成函数未匹配到目标表达式，可能写法不同，请手工检查';
    RAISE NOTICE '    当前 base 赋值行：%',
      (SELECT t.line FROM regexp_split_to_table(v_def, E'\n') AS t(line)
        WHERE t.line LIKE '%base%COALESCE%NEW.total_amount%' LIMIT 1);
    RETURN;
  END IF;

  EXECUTE v_new;
  RAISE NOTICE '✅ 提成函数已加固：提成基数取 GREATEST(合计, 0)';
END $$;


-- ============================================================================
-- 2. 积分函数：3 处加固
--    2.1 计价类金额分摊
--    2.2 计件类金额分摊
--    2.3 客户累计消费 total_spend
-- ============================================================================
DO $$
DECLARE
  v_def  text;
  v_new  text;
  v_step text;
BEGIN
  IF to_regprocedure('public.handle_order_state_change()') IS NULL THEN
    RAISE NOTICE '⚠️ 未找到 handle_order_state_change()，跳过';
    RETURN;
  END IF;

  v_def := pg_get_functiondef('public.handle_order_state_change()'::regprocedure);
  v_new := v_def;

  ----------------------------------------------------------------------------
  -- 2.1 / 2.2 金额分摊：COALESCE(NEW.total_amount, 0) * v_piece_amt / ...
  --            改为 GREATEST(COALESCE(NEW.total_amount, 0), 0) * v_piece_amt / ...
  ----------------------------------------------------------------------------
  IF v_new NOT LIKE '%GREATEST(COALESCE(NEW.total_amount, 0), 0) * v_piece_amt%' THEN
    v_step := v_new;
    v_new := regexp_replace(
      v_new,
      'COALESCE\(\s*NEW\.total_amount\s*,\s*0\s*\)(\s*\*\s*v_(?:piece|weight)_amt)',
      'GREATEST(COALESCE(NEW.total_amount, 0), 0)\1',
      'gi'
    );
    IF v_new = v_step THEN
      RAISE NOTICE '⚠️ 积分函数的金额分摊未匹配，可能写法不同，请手工检查';
    ELSE
      RAISE NOTICE '✅ 积分函数：品类金额分摊已加固';
    END IF;
  ELSE
    RAISE NOTICE '✅ 积分函数的金额分摊已是安全版本，跳过';
  END IF;

  ----------------------------------------------------------------------------
  -- 2.3 客户累计消费：+ COALESCE(NEW.total_amount, 0)
  --                  改为 + GREATEST(COALESCE(NEW.total_amount, 0), 0)
  --     注意只改「加 NEW.total_amount」这一种，不动「减 OLD.total_amount」的回退逻辑
  ----------------------------------------------------------------------------
  IF v_new NOT LIKE '%+ GREATEST(COALESCE(NEW.total_amount, 0), 0)%' THEN
    v_step := v_new;
    v_new := regexp_replace(
      v_new,
      '\+\s*COALESCE\(\s*NEW\.total_amount\s*,\s*0\s*\)',
      '+ GREATEST(COALESCE(NEW.total_amount, 0), 0)',
      'g'
    );
    IF v_new = v_step THEN
      RAISE NOTICE '⚠️ 积分函数的 total_spend 未匹配，可能写法不同，请手工检查';
    ELSE
      RAISE NOTICE '✅ 积分函数：客户累计消费已加固';
    END IF;
  ELSE
    RAISE NOTICE '✅ 积分函数的累计消费已是安全版本，跳过';
  END IF;

  IF v_new <> v_def THEN
    EXECUTE v_new;
    RAISE NOTICE '✅ handle_order_state_change 已更新';
  END IF;
END $$;


-- ============================================================================
-- 3. 验证（这三列都应该是 true）
-- ============================================================================
SELECT
  p.proname                                                        AS 函数名,
  (p.prosrc LIKE '%GREATEST(COALESCE(NEW.total_amount, 0) + COALESCE(NEW.points_discount_amount, 0), 0)%')
                                                                   AS 提成基数已加固,
  (p.prosrc ~ 'GREATEST\(COALESCE\(NEW\.total_amount, 0\), 0\)\s*\*\s*v_piece_amt')
                                                                   AS 计价分摊已加固,
  (p.prosrc ~ 'GREATEST\(COALESCE\(NEW\.total_amount, 0\), 0\)\s*\*\s*v_weight_amt')
                                                                   AS 计件分摊已加固,
  (p.prosrc ~ '\+\s*GREATEST\(COALESCE\(NEW\.total_amount, 0\), 0\)')
                                                                   AS 累计消费已加固,
  (p.prosrc ~ 'COALESCE\(NEW\.total_amount, 0\)\s*\*\s*v_'
   AND p.prosrc !~ 'GREATEST\(COALESCE\(NEW\.total_amount, 0\), 0\)\s*\*\s*v_')
                                                                   AS 疑似未改净
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('fn_orders_audit_commission_snapshot', 'handle_order_state_change')
ORDER BY p.proname;


-- ============================================================================
-- 4. 回滚（需要时把注释去掉单独执行）
-- ============================================================================
-- DO $$
-- DECLARE r RECORD;
-- BEGIN
--   FOR r IN SELECT func_def FROM public.function_bak_20261208 ORDER BY bak_at DESC LOOP
--     EXECUTE r.func_def;
--   END LOOP;
--   RAISE NOTICE '✅ 已从 function_bak_20261208 还原函数定义';
-- END $$;