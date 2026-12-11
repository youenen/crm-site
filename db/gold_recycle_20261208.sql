-- ============================================================================
-- 旧料回收模块 · 后端完整脚本
-- 项目：CRM_ZB（周大福 · 永嘉县双塔路珠宝店）
-- 日期：2026-12-08
-- 执行：Supabase 控制台 → SQL Editor → 整段粘贴 → Run
-- 幂等：全部 IF NOT EXISTS / OR REPLACE / DROP IF EXISTS，可反复执行
--
-- 【设计要点】
--   1. 纯回收（客户只卖旧金、不买货）走独立单表 gold_recycle_orders
--   2. 以旧换新里多出来的回收料，仍存在 orders.trade_in_details 里（type='recycle'）
--      —— 不复制、不落新表，靠视图 v_gold_recycle_summary 合并成一本台账
--   3. 提成按克计提，足金 / 非足金两档，单价存 commission_settings
--   4. orders 表不需要任何结构变更：trade_in_details 已是 jsonb，前端只多写了 type 字段
--      （历史数据没有 type 字段，视图里默认按 'exchange' 处理，天然兼容）
--   5. 回收提成不进 order_staff_commissions（那是销售提成分配表），
--      走独立视图 v_monthly_recycle_commissions，报表层需要时再相加
-- ============================================================================


-- ============================================================================
-- 0. 前置体检：orders.trade_in_details 类型确认
--    已核对线上 DDL：orders.trade_in_details 就是 jsonb，正常会打印「已是 jsonb」
--    这段只是兜底 —— 万一哪个环境是 text，jsonb_array_elements 会直接报错，
--    这里自动转掉，省得视图建完才发现问题
-- ============================================================================
DO $$
DECLARE
  v_type text;
BEGIN
  SELECT data_type INTO v_type
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name   = 'orders'
     AND column_name  = 'trade_in_details';

  IF v_type IS NULL THEN
    RAISE NOTICE '⚠️ 未找到 orders.trade_in_details 列，请先确认表结构，视图部分会失败';
  ELSIF v_type = 'text' THEN
    ALTER TABLE public.orders
      ALTER COLUMN trade_in_details TYPE jsonb USING trade_in_details::jsonb;
    RAISE NOTICE '✅ trade_in_details 已从 text 转为 jsonb';
  ELSE
    RAISE NOTICE '✅ trade_in_details 已是 %，无需转换', v_type;
  END IF;
END $$;


