-- ============================================================
-- ⑨ 订单 54 / ORD202611281501 明细重复：判定与修法
-- 已知：主单 4460，明细合计 4460，差额 0 → 重复行已经算进总额里。
-- 所以「删掉一行」必须同时把主单金额减掉，否则账立刻不平。
-- 但先要判断：这两条到底是「点重了」还是「真的买了两件同款同价的」。
-- ============================================================

-- ① 这单的全部明细（看重复的两行夹在哪些行中间，以及是不是同款两件）
select id, product_name, quantity, subtotal
from public.order_items
where order_id = 54
order by id;

-- ② 主单关键字段（确认 item_amount / 优惠 / 旧料抵扣，判断金额构成）
select id, order_no, customer_id, order_date, status,
       item_amount, total_amount, original_amount,
       trade_in_amount, rounding_amount
from public.orders
where id = 54;

-- ③ 这单的客户和销售，必要时打电话问一句「当时是不是买了两件一样的」
select o.id, o.order_no, c.name as 客户, c.phone, o.staff_user_id
from public.orders o
left join public.customers c on c.id = o.customer_id
where o.id = 54;


-- ============================================================
-- 情况 A：确实是同一件商品点了两次（重复行金额 = 重复行 subtotal）
--   要同时删明细 + 减主单，两件事在一个事务里做
-- ============================================================
-- begin;
-- -- ① 记下要删的明细行金额（下面两个数字按实际填）
-- -- ② 删重复行（保留 id 小的那条）
-- delete from public.order_items
-- where order_id = 54 and id = 要删的明细id;
-- -- ③ 主单同步减掉这笔
-- update public.orders
-- set total_amount = total_amount - 重复行金额,
--     item_amount  = item_amount  - 重复行金额
-- where id = 54;
-- -- ④ 复查：主单 = 明细合计
-- select o.id, o.total_amount, o.item_amount, coalesce(sum(i.subtotal), 0) as 明细合计
-- from public.orders o left join public.order_items i on i.order_id = o.id
-- where o.id = 54 group by o.id, o.total_amount, o.item_amount;
-- -- 符合预期再 commit;，否则 rollback;
-- commit;


-- ============================================================
-- 情况 B：真买了两件同款同价 → 不动数据，只做标注避免下次再被当重复
--   （例如在订单备注里写明「同款两件」）
-- ============================================================
-- update public.orders set remark = coalesce(remark, '') || ' [同款两件，明细重复属正常]' where id = 54;


-- ============================================================
-- 注意：如果这单已经算过提成，改金额后要确认提成口径
--   提成若是按单实付动态算（视图 v_monthly_commissions），改完自动跟着变；
--   若是下单时写入 order_staff_commissions 固定值，则要同步改那条记录。
-- ============================================================
select * from public.order_staff_commissions where order_id = 54;
