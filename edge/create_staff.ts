import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');

if (!supabaseUrl || !supabaseKey || !supabaseAnonKey) {
  console.error('环境变量缺失');
  throw new Error('环境变量缺失');
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// 🛡️ 权限矩阵：定义谁能干什么
const PERMISSIONS: Record<string, string[]> = {
  'list':           ['超级管理员', '店长', '销售顾问'],
  'create':         ['超级管理员', '店长'],
  'update':         ['超级管理员', '店长'],
  'update_email':   ['超级管理员', '店长'],
  'reset_password': ['超级管理员', '店长'], // 👈 新增：重置密码
  'delete':         ['超级管理员', '店长'],
};

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: corsHeaders });

  try {
    const body = await req.json();
    const { action, ...params } = body;

    // ==========================================
    // 1. 严格鉴权：验证 Token 并获取操作者信息
    // ==========================================
    const token = req.headers.get('authorization')?.replace('Bearer ', '');
    if (!token) {
      return new Response(JSON.stringify({ error: '未登录，缺少 Token' }), { status: 401, headers: corsHeaders });
    }

    // 用 Anon Key 和 Token 验证当前是谁
    const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey);
    const { data: { user }, error: authErr } = await supabaseAuth.auth.getUser(token);
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: 'Token 无效或已过期' }), { status: 401, headers: corsHeaders });
    }

    // 用 Service Role 获取操作者角色
    const supabase = createClient(supabaseUrl, supabaseKey);
    const { data: operatorInfo } = await supabase.from('staff_roles').select('role').eq('user_id', user.id).single();
    
    if (!operatorInfo) {
      return new Response(JSON.stringify({ error: '未分配员工角色' }), { status: 403, headers: corsHeaders });
    }
    const operatorRole = operatorInfo.role;

    // 拦截越权操作
    const allowRoles = PERMISSIONS[action];
    if (!allowRoles || !allowRoles.includes(operatorRole)) {
      return new Response(JSON.stringify({ error: `越权操作：${operatorRole} 无权执行 ${action}` }), { status: 403, headers: corsHeaders });
    }

    // ==========================================
    // 2. 业务逻辑处理
    // ==========================================

    // --- 列表查询 ---
    if (action === 'list') {
      let query = supabase.from('staff_roles').select('*').order('created_at', { ascending: false });
      if (operatorRole !== '超级管理员') {
        query = query.in('role', ['店长', '销售顾问']); // 非超管看不到超管列表
      }
      const { data, error } = await query;
      if (error) throw error;
      return new Response(JSON.stringify({ data }), { headers: corsHeaders });
    }

    // --- 创建员工 ---
    if (action === 'create') {
      const { name, email, password, role, phone } = params;
      if (!name || !email || !password || !role) throw new Error('必填项缺失');
      if (password.length < 6) throw new Error('密码至少6位');
      
      // 只有超管能建超管
      if (role === '超级管理员' && operatorRole !== '超级管理员') throw new Error('无权创建超管');

      const { data: authData, error: authError } = await supabase.auth.admin.createUser({
        email, password, email_confirm: true, user_metadata: { full_name: name }
      });
      if (authError) throw new Error(authError.message);
      if (!authData?.user?.id) throw new Error('Auth 数据异常');

      const { error: dbError } = await supabase.from('staff_roles').insert({
        user_id: authData.user.id, full_name: name, email, role, phone: phone || ''
      });
      
      if (dbError) {
        await supabase.auth.admin.deleteUser(authData.user.id).catch(() => {}); // 回滚
        throw new Error('写入数据库失败: ' + dbError.message);
      }
      return new Response(JSON.stringify({ success: true, message: '员工创建成功' }), { headers: corsHeaders });
    }

    // --- 更新基本信息 ---
    if (action === 'update') {
      const { id, name, role, phone } = params;
      
      // 店长不能改角色
      if (operatorRole === '店长' && role) throw new Error('店长不允许修改员工角色');

      const updateData: Record<string, any> = {};
      if (name) updateData.full_name = name;
      if (phone !== undefined) updateData.phone = phone || '';
      if (operatorRole === '超级管理员' && role) updateData.role = role;

      const { error } = await supabase.from('staff_roles').update(updateData).eq('id', id);
      if (error) throw new Error('数据库更新失败');

      if (name) {
        const { data: staff } = await supabase.from('staff_roles').select('user_id').eq('id', id).single();
        if (staff?.user_id) {
          await supabase.auth.admin.updateUserById(staff.user_id, { user_metadata: { full_name: name } }).catch(() => {});
        }
      }
      return new Response(JSON.stringify({ success: true, message: '更新成功' }), { headers: corsHeaders });
    }

    // --- 修改邮箱 ---
    if (action === 'update_email') {
      const { id, new_email } = params;
      if (!id || !new_email) throw new Error('缺少参数');
      
      const { data: staff } = await supabase.from('staff_roles').select('user_id').eq('id', id).single();
      if (!staff?.user_id) throw new Error('未找到关联账号');

      const { error: authErr } = await supabase.auth.admin.updateUserById(staff.user_id, { email: new_email });
      if (authErr) throw new Error('修改邮箱失败: ' + authErr.message);

      await supabase.from('staff_roles').update({ email: new_email }).eq('id', id);
      return new Response(JSON.stringify({ success: true, message: '邮箱已更新' }), { headers: corsHeaders });
    }

    // --- 👑 强制重置密码 ---
    if (action === 'reset_password') {
      const { user_id, new_password } = params;
      if (!user_id || !new_password) throw new Error('缺少参数');
      if (new_password.length < 6) throw new Error('密码至少6位');

      const { error } = await supabase.auth.admin.updateUserById(user_id, { password: new_password });
      if (error) throw new Error('重置密码失败: ' + error.message);

      return new Response(JSON.stringify({ success: true, message: '密码已重置' }), { headers: corsHeaders });
    }

    // --- 删除员工 (保留原有的安全检查与回滚机制) ---
    if (action === 'delete') {
      const { id } = params;
      const { data: staff, error: staffErr } = await supabase.from('staff_roles').select('*').eq('id', id).single();
      if (staffErr || !staff) throw new Error('未找到员工');

      // 业务数据关联检查
      const relatedTables = [
        { name: 'orders', fk_field: 'staff_user_id', fk_value: staff.user_id, label: '订单' },
        { name: 'customers', fk_field: 'owner_id', fk_value: staff.user_id, label: '归属的客户' }
      ];
      
      for (const table of relatedTables) {
        if (!table.fk_value) continue;
        const { count } = await supabase.from(table.name).select('*', { count: 'exact', head: true }).eq(table.fk_field, table.fk_value);
        if (count && count > 0) throw new Error(`无法删除：该员工名下仍有 ${table.label}`);
      }

      // 删除 DB
      const { error: deleteDbErr } = await supabase.from('staff_roles').delete().eq('id', id);
      if (deleteDbErr) throw new Error('数据库记录删除失败');

      // 删除 Auth (带回滚)
      if (staff.user_id) {
        const { error: authDeleteErr } = await supabase.auth.admin.deleteUser(staff.user_id);
        if (authDeleteErr) {
          await supabase.from('staff_roles').insert(staff); // 失败则写回
          throw new Error('Auth账号删除失败，数据已回滚');
        }
      }
      return new Response(JSON.stringify({ success: true, message: '彻底删除成功' }), { headers: corsHeaders });
    }

    return new Response(JSON.stringify({ error: '未知 action' }), { status: 400, headers: corsHeaders });

  } catch (err) {
    console.error('Edge Function 异常:', err.message);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
  }
});