-- ============================================================
-- 客户「补充资料」功能 — 数据库部分
-- 2026-12-21
--
-- 1) system_settings 新增 cust_supplement_days（店长在「系统设置 → 客户补充资料规则」里改）
-- 2) 新增 RPC fn_supplement_customer：
--    非归属销售在「近 N 天内给该客户成过单 或 是该客户最近接待人」时，
--    可以补充客户空白字段（称谓/性别、生日、纪念日、微信、籍贯、住址、预算、备注）。
--    - 只补空白：已有内容不覆盖
--    - 归属人、积分、累计贡献、生命周期等一律不动
--    - 每次补充写入 audit_logs（action = SUPPLEMENT_CUSTOMER）
--
-- 本脚本不删除、不改动任何已有数据，可重复执行。
-- 执行：Supabase → SQL Editor → 整段贴入 → Run
-- ============================================================

-- ---------- 1. 默认配置（已存在的不覆盖） ----------
insert into public.system_settings (key, value, description) values
  ('cust_supplement_days', '30', '非归属销售成单后多少天内可补充客户资料（0=关闭）')
on conflict (key) do nothing;

-- ---------- 2. RPC：补充客户资料 ----------
create or replace function public.fn_supplement_customer(
  p_customer_id bigint,
  p_patch       jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid        uuid := auth.uid();
  v_role       text := '';
  v_staff_name text := '';
  v_owner      text := '';
  v_recent     text := '';
  v_name       text := '';
  v_days       int := 30;
  v_ok         boolean := false;
  v_old        public.customers%rowtype;
  v_new        public.customers%rowtype;
  v_clean      jsonb := '{}'::jsonb;
  v_changed    jsonb := '{}'::jsonb;
  v_skipped    jsonb := '{}'::jsonb;
  v_txt        text;
  v_dt         date;
  v_num        numeric;
  k            text;
begin
  if v_uid is null then
    raise exception '未登录，请重新登录后再操作';
  end if;

  select coalesce(owner_id::text, ''), coalesce(last_visit_staff_id::text, ''), coalesce(name, '')
    into v_owner, v_recent, v_name
    from public.customers
   where id = p_customer_id
     and coalesce(is_deleted, false) = false;

  if not found then
    raise exception '客户不存在（id=%）', p_customer_id;
  end if;

  select coalesce(role, ''), coalesce(full_name, '')
    into v_role, v_staff_name
    from public.staff_roles
   where user_id = v_uid and coalesce(is_active, true)
   limit 1;

  if v_role <> '销售顾问' then
    raise exception '仅销售顾问可使用「补充资料」（管理层请直接点编辑）';
  end if;

  if v_owner = v_uid::text then
    raise exception '这是你自己的客户，请直接点「编辑」修改';
  end if;

  -- 店长设定的窗口天数（读不到或为空时按 30 天）
  select coalesce(nullif(trim(value), '')::numeric, 30)::int
    into v_days
    from public.system_settings
   where key = 'cust_supplement_days';
  v_days := coalesce(v_days, 30);

  if v_days <= 0 then
    raise exception '店长未开启「补充资料」功能';
  end if;

  -- 资格：我是最近接待人，或近 N 天内给该客户成过单（已完成）
  if v_recent = v_uid::text then
    v_ok := true;
  else
    select exists(
      select 1
        from public.orders o
       where o.customer_id = p_customer_id
         and o.staff_user_id = v_uid
         and coalesce(o.is_deleted, false) = false
         and o.status in ('已完成', 'completed')
         and coalesce(o.order_date, (o.created_at at time zone 'Asia/Shanghai')::date)
             >= ((now() at time zone 'Asia/Shanghai')::date - v_days)
    ) into v_ok;
  end if;

  if not v_ok then
    raise exception '没有补充权限：需近 % 天内给该客户成过单，或是该客户的最近接待人', v_days;
  end if;

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception '提交内容格式不正确';
  end if;

  -- 白名单：只接受以下字段，其他一律忽略
  -- 文本字段
  foreach k in array array['wechat_id', 'wechat_remark', 'wechat_channel', 'native_place', 'address', 'remark'] loop
    if p_patch ? k then
      v_txt := nullif(trim(coalesce(p_patch->>k, '')), '');
      if v_txt is not null then
        if k = 'wechat_channel' and v_txt not in ('个人微信', '企业微信', '两个都加', '未加微信') then
          raise exception '微信渠道取值不正确';
        end if;
        v_clean := v_clean || jsonb_build_object(k, v_txt);
      end if;
    end if;
  end loop;

  -- 性别（称谓）
  if p_patch ? 'gender' then
    v_txt := nullif(trim(coalesce(p_patch->>'gender', '')), '');
    if v_txt is not null then
      if v_txt not in ('男', '女') then
        raise exception '性别只能是 男 / 女';
      end if;
      v_clean := v_clean || jsonb_build_object('gender', v_txt);
    end if;
  end if;

  -- 日期字段
  foreach k in array array['birthday', 'anniversary'] loop
    if p_patch ? k then
      v_txt := nullif(trim(coalesce(p_patch->>k, '')), '');
      if v_txt is not null then
        begin
          v_dt := v_txt::date;
        exception when others then
          raise exception '日期格式不正确（%）：应为 YYYY-MM-DD', k;
        end;
        v_clean := v_clean || jsonb_build_object(k, to_char(v_dt, 'YYYY-MM-DD'));
      end if;
    end if;
  end loop;

  -- 预算
  if p_patch ? 'budget' then
    v_txt := nullif(trim(coalesce(p_patch->>'budget', '')), '');
    if v_txt is not null then
      begin
        v_num := v_txt::numeric;
      exception when others then
        raise exception '预算格式不正确';
      end;
      if v_num < 0 then
        raise exception '预算不能为负数';
      end if;
      v_clean := v_clean || jsonb_build_object('budget', v_num::text);
    end if;
  end if;

  if v_clean = '{}'::jsonb then
    return jsonb_build_object('changed', '{}'::jsonb, 'skipped', '{}'::jsonb);
  end if;

  select * into v_old from public.customers where id = p_customer_id;

  -- 只补空白：已有非空值的字段保持原样
  update public.customers c
     set gender         = coalesce(nullif(trim(coalesce(c.gender, '')), ''),         v_clean->>'gender',          c.gender),
         birthday       = coalesce(c.birthday,                                         (v_clean->>'birthday')::date),
         anniversary    = coalesce(c.anniversary,                                      (v_clean->>'anniversary')::date),
         wechat_id      = coalesce(nullif(trim(coalesce(c.wechat_id, '')), ''),       v_clean->>'wechat_id',       c.wechat_id),
         wechat_remark  = coalesce(nullif(trim(coalesce(c.wechat_remark, '')), ''),   v_clean->>'wechat_remark',   c.wechat_remark),
         wechat_channel = coalesce(nullif(trim(coalesce(c.wechat_channel, '')), ''), v_clean->>'wechat_channel',  c.wechat_channel),
         native_place   = coalesce(nullif(trim(coalesce(c.native_place, '')), ''),    v_clean->>'native_place',    c.native_place),
         address        = coalesce(nullif(trim(coalesce(c.address, '')), ''),         v_clean->>'address',         c.address),
         remark         = coalesce(nullif(trim(coalesce(c.remark, '')), ''),          v_clean->>'remark',          c.remark),
         budget         = coalesce(c.budget,                                           (v_clean->>'budget')::numeric)
   where c.id = p_customer_id
  returning * into v_new;

  -- 对比前后：真正写入的 / 已有值被保留的
  foreach k in array array['gender', 'birthday', 'anniversary', 'wechat_id', 'wechat_remark', 'wechat_channel', 'native_place', 'address', 'remark', 'budget'] loop
    if v_clean ? k then
      if to_jsonb(v_new) -> k is distinct from to_jsonb(v_old) -> k then
        v_changed := v_changed || jsonb_build_object(k, v_clean -> k);
      else
        v_skipped := v_skipped || jsonb_build_object(k, v_clean -> k);
      end if;
    end if;
  end loop;

  if v_changed <> '{}'::jsonb then
    insert into public.audit_logs (operator_id, operator_name, action, target_id, target_name, detail)
    values (
      v_uid, v_staff_name, 'SUPPLEMENT_CUSTOMER', p_customer_id::text, v_name,
      v_changed || case when v_skipped = '{}'::jsonb then '{}'::jsonb else jsonb_build_object('skipped', v_skipped) end
    );
  end if;

  return jsonb_build_object('changed', v_changed, 'skipped', v_skipped);
end $$;

revoke all on function public.fn_supplement_customer(bigint, jsonb) from public;
grant execute on function public.fn_supplement_customer(bigint, jsonb) to authenticated;

-- ---------- 3. 自检 ----------
-- 应返回 1 行：cust_supplement_days / 30
select key, value, description from public.system_settings where key = 'cust_supplement_days';
-- 应返回 1 行：fn_supplement_customer / p_customer_id bigint, p_patch jsonb
select proname, pg_get_function_identity_arguments(oid) as args from pg_proc where proname = 'fn_supplement_customer';