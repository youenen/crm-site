-- ============================================================
-- 修复：同一张订单被反复「退回 → 重新审核通过」时积分被多扣
-- 涉及订单：ORD2026121477832
--
-- 现场（points_history 实际记录）：
--   12-14 15:21  完成      +1617
--   12-16 06:43  退回      -1617   ← 正确
--   12-16 06:51  完成      +1435
--   12-16 06:52  退回      -1617   ← 错：这次只该扣 1435
--   12-16 06:53  完成      +1500
--   净额 = 1617-1617+1435-1617+1500 = 1318，但订单现在是「已完成」，
--   客户手里应是最近一次的 1500 → 少了 182 分（current_points 与
--   total_points_earned 都少 182）。
--
-- 根因：handle_order_state_change 回滚时这样取金额——
--   SELECT change_amount FROM points_history
--    WHERE related_order_id = NEW.id AND reason = '订单完成发积分'
--    ORDER BY created_at ASC LIMIT 1     ← 永远取最早那一笔
--   所以第二次退回扣的还是第一次的 1617，而不是最近一次的 1435。
--
-- 本文件做三件事：
--   第 1 段  只读体检（看清净额与应得）
--   第 2 段  替换触发器函数：改为「按净额扣回」
--   第 3 段  补齐这张单少掉的积分（幂等，重复执行不会重复补）
--   第 4 段  核对
--
-- 执行位置：Supabase → SQL Editor，按 1→2→3→4 顺序逐段执行
-- 执行人：超级管理员
-- ============================================================


-- ============================================================
-- 第 1 段：只读体检
-- ============================================================
select o.order_no, o.status, o.customer_id,
       coalesce((select sum(change_amount) from public.points_history p
                  where p.related_order_id = o.id
                    and (p.reason = '订单完成发积分'
                         or p.reason = '订单退回/取消扣回消费积分'
                         or p.reason like '%积分冲正%')), 0) as 发货净额,
       coalesce((select change_amount from public.points_history p
                  where p.related_order_id = o.id and p.reason = '订单完成发积分'
                  order by p.created_at desc limit 1), 0) as 最近一次发放,
       c.current_points as 客户当前积分,
       c.total_points_earned as 客户累计获得
  from public.orders o
  join public.customers c on c.id = o.customer_id
 where o.order_no = 'ORD2026121477832';

-- 期望：发货净额 1318、最近一次发放 1500、差额 182。


-- ============================================================
-- 第 2 段：替换触发器函数（只改回滚取数逻辑，其余原样）
-- ============================================================
create or replace function public.handle_order_state_change()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $function$
declare
  v_rate_piece numeric; v_rate_weight numeric;
  v_pts int := 0; v_piece_pts int := 0; v_weight_pts int := 0;
  v_piece_amt numeric := 0; v_weight_amt numeric := 0; v_total_sub numeric := 0;
  v_old_pts int := 0; v_deducted_pts int := 0; v_cur_pts int := 0;
