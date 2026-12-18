# 已从 Supabase 删除的 Edge 函数（2026-12-18）

这三个是 2026-11-12 客户模块早期的临时接口，后来 360 画像改成前端直连
customers / followups / orders / aftersale_orders（靠 RLS 兜权限），
app_api 里也没有对应 action，前端全库 grep 命中 0 处。

它们都用 service_role 读表、绕过 RLS，CORS 为 *，属于「没人调但门没锁」的攻击面，
因此 2026-12-18 已从线上删除（删除后实测均返回 404）：

- get_customer_profile_by_id（原 v3）：客户全字段 + 跟进记录 + 转移日志
- get_customer_orders_by_id（原 v3）：该客户的订单列表
- create_staff（原 v3）：早期建员工账号，已被 staff_manager 取代

源码留在这里只作参考。真要复活其中一个：
1. 把 .ts 挪回 edge/ 根目录
2. 在 tools/deploy-edge.ps1 的 $known 里加一行
3. .\tools\deploy-edge.ps1 -Only <函数名>
