-- ============================================================================
-- 提成「业绩基数」口径修复 —— 旧料回收 / 抹零 不再冲减业绩
-- 生成日期：2026-12-16
--
-- 【问题】ORD202610110001
--   商品原价 9,230.06
--   换货抵扣 -4,547.17
--   旧料回收   112.85（公司收购客户旧金，另一门业务收入）
--   向上进位   +0.96
--   实收       4,571.00
--   系统提成：4,571.00 × 1% = 45.71   ← 现在的结果
--   业务口径：9,230.06 − 4,547.17 = 4,682.89 × 1% ≈ 46.83   ← 应该是这个
--
-- 【原因】
--   触发器 fn_orders_audit_commission_snapshot 直接把「实收 total_amount」当业绩基数。
--   而实收里已经扣掉了两样不该扣的东西：
--     ① 旧料回收款：回收是公司收购，钱是公司拿出去的收购款，不是商品打折，
--        不冲减销售业绩（回收本身另有回收提成，见旧料回收模块）。
--     ② 抹零 / 进位：差几毛钱的凑整，与业务员业绩无关。
--
-- 【新口径】
--   业绩基数 = 原价 original_amount − 换货抵扣（trade_in_details 里 type≠recycle 的金额合计）
--   · 老单 trade_in_details 为空 → 整笔 trade_in_amount 当换货抵扣（历史单只有换货）
--   · 连 original_amount 都没有的极老单 → 退回旧的「实收 + 积分抵现」
--   · 积分抵现仍不加不减（积分是客户自有资产，不算降价）
--   · 结果不小于 0（负数单不倒扣）
--
-- 【执行】Supabase → SQL Editor → 整段运行（可重复执行，幂等）
--   第 1 步：看影响范围（只读）
--   第 2 步：建函数（fn_commission_base / 触发器 / 重算函数）
--   第 3 步：回填历史单（默认跳过已财务结算的单）
-- ============================================================================


-- ============================================================================
-- 第 1 步：先看影响范围（只读，不改任何数据）
-- ============================================================================
-- 1.1 所有「有旧料回收」的已完成订单：新旧业绩基数对比 + 提成差额预估
-- with ci as (
--   select order_id, sum(commission_amount) as old_commission
--     from public.commission_items group by order_id
-- ),
-- calc as (
--   select o.id, o.order_no, o.order_date, o.is_settled,
--          coalesce(o.original_amount, 0) as 原价,
--          coalesce((select sum(case when coalesce(e->>'type','exchange') = 'recycle' then 0
--                                    else coalesce(nullif(e->>'amount','')::numeric, 0) end)
--                      from jsonb_array_elements(case when jsonb_typeof(o.trade_in_details) = 'array'
--                                                     then o.trade_in_details else '[]'::jsonb end) e), 0) as 换货抵扣,
--          coalesce((select sum(case when coalesce(e->>'type','exchange') = 'recycle'
--                                    then coalesce(nullif(e->>'amount','')::numeric, 0) else 0 end)
--                      from jsonb_array_elements(case when jsonb_typeof(o.trade_in_details) = 'array'
--                                                     then o.trade_in_details else '[]'::jsonb end) e), 0) as 回收,
--          o.total_amount as 实收,
--          greatest(coalesce(o.total_amount,0) + coalesce(o.points_discount_amount,0), 0) as 旧基数,
--          public.fn_commission_base(o.original_amount, o.total_amount, o.points_discount_amount,
--                                   o.trade_in_amount, o.trade_in_details) as 新基数
--     from public.orders o
--    where o.status = '已完成' and coalesce(o.is_deleted,false) = false
-- )
-- select c.order_no, c.order_date, c.is_settled as 已结算,
--        c.原价, c.换货抵扣, c.回收, c.实收, c.旧基数, c.新基数,
--        (c.新基数 - c.旧基数) as 基数差,
--        round(coalesce(ci.old_commission,0), 2) as 旧提成,
--        round(coalesce(ci.old_commission,0) * c.新基数 / nullif(c.旧基数,0), 2) as 新提成预估
--   from calc c left join ci on ci.order_id = c.id
--  where abs(c.新基数 - c.旧基数) > 0.005
--  order by c.order_date desc;
-- （这条查询依赖第 2 步建的 fn_commission_base，先跑第 2 步再回来跑它）


-- ============================================================================
-- 第 2 步：建函数
-- ============================================================================

-- 2.1 业绩基数计算（唯一口径，触发器和重算函数都调它）
create or replace function public.fn_commission_base(
  p_original          numeric,
  p_total             numeric,
  p_points_discount   numeric,
  p_trade_in_amount   numeric,
  p_trade_in_details  jsonb
) returns numeric language sql immutable as $fn$
  with d as (
    select count(*) as n,
           sum(case when coalesce(e->>'type', 'exchange') = 'recycle' then 0
                    else coalesce(nullif(e->>'amount', '')::numeric, 0) end) as exchange_amt
      from jsonb_array_elements(
        case when jsonb_typeof(p_trade_in_details) = 'array' then p_trade_in_details
             else '[]'::jsonb end
      ) e
  )
  select greatest(round(
    case
      when coalesce(p_original, 0) > 0 then
        p_original - (case when d.n > 0 then coalesce(d.exchange_amt, 0)
                           else coalesce(p_trade_in_amount, 0) end)
      else  -- 极老单：没有原价，只能退回「实收 + 积分抵现」
        coalesce(p_total, 0) + coalesce(p_points_discount, 0)
    end, 2), 0)
  from d;
