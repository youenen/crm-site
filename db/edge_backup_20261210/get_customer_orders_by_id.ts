import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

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

    // 查订单，联表客户信息
    let q = sb.from('orders').select(`
      id, order_no, order_date, total_amount, status, remark, created_at, staff_user_id,
      customers:customer_id ( id, name, phone )
    `).eq('customer_id', customer_id).order('created_at', { ascending: false });

    // 销售只能看到自己接待的订单；店长/超管看全部
    if (staff.role === '销售顾问') {
      q = q.eq('staff_user_id', user.id);
    }

    const { data: orders, error } = await q;
    if (error) throw error;

    return new Response(JSON.stringify({ data: orders || [] }), { headers: corsHeaders });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: corsHeaders });
  }
});
