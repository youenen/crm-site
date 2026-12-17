-- ============================================================
-- 修正：撤销上一次多补的 182 分（ORD2026121477832）
--
-- 上一次的判断错在哪：
--   points_history 的净额确实是 1318，看着像少发 182；但客户余额当时已经是 1500。
--   原因是 12-16 06:52 那次退回扣 1617 时，触发器用了
--       current_points = GREATEST(0, current_points - 1617)
--   余额只有 1435，扣到 0 就截断了，多出的 182 并没有真的从客户身上扣走，
--   只是流水上多写了一笔。所以「流水差 182」≠「客户少了 182」。
--   我按流水差额补了 182，导致客户余额变成 1682，比应得 1500 多 182。
--
-- 本次操作：把多补的 182 扣回，并写一条不计入「净额」的修正流水
--   （reason 里不带「积分冲正」字样，避免被触发器的净额计算算进去），
--   这样：余额 = 1500、发货净额 = 1500，两边对齐。
--
-- 执行：Supabase → SQL Editor，整段一次执行（幂等，重复跑只提示已修正过）
-- ============================================================

do $$
declare
  v_order_id bigint; v_cust bigint;
  v_fix numeric := 0;
begin
  select id, customer_id into v_order_id, v_cust
    from public.orders where order_no = 'ORD2026121477832';

  if v_order_id is null then
    raise exception '找不到订单 ORD2026121477832';
  end if;

  if exists (select 1 from public.points_history
              where related_order_id = v_order_id
                and reason like '%积分流水修正%') then
    raise notice '已经修正过，跳过（无重复扣减）';
    return;
  end if;

  select coalesce(sum(change_amount), 0) into v_fix
    from public.points_history
   where related_order_id = v_order_id and reason like '%积分冲正%';   -- 注意两头都要 %，reason 以「订单 [...]」开头

  if v_fix = 0 then
    raise notice '没有找到冲正记录，无需处理';
    return;
  end if;

  update public.customers
     set current_points = greatest(0, coalesce(current_points, 0) - v_fix),
         total_points_earned = greatest(0, coalesce(total_points_earned, 0) - v_fix)
   where id = v_cust;

  insert into public.points_history (customer_id, change_amount, balance_after, reason, related_order_id, related_order_no)
  select v_cust, -v_fix, coalesce(current_points, 0),
         '订单 [ORD2026121477832] 积分流水修正：撤销重复补偿', v_order_id, 'ORD2026121477832'
    from public.customers where id = v_cust;

  raise notice '已撤销补偿 % 分', v_fix;
end $$;


-- 核对
select o.order_no, o.status,
       coalesce((select sum(p.change_amount) from public.points_history p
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

-- 期望：发货净额 = 1500，客户当前积分 = 1500，累计获得 = 1500。
