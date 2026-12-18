# Edge 补丁：允许「旧料抵扣 > 货款」的负单（应退客户）

> **⚠️ 已作废（2026-12-19），不要打这个补丁。**
>
> 业务口径已确认：旧料分「换货」和「回收」两类，**换货只能抵扣货款，永远抵不出负数**；
> 旧料价值超过货款的那部分必须记成「回收」（现金收购），走回收口径，不进订单实收。
> 所以 `total_amount < 0` 在业务上就不可能合法，Edge 里那句拦截是**正确的最后防线，保持原样**。
>
> 触发器（换货 > 原价）现在由前端在 `js/app-order-form.js` 里提前拦住，并直接提示
> 「把对应旧料行的类型改成「回收」」，不会再把用户丢给 `total_amount 非法` 这种看不懂的报错。

适用于 Supabase → Edge Functions → `create_order_with_customer`（就是 2026-12-17 你导出的那份）。

\*\* 只改 4 处，其余一个字不动。\*\* 每处给出「找到这一段 → 替换为这一段」。



***

## 改动 1：放开 total\_amount 的负数（核心）

找到这一行：



```
if (totalAmount === null || totalAmount < 0) return bad('total_amount 非法');
```

替换为：



```
if (totalAmount === null) return bad('total_amount 非法');
// 负单放行：旧料/抵扣合计超过货款时，实收为负 = 公司应退客户现金
// 但不能凭空为负，负值必须与实际「抵扣 − 原价」吻合，防止前端传错数
if (totalAmount < 0) {
  const overTrade = round2(
    tradeInAmount + Math.max(roundingAmount, 0) + pointsDiscount - originalAmount
  );
  if (Math.abs(totalAmount + overTrade) > 0.02) {
    return bad(`负单金额与抵扣不符：按抵扣应退 ${overTrade.toFixed(2)}，实际收到 ${totalAmount.toFixed(2)}`);
  }
}
```



***

## 改动 2：允许抵扣合计超过原价（改成防呆上限）

找到这一段：



```
if (tradeInAmount + Math.max(roundingAmount, 0) + pointsDiscount > originalAmount + 0.01)
  return bad('各项抵扣合计不能超过商品原价');
```

替换为：



```
// 抵扣合计允许超过原价（差额就是应退客户的钱），但设防呆上限，避免误填多几个零
const totalDeduct = round2(tradeInAmount + Math.max(roundingAmount, 0) + pointsDiscount);
if (totalDeduct > originalAmount * 20 + 1000) {
  return bad('各项抵扣合计明显异常（超过原价 20 倍），请检查旧料金额/积分是否填错');
}
```



***

## 改动 3：负单不产生业绩（提成基数按 0）

找到这一行（在「业绩分配」那一段里，大约在 `cleanCommissions` 计算之前）：



```
const base = round2(totalAmount);
```

替换为：



```
// 负单（应退客户）不产生业绩，提成基数按 0 算，避免出现负数提成
const base = Math.max(0, round2(totalAmount));
```



***

## 改动 4（可选但建议）：兜底默认业绩也用 0 起算

如果同一段里还有这一句（默认单条业绩分配）：



```
commission_amount: round2(totalAmount),
```

替换为：



```
commission_amount: Math.max(0, round2(totalAmount)),
```

> 找不到就不用改，它只在「前端没传 commissions」时才会走到。



***

## 部署与验证



1. Supabase Dashboard → Edge Functions → `create_order_with_customer` → 编辑代码，按上面 4 处替换

2. 点 Deploy（Save and deploy）

3. 回 CRM 重开这一单：旧料换货 1827、商品 1180 → 底部应显示「应退客户：-647.00」

4. 点「提交店长审核」→ 应提示「订单创建成功，已提交审核，单号 ORD2026…」

5. 进订单详情核对三件事：

* 实收 = `-647.00`

* 旧料抵扣 = `1827.00`

* 本单提成 = `0.00`（负单不产生业绩）



***

## 补丁后的校验口径（万一以后又报错，对照这张表）



| 检查                         | 现在的规则                         |
| -------------------------- | ----------------------------- |
| total\_amount 为 null / 非数字 | 拦（`total_amount 非法`）          |
| total\_amount 为负           | 放行，但必须 = 抵扣合计 − 原价（误差 ≤ 0.02） |
| total\_amount > 原价         | 拦（`不能大于 original_amount`）     |
| 抵扣合计 > 原价                  | 放行，封顶「原价 × 20 + 1000」防呆       |
| 抵扣类字段（旧料 / 积分 / 积分抵扣）为负    | 拦                             |
| 负单的提成                      | 基数按 0，提成 0                    |