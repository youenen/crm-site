# 一次性上线清单 · 2026-12-17

三件事一起做，顺序不能颠倒（先 Edge、再 SQL、最后前端，否则前端会调用还不存在的返回字段）。

预计 15 分钟。

---

## 第 0 步：先确认前端已经是最新（只读，确认用）

在 PowerShell 跑：

```powershell
cd "F:\备份\crm-site - 副本"; .\tools\sync-deploy.ps1
```

**当前应显示**：`比对 32 个文件：一致 32，需要更新 0，跳过 0` → `✅ 发布目录已经是最新的`。

如果显示需要更新若干文件，先跑一次同步再继续。

---

## 第 1 步：Deploy `sop_scan_engine`（最重要，四道闸 + 话术引擎都在这）

1. 打开 https://supabase.com/dashboard/project/ktdhpejnuueosmyiynzg/functions
2. 点 `sop_scan_engine` → 右侧 `Code` 区域
3. 本地打开 `F:\备份\crm-site - 副本\edge\sop_scan_engine.ts`，**Ctrl+A 全选 → Ctrl+C**
4. 回到网页编辑器 **Ctrl+A 全选 → Ctrl+V 覆盖**（一定要全选覆盖，不要局部粘贴，容易残留旧代码）
5. 点右上 `Deploy`（**不要**动 Verify JWT 开关，保持默认）
6. 等 10–30 秒，出现 `Deployed` 即成功

> 若弹出环境变量提示：`SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY` 是平台自动注入的，无需配置；`SOP_CRON_SECRET` 不配也能跑（只是少一层 cron 校验）。

**验证**（Supabase → SQL Editor 跑这一句，确认配置四键齐）：

```sql
select key, value from public.system_settings
 where key in ('sop_daily_cap','sop_no_order_cutoff','sop_cooldown_days','sop_stale_days')
 order by key;
```

**期望**：至少 4 行。`sop_daily_cap=15`、`sop_no_order_cutoff=2026-12-01`、`sop_cooldown_days=30`、`sop_stale_days` 若缺失，补一句（单条语句，可直接跑）：

```sql
insert into public.system_settings(key, value) values ('sop_stale_days','14')
on conflict (key) do update set value = excluded.value;
```

**验证引擎新逻辑**（PowerShell，看返回体是否带新字段）：

```powershell
$h = @{ Authorization = "Bearer sb_publishable_WNbosTyyDr641rpBiXlrRA_PqRtWgNp"; "Content-Type" = "application/json" }
Invoke-RestMethod -Uri "https://ktdhpejnuueosmyiynzg.supabase.co/functions/v1/sop_scan_engine" -Method Post -Headers $h -Body '{"action":"scan"}'
```

**期望**：返回 JSON 里能看到这些字段——`generated / deduped_by_customer / capped_by_quota / parked_to_calllist / daily_cap / cooldown_days / no_order_cutoff / stale_removed / stale_days / rule_total`。

看到 `capped_by_quota` 和 `stale_removed` 就说明新版在跑。只有 `generated` 一个字段 = 还是旧版，重新 Deploy。

---

## 第 2 步：Deploy `ai_script_generator`（「✨ 换个说法」要用）

同第 1 步流程，文件换成 `edge\ai_script_generator.ts`（436 行）。

**验证**：前端任意一条待办点「✨ 换个说法」，能弹出三版梯度（稳妥 / 熟络 / 俏皮）。弹不出或报 `Unknown mode` = 还是旧版。

> 该函数依赖 `DEEPSEEK_API_KEY`，AI 话术本来就能用，说明已配好，不用重设。

---

## 第 3 步：建 `fn_void_order`（作废订单一条命令搞定）

SQL Editor 里**整段粘贴、一次执行**（这是一个 create function 单语句，不是多语句事务，不会整批回滚）：

