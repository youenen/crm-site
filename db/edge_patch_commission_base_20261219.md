# Edge 补丁：业绩基数改为「原价 − 换货抵扣」（2026-12-19）

适用函数：`create_order_with_customer`
只改 **2 处**，其余一个字不动。改完点 Deploy，新单生效，历史单不变。

---

## 为什么要改

线上原来是 `const base = round2(totalAmount)`——用**订单实收**当业绩基数。
但实收里已经扣掉了「积分抵现」和「抹零」，这两个只是收款方式，不该压低业绩。
结果就是开单页显示业绩 9,000，入库变成 8,950，销售按页面估算会算错。

新口径：**业绩基数 = 商品原价 − 换货抵扣**。
回收款本来就不进 `total_amount`，所以这个口径天然不含回收，符合「业绩不减去回收」的业务规则。

---

## 改动 1（有业绩分配时）

找到这一行：

```
      const base = round2(totalAmount);
```

替换为：

```
      // 业绩基数 = 原价 − 换货抵扣（2026-12-19 与开单页口径对齐）
      // 不能用 total_amount：那是「实收」，里面已经扣掉了积分抵现和抹零，
      // 积分/抹零只是收款方式，不该压低业绩，否则开单页显示 9000、入库变成 8950。
      // 回收款本来就不进 total_amount，所以这里天然不含回收。
      const base = Math.max(0, round2(originalAmount - tradeInAmount));
```

---

## 改动 2（前端没传业绩分配时的兜底）

找到这一段里的 `commission_amount`：

```
      cleanCommissions = [{
        staff_user_id: staffUserId,
        commission_rate: 100,
        commission_amount: round2(totalAmount),
        role: 'main',
      }];
```

把那一行替换为（其余不动）：

```
        // 与上面同一口径：原价 − 换货，不含积分抵现 / 抹零 / 回收
        commission_amount: Math.max(0, round2(originalAmount - tradeInAmount)),
```

---

## 部署

1. Supabase Dashboard → Edge Functions → `create_order_with_customer` → 编辑源码
2. 按上面 2 处替换 → Deploy
3. 或者本机 `supabase login` 之后，直接跑仓库里的 `.\tools\deploy-edge.ps1 -Only create_order_with_customer`

## 验证

开一张带积分抵现的单：

| 项 | 值 |
|---|---|
| 商品原价 | 10,000 |
| 换货抵扣 | 1,000 |
| 积分抵现 | 50 |
| 实收（total_amount） | 8,950 |
| **本单业绩（commission_amount）** | **9,000** ← 改对了 |

进订单详情看「本单提成」的分母，应该是 9,000，不是 8,950。

> 历史订单的 `commission_amount` 是落库值，不会被这次改动重算。
