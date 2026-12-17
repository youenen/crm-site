-- ============================================================
-- 客户维护升级（A/B/C/D 全套）— 数据库部分
-- 2026-12-17
--
-- 这个脚本只做「加列 + 加索引 + 重建一个函数 + 写默认配置」，
-- 不删除、不改动你已有的任何数据和策略，可以重复执行。
--
-- 执行：Supabase → SQL Editor → 整段贴入 → Run
-- ============================================================

-- ---------- 1. 客户：农历生日 ----------
-- 老客户大量报农历生日，存 MM-DD（如 '08-15'），公历字段 birthday 继续保留
alter table public.customers
  add column if not exists birthday_lunar text;

comment on column public.customers.birthday_lunar is '农历生日，格式 MM-DD；与公历 birthday 任一命中都算生日';

-- ---------- 2. 跟进记录：本次结果 ----------
-- 有了它才能算「有效触达率」：打 10 个电话，几个接通、几个到店
alter table public.followups
  add column if not exists result text;

comment on column public.followups.result is '本次结果：已到店/已联系未到/已接通未定/未接通/客户拒绝/无需跟进';

create index if not exists idx_followups_cust_created
  on public.followups (customer_id, created_at desc);

-- ---------- 3. SOP 待办：过期标记 + 效果闭环 ----------
alter table public.sop_tasks
  add column if not exists expired_at timestamp with time zone;
alter table public.sop_tasks
  add column if not exists outcome text;
alter table public.sop_tasks
  add column if not exists outcome_checked_at timestamp with time zone;

comment on column public.sop_tasks.expired_at   is '超过 stale_days 未完成 → 打上过期时间（前端不再显示），满 keep_days 天后再物理删除';
comment on column public.sop_tasks.outcome      is '任务完成后 30 天内该客户是否成交：有效 / 无效';
comment on column public.sop_tasks.outcome_checked_at is '效果回写时间';

create index if not exists idx_sop_tasks_status_date
  on public.sop_tasks (status, task_date);
create index if not exists idx_sop_tasks_expired
  on public.sop_tasks (expired_at)
  where expired_at is not null;

-- ---------- 4. 重建 fn_save_followup：多接一个「本次结果」 ----------
-- 参数表尾部加 p_result，旧调用不带这个参数也照样能用（有默认值 null）
create or replace function public.fn_save_followup(
  p_customer_id   bigint,
  p_visit_date    date,
  p_type          text,
  p_content       text    default null,
  p_demand        text    default null,
  p_expect_budget numeric default null,
  p_next_plan     text    default null,
  p_remind_date   date    default null,
  p_result        text    default null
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

  if not (
       v_role in ('超级管理员', '店长')
       or v_owner = v_uid::text
       or v_recent = v_uid::text
       or v_owner = ''
     ) then
    raise exception '你没有【%】的跟进权限（归属人不是你，也不是你最近接待）。如需跟进，请让店长在驾驶舱指派给你。', coalesce(v_name, '该客户');
  end if;

  insert into public.followups
    (customer_id, created_by, created_at, visit_date, type, demand, expect_budget, content, next_plan, remind_date, result)
  values
    (p_customer_id, v_uid, now(), v_date, p_type, p_demand, p_expect_budget, p_content, p_next_plan, p_remind_date, p_result)
  returning id into v_id;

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

revoke all on function public.fn_save_followup(bigint, date, text, text, text, numeric, text, date, text) from public;
grant execute on function public.fn_save_followup(bigint, date, text, text, text, numeric, text, date, text) to authenticated;

-- ---------- 5. 默认配置（已存在的不覆盖，你可以随时改值） ----------
insert into public.system_settings (key, value) values
  ('sop_stale_keep_days', '180'),
  ('sop_touch_gap_days',  '7'),
  ('sop_warn_hour',       '18')
on conflict (key) do nothing;

-- sop_stale_keep_days：待办过期后再留多少天才物理删除（默认 180）
-- sop_touch_gap_days ：同一客户多少天内最多被触达一次（默认 7，生日/节日不受限）
-- sop_warn_hour      ：任务当天几点还没完成就进异常监控（默认 18 点）

-- ---------- 6. 自检 ----------
select
  (select count(*) from information_schema.columns
     where table_schema='public' and table_name='customers' and column_name='birthday_lunar') as 客户农历生日列,
  (select count(*) from information_schema.columns
     where table_schema='public' and table_name='followups' and column_name='result') as 跟进结果列,
  (select count(*) from information_schema.columns
     where table_schema='public' and table_name='sop_tasks' and column_name in ('expired_at','outcome','outcome_checked_at')) as 待办新增列数;

select proname, pg_get_function_arguments(oid) as 参数
from pg_proc
where proname = 'fn_save_followup';
