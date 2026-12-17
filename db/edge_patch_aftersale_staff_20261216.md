# Edge Function `app_api` 补丁：售后列表支持「按销售顾问筛选」

## 为什么必须改后端

订单、客户两个列表是前端直连 Supabase（`db.from('orders')` / `db.from('customers')`），加筛选只改前端就行。

**售后列表不是**—— 它走 Edge Function：`js/app-aftersales.js` → `callAfterSalesApi('aftersale_list', body)` → `app_api` 里用 `supabaseAdmin` 查 `aftersale_orders`。

前端现在会把 `staff_uid` 放进 body，但后端不认这个参数就等于没加，所以下面这段必须同步改。

改完前端筛选才会真正生效；没改之前，售后页的下拉能选，但列表不会变。



***

## 改哪里

Supabase Dashboard → Edge Functions → `app_api` → 编辑源码，找到 `action === 'aftersale_list'` 这个分支（大约在第 1551 行附近，函数文件较长，直接搜 `aftersale_list` 最快）。

### 原来这段（照抄核对）



```
if (action === 'aftersale_list') {
  if (!hasPerm('after_sales_aftersale_list')) return json(403, { success: false, message: '无权限' });
  const { page = 1, size = 20, customer_id, status, source_order_id } = body;
  const offset = (Number(page) - 1) * Number(size);
  let q = supabaseAdmin
    .from('aftersale_orders')
    .select('*')
    .order('created_at', { ascending: false })
    .range(offset, offset + Number(size) - 1);

  if (role === '销售顾问') q = q.eq('created_by', uid);
  if (customer_id) q = q.eq('customer_id', customer_id);
  if (status) q = q.eq('status', status);
  if (source_order_id) q = q.eq('source_order_id', source_order_id);

  const { data, error } = await q;
  if (error) return json(500, { success: false, message: error.message });
  return json(200, { success: true, result: data });
}
```

### 换成这段



```
if (action === 'aftersale_list') {
  if (!hasPerm('after_sales_aftersale_list')) return json(403, { success: false, message: '无权限' });
  const { page = 1, size = 20, customer_id, status, source_order_id, dateFrom, dateTo, staff_uid } = body;
  const offset = (Number(page) - 1) * Number(size);
  let q = supabaseAdmin
    .from('aftersale_orders')
    .select('*')
    .order('created_at', { ascending: false })
    .range(offset, offset + Number(size) - 1);

  // 销售顾问永远只能看自己提交的；管理岗（超管/店长/财务）看全店，可选按顾问筛
  if (role === '销售顾问') {
    q = q.eq('created_by', uid);
  } else if (staff_uid) {
    q = q.eq('created_by', staff_uid);
  }
  if (customer_id) q = q.eq('customer_id', customer_id);
  if (status) q = q.eq('status', status);
  if (source_order_id) q = q.eq('source_order_id', source_order_id);
  if (dateFrom) q = q.gte('created_at', dateFrom);
  if (dateTo) q = q.lte('created_at', `${dateTo}T23:59:59`);

  const { data, error } = await q;
  if (error) return json(500, { success: false, message: error.message });
  return json(200, { success: true, result: data });
}
```



***

## 三点说明



1. `created_by`**&#x20;就是「提交人」列**。售后单表里没有独立的「接待顾问」字段，提交人即归属人，所以按它筛。

2. `dateFrom / dateTo`**&#x20;顺带补上**。原代码解构了这两个参数但从来没拼进查询 —— 也就是说售后页的日期筛选一直是「点了没用」的空壳，这次一起修掉。

3. **越权已封死**：`role === '销售顾问'` 的分支在前，即使销售伪造 `staff_uid` 传别人的 id，也会被 `eq('created_by', uid)` 覆盖。

## 部署

改完点 Deploy。部署后到售后页验证：



* 超管 / 店长 / 财务：顾问下拉可见，选中某人后列表只剩该提交人的售后单；不选恢复全店。

* 销售顾问：下拉隐藏，永远只看自己提交的。