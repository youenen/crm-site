-- =====================================================================
--  客户表「钱相关列」写保护  ·  2026-12-12
--  问题：RLS 只管到行，管不到列。销售更新自己名下客户时，
--        current_points / total_spend 这两列可以随便改，
--        而积分能直接抵扣订单金额，等于可以凭空造钱。
--  做法：BEFORE UPDATE 触发器，这两列一旦变化，只有店长/超管/service_role 能过。
--  已核对前端写入路径：
--    · app-system.js:1099 积分调整弹窗 —— isAdmin() 已限制，店长/超管，放行
--    · total_spend 前端只读，订单完成由云函数回写，service_role，放行
--  幂等，可重复执行。回滚：drop trigger trg_guard_customers_money on public.customers;
-- =====================================================================

create or replace function public.guard_customers_money_cols()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claims   text;
  v_jwt_role text;
  v_my_role  text;
begin
  -- 绝大多数更新不碰这两列，先短路，开销可忽略
  if new.current_points is not distinct from old.current_points
     and new.total_spend  is not distinct from old.total_spend then
    return new;
  end if;

  -- SQL Editor / 迁移脚本
  if session_user in ('postgres', 'supabase_admin', 'supabase_storage_admin') then
    return new;
  end if;

  -- 云函数走 service_role（下单加积分、BI 回写、掉公海）天然可信
  v_claims := current_setting('request.jwt.claims', true);
  if v_claims is not null and length(v_claims) > 2 then
    v_jwt_role := v_claims::jsonb ->> 'role';
  end if;
  if v_jwt_role = 'service_role' then
    return new;
  end if;

  -- 店长 / 超管可以人工调整积分
  v_my_role := public.get_user_role();
  if v_my_role in ('超级管理员', '店长') then
    return new;
  end if;

  raise exception '积分和累计贡献只能由系统或店长调整，请联系店长操作';
end;
$$;

drop trigger if exists trg_guard_customers_money on public.customers;
create trigger trg_guard_customers_money
  before update on public.customers
  for each row execute function public.guard_customers_money_cols();


-- =====================================================================
--  自检
-- =====================================================================
select '客户表金额列触发器' as 检查项,
       case when count(*) = 1 then 'ok' else '⚠️ 触发器没建上' end as 结果
from pg_trigger
where tgname = 'trg_guard_customers_money' and not tgisinternal;

-- 核对：函数是否带 search_path（防 schema 劫持）
select p.proname as 函数名,
       coalesce(array_to_string(p.proconfig, ','), '(未设置)') as 配置
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'guard_customers_money_cols';


-- =====================================================================
--  验证方法（用普通销售账号在前端做，不要用 SQL 跑）
--  1. 销售登录 → 打开自己名下客户 → 用浏览器控制台执行：
--     await db.from('customers').update({current_points: 999999}).eq('id', 自己的客户id)
--     应该报：积分和累计贡献只能由系统或店长调整
--  2. 销售正常改客户备注 / 电话 / 生日 → 应该照常保存成功
--  3. 店长用积分调整弹窗加减分 → 应该照常成功
-- =====================================================================