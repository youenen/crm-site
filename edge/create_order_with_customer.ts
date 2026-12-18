import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const ALLOWED_STATUSES = new Set(['草稿', '待审核', 'draft', 'pending_review']);
const ALLOWED_PRICING_MODES = new Set(['piece', 'weight']);
const ALLOWED_ROUNDING = new Set(['none', 'down', 'up', 'round']);
const ALLOWED_ROLES = new Set(['main', 'assist', 'store_manager', 'manager', 'cashier']);
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}
function bad(msg: string) { return json(400, { error: msg }); }
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function round2(n: number): number {
  return Number(n.toFixed(2));
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  try {
    const body = await req.json().catch(() => null);
    if (!body) return bad('请求体必须是合法 JSON');

    const { order_id, customer_id, order_data, items } = body ?? {};
    if (!customer_id) return bad('缺少 customer_id');
    if (!order_data || typeof order_data !== 'object') return bad('缺少 order_data');
    if (!Array.isArray(items) || items.length === 0) return bad('缺少商品明细 items（后端必须拿到明细才能保证事务完整性）');
    if (items.length > 200) return bad('商品明细过多（>200）');

    // customer_id 是 bigint 数字（客户ID，和员工uuid严格区分）
    const cid = Number(customer_id);
    if (!Number.isInteger(cid) || cid <= 0) return bad('customer_id 非法，必须是正整数');

    // ---------- 鉴权 ----------
    const token = req.headers.get('authorization')?.replace('Bearer ', '');
    if (!token) return json(401, { error: '未登录' });

    const authClient = createClient(supabaseUrl, anonKey);
    const { data: { user }, error: authErr } = await authClient.auth.getUser(token);
    if (authErr || !user) return json(401, { error: 'token无效' });
    const loginUserId = user.id; // 登录人UUID，员工ID，永远是UUID
    if (!UUID_RE.test(loginUserId)) return bad('登录用户ID不是合法UUID');

    const sb = createClient(supabaseUrl, serviceKey);

    // ---------- 编辑模式校验订单 ----------
    let oldOrderNo: string | null = null;
    if (order_id) {
      const { data: oldOrder, error: fetchErr } = await sb
        .from('orders')
        .select('id, order_no')
        .eq('id', order_id)
        .maybeSingle();
      if (fetchErr) throw fetchErr;
      if (!oldOrder) return bad('待编辑订单不存在');
      oldOrderNo = oldOrder.order_no;

      // ✅【编辑订单：删除order_no字段，禁止修改订单号，防止前端传入null覆盖原有单号】
      delete order_data.order_no;
    } else {
      // ✅【新建订单：强制校验order_no不为空】
      const newOrderNoVal = order_data.order_no;
      if (!newOrderNoVal || typeof newOrderNoVal !== 'string' || newOrderNoVal.trim() === '') {
        return bad('order_no订单号不能为空，禁止创建订单');
      }
    }

    // ---------- 员工校验（登录人必须是员工） ----------
    const { data: staff, error: staffErr } = await sb
      .from('staff_roles').select('role, is_active').eq('user_id', loginUserId).maybeSingle();
    if (staffErr) throw staffErr;
    if (!staff) return json(403, { error: '不是内部员工' });
    if (staff.is_active === false) return json(403, { error: '账号已停用' });

    // ---------- 接待顾问归属：staffUserId 一定是员工UUID，绝对不能是客户数字ID ----------
    let staffUserId: string;
    if (staff.role === '销售顾问') {
      staffUserId = loginUserId;
    } else {
      const requestedRaw = order_data.staff_user_id;
      const requested = requestedRaw ?? loginUserId;

      // 【加固】指定接待顾问必须是合法UUID
      if (String(requested) !== String(loginUserId)) {
        if (!UUID_RE.test(String(requested))) {
          return bad(`指定接待顾问ID不是合法UUID：${requested}，员工ID是UUID，不是客户数字ID`);
        }
        const { data: target } = await sb.from('staff_roles')
          .select('user_id, is_active').eq('user_id', requested).maybeSingle();
        if (!target) return bad('指定的接待顾问不存在');
        if (target.is_active === false) return bad('指定的接待顾问已停用');
      }
      staffUserId = String(requested);
    }
    // 兜底二次校验：接待顾问必须是UUID
    if (!UUID_RE.test(staffUserId)) {
      return bad(`接待顾问ID非法，不是UUID：${staffUserId}`);
    }

    // ---------- 客户校验（cid 是数字客户ID） ----------
    const { data: cust, error: custErr } = await sb
      .from('customers').select('id, is_deleted, owner_id').eq('id', cid).maybeSingle();
    if (custErr) throw custErr;
    if (!cust) return bad('客户不存在');
    if (cust.is_deleted === true) return bad('客户已删除，无法开单');

    // 业务规则：销售只能给自己名下客户开单
    if (staff.role === '销售顾问' && cust.owner_id && String(cust.owner_id) !== String(loginUserId)) {
      return json(403, { error: '只能给自己名下客户开单' });
    }

    // ---------- 订单字段校验 ----------
    const status = String(order_data.status || '');
    if (!ALLOWED_STATUSES.has(status)) return bad('非法的订单状态（仅允许草稿 / 待审核）');
    const statusCn = status === 'draft' ? '草稿' : status === 'pending_review' ? '待审核' : status;

    const orderDateStr = String(order_data.order_date || '');
    const od = new Date(orderDateStr);
    if (!orderDateStr || isNaN(od.getTime())) return bad('订单日期非法');
    if (Math.abs(Date.now() - od.getTime()) > 5 * 365 * 24 * 3600 * 1000) return bad('订单日期超出合理范围（±5年）');

    const originalAmount = num(order_data.original_amount);
    const tradeInAmount  = num(order_data.trade_in_amount) ?? 0;
    const roundingAmount = num(order_data.rounding_amount) ?? 0;
    const pointsDiscount = num(order_data.points_discount_amount) ?? 0;
    const totalAmount   = num(order_data.total_amount);
    const pointsDeducted = num(order_data.points_deducted) ?? 0;
    const tradeInWeight  = num(order_data.trade_in_weight) ?? 0;
    const roundingStrategy = String(order_data.rounding_strategy || 'none');
    if (!ALLOWED_ROUNDING.has(roundingStrategy)) return bad('非法的取整方式（仅允许 none/down/up/round）');

    if (originalAmount === null || originalAmount < 0) return bad('original_amount 非法');
    if (totalAmount === null || totalAmount < 0) return bad('total_amount 非法');
    if (tradeInAmount < 0 || pointsDiscount < 0 || pointsDeducted < 0 || tradeInWeight < 0)
      return bad('抵扣类字段不能为负');
    if (Math.abs(roundingAmount) > originalAmount) return bad('抹零/进位金额超出合理范围');
    if (totalAmount > originalAmount + 1) return bad('total_amount 不能大于 original_amount');
    if (tradeInAmount + Math.max(roundingAmount, 0) + pointsDiscount > originalAmount + 0.01)
      return bad('各项抵扣合计不能超过商品原价');

    // ---------- 明细校验清洗 ----------
    const cleanItems: Array<Record<string, unknown>> = [];
    let itemsSubtotal = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {};
      const tag = `第 ${i + 1} 行`;
      const name = String(it.product_name || '').trim();
      if (!name) return bad(`${tag}商品名称不能为空`);
      const mode = String(it.pricing_mode || '');
      if (!ALLOWED_PRICING_MODES.has(mode)) return bad(`${tag}计价方式非法`);

      const unitPrice = num(it.unit_price);
      const subtotal = num(it.subtotal);
      const qty = num(it.quantity) ?? 0;
      const weightGram = num(it.weight_gram) ?? 0;
      const discountRate = num(it.discount_rate) ?? 10;
      const gramDiscount = num(it.gram_discount) ?? 0;
      const laborCost = num(it.labor_cost) ?? 0;

      if (unitPrice === null || unitPrice < 0) return bad(`${tag}单价非法`);
      if (subtotal === null || subtotal < 0) return bad(`${tag}小计非法`);
      if (mode === 'weight') {
        if (weightGram <= 0) return bad(`${tag}克重必须大于 0`);
        if (gramDiscount > unitPrice) return bad(`${tag}克减不能大于等于克单价`);
      } else {
        if (qty <= 0) return bad(`${tag}数量必须大于 0`);
        if (discountRate <= 0 || discountRate > 10) return bad(`${tag}折扣必须在 0.1 - 10 之间`);
      }
      itemsSubtotal += subtotal;
      cleanItems.push({
        product_name: name.slice(0, 200),
        product_moldno: it.product_moldno ? String(it.product_moldno).slice(0, 100) : null,
        pricing_mode: mode,
        quantity: qty,
        unit_price: unitPrice,
        weight_gram: weightGram,
        subtotal,
        discount_rate: discountRate,
        gram_discount: gramDiscount,
        labor_cost: laborCost,
      });
    }
    if (Math.abs(itemsSubtotal - originalAmount) > 1) {
      return bad(`商品明细合计(${itemsSubtotal.toFixed(2)})与 original_amount(${originalAmount.toFixed(2)})不一致`);
    }

    // ========== 业绩分配（commissions）校验清洗【重点加固：每一条staff_user_id强制UUID校验】 ==========
    const rawCommissions = Array.isArray(order_data.commissions)
      ? order_data.commissions
      : (Array.isArray((body as any).commissions) ? (body as any).commissions : null);

    let cleanCommissions: Array<Record<string, unknown>> = [];
    if (rawCommissions && rawCommissions.length > 0) {
      if (rawCommissions.length > 50) return bad('业绩分配人数过多（>50）');
      const seen = new Set<string>();
      let rateSum = 0;
      for (let i = 0; i < rawCommissions.length; i++) {
        const c = rawCommissions[i] || {};
        const tag = `业绩分配第 ${i + 1} 行`;
        const uid = String(c.staff_user_id || '').trim();
        // 【核心加固】佣金里的员工ID必须是UUID，拦截数字客户ID
        if (!UUID_RE.test(uid)) {
          return bad(`${tag}员工ID【${uid}】不是合法UUID，不要填入客户数字ID`);
        }
        if (seen.has(uid)) return bad(`${tag}接待顾问重复，请勿为同一人分配多次`);
        seen.add(uid);

        const rate = num(c.commission_rate);
        if (rate === null || rate < 0 || rate > 100) return bad(`${tag}分成比例必须在 0-100 之间`);
        rateSum += rate;

        const role = String(c.role || 'main');
        const roleSafe = ALLOWED_ROLES.has(role) ? role : 'main';

        cleanCommissions.push({
          staff_user_id: uid,
          commission_rate: round2(rate),
          commission_amount: num(c.commission_amount) ?? 0,
          role: roleSafe,
        });
      }
      if (Math.abs(rateSum - 100) > 0.01) {
        return bad(`业绩比例总和为 ${rateSum.toFixed(2)}%，必须等于 100%`);
      }

      const { data: validStaff, error: validErr } = await sb
        .from('staff_roles').select('user_id, is_active').in('user_id', Array.from(seen));
      if (validErr) throw validErr;
      const activeSet = new Set((validStaff || []).filter(s => s.is_active !== false).map(s => String(s.user_id)));
      for (const uid of seen) {
        if (!activeSet.has(uid)) return bad(`业绩分配中存在不存在或已停用的员工`);
      }

      // 业绩基数 = 原价 − 换货抵扣（2026-12-19 与开单页口径对齐）
      // 不能用 total_amount：那是「实收」，里面已经扣掉了积分抵现和抹零，
      // 积分/抹零只是收款方式，不该压低业绩，否则开单页显示 9000、入库变成 8950。
      // 回收款本来就不进 total_amount，所以这里天然不含回收。
      const base = Math.max(0, round2(originalAmount - tradeInAmount));
      let allocated = 0;
      cleanCommissions.forEach(c => {
        const amt = round2(base * (c.commission_rate as number) / 100);
        c.commission_amount = amt;
        allocated = round2(allocated + amt);
      });
      const diff = round2(base - allocated);
      if (Math.abs(diff) >= 0.01 && cleanCommissions.length > 0) {
        let maxIdx = 0, maxRate = -1;
        cleanCommissions.forEach((c, idx) => {
          if ((c.commission_rate as number) > maxRate) { maxRate = c.commission_rate as number; maxIdx = idx; }
        });
        cleanCommissions[maxIdx].commission_amount = round2((cleanCommissions[maxIdx].commission_amount as number) + diff);
      }
    } else {
      // 兜底默认佣金：再次校验 staffUserId 是UUID，杜绝混入客户ID
      if (!UUID_RE.test(staffUserId)) {
        return bad(`默认业绩分配的接待顾问ID不是UUID：${staffUserId}`);
      }
      cleanCommissions = [{
        staff_user_id: staffUserId,
        commission_rate: 100,
        // 与上面同一口径：原价 − 换货，不含积分抵现 / 抹零 / 回收
        commission_amount: Math.max(0, round2(originalAmount - tradeInAmount)),
        role: 'main',
      }];
    }

    const p_order = {
      order_no: order_id ? oldOrderNo : order_data.order_no,
      order_date: orderDateStr,
      total_amount: totalAmount,
      original_amount: originalAmount,
      trade_in_amount: tradeInAmount,
      trade_in_weight: tradeInWeight,
      trade_in_details: Array.isArray(order_data.trade_in_details) ? order_data.trade_in_details : [],
      rounding_amount: roundingAmount,
      rounding_strategy: roundingStrategy,
      points_deducted: Math.trunc(pointsDeducted),
      points_discount_amount: pointsDiscount,
      status: statusCn,
      remark: order_data.remark ? String(order_data.remark).slice(0, 2000) : null,
      staff_user_id: staffUserId,
      commissions: cleanCommissions,
    };

    let rpcData;
    let rpcErr;
    if (order_id) {
      const res = await sb.rpc('update_order_with_items', {
        p_order_id: order_id,
        p_customer_id: cid,
        p_order,
        p_items: cleanItems
      });
      rpcData = res.data;
      rpcErr = res.error;
    } else {
      const res = await sb.rpc('create_order_with_items', {
        p_customer_id: cid,
        p_order,
        p_items: cleanItems,
      });
      rpcData = res.data;
      rpcErr = res.error;
    }

    if (rpcErr) {
      console.error('rpc调用失败完整err:', JSON.stringify(rpcErr));
      const isConflict = /duplicate|unique|order_no/i.test(rpcErr.message || '');
      return json(isConflict ? 409 : 500, { error: rpcErr.message });
    }
    console.log('rpc原始返回：', JSON.stringify(rpcData));
    const orderId = rpcData?.order_id;
    const orderNo = order_id ? oldOrderNo : rpcData?.order_no;
    if (!orderId) {
      console.error('RPC 返回异常，rpcData:', rpcData);
      return json(500, { error: '订单返回异常：缺少订单ID' });
    }

    const { error: updErr } = await sb.from('customers').update({ last_visit_staff_id: staffUserId }).eq('id', cid);
    if (updErr) console.error('更新 last_visit_staff_id 失败:', updErr);

    return json(200, { success: true, order: { id: orderId, order_no: orderNo } });
  } catch (e) {
    console.error('顶层捕获异常：', e);
    return json(500, { error: (e as Error).message });
  }
});
