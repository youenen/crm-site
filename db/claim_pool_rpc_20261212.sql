-- =====================================================================
--  公海认领改为原子操作  ·  2026-12-12
--  问题：前端先 count 今日认领数，再 update 归属。两步不在同一事务里，
--        两个销售同时点（或同一人连点）都能通过上限判断，直接突破 pool_max_claim。
--  做法：把「校验 + 上限 + 认领」收进一个 SECURITY DEFINER 函数，
--        用 advisory lock 串行化同一用户的认领，一次调用完成。
--  依赖：public.customers / public.staff_roles / public.system_settings
--        （认领日志由已有触发器 trg_customer_owner_log 自动记录，本函数不重复写）
--  幂等，可重复执行
--  回滚：drop function public.claim_pool_customer(bigint);
--  注意：前端 app-customer.js 的 claimPoolCustomer() 已改为调这个函数，
--        必须先执行本脚本，再让前端上线，顺序反了公海认领会报"函数不存在"。
-- =====================================================================

create or replace function public.claim_pool_customer(p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_role  text;
  v_max   int;
  v_today int;
  v_hit   int;
  v_name  text;
begin
  -- 1. 身份
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'AUTH', 'msg', '登录已过期，请重新登录');
  end if;

  select role into v_role
  from public.staff_roles
  where user_id = v_uid and is_active is not false;

  if v_role is null then
    return jsonb_build_object('ok', false, 'code', 'AUTH', 'msg', '账号不可用，请联系管理员');
  end if;

  -- 2. 每日上限（配置是文本，脏值一律回落到 10）
  select coalesce(nullif(regexp_replace(value, '\D', '', 'g'), '')::int, 10)
    into v_max
  from public.system_settings
  where key = 'pool_max_claim';

  v_max := coalesce(v_max, 10);
  if v_max < 1 then v_max := 1; end if;

  -- 3. 同一用户的认领串行化：并发点两次，第二次会等第一次提交后再算上限
  perform pg_advisory_xact_lock(hashtext('claim_pool:' || v_uid::text));

  -- 4. 今日已认领数（按北京时间当天 0 点算，和前端口径一致）
  select count(*) into v_today
  from public.customers
  where owner_id = v_uid
    and claimed_at >= (date_trunc('day', now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai');

  if v_today >= v_max then
    return jsonb_build_object(
      'ok', false, 'code', 'LIMIT',
      'msg', format('您今天已认领 %s 个客户，达到上限 %s 个，请明天再来', v_today, v_max)
    );
  end if;

  -- 5. 认领：只有仍在公海、未被软删的客户能被抢走
  update public.customers
     set owner_id = v_uid,
         claimed_at = now()
   where id = p_id
     and owner_id is null
     and is_deleted = false;

  get diagnostics v_hit = row_count;

  if v_hit = 0 then
    return jsonb_build_object('ok', false, 'code', 'TAKEN', 'msg', '该客户已被他人认领，或已不在公海');
  end if;

  select name into v_name from public.customers where id = p_id;
  return jsonb_build_object('ok', true, 'code', 'OK', 'msg', '认领成功', 'name', v_name);
end;
$$;

revoke all on function public.claim_pool_customer(bigint) from public, anon;
grant execute on function public.claim_pool_customer(bigint) to authenticated;


-- =====================================================================
--  自检
-- =====================================================================
select p.proname as 函数名,
       pg_get_function_identity_arguments(p.oid) as 参数,
       p.prosecdef as 是SECURITY_DEFINER,
       coalesce(array_to_string(p.proconfig, ','), '(未设置)') as 配置,
       coalesce(array_to_string(p.proacl, ' | '), '(默认)') as 执行权限
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'claim_pool_customer';


-- =====================================================================
--  验证方法（前端，销售账号）
--  1. 把一个客户置空 owner_id 放进公海
--  2. 销售点认领 → 成功
--  3. 把 pool_max_claim 临时改成 1，再认领一个 → 应该提示「达到上限 1 个」
--  4. 连点同一个公海客户两次 → 第二次提示「已被他人认领」，或提示已达上限
--  5. 改回 10
-- =====================================================================