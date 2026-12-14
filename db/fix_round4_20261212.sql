-- =====================================================================
--  第 4 轮安全补丁  ·  2026-12-12
--  1) 客户金额列写保护补 BEFORE INSERT（原来只管 UPDATE，销售新建客户可凭空造积分）
--  2) 【可选】H5 护照令牌撤销机制 —— 默认注释，需你确认后再启用
--  幂等，可重复执行。
-- =====================================================================


-- ---------------------------------------------------------------------
--  1. 金额列 INSERT 写保护
-- ---------------------------------------------------------------------
-- 背景：guard_customers_money_cols 只挂在 BEFORE UPDATE，销售直连 insert 客户时
--       可以带上 current_points / total_spend 造分（积分能抵订单金额 = 凭空造钱）。
-- 已核对正常写入路径：
--   · 前端 saveCustomer（app-customer.js:405）新建客户不带金额列 → 放行
--   · CSV 导入（app-customer.js:643）带金额列但已限管理角色 → 放行
--   · Edge 建临时客户（service_role）金额默认为 0 → 放行
-- 规则：新客户金额列只要非 0，就必须是店长/超管/service_role。
CREATE OR REPLACE FUNCTION public.guard_customers_money_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
declare
  v_claims   text;
  v_jwt_role text;
  v_my_role  text;
begin
  -- 金额都是默认 0/NULL，直接放行（覆盖所有正常新建）
  if coalesce(new.current_points, 0) = 0 and coalesce(new.total_spend, 0) = 0 then
    return new;
  end if;

  if session_user in ('postgres', 'supabase_admin', 'supabase_storage_admin') then
    return new;
  end if;

  v_claims := current_setting('request.jwt.claims', true);
  if v_claims is not null and length(v_claims) > 2 then
    v_jwt_role := v_claims::jsonb ->> 'role';
  end if;
  if v_jwt_role = 'service_role' then
    return new;
  end if;

  v_my_role := public.get_user_role();
  if v_my_role in ('超级管理员', '店长') then
    return new;
  end if;

  raise exception '新建客户时不能自带积分或累计消费金额，请联系店长导入';
end;
$$;

drop trigger if exists trg_guard_customers_money_ins on public.customers;
create trigger trg_guard_customers_money_ins
  before insert on public.customers
  for each row execute function public.guard_customers_money_insert();


-- =====================================================================
--  自检（单条查询，SQL Editor 只显示最后一条 SELECT 的结果）
-- =====================================================================
select
  coalesce((select case when prosrc like '%coalesce(new.current_points, 0) = 0%' then 'ok' else '未生效' end
            from pg_proc where proname = 'guard_customers_money_insert'
              and pronamespace = 'public'::regnamespace), '未找到函数') as insert_guard,
  (select count(*) from pg_trigger
   where tgname = 'trg_guard_customers_money_ins' and not tgisinternal) as insert_trigger_count;


-- =====================================================================
--  2.【可选】H5 护照令牌撤销机制 —— 默认不执行
-- ---------------------------------------------------------------------
--  现状：令牌是 HMAC(customer_id|过期时间)，签发后无法作废，只能等自然过期。
--        前端已把签发天数从 30 天缩短为 7 天，暴露窗口已明显收窄。
--  说明：下面这套方案会给 customers 加一个版本号字段并纳入签名。
--        ⚠️ 启用后，所有已发出的旧链接会立刻失效，需重新生成二维码发给客户。
--  如确认要启用，去掉下面各段前面的 "-- " 注释后整段执行；不需要就保持注释。
-- ---------------------------------------------------------------------

-- alter table public.customers add column if not exists passport_ver integer not null default 0;

-- -- 撤销某客户的所有护照链接：版本号 +1，旧签名立即失效
-- create or replace function public.revoke_customer_passport(p_id bigint)
-- returns void language plpgsql security definer set search_path = public, pg_temp as $$
-- declare v_role text; v_ok boolean;
-- begin
--   if auth.uid() is null then raise exception '未登录'; end if;
--   select role into v_role from public.staff_roles
--     where user_id = auth.uid() and is_active is not false;
--   if v_role is null then raise exception '账号不可用'; end if;
--   select exists(select 1 from public.customers c
--     where c.id = p_id and c.is_deleted = false
--       and (c.owner_id = auth.uid() or v_role in ('超级管理员','店长'))) into v_ok;
--   if not v_ok then raise exception '无权操作该客户护照'; end if;
--   update public.customers set passport_ver = passport_ver + 1 where id = p_id;
-- end; $$;
-- revoke all on function public.revoke_customer_passport(bigint) from public, anon;
-- grant execute on function public.revoke_customer_passport(bigint) to authenticated;

-- -- 签发：把版本号拼进签名材料（需替换 security_hardening 里的同名函数）
-- -- 关键改动：v_ver := (select passport_ver from customers where id=p_id);
-- --          return v_exp || '.' || hmac_hex(p_id || '|' || v_exp || '|' || v_ver);
-- -- 验签 get_customer_passport 同步读取 passport_ver 并用同样三段材料比对。
-- -- 由于涉及两个函数体，建议直接让我生成完整替换版，避免手改出错。


-- =====================================================================
--  回归验证
--  1) 销售新建客户、不填积分 → 成功
--  2) 销售用控制台 insert customers(current_points=999999) → 应被拒绝
--  3) 店长导入带积分的客户 → 成功
--  4) 销售提交带积分抵扣的订单 → 成功（第 3 轮已验证）
-- =====================================================================