$fn$;

comment on function public.fn_commission_base(numeric, numeric, numeric, numeric, jsonb) is
  '提成业绩基数 = 原价 - 换货抵扣；旧料回收、积分抵现、抹零进位都不参与';

-- 2.2 审核通过时的提成快照触发器（只改 base 一行，其余逻辑与原来完全一致）
create or replace function public.fn_orders_audit_commission_snapshot()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $function$
declare cfg record; base numeric;
begin
  select rate_by_weight/100 as rate_weight, rate_by_piece/100 as rate_piece, rate_by_gold/100 as rate_gold
  into cfg from commission_settings where id = 1;
  if cfg is null then raise warning 'commission_settings 缺少 id=1 的配置'; end if;

  -- 旧：base := greatest(coalesce(NEW.total_amount,0) + coalesce(NEW.points_discount_amount,0), 0);
  base := public.fn_commission_base(NEW.original_amount, NEW.total_amount,
                                    NEW.points_discount_amount, NEW.trade_in_amount, NEW.trade_in_details);

  if NEW.status = '已完成' and (TG_OP = 'INSERT' or OLD.status is distinct from '已完成') then
    delete from commission_items where order_id = NEW.id;
    insert into commission_items (order_id, order_no, order_date, item_id, product_name,
      item_amount, commission_rate, item_points_amount, commission_amount, category, staff_user_id)
    select NEW.id, NEW.order_no, NEW.order_date, oi.id, oi.product_name,
      round(oi.subtotal / nullif(oi.sum_subtotal, 0) * base
            * coalesce((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100, 2),
      case oi.cat when 'weight' then cfg.rate_weight * 100 when 'piece' then cfg.rate_piece * 100 when 'gold' then cfg.rate_gold * 100 else 0 end,
      0.00,
      round(oi.subtotal / nullif(oi.sum_subtotal, 0) * base
            * coalesce((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100
            * case oi.cat when 'weight' then cfg.rate_weight when 'piece' then cfg.rate_piece when 'gold' then cfg.rate_gold else 0 end, 2),
      oi.cat, (p->>'staff_user_id')::uuid
    from jsonb_array_elements(NEW.commissions) p
    cross join (
      select oi2.*, sum(oi2.subtotal) over () as sum_subtotal,
      case
        when oi2.pricing_mode = 'piece' or oi2.pricing_mode = 'price' then 'piece'
        when oi2.pricing_mode = 'gold' then 'gold'
        when oi2.pricing_mode = 'weight' and (coalesce(oi2.product_name,'') ilike '%金条%' or coalesce(oi2.product_name,'') ilike '%金豆%') then 'gold'
        when oi2.pricing_mode = 'weight' then 'weight'
        when oi2.pricing_mode = '计价(按克)' then case when coalesce(oi2.product_name,'') ilike '%金条%' or coalesce(oi2.product_name,'') ilike '%金豆%' then 'gold' else 'weight' end
        when oi2.pricing_mode = '计件' then 'piece'
        when oi2.pricing_mode = '金条' then 'gold'
        else 'other' end as cat
      from order_items oi2 where oi2.order_id = NEW.id
    ) oi;
  end if;
  if NEW.status in ('待审核','已驳回') and OLD.status = '已完成' then
    delete from commission_items where order_id = NEW.id;
  end if;
  return NEW;
end; $function$;

-- 2.3 重算函数（口径同上；新增 p_include_settled，默认不动已财务结算的单）
drop function if exists public.recalc_commission_month(date, date);

create or replace function public.recalc_commission_month(
  p_from date, p_to date, p_include_settled boolean default false
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  cfg record; v_del int := 0; v_ins int := 0; v_skip int := 0;
begin
  select rate_by_weight/100 as rw, rate_by_piece/100 as rp, rate_by_gold/100 as rg
    into cfg from commission_settings where id = 1;
  if cfg is null then raise exception 'commission_settings 缺少 id=1 的配置'; end if;

  select count(*) into v_skip
    from orders
   where order_date >= p_from and order_date < p_to
     and status = '已完成' and coalesce(is_deleted,false) = false
     and coalesce(is_settled,false) = true;

  delete from commission_items ci
   using orders o
   where ci.order_id = o.id
     and o.order_date >= p_from and o.order_date < p_to
     and o.status = '已完成' and coalesce(o.is_deleted,false) = false
     and (p_include_settled or coalesce(o.is_settled,false) = false);
  get diagnostics v_del = row_count;

  insert into commission_items (order_id, order_no, order_date, item_id, product_name,
    item_amount, commission_rate, item_points_amount, commission_amount, category, staff_user_id)
  select o.id, o.order_no, o.order_date, oi.id, oi.product_name,
    round(oi.subtotal / nullif(oi.sum_subtotal, 0)
          * public.fn_commission_base(o.original_amount, o.total_amount, o.points_discount_amount,
                                      o.trade_in_amount, o.trade_in_details)
          * coalesce((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100, 2),
    case oi.cat when 'weight' then cfg.rw * 100 when 'piece' then cfg.rp * 100 when 'gold' then cfg.rg * 100 else 0 end,
    0.00,
    round(oi.subtotal / nullif(oi.sum_subtotal, 0)
          * public.fn_commission_base(o.original_amount, o.total_amount, o.points_discount_amount,
                                      o.trade_in_amount, o.trade_in_details)
          * coalesce((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100
          * case oi.cat when 'weight' then cfg.rw when 'piece' then cfg.rp when 'gold' then cfg.rg else 0 end, 2),
    oi.cat, (p->>'staff_user_id')::uuid
  from orders o
  cross join lateral jsonb_array_elements(coalesce(o.commissions, '[]'::jsonb)) p
  cross join lateral (
    select oi2.*, sum(oi2.subtotal) over () as sum_subtotal,
      case
        when oi2.pricing_mode in ('piece','price') then 'piece'
        when oi2.pricing_mode = 'gold' then 'gold'
        when oi2.pricing_mode = 'weight'
             and (coalesce(oi2.product_name,'') ilike '%金条%' or coalesce(oi2.product_name,'') ilike '%金豆%') then 'gold'
        when oi2.pricing_mode = 'weight' then 'weight'
        when oi2.pricing_mode = '计价(按克)'
             then case when coalesce(oi2.product_name,'') ilike '%金条%' or coalesce(oi2.product_name,'') ilike '%金豆%' then 'gold' else 'weight' end
        when oi2.pricing_mode = '计件' then 'piece'
        when oi2.pricing_mode = '金条' then 'gold'
        else 'other' end as cat
    from order_items oi2 where oi2.order_id = o.id
  ) oi
  where o.order_date >= p_from and o.order_date < p_to
    and o.status = '已完成' and coalesce(o.is_deleted,false) = false
    and (p_include_settled or coalesce(o.is_settled,false) = false);
  get diagnostics v_ins = row_count;

  return jsonb_build_object('from', p_from, 'to', p_to, 'include_settled', p_include_settled,
    'deleted', v_del, 'inserted', v_ins, 'skipped_settled', case when p_include_settled then 0 else v_skip end);
end; $$;

comment on function public.recalc_commission_month(date, date, boolean) is
  '按当前 commission_settings 与新业绩基数口径重算 [p_from, p_to) 的 commission_items；默认跳过已财务结算订单';


-- ============================================================================
-- 第 3 步：回填历史单（跑之前先跑第 1 步的只读查询，看清影响面）
-- ============================================================================
-- ⚠️ 不要用「把已完成单改回待审核再改回已完成」的办法来触发重算！
--    handle_order_state_change 在 待审核 → 已完成 时会再发一次积分、再加一次
--    total_spend / order_count、满足条件还会再发一次转介绍奖励 —— 会重复计账。
--    正确做法只有下面这个：recalc_commission_month 只动 commission_items，
--    完全不碰订单状态和客户积分。
--
-- ⚠️ 重算用的是「当前」提成系数。如果年中调过费率，整年重算会把历史月份
--    按现在的费率改写，所以建议按月跑、跑完核对，不要一把梭整年。

-- 3.1 只修这一单所在的月份（ORD202610110001 是 2026-10-11 的单）
-- select public.recalc_commission_month(date '2026-10-01', date '2026-11-01');

-- 3.2 若返回里 skipped_settled > 0：说明这个月有已财务结算的单被跳过了。
--     如果被跳过的正好是要修的那张，才传第三个参数 true（会改动已封账工资，谨慎）：
-- select public.recalc_commission_month(date '2026-10-01', date '2026-11-01', true);

-- 3.3 整年回填（未结算的单）
-- select public.recalc_commission_month(date '2026-01-01', date '2027-01-01');


-- ============================================================================
-- 第 4 步：核对
-- ============================================================================
-- 4.1 这一单的提成明细（期望：王赛晓 合计约 46.83，业绩基数 4,682.89）
select ci.order_no, sr.full_name as 顾问, ci.product_name as 商品,
       ci.item_amount as 业绩, ci.commission_rate as 费率, ci.commission_amount as 提成
  from public.commission_items ci
  left join public.staff_roles sr on sr.user_id = ci.staff_user_id
 where ci.order_no = 'ORD202610110001'
 order by ci.commission_amount desc;

-- 4.2 这一单的基数三件套（原价 / 换货抵扣 / 业绩基数）
select order_no, original_amount as 原价, total_amount as 实收,
       public.fn_commission_base(original_amount, total_amount, points_discount_amount,
                                 trade_in_amount, trade_in_details) as 业绩基数
  from public.orders where order_no = 'ORD202610110001';