begin
  if TG_OP = 'DELETE' then
    if OLD.status = '待审核' and coalesce(OLD.points_deducted, 0) > 0 then
      v_deducted_pts := coalesce(OLD.points_deducted, 0);
      update public.customers set current_points = coalesce(current_points, 0) + v_deducted_pts where id = OLD.customer_id;
      insert into public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      select OLD.customer_id, v_deducted_pts, coalesce(current_points, 0),
             '订单 [' || coalesce(OLD.order_no, OLD.id::text) || '] 删除订单退还抵扣积分', OLD.id, OLD.order_no
      from public.customers where id = OLD.customer_id;
    elsif OLD.status = '已完成' then
      -- 【改动】按净额扣回：历次发放 − 历次已扣回 + 历次冲正，
      -- 不再用 ORDER BY created_at ASC LIMIT 1 取最早那一笔
      select coalesce(sum(change_amount), 0) into v_old_pts
        from public.points_history
       where related_order_id = OLD.id
         and (reason = '订单完成发积分'
              or reason = '订单退回/取消扣回消费积分'
              or reason like '%积分冲正%');
      v_old_pts := greatest(coalesce(v_old_pts, 0), 0);
      update public.customers
         set current_points = greatest(0, coalesce(current_points, 0) - v_old_pts),
             total_points_earned = greatest(0, coalesce(total_points_earned, 0) - v_old_pts),
             total_spend = greatest(0, coalesce(total_spend, 0) - OLD.total_amount),
             order_count = greatest(0, coalesce(order_count, 0) - 1) where id = OLD.customer_id;
      if v_old_pts > 0 then
        insert into public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
        select OLD.customer_id, -v_old_pts, coalesce(current_points, 0),
               '订单 [' || coalesce(OLD.order_no, OLD.id::text) || '] 删除订单扣回消费积分', OLD.id, OLD.order_no
        from public.customers where id = OLD.customer_id;
      end if;
    end if;
    return null;
  end if;

  if NEW.status = '待审核' and (TG_OP = 'INSERT' or OLD.status in ('草稿', '已驳回')) then
    v_deducted_pts := coalesce(NEW.points_deducted, 0);
    if v_deducted_pts > 0 then
      update public.customers set current_points = coalesce(current_points, 0) - v_deducted_pts
        where id = NEW.customer_id and coalesce(current_points, 0) >= v_deducted_pts;
      if not found then
        select coalesce(current_points, 0) into v_cur_pts from public.customers where id = NEW.customer_id;
        raise exception '积分抵扣失败：订单 % 需抵扣 % 分，客户（ID=%）当前仅 % 分',
          coalesce(NEW.order_no, NEW.id::text), v_deducted_pts, NEW.customer_id, v_cur_pts;
      end if;
      insert into public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      select NEW.customer_id, -v_deducted_pts, coalesce(current_points, 0),
             '订单 [' || coalesce(NEW.order_no, NEW.id::text) || '] 提交审核冻结积分', NEW.id, NEW.order_no
      from public.customers where id = NEW.customer_id;
    end if;
  elsif NEW.status = '已完成' and (TG_OP = 'INSERT' or OLD.status is distinct from '已完成') then
    select value::numeric into v_rate_piece from public.system_settings where key = 'points_rate_piece';
    select value::numeric into v_rate_weight from public.system_settings where key = 'points_rate_weight';
    if v_rate_piece is null or v_rate_piece <= 0 then v_rate_piece := 1; end if;
    if v_rate_weight is null or v_rate_weight <= 0 then v_rate_weight := 0.5; end if;

    select
      coalesce(sum(case when pricing_mode = 'piece' then subtotal else 0 end), 0),
      coalesce(sum(case when pricing_mode = 'weight' then subtotal else 0 end), 0),
      coalesce(sum(subtotal), 0)
    into v_piece_amt, v_weight_amt, v_total_sub from public.order_items where order_id = NEW.id;

    if v_total_sub > 0 then
      v_piece_amt := greatest(coalesce(NEW.total_amount, 0), 0) * v_piece_amt / v_total_sub;
      v_weight_amt := greatest(coalesce(NEW.total_amount, 0), 0) * v_weight_amt / v_total_sub;
    else v_piece_amt := 0; v_weight_amt := 0; end if;

    v_piece_pts := cast(floor(v_piece_amt * v_rate_piece) as int);
    v_weight_pts := cast(floor(v_weight_amt * v_rate_weight) as int);
    v_pts := v_piece_pts + v_weight_pts;

    update public.customers
       set current_points = coalesce(current_points, 0) + v_pts,
           total_points_earned = coalesce(total_points_earned, 0) + v_pts,
           total_spend = coalesce(total_spend, 0) + greatest(coalesce(NEW.total_amount, 0), 0),
           order_count = coalesce(order_count, 0) + 1 where id = NEW.customer_id;

    if v_pts > 0 then
      insert into public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      select NEW.customer_id, v_pts, coalesce(current_points, 0),
             '订单完成发积分', NEW.id, NEW.order_no from public.customers where id = NEW.customer_id;
    end if;
  elsif NEW.status in ('已驳回', '已取消') and OLD.status not in ('已取消', '已驳回', '草稿') then
    v_deducted_pts := coalesce(OLD.points_deducted, 0);
    if v_deducted_pts > 0 then
      update public.customers set current_points = coalesce(current_points, 0) + v_deducted_pts where id = NEW.customer_id;
      insert into public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
      select NEW.customer_id, v_deducted_pts, coalesce(current_points, 0),
             '订单退回/取消退还抵扣积分', NEW.id, NEW.order_no
      from public.customers where id = NEW.customer_id;
    end if;
    if OLD.status = '已完成' then
      -- 【改动】同上：按净额扣回，不再取最早那一笔
      select coalesce(sum(change_amount), 0) into v_old_pts
        from public.points_history
       where related_order_id = NEW.id
         and (reason = '订单完成发积分'
              or reason = '订单退回/取消扣回消费积分'
              or reason like '%积分冲正%');
      v_old_pts := greatest(coalesce(v_old_pts, 0), 0);
      update public.customers
         set current_points = greatest(0, coalesce(current_points, 0) - v_old_pts),
             total_points_earned = greatest(0, coalesce(total_points_earned, 0) - v_old_pts),
             total_spend = greatest(0, coalesce(total_spend, 0) - OLD.total_amount),
             order_count = greatest(0, coalesce(order_count, 0) - 1) where id = NEW.customer_id;
      if v_old_pts > 0 then
        insert into public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
        select NEW.customer_id, -v_old_pts, coalesce(current_points, 0),
               '订单退回/取消扣回消费积分', NEW.id, NEW.order_no
        from public.customers where id = NEW.customer_id;
      end if;
    end if;
  end if;
  return null;
