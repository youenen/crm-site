-- =====================================================================
--  审计补丁脚本（复核修订版）  ·  2026-12-12
--  来源：外部审计给的「剩余修复脚本」，逐段核对后按当前库状态改写
--  改动摘要：
--    · 第 1/2 段：不再靠猜策略名，改为按 with_check 内容揪出放行策略再删
--    · 第 3/4 段：策略统一包 (select ...)，避免每行重复求值
--    · 第 4 段：加列存在性检查，缺列就跳过并提示，不再中断整份脚本
--    · 原第 5 段（重建 cust_select_policy）整段删除 —— 会破坏现有 customers_select
--    · 原第 6 段（改 search_path）删除 —— 已有更完整的 public, extensions, pg_temp
--    · 原第 7 段（认领锁字段）不启用 —— 与 trg_guard_customers_money 重叠
--  幂等，可整份重复执行
-- =====================================================================


-- =====================================================================
--  段 0：执行前核对（只读，跑完先看一眼）
-- =====================================================================

-- 0.1 这几张表当前有哪些策略
select tablename as 表名, policyname as 策略名, cmd as 命令,
       with_check as 写校验
from pg_policies
where schemaname = 'public'
  and tablename in ('audit_logs','points_history','customer_tags',
                    'aftersale_orders','after_sales_tickets','order_staff_commissions')
order by tablename, cmd, policyname;

-- 0.2 策略里要用到的列在不在（不在说明对应表的建表脚本还没跑）
select table_name as 表名, column_name as 列名, data_type as 类型
from information_schema.columns
where table_schema = 'public'
  and (   (table_name = 'audit_logs'              and column_name = 'operator_id')
       or (table_name = 'aftersale_orders'        and column_name in ('source_order_staff_id','created_by'))
       or (table_name = 'after_sales_tickets'     and column_name in ('created_by','assigned_to','customer_id'))
       or (table_name = 'order_staff_commissions' and column_name in ('staff_user_id','order_id')))
order by table_name, column_name;


-- =====================================================================
--  段 1：audit_logs —— 禁止任意员工伪造审计日志
--  原策略 with_check 为 true，等于谁都能写。
--  做法：把该表上所有 with_check 恒真的 INSERT 策略删掉，再建限制版。
--  前端 app-core.js:322 写入的 operator_id 就是 me.id（= auth.uid()），不受影响；
--  云函数走 service_role，天然绕过 RLS。
-- =====================================================================
do $$
declare r record;
begin
  for r in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'audit_logs' and cmd = 'INSERT'
      and coalesce(with_check, 'true') in ('true', '(true)')
  loop
    execute format('drop policy %I on public.audit_logs', r.policyname);
    raise notice 'audit_logs 已删除放行策略：%', r.policyname;
  end loop;
end $$;

drop policy if exists "audit_insert_self" on public.audit_logs;
create policy "audit_insert_self" on public.audit_logs
  for insert to authenticated
  with check (operator_id::text = (select auth.uid())::text);


-- =====================================================================
--  段 2：points_history —— 禁止给任意客户伪造积分流水
--  同样先按 with_check 揪出放行策略删掉，再建限制版。
--  保留原脚本提到的 admin_insert_points_history（如果存在，它是正确的）。
-- =====================================================================
do $$
declare r record;
begin
  for r in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'points_history' and cmd = 'INSERT'
      and coalesce(with_check, 'true') in ('true', '(true)')
  loop
    execute format('drop policy %I on public.points_history', r.policyname);
    raise notice 'points_history 已删除放行策略：%', r.policyname;
  end loop;
end $$;

drop policy if exists "points_insert_admin_or_owner" on public.points_history;
create policy "points_insert_admin_or_owner" on public.points_history
  for insert to authenticated
  with check (
    coalesce((select get_user_role()), '') in ('超级管理员', '店长')
    or customer_id in (select id from public.customers where owner_id = (select auth.uid()))
  );


-- =====================================================================
--  段 3：customer_tags —— 补 SELECT 策略
--  现状只有 INSERT / DELETE，RLS 开了却没有 SELECT 策略 = 默认拒绝，
--  客户档案里的标签一直是空的（app-customer.js:908）。
-- =====================================================================
drop policy if exists "customer_tags_select" on public.customer_tags;
create policy "customer_tags_select" on public.customer_tags
  for select to authenticated
  using (
    coalesce((select get_user_role()), '') in ('超级管理员', '店长', '财务')
    or customer_id in (select id from public.customers where owner_id = (select auth.uid()))
  );


-- =====================================================================
--  段 4：补齐三张「RLS 已开启但零策略」的表
--  零策略 = 默认拒绝，属于功能故障不是安全漏洞。
--  每段都先查列，缺列就跳过并提示，不会中断后面的语句。
-- =====================================================================

