// ============================================================
// SOP 扫描引擎 Edge Function（东八区修正+智能话术+积分临期版）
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
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// ============ 东八区日期工具 ============
const CN_OFFSET_MS = 8 * 60 * 60 * 1000;

function getCnDate(base: Date = new Date()): string {
  return new Date(base.getTime() + CN_OFFSET_MS).toISOString().split('T')[0];
}
function getCnMMDD(base: Date = new Date()): string {
  return new Date(base.getTime() + CN_OFFSET_MS).toISOString().slice(5, 10);
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    console.log("✅ SOP扫描引擎启动...");
    const startTime = Date.now();
    const MAX_EXEC_TIME_MS = 55000;

    const today = getCnDate();
    const monthStart = today.slice(0, 8) + '01';
    console.log(`📅 今日(东八区)=${today}, 当月起始=${monthStart}`);

    const { data: rules, error: rulesErr } = await supabase
      .from('sop_rules')
      .select('*')
      .eq('is_active', true);

    if (rulesErr || !rules?.length) {
      console.log("ℹ️ 无生效规则");
      return new Response(JSON.stringify({ msg: '无生效规则', generated: 0, skipped: 0 }), {
        status: 200, headers: corsHeaders
      });
    }

    let totalMatched = 0;
    let totalSkipped = 0;
    let totalGenerated = 0;
    const CHUNK_SIZE = 500;

    for (const rule of rules) {
      if (Date.now() - startTime > MAX_EXEC_TIME_MS) {
        console.warn('⚠️ 执行时间接近上限，提前终止本轮扫描');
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
          .eq('rfm', targetValue);
        if (error) {
          console.error(`[RFM] ${rule.rule_code} 匹配失败:`, error.message);
          continue;
        }
        matchedCustomers = data || [];
      }
      // ========== 4. 积分临期匹配（新增） ==========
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
      totalMatched += matchedCustomers.length;

      const cIds = matchedCustomers.map((c: any) => c.id);
      // 规则对应的任务名（sop_tasks 没有 rule_code 列，用 task_name 作为同类任务的去重键）
      const ruleTaskName =
        rule.trigger_type === 'points_expire' ? '积分临期提醒'
        : rule.trigger_type === 'holiday' ? `${rule.target_value}关怀`
        : rule.trigger_type === 'rfm_upgrade' ? 'VIP客户升级关怀'
        : (rule.task_name || rule.rule_name || 'SOP任务');
      let existQuery = supabase
        .from('sop_tasks')
        .select('customer_id')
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
        existQuery = existQuery.eq('task_date', today);                  // daily（积分临期默认每天检查一次去重）
      }

      const { data: existTasks, error: existErr } = await existQuery;
      if (existErr) {
        console.error(`❌ ${rule.rule_code} 查重失败`, existErr.message);
        totalSkipped += matchedCustomers.length;
        continue;
      }

      const existSet = new Set((existTasks || []).map((t: any) => t.customer_id));
      const needInsert = matchedCustomers.filter((c: any) => !existSet.has(c.id));
      totalSkipped += (matchedCustomers.length - needInsert.length);
      if (needInsert.length === 0) continue;

      const ownerIds = [...new Set(needInsert.map((x: any) => x.owner_id).filter(Boolean))];
      const { data: staffs } = await supabase
        .from('staff_roles')
        .select('user_id, email')
        .in('user_id', ownerIds);
      const emailMap = new Map((staffs || []).map((s: any) => [String(s.user_id), s.email]));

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
          let match = scriptsData.find(s => targetLifecycle && s.lifecycle_target && s.lifecycle_target.includes(targetLifecycle));
          if (!match) {
             match = scriptsData.find(s => !s.lifecycle_target || s.lifecycle_target.trim() === '');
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
          customer_name: c.name || '未知客户',
          task_name: ruleTaskName,
          assignee_email: emailMap.get(String(c.owner_id)) || null,
          assignee_user_id: c.owner_id || null,   // 前端“我的待办”靠此字段认领
          script_snippet: taskScript,
          status: '待完成',
          task_date: today
        });
      }

      for (let i = 0; i < tasksToInsert.length; i += CHUNK_SIZE) {
        const chunk = tasksToInsert.slice(i, i + CHUNK_SIZE);
        const { error } = await supabase.from('sop_tasks').insert(chunk);
        if (!error) {
          totalGenerated += chunk.length;
        }
      }
    }

    console.log(`✅ 本轮扫描结束，成功生成:${totalGenerated}`);
    return new Response(JSON.stringify({ success: true, generated: totalGenerated }), { status: 200, headers: corsHeaders });

  } catch (err: any) {
    console.error('❌ 引擎崩溃:', err);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
  }
});
