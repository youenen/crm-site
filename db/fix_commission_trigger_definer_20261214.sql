-- ============================================================
-- 修复「审核通过失败」：new row violates row-level security policy for table "commission_items"
--
-- 根因：
--   订单状态改成「已完成」时会触发 trg_orders_audit_commission，
--   由 fn_orders_audit_commission_snapshot() 往 commission_items 写提成明细。
--   这个函数当初建的时候漏了 SECURITY DEFINER，所以触发器是以「登录用户」身份执行；
--   12-11 / 12-12 两轮 RLS 收紧把 commission_items 上的 authenticated 全表放行策略删掉后，
--   这张表就没有可写策略了 → 插入被 RLS 拦下，整个审核通过操作回滚报错。
--   （其余订单触发器函数都已经是 SECURITY DEFINER，只有这一个漏了。）
--
-- 修法：
--   给函数加 SECURITY DEFINER + 固定 search_path，让触发器以函数属主身份写入，
--   不再受调用者的 RLS 影响。只改函数属性，不动任何业务数据。
-- 执行方式：Supabase SQL Editor 整段粘贴，可重复执行。
-- ============================================================

begin;

alter function public.fn_orders_audit_commission_snapshot() security definer;
alter function public.fn_orders_audit_commission_snapshot() set search_path to public, pg_temp;

commit;

-- 核对 1：is_security_definer 应为 true，proconfig 里带 search_path
select p.proname,
       p.prosecdef as is_security_definer,
       p.proconfig
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('fn_orders_audit_commission_snapshot', 'handle_order_state_change');

-- 核对 2：改完后再去「审核通过」那两单，然后在下面查这单的提成明细应能查到行
--   select order_id, order_no, staff_user_id, product_name, commission_rate, commission_amount
--   from public.commission_items
--   where order_no = 'ORD2026121212882175';