-- ============================================================================
-- 1. 回收单主表
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.gold_recycle_orders (
  id                bigserial PRIMARY KEY,
  order_no          text NOT NULL UNIQUE,              -- HS + 年月日 + 4位随机
  customer_id       bigint,                            -- 有档案就挂客户，散客为 null
  customer_name     text,
  customer_phone    text,
  recycle_date      date NOT NULL DEFAULT CURRENT_DATE,
  total_weight      numeric(10,3) NOT NULL DEFAULT 0,  -- 总克重
  total_amount      numeric(12,2) NOT NULL DEFAULT 0,  -- 公司应付给客户的回收款
  gold_weight       numeric(10,3) NOT NULL DEFAULT 0,  -- 其中足金克重（提成 1 元/克）
  other_weight      numeric(10,3) NOT NULL DEFAULT 0,  -- 其中非足金克重（提成 2 元/克）
  pay_method        text DEFAULT '现金',                -- 现金 / 转账 / 抵订单
  linked_order_id   bigint,                            -- 预留：若这笔回收直接抵了某张订单
  staff_user_id     uuid,                              -- 经办人（提成归属）
  commission_rate   numeric(8,4) DEFAULT 0,            -- 加权平均元/克 = 提成合计 / 总克重（快照，仅供核对）
  commission_amount numeric(12,2) DEFAULT 0,           -- 提成合计（快照）
  remark            text,
  is_deleted        boolean NOT NULL DEFAULT false,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE  public.gold_recycle_orders IS '旧料回收单（纯收购，不产生销售业绩）';
COMMENT ON COLUMN public.gold_recycle_orders.total_amount      IS '公司应付给客户的回收款';
COMMENT ON COLUMN public.gold_recycle_orders.gold_weight       IS '其中足金克重，用于按克计提成';
COMMENT ON COLUMN public.gold_recycle_orders.other_weight      IS '其中非足金克重（22K/18K/铂金/钯金），用于按克计提成';
COMMENT ON COLUMN public.gold_recycle_orders.commission_amount IS '提成合计 = 足金克重×足金单价 + 非足金克重×非足金单价（保存时快照）';
COMMENT ON COLUMN public.gold_recycle_orders.commission_rate   IS '加权平均每克提成（元/克）= 提成合计 / 总克重，仅用于对比参考';

-- 若表是更早版本建的，补上两列（CREATE TABLE IF NOT EXISTS 不会给已存在的表加列）
ALTER TABLE public.gold_recycle_orders
  ADD COLUMN IF NOT EXISTS gold_weight  numeric(10,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS other_weight numeric(10,3) NOT NULL DEFAULT 0;


-- ============================================================================
-- 2. 回收明细表
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.gold_recycle_items (
  id         bigserial PRIMARY KEY,
  recycle_id bigint NOT NULL REFERENCES public.gold_recycle_orders(id) ON DELETE CASCADE,
  purity     text NOT NULL,                    -- 足金 / 22K金 / 18K金 / 铂金 / 钯金
  weight     numeric(10,3) NOT NULL DEFAULT 0,
  discount   numeric(6,2)  NOT NULL DEFAULT 0, -- 扣损 %
  price      numeric(10,2) NOT NULL DEFAULT 0, -- 克价（回收价，不是售价）
  amount     numeric(12,2) NOT NULL DEFAULT 0, -- weight × price × (1 - discount/100)
  commission_amount numeric(12,2) NOT NULL DEFAULT 0, -- 该件提成 = weight × 对应档位单价（快照）
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE  public.gold_recycle_items IS '旧料回收单明细，一条一件旧料';
COMMENT ON COLUMN public.gold_recycle_items.commission_amount IS '该件旧料的回收提成快照，改系数不影响历史单';

ALTER TABLE public.gold_recycle_items
  ADD COLUMN IF NOT EXISTS commission_amount numeric(12,2) NOT NULL DEFAULT 0;


-- ============================================================================
-- 3. 提成系数：按克计提，足金 / 非足金两档
--    【业务口径 · 已与店主确认】
--      足金   = 1 元/克
--      非足金 = 2 元/克（22K / 18K / 铂金 / 钯金）
--    注意：非足金单价高于足金，这是门店既定规则，不是笔误，请勿"修正"。
-- ============================================================================
ALTER TABLE public.commission_settings
  ADD COLUMN IF NOT EXISTS recycle_per_gram_gold  numeric(8,2) DEFAULT 1,
  ADD COLUMN IF NOT EXISTS recycle_per_gram_other numeric(8,2) DEFAULT 2;

COMMENT ON COLUMN public.commission_settings.recycle_per_gram_gold  IS '足金旧料回收提成（元/克），默认 1';
COMMENT ON COLUMN public.commission_settings.recycle_per_gram_other IS '非足金（22K/18K/铂金/钯金）旧料回收提成（元/克），默认 2';

-- 最终口径（2026-12-08 已确认）：足金 1 元/克，非足金 2 元/克
-- 下面这段 UPDATE 是"配置自愈"：若之前跑过写反的版本（足金 2 / 非足金 1），
-- 执行时自动纠正回 1 / 2；配置本来就对的话不会命中，无副作用
UPDATE public.commission_settings
   SET recycle_per_gram_gold  = 1,
       recycle_per_gram_other = 2
 WHERE id = 1
   AND recycle_per_gram_gold  = 2
   AND recycle_per_gram_other = 1;

-- 上一版按金额百分比的字段，已废弃
ALTER TABLE public.commission_settings DROP COLUMN IF EXISTS rate_by_recycle;


-- ============================================================================
-- 4. updated_at 自动维护
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_recycle_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_recycle_touch_updated_at ON public.gold_recycle_orders;
CREATE TRIGGER trg_recycle_touch_updated_at
  BEFORE UPDATE ON public.gold_recycle_orders
  FOR EACH ROW EXECUTE FUNCTION public.fn_recycle_touch_updated_at();


-- ============================================================================
-- 5. 索引
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_recycle_date  ON public.gold_recycle_orders (recycle_date DESC);
CREATE INDEX IF NOT EXISTS idx_recycle_cust  ON public.gold_recycle_orders (customer_id);
CREATE INDEX IF NOT EXISTS idx_recycle_staff ON public.gold_recycle_orders (staff_user_id);
CREATE INDEX IF NOT EXISTS idx_recycle_items ON public.gold_recycle_items  (recycle_id);

-- orders.trade_in_details 上加 GIN 索引收益极低（一家店一年几千单，全表扫足够快），
-- 因此这里不加，避免 jsonb_path_ops 在老数据上建索引失败影响整段脚本。


-- ============================================================================
-- 6. 统一台账视图：独立回收单 + 订单内回收料
--    口径：克重、金额、提成一次查全；source_type 区分来源
--    注意：订单来源的 commission_amount 固定为 0
--          —— 订单本身已经拿了销售提成，回收料不重复计提成，只并入克重统计
--    状态过滤：已取消 / 已驳回 / 草稿 的订单不算回收
--       订单状态取值（见 app-order.js）：草稿 draft / 待审核 pending_review /
--       已完成 completed / 已取消 cancelled / 已驳回 rejected
--       '待审核' 保留 —— 单子已提交、旧料通常已经收下，只是还没审核完
-- ============================================================================
DROP VIEW IF EXISTS public.v_gold_recycle_summary;

CREATE VIEW public.v_gold_recycle_summary AS
SELECT
  r.id                          AS source_id,
  'recycle_order'::text         AS source_type,
  r.order_no                    AS source_no,
  r.recycle_date                AS biz_date,
  r.customer_id,
  COALESCE(r.customer_name, c.name) AS customer_name,
  r.staff_user_id,
  i.purity,
  i.weight,
  i.amount,
  i.commission_amount
FROM public.gold_recycle_orders r
JOIN public.gold_recycle_items i ON i.recycle_id = r.id
LEFT JOIN public.customers c ON c.id = r.customer_id
WHERE r.is_deleted = false

UNION ALL

SELECT
  o.id                          AS source_id,
  'order'::text                 AS source_type,
  o.order_no                    AS source_no,
  o.order_date::date            AS biz_date,
  o.customer_id,
  c.name                        AS customer_name,
  o.staff_user_id,
  COALESCE(t->>'purity', '未标注')       AS purity,
  COALESCE((t->>'weight')::numeric, 0)   AS weight,
  COALESCE((t->>'amount')::numeric, 0)   AS amount,
  0::numeric                             AS commission_amount
FROM public.orders o
LEFT JOIN public.customers c ON c.id = o.customer_id
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.trade_in_details, '[]'::jsonb)) t
WHERE COALESCE(o.is_deleted, false) = false
  AND COALESCE(o.status, '') NOT IN ('已取消', 'cancelled', '已驳回', 'rejected', '草稿', 'draft')
  AND COALESCE(t->>'type', 'exchange') = 'recycle';

COMMENT ON VIEW public.v_gold_recycle_summary IS
  '旧料回收统一台账：独立回收单 + 订单内回收料（type=recycle）；订单来源不计提成，只计克重与金额；已取消/已驳回/草稿订单不计入';


-- ============================================================================
-- 6b. 月度回收提成视图（给报表 / 工资核算用）
--     独立回收单的提成在这里按月 + 经办人汇总，
--     和现有 v_monthly_commissions（销售提成）各自独立，需要时在报表层相加
-- ============================================================================
DROP VIEW IF EXISTS public.v_monthly_recycle_commissions;

CREATE VIEW public.v_monthly_recycle_commissions AS
SELECT
  to_char(r.recycle_date, 'YYYY-MM')            AS month,
  r.staff_user_id,
  COALESCE(sr.full_name, '未知')                AS staff_name,
  count(*)                                      AS order_count,
  round(sum(r.total_weight), 3)                 AS total_weight,
  round(sum(r.gold_weight), 3)                  AS gold_weight,
  round(sum(r.other_weight), 3)                 AS other_weight,
  round(sum(r.total_amount), 2)                 AS total_amount,
  round(sum(r.commission_amount), 2)            AS commission_amount
FROM public.gold_recycle_orders r
LEFT JOIN public.staff_roles sr ON sr.user_id = r.staff_user_id
WHERE r.is_deleted = false
GROUP BY 1, 2, 3;

COMMENT ON VIEW public.v_monthly_recycle_commissions IS
  '按月 + 经办人汇总的旧料回收提成（仅独立回收单计提，订单内回收料不计提成）';


-- ============================================================================
-- 6c. 外键（与 orders 表保持一致的引用行为）
--     staff_user_id：员工离职删账号后置空，台账保留
--     customer_id  ：客户档案删除后置空，姓名手机号已冗余存在单子上
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_recycle_staff') THEN
    ALTER TABLE public.gold_recycle_orders
      ADD CONSTRAINT fk_recycle_staff FOREIGN KEY (staff_user_id)
      REFERENCES public.staff_roles(user_id) ON DELETE SET NULL;
    RAISE NOTICE '✅ 已添加外键 fk_recycle_staff';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_recycle_customer') THEN
    ALTER TABLE public.gold_recycle_orders
      ADD CONSTRAINT fk_recycle_customer FOREIGN KEY (customer_id)
      REFERENCES public.customers(id) ON DELETE SET NULL;
    RAISE NOTICE '✅ 已添加外键 fk_recycle_customer';
  END IF;
END $$;


-- ============================================================================
-- 7. RLS：销售只看自己的，店长 / 超管看全店
-- ============================================================================
ALTER TABLE public.gold_recycle_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gold_recycle_items  ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS recycle_orders_select ON public.gold_recycle_orders;
CREATE POLICY recycle_orders_select ON public.gold_recycle_orders
  FOR SELECT TO authenticated
  USING (
    staff_user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
       WHERE sr.user_id = auth.uid()
         AND sr.role IN ('超级管理员', '店长')
    )
  );

