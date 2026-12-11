-- =====================================================================
--  客户表 RLS 补丁  ·  2026-12-12
--  前提：security_hardening_20261212.sql 第 5.4 段已生效
--        （customers_select 已建好，含管理角色/本人/接待/公海四支）
--  本文件收拾三处遗留：重复读策略、抢公海缺 WITH CHECK、写策略未一次性求值
--  幂等，可整份重复执行
-- =====================================================================


-- ---------------------------------------------------------------------
--  1. 删掉重复的读策略
--  customers_select 里已经有 "is_deleted = false and owner_id is null" 这一支，
--  "Allow authenticated read public pool" 与它完全重叠。
--  另：这条若原本还授给了 anon，删掉只会更安全 —— 客户护照走的是
--  SECURITY DEFINER 的 rpc，不依赖表策略。
-- ---------------------------------------------------------------------
drop policy if exists "Allow authenticated read public pool" on public.customers;


-- ---------------------------------------------------------------------
--  2. 重修「抢公海」
--  原策略只有 USING、没有 WITH CHECK。PostgreSQL 在 UPDATE 策略缺 WITH CHECK 时，
--  会用 USING 校验更新后的新行；公海客户一旦被认领，owner_id 就不再是 NULL，
--  新行过不了 "owner_id IS NULL"，抢单会直接失败。
--  这里显式补 WITH CHECK：认领之后归属必须是操作者自己。
-- ---------------------------------------------------------------------
drop policy if exists "Allow authenticated claim public pool" on public.customers;
drop policy if exists customers_claim_pool on public.customers;

create policy customers_claim_pool on public.customers
  for update to authenticated
  using (owner_id is null and is_deleted = false)
  with check (owner_id = (select auth.uid()));


-- ---------------------------------------------------------------------
--  3. 两条旧写策略改成一次性求值
--  原来 get_user_role() / auth.uid() 是裸调用，策略按行求值时就每行算一次，
--  staff_roles 被扫 1 亿次的根因就在这里。包一层子查询变成 InitPlan，
--  每次查询只算一次。判断逻辑一个字没动。
-- ---------------------------------------------------------------------
drop policy if exists update_customers on public.customers;
create policy update_customers on public.customers
  for update to authenticated
  using (
    coalesce((select get_user_role()), '') = '店长'
    or (coalesce((select get_user_role()), '') = '销售顾问'
        and owner_id = (select auth.uid()))
  );

drop policy if exists "超管全权管理客户" on public.customers;
create policy "超管全权管理客户" on public.customers
  for all to authenticated
  using (coalesce((select get_user_role()), '') = '超级管理员')
  with check (coalesce((select get_user_role()), '') = '超级管理员');


-- ---------------------------------------------------------------------
--  4. 核对（跑完看这张表）
--  SELECT 应该只剩 customers_select 一条；
--  抢公海那条的「写校验」应该是 owner_id = auth.uid()，不再是空
-- ---------------------------------------------------------------------
select policyname as 策略名, cmd as 命令,
       qual as 读条件, with_check as 写校验
from pg_policies
where schemaname = 'public' and tablename = 'customers'
order by cmd, policyname;