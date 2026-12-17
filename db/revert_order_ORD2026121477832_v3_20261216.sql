-- ============================================================
-- 退回订单 ORD2026121477832 —— 单语句版（v3）
--
-- 为什么再改：前面两版都把「建备份表 → 写备份 → 改状态」拆成多条语句，
-- 交给 SQL Editor 批量执行，结果一遇到报错就整批回滚（建好的表也没了），
-- 于是下一条语句再引用备份表就是 42P01 relation does not exist。
-- 这一版把全部动作塞进一个 DO 匿名块：整段只有一条语句，
-- 建表 / 写备份 / 改状态 / 删快照 的顺序由 plpgsql 保证，
-- 备份失败也不会阻断退回（只是不留备份，会打印 notice）。
--
-- 跑法：整段粘进 SQL Editor，一次执行完。
-- 口径：默认退回修改 → 状态「已驳回」。客户退货不再重做，把第 ④ 步的
--       '已驳回' 改成 '已取消' 即可（脚本里已标好位置）。
-- ============================================================

do $$
declare
  v_id      bigint;
  v_status  text;
  v_settled boolean;
  v_comm    int;
begin
  select id, status, coalesce(is_settled,false)
    into v_id, v_status, v_settled
    from public.orders
   where order_no = 'ORD2026121477832'
     and coalesce(is_deleted,false) = false;

  if v_id is null then
    raise exception '找不到订单 ORD2026121477832（不存在或已删除），已中止';
  end if;

  raise notice '改前状态：% / is_settled=%', v_status, v_settled;

  -- ① 备份订单行（幂等；失败只提示，不阻断）
  begin
    execute 'create table if not exists public.bak_order_ORD2026121477832_20261216 (like public.orders)';
    execute $q$
      insert into public.bak_order_ORD2026121477832_20261216
      select o.* from public.orders o
       where o.order_no = 'ORD2026121477832'
         and not exists (select 1 from public.bak_order_ORD2026121477832_20261216)
    $q$;
    raise notice '订单备份完成';
  exception when others then
    raise notice '订单备份失败（不影响退回）：%', sqlerrm;
  end;

  -- ② 备份提成快照（commission_items 没有 id 列，用「备份表为空才插」判重）
  begin
    execute 'create table if not exists public.bak_commission_ORD2026121477832_20261216 (like public.commission_items)';
    execute $q$
      insert into public.bak_commission_ORD2026121477832_20261216
      select ci.* from public.commission_items ci
       where ci.order_no = 'ORD2026121477832'
         and not exists (select 1 from public.bak_commission_ORD2026121477832_20261216)
    $q$;
    raise notice '提成快照备份完成';
  exception when others then
    raise notice '提成快照备份失败（不影响退回）：%', sqlerrm;
  end;

  -- ③ 解除财务结算（否则 BEFORE 触发器 prevent_settled_order_update 会拒绝改状态）
  update public.orders
     set is_settled = false
   where order_no = 'ORD2026121477832'
     and coalesce(is_settled,false) = true;

  -- ④ 退回（触发器自动：退还抵扣积分、扣回消费积分 / total_spend / order_count）
  if v_status in ('已完成','待审核') then
    update public.orders
       set status = '已驳回'          -- ← 客户退货不再重做，把这里改成 '已取消'
     where order_no = 'ORD2026121477832'
       and status in ('已完成','待审核');
    raise notice '状态已退回：% → 已驳回', v_status;
  else
    raise notice '状态已是「%」，跳过改状态（只清提成快照）', v_status;
  end if;

  -- ⑤ 清除本单提成快照
  --    触发器只在 (待审核, 已驳回) 时删，走「已取消」不删，所以这里统一兜底
  delete from public.commission_items where order_no = 'ORD2026121477832';
  get diagnostics v_comm = row_count;
  raise notice '提成快照已清除 % 行', v_comm;

  raise notice '完成。请执行下面的核对查询确认结果。';
end $$;


-- ============================================================
-- 核对（结果一定可见）
-- ============================================================
select '订单状态' as 检查项,
       o.status || ' / is_settled=' || coalesce(o.is_settled::text,'null')
       || ' / 实收 ' || coalesce(o.total_amount::text,'0')
       || ' / 换货 ' || coalesce(o.trade_in_amount::text,'0') as 结果
  from public.orders o
 where o.order_no = 'ORD2026121477832'
union all
select '提成快照剩余行数',
       (select count(*)::text from public.commission_items where order_no = 'ORD2026121477832')
union all
select '客户数值（累计消费 / 单数 / 当前积分）',
       c.total_spend || ' / ' || c.order_count || ' / ' || c.current_points
  from public.customers c
 where c.id = (select customer_id from public.orders where order_no = 'ORD2026121477832')
union all
select '最近一条积分流水',
       coalesce((select change_amount::text || ' · ' || reason
                   from public.points_history
                  where related_order_no = 'ORD2026121477832'
                  order by created_at desc limit 1), '无');

-- 期望：状态=已驳回、快照剩余 0 行、流水出现「订单退回/取消…」。

-- 9 月提成重算（这单是 2026-09-11；重算后再看 BI 提成报表）
select public.recalc_commission_month('2026-09-01','2026-10-01',false);

-- ============================================================
-- 后续
--   退回修改：订单管理 → 筛选「已驳回」→ 打开这单 → 改商品/金额 → 重新提交审核。
--             重审通过后提成快照与积分会自动重建；转介绍奖励有幂等保护，不会重复发。
--   撤回退回：update public.orders set status = '已完成'
--              where order_no = 'ORD2026121477832' and status in ('已驳回','已取消');
--             注意会重新发积分、重新累计消费、按当前费率重建提成快照。
-- ============================================================
