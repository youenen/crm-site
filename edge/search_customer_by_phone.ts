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

// 内存限流：同一用户1分钟内最多查10次
const rateMap = new Map<string, { count: number; resetAt: number }>();

function checkRate(uid: string): boolean {
  const now = Date.now();
  const rec = rateMap.get(uid);

  // 顺便清理所有过期 key（防止 Map 无限增长）
  for (const [k, v] of rateMap) {
    if (now > v.resetAt) rateMap.delete(k);
  }

  if (!rec || now > rec.resetAt) {
    rateMap.set(uid, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (rec.count >= 10) return false;
  rec.count++;
  return true;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  try {
    const { phone, member_no } = await req.json();
    const token = req.headers.get('authorization')?.replace('Bearer ', '');
    if (!token) return new Response(JSON.stringify({ error: "未登录" }), { status: 401, headers: corsHeaders });

    // 1. 校验登录用户
    const authClient = createClient(supabaseUrl, anonKey);
    const { data: { user }, error: authErr } = await authClient.auth.getUser(token);
    if (authErr || !user) return new Response(JSON.stringify({ error: "token无效" }), { status: 401, headers: corsHeaders });

    // 2. 校验是内部员工，且账号未停用
    const sb = createClient(supabaseUrl, serviceKey);
    const { data: staff } = await sb.from('staff_roles').select('role, full_name, is_active').eq('user_id', user.id).maybeSingle();
    if (!staff) return new Response(JSON.stringify({ error: "不是内部员工" }), { status: 403, headers: corsHeaders });
    if (staff.is_active === false) {
      return new Response(JSON.stringify({ error: "账号已停用，请联系管理员" }), { status: 403, headers: corsHeaders });
    }

    // 3. 限流
    if (!checkRate(user.id)) {
      return new Response(JSON.stringify({ error: "查询过于频繁，请1分钟后再试" }), { status: 429, headers: corsHeaders });
    }

    // 4. 参数校验
    if (!phone && !member_no) {
      return new Response(JSON.stringify({ error: "请传入手机号或会员号" }), { status: 400, headers: corsHeaders });
    }
    if (phone && !/^1\d{10}$/.test(phone)) {
      return new Response(JSON.stringify({ error: "手机号格式不正确" }), { status: 400, headers: corsHeaders });
    }

    // 5. 精确查询（service_role 绕过 RLS）
    let q = sb.from('customers').select('*');
    if (phone) q = q.eq('phone', phone);
    if (member_no) q = q.eq('member_card_no', member_no);
    const { data: cust, error: qErr } = await q.limit(1).maybeSingle();

    // 补归属顾问姓名
    let ownerName = null;
    if (cust?.owner_id) {
      const { data: owner } = await sb
        .from('staff_roles')
        .select('full_name')
        .eq('user_id', cust.owner_id)
        .maybeSingle();
      ownerName = owner?.full_name || null;
    }
    const payload = cust ? { ...cust, owner_name: ownerName } : null;

    // 6. 写审计日志
    await sb.from('customer_query_logs').insert([{
      operator_id: user.id,
      operator_name: staff.full_name,
      query_phone: phone || null,
      query_member_no: member_no || null,
      found: !!cust,
      customer_id: cust?.id || null,
      created_at: new Date().toISOString()
    }]);

    if (qErr || !cust) {
      return new Response(JSON.stringify({ data: null, msg: "未找到该客户" }), { headers: corsHeaders });
    }

    return new Response(JSON.stringify({ data: payload }), { headers: corsHeaders });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: corsHeaders });
  }
});