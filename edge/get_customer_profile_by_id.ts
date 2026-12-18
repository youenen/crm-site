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

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  try {
    const { customer_id } = await req.json();
    if (!customer_id) return new Response(JSON.stringify({ error: "缺少customer_id" }), { status: 400, headers: corsHeaders });

    const token = req.headers.get('authorization')?.replace('Bearer ', '');
    if (!token) return new Response(JSON.stringify({ error: "未登录" }), { status: 401, headers: corsHeaders });

    const authClient = createClient(supabaseUrl, anonKey);
    const { data: { user }, error: authErr } = await authClient.auth.getUser(token);
    if (authErr || !user) return new Response(JSON.stringify({ error: "token无效" }), { status: 401, headers: corsHeaders });

    const sb = createClient(supabaseUrl, serviceKey);
    const { data: staff } = await sb.from('staff_roles').select('role').eq('user_id', user.id).maybeSingle();
    if (!staff) return new Response(JSON.stringify({ error: "不是内部员工" }), { status: 403, headers: corsHeaders });

    // 1. 客户基础信息
    const { data: customer, error: custErr } = await sb.from('customers').select('*').eq('id', customer_id).maybeSingle();
    if (custErr) throw custErr;
    if (!customer) return new Response(JSON.stringify({ error: "客户不存在" }), { status: 404, headers: corsHeaders });

    // 销售权限校验
    if (staff.role === '销售顾问') {
      const isOwner = customer.owner_id === user.id;
      const { data: myOrder } = await sb.from('orders')
        .select('id').eq('customer_id', customer_id).eq('staff_user_id', user.id).limit(1).maybeSingle();
      if (!isOwner && !myOrder) {
        return new Response(JSON.stringify({ error: "您未接待过此客户，无权查看画像" }), { status: 403, headers: corsHeaders });
      }
    }

    // 2. 跟进记录
    const { data: visits, error: visitErr } = await sb
      .from('followups')
      .select('*')
      .eq('customer_id', customer_id)
      .order('created_at', { ascending: false });
    if (visitErr) throw visitErr;

    // 3. 转移日志（直接读本表冗余字段，不联表）
    const { data: transferLogs, error: transferErr } = await sb
      .from('customer_transfer_logs')
      .select('*')
      .eq('customer_id', customer_id)
      .order('created_at', { ascending: false });
    if (transferErr) throw transferErr;

    return new Response(JSON.stringify({
      customer,
      visits: visits || [],
      transferLogs: transferLogs || []
    }), { headers: corsHeaders });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: corsHeaders });
  }
});
