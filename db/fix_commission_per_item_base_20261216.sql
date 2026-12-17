-- ============================================================================
-- 提成「按商品行算业绩」修复 —— 换款只冲计价类，计件/金条不参与
-- 生成日期：2026-12-16
--
-- 【问题】ORD2026121491937（2026-09-08）
--   足金手链(串) 计件 8,640.00
--   足金戒指     计价 8,342.90
--   足金手镯     计价 40,114.15
--   原价合计 57,097.05；换货抵扣 24,870.00；旧料回收 36,474.00；实收 32,227.00
--
--   系统现在：把「原价 − 换货 = 32,227.05」按各行小计占比摊到三行，
--             计件那 8,640 也被摊掉一部分 → 业绩 4,876.67，提成 146.30
--   实际应该：计件类不参与换款，业绩就是 8,640 → 8,640 × 3% = 259.20
--             计价类 48,457.05 − 24,870 = 23,587.05 × 1% = 235.87
--             合计 495.07（≈495）
--
-- 【新口径】
--   1. 计件（piece）、金条（gold）、其他：业绩 = 该行小计，一分不扣
--   2. 计价（weight）：换货抵扣只在计价类内部按小计占比摊，
--      业绩 = 小计 / 计价小计合计 × GREATEST(计价小计合计 − 换货, 0)
--   3. 兜底：整单没有计价类却有换货 → 退回按全部商品小计占比摊（否则换货无处可扣，业绩会虚高）
--   4. 旧料回收、积分抵现、抹零/进位：仍然和上一版一样，都不进业绩
--
-- 【执行】Supabase → SQL Editor → 按顺序逐段运行
-- ============================================================================


-- ============================================================================
-- 第 1 步：建「按商品行拆业绩」函数
-- ============================================================================
create or replace function public.fn_order_commission_basis(
  p_order_id bigint,
  p_trade_in_amount numeric,
  p_trade_in_details jsonb
) returns table (o_item_id bigint, o_product_name text, o_cat text, o_subtotal numeric, o_item_amount numeric)
language sql stable as $fn$
  with ex as (
    select count(*) as n,
           coalesce(sum(case when coalesce(e->>'type', 'exchange') = 'recycle' then 0
                             else coalesce(nullif(e->>'amount', '')::numeric, 0) end), 0) as amt
      from jsonb_array_elements(
        case when jsonb_typeof(p_trade_in_details) = 'array' then p_trade_in_details else '[]'::jsonb end
      ) e
  ),
  it as (
    select oi.id, oi.product_name, coalesce(oi.subtotal, 0) as subtotal,
      case
        when oi.pricing_mode in ('piece', 'price') then 'piece'
        when oi.pricing_mode = 'gold' then 'gold'
        when oi.pricing_mode = 'weight'
             and (coalesce(oi.product_name,'') ilike '%金条%' or coalesce(oi.product_name,'') ilike '%金豆%') then 'gold'
        when oi.pricing_mode = 'weight' then 'weight'
        when oi.pricing_mode = '计价(按克)'
             then case when coalesce(oi.product_name,'') ilike '%金条%' or coalesce(oi.product_name,'') ilike '%金豆%'
                       then 'gold' else 'weight' end
        when oi.pricing_mode = '计件' then 'piece'
        when oi.pricing_mode = '金条' then 'gold'
        else 'other'
      end as cat
      from public.order_items oi
     where oi.order_id = p_order_id
  ),
  pool as (select coalesce(sum(subtotal), 0) as w_sum from it where cat = 'weight'),
  allp as (select coalesce(sum(subtotal), 0) as a_sum from it),
  xch  as (select case when ex.n > 0 then ex.amt else coalesce(p_trade_in_amount, 0) end as exch from ex)
  select it.id, it.product_name, it.cat, it.subtotal,
    case
      -- 计价类：换款只在计价池里扣
      when pool.w_sum > 0 and it.cat = 'weight' then
        round(it.subtotal / pool.w_sum * greatest(pool.w_sum - xch.exch, 0), 2)
      -- 整单没有计价类却有换货：退回按全部小计摊，别让换货凭空消失
      when pool.w_sum = 0 and allp.a_sum > 0 then
        round(it.subtotal / allp.a_sum * greatest(allp.a_sum - xch.exch, 0), 2)
      -- 计件 / 金条 / 其他：满额计入
      else it.subtotal
    end as item_amount
  from it
  cross join pool
  cross join allp
  cross join xch;