-- 4.1 aftersale_orders
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'aftersale_orders'
      and column_name = 'source_order_staff_id'
  ) then
    raise notice '跳过 aftersale_orders：缺列 source_order_staff_id，先跑 db/aftersale_source_staff_20261211.sql';
    return;
  end if;

  execute 'drop policy if exists "aftersale_orders_select" on public.aftersale_orders';
  execute $p$
    create policy "aftersale_orders_select" on public.aftersale_orders
      for select to authenticated
      using (
        coalesce((select get_user_role()), '') in ('超级管理员','店长','财务')
        or source_order_staff_id::text = (select auth.uid())::text
        or (source_order_staff_id is null and created_by::text = (select auth.uid())::text)
      )
  $p$;

  execute 'drop policy if exists "aftersale_orders_delete" on public.aftersale_orders';
  execute $p$
    create policy "aftersale_orders_delete" on public.aftersale_orders
      for delete to authenticated
      using (coalesce((select get_user_role()), '') in ('超级管理员','店长'))
  $p$;

  raise notice 'aftersale_orders 策略已建好';
end $$;

-- 4.2 after_sales_tickets
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'after_sales_tickets'
      and column_name = 'created_by'
  ) then
    raise notice '跳过 after_sales_tickets：缺列 created_by';
    return;
  end if;

  execute 'drop policy if exists "aftersale_tickets_select" on public.after_sales_tickets';
  execute $p$
    create policy "aftersale_tickets_select" on public.after_sales_tickets
      for select to authenticated
      using (
        coalesce((select get_user_role()), '') in ('超级管理员','店长','财务')
        or created_by::text = (select auth.uid())::text
        or assigned_to::text = (select auth.uid())::text
        or customer_id in (select id from public.customers where owner_id = (select auth.uid()))
      )
  $p$;

  execute 'drop policy if exists "aftersale_tickets_delete" on public.after_sales_tickets';
  execute $p$
    create policy "aftersale_tickets_delete" on public.after_sales_tickets
      for delete to authenticated
      using (
        coalesce((select get_user_role()), '') in ('超级管理员','店长')
        or created_by::text = (select auth.uid())::text
      )
  $p$;

  raise notice 'after_sales_tickets 策略已建好';
end $$;

-- 4.3 order_staff_commissions（只读，写入由云函数负责）
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'order_staff_commissions'
      and column_name = 'staff_user_id'
  ) then
    raise notice '跳过 order_staff_commissions：缺列 staff_user_id';
    return;
  end if;

  execute 'drop policy if exists "order_commissions_select" on public.order_staff_commissions';
  execute $p$
    create policy "order_commissions_select" on public.order_staff_commissions
      for select to authenticated
      using (
        coalesce((select get_user_role()), '') in ('超级管理员','店长','财务')
        or staff_user_id::text = (select auth.uid())::text
        or order_id in (select id from public.orders where staff_user_id = (select auth.uid()))
      )
  $p$;

  raise notice 'order_staff_commissions 策略已建好';
end $$;

-- 说明：operation_logs / sop_rules / customer_claim_logs 也是零策略表，
--      前端没直连，暂不开。要用时先确认字段再补最小只读策略。


-- =====================================================================
--  段 5（原脚本第 5 段）：已删除
--  原内容：drop cust_select_policy，重建 owner_id = auth.uid() OR 角色。
--  为什么不跑：
--    · cust_select_policy 今天已被 customers_select 取代并删除，DROP 是空操作
--    · 重建后与 customers_select 变成两条 OR，语义重复
--    · 新那条丢了 owner_id IS NULL（公海）和 last_visit_staff_id 两个分支
--  现有 customers_select 已涵盖全部分支，无需再动。
-- =====================================================================


-- =====================================================================
--  段 6（原脚本第 6 段）：不需要
--  现有 get_user_role() 的 search_path 已是 public, extensions, pg_temp，
--  比原脚本的 public 更完整。
-- =====================================================================


-- =====================================================================
--  段 7（原脚本第 7 段）：不启用
--  认领时锁姓名/手机号/积分/累计消费 —— 积分和累计消费已由
--  trg_guard_customers_money 拦住，姓名手机号允许认领时顺手改资料，
--  两套都开会互相干扰。
-- =====================================================================


-- =====================================================================
--  跑完自检：应该只剩下面这些策略，没有 with_check = true 的
-- =====================================================================
select tablename as 表名, policyname as 策略名, cmd as 命令,
       case when coalesce(with_check, '') in ('true', '(true)')
            then '⚠️ 仍然全放行' else 'ok' end as 状态
from pg_policies
where schemaname = 'public'
  and tablename in ('audit_logs','points_history','customer_tags',
                    'aftersale_orders','after_sales_tickets','order_staff_commissions')
order by tablename, cmd, policyname;