end; $function$;


-- ============================================================
-- 第 3 段：补齐这张单少掉的积分（幂等：算出差额才补，差 0 不动）
-- ============================================================
do $$
declare
  v_order_id bigint; v_status text; v_cust bigint;
  v_net numeric := 0; v_last numeric := 0; v_target numeric := 0; v_diff numeric := 0;
begin
  select id, status, customer_id into v_order_id, v_status, v_cust
    from public.orders where order_no = 'ORD2026121477832';

  if v_order_id is null then
    raise exception '找不到订单 ORD2026121477832';
  end if;

  select coalesce(sum(change_amount), 0) into v_net
    from public.points_history
   where related_order_id = v_order_id
     and (reason = '订单完成发积分'
          or reason = '订单退回/取消扣回消费积分'
          or reason like '%积分冲正%');

  select coalesce(change_amount, 0) into v_last
    from public.points_history
   where related_order_id = v_order_id and reason = '订单完成发积分'
   order by created_at desc limit 1;
  v_last := coalesce(v_last, 0);

  v_target := case when v_status = '已完成' then v_last else 0 end;
  v_diff := v_target - v_net;

  if v_diff = 0 then
    raise notice '无需调整：净额 % 已等于应得 %', v_net, v_target;
    return;
  end if;

  update public.customers
     set current_points = coalesce(current_points, 0) + v_diff,
         total_points_earned = coalesce(total_points_earned, 0) + v_diff
   where id = v_cust;

  insert into public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
  select v_cust, v_diff, coalesce(current_points, 0),
         '订单 [ORD2026121477832] 积分冲正：反复退回重复扣回补偿', v_order_id, 'ORD2026121477832'
    from public.customers where id = v_cust;

  raise notice '已补积分 % 分（净额 % → 应得 %）', v_diff, v_net, v_target;
end $$;


-- ============================================================
-- 第 4 段：核对
-- ============================================================
select o.order_no, o.status,
       coalesce((select sum(change_amount) from public.points_history p
                  where p.related_order_id = o.id
                    and (p.reason = '订单完成发积分'
                         or p.reason = '订单退回/取消扣回消费积分'
                         or p.reason like '%积分冲正%')), 0) as 发货净额,
       c.current_points as 客户当前积分,
       c.total_points_earned as 客户累计获得,
       c.total_spend as 累计消费,
       c.order_count as 订单数
  from public.orders o
  join public.customers c on c.id = o.customer_id
 where o.order_no = 'ORD2026121477832';

-- 期望：发货净额 = 1500（= 最近一次发放），客户当前积分比调整前多 182。

-- ============================================================
-- 说明
--   · 第 2 段只换函数体，触发器绑定不变，前端无需改动、无需发布。
--   · 修完后这张单无论再「退回 / 重新通过」多少次，扣回金额都会等于
--     该单实际发出的净额，不会再多扣。
--   · 如果之后仍要把它退回：执行完本文件后，跑 db/revert_order_ORD2026121477832_v3_20261216.sql
--     即可，这次会准确扣回 1500。
-- ============================================================
