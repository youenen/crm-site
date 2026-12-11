-- ============================================================
-- 特价审批：审批意见从 remark 中剥离，独立成字段
-- 日期：2026-12-09
-- 执行位置：Supabase → SQL Editor（整段执行）
--
-- 背景：原来店长审批特价单时，意见被拼进 orders.remark，
--       与订单备注、取消原因混在一个字段，无法查询统计。
-- 本脚本新增三个独立字段，并把历史 remark 里的意见回填过来。
-- ============================================================

-- 1) 新增字段（可重复执行）
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS special_approve_remark text,
  ADD COLUMN IF NOT EXISTS special_approved_by     uuid,
  ADD COLUMN IF NOT EXISTS special_approved_at     timestamptz;

COMMENT ON COLUMN public.orders.special_approve_remark IS '店长特价审批意见';
COMMENT ON COLUMN public.orders.special_approved_by     IS '特价审批人 user_id';
COMMENT ON COLUMN public.orders.special_approved_at     IS '特价审批时间';


-- 2) 历史数据回填：把 remark 里形如 【店长特价审批意见：xxx】 的内容抠出来
--    只处理还没回填过的行，可重复执行
UPDATE public.orders
SET special_approve_remark = substring(remark from '【店长特价审批意见：([^】]*)】')
WHERE special_approve_remark IS NULL
  AND remark LIKE '%【店长特价审批意见：%';


-- 2.5) 可选：把 remark 里残留的审批意见片段去掉，让订单备注回归纯备注
--      （需在 2) 回填成功后执行；不想改动历史备注原文，可整段跳过）
UPDATE public.orders
SET remark = nullif(trim(both ' |' from regexp_replace(remark, '\s*\|\s*【店长特价审批意见：[^】]*】', '', 'g')), '')
WHERE remark LIKE '%【店长特价审批意见：%';


-- 3) 校验：看回填了多少条
SELECT
  count(*) FILTER (WHERE is_special_audit IS TRUE)                      AS 特价单总数,
  count(*) FILTER (WHERE special_approve_remark IS NOT NULL)            AS 已回填审批意见,
  count(*) FILTER (WHERE is_special_audit IS TRUE AND special_approve_remark IS NULL) AS 特价单无意见
FROM public.orders;


-- 4) 让 PostgREST 重新读取表结构（新字段不加这行，前端会报 column does not exist）
NOTIFY pgrst, 'reload schema';