DROP POLICY IF EXISTS recycle_orders_write ON public.gold_recycle_orders;
CREATE POLICY recycle_orders_write ON public.gold_recycle_orders
  FOR ALL TO authenticated
  USING (
    staff_user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
       WHERE sr.user_id = auth.uid()
         AND sr.role IN ('超级管理员', '店长')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.staff_roles sr WHERE sr.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS recycle_items_select ON public.gold_recycle_items;
CREATE POLICY recycle_items_select ON public.gold_recycle_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.gold_recycle_orders r
       WHERE r.id = recycle_id
         AND (
           r.staff_user_id = auth.uid()
           OR EXISTS (
             SELECT 1 FROM public.staff_roles sr
              WHERE sr.user_id = auth.uid()
                AND sr.role IN ('超级管理员', '店长')
           )
         )
    )
  );

DROP POLICY IF EXISTS recycle_items_write ON public.gold_recycle_items;
CREATE POLICY recycle_items_write ON public.gold_recycle_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.gold_recycle_orders r
       WHERE r.id = recycle_id AND r.staff_user_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
       WHERE sr.user_id = auth.uid()
         AND sr.role IN ('超级管理员', '店长')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.staff_roles sr WHERE sr.user_id = auth.uid()
    )
  );


-- ============================================================================
-- 8. 执行后自查（整段跑完，把这四条单独选中执行）
-- ============================================================================
--
-- ① 表结构是否齐全
-- SELECT table_name, column_name, data_type, column_default
--   FROM information_schema.columns
--  WHERE table_schema = 'public'
--    AND table_name IN ('gold_recycle_orders','gold_recycle_items')
--  ORDER BY table_name, ordinal_position;
--
-- ② 提成系数是否正确（必须返回 1 和 2）
-- SELECT recycle_per_gram_gold, recycle_per_gram_other
--   FROM public.commission_settings WHERE id = 1;
--
-- ③ 台账视图按来源汇总（此时 recycle_order 应为 0 行）
-- SELECT source_type,
--        count(*)                  AS 明细行数,
--        round(sum(weight),3)      AS 总克重,
--        round(sum(amount),2)      AS 总金额,
--        round(sum(commission_amount),2) AS 总提成
--   FROM public.v_gold_recycle_summary
--  GROUP BY source_type;
--
-- ④ 订单里已有的回收料（验证视图有没有吃到历史数据）
-- SELECT count(DISTINCT o.id)                       AS 涉及订单数,
--        round(sum((t->>'weight')::numeric),3)      AS 回收克重合计
--   FROM public.orders o,
--        jsonb_array_elements(COALESCE(o.trade_in_details,'[]'::jsonb)) t
--  WHERE COALESCE(o.is_deleted,false) = false
--    AND COALESCE(o.status,'') NOT IN ('已取消','cancelled','已驳回','rejected','草稿','draft')
--    AND COALESCE(t->>'type','exchange') = 'recycle';
--
-- ⑤ 月度回收提成（有数据后看这个）
-- SELECT * FROM public.v_monthly_recycle_commissions
--  ORDER BY month DESC, commission_amount DESC LIMIT 20;
--
-- ⑥ 全店旧料回收总量（独立单 + 订单回收料，按月）
-- SELECT to_char(biz_date,'YYYY-MM') AS 月份,
--        round(sum(weight),3) AS 总克重,
--        round(sum(amount),2) AS 总金额
--   FROM public.v_gold_recycle_summary
--  GROUP BY 1 ORDER BY 1 DESC;