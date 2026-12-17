-- ============================================================
-- 跟进记录统一写入函数：解决「最近接待的销售不能保存跟进」
--
-- 背景：客户归属是 A，最近接待是 B。B 在店里接待了客户，
--       点保存跟进时前端做两件事：
--         ① insert followups（记跟进）
--         ② update customers 的 last_visit_staff_id / last_visit
--       ② 会被 customers 的 UPDATE 策略挡住（只允许归属人/管理层），
--       甚至 ① 也可能被 followups 的 insert 策略挡住（只允许本人名下客户）。
--       结果是 B 保存不了，或者保存了但「最近接待」没变。
--
-- 做法：用 security definer 函数把两步合成一次原子操作，
--       权限在函数内部按业务规则判断，不再依赖 RLS 多表拼接：
--         允许写入的人 = 管理层 / 客户归属人 / 当前最近接待人 / 公海客户（任何人）
--       函数只更新 last_visit_staff_id 和 last_visit 两个字段，
--       不会让非归属人有机会改手机号、积分、归属等敏感字段（不会提权）。
--
-- 执行位置：Supabase → SQL Editor → 整段执行（可重复执行）
-- ============================================================

create or replace function public.fn_save_followup(
  p_customer_id   bigint,
  p_visit_date    date,
  p_type          text,
  p_content       text    default null,
  p_demand        text    default null,
  p_expect_budget numeric default null,
  p_next_plan     text    default null,
  p_remind_date   date    default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_role   text := '';
  v_owner  text;
  v_recent text;
  v_name   text;
  v_date   date := coalesce(p_visit_date, (now() at time zone 'Asia/Shanghai')::date);
  v_id     bigint;
begin
  if v_uid is null then
    raise exception '未登录，请重新登录后再保存';
  end if;

  select coalesce(owner_id::text, ''), coalesce(last_visit_staff_id::text, ''), name
    into v_owner, v_recent, v_name
    from public.customers
   where id = p_customer_id;

  if not found then
    raise exception '客户不存在（id=%）', p_customer_id;
  end if;

  select coalesce(role, '') into v_role
    from public.staff_roles
   where user_id = v_uid and coalesce(is_active, true)
   limit 1;

  -- 权限判定：管理层全开；归属人、最近接待人可写；公海客户任何人都能接待
  if not (
       v_role in ('超级管理员', '店长')
       or v_owner = v_uid::text
       or v_recent = v_uid::text
       or v_owner = ''
     ) then
    raise exception '你没有【%】的跟进权限（归属人不是你，也不是你最近接待）。如需跟进，请让店长在驾驶舱指派给你。', coalesce(v_name, '该客户');
  end if;

  insert into public.followups
    (customer_id, created_by, created_at, visit_date, type, demand, expect_budget, content, next_plan, remind_date)
  values
    (p_customer_id, v_uid, now(), v_date, p_type, p_demand, p_expect_budget, p_content, p_next_plan, p_remind_date)
  returning id into v_id;

  -- 只动这两个字段：谁接待、哪一天。别的列一概不碰
  update public.customers
     set last_visit_staff_id = v_uid,
         last_visit = v_date
   where id = p_customer_id;

  return jsonb_build_object(
    'followup_id', v_id,
    'customer_id', p_customer_id,
    'visit_date',  v_date,
    'role',        v_role,
    'is_owner',    (v_owner = v_uid::text),
    'is_recent',   (v_recent = v_uid::text)
  );
end $$;

comment on function public.fn_save_followup(bigint, date, text, text, text, numeric, text, date)
  is '写跟进记录 + 更新最近接待（归属人/最近接待人/管理层可写，公海任何人可写）';

revoke all on function public.fn_save_followup(bigint, date, text, text, text, numeric, text, date) from public;
grant execute on function public.fn_save_followup(bigint, date, text, text, text, numeric, text, date) to authenticated;

-- ============================================================
-- 执行后自检
--
-- ⚠️ 注意：不要在 SQL Editor 里直接调用这个函数测。
--    SQL Editor 跑的是 postgres 连接，auth.uid() 为 null，
--    函数一定会抛「未登录，请重新登录后再保存」，那是正常的，不代表没建好。
--
-- 正确验证方式（二选一）：
--   A. 应用里测：用石菊红登录 → 打开王流芳名下客户 → 记一条跟进
--   B. SQL Editor 里模拟某个员工调用（把 <员工user_id> 换成真实 uuid）：
--
--      select set_config('request.jwt.claims',
--             json_build_object('sub','<员工user_id>','role','authenticated')::text, true);
--      select public.fn_save_followup(4114, current_date, '到店接待', '权限自测，可删');
--
--   预期返回 {"followup_id":..., "is_recent":true/false, "is_owner":..., "role":"销售顾问"}
--   看完记得删掉这条测试记录：
--      delete from public.followups where content = '权限自测，可删';
-- ============================================================

-- ============================================================
-- 附带诊断：看清现在的策略到底挡在哪一张表
-- （只读，不改任何东西，先跑这个再决定要不要动策略）
-- ============================================================
select tablename, policyname, cmd, permissive, roles::text as roles, qual as using_expr, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('customers', 'followups')
order by tablename, cmd, policyname;
