import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// 🛡️ 权限矩阵：定义谁能干什么
// delete 收窄到超管：店长删号会把 Auth 账号一起删掉，删错了没法恢复
const PERMISSIONS: Record<string, string[]> = {
  'list':           ['超级管理员', '店长', '销售顾问'],
  'create':         ['超级管理员', '店长'],
  'update':         ['超级管理员', '店长'],
  'update_email':   ['超级管理员', '店长'],
  'reset_password': ['超级管理员', '店长'],
  'delete':         ['超级管理员'],
};

// 角色等级：只能操作「比自己低」的账号
const RANK: Record<string, number> = {
  '超级管理员': 100,
  '店长': 80,
  '财务': 50,
  '销售顾问': 50,
};
const rankOf = (r?: string | null) => RANK[r || ''] ?? 0;

function resp(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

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
    if (!token) return resp(401, { error: '未登录，缺少 Token' });

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')!;

    // 用 Anon Key 和 Token 验证当前是谁
    const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey);
    const { data: { user }, error: authErr } = await supabaseAuth.auth.getUser(token);
    if (authErr || !user) return resp(401, { error: 'Token 无效或已过期' });

    // 用 Service Role 获取操作者角色
    const supabase = createClient(supabaseUrl, supabaseKey);
    const { data: operatorInfo } = await supabase
      .from('staff_roles')
      .select('role, is_active, full_name')
      .eq('user_id', user.id)
      .single();

    if (!operatorInfo) return resp(403, { error: '未分配员工角色' });

    // 停用账号：数据库标记 false 不代表不能调接口，入口这里必须自己拦
    if (operatorInfo.is_active === false) return resp(403, { error: '账号已停用，请联系管理员' });

    const operatorRole = operatorInfo.role;
    const operatorRank = rankOf(operatorRole);

    // 拦截越权操作
    const allowRoles = PERMISSIONS[action];
    if (!allowRoles || !allowRoles.includes(operatorRole)) {
      return resp(403, { error: `越权操作：${operatorRole} 无权执行 ${action}` });
    }

    // 敏感操作写审计日志，失败不影响主流程
    const audit = async (op: string, desc: string) => {
      try {
        await supabase.from('operation_logs').insert({
          operator_user_id: user.id, op_type: `staff_manager_${op}`, op_desc: desc,
        });
      } catch (e) { console.warn('[staff_manager] 审计写入失败', (e as Error).message); }
    };

    // 取目标员工，顺便统一做「能否操作这个人」的判断
    const loadTarget = async (id: string, byUser?: string) => {
      const q = supabase.from('staff_roles').select('*');
      const { data, error } = byUser
        ? await q.eq('user_id', byUser).maybeSingle()
        : await q.eq('id', id).maybeSingle();
      if (error) throw new Error('读取员工失败：' + error.message);
      if (!data) throw new Error('未找到该员工');
      return data;
    };

    const assertCanOperate = (target: any) => {
      if (target.user_id && target.user_id === user.id) throw new Error('不能对自己执行该操作');
      if (rankOf(target.role) >= operatorRank) {
        throw new Error(`无权操作「${target.role}」账号，只能操作权限低于自己的员工`);
      }
    };

    // ==========================================
    // 2. 业务逻辑处理
    // ==========================================

    // --- 列表查询 ---
    if (action === 'list') {
      let query = supabase.from('staff_roles').select('*').order('created_at', { ascending: false });
      if (operatorRole !== '超级管理员') {
        query = query.in('role', ['店长', '销售顾问']);
      }
      const { data, error } = await query;
      if (error) throw error;
      return resp(200, { data });
    }

    // --- 创建员工 ---
    if (action === 'create') {
      const { name, email, password, role, phone } = params;
      if (!name || !email || !password || !role) throw new Error('必填项缺失');
      if (password.length < 6) throw new Error('密码至少6位');
      if (!RANK[role]) throw new Error('角色不合法');

      // 只能建不高于自己的角色：店长建不出店长，更建不出超管；超管可以再建超管
      if (rankOf(role) > operatorRank) throw new Error(`无权创建「${role}」账号`);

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
      await audit('create', `新建员工 ${name}（${role}）`);
      return resp(200, { success: true, message: '员工创建成功' });
    }

    // --- 更新基本信息 ---
    if (action === 'update') {
      const { id, name, role, phone } = params;
      const target = await loadTarget(id);
      assertCanOperate(target);

      const updateData: Record<string, any> = {};
      if (name) updateData.full_name = name;
      if (phone !== undefined) updateData.phone = phone || '';

      if (role && role !== target.role) {
        if (operatorRole !== '超级管理员') throw new Error('只有超级管理员可以调整员工角色');
        if (!RANK[role]) throw new Error('角色不合法');
        if (rankOf(role) > operatorRank) throw new Error('不能授予高于自己的角色');
        updateData.role = role;
      }

      if (Object.keys(updateData).length === 0) throw new Error('没有可更新的字段');

      const { error } = await supabase.from('staff_roles').update(updateData).eq('id', id);
      if (error) throw new Error('数据库更新失败：' + error.message);

      if (name) {
        await supabase.auth.admin.updateUserById(target.user_id, { user_metadata: { full_name: name } }).catch(() => {});
      }
      if (updateData.role) await audit('update', `修改员工 ${target.full_name} 角色：${target.role} → ${updateData.role}`);
      return resp(200, { success: true, message: '更新成功' });
    }

    // --- 修改邮箱 ---
    if (action === 'update_email') {
      const { id, new_email } = params;
      if (!id || !new_email) throw new Error('缺少参数');

      const target = await loadTarget(id);
      assertCanOperate(target);
      if (!target.user_id) throw new Error('未找到关联账号');

      const { error: emailErr } = await supabase.auth.admin.updateUserById(target.user_id, { email: new_email });
      if (emailErr) throw new Error('修改邮箱失败: ' + emailErr.message);

      await supabase.from('staff_roles').update({ email: new_email }).eq('id', id);
      await audit('update_email', `修改员工 ${target.full_name} 登录邮箱`);
      return resp(200, { success: true, message: '邮箱已更新' });
    }

    // --- 👑 强制重置密码 ---
    if (action === 'reset_password') {
      const { user_id, new_password } = params;
      if (!user_id || !new_password) throw new Error('缺少参数');
      if (new_password.length < 6) throw new Error('密码至少6位');

      // 关键：不能给同级或更高权限的人重置密码，否则店长可以接管超管账号
      const target = await loadTarget('', user_id);
      assertCanOperate(target);

      const { error } = await supabase.auth.admin.updateUserById(user_id, { password: new_password });
      if (error) throw new Error('重置密码失败: ' + error.message);

      await audit('reset_password', `重置员工 ${target.full_name}（${target.role}）的登录密码`);
      return resp(200, { success: true, message: '密码已重置' });
    }

    // --- 删除员工 ---
    if (action === 'delete') {
      const { id } = params;
      const staff = await loadTarget(id);
      assertCanOperate(staff);

      const relatedTables = [
        { name: 'orders', fk_field: 'staff_user_id', fk_value: staff.user_id, label: '订单' },
        { name: 'customers', fk_field: 'owner_id', fk_value: staff.user_id, label: '归属的客户' }
      ];

      for (const table of relatedTables) {
        if (!table.fk_value) continue;
        const { count } = await supabase.from(table.name).select('*', { count: 'exact', head: true }).eq(table.fk_field, table.fk_value);
        if (count && count > 0) throw new Error(`无法删除：该员工名下仍有 ${table.label}`);
      }

      const { error: deleteDbErr } = await supabase.from('staff_roles').delete().eq('id', id);
      if (deleteDbErr) throw new Error('数据库记录删除失败');

      if (staff.user_id) {
        const { error: authDeleteErr } = await supabase.auth.admin.deleteUser(staff.user_id);
        if (authDeleteErr) {
          await supabase.from('staff_roles').insert(staff);
          throw new Error('Auth账号删除失败，数据已回滚');
        }
      }
      await audit('delete', `删除员工 ${staff.full_name}（${staff.role}）`);
      return resp(200, { success: true, message: '彻底删除成功' });
    }

    return resp(400, { error: '未知 action' });

  } catch (err) {
    console.error('Edge Function 异常:', (err as Error).message);
    return resp(500, { error: (err as Error).message });
  }
});