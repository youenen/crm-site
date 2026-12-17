-- ============================================================
-- 作废订单 ORD20261103225710（重复单）—— 单语句版
--
-- 背景：这张单是「旧料兑换」没完工之前开的，旧料兑换完工后重新开了正式单，
--       所以它是重复单。台账 9-01 那行 ￥0 记的就是它。
--       它挂在系统里算了一次业绩（2,402.24）和一次提成（24.02），
--       导致 9 月业绩 252,390.47 比台账 249,975 多 2,415.47，
--       店长提成也多算了（系统 1,009.56 vs 财务实发 999.90）。
--
-- 口径：重复单不是客户退货 → 状态置「已取消」（脚本里已标注，要改成
--       '已驳回' 就改那一处）。两种状态都会被 handle_order_state_change
--       回滚积分 / total_spend / order_count。
--       但触发器只在 (待审核, 已驳回) 时删提成快照，走「已取消」不删，
--       所以第 ⑤ 步统一兜底删除。
--
-- 跑法：整段粘进 SQL Editor，一次执行完（只有一条语句，不会半路回滚）。
-- ============================================================

do $$
declare
  v_id       bigint;
  v_status   text;
  v_settled  boolean;
  v_cust     bigint;
  v_total    numeric;
  v_base     numeric;
  v_rule     numeric;
  v_comm     int;
  v_rec_cnt  int;
begin
  select id, status, coalesce(is_settled,false), customer_id,
         coalesce(total_amount,0)
    into v_id, v_status, v_settled, v_cust, v_total
    from public.orders
   where order_no = 'ORD20261103225710'
     and coalesce(is_deleted,false) = false;

  if v_id is null then
    raise exception '找不到订单 ORD20261103225710（不存在或已删除），已中止';
  end if;

  select coalesce(sum(item_amount),0), coalesce(sum(commission_amount),0)
    into v_base, v_rule
    from public.commission_items where order_id = v_id;

  select count(*) into v_rec_cnt
    from public.gold_recycle_orders
   where linked_order_id = v_id and coalesce(is_deleted,false) = false;

  raise notice '改前：状态=% / is_settled=% / 实收=% / 业绩=% / 提成=% / 挂着的回收单=%张',
    v_status, v_settled, v_total, v_base, v_rule, v_rec_cnt;

  -- ① 备份订单行（幂等；失败只提示，不阻断）
  begin
    execute 'create table if not exists public.bak_order_ORD20261103225710_20261216 (like public.orders)';
    execute $q$
      insert into public.bak_order_ORD20261103225710_20261216
      select o.* from public.orders o
       where o.order_no = 'ORD20261103225710'
         and not exists (select 1 from public.bak_order_ORD20261103225710_20261216)
    $q$;
    raise notice '订单备份完成';
  exception when others then
    raise notice '订单备份失败（不影响作废）：%', sqlerrm;
  end;

  -- ② 备份提成快照（commission_items 没有 id 列，用「备份表为空才插」判重）
  begin
    execute 'create table if not exists public.bak_commission_ORD20261103225710_20261216 (like public.commission_items)';
    execute $q$
      insert into public.bak_commission_ORD20261103225710_20261216
      select ci.* from public.commission_items ci
       where ci.order_no = 'ORD20261103225710'
         and not exists (select 1 from public.bak_commission_ORD20261103225710_20261216)
    $q$;
    raise notice '提成快照备份完成';
  exception when others then
    raise notice '提成快照备份失败（不影响作废）：%', sqlerrm;
  end;

  -- ③ 解除财务结算（否则 prevent_settled_order_update 会拒绝改状态）
  update public.orders
     set is_settled = false
   where order_no = 'ORD20261103225710'
     and coalesce(is_settled,false) = true;

  -- ④ 作废（触发器自动：扣回消费积分 / total_spend / order_count）
  if v_status in ('已完成','待审核') then
    update public.orders
       set status = '已取消'          -- ← 要按「退回」处理就改成 '已驳回'
     where order_no = 'ORD20261103225710'
       and status in ('已完成','待审核');
    raise notice '状态已作废：% → 已取消', v_status;
  else
    raise notice '状态已是「%」，跳过改状态（只清提成快照）', v_status;
  end if;

  -- ⑤ 清除本单提成快照（走「已取消」触发器不删，这里兜底）
  delete from public.commission_items where order_no = 'ORD20261103225710';
  get diagnostics v_comm = row_count;
  raise notice '提成快照已清除 % 行', v_comm;

  if v_rec_cnt > 0 then
    raise notice '注意：这张单还挂着 % 张旧料回收单（gold_recycle_orders.linked_order_id）。', v_rec_cnt;
    raise notice '它们仍会计入「回收提成」，如果也是重复单，跑下面第 3 段单独处理。';
  end if;

  raise notice '完成。请执行下面的核对查询确认结果。';
end $$;


-- ============================================================
-- 1. 核对（结果一定可见）
-- ============================================================
select '订单状态' as 检查项,
       o.status || ' / is_settled=' || coalesce(o.is_settled::text,'null')
       || ' / 实收 ' || coalesce(o.total_amount::text,'0') as 结果
  from public.orders o
 where o.order_no = 'ORD20261103225710'
union all
select '提成快照剩余行数',
       (select count(*)::text from public.commission_items where order_no = 'ORD20261103225710')
union all
select '客户数值（累计消费 / 单数 / 当前积分 / 累计获得）',
       c.total_spend || ' / ' || c.order_count || ' / ' || c.current_points || ' / ' || c.total_points_earned
  from public.customers c
 where c.id = (select customer_id from public.orders where order_no = 'ORD20261103225710')
union all
select '最近一条积分流水',
       coalesce((select change_amount::text || ' · ' || reason
                   from public.points_history
                  where related_order_no = 'ORD20261103225710'
                  order by created_at desc limit 1), '无');

-- 期望：状态=已取消、is_settled=false、快照剩余 0 行、
--       流水多一条「订单退回/取消扣回消费积分」负数记录。


-- ============================================================
-- 2. 按这单所在月份重算提成（月份从订单自身 order_date 取，不用手改）
-- ============================================================
select public.recalc_commission_month(
         date_trunc('month', o.order_date)::date,
         (date_trunc('month', o.order_date) + interval '1 month')::date,
         false) as 重算结果
  from public.orders o
 where o.order_no = 'ORD20261103225710';

-- 期望（9 月）：deleted/inserted 同为 47 或 46，比之前少 1 行。
-- 重算后回 BI 提成报表看：9 月业绩应从 252,390.47 降到 249,988.23，
-- 店长提成 1,009.56 → 999.95，与财务实发 999.90 只差 0.05（尾数）。


-- ============================================================
-- 3. 附加：查这张单挂着的旧料回收单（只查，不删）
-- ============================================================
select r.order_no as 回收单号, r.recycle_date as 日期, r.total_weight as 克重,
       r.total_amount as 回收款, r.pay_method as 付款方式,
       r.commission_amount as 回收提成, coalesce(r.is_deleted,false) as 已删除
  from public.gold_recycle_orders r
 where r.linked_order_id = (select id from public.orders where order_no = 'ORD20261103225710');

-- 如果查出来有记录且也是重复的，把它们软删除后再跑一次第 2 段重算：
-- update public.gold_recycle_orders set is_deleted = true
--  where linked_order_id = (select id from public.orders where order_no = 'ORD20261103225710');


-- ============================================================
-- 撤回（万一作废错了）
--   update public.orders set status = '已完成'
--    where order_no = 'ORD20261103225710' and status = '已取消';
--   注意：会重新发积分、重新累计消费、按当前费率重建提成快照。
-- ============================================================
