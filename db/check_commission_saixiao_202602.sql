-- ============================================================================
-- 提成对账：赛晓 · 2026 年 2 月
--
-- 背景：他自己算「计价类 285」，系统给 278，差 7 元。
--       7 元 ≈ 1400 元 × 0.5%，正好是「计价 1% 被按金条 0.5% 计提」的差额。
--
-- 触发器 fn_orders_audit_commission_snapshot 的品类判定（决定用哪个费率）：
--   pricing_mode = 'piece' / 'price'               → 计件 piece
--   pricing_mode = 'gold'                          → 金条 gold
--   pricing_mode = 'weight' 且商品名含「金条/金豆」 → 金条 gold   ← 最容易被误判的一条
--   pricing_mode = 'weight' 其余                    → 计价 weight
--   pricing_mode = '计价(按克)' 且含金条/金豆        → 金条 gold
--   pricing_mode = '计件'                          → 计件 piece
--   其它                                           → other（0%）
-- 费率：weight = commission_settings.rate_by_weight %
--       gold   = commission_settings.rate_by_gold  %   （默认 0.5%，是计价的一半）
--
-- 注意：Supabase SQL Editor 只显示最后一个 select 的结果。
--       想单独看某一段，把那段单独选中执行（或挪到最后）。
-- ============================================================================


-- ---------------------------------------------------------------------------
-- ① 先确认人和费率：他到底算哪一岗、三轨费率各是多少
--    （若 role 不是「销售顾问」，就没有 commission_items 快照，
--      提成走店长/管理岗的另一套公式，下面 ②③ 会查不到行）
-- ---------------------------------------------------------------------------
select s.full_name as 姓名, s.role as 岗位, s.user_id,
       c.rate_by_weight as 计价费率pct,
       c.rate_by_piece  as 计件费率pct,
       c.rate_by_gold   as 金条费率pct
  from public.staff_roles s
  left join public.commission_settings c on c.id = 1
 where s.full_name ilike '%赛晓%';


-- ---------------------------------------------------------------------------
-- ② 汇总：三轨各多少、合计是否 = 278
--    「因0点5差出的钱」= 这些金条行如果按计价费率算会多出来的金额
-- ---------------------------------------------------------------------------
with me as (
  select user_id from public.staff_roles where full_name ilike '%赛晓%'
), cfg as (
  select rate_by_weight, rate_by_gold from public.commission_settings where id = 1
)
select case ci.category when 'weight' then '计价'
                        when 'piece'  then '计件'
                        when 'gold'   then '金条'
                        else '其他' end                as 口径,
       count(*)                                        as 行数,
       round(sum(ci.item_amount), 2)                   as 计提基数,
       round(avg(ci.commission_rate), 3)               as 费率pct,
       round(sum(ci.commission_amount), 2)             as 提成,
       round(sum(case when ci.category = 'gold'
                      then ci.item_amount * cfg.rate_by_weight / 100 - ci.commission_amount
                      else 0 end), 2)                  as 若按计价费率会多出的钱
  from public.commission_items ci
  cross join cfg
 where ci.staff_user_id in (select user_id from me)
   and ci.order_date >= date '2026-02-01'
   and ci.order_date <  date '2026-03-01'
 group by ci.category
 order by 口径;


-- ---------------------------------------------------------------------------
-- ③ 明细：逐单逐行，重点看「品类」和「若按计价」两列
--    差额不为 0 的行就是被按金条计的那几笔
-- ---------------------------------------------------------------------------
with me as (
  select user_id from public.staff_roles where full_name ilike '%赛晓%'
), cfg as (
  select rate_by_weight, rate_by_gold from public.commission_settings where id = 1
)
select ci.order_date                     as 下单日期,
       ci.order_no                       as 单号,
       ci.product_name                   as 商品,
       ci.category                       as 品类,
       ci.item_amount                    as 计提基数,
       ci.commission_rate                as 实际费率pct,
       ci.commission_amount              as 实提成,
       round(ci.item_amount * cfg.rate_by_weight / 100, 2)                          as 若按计价,
       round(ci.item_amount * cfg.rate_by_weight / 100 - ci.commission_amount, 2)   as 差额,
       (ci.item_amount * cfg.rate_by_weight / 100 - ci.commission_amount) <> 0       as 需核查
  from public.commission_items ci
  cross join cfg
 where ci.staff_user_id in (select user_id from me)
   and ci.order_date >= date '2026-02-01'
   and ci.order_date <  date '2026-03-01'
 order by ci.order_date, ci.order_no, ci.product_name;


