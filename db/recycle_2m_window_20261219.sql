-- ============================================================================
-- 旧料回收：店长也只能看近 2 个月（库层策略）
--
-- 背景：前端 app-recycle.js 一直按「店长/销售 = 近 2 个月，超管不限」筛数据，
--       但 ① 前端判定用的是 isAdmin()，而 ADMIN_ROLES = ['超级管理员','店长']，
--             店长实际拿到的是「不限」，注释与行为相反；
--          ② 库层压根没有时间策略（v_gold_recycle_summary 是普通视图，以所有者
--             权限运行，绕过 RLS），用 DevTools 或直接调 API 就能拉全量。
--
-- 本脚本做三件事（只收紧读，不动写权限）：
--   1. gold_recycle_orders 的 SELECT 策略：超管全读；店长/销售只看近 2 个月
--   2. gold_recycle_items 的 SELECT 策略：跟着订单走，同一口径
--   3. v_gold_recycle_summary 视图：把同样的时间闸写进视图，
--      堵住「视图绕过 RLS」这条路
--
-- 不受影响：
--   · 财务 / 行政 —— 库层本来就只有 4 条策略（pg_policies 实测），没有单独的
--     recycle_orders_select_finance；他们在回收页看的是 v_gold_recycle_summary，
--     视图里已把这两个角色放行，仍可看全部历史
--   · 写入 —— recycle_orders_write / recycle_items_write 一行未动
--   · 「谁的单」范围 —— 与原策略逐字一致：店长看全店，销售只看自己
--     （本次只在时间维度加闸，不碰人的范围）
--   · v_monthly_recycle_commissions —— 没有任何前端在用，不动
--
-- 执行位置：Supabase → SQL Editor → 整段粘贴运行（策略用 DROP + CREATE，可重复执行）
-- 前置：前端已部署（js/app-recycle.js 的 _rcAdminAll 改为 isSuperAdmin）
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 0. 先看现状（确认策略名与视图以所有者权限运行）
-- ---------------------------------------------------------------------------
select policyname, cmd, qual
from pg_policies
where schemaname = 'public'
  and tablename in ('gold_recycle_orders', 'gold_recycle_items')
order by tablename, policyname;


-- ---------------------------------------------------------------------------
-- 1. 回收单：超管全读；店长 / 销售 只看近 2 个月
--    注意：PostgreSQL 多条 SELECT 策略是 OR 关系，所以必须 DROP 掉旧策略再建，
--          留着旧的等于没改。
-- ---------------------------------------------------------------------------
drop policy if exists recycle_orders_select on public.gold_recycle_orders;
create policy recycle_orders_select on public.gold_recycle_orders
  for select to authenticated
  using (
    -- 超级管理员：全部
    exists (
      select 1 from public.staff_roles sr
      where sr.user_id = auth.uid() and sr.role = '超级管理员'
    )
    -- 其他角色：近 2 个月（滚动窗口，与前端 _rcWindowStart 一致），
    -- 且「谁的单」保持原策略口径：店长看全店，销售只看自己的
    or (
      recycle_date >= (current_date - interval '2 months')::date
      and (
        staff_user_id = auth.uid()
        or exists (
          select 1 from public.staff_roles sr
          where sr.user_id = auth.uid() and sr.role = '店长'
        )
      )
    )
  );


-- ---------------------------------------------------------------------------
-- 2. 明细表：跟着订单走，同一口径
-- ---------------------------------------------------------------------------
drop policy if exists recycle_items_select on public.gold_recycle_items;
create policy recycle_items_select on public.gold_recycle_items
  for select to authenticated
  using (
    exists (
      select 1 from public.gold_recycle_orders r
      where r.id = recycle_id
        and (
          exists (
            select 1 from public.staff_roles sr
            where sr.user_id = auth.uid() and sr.role = '超级管理员'
          )
          or (
            r.recycle_date >= (current_date - interval '2 months')::date
            and (
              r.staff_user_id = auth.uid()
              or exists (
                select 1 from public.staff_roles sr
                where sr.user_id = auth.uid() and sr.role = '店长'
              )
            )
          )
        )
    )
  );


