-- ============================================================
-- ④ 同名同生日 3 组（6 条档案）的处理
--   A. 张女士 1989-01-01  2329(18668716797/王流芳) ｜ 2409(15606880663/另一销售)
--   B. 王思思 1997-11-21  4014(17757733530) ｜ 4114(19817541266)  同一归属
--   C. 陈婉   2000-04-02  2644(17816540886/王流芳) ｜ 3783(13732021206/另一销售)
--   6 条全部：同一天(2026-11-11)建档，无到店、无消费、无订单、无跟进、无积分。
-- ============================================================

-- ① 先确认这 6 条身上有没有挂别的数据（有挂靠就不能直接删）
with t as (
  select unnest(array[2329, 2409, 4014, 4114, 2644, 3783]) as id
)
select c.id, c.name, c.phone,
       (select count(*) from public.orders          x where x.customer_id = c.id) as 订单,
       (select count(*) from public.followups       x where x.customer_id = c.id) as 跟进,
       (select count(*) from public.points_history  x where x.customer_id = c.id) as 积分流水,
       (select count(*) from public.customer_tags   x where x.customer_id = c.id) as 标签,
       (select count(*) from public.reminders       x where x.customer_id = c.id) as 提醒,
       (select count(*) from public.sop_tasks       x where x.customer_id = c.id) as 待办,
       (select count(*) from public.aftersale_orders x where x.customer_id = c.id) as 售后单
from public.customers c
join t on t.id = c.id
order by c.name, c.id;

-- 判读：如果「订单/跟进/积分流水/售后单」都是 0，删掉多余那条是干净的；
--       只要有一项不为 0，就必须先把数据挪到保留的那条上，不能直接删。


-- ============================================================
-- 路线一：确认是重复录入 → 删掉多余的一条（先确认 id 再放开）
--   只在路线一执行；路线二二选一。
-- ============================================================
-- begin;
-- delete from public.customer_tags where customer_id in (4114);   -- 有标签时先清关系
-- delete from public.customers      where id in (4114);           -- 填入要删的 id，多个用逗号
-- select count(*) from public.customers where id in (4114);       -- 应为 0
-- -- 结果符合预期再执行 commit;，否则 rollback;
-- commit;


-- ============================================================
-- 路线二：不确定是不是同一个人 → 两条都留着，改个易区分的名字（零风险，推荐先用这个）
-- ============================================================
-- update public.customers set name = '王思思(旧号1981)' where id = 4114;
-- update public.customers set name = '陈婉(旧号1373)'   where id = 3783;
-- update public.customers set name = '张女士(1560)'     where id = 2409;


-- ============================================================
-- 补充：这三组里如果有确认是测试/导入垃圾的空档案，也可以整组清掉
--   （6 条都是 2026-11-11 建档、零业务数据，很像批量导入的残留）
-- ============================================================
-- delete from public.customers where id in (2329, 2409, 4014, 4114, 2644, 3783);