-- ---------------------------------------------------------------------------
-- ④ 反向核对：这两类才是真错，看清是哪一种
--    A. 商品名带「金条/金豆」但当时没按金条计 → 可能少提或按计价多提了
--    B. 定价方式选了「金条」但商品不是投资金条 → 被按 0.5% 少提了（最可能）
-- ---------------------------------------------------------------------------
with me as (
  select user_id from public.staff_roles where full_name ilike '%赛晓%'
)
select o.order_no,
       o.order_date,
       oi.product_name,
       oi.pricing_mode,
       oi.subtotal,
       ci.category                         as 系统归类,
       ci.commission_rate                  as 费率pct,
       case when oi.pricing_mode = 'gold'
                 and coalesce(oi.product_name,'') not ilike '%金条%'
                 and coalesce(oi.product_name,'') not ilike '%金豆%'
            then 'B 定价方式选了金条但名字不像金条'
            when oi.pricing_mode <> 'gold'
                 and (coalesce(oi.product_name,'') ilike '%金条%' or coalesce(oi.product_name,'') ilike '%金豆%')
                 and ci.category <> 'gold'
            then 'A 名字像金条但没按金条计'
            else '' end                   as 疑点
  from public.orders o
  join public.order_items oi on oi.order_id = o.id
  left join public.commission_items ci on ci.order_id = o.id and ci.item_id = oi.id
                                     and ci.staff_user_id in (select user_id from me)
 where o.order_date >= date '2026-02-01'
   and o.order_date <  date '2026-03-01'
   and coalesce(o.is_deleted,false) = false
   and o.status = '已完成'
   and (oi.pricing_mode = 'gold'
        or oi.product_name ilike '%金条%'
        or oi.product_name ilike '%金豆%')
 order by o.order_date, o.order_no;


-- ---------------------------------------------------------------------------
-- ⑤ 逐单查穿：这两笔「足金金豆」到底有没有计提成、算给了谁
--    （④ 里 ORD2026121887774 的「系统归类」是 null，说明那单没有赛晓的快照行，
--      要么整单没生成快照，要么提成人是别人。这条一次看清楚）
-- ---------------------------------------------------------------------------
select o.order_no,
       o.order_date,
       o.status,
       o.is_deleted,
       o.is_settled                            as 已财务结算,
       o.original_amount                       as 原价,
       o.total_amount                          as 实收,
       o.trade_in_amount                       as 换货抵扣,
       jsonb_array_length(coalesce(o.commissions,'[]'::jsonb)) as 提成人头数,
       (select count(*) from public.commission_items ci where ci.order_id = o.id) as 提成行数,
       (select string_agg(coalesce(s2.full_name,'?') || '：' || ci.category
                          || ' ' || ci.item_amount || '×' || ci.commission_rate || '%＝' || ci.commission_amount,
                          ' | ')
          from public.commission_items ci
          left join public.staff_roles s2 on s2.user_id = ci.staff_user_id
         where ci.order_id = o.id)           as 提成明细
  from public.orders o
 where o.order_no in ('ORD2026121887774','ORD2026121902125')
 order by o.order_date;


-- ============================================================================
-- ⑥ 影响面：如果「金豆」改按计价 1%，全店到底差多少钱
--    （按 ④⑤ 的结论，所有名字带「金豆」的行都被归成了金条 0.5%。
--      这条按月汇总，看清楚是个例还是普遍口径，再决定要不要动规则）
-- ---------------------------------------------------------------------------
with cfg as (
  select rate_by_weight, rate_by_gold from public.commission_settings where id = 1
)
select to_char(ci.order_date, 'YYYY-MM')                        as 月份,
       count(*)                                                 as 金豆行数,
       count(distinct ci.order_id)                              as 涉及订单,
       round(sum(ci.item_amount), 2)                            as 计提基数合计,
       round(sum(ci.commission_amount), 2)                      as 系统实提成,
       round(sum(ci.item_amount * cfg.rate_by_weight / 100), 2) as 若按计价1pct,
       round(sum(ci.item_amount * (cfg.rate_by_weight - cfg.rate_by_gold) / 100), 2) as 少提合计
  from public.commission_items ci
  cross join cfg
 where ci.product_name ilike '%金豆%'
   and ci.order_date >= date '2025-03-01'
 group by 1
 order by 1 desc;


-- ============================================================================
-- 看完怎么判断 / 怎么修
--
-- 情况 1：③ 里那几行确实都是「投资金条 / 金豆」，品类 gold 没错
--         → 系统没算错，285 是他按计价 1% 手算的，金条本来就 0.5%。
--
-- 情况 2：④ 的「疑点」列出现 B —— 某件首饰开了「金条」定价方式
--         → 是录入时选错 pricing_mode，按 0.5% 少提了。
--         修法（两步，别直接改 commission_items）：
--           update public.order_items set pricing_mode = 'weight'
--            where id = <④ 里查出来的 oi.id>;
--           select public.recalc_commission_month(date '2026-02-01', date '2026-03-01', true);
--         （第三个参数 true = 连已财务结算的单一起重算，2 月的单多半已结算）
--
-- 情况 3：④ 的「疑点」列出现 A —— 名字带金条却按计价 1% 提了
--         → 是反向误差（提多了），同理改 product_name 或重算。
-- ============================================================================
