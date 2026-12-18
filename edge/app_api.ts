import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function localDateStr(d: Date | null): string | null {
  if (!d) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function bad(msg: string) { return json(400, { error: msg }); }
function forbidden(msg: string) { return json(403, { error: msg, code: 'FORBIDDEN' }); }
function serverErr(msg: string) { return json(500, { error: msg }); }

// 数据库底层错误只记到服务端日志，客户端回通用文案：
// PostgREST 的 error.message 常带表名、约束名、SQL 片段，直接回显等于免费送攻击面。
function dbErr(e: any, scene = '操作'): string {
  try { console.error(`[${scene}] 数据库错误:`, e?.code, e?.message, e?.details, e?.hint); } catch (_) { }
  const code = String(e?.code || '');
  if (code === '23505') return `${scene}失败：数据重复，请检查是否已存在`;
  if (code === '23503') return `${scene}失败：关联数据不存在`;
  if (code === '23514') return `${scene}失败：数据不符合业务规则`;
  if (code === '42501') return `${scene}失败：权限不足`;
  return `${scene}失败，请稍后重试或联系管理员`;
}

const PERMISSIONS: Record<string, string[]> = {
  'customers_list': ['超级管理员', '店长', '销售顾问', '财务'],
  'customers_import': ['超级管理员', '店长', '销售顾问'],
  'customers_update': ['超级管理员', '店长'],
  'customers_delete': ['超级管理员'],
  'customers_export': ['超级管理员', '财务'],

  'scripts_list': ['超级管理员', '店长', '销售顾问'],
  'scripts_import': ['超级管理员', '店长', '销售顾问'],
  'scripts_update': ['超级管理员', '店长'],
  'scripts_delete': ['超级管理员'],
  'scripts_export': ['超级管理员'],

  'staff_list': ['超级管理员', '店长', '销售顾问', '财务'],
  'staff_create': ['超级管理员', '店长'],
  'staff_update': ['超级管理员', '店长'],
  'staff_delete': ['超级管理员', '店长'],

  'orders_export': ['超级管理员', '财务'],
  'orders_transfer_staff': ['超级管理员', '店长'],
  'orders_create': ['超级管理员', '店长', '销售顾问'],

  'bi_cockpit_summary': ['超级管理员', '店长', '销售顾问', '财务'],
  'bi_summary': ['超级管理员', '店长', '财务', '销售顾问'],
  'bi_export_customer_bi': ['超级管理员', '店长', '财务'],
  'bi_order_trend': ['超级管理员', '店长', '财务'],
  'bi_customer_lifecycle': ['超级管理员', '店长', '财务'],
  'bi_rfm_stat': ['超级管理员', '店长', '财务'],
  'bi_staff_commission_summary': ['超级管理员', '店长', '财务'],
  'bi_sop_tasks': ['超级管理员', '店长', '销售顾问', '财务'],
  'bi_source_stat': ['超级管理员', '店长', '财务'],
  'bi_gold_sales': ['超级管理员', '店长', '财务'],
  'bi_rank_board': ['超级管理员', '店长', '销售顾问', '财务'],
  'bi_cockpit_bundle': ['超级管理员', '店长', '销售顾问', '财务'],

  'report_get_commission_report': ['超级管理员', '店长', '财务', '销售顾问'],
  'report_export_commission_report': ['超级管理员', '店长', '财务'],

  'after_sales_ticket_create': ['超级管理员', '店长', '销售顾问'],
  'after_sales_ticket_accept': ['超级管理员', '店长', '销售顾问'],
  'after_sales_ticket_finish': ['超级管理员', '店长', '销售顾问'],
  'after_sales_ticket_complete': ['超级管理员', '店长', '销售顾问'],
  'after_sales_ticket_cancel': ['超级管理员', '店长', '销售顾问'],
  'after_sales_ticket_update': ['超级管理员', '店长', '销售顾问'],
  'after_sales_ticket_list': ['超级管理员', '店长', '销售顾问', '财务'],
  'after_sales_ticket_detail': ['超级管理员', '店长', '销售顾问', '财务'],
  'after_sales_get_order_simple': ['超级管理员', '店长', '销售顾问'],
  'after_sales_create_aftersale': ['超级管理员', '店长', '销售顾问'],

  'orders_search_simple': ['超级管理员', '店长', '销售顾问', '财务'],

  'after_sales_aftersale_create': ['超级管理员', '店长', '销售顾问'],
  'after_sales_aftersale_update': ['超级管理员', '店长'],
  'after_sales_aftersale_list': ['超级管理员', '店长', '销售顾问', '财务'],
  'after_sales_aftersale_detail': ['超级管理员', '店长', '销售顾问', '财务'],
  'after_sales_aftersale_audit': ['超级管理员', '店长', '财务'],
  'after_sales_ticket_board': ['超级管理员', '店长', '销售顾问', '财务'],
};

// 角色等级：只允许操作「比自己低」的账号，防止店长动超管、超管误伤自己
const ROLE_RANK: Record<string, number> = {
  '超级管理员': 100,
  '店长': 80,
  '财务': 50,
  '销售顾问': 50,
};
const rankOf = (r?: string | null) => ROLE_RANK[r || ''] ?? 0;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

function esc(v: any) {
  const val = v ?? '';
  if (typeof val === 'number') return `"${Number(val).toFixed(2)}"`;
  return `"${String(val).replace(/"/g, '""')}"`;
}

async function addOpLog(supabaseAdmin: any, uid: string, op_type: string, op_desc: string) {
  try {
    await supabaseAdmin.from('operation_logs').insert({
      operator_user_id: uid,
      op_type,
      op_desc,
    });
  } catch (logErr) {
    console.warn('[操作日志] 写入失败', logErr);
  }
}

/**
 * 退款上限校验已下沉到数据库原子函数（db/fix_round5_refund_atomic_20261212.sql）：
 *   create_aftersale_with_guard / update_aftersale_with_guard
 * 原因：Edge 的「先查已退 → 再写入」是两步，并发请求可能都通过校验后各自写入，
 * 造成同一原单累计超额退款（TOCTOU）。数据库函数用 SELECT ... FOR UPDATE 锁住
 * 原订单行，把查+校验+写放进同一事务，并发退款串行化；客户端金额只当申请值。
 * 上限口径：min(原单实付 − 该单已退金额, 退货明细金额合计)，驳回单不算占用。
 */

serve(async (req) => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return json(500, { error: "缺少Supabase环境变量" });
  }

  const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey);
  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return json(401, { message: '未提供有效的认证 Token', code: 'NO_TOKEN' });
    }
    const token = authHeader.replace('Bearer ', '');

    const { data: userData, error: authError } = await supabaseAuth.auth.getUser(token);
    if (authError || !userData?.user) return json(401, { message: 'Token 验证失败或已过期', code: 'BAD_TOKEN' });
    const userId = userData.user.id;

    const { data: staffData, error: staffError } = await supabaseAdmin
      .from('staff_roles')
      .select('role, monthly_target, staff_target_weight, staff_target_piece, full_name, phone, is_active')
      .eq('user_id', userId)
      .single();
    if (staffError || !staffData) return json(403, { message: '当前登录账号未匹配到员工角色，请联系管理员', code: 'NO_ROLE' });

    const userRole = staffData.role;
    const userName = staffData.full_name;

    // 停用账号一律拒之门外。只把 staff_roles.is_active 改成 false 是不够的：
    // Auth 那边的会话还在，旧 token 依然能调接口，所以入口必须自己拦一道。
    if (staffData.is_active === false) {
      return json(403, { message: '账号已停用，请联系管理员', code: 'ACCOUNT_DISABLED' });
    }

    const body = await req.json();
    const { module, action } = body;

    if (module && action) {
      const permissionKey = `${module}_${action}`;
      const allowedRoles = PERMISSIONS[permissionKey];
      if (!allowedRoles || !allowedRoles.includes(userRole)) {
        return json(403, {
          error: `权限不足：${userRole} 无权执行 ${module} 的 ${action} 操作`,
          code: 'FORBIDDEN',
        });
      }
    }

    // ================= 4. 业务分支 =================

    // 【模块 1：customers】
    if (module === 'customers') {
      if (action === 'list') {
        const { keyword } = body;
        // 剥掉 PostgREST 语法字符，防止 keyword 篡改过滤条件
        const safe = String(keyword || '').trim().replace(/[(),.!*%]/g, '');
        if (safe.length < 2) return json(200, { result: [] });

        let q = supabaseAdmin.from('customers')
          .select('id, name, phone, current_points')
          .eq('is_deleted', false)
          .or(`name.ilike.%${safe}%,phone.ilike.%${safe}%`);

        // 这个接口只负责「本人客户」的姓名/号码模糊查（售后页搜索框用）。
        // 查他人客户统一走 search_customer_by_phone：精确手机号 + 限流 + 审计。
        if (userRole === '销售顾问') {
          q = q.or(`owner_id.eq.${userId},last_visit_staff_id.eq.${userId}`);
        }

        const { data, error } = await q.limit(20);
        if (error) throw error;
        return json(200, { result: data });
      }
      if (action === 'update') {
        const { id } = body;
        if (!id) return bad('缺少客户ID');
        // 白名单：只允许更新客户资料字段，避免 module/action 被当作列名写入，
        // 同时防止越权修改积分、消费额、生命周期、归属等系统字段
        const ALLOWED_FIELDS = [
          'name', 'phone', 'wechat_id', 'birthday', 'anniversary',
          'wedding_status', 'budget', 'native_place', 'address',
          'remark', 'source', 'next_follow_date',
        ];
        const updateData: Record<string, any> = {};
        for (const key of ALLOWED_FIELDS) {
          if (body[key] !== undefined) updateData[key] = body[key];
        }
        if (Object.keys(updateData).length === 0) return bad('没有可更新的字段');
        const { error } = await supabaseAdmin.from('customers').update(updateData).eq('id', id);
        if (error) throw error;
        return json(200, { success: true, message: '会员更新成功' });
      }
      if (action === 'export') {
        const { data: custList, error } = await supabaseAdmin
          .from('customers')
          .select('*')
          .eq('is_deleted', false)
          .order('created_at', { ascending: false });
        if (error) throw error;
        if (!custList || custList.length === 0) return bad('暂无客户数据');

        try {
          await supabaseAdmin.from('operation_logs').insert({
            operator_user_id: userId,
            op_type: 'customers_export',
            op_desc: `导出客户，共${custList.length}条`,
          });
        } catch (logErr) { console.warn('[客户导出] 审计失败', logErr); }

        const header = [
          'ID', '姓名', '手机号', '归属顾问ID', '生命周期', 'RFM', '客户来源',
          '累计消费', '订单数', '当前积分', '总获得积分', '最近到店日期', '生日', '纪念日',
          '婚况', '预算', '籍贯', '住址', '微信号', '会员卡号', '推荐人客户ID', '备注', '下次跟进日期',
        ];
        let csv = '\uFEFF' + header.map(esc).join(',') + '\r\n';
        for (const c of custList) {
          const line = [
            String(c.id), c.name, c.phone, c.owner_id, c.lifecycle, c.rfm, c.source,
            c.total_spend, c.order_count, c.current_points, c.total_points_earned,
            c.last_visit, c.birthday, c.anniversary, c.wedding_status, c.budget,
            c.native_place, c.address, c.wechat_id, c.member_card_no,
            c.referrer_customer_id, c.remark, c.next_follow_date,
          ].map(esc).join(',');
          csv += line + '\r\n';
        }
        return json(200, { success: true, csvContent: csv, filename: `客户数据_${localDateStr(new Date())}.csv` });
      }
    }

    // 【模块 2：scripts】
    if (module === 'scripts') {
      if (action === 'list') {
        const { data, error } = await supabaseAdmin.from('scripts').select('*');
        if (error) throw error;
        return json(200, { data });
      }
      if (action === 'export') {
        const { data: scripts, error } = await supabaseAdmin
          .from('scripts')
          .select('title,category,content,tags')
          .order('created_at', { ascending: false });
        if (error) throw error;
        if (!scripts || scripts.length === 0) return bad('暂无话术数据');

        try {
          await supabaseAdmin.from('operation_logs').insert({
            operator_user_id: userId,
            op_type: 'scripts_export',
            op_desc: `导出话术库，共${scripts.length}条`,
          });
        } catch (logErr) { console.warn('[话术导出] 审计失败', logErr); }

        const header = ['标题', '分类', '内容', '标签'];
        let csv = '\uFEFF' + header.map(esc).join(',') + '\r\n';
        for (const s of scripts) {
          const tagStr = Array.isArray(s.tags) ? s.tags.join('、') : (s.tags ?? '');
          const line = [s.title, s.category, s.content, tagStr].map(esc).join(',');
          csv += line + '\r\n';
        }
        return json(200, { success: true, csvContent: csv, filename: `话术库_${localDateStr(new Date())}.csv` });
      }
    }

    // 【模块 3：staff】
    if (module === 'staff') {
      if (action === 'list') {
        // 与 staff_manager 的 list 保持一致：非超管看不到超管行，且只返回界面需要的列。
        // 否则销售/财务能拿到全量员工（含超管的 user_id、email、phone），为冒充/爆破提供素材。
        let q = supabaseAdmin.from('staff_roles')
          .select('id, user_id, role, full_name, email, phone, is_active, created_at');
        if (userRole !== '超级管理员') q = q.in('role', ['店长', '销售顾问']);
        const { data, error } = await q;
        if (error) throw error;
        return json(200, { data });
      }
      if (action === 'update') {
        const { id, user_id, role, name, phone, is_active } = body;
        const targetUid = user_id || id;
        if (!targetUid) return bad('缺少目标员工');
        if (targetUid === userId) return forbidden('不能在这里修改自己的账号，请到「我的」里改');

        const { data: target, error: tErr } = await supabaseAdmin
          .from('staff_roles')
          .select('user_id, role, full_name, is_active')
          .eq('user_id', targetUid)
          .maybeSingle();
        if (tErr) throw tErr;
        if (!target) return bad('目标员工不存在');

        // 只能改比自己权限低的人：店长不能改超管，超管不能改另一个超管
        if (rankOf(target.role) >= rankOf(userRole)) {
          return forbidden(`无权修改「${target.role}」账号`);
        }

        // 逐字段白名单，避免把没传的字段写成 null
        const updateData: Record<string, any> = {};
        if (name !== undefined) updateData.full_name = name;
        if (phone !== undefined) updateData.phone = phone;

        if (role !== undefined && role !== target.role) {
          if (userRole !== '超级管理员') return forbidden('只有超级管理员可以调整角色');
          if (!ROLE_RANK[role]) return bad('角色不合法');
          // 超管可以把人提成超管（同级），其他角色一律只能授予更低权限
          if (rankOf(role) > rankOf(userRole)) return forbidden('不能授予高于自己的角色');
          updateData.role = role;
        }

        if (is_active !== undefined) updateData.is_active = !!is_active;
        if (Object.keys(updateData).length === 0) return bad('没有可更新的字段');

        const { error } = await supabaseAdmin.from('staff_roles').update(updateData).eq('user_id', targetUid);
        if (error) throw error;

        // 停用/启用要与 Auth 账号同步，否则停用只是数据库里一个标记，
        // 对方拿着旧 token 照样能登录、照样能调接口。
        if (updateData.is_active !== undefined) {
          const { error: banErr } = await supabaseAdmin.auth.admin.updateUserById(targetUid, {
            ban_duration: updateData.is_active ? 'none' : '876000h',
          });
          if (banErr) {
            console.warn('[staff_update] Auth 封禁同步失败', banErr.message);
            return json(200, {
              success: true,
              warning: `员工信息已更新，但登录账号${updateData.is_active ? '解封' : '封禁'}失败：${banErr.message}`,
            });
          }
        }

        await addOpLog(supabaseAdmin, userId, 'staff_update',
          `更新员工 ${target.full_name || targetUid}：${Object.keys(updateData).join('、')}`);
        return json(200, { success: true, message: '员工信息更新成功' });
      }
    }

    // 【模块 4：orders】
    if (module === 'orders') {
      if (action === 'export') {
        const { dateFrom, dateTo, onlyAuditPass } = body;
        let q = supabaseAdmin
          .from('orders')
          .select(`
            id,order_no,order_date,status,total_amount,original_amount,
            rounding_amount,rounding_strategy,trade_in_amount,trade_in_weight,
            points_deducted,points_discount_amount,remark,is_settled,created_at,
            customer:customers!fk_orders_customer(name,phone),
            commission_items(commission_amount),
            staff_user_id
          `)
          .eq('is_deleted', false);
        if (onlyAuditPass) q = q.eq('status', '已完成');
        if (dateFrom) q = q.gte('order_date', dateFrom);
        if (dateTo) q = q.lte('order_date', dateTo);
        q = q.order('created_at', { ascending: false });

        const { data: orders, error } = await q;
        if (error) throw error;
        if (!orders || orders.length === 0) return bad('该时间段无订单数据');

        const staffIds = [...new Set((orders || []).map(o => o.staff_user_id).filter(Boolean))];
        const staffMap: Record<string, string> = {};
        if (staffIds.length > 0) {
          const { data: staffList } = await supabaseAdmin.from('staff_roles').select('user_id,full_name').in('user_id', staffIds);
          staffList?.forEach(s => { staffMap[s.user_id] = s.full_name; });
        }

        try {
          await supabaseAdmin.from('operation_logs').insert({
            operator_user_id: userId,
            op_type: 'orders_export',
            op_desc: `导出订单，dateFrom:${dateFrom ?? '全部'},dateTo:${dateTo ?? '全部'},仅已完成:${onlyAuditPass},共${orders?.length ?? 0}条`,
          });
        } catch (logErr) { console.warn('[订单导出] 审计失败', logErr); }

        const header = [
          '订单ID', '订单号', '订单日期', '订单状态', '订单总金额', '原始金额',
          '抹零金额', '抹零策略', '旧料抵扣金额', '旧料重量',
          '积分抵扣', '积分优惠', '备注', '是否结算', '创建时间',
          '客户姓名', '客户手机号', '接待顾问ID', '接待顾问姓名', '提成总额',
        ];
        let csv = '\uFEFF' + header.map(esc).join(',') + '\r\n';
        for (const o of orders) {
          const custName = o.customer?.name ?? '';
          const custPhone = o.customer?.phone ?? '';
          const staffName = staffMap[o.staff_user_id ?? ''] ?? '';
          const commAmount = (o.commission_items || []).reduce((sum: number, item: any) => sum + (Number(item.commission_amount) || 0), 0);
          const line = [
            o.id, o.order_no, o.order_date, o.status, o.total_amount, o.original_amount,
            o.rounding_amount, o.rounding_strategy, o.trade_in_amount, o.trade_in_weight,
            o.points_deducted, o.points_discount_amount, o.remark, o.is_settled, o.created_at,
            custName, custPhone, o.staff_user_id, staffName, commAmount,
          ].map(esc).join(',');
          csv += line + '\r\n';
        }

        const dateStr = localDateStr(new Date());
        const filename = dateFrom && dateTo
          ? `订单导出_${dateFrom}_${dateTo}.csv`
          : `订单导出_全部记录_${dateStr}.csv`;
        return json(200, { success: true, csvContent: csv, filename });
      }

      // 后端 app_api/index.ts 增加：
      if (action === 'search_simple') {
        const { keyword } = body;
        if (!keyword) return bad('缺少查询关键词');

        let query = supabaseAdmin.from('orders').select(`
    id, order_no, customer_id, total_amount, 
    customers(id, name, phone)
  `).eq('is_deleted', false);

        // 判断是单号还是手机号/姓名
        if (/^1[3-9]\d{9}$/.test(keyword)) {
          // 查手机号
          const { data: custs } = await supabaseAdmin.from('customers').select('id').eq('phone', keyword);
          if (custs && custs.length) {
            query = query.in('customer_id', custs.map(c => c.id));
          } else {
            return json(200, { list: [] });
          }
        } else if (keyword.startsWith('ORD')) {
          // 查单号
          query = query.ilike('order_no', `%${keyword}%`);
        } else {
          // 查姓名
          const { data: custs } = await supabaseAdmin.from('customers').select('id').ilike('name', `%${keyword}%`);
          if (custs && custs.length) {
            query = query.in('customer_id', custs.map(c => c.id));
          } else {
            return json(200, { list: [] });
          }
        }

        const { data: orders } = await query.order('created_at', { ascending: false }).limit(10);
        return json(200, { list: orders || [] });
      }

      if (action === 'transfer_staff') {
        const { order_id, new_staff_user_id, remark } = body;
        if (!order_id) return bad('缺少 order_id');
        const uuidReg = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!uuidReg.test(new_staff_user_id)) return bad('new_staff_user_id 不是合法UUID');

        const { data: targetStaff, error: staffCheckErr } = await supabaseAdmin.from('staff_roles')
          .select('user_id,is_active,full_name').eq('user_id', new_staff_user_id).maybeSingle();
        if (staffCheckErr) throw staffCheckErr;
        if (!targetStaff) return bad('目标员工不存在');
        if (targetStaff.is_active === false) return bad('目标员工账号已停用');

        const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc('transfer_order_staff', {
          v_p_order_id: order_id,
          v_p_new_staff_user_id: new_staff_user_id,
          v_p_remark: remark,
        });
        if (rpcErr) throw rpcErr;

        try {
          await supabaseAdmin.from('operation_logs').insert({
            operator_user_id: userId,
            op_type: 'orders_transfer_staff',
            op_desc: `订单${order_id} 接待顾问转移至：${targetStaff.full_name}(${new_staff_user_id})，备注：${remark || '无'}`,
          });
        } catch (logErr) { console.warn('[订单转移] 审计失败', logErr); }

        return json(200, { success: true, msg: '订单接待顾问转移成功', result: rpcRes });
      }

      if (action === 'create') {
        const { customer_id, order_data, items } = body;
        if (!customer_id) return bad('缺少customer_id');
        if (!order_data || typeof order_data !== 'object') return bad('缺少order_data');
        if (!Array.isArray(items) || items.length === 0) return bad('缺少商品明细items');

        const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc('create_order_with_items', {
          p_customer_id: customer_id,
          p_order: order_data,
          p_items: items,
        });
        if (rpcErr) throw rpcErr;
        return json(200, { success: true, order: rpcRes });
      }
    }

    // ============【模块：bi】============
    if (module === 'bi') {

      // 驾驶舱聚合：一次请求返回「本月业绩 / 导购排行 / 迷你趋势 / 售后工单」四份数据
      if (action === 'cockpit_bundle') {
        const {
          monthStart, monthEnd, lastMonthStart, lastMonthEnd,
          owner_staff_id, todayStart, todayEnd,
          rankStart, rankEnd,
        } = body;

        let staffFilter: string | null = null;
        if (userRole === '销售顾问') staffFilter = userId;
        else if (owner_staff_id) staffFilter = owner_staff_id;

        // 成交统计（本月 / 上月）
        const orderStat = async (s: string, e: string) => {
          let q = supabaseAdmin.from('orders')
            .select('id, total_amount')
            .eq('is_deleted', false).eq('status', '已完成')
            .gte('order_date', s).lte('order_date', e);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data, error } = await q;
          if (error) throw error;
          return {
            count: (data || []).length,
            sum: (data || []).reduce((acc: number, x: any) => acc + Number(x.total_amount || 0), 0),
          };
        };

        // 售后退 / 换
        const afterSaleStat = async (s: string, e: string) => {
          try {
            let q = supabaseAdmin.from('aftersale_orders')
              .select('aftersale_type, refund_amount, add_amount')
              .gte('created_at', s).lte('created_at', e);
            if (staffFilter) {
              // 同 getAfterSaleStat：扣原订单销售，无原单才按录单人
              q = q.or(`source_order_staff_id.eq.${staffFilter},and(source_order_staff_id.is.null,created_by.eq.${staffFilter})`);
            }
            const { data } = await q;
            let return_count = 0, return_amount = 0, exchange_count = 0, exchange_add_amount = 0;
            for (const row of data || []) {
              if (row.aftersale_type === 'return') {
                return_count += 1; return_amount += Number(row.refund_amount || 0);
              } else if (row.aftersale_type === 'exchange') {
                exchange_count += 1; exchange_add_amount += Number(row.add_amount || 0);
              }
            }
            return { return_count, return_amount, exchange_count, exchange_add_amount, aftersale_net: return_amount - exchange_add_amount };
          } catch {
            return { return_count: 0, return_amount: 0, exchange_count: 0, exchange_add_amount: 0, aftersale_net: 0 };
          }
        };

        // 今日新增成交客户数
        const todayNewCustP = (async () => {
          const s = todayStart ? String(todayStart) : (localDateStr(new Date()) as string);
          let e = todayEnd ? String(todayEnd) : '';
          if (!e) {
            const d2 = new Date(s + 'T00:00:00');
            d2.setDate(d2.getDate() + 1);
            e = localDateStr(d2) as string;
          }
          let q = supabaseAdmin.from('orders').select('customer_id')
            .eq('is_deleted', false).eq('status', '已完成')
            .gte('order_date', s).lt('order_date', e);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data } = await q;
          return new Set((data || []).map((o: any) => o.customer_id).filter(Boolean)).size;
        })();

        // 计价（足金）/ 计件 拆分
        const splitP = (async () => {
          let q = supabaseAdmin.from('orders')
            .select('id, order_items(category, item_amount)')
            .eq('is_deleted', false).eq('status', '已完成')
            .gte('order_date', monthStart).lte('order_date', monthEnd);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data } = await q;
          let weight_amount = 0, piece_amount = 0;
          for (const ord of data || []) {
            for (const item of (ord.order_items || [])) {
              const amt = Number(item.item_amount || 0);
              if (item.category === '足金') weight_amount += amt;
              else piece_amount += amt;
            }
          }
          return { weight_amount, piece_amount };
        })();

        // 客户列表不再随驾驶舱下发：前端按需查询，接口少扫一遍全表

        // 导购人效排行
        const rankP = (async () => {
          let q = supabaseAdmin.from('orders')
            .select('id, staff_user_id, created_by, total_amount')
            .eq('is_deleted', false).eq('status', '已完成');
          if (rankStart) q = q.gte('order_date', rankStart);
          if (rankEnd) q = q.lte('order_date', rankEnd);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data, error } = await q;
          if (error) return [];
          const agg = new Map<string, { sum: number; count: number }>();
          for (const o of data || []) {
            // 历史单可能没写 staff_user_id，退回建单人，避免整批被跳过
            const sid = o.staff_user_id || o.created_by;
            if (!sid) continue;
            const cur = agg.get(sid) || { sum: 0, count: 0 };
            cur.sum += Number(o.total_amount || 0);
            cur.count += 1;
            agg.set(sid, cur);
          }
          const ids = Array.from(agg.keys());
          const nameMap = new Map<string, string>();
          if (ids.length) {
            const { data: staffList } = await supabaseAdmin
              .from('staff_roles').select('user_id, full_name').in('user_id', ids);
            (staffList || []).forEach((s: any) => nameMap.set(s.user_id, s.full_name));
          }
          const list = ids.map(u => {
            const a = agg.get(u)!;
            return { name: nameMap.get(u) || '未知导购', sum: a.sum, count: a.count, target: null };
          });
          list.sort((a, b) => b.sum - a.sum);
          return list;
        })();

        // 迷你趋势（逐日，按业务日期）
        const miniP = (async () => {
          const out: Array<{ stat_date: string; total_amount: number }> = [];
          const s = String(monthStart), e = String(monthEnd);
          const cur = new Date(s + 'T00:00:00');
          const end = new Date(e + 'T00:00:00');
          while (cur <= end) {
            const ds = localDateStr(cur);
            if (ds) out.push({ stat_date: ds, total_amount: 0 });
            cur.setDate(cur.getDate() + 1);
            if (out.length > 400) break;
          }
          if (!out.length) return out;
          const sd = out[0].stat_date, ed = out[out.length - 1].stat_date;
          let q = supabaseAdmin.from('orders').select('order_date, total_amount')
            .eq('is_deleted', false).eq('status', '已完成')
            .gte('order_date', sd).lte('order_date', ed);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data } = await q;
          const mp = new Map<string, number>();
          (data || []).forEach((r: any) => mp.set(r.order_date, (mp.get(r.order_date) || 0) + Number(r.total_amount || 0)));
          out.forEach(it => { it.total_amount = mp.get(it.stat_date) || 0; });
          return out;
        })();

        // 售后工单看板汇总
        const ticketP = (async () => {
          try {
            const { data } = await supabaseAdmin.from('after_sales_tickets')
              .select('id, status, repair_fee, finished_at')
              .in('status', ['pending', 'processing', 'ready']);
            const rows = data || [];
            const ready = rows.filter((t: any) => t.status === 'ready');
            const nowMs = Date.now();
            const overdue = ready.filter((t: any) =>
              t.finished_at && Math.floor((nowMs - new Date(t.finished_at).getTime()) / 86400000) >= 7);
            return {
              total_open: rows.length,
              ready_count: ready.length,
              overdue_count: overdue.length,
              overdue_fee: overdue.reduce((a: number, t: any) => a + Number(t.repair_fee || 0), 0),
            };
          } catch {
            return null;
          }
        })();

        const [curStat, lastStat, asStat, todayNewCust, split, rank, mini14, ticket] = await Promise.all([
          orderStat(monthStart, monthEnd),
          orderStat(lastMonthStart, lastMonthEnd),
          afterSaleStat(monthStart, monthEnd),
          todayNewCustP, splitP, rankP, miniP, ticketP,
        ]);

        return json(200, {
          success: true,
          result: {
            summary: {
              todayNewCust,
              curOrderCount: curStat.count,
              curOrderAmount: curStat.sum,
              lastOrderCount: lastStat.count,
              lastOrderAmount: lastStat.sum,
              weight_amount: split.weight_amount,
              piece_amount: split.piece_amount,
              staff_target: {
                monthly_target: staffData.monthly_target,
                staff_target_weight: staffData.staff_target_weight,
                staff_target_piece: staffData.staff_target_piece,
              },
              ...asStat,
            },
            rank,
            mini14,
            ticketBoard: ticket,
          },
        });
      }
      // cockpit_summary
      if (action === 'cockpit_summary') {
        const {
          monthStart, monthEnd, lastMonthStart, lastMonthEnd,
          owner_staff_id, today, todayStart, todayEnd,
        } = body;

        let staffFilter: string | null = null;
        if (userRole === '销售顾问') staffFilter = userId;
        else if (owner_staff_id) staffFilter = owner_staff_id;

        const getOrderStat = async (s: string, e: string) => {
          let q = supabaseAdmin
            .from('orders')
            .select('id, total_amount')
            .eq('is_deleted', false)
            .eq('status', '已完成')
            .gte('order_date', s)
            .lte('order_date', e);
          if (staffFilter) q = q.eq('staff_user_id', staffFilter);
          const { data, error } = await q;
          if (error) throw error;
          return {
            count: data.length,
            sum: data.reduce((acc, item) => acc + Number(item.total_amount || 0), 0),
          };
        };

        const getAfterSaleStat = async (s: string, e: string) => {
          try {
            let q = supabaseAdmin
              .from('aftersale_orders')
              .select('id, aftersale_type, refund_amount, add_amount, created_by, status, created_at')
              .gte('created_at', s)
              .lte('created_at', e);
            if (staffFilter) {
              // 售后业绩扣原订单销售；没有原单的「直接售后」才算录单人
              q = q.or(`source_order_staff_id.eq.${staffFilter},and(source_order_staff_id.is.null,created_by.eq.${staffFilter})`);
            }
            const { data, error } = await q;
            if (error) throw error;

            let return_count = 0;
            let return_amount = 0;
            let exchange_count = 0;
            let exchange_add_amount = 0;

            for (const row of data || []) {
              const type = row.aftersale_type;
              if (type === 'return') {
                return_count += 1;
                return_amount += Number(row.refund_amount || 0);
              } else if (type === 'exchange') {
                exchange_count += 1;
                exchange_add_amount += Number(row.add_amount || 0);
              }
            }
            const aftersale_net = return_amount - exchange_add_amount;
            console.log('[售后统计-汇总结果]', { return_count, return_amount, exchange_count, exchange_add_amount, aftersale_net });
            return { return_count, return_amount, exchange_count, exchange_add_amount, aftersale_net };
          } catch (err) {
            console.warn('[getAfterSaleStat 异常]', err);
            return { return_count: 0, return_amount: 0, exchange_count: 0, exchange_add_amount: 0, aftersale_net: 0 };
          }
        };

        let todayQueryStart: string | null = null;
        let todayQueryEnd: string | null = null;

        if (todayStart && todayEnd) {
          todayQueryStart = String(todayStart);
          todayQueryEnd = String(todayEnd);
        } else if (today) {
          todayQueryStart = String(today);
          const d = new Date(today + 'T00:00:00');
          d.setDate(d.getDate() + 1);
          todayQueryEnd = localDateStr(d);
        } else {
          const d = new Date();
          todayQueryStart = localDateStr(d);
          const d2 = new Date(d);
          d2.setDate(d2.getDate() + 1);
          todayQueryEnd = localDateStr(d2);
        }

        let todayNewCust = 0;
        if (todayQueryStart && todayQueryEnd) {
          let qToday = supabaseAdmin
            .from('orders')
            .select('customer_id')
            .eq('is_deleted', false)
            .eq('status', '已完成')
            .gte('order_date', todayQueryStart)
            .lt('order_date', todayQueryEnd);
          if (staffFilter) qToday = qToday.eq('staff_user_id', staffFilter);
          const { data: todayOrders, error: tErr } = await qToday;
          if (tErr) throw tErr;
          todayNewCust = new Set(
            (todayOrders || []).map(o => o.customer_id).filter(Boolean)
          ).size;
        }

        const curStat = await getOrderStat(monthStart, monthEnd);
        const lastStat = await getOrderStat(lastMonthStart, lastMonthEnd);
        const asStat = await getAfterSaleStat(monthStart, monthEnd);

        let weight_amount = 0;
        let piece_amount = 0;
        {
          let qItemSplit = supabaseAdmin
            .from('orders')
            .select(`
        id,
        order_items (
          category,
          item_amount
        )
      `)
            .eq('is_deleted', false)
            .eq('status', '已完成')
            .gte('order_date', monthStart)
            .lte('order_date', monthEnd);
          if (staffFilter) qItemSplit = qItemSplit.eq('staff_user_id', staffFilter);
          const { data: splitOrders, error: splitErr } = await qItemSplit;
          if (!splitErr && splitOrders) {
            for (const ord of splitOrders) {
              if (!ord.order_items) continue;
              for (const item of ord.order_items) {
                const amt = Number(item.item_amount || 0);
                if (item.category === '足金') weight_amount += amt;
                else piece_amount += amt;
              }
            }
          }
        }

        // 客户列表不再随驾驶舱下发：前端按需查询，接口少扫一遍全表

        try {
          await supabaseAdmin.from('operation_logs').insert({
            operator_user_id: userId,
            op_type: 'bi_cockpit_summary',
            op_desc: `驾驶舱首页汇总，monthStart:${monthStart},monthEnd:${monthEnd}`,
          });
        } catch (logErr) { console.warn('[cockpit_summary] 日志失败', logErr); }

        return json(200, {
          success: true,
          result: {
            todayNewCust,
            curOrderCount: curStat.count,
            curOrderAmount: curStat.sum,
            lastOrderCount: lastStat.count,
            lastOrderAmount: lastStat.sum,
            weight_amount,
            piece_amount,
            staff_target: {
              monthly_target: staffData.monthly_target,
              staff_target_weight: staffData.staff_target_weight,
              staff_target_piece: staffData.staff_target_piece
            },
            return_count: asStat.return_count,
            return_amount: asStat.return_amount,
            exchange_count: asStat.exchange_count,
            exchange_add_amount: asStat.exchange_add_amount,
            aftersale_net: asStat.aftersale_net,
          },
        });
      }



      if (action === 'rank_board') {
        const { start, end, owner_staff_id, rangeType } = body;
        let staffFilter: string | null = null;
        if (userRole === '销售顾问') staffFilter = userId;
        else if (owner_staff_id) staffFilter = owner_staff_id;

        let q = supabaseAdmin
          .from('orders')
          .select('id,staff_user_id,total_amount')
          .eq('is_deleted', false)
          .eq('status', '已完成');
        if (start) q = q.gte('order_date', start);
        if (end) q = q.lte('order_date', end);
        if (staffFilter) q = q.eq('staff_user_id', staffFilter);

        const { data: orders, error } = await q;
        if (error) return bad(error.message);

        const aggMap = new Map<string, { sum: number; count: number }>();
        for (const o of orders || []) {
          const sid = o.staff_user_id;
          if (!sid) continue;
          const amt = Number(o.total_amount || 0);
          if (!aggMap.has(sid)) aggMap.set(sid, { sum: 0, count: 0 });
          const r = aggMap.get(sid)!;
          r.sum += amt;
          r.count += 1;
        }

        const staffUuids = Array.from(aggMap.keys());
        const staffMap = new Map<string, string>();
        if (staffUuids.length > 0) {
          const { data: staffList, error: staffErr } = await supabaseAdmin
            .from('staff_roles')
            .select('user_id, full_name')
            .in('user_id', staffUuids);
          if (staffErr) return bad(staffErr.message);
          (staffList || []).forEach(s => staffMap.set(s.user_id, s.full_name));
        }

        let storeTargetVal: number | null = null;
        if (['month', 'Month', 'thisMonth'].includes(rangeType)) {
          const { data: settingRow } = await supabaseAdmin
            .from('system_settings')
            .select('value')
            .eq('key', 'store_monthly_target')
            .maybeSingle();
          storeTargetVal = Number(settingRow?.value || 0);
        }

        const list = staffUuids.map(uuid => {
          const agg = aggMap.get(uuid)!;
          return {
            name: staffMap.get(uuid) || `未知人员(${uuid.slice(0, 8)})`,
            sum: agg.sum,
            count: agg.count,
            target: storeTargetVal,
          };
        });
        list.sort((a, b) => b.sum - a.sum);

        return json(200, { success: true, list });
      }

      if (action === 'summary') {
        const { start, end, owner_staff_id } = body;

        if (userRole === '销售顾问' && owner_staff_id) {
          return json(403, { error: '销售顾问不能指定其他顾问业绩', code: 'FORBIDDEN' });
        }

        let qBase = supabaseAdmin
          .from('orders')
          .select('id,customer_id,total_amount,staff_user_id,order_date,is_deleted')
          .eq('is_deleted', false)
          .eq('status', '已完成')
          .limit(5000);

        if (start) qBase = qBase.gte('order_date', start);
        if (end) qBase = qBase.lte('order_date', end);
        if (userRole === '销售顾问') qBase = qBase.eq('staff_user_id', userId);
        else if (owner_staff_id) qBase = qBase.eq('staff_user_id', owner_staff_id);

        const { data: orders, error: qErr } = await qBase;
        if (qErr) throw qErr;
        const hasOrderData = Array.isArray(orders) && orders.length > 0;

        const orderIds = (orders || []).map(o => o.id).filter(Boolean);
        let itemQty = 0;
        if (orderIds.length > 0) {
          const { data: items } = await supabaseAdmin.from('order_items').select('quantity').in('order_id', orderIds);
          (items || []).forEach(i => { itemQty += Number(i.quantity || 0); });
        }

        let sum = 0, count = 0;
        const custIdSet = new Set<string>();
        const custFirstInRange = new Map<string, string>();
        const staffAggMap = new Map<string, { sum: number; count: number }>();

        for (const o of orders || []) {
          const amt = Number(o.total_amount || 0);
          sum += amt; count += 1;
          const cid = String(o.customer_id);
          custIdSet.add(cid);
          const od = String(o.order_date);
          if (!custFirstInRange.has(cid) || od < custFirstInRange.get(cid)!) custFirstInRange.set(cid, od);
          const sid = o.staff_user_id ? String(o.staff_user_id) : 'unknown';
          if (!staffAggMap.has(sid)) staffAggMap.set(sid, { sum: 0, count: 0 });
          const sa = staffAggMap.get(sid)!;
          sa.sum += amt; sa.count += 1;
        }

        const custIdArr = Array.from(custIdSet);
        const newCustIds = new Set<string>();
        if (custIdArr.length > 0) {
          const { data: allCustFirstOrder } = await supabaseAdmin
            .from('orders').select('customer_id,order_date').eq('is_deleted', false).eq('status', '已完成')
            .in('customer_id', custIdArr).order('order_date', { ascending: true });
          const globalFirstMap = new Map<string, string>();
          (allCustFirstOrder || []).forEach((oo: any) => {
            const cid = String(oo.customer_id);
            if (!globalFirstMap.has(cid)) globalFirstMap.set(cid, oo.order_date);
          });
          for (const cid of custIdArr) {
            const globalFirst = globalFirstMap.get(cid);
            const rangeFirst = custFirstInRange.get(cid);
            if (globalFirst && rangeFirst && globalFirst === rangeFirst) newCustIds.add(cid);
          }
        }
        const oldCustIds = new Set(custIdSet);
        for (const nc of newCustIds) oldCustIds.delete(nc);

        let newSum = 0, newCount = 0, oldSum = 0, oldCount = 0;
        for (const o of orders || []) {
          const cid = String(o.customer_id);
          const amt = Number(o.total_amount || 0);
          if (newCustIds.has(cid)) { newSum += amt; newCount++; }
          else { oldSum += amt; oldCount++; }
        }

        const staffList: Array<{ staff_user_id: string | null; sum: number; count: number; avg: number }> = [];
        for (const [sid, v] of staffAggMap) {
          staffList.push({
            staff_user_id: sid === 'unknown' ? null : sid,
            sum: v.sum, count: v.count, avg: v.count > 0 ? Math.round(v.sum / v.count) : 0,
          });
        }
        staffList.sort((a, b) => b.sum - a.sum);
        const staffTop10 = staffList.slice(0, 10);

        let mini14: Array<{ stat_date: string; total_amount: number }> = [];
        const now = new Date();
        const filterStart = body.start;
        const filterEnd = body.end;

        if (filterStart === null && filterEnd === null) {
          // 个人视角下 daily_stats 没有人员维度，跳过它直接用订单算
          const myStaffFilter = userRole === '销售顾问' ? userId : (owner_staff_id || null);
          const { data: allDaily } = myStaffFilter ? { data: [] as any[] } : await supabaseAdmin.from('daily_stats').select('stat_date, total_amount').order('stat_date', { ascending: true });
          const monthAgg = new Map<string, number>();
          if (allDaily && allDaily.length > 0) {
            for (const row of allDaily) {
              const d = new Date(row.stat_date);
              if (isNaN(d.getTime())) continue;
              const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
              monthAgg.set(ym, (monthAgg.get(ym) || 0) + Number(row.total_amount || 0));
            }
          } else {
            let allOq = supabaseAdmin.from('orders').select('order_date, total_amount').eq('is_deleted', false).eq('status', '已完成');
            if (myStaffFilter) allOq = allOq.eq('staff_user_id', myStaffFilter);
            const { data: allOrders } = await allOq.order('order_date', { ascending: true });
            if (allOrders) {
              for (const o of allOrders) {
                const d = new Date(o.order_date);
                if (isNaN(d.getTime())) continue;
                const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                monthAgg.set(ym, (monthAgg.get(ym) || 0) + Number(o.total_amount || 0));
              }
            }
          }
          monthAgg.forEach((val, key) => mini14.push({ stat_date: key, total_amount: val }));
        } else {
          const s = new Date(filterStart);
          const e = new Date(filterEnd);
          if (isNaN(s.getTime()) || isNaN(e.getTime()) || s > e) {
            for (let i = 13; i >= 0; i--) {
              const d = new Date(Date.now() - i * 86400000);
              const ds = localDateStr(d);
              if (ds) mini14.push({ stat_date: ds, total_amount: 0 });
            }
          } else {
            const maxEnd = new Date(s);
            maxEnd.setDate(s.getDate() + 89);
            if (e > maxEnd) e.setTime(maxEnd.getTime());
            const cur = new Date(s);
            while (cur <= e) {
              const ds = localDateStr(cur);
              if (ds) mini14.push({ stat_date: ds, total_amount: 0 });
              cur.setDate(cur.getDate() + 1);
            }
          }
          if (mini14.length > 0) {
            const sd = mini14[0].stat_date;
            const ed = mini14[mini14.length - 1].stat_date;
            // daily_stats 没有人员维度：个人视角直接实时查订单，避免「榜单空、趋势有峰」
            let mq = supabaseAdmin.from('orders').select('order_date, total_amount')
              .eq('is_deleted', false).eq('status', '已完成')
              .gte('order_date', sd).lte('order_date', ed);
            if (userRole === '销售顾问') mq = mq.eq('staff_user_id', userId);
            else if (owner_staff_id) mq = mq.eq('staff_user_id', owner_staff_id);
            const { data: oData } = await mq;
            const oMap = new Map<string, number>();
            (oData || []).forEach((r: any) => {
              const dt = r.order_date;
              oMap.set(dt, (oMap.get(dt) || 0) + Number(r.total_amount || 0));
            });
            mini14.forEach(it => { it.total_amount = oMap.get(it.stat_date) || 0; });
          }
        }

        let month12: Array<{ label: string; start: string; end: string; sum: number; count: number }> = [];
        if (hasOrderData) {
          for (let i = 11; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            const s = localDateStr(new Date(d.getFullYear(), d.getMonth(), 1))!;
            const eObj = new Date(d.getFullYear(), d.getMonth() + 1, 0);
            const e = localDateStr(eObj)!;
            month12.push({ label: `${d.getMonth() + 1}月`, start: s, end: e, sum: 0, count: 0 });
          }
          for (const o of orders || []) {
            if (!o.order_date) continue;
            const od = new Date(o.order_date);
            const amt = Number(o.total_amount || 0);
            for (const m of month12) {
              const ms = new Date(m.start);
              const me = new Date(m.end);
              if (od >= ms && od <= me) { m.sum += amt; m.count += 1; break; }
            }
          }
        }

        let week8: Array<{ label: string; start: string; end: string; sum: number; count: number }> = [];
        if (hasOrderData) {
          const dayOfWeek = (now.getDay() + 6) % 7;
          const thisWeekMonday = new Date();
          thisWeekMonday.setTime(Date.now() - dayOfWeek * 86400000);
          thisWeekMonday.setHours(0, 0, 0, 0);
          for (let i = 7; i >= 0; i--) {
            const s = new Date(thisWeekMonday.getTime() - i * 7 * 86400000);
            const e = new Date(s.getTime() + 6 * 86400000 + 86399999);
            week8.push({
              label: `${s.getMonth() + 1}/${s.getDate()}`,
              start: localDateStr(s)!,
              end: localDateStr(e)!,
              sum: 0,
              count: 0,
            });
          }
          for (const o of orders || []) {
            if (!o.order_date) continue;
            const od = new Date(o.order_date);
            const amt = Number(o.total_amount || 0);
            for (const w of week8) {
              const ws = new Date(w.start);
              const we = new Date(w.end);
              if (od >= ws && od <= we) { w.sum += amt; w.count += 1; break; }
            }
          }
        }

        const avgVal = count > 0 ? Math.round(sum / count) : 0;

        try {
          await supabaseAdmin.from('operation_logs').insert({
            operator_user_id: userId,
            op_type: 'bi_summary',
            op_desc: `BI汇总查询，start:${start || '全部'},end:${end || '全部'},owner_staff:${owner_staff_id || '全店'}`,
          });
        } catch (logErr) { console.warn('[bi summary] 审计失败', logErr); }

        return json(200, {
          success: true,
          data: {
            sum, count, avg: avgVal,
            new_sum: newSum, new_count: newCount, new_people: newCustIds.size,
            old_sum: oldSum, old_count: oldCount, old_people: oldCustIds.size,
            item_qty: itemQty,
            staff: staffTop10,
            mini14, month12, week8,
          },
        });
      }

      if (action === 'export_customer_bi') {
        const { data: custList, error } = await supabaseAdmin
          .from('customers')
          .select(`id,name,phone,lifecycle,rfm,total_spend,source,owner_id`)
          .eq('is_deleted', false)
          .order('created_at', { ascending: false });
        if (error) throw error;
        if (!custList || custList.length === 0) return bad('暂无客户数据');

        const ownerIds = custList.map(item => item.owner_id).filter(Boolean) as string[];
        const staffMap: Record<string, string> = {};
        if (ownerIds.length > 0) {
          const { data: staffList } = await supabaseAdmin
            .from('staff_roles').select('user_id,full_name').in('user_id', ownerIds);
          staffList?.forEach(s => { staffMap[s.user_id] = s.full_name; });
        }

        const custIds = custList.map(c => c.id);
        const tagMap: Record<string, string[]> = {};
        if (custIds.length > 0) {
          // 原来读的是 customer_tags_rel —— 这张表在库里根本不存在（42P01），
          // 报错没被检查，于是导出的标签列一直是空的。真正的关系表是 customer_tags。
          const { data: custTagRel, error: tagRelErr } = await supabaseAdmin
            .from('customer_tags').select('customer_id,tag_id').in('customer_id', custIds);
          if (tagRelErr) console.warn('[BI客户导出] 读取客户标签失败', tagRelErr.code, tagRelErr.message);
          const tagIds = [...new Set((custTagRel || []).map((r: any) => r.tag_id).filter(Boolean))];
          const tagNameMap: Record<string, string> = {};
          if (tagIds.length > 0) {
            const { data: tagRows, error: tagErr } = await supabaseAdmin.from('tags').select('id,name').in('id', tagIds);
            if (tagErr) console.warn('[BI客户导出] 读取标签名失败', tagErr.code, tagErr.message);
            tagRows?.forEach((t: any) => { tagNameMap[t.id] = t.name; });
          }
          custTagRel?.forEach((rt: any) => {
            const cid = String(rt.customer_id);
            const tname = tagNameMap[rt.tag_id];
            if (!tname) return;
            if (!tagMap[cid]) tagMap[cid] = [];
            tagMap[cid].push(tname);
          });
        }

        try {
          await supabaseAdmin.from('operation_logs').insert({
            operator_user_id: userId,
            op_type: 'bi_export_customer_bi',
            op_desc: `导出BI客户报表，共${custList.length}条`,
          });
        } catch (logErr) { console.warn('[BI客户导出] 审计失败', logErr); }

        const header = ['姓名', '手机', '生命周期', 'RFM', '累计贡献', '标签', '来源', '接待顾问'];
        let csv = '\uFEFF' + header.map(esc).join(',') + '\r\n';
        for (const r of custList) {
          const tagStr = (tagMap[String(r.id)] || []).join('、');
          const staffName = staffMap[r.owner_id ?? ''] ?? '';
          const line = [
            r.name, r.phone, r.lifecycle, r.rfm,
            Number(r.total_spend) || 0, tagStr, r.source, staffName,
          ].map(esc).join(',');
          csv += line + '\r\n';
        }
        return json(200, {
          success: true,
          csvContent: csv,
          filename: `BI客户报表_${localDateStr(new Date())}.csv`,
        });
      }

      if (action === 'order_trend') {
        const { statType, dateFrom, dateTo } = body;
        let q = supabaseAdmin.from('orders').select('order_date, total_amount')
          .eq('is_deleted', false).eq('status', '已完成');
        if (dateFrom) q = q.gte('order_date', dateFrom);
        if (dateTo) q = q.lte('order_date', dateTo);
        const { data, error } = await q;
        if (error) throw error;
        const groupMap: Record<string, { amount: number, count: number }> = {};
        for (const row of data || []) {
          const d = new Date(row.order_date);
          const key = statType === 'month'
            ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
            : localDateStr(d)!;
          if (!groupMap[key]) groupMap[key] = { amount: 0, count: 0 };
          groupMap[key].amount += Number(row.total_amount || 0);
          groupMap[key].count += 1;
        }
        const list = Object.entries(groupMap)
          .map(([date, val]) => ({ date, total_amount: val.amount, order_count: val.count }))
          .sort((a, b) => a.date.localeCompare(b.date));
        return json(200, { success: true, data: list });
      }

      if (action === 'customer_lifecycle') {
        const { data, error } = await supabaseAdmin.from('customers').select('lifecycle').eq('is_deleted', false);
        if (error) throw error;
        const groupMap: Record<string, number> = {};
        for (const r of data || []) {
          const k = r.lifecycle ?? '未标注';
          groupMap[k] = (groupMap[k] || 0) + 1;
        }
        const list = Object.entries(groupMap).map(([name, value]) => ({ name, value }));
        return json(200, { success: true, data: list });
      }

      if (action === 'rfm_stat') {
        const { data, error } = await supabaseAdmin.from('customers').select('rfm').eq('is_deleted', false);
        if (error) throw error;
        const groupMap: Record<string, number> = {};
        for (const r of data || []) {
          const k = r.rfm ?? '未标注';
          groupMap[k] = (groupMap[k] || 0) + 1;
        }
        const list = Object.entries(groupMap).map(([name, value]) => ({ name, value }));
        return json(200, { success: true, data: list });
      }

      if (action === 'staff_commission_summary') {
        const { year_month } = body;
        let q = supabaseAdmin.from('v_monthly_commissions').select('staff_name, staff_role, commission_amount, item_amount');
        if (year_month) q = q.eq('year_month', year_month);
        const { data, error } = await q;
        if (error) throw error;
        return json(200, { success: true, data });
      }

      if (action === 'sop_tasks') {
        const { dateEnd } = body;
        let q = supabaseAdmin.from('sop_tasks')
          .select(`id,task_name,customer_id,status,task_date,script_snippet,assignee_user_id,assignee_email`)
          .eq('status', '待完成')
          .order('task_date', { ascending: true });
        if (userRole === '销售顾问') q = q.eq('assignee_user_id', userId);
        if (dateEnd) q = q.lte('task_date', dateEnd);
        const { data, error } = await q;
        if (error) throw error;
        const custIds = [...new Set((data || []).map(x => x.customer_id).filter(Boolean))];
        const { data: custList } = await supabaseAdmin.from('customers')
          .select('id,name,phone').in('id', custIds).eq('is_deleted', false);
        const custMap: Record<string, any> = Object.fromEntries((custList || []).map(c => [c.id, c]));
        const result = (data || []).map(item => ({
          ...item,
          customer: custMap[item.customer_id] ?? null,
        }));
        return json(200, { success: true, data: result });
      }

      if (action === 'source_stat') {
        const { data, error } = await supabaseAdmin.from('customers').select('source').eq('is_deleted', false);
        if (error) throw error;
        const groupMap: Record<string, number> = {};
        for (const r of data || []) {
          const k = r.source ?? '自然进店';
          groupMap[k] = (groupMap[k] || 0) + 1;
        }
        const list = Object.entries(groupMap).map(([name, value]) => ({ name, value }));
        return json(200, { success: true, data: list });
      }

      if (action === 'gold_sales') {
        const { dateFrom, dateTo } = body;
        let q = supabaseAdmin.from('orders').select('total_gold_weight, total_amount')
          .eq('is_deleted', false).eq('status', '已完成');
        if (dateFrom) q = q.gte('order_date', dateFrom);
        if (dateTo) q = q.lte('order_date', dateTo);
        const { data, error } = await q;
        if (error) throw error;
        let totalWeight = 0, totalAmt = 0, orderCnt = 0;
        for (const r of data || []) {
          totalWeight += Number(r.total_gold_weight || 0);
          totalAmt += Number(r.total_amount || 0);
          orderCnt += 1;
        }
        return json(200, {
          success: true,
          data: [{ total_gold_weight: totalWeight, total_amount: totalAmt, order_count: orderCnt }],
        });
      }
    }

    // ============【模块：report】============
    if (module === 'report') {
      if (action === 'get_commission_report') {
        const { year_month } = body;
        let q = supabaseAdmin.from('v_monthly_commissions').select('*').eq('year_month', year_month);
        if (userRole === '销售顾问') q = q.eq('staff_user_id', userId);
        const { data, error } = await q;
        if (error) throw new Error(`视图查询失败：${error.message}`);

        try {
          await supabaseAdmin.from('operation_logs').insert({
            operator_user_id: userId,
            op_type: 'view_commission_report',
            op_desc: `查看提成报表，月份:${year_month},角色:${userRole}`,
          });
        } catch (logErr) { console.warn('[查看提成] 审计失败', logErr); }

        return json(200, { list: data });
      }

      if (action === 'export_commission_report') {
        const { year_month } = body;
        if (!year_month || !/^\d{4}-\d{2}$/.test(year_month)) return bad('年月参数格式错误');

        let q = supabaseAdmin.from('v_monthly_commissions').select('*').eq('year_month', year_month);
        if (userRole === '销售顾问') q = q.eq('staff_user_id', userId);
        const { data, error: qErr } = await q;
        if (qErr) throw qErr;
        if (!data || data.length === 0) return bad('该月份没有提成数据，无法导出');

        try {
          await supabaseAdmin.from('operation_logs').insert({
            operator_user_id: userId,
            op_type: 'export_commission_report',
            op_desc: `导出提成报表，月份:${year_month},角色:${userRole},数据行数:${data.length}`,
          });
        } catch (logErr) { console.warn('[导出提成] 审计失败', logErr); }

        const header = [
          '统计月份', '顾问ID', '顾问姓名', '角色',
          '计价业绩', '计件业绩', '金条业绩',
          '计价提成', '计件提成', '金条提成',
          '总业绩', '提成基数', '积分抵扣', '提成合计', '订单数',
        ];
        let csv = '\uFEFF' + header.map(esc).join(',') + '\r\n';
        for (const row of data) {
          const line = [
            row.year_month, row.staff_user_id, row.staff_name, row.staff_role,
            row.item_weight, row.item_piece, row.item_gold,
            row.comm_weight, row.comm_piece, row.comm_gold,
            row.item_amount, row.base_amount, row.item_points_amount,
            row.commission_amount, row.order_count,
          ].map(esc).join(',');
          csv += line + '\r\n';
        }
        return json(200, { success: true, csvContent: csv, filename: `提成报表_${year_month}.csv` });
      }
    }

    // ========== module: after_sales 分支 ==========
    if (module === 'after_sales') {
      const role = userRole;
      const uid = userId;

      const hasPerm = (perm: string) => {
        const allowList = PERMISSIONS[perm];
        return Array.isArray(allowList) && allowList.includes(role);
      };

      // ========== 售后维修工单 ==========

      // 当场完成的类型，不走接单流程
      const INSTANT_TYPES = ['免费清洗', '编绳', '其他'];

      // ---------- 建单 ----------
      if (action === 'ticket_create') {
        if (!hasPerm('after_sales_ticket_create')) return json(403, { success: false, message: '无权限' });
        const { ticket_type, description, source_order_id, source_order_no } = body;
        let { customer_id } = body;
        const temp_phone = String(body.temp_phone || '').trim();
        const temp_name = String(body.temp_name || '').trim();

        const assignStaff = role === '销售顾问' ? uid : (body.created_by || uid);

        // 校验操作人是否在员工表中，避免外键报错
        const { data: staffRow } = await supabaseAdmin
          .from('staff_roles')
          .select('user_id, full_name')
          .eq('user_id', assignStaff)
          .maybeSingle();

        const validStaffId = staffRow?.user_id || null;
        const creatorName = staffRow?.full_name || '';
        const now = new Date().toISOString();
        const today = now.slice(0, 10);

        // ===== 临时客户：无 customer_id 时用手机号找/建档案 =====
        if (!customer_id) {
          if (!/^1[3-9]\d{9}$/.test(temp_phone)) {
            return json(400, { success: false, message: '临时客户需填写正确的11位手机号' });
          }
          // 1) 先按手机号查已有客户
          const { data: exist } = await supabaseAdmin
            .from('customers')
            .select('id')
            .eq('phone', temp_phone)
            .maybeSingle();

          if (exist) {
            customer_id = exist.id;   // 命中已有档案，直接关联
          } else {
            // 2) 不存在则创建临时客户，来源标记"售后临时"
            const { data: nc, error: ncErr } = await supabaseAdmin
              .from('customers')
              .insert({
                name: temp_name || '临时客户',
                phone: temp_phone,
                source: '售后临时',
                created_by: validStaffId,
                created_at: now,
              })
              .select('id')
              .single();

            if (ncErr) {
              // 3) 并发兜底：若因唯一冲突失败，回查一次拿已存在的 id
              if (ncErr.code === '23505') {
                const { data: again } = await supabaseAdmin
                  .from('customers').select('id').eq('phone', temp_phone).maybeSingle();
                if (again) customer_id = again.id;
              }
              if (!customer_id) {
                return json(500, { success: false, message: dbErr(ncErr, '创建临时客户') });
              }
            } else {
              customer_id = nc.id;
            }
          }
        }

        const type = ticket_type || '其他';
        const needFlow = !INSTANT_TYPES.includes(type);

        // 1. 创建工单
        const { data, error } = await supabaseAdmin
          .from('after_sales_tickets')
          .insert({
            customer_id,
            ticket_type: type,
            description: description ?? '',
            status: needFlow ? 'pending' : 'completed',
            created_by: validStaffId,
            creator_name: creatorName,
            source_order_id: source_order_id || null,
            source_order_no: source_order_no || null,
            repair_fee: Number(body.repair_fee) || 0,
            created_at: now,
            finished_at: needFlow ? null : now,
            pickup_at: needFlow ? null : now,
          })
          .select()
          .single();

        if (error) {
          return json(500, { success: false, message: dbErr(error, '创建售后工单') });
        }

        // 2. 同步写跟进记录
        const feeText = Number(body.repair_fee) > 0 ? `，费用 ¥${body.repair_fee}` : '';
        const { error: fuErr } = await supabaseAdmin.from('followups').insert({
          customer_id,
          type: '售后接待',
          content: `【售后】${type}：${description || '无备注'}${feeText}`,
          visit_date: today,
          created_by: validStaffId,
          created_at: now,
        });
        if (fuErr) console.error('followups insert error:', fuErr.code, fuErr.message);

        // 3. 回写客户最近接待信息
        const { error: cuErr } = await supabaseAdmin
          .from('customers')
          .update({ last_visit: today, last_visit_staff_id: validStaffId })
          .eq('id', customer_id);
        if (cuErr) console.error('customers update error:', cuErr.code, cuErr.message);

        await addOpLog(supabaseAdmin, uid, 'after_sales_ticket_create', `新建售后工单 ${data.id}`);
        return json(200, { success: true, result: { ...data, is_temp_customer: !body.customer_id } });
      }

      // ---------- 接单 ----------
      if (action === 'ticket_accept') {
        if (!hasPerm('after_sales_ticket_accept')) return json(403, { success: false, message: '无权限' });
        const { ticket_id } = body;
        if (!ticket_id) return json(400, { success: false, message: '工单ID必填' });

        const { data, error } = await supabaseAdmin
          .from('after_sales_tickets')
          .update({
            status: 'processing',
            assigned_to: uid,
            accepted_at: new Date().toISOString(),
          })
          .eq('id', ticket_id)
          .eq('status', 'pending')
          .select()
          .single();

        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });
        if (!data) return json(409, { success: false, message: '该工单已被接单或状态已变更' });

        await addOpLog(supabaseAdmin, uid, 'after_sales_ticket_accept', `接单 ${ticket_id}`);
        return json(200, { success: true, result: data });
      }

      // ---------- 完工 → 待取件 ----------
      if (action === 'ticket_finish') {
        if (!hasPerm('after_sales_ticket_finish')) return json(403, { success: false, message: '无权限' });
        const { ticket_id, repair_fee, repair_note } = body;
        if (!ticket_id) return json(400, { success: false, message: '工单ID必填' });

        let fq = supabaseAdmin
          .from('after_sales_tickets')
          .update({
            status: 'ready',
            finished_at: new Date().toISOString(),
            repair_fee: Number(repair_fee) || 0,
            repair_note: repair_note ?? '',
          })
          .eq('id', ticket_id)
          .eq('status', 'processing');
        // 销售只能完工自己创建或自己接手的工单；店长/超管/财务不受限
        if (role === '销售顾问') fq = fq.or(`created_by.eq.${uid},assigned_to.eq.${uid}`);
        const { data, error } = await fq.select().single();

        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });
        if (!data) return json(409, { success: false, message: '工单不存在、无权操作或状态已变更，请刷新' });

        // 自动写跟进：提醒顾问邀约取件
        const now = new Date().toISOString();
        const feeText = Number(repair_fee) > 0 ? `，费用 ¥${repair_fee}` : '（免费）';
        const { error: fuErr } = await supabaseAdmin.from('followups').insert({
          customer_id: data.customer_id,
          type: '售后接待',
          content: `【待取件】${data.ticket_type}已维修完成${feeText}，请邀约客户到店取件`,
          visit_date: now.slice(0, 10),
          created_by: uid,
          created_at: now,
        });
        if (fuErr) console.error('followups insert error:', fuErr.code, fuErr.message);

        await addOpLog(supabaseAdmin, uid, 'after_sales_ticket_finish', `完工 ${ticket_id}`);
        return json(200, { success: true, result: data });
      }

      // ---------- 客户取件 → 闭环 ----------
      if (action === 'ticket_complete') {
        if (!hasPerm('after_sales_ticket_complete')) return json(403, { success: false, message: '无权限' });
        const { ticket_id } = body;
        if (!ticket_id) return json(400, { success: false, message: '工单ID必填' });

        let cq = supabaseAdmin
          .from('after_sales_tickets')
          .update({ status: 'completed', pickup_at: new Date().toISOString() })
          .eq('id', ticket_id)
          .eq('status', 'ready');
        if (role === '销售顾问') cq = cq.or(`created_by.eq.${uid},assigned_to.eq.${uid}`);
        const { data, error } = await cq.select().single();

        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });
        if (!data) return json(409, { success: false, message: '工单不存在、无权操作或状态已变更，请刷新' });

        await addOpLog(supabaseAdmin, uid, 'after_sales_ticket_complete', `取件完成 ${ticket_id}`);
        return json(200, { success: true, result: data });
      }

      // ---------- 取消 ----------
      if (action === 'ticket_cancel') {
        if (!hasPerm('after_sales_ticket_update')) return json(403, { success: false, message: '无权限' });
        const { ticket_id, reason } = body;
        if (!ticket_id) return json(400, { success: false, message: '工单ID必填' });

        let xq = supabaseAdmin
          .from('after_sales_tickets')
          .update({
            status: 'cancelled',
            repair_note: reason ? `【取消原因】${reason}` : null,
          })
          .eq('id', ticket_id)
          .in('status', ['pending', 'processing', 'ready']);
        if (role === '销售顾问') xq = xq.or(`created_by.eq.${uid},assigned_to.eq.${uid}`);
        const { data, error } = await xq.select().single();

        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });
        if (!data) return json(409, { success: false, message: '工单不存在、无权操作或状态已变更' });

        await addOpLog(supabaseAdmin, uid, 'after_sales_ticket_cancel', `取消工单 ${ticket_id}`);
        return json(200, { success: true, result: data });
      }

      // ---------- 编辑（只允许改非状态字段）----------
      if (action === 'ticket_update') {
        if (!hasPerm('after_sales_ticket_update')) return json(403, { success: false, message: '无权限' });
        const { ticket_id, description, repair_fee, repair_note, source_order_id, source_order_no } = body;
        if (!ticket_id) return json(400, { success: false, message: '工单ID必填' });

        const patch = {};
        if (description !== undefined) patch.description = description;
        // 维修费涉及金额：销售只能改自己创建/接手的单，且不得自行填写维修费，
        // 避免给自己的工单虚报费用。店长/超管/财务可以改。
        if (repair_fee !== undefined && role !== '销售顾问') patch.repair_fee = Number(repair_fee) || 0;
        if (repair_note !== undefined) patch.repair_note = repair_note;
        if (source_order_id !== undefined) patch.source_order_id = source_order_id || null;
        if (source_order_no !== undefined) patch.source_order_no = source_order_no || null;
        if (Object.keys(patch).length === 0) return json(400, { success: false, message: '没有可更新的字段' });

        let uq = supabaseAdmin
          .from('after_sales_tickets')
          .update(patch)
          .eq('id', ticket_id);
        if (role === '销售顾问') uq = uq.or(`created_by.eq.${uid},assigned_to.eq.${uid}`);
        const { data, error } = await uq.select().single();

        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });
        if (!data) return json(409, { success: false, message: '工单不存在或无权操作' });
        await addOpLog(supabaseAdmin, uid, 'after_sales_ticket_update', `更新工单 ${ticket_id}`);
        return json(200, { success: true, result: data });
      }

      // ---------- 列表 ----------
      if (action === 'ticket_list') {
        if (!hasPerm('after_sales_ticket_list')) return json(403, { success: false, message: '无权限' });
        const { page = 1, size = 20, customer_id, status, ticket_type } = body;
        const offset = (Number(page) - 1) * Number(size);

        let q = supabaseAdmin
          .from('after_sales_tickets')
          .select('*', { count: 'exact' })
          .order('created_at', { ascending: false })
          .range(offset, offset + Number(size) - 1);

        // 销售顾问只看「自己建的」或「自己接的」单；店长/超管/财务看全店
        if (role === '销售顾问') q = q.or(`created_by.eq.${uid},assigned_to.eq.${uid}`);
        if (customer_id) q = q.eq('customer_id', customer_id);
        if (status) q = q.eq('status', status);
        if (ticket_type) q = q.eq('ticket_type', ticket_type);

        const { data, error, count } = await q;
        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });
        return json(200, { success: true, result: { list: data, total: count } });
      }

      // ---------- 详情 ----------
      if (action === 'ticket_detail') {
        if (!hasPerm('after_sales_ticket_detail')) return json(403, { success: false, message: '无权限' });
        const { ticket_id } = body;
        if (!ticket_id) return json(400, { success: false, message: '工单ID必填' });

        const { data, error } = await supabaseAdmin
          .from('after_sales_tickets')
          .select('*')
          .eq('id', ticket_id)
          .single();

        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });

        // 详情同样按归属过滤，否则改个 id 就能绕过列表看别人的单
        if (role === '销售顾问' && data.created_by !== uid && data.assigned_to !== uid) {
          return json(403, { success: false, message: '无权查看该工单' });
        }
        return json(200, { success: true, result: data });
      }

      // ---------- 看板 ----------
      if (action === 'ticket_board') {
        if (!hasPerm('after_sales_ticket_board')) return json(403, { success: false, message: '无权限' });

        const { data, error } = await supabaseAdmin
          .from('after_sales_tickets')
          .select('id, customer_id, ticket_type, description, status, repair_fee, repair_note, created_at, accepted_at, finished_at, pickup_at, assigned_to, created_by, creator_name')
          .in('status', ['pending', 'processing', 'ready'])
          .order('finished_at', { ascending: true, nullsFirst: false });

        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });

        // 看板也要跟着归属收窄，否则销售能从看板上看到全店待办
        const visible = role === '销售顾问'
          ? (data || []).filter(t => t.created_by === uid || t.assigned_to === uid)
          : (data || []);

        // 单独查客户信息，避免关联查询踩外键名的坑
        const custIds = [...new Set(visible.map(t => t.customer_id))];
        const { data: custs } = custIds.length
          ? await supabaseAdmin.from('customers').select('id, name, phone').in('id', custIds)
          : { data: [] };
        const custMap = Object.fromEntries((custs || []).map(c => [c.id, c]));

        const now = Date.now();
        const rows = visible.map(t => ({
          ...t,
          customer_name: custMap[t.customer_id]?.name || '未知客户',
          customer_phone: custMap[t.customer_id]?.phone || '',
          days_waiting: t.finished_at ? Math.floor((now - new Date(t.finished_at)) / 86400000) : null,
        }));

        const board = {
          pending: rows.filter(t => t.status === 'pending'),
          processing: rows.filter(t => t.status === 'processing'),
          ready: rows.filter(t => t.status === 'ready'),
        };
        const overdue = board.ready.filter(t => t.days_waiting >= 7);

        const done = rows.filter(t => t.accepted_at && t.finished_at);
        const summary = {
          total_open: rows.length,
          ready_count: board.ready.length,
          overdue_count: overdue.length,
          overdue_fee: overdue.reduce((s, t) => s + Number(t.repair_fee || 0), 0),
          avg_repair_days: done.length
            ? Math.round(done.reduce((s, t) =>
              s + (new Date(t.finished_at) - new Date(t.accepted_at)) / 86400000, 0) / done.length * 10) / 10
            : 0,
        };

        return json(200, { success: true, result: { board, overdue, summary } });
      }

      if (action === 'aftersale_create') {
        if (!hasPerm('after_sales_aftersale_create')) return json(403, { success: false, message: '无权限' });
        const {
          ticket_id,
          customer_id,
          aftersale_type,
          source_order_id,
          source_order_no,
          return_items,
          exchange_items,
          refund_amount,
          add_amount,
          net_amount,
          remark
        } = body;
        if (ticket_id && !source_order_id) return json(400, { success: false, message: '工单转售后订单必须关联原销售订单' });

        // 售后业绩扣原订单销售，所以先把原单的销售抓出来存到这张单上。
        // 没关联订单的「直接售后」没有原单，留 null，统计时退回按录单人算。
        // 同时从原单反查 customer_id：前端「关联订单」分支只传 source_order_id，不带客户，
        // 若这里不补，按单售后会在下面的必填校验处 400（历史遗留，一直建不出来）。
        let sourceOrderStaffId: string | null = null;
        let resolvedCustomerId = customer_id ? String(customer_id) : '';
        if (source_order_id) {
          const { data: srcOrder } = await supabaseAdmin
            .from('orders')
            .select('id, staff_user_id, customer_id')
            .eq('id', source_order_id)
            .eq('is_deleted', false)
            .maybeSingle();
          if (ticket_id && !srcOrder) return json(400, { success: false, message: '原销售订单不存在或已删除' });
          sourceOrderStaffId = srcOrder?.staff_user_id || null;
          if (!resolvedCustomerId && srcOrder?.customer_id) resolvedCustomerId = String(srcOrder.customer_id);
        }

        if (!resolvedCustomerId) return json(400, { success: false, message: '客户ID必填' });

        // 退款上限由数据库原子函数校验并写入：函数内对原订单行加 FOR UPDATE，
        // 把「查已退 → 校验 → 插入」放进同一事务，杜绝并发超额退款（Edge 做不到原子 CAS）。
        // 客户端只提「申请值」，最终入库金额（含 net_amount）由函数重算。
        const requestedRefund = Number(refund_amount) || 0;
        const finalAdd = Math.round(Math.max(0, Number(add_amount) || 0) * 100) / 100;
        const now = new Date();
        const aftersale_no = `AS${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}${Math.floor(Math.random() * 10000).toString().padStart(4, '0')}`;

        const payload = {
          aftersale_no,
          customer_id: resolvedCustomerId,
          source_order_id: source_order_id || null,
          source_order_no: source_order_no || null,
          aftersale_type,
          return_items: return_items ?? [],
          exchange_items: exchange_items ?? [],
          refund_amount: Math.round(Math.max(0, requestedRefund) * 100) / 100,
          add_amount: finalAdd,
          net_amount: 0, // 由函数按 add-refund 重算，不信任客户端
          remark: remark ?? '',
          status: 'pending_review',
          created_by: uid,
          creator_name: userName || '',
          source_order_staff_id: sourceOrderStaffId,
        };

        const { data: guardRes, error: guardRpcErr } = await supabaseAdmin.rpc(
          'create_aftersale_with_guard',
          { p_payload: payload, p_return_items: return_items ?? [] }
        );
        if (guardRpcErr) return json(500, { success: false, message: dbErr(guardRpcErr, '创建售后单') });
        if (!guardRes || guardRes.ok === false) {
          return json(400, { success: false, message: guardRes?.reason || '退款校验未通过' });
        }
        const data = guardRes.result;

        if (ticket_id) {
          await supabaseAdmin
            .from('after_sales_tickets')
            .update({ ticket_status: 'converted' })
            .eq('id', ticket_id);
        }
        await addOpLog(supabaseAdmin, uid, 'aftersale_create', `新建售后订单 ${data.id}`);
        return json(200, { success: true, result: data });
      }

      if (action === 'aftersale_update') {
        if (!hasPerm('after_sales_aftersale_update')) return json(403, { success: false, message: '无权限' });
        const { id, aftersale_type, return_items, exchange_items, refund_amount, add_amount, remark } = body;
        if (!id) return json(400, { success: false, message: '售后订单ID必填' });

        const { data: cur, error: curErr } = await supabaseAdmin
          .from('aftersale_orders')
          .select('id, source_order_id, refund_amount, status')
          .eq('id', id)
          .maybeSingle();
        if (curErr) return json(500, { success: false, message: dbErr(curErr, '读取售后单') });
        if (!cur) return json(404, { success: false, message: '售后单不存在' });
        if (cur.status === 'approved') {
          return json(409, { success: false, message: '已审核通过的售后单不能再改金额，请另建冲销单' });
        }

        // 同上：金额校验 + 写入走数据库原子函数（行锁串行化并发退款）。
        const requestedRefund = Number(refund_amount) || 0;
        const finalAdd = Math.round(Math.max(0, Number(add_amount) || 0) * 100) / 100;
        const payload = {
          aftersale_type,
          return_items: return_items ?? [],
          exchange_items: exchange_items ?? [],
          refund_amount: Math.round(Math.max(0, requestedRefund) * 100) / 100,
          add_amount: finalAdd,
          net_amount: 0, // 由函数按 add-refund 重算
          remark,
        };

        const { data: guardRes, error: guardRpcErr } = await supabaseAdmin.rpc(
          'update_aftersale_with_guard',
          { p_id: String(id), p_payload: payload, p_return_items: return_items ?? [] }
        );
        if (guardRpcErr) return json(500, { success: false, message: dbErr(guardRpcErr, '更新售后单') });
        if (!guardRes || guardRes.ok === false) {
          // 已审核通过的单据在 Edge 侧已用 409 拦截；这里兜底数据库侧的同类拒绝
          const msg = guardRes?.reason || '退款校验未通过';
          return json(/审核/.test(msg) ? 409 : 400, { success: false, message: msg });
        }
        const data = guardRes.result;
        await addOpLog(supabaseAdmin, uid, 'aftersale_update', `更新售后订单 ${id}`);
        return json(200, { success: true, result: data });
      }

      if (action === 'aftersale_list') {
        if (!hasPerm('after_sales_aftersale_list')) return json(403, { success: false, message: '无权限' });
        const { page = 1, size = 20, customer_id, status, source_order_id, dateFrom, dateTo, staff_uid } = body;
        const offset = (Number(page) - 1) * Number(size);
        let q = supabaseAdmin
          .from('aftersale_orders')
          .select('*', { count: 'exact' })
          .order('created_at', { ascending: false })
          .range(offset, offset + Number(size) - 1);

        // 销售顾问看「自己提交的」+ 自己原单被别人代办的；管理岗（超管/店长/财务）看全店，可选按顾问筛
        if (role === '销售顾问') {
          q = q.or(`created_by.eq.${uid},source_order_staff_id.eq.${uid}`);
        } else if (staff_uid) {
          q = q.eq('created_by', staff_uid);
        }
        if (customer_id) q = q.eq('customer_id', customer_id);
        if (status) q = q.eq('status', status);
        if (source_order_id) q = q.eq('source_order_id', source_order_id);
        if (dateFrom) q = q.gte('created_at', dateFrom);
        if (dateTo) q = q.lte('created_at', `${dateTo}T23:59:59`);

        const { data, error, count } = await q;
        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });
        return json(200, { success: true, result: data, total: count ?? (data || []).length });
      }

      if (action === 'aftersale_detail') {
        if (!hasPerm('after_sales_aftersale_detail')) return json(403, { success: false, message: '无权限' });
        const { id } = body;
        if (!id) return json(400, { success: false, message: '售后订单ID必填' });
        let q = supabaseAdmin.from('aftersale_orders').select('*').eq('id', id);
        if (role === '销售顾问') q = q.or(`created_by.eq.${uid},source_order_staff_id.eq.${uid}`);
        const { data, error } = await q.single();
        if (error) return json(500, { success: false, message: dbErr(error, '数据操作') });
        return json(200, { success: true, result: data });
      }

      if (action === 'aftersale_audit') {
        if (!hasPerm('after_sales_aftersale_audit')) return json(403, { success: false, message: '无权限' });
        const { id, pass, audit_remark } = body;
        if (!id) return json(400, { success: false, message: '售后订单ID必填' });
        const nextStatus = pass ? 'approved' : 'rejected';
        // 乐观锁：只允许 pending_review → approved/rejected 一次流转。
        // 不加这个条件，管理员可以把「已审核通过」的单据再驳回，而
        // create_aftersale_with_guard 的已退口径是 status <> 'rejected'，
        // 驳回会释放占用额度，导致同一原单可以重复退款（绕过原子校验）。
        const { data, error } = await supabaseAdmin
          .from('aftersale_orders')
          .update({
            status: nextStatus,
            audit_remark: audit_remark ?? '',
            audit_by: uid,
            audit_at: new Date().toISOString()
          })
          .eq('id', id)
          .eq('status', 'pending_review')
          .select()
          .maybeSingle();
        if (error) return json(500, { success: false, message: dbErr(error, '审核售后单') });
        if (!data) return json(409, { success: false, message: '仅待审核的售后单可审核；已通过/已驳回的单据不能再改状态，如需冲销请另建售后单' });
        await addOpLog(supabaseAdmin, uid, 'aftersale_audit', `售后订单${id}审核：${nextStatus}`);
        return json(200, { success: true, result: data });
      }

      // ===================== get_order_simple：模糊搜索订单 =====================
      if (action === 'get_order_simple') {
        const { keyword } = body;   // body 已在上面 await req.json() 解出，含 module/action/keyword
        if (!keyword) return json(400, { message: '缺少搜索关键词' });

        try {
          // 1. 按订单号模糊搜（用 supabaseAdmin，不是 db / supabase）
          const { data: orders } = await supabaseAdmin
            .from('orders')
            .select('id, order_no, total_amount, customer_id, created_at, status, staff_user_id')
            .eq('status', '已完成')
            .ilike('order_no', `%${keyword}%`)
            .order('created_at', { ascending: false })
            .limit(20);

          let finalOrders = orders || [];

          // 2. 订单号没命中，再按客户姓名/手机号模糊搜
          if (finalOrders.length === 0) {
            // 过滤 PostgREST or 表达式的语法字符，防止 keyword 破坏过滤条件
            const safeKw = String(keyword ?? '').replace(/[(),.!*%]/g, '');
            const { data: custs } = safeKw
              ? await supabaseAdmin
                .from('customers')
                .select('id, name, phone')
                .or(`name.ilike.%${safeKw}%,phone.ilike.%${safeKw}%`)
                .limit(20)
              : { data: [] as any[] };

            if (custs && custs.length > 0) {
              const custIds = custs.map(c => c.id);
              const { data: ordByCust } = await supabaseAdmin
                .from('orders')
                .select('id, order_no, total_amount, customer_id, created_at, status, staff_user_id')
                .eq('status', '已完成')
                .in('customer_id', custIds)
                .order('created_at', { ascending: false })
                .limit(20);
              finalOrders = ordByCust || [];
            }
          }

          if (finalOrders.length === 0) {
            return json(200, { success: true, list: [] });
          }

          // 3. 批量富化客户信息与商品明细
          const orderIds = finalOrders.map(o => o.id);
          const custIds = [...new Set(finalOrders.map(o => o.customer_id))];

          const staffIds = [...new Set(finalOrders.map(o => o.staff_user_id).filter(Boolean))];

          const [custRes, itemsRes, staffRes] = await Promise.all([
            supabaseAdmin.from('customers').select('id, name, phone').in('id', custIds),
            supabaseAdmin.from('order_items').select('*').in('order_id', orderIds),
            staffIds.length
              ? supabaseAdmin.from('staff_roles').select('user_id, full_name').in('user_id', staffIds)
              : Promise.resolve({ data: [] as any[] })
          ]);

          const custMap = {};
          (custRes.data || []).forEach(c => { custMap[c.id] = c; });

          const itemsMap = {};
          (itemsRes.data || []).forEach(it => {
            if (!itemsMap[it.order_id]) itemsMap[it.order_id] = [];
            itemsMap[it.order_id].push(it);
          });

          const staffMap = {};
          ((staffRes as any).data || []).forEach(s => { staffMap[s.user_id] = s.full_name; });

          const list = finalOrders.map(o => ({
            ...o,
            customers: custMap[o.customer_id] || null,
            order_items: itemsMap[o.id] || [],
            // 让操作人一眼看出这单是谁卖的（售后业绩扣原单销售）
            staff_name: staffMap[o.staff_user_id] || null
          }));

          return json(200, { success: true, list });

        } catch (e) {
          console.error('get_order_simple error:', e);
          return json(500, { message: '查询失败，请稍后重试' });
        }
      }

      return json(400, { success: false, message: 'after_sales 未知 action' });
    }

    return bad('未匹配到具体的业务逻辑');

  } catch (err) {
    // 兜底异常：业务校验文案可回显，底层错误统一收敛，避免 SQL/表结构等内部信息回流客户端。
    // 白名单与 staff_manager 保持一致，另加「超出」以放行退款上限一类提示。
    console.error('Function Error:', (err as Error).message, (err as Error).stack);
    const msg = (err as Error).message || '';
    const safe = /失败|至少|必填|无效|不存在|无权|不能|尚未|已存在|越权|未找到|未分配|不合法|格式|超出/.test(msg);
    return json(500, { success: false, error: '服务器内部错误', message: safe ? msg : '服务器内部错误，请稍后重试' });
  }
});