-- ---------------------------------------------------------------------------
-- 3. 统一台账视图：加时间闸
--    视图是以所有者权限执行的，不加这段的话，店长走视图照样能看全部历史。
--    列与原来完全一致，只是多了 WHERE 条件。
--    超管 / 财务 / 行政 仍然全量。
-- ---------------------------------------------------------------------------
create or replace view public.v_gold_recycle_summary as
select
  r.id                          as source_id,
  'recycle_order'::text         as source_type,
  r.order_no                    as source_no,
  r.recycle_date                as biz_date,
  r.customer_id,
  coalesce(r.customer_name, c.name) as customer_name,
  r.staff_user_id,
  i.purity,
  i.weight,
  i.amount,
  i.commission_amount
from public.gold_recycle_orders r
join public.gold_recycle_items i on i.recycle_id = r.id
left join public.customers c on c.id = r.customer_id
where r.is_deleted = false
  and (
    exists (
      select 1 from public.staff_roles sr
      where sr.user_id = auth.uid() and sr.role in ('超级管理员', '财务', '行政')
    )
    or r.recycle_date >= (current_date - interval '2 months')::date
  )

union all

select
  o.id                          as source_id,
  'order'::text                 as source_type,
  o.order_no                    as source_no,
  o.order_date::date            as biz_date,
  o.customer_id,
  c.name                        as customer_name,
  o.staff_user_id,
  coalesce(t->>'purity', '未标注')       as purity,
  coalesce((t->>'weight')::numeric, 0)   as weight,
  coalesce((t->>'amount')::numeric, 0)   as amount,
  0::numeric                             as commission_amount
from public.orders o
left join public.customers c on c.id = o.customer_id
cross join lateral jsonb_array_elements(coalesce(o.trade_in_details, '[]'::jsonb)) t
where coalesce(o.is_deleted, false) = false
  and coalesce(o.status, '') not in ('已取消', 'cancelled', '已驳回', 'rejected', '草稿', 'draft')
  and coalesce(t->>'type', 'exchange') = 'recycle'
  and (
    exists (
      select 1 from public.staff_roles sr
      where sr.user_id = auth.uid() and sr.role in ('超级管理员', '财务', '行政')
    )
    or o.order_date::date >= (current_date - interval '2 months')::date
  );

comment on view public.v_gold_recycle_summary is
  '旧料回收统一台账：独立回收单 + 订单内回收料（type=recycle）；订单来源不计提成，只计克重与金额；已取消/已驳回/草稿订单不计入；非超管/财务/行政只看近 2 个月';


-- ---------------------------------------------------------------------------
-- 4. 验证（SQL Editor 以 postgres 身份运行会绕过 RLS，这里只能验证策略存在）
-- ---------------------------------------------------------------------------
select tablename, policyname, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('gold_recycle_orders', 'gold_recycle_items')
order by tablename, policyname;

-- 真正的验证要回前端：
--   ① 店长账号开「旧料回收」页 → 台账最早一条应在 2 个月内，起始日输入框被锁并提示「仅近 2 个月」
--   ② 超管账号 → 照常能翻到更早的记录
--   ③ 财务账号 → 统计卡照旧有数（走视图，视图放行财务），列表只有自己开的单
--      （这是改动前就这样的既有状态，本次没让情况变坏）
--   ④ 店长新建一张回收单（写权限没动），保存后仍能在列表里看到刚建的单


-- ---------------------------------------------------------------------------
-- 5. 回滚（万一要恢复成「店长看全店全部历史」）
--    把下面三段取消注释单独执行即可。
-- ---------------------------------------------------------------------------
-- drop policy if exists recycle_orders_select on public.gold_recycle_orders;
-- create policy recycle_orders_select on public.gold_recycle_orders
--   for select to authenticated
--   using (
--     staff_user_id = auth.uid()
--     or exists (select 1 from public.staff_roles sr
--                 where sr.user_id = auth.uid() and sr.role in ('超级管理员', '店长'))
--   );
-- （视图回滚：去掉第 3 段里的两个 and ( ... )，回到 gold_recycle_20261208.sql 第 179 行的原定义）


-- 备注：视图里的 auth.uid() 对 service_role / 无 JWT 调用返回 null，
--       那种情况下只会返回近 2 个月的数据。目前没有 edge 函数查这个视图
--       （只有 js/app-recycle.js 在用），所以不影响后台任务；
--       以后若有服务端脚本需要全量，直接查两张基表即可，不要查这个视图。
