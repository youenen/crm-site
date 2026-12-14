// ============================================================
// SOP 扫描引擎 Edge Function（东八区修正+智能话术+积分临期版）
// v4 · 2026-12-12
// ============================================================
// 本轮修正 8 处：
//  1. RFM 分支补 is_deleted=false，不再给已删除客户建任务
//  2. 无归属（公海）客户不再丢弃，兜底派给店长（无店长退超管），保证触达
//  3. 公海客户的任务在 customer_name 上加「公海·」前缀，店长一眼能区分来源
//  4. 客户被认领后，未完成任务自动转给新归属人，并去掉「公海·」前缀
//  5. 任务名撞车时自动拼 rule_code，避免不同规则互相判重造成漏生成
//  6. sop_tasks 写入失败不再静默，逐块打错误日志（含 code）
//  7. 超时提前终止改用游标轮转，靠后的规则不再永远轮不到（游标存 system_settings.sop_scan_cursor）
//  8. 可选鉴权：配置了环境变量 SOP_CRON_SECRET 才校验 x-cron-secret 头；不配则行为与旧版一致
// ============================================================

import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
};

// ============ 东八区日期工具 ============
const CN_OFFSET_MS = 8 * 60 * 60 * 1000;

// 公海客户在待办里的标记，便于店长区分来源；客户被认领后会自动去掉
const POOL_PREFIX = '公海·';

function getCnDate(base: Date = new Date()): string {
  return new Date(base.getTime() + CN_OFFSET_MS).toISOString().split('T')[0];
}
function getCnMMDD(base: Date = new Date()): string {
  return new Date(base.getTime() + CN_OFFSET_MS).toISOString().slice(5, 10);
}

// 规则对应的任务名，同时充当去重键（sop_tasks 没有 rule_code 列）
function baseTaskName(rule: any): string {
  if (rule.trigger_type === 'points_expire') return '积分临期提醒';
  if (rule.trigger_type === 'holiday') return `${rule.target_value}关怀`;
  if (rule.trigger_type === 'rfm_upgrade') return 'VIP客户升级关怀';
  return rule.task_name || rule.rule_name || 'SOP任务';
}

// 游标读写：只为让每轮超时断掉的规则下一轮能轮到，失败不影响主流程
async function readCursor(): Promise<number> {
  try {
    const { data } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', 'sop_scan_cursor')
      .maybeSingle();
    const v = Number(data?.value);
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  } catch (e) {
    console.warn('[游标] 读取失败，按 0 处理', (e as Error).message);
    return 0;
  }
}

async function writeCursor(v: number) {
  try {
    await supabase
      .from('system_settings')
      .upsert({ key: 'sop_scan_cursor', value: String(v) }, { onConflict: 'key' });
  } catch (e) {
    console.warn('[游标] 写入失败（不影响本轮结果）', (e as Error).message);
  }
}