```sql
create or replace function public.fn_void_order(
  p_order_no text,
  p_status   text default '已取消'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id bigint; v_status text; v_settled boolean; v_date date;
  v_tbl text; v_old_rows int := 0; v_del_rows int := 0; v_rec_cnt int := 0;
  v_from date; v_to date; v_recalc jsonb;
begin
  if p_status not in ('已取消', '已驳回') then
    raise exception '第二个参数只能是 已取消 或 已驳回，收到：%', p_status;
  end if;

  select id, status, coalesce(is_settled,false), order_date
    into v_id, v_status, v_settled, v_date
    from public.orders
   where order_no = p_order_no and coalesce(is_deleted,false) = false;

  if v_id is null then
    raise exception '找不到订单 %（不存在或已删除）', p_order_no;
  end if;

  select count(*) into v_old_rows from public.commission_items where order_id = v_id;

  v_tbl := 'bak_void_' || regexp_replace(p_order_no, '[^A-Za-z0-9_]', '_', 'g');
  begin
    execute format('create table if not exists public.%I (like public.orders)', v_tbl);
    execute format('insert into public.%I select o.* from public.orders o
                     where o.id = $1 and not exists (select 1 from public.%I)', v_tbl, v_tbl) using v_id;
  exception when others then raise notice '订单备份跳过：%', sqlerrm;
  end;

  begin
    execute format('create table if not exists public.%I (like public.commission_items)', v_tbl || '_comm');
    execute format('insert into public.%I select ci.* from public.commission_items ci
                     where ci.order_id = $1 and not exists (select 1 from public.%I)',
                   v_tbl || '_comm', v_tbl || '_comm') using v_id;
  exception when others then raise notice '快照备份跳过：%', sqlerrm;
  end;

  update public.orders set is_settled = false
   where id = v_id and coalesce(is_settled,false) = true;

  if v_status in ('已完成','待审核') then
    update public.orders set status = p_status
     where id = v_id and status in ('已完成','待审核');
  end if;

  delete from public.commission_items where order_id = v_id;
  get diagnostics v_del_rows = row_count;

  v_from := date_trunc('month', v_date)::date;
  v_to   := (date_trunc('month', v_date) + interval '1 month')::date;
  v_recalc := public.recalc_commission_month(v_from, v_to, false);

  select count(*) into v_rec_cnt
    from public.gold_recycle_orders
   where linked_order_id = v_id and coalesce(is_deleted,false) = false;

  return jsonb_build_object(
    'order_no', p_order_no, 'order_date', v_date,
    'from_status', v_status, 'to_status', p_status,
    'is_settled_before', v_settled,
    'comm_rows_before', v_old_rows, 'comm_rows_deleted', v_del_rows,
    'recalc', v_recalc, 'linked_recycle', v_rec_cnt
  );
end $$;

comment on function public.fn_void_order(text, text) is
  '作废一张已完成订单：备份 → 解结算 → 改状态 → 删提成快照 → 按单月份重算；仅限 SQL Editor 调用';

revoke all on function public.fn_void_order(text, text) from public;
revoke all on function public.fn_void_order(text, text) from anon;
revoke all on function public.fn_void_order(text, text) from authenticated;
```

**期望**：`Success. No rows returned`。

**验证函数已建 + 权限已收**：

```sql
select p.proname as 函数,
       pg_get_function_identity_arguments(p.oid) as 参数,
       coalesce(array_to_string(p.proacl, ' | '), '（无授权，仅属主/服务端）') as 权限
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'fn_void_order';
```

**期望**：1 行，`参数` 为 `p_order_no text, p_status text`，`权限` 里**不应出现 anon / authenticated**（看到 `postgres=X/postgres` 或空即合格）。

以后作废订单只跑一行：

```sql
select public.fn_void_order('ORD2026121477832');            -- 作废 → 已取消
select public.fn_void_order('ORD2026121477832','已驳回');   -- 客户退货 → 已驳回
```

看返回值里的 `comm_rows_deleted`（>0 表示快照确实清了）和 `recalc.inserted`（当月重算后的提成行数）。