$fn$;

comment on function public.fn_order_commission_basis(bigint, numeric, jsonb) is
  '按商品行拆业绩：换款只冲计价类，计件/金条不参与；回收/积分/抹零不进业绩';


-- ============================================================================
-- 第 2 步：替换审核快照触发器（改为按行取业绩，费率顺带取两位小数）
-- ============================================================================
create or replace function public.fn_orders_audit_commission_snapshot()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $function$
declare cfg record;
begin
  select rate_by_weight/100 as rate_weight, rate_by_piece/100 as rate_piece, rate_by_gold/100 as rate_gold
  into cfg from commission_settings where id = 1;
  if cfg is null then raise warning 'commission_settings 缺少 id=1 的配置'; end if;

  if NEW.status = '已完成' and (TG_OP = 'INSERT' or OLD.status is distinct from '已完成') then
    delete from commission_items where order_id = NEW.id;
    insert into commission_items (order_id, order_no, order_date, item_id, product_name,
      item_amount, commission_rate, item_points_amount, commission_amount, category, staff_user_id)
    select NEW.id, NEW.order_no, NEW.order_date, b.o_item_id, b.o_product_name,
      round(b.o_item_amount * coalesce((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100, 2),
      round(case b.o_cat when 'weight' then cfg.rate_weight * 100
                         when 'piece'  then cfg.rate_piece  * 100
                         when 'gold'   then cfg.rate_gold   * 100
                         else 0 end, 2),
      0.00,
      round(b.o_item_amount * coalesce((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100
            * case b.o_cat when 'weight' then cfg.rate_weight
                           when 'piece'  then cfg.rate_piece
                           when 'gold'   then cfg.rate_gold
                           else 0 end, 2),
      b.o_cat, (p->>'staff_user_id')::uuid
    from jsonb_array_elements(NEW.commissions) p
    cross join lateral public.fn_order_commission_basis(NEW.id, NEW.trade_in_amount, NEW.trade_in_details) b;
  end if;
  if NEW.status in ('待审核','已驳回') and OLD.status = '已完成' then
    delete from commission_items where order_id = NEW.id;
  end if;
  return NEW;
end; $function$;


-- ============================================================================
-- 第 3 步：替换重算函数（同一口径）
-- ============================================================================
drop function if exists public.recalc_commission_month(date, date, boolean);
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
  select o.id, o.order_no, o.order_date, b.o_item_id, b.o_product_name,
    round(b.o_item_amount * coalesce((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100, 2),
    round(case b.o_cat when 'weight' then cfg.rw * 100
                       when 'piece'  then cfg.rp * 100
                       when 'gold'   then cfg.rg * 100
                       else 0 end, 2),
    0.00,
    round(b.o_item_amount * coalesce((p->>'percent')::numeric, (p->>'commission_rate')::numeric, 0) / 100
          * case b.o_cat when 'weight' then cfg.rw
                         when 'piece'  then cfg.rp
                         when 'gold'   then cfg.rg
                         else 0 end, 2),
    b.o_cat, (p->>'staff_user_id')::uuid
  from orders o
  cross join lateral jsonb_array_elements(coalesce(o.commissions, '[]'::jsonb)) p
  cross join lateral public.fn_order_commission_basis(o.id, o.trade_in_amount, o.trade_in_details) b
  where o.order_date >= p_from and o.order_date < p_to
    and o.status = '已完成' and coalesce(o.is_deleted,false) = false
    and (p_include_settled or coalesce(o.is_settled,false) = false);
  get diagnostics v_ins = row_count;

  return jsonb_build_object('from', p_from, 'to', p_to, 'include_settled', p_include_settled,
    'deleted', v_del, 'inserted', v_ins, 'skipped_settled', case when p_include_settled then 0 else v_skip end);
end; $$;

comment on function public.recalc_commission_month(date, date, boolean) is
  '按当前 commission_settings + 换款只冲计价类的新口径重算 [p_from, p_to) 的 commission_items；默认跳过已财务结算订单';


-- ============================================================================
-- 第 4 步：重算并核对
-- ============================================================================
-- select public.recalc_commission_month(date '2026-01-01', date '2027-01-01');

-- select ci.order_no, ci.product_name, ci.category, ci.item_amount as 业绩,
--        ci.commission_rate as 费率, ci.commission_amount as 提成
--   from public.commission_items ci
--  where ci.order_no = 'ORD2026121491937'
--  order by ci.commission_amount desc;