// 公海客户兜底接单人：优先店长，没有店长退超级管理员
async function loadFallbackAssignee(): Promise<{ user_id: string; email: string | null; label: string } | null> {
  for (const role of ['店长', '超级管理员']) {
    try {
      const { data, error } = await supabase
        .from('staff_roles')
        .select('user_id, email, full_name')
        .eq('role', role)
        .neq('is_active', false)
        .order('id', { ascending: true })
        .limit(1);
      if (error) {
        console.warn(`[兜底接单人] 查询${role}失败`, error.message);
        continue;
      }
      const row = (data || [])[0];
      if (row?.user_id) {
        console.log(`👤 公海客户兜底接单人：${row.full_name || role}（${role}）`);
        return { user_id: row.user_id, email: row.email || null, label: row.full_name || role };
      }
    } catch (e) {
      console.warn(`[兜底接单人] 查询${role}异常`, (e as Error).message);
    }
  }
  console.warn('⚠️ 未找到可用的店长/超管账号，公海客户的 SOP 任务本轮跳过');
  return null;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    // ========== 0. 可选鉴权 ==========
    // 只有配了 SOP_CRON_SECRET 才校验；不配就保持旧版行为，现有 cron 不会因此失效
    const cronSecret = Deno.env.get('SOP_CRON_SECRET');
    if (cronSecret) {
      const provided = req.headers.get('x-cron-secret') || '';
      if (provided !== cronSecret) {
        console.warn('⛔ 鉴权失败：x-cron-secret 不匹配');
        return new Response(JSON.stringify({ error: 'unauthorized' }), {
          status: 401, headers: corsHeaders
        });
      }
    }

    console.log("✅ SOP扫描引擎启动...");
    const startTime = Date.now();
    const MAX_EXEC_TIME_MS = 55000;

    const today = getCnDate();
    const monthStart = today.slice(0, 8) + '01';
    console.log(`📅 今日(东八区)=${today}, 当月起始=${monthStart}`);

    const { data: rulesRaw, error: rulesErr } = await supabase
      .from('sop_rules')
      .select('*')
      .eq('is_active', true);

    if (rulesErr || !rulesRaw?.length) {
      console.log("ℹ️ 无生效规则");
      return new Response(JSON.stringify({ msg: '无生效规则', generated: 0, skipped: 0, matched: 0 }), {
        status: 200, headers: corsHeaders
      });
    }

    // 固定按 id 排序，配合游标保证遍历顺序稳定、可续跑
    const rules = [...rulesRaw].sort((a: any, b: any) => Number(a.id || 0) - Number(b.id || 0));
    const ruleTotal = rules.length;

    // 任务名撞车检测：同名规则在去重键后追加 rule_code，避免互相判重
    const nameCount = new Map<string, number>();
    for (const r of rules) {
      const k = baseTaskName(r);
      nameCount.set(k, (nameCount.get(k) || 0) + 1);
    }
    const taskNameOf = (rule: any): string => {
      const base = baseTaskName(rule);
      if ((nameCount.get(base) || 0) <= 1) return base;
      const suffix = rule.rule_code || rule.id;
      const name = `${base}-${suffix}`;
      console.warn(`⚠️ 任务名重复「${base}」，本规则改用去重键「${name}」`);
      return name;
    };

    const fallback = await loadFallbackAssignee();

    let totalMatched = 0;
    let totalSkipped = 0;
    let totalGenerated = 0;
    let totalPool = 0;
    const CHUNK_SIZE = 500;

    // 从上次中断的位置开始，跑满一圈
    const startIdx = (await readCursor()) % ruleTotal;
    let nextCursor = 0;      // 正常跑完整圈就回到 0
    let cutOff = false;      // 是否因超时被截断

    for (let step = 0; step < ruleTotal; step++) {
      const idx = (startIdx + step) % ruleTotal;
      const rule = rules[idx];

      if (Date.now() - startTime > MAX_EXEC_TIME_MS) {
        console.warn(`⚠️ 执行时间接近上限，第 ${step + 1}/${ruleTotal} 条规则起留到下一轮`);
        nextCursor = idx;    // 下次从这条没跑的开始
        cutOff = true;
        break;
      }

      const targetValue = rule.target_value;
      let matchedCustomers: any[] = [];

      // ========== 1. 生命周期匹配 ==========
      if (rule.trigger_type === 'lifecycle') {
        const { data, error } = await supabase.rpc('get_lifecycle_matched_customers', {
          p_lifecycle: targetValue,
          p_rule_code: rule.rule_code,
          p_delay_days: rule.delay_days ?? 0
        });
        if (error) {
          console.error(`[生命周期] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 2. 纪念日匹配 ==========
      else if (rule.trigger_type === 'anniversary') {
        let dateField: string;
        if (targetValue === 'wedding_date') dateField = 'anniversary';
        else if (targetValue === 'birthday') dateField = 'birthday';
        else {
          console.warn(`[纪念日] ${rule.rule_code} 未知target_value:${targetValue}`);
          continue;
        }
        const delayDays = rule.delay_days || 0;
        const targetDate = new Date();
        targetDate.setDate(targetDate.getDate() + delayDays);
        const targetMMDD = getCnMMDD(targetDate);
        const { data, error } = await supabase.rpc('get_anniversary_matched_customers', {
          p_date_field: dateField,
          p_target_mmdd: targetMMDD,
          p_rule_code: rule.rule_code
        });
        if (error) {
          console.error(`[纪念日] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 3. RFM 标签匹配 ==========
      else if (rule.trigger_type === 'rfm') {
        const { data, error } = await supabase
          .from('customers')
          .select('id, name, owner_id, rfm')
          .eq('rfm', targetValue)
          .eq('is_deleted', false);           // 修正①：已删除客户不参与
        if (error) {
          console.error(`[RFM] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 4. 积分临期匹配 ==========
      else if (rule.trigger_type === 'points_expire') {
        const daysBefore = parseInt(targetValue) || 30;
        const { data, error } = await supabase.rpc('get_points_expiring_customers', {
          p_days_before: daysBefore
        });
        if (error) {
          console.error(`[积分临期] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 5. 沉默开单（距上次「已完成」单 ≥ N 天） ==========
      else if (rule.trigger_type === 'days_since_last_order') {
        const days = parseInt(targetValue) || 30;
        // delay_days 在此表示“区间上界”：如 30 + delay_days=60 => 30~60 天未开单
        const daysTo = (rule.delay_days && rule.delay_days > days) ? rule.delay_days : (days + 60);
        const { data, error } = await supabase.rpc('get_silent_order_customers', {
          p_days_before: days,
          p_days_to: daysTo
        });
        if (error) {
          console.error(`[沉默开单] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 6. 节日关怀（按营销日历 marketing_events 的 auto_sop 事件） ==========
      else if (rule.trigger_type === 'holiday') {
        const { data, error } = await supabase.rpc('get_holiday_matched_customers', {
          p_holiday_name: targetValue,
          p_days_before: rule.delay_days ?? 7
        });
        if (error) {
          console.error(`[节日] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 7. RFM 升级（近 N 天内档位提升） ==========
      else if (rule.trigger_type === 'rfm_upgrade') {
        const lookback = rule.delay_days ?? 7;
        const { data, error } = await supabase.rpc('get_rfm_upgrade_customers', {
          p_lookback_days: lookback
        });
        if (error) {
          console.error(`[RFM升级] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }

      if (!matchedCustomers.length) {
        continue;
      }

      // 修正②：无归属客户（公海/已释放）不丢弃，兜底派给店长。
      // 若直接跳过，这些客户永远收不到关怀；若保留空 assignee，销售待办按 assignee 过滤又看不见。
      // 公海客户的 customer_name 会加「公海·」前缀，便于店长在待办里区分来源。
      let poolCount = 0;
      const poolIds = new Set<any>();
      matchedCustomers = matchedCustomers
        .map((c: any) => {
          if (c.owner_id) return c;
          poolCount += 1;
          poolIds.add(c.id);
          return { ...c, owner_id: fallback?.user_id || null };
        })
        .filter((c: any) => c.owner_id);   // 连店长都没有的情况才会被过滤掉

      if (poolCount > 0) {
        if (fallback) {
          console.warn(`[公海兜底] ${rule.rule_code} 有 ${poolCount} 个无主客户，派给 ${fallback.label}`);
          totalPool += poolCount;
        } else {
          console.warn(`[公海兜底] ${rule.rule_code} 有 ${poolCount} 个无主客户，但无店长/超管可派，已跳过`);
          totalSkipped += poolCount;
        }
      }
      if (!matchedCustomers.length) continue;

      totalMatched += matchedCustomers.length;
      const cIds = matchedCustomers.map((c: any) => c.id);

      // 修正④：任务名撞车时用「任务名-rule_code」作为去重键
      const ruleTaskName = taskNameOf(rule);

      let existQuery = supabase
        .from('sop_tasks')
        .select('id, customer_id, assignee_user_id, customer_name')
        .eq('task_name', ruleTaskName)
        .in('customer_id', cIds);

      // 去重策略：按触发类型选择时间/状态窗口
      if (rule.trigger_type === 'lifecycle' || rule.trigger_type === 'days_since_last_order') {
        existQuery = existQuery.eq('status', '待完成');                 // 有未完成任务就不再重复生成
      } else if (rule.trigger_type === 'holiday' || rule.trigger_type === 'rfm_upgrade') {
        const winDays = rule.delay_days ?? 7;
        const winStart = getCnDate(new Date(Date.now() - winDays * 86400000));
        existQuery = existQuery.gte('task_date', winStart);              // 事件窗口内只生成一次
      } else if (rule.rule_name?.includes('月度') || rule.rule_code?.includes('MONTHLY')) {
        existQuery = existQuery.gte('task_date', monthStart);            // monthly
      } else {
        existQuery = existQuery.eq('task_date', today);                  // daily
      }

      const { data: existTasks, error: existErr } = await existQuery;
      if (existErr) {
        console.error(`❌ ${rule.rule_code} 查重失败`, existErr.message);
        totalSkipped += matchedCustomers.length;
        continue;
      }

      const existRows = existTasks || [];

      // 补一道去重：只要这个客户还有同名「待完成」任务（不管哪天生成的），就不再新建。
      // 原因：holiday / rfm_upgrade 走的是「回看 delay_days 天」的日期窗口，
      // 当 delay_days 是 0 或很小时，窗口每天往前滚一格，未完成的任务不会被窗口覆盖，
      // 结果就是同一个客户连续几天各生成一条完全一样的待办（实测 4 天 4 条）。
      const { data: openRows, error: openErr } = await supabase
        .from('sop_tasks')
        .select('id, customer_id, assignee_user_id, customer_name')
        .eq('task_name', ruleTaskName)
        .eq('status', '待完成')
        .in('customer_id', cIds);
      if (openErr) {
        console.warn(`⚠️ ${rule.rule_code} 查未完成任务失败，本轮按日期窗口结果处理`, openErr.code, openErr.message);
      } else if (openRows?.length) {
        const known = new Set(existRows.map((t: any) => String(t.customer_id)));
        for (const r of openRows) {
          if (known.has(String(r.customer_id))) continue;
          existRows.push(r);
          known.add(String(r.customer_id));
        }
      }

      const existSet = new Set(existRows.map((t: any) => t.customer_id));
      const existByCust = new Map<string, any>();
      for (const t of existRows) {
        if (!existByCust.has(t.customer_id)) existByCust.set(t.customer_id, t);
      }

      const needInsert = matchedCustomers.filter((c: any) => !existSet.has(c.id));
      totalSkipped += (matchedCustomers.length - needInsert.length);

      // 归属人邮箱表：既要用于新建任务，也要用于下面的归属同步
      const ownerIds = [...new Set(matchedCustomers.map((x: any) => x.owner_id).filter(Boolean))];
      const { data: staffs } = await supabase
        .from('staff_roles')
        .select('user_id, email')
        .in('user_id', ownerIds);
      const emailMap = new Map((staffs || []).map((s: any) => [String(s.user_id), s.email]));

      // 修正③：客户被认领后（owner 从店长变成销售），把未完成任务转给新归属人，
      // 否则任务永远挂在店长名下，销售看不到。
      // 同时把「公海·」前缀去掉——客户已经有归属了，名字不能再挂着公海。
      // 只需改归属的按人分组批量 update；需要改名字的逐条 update（量很小）。
      const batchByAssignee = new Map<string, any[]>();
      const perTask: Array<{ id: any; assignee: string; name?: string }> = [];
      for (const c of matchedCustomers) {
        const row = existByCust.get(c.id);
        if (!row) continue;
        if (String(row.assignee_user_id || '') === String(c.owner_id || '')) continue;
        const oldName = String(row.customer_name || '');
        if (oldName.startsWith(POOL_PREFIX)) {
          perTask.push({ id: row.id, assignee: String(c.owner_id), name: oldName.slice(POOL_PREFIX.length) });
        } else {
          const arr = batchByAssignee.get(String(c.owner_id)) || [];
          arr.push(row.id);
          batchByAssignee.set(String(c.owner_id), arr);
        }
      }
      for (const [assignee, ids] of batchByAssignee) {
        const { error } = await supabase
          .from('sop_tasks')
          .update({
            assignee_user_id: assignee,
            assignee_email: emailMap.get(assignee) || null
          })
          .in('id', ids);
        if (error) {
          console.error(`↪️ ${rule.rule_code} 任务归属同步失败 (${ids.length} 条):`, error.code, error.message);
        } else {
          console.log(`↪️ ${rule.rule_code} 任务归属同步 ${ids.length} 条 → ${assignee}`);
        }
      }
      for (const t of perTask) {
        const { error } = await supabase
          .from('sop_tasks')
          .update({
            assignee_user_id: t.assignee,
            assignee_email: emailMap.get(t.assignee) || null,
            customer_name: t.name
          })
          .eq('id', t.id);
        if (error) {
          console.error(`↪️ ${rule.rule_code} 任务归属+名称同步失败 (id=${t.id}):`, error.code, error.message);
        } else {
          console.log(`↪️ ${rule.rule_code} 任务转给 ${t.assignee} 并去掉公海前缀：${t.name}`);
        }
      }

      if (needInsert.length === 0) continue;

      // ========== 核心：智能匹配推荐话术 ==========
      let targetCategory = '';
      if (rule.trigger_type === 'lifecycle') {
        const target = rule.target_value || '';
        if (target.includes('潜客') || target.includes('新客')) targetCategory = '到店接待·初访';
        else if (target.includes('成长')) targetCategory = '首购转化·逼单跟进';
        else if (target.includes('成熟')) targetCategory = '售后维护·复购跟进';
        else if (target.includes('衰退') || target.includes('流失') || target.includes('挽留')) targetCategory = '沉睡召回·流失激活';
      } else if (rule.trigger_type === 'anniversary') {
        targetCategory = (rule.target_value || '').includes('birthday') ? '生日祝福' : '纪念日关怀';
      } else if (rule.trigger_type === 'rfm') {
        targetCategory = '售后维护·复购跟进'; // 兜底分类
      } else if (rule.trigger_type === 'days_since_last_order') {
        const days = parseInt(rule.target_value) || 30;
        targetCategory = days >= 90 ? '沉睡召回·流失激活' : '售后维护·复购跟进';
      } else if (rule.trigger_type === 'holiday') {
        targetCategory = '节日关怀';
      } else if (rule.trigger_type === 'rfm_upgrade') {
        targetCategory = 'VIP关怀';
      }

      let targetLifecycle = '';
      if (rule.trigger_type === 'lifecycle') {
        targetLifecycle = rule.target_value;
      }

      let snippet = '您好，最近店里到了很多新款，有空来看看呀~'; // 兜底话术

      if (targetCategory) {
        const { data: scriptsData } = await supabase
          .from('scripts')
          .select('content, lifecycle_target')
          .eq('category', targetCategory);

        if (scriptsData && scriptsData.length > 0) {
          let match = scriptsData.find((s: any) => targetLifecycle && s.lifecycle_target && s.lifecycle_target.includes(targetLifecycle));
          if (!match) {
            match = scriptsData.find((s: any) => !s.lifecycle_target || s.lifecycle_target.trim() === '');
          }
          if (!match) {
            match = scriptsData[0];
          }
          if (match && match.content) {
            snippet = match.content;
          }
        }
      }

      const tasksToInsert: any[] = [];
      for (const c of needInsert) {
        let taskScript = snippet;
        // 动态话术：积分临期 / 节日 / VIP 升级分别定制
        if (rule.trigger_type === 'points_expire') {
          const pts = Math.floor(Number((c as any).total_expiring_points) || 0);
          taskScript = `您好！系统查询到您有 ${pts} 积分即将在近期过期。为了不让您的权益受损，正好店里新到了一批精美首饰，您可以抽空来看看有没有心仪的款式，直接用积分抵扣现金哦！`;
        } else if (rule.trigger_type === 'holiday') {
          taskScript = `${rule.target_value}快到了，提前祝您节日快乐！我们为老顾客准备了专属礼遇，欢迎到店坐坐～`;
        } else if (rule.trigger_type === 'rfm_upgrade') {
          taskScript = `恭喜您成为我们的重要客户！为感谢您的支持，我们准备了一份专属礼遇，期待继续为您服务～`;
        }

        tasksToInsert.push({
          customer_id: c.id,
          customer_name: (poolIds.has(c.id) ? POOL_PREFIX : '') + (c.name || '未知客户'),
          task_name: ruleTaskName,
          assignee_email: emailMap.get(String(c.owner_id)) || null,
          assignee_user_id: c.owner_id || null,   // 前端“我的待办”靠此字段认领
          script_snippet: taskScript,
          status: '待完成',
          task_date: today
        });
      }

      // 修正⑤：写入失败不再静默吞掉
      for (let i = 0; i < tasksToInsert.length; i += CHUNK_SIZE) {
        const chunk = tasksToInsert.slice(i, i + CHUNK_SIZE);
        const { error } = await supabase.from('sop_tasks').insert(chunk);
        if (error) {
          console.error(`❌ ${rule.rule_code} 写入 sop_tasks 失败 (${chunk.length} 条):`, error.code, error.message);
          totalSkipped += chunk.length;
        } else {
          totalGenerated += chunk.length;
        }
      }
    }

    // 修正⑥：正常跑完整圈就复位游标；被超时截断则记下起点，下一轮从那里续
    await writeCursor(cutOff ? nextCursor : 0);

    console.log(`✅ 本轮扫描结束，匹配:${totalMatched} 生成:${totalGenerated} 跳过:${totalSkipped} 公海兜底:${totalPool}${cutOff ? '（本轮被时间上限截断）' : ''}`);
    return new Response(JSON.stringify({
      success: true,
      generated: totalGenerated,
      matched: totalMatched,
      skipped: totalSkipped,
      pool_assigned: totalPool,
      rule_total: ruleTotal,
      cut_off: cutOff
    }), { status: 200, headers: corsHeaders });

  } catch (err: any) {
    console.error('❌ 引擎崩溃:', err);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
  }
});