---

## 第 4 步：前端上线

1. Cloudflare Dashboard → Pages → `my-crm-cy6` → `Create new deployment`
2. 上传整个 `F:\备份\crm-site` 目录（**已确认与源目录 32/32 一致**）
3. 部署完成后 **Ctrl+Shift+R 硬刷**；手机端要彻底生效需清一次站点数据（`sw.js` 有缓存）

**上线后自检 5 项**：

| 检查点 | 期望 |
|---|---|
| 驾驶舱待办列表 | 每块最多 10 条，底部「查看更多（还有 N 条）」+「收起」 |
| 异常监控卡片 | 超 3 天的排最前，带「🔥 重点」白底红字标签 |
| 店长/超管视图 | 有「📤 已指派给销售 N 条」折叠区 |
| 右下角悬浮按钮 | 内容够长才出现 ⬆/⬇；`.topbar` 双击也能回顶/到底 |
| 旧料回收页 | 「🧩 按成色汇总」有数，点成色行能筛列表 |

---

## 出问题怎么退

| 现象 | 退回方式 |
|---|---|
| 引擎报错、任务不生成 | 从 `db/edge_backup_20261210/` **不要**覆盖（那是 v3，会丢公海兜底/游标）。改从 Supabase 的 Deployments 历史里点上一版 `Rollback` |
| 前端白屏 | Cloudflare Pages → Deployments → 上一版 `Rollback` |
| 函数建错 | `drop function if exists public.fn_void_order(text,text);` 重跑第 3 步 |

---

## 三件事做完后的状态

- SOP 引擎：每日配额 15 条/人 + 同客户去重 + 名单闸门（未成交且建档早于 2026-12-01 不入待办）+ 30 天冷却 + 14 天超期自动清理
- 话术：三重模板参数化 + 库存话术库优先 + 每单点「换个说法」AI 重写
- 作废订单：一条 `select` 完成备份/解结算/改状态/删快照/重算，不再手工漏步

---

## 上线结果（2026-12-17 实跑记录）

| 检查项 | 结果 | 结论 |
|---|---|---|
| `fn_void_order` 建函数 | 1 行，`p_order_no text, p_status text`，权限 `postgres | service_role` | ✅ 前端无法调用 |
| 超期清理闸 | `残留超期 = 0` | ✅ 新版引擎在跑 |
| 9 月已完成单数 | 33 单 / 246,112 | ✅ 与底账自洽（见下） |
| `system_settings` | 三键齐，缺 `sop_stale_days` | ⚠️ 已补/待补 |

9 月底账拆解：全部 34 张单 = 已完成 33 张（246,112）+ 已取消 1 张（`ORD2026121477832`，3,000，2026-09-11 补录重复单）。34 − 1 = 33，差额 3,000 完全对上。

**遗留待查**：这张单是走界面改成「已取消」的，按 `fn_orders_audit_commission_snapshot` 的老毛病，提成快照可能没删。核对语句：

```sql
select count(*) as 残留快照行
  from public.commission_items ci
  join public.orders o on o.id = ci.order_id
 where o.order_no = 'ORD2026121477832';
```

- 结果 **0** → 干净，9 月收平，无需动作
- 结果 **>0** → 跑一句 `select public.fn_void_order('ORD2026121477832');` 清掉并按 9 月重算（状态已是已取消，函数不会重复改状态）

**最终结果（已核销）**：`残留快照行 = 0`；再跑一次 `fn_void_order` 复算 9 月，`deleted 45 / inserted 45`，行数与金额零漂移 → **9 月彻底收平：33 张已完成单 / 实收 246,112 / 业绩分配 45 行**。

上线剩余动作：`ai_script_generator` 的 Deploy、「✨ 换个说法」实测、`F:\备份\crm-site` 上传 Cloudflare Pages + 硬刷、`sop_stale_days` 补键（可不做，默认 14 天）。
