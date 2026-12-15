
// ==========================================
// app-order.js - 订单管理、话术库、AI生成话术、营销日历
// ==========================================
/* ================== 1. 订单管理 ================== */
let _auditDiscountPiece = 6, _auditDiscountWeight = 50;
let _currentEditingOrderId = null,_currentEditingOrderNo = null;
let _orderItemIdx = 0;
let _orderLoadSeq = 0, _orderPage = 1, _orderPageSize = (window.CONFIG?.RULES?.PAGE_SIZE) || 10, _orderTotalCount = 0, _orderFilterSig = '', _orderClampRetry = false;
let _orderFilterCustId = null, _orderFilterCustName = '';
let _orderSubmitting = false;
let _maxRoundAmount = 50;

const PRODUCT_DICT = {
  '足金': ['足金手镯', '足金手链(串)', '足金挂坠', '足金套链', '足金项链', '足金项圈', '足金戒指', '足金耳饰', '足金投资金条', '足金金豆', '足金工艺金条', '足金摆件'],
  '22K': ['22K套链', '22K项链', '22K戒指', '22K手镯', '22K手链', '22K耳饰', '22K挂坠'],
  '18K': ['18K套链', '18K项链', '18K戒指', '18K手镯', '18K手链', '18K耳饰', '18K钻戒', '18K挂坠'],
  '铂金': ['铂金套链', '铂金项链', '铂金戒指', '铂金手镯', '铂金手链', '铂金耳饰', '铂金挂坠'],
  '珠宝': ['珍珠项链'], '其他': ['编织绳', '纲绳']
};

const _EN2CN = { draft: '草稿', pending_review: '待审核', completed: '已完成', cancelled: '已取消', rejected: '已驳回' };
const _CN2EN = { '草稿': ['草稿', 'draft'], '待审核': ['待审核', 'pending_review'], '已完成': ['已完成', 'completed'], '已取消': ['已取消', 'cancelled'], '已驳回': ['已驳回', 'rejected'] };

function normStatus(v) { return _EN2CN[v] || v || '草稿'; }
const statusLabel = v => normStatus(v);
const loadOrdersSoon = debounce(() => loadOrders(), 300);
// 搜索框与下拉筛选语义不同但行为一致，共用同一个防抖实例，避免连续操作触发两次请求
const debounceSearchOrders = loadOrdersSoon;

// 话术「适用生命周期」筛选项：新增话术与 AI 批量生成两处共用，改选项只改这里
const LIFECYCLE_OPTIONS = [
  ['', '通用（所有生命周期可用）'],
  ['潜客期,新客期', '潜客/新客期'],
  ['成长期', '成长期'],
  ['成熟期', '成熟期'],
  ['衰退期,流失期', '衰退/流失期']
];
const lifecycleOptionsHtml = () => LIFECYCLE_OPTIONS.map(([v, label]) => `<option value="${v}">${label}</option>`).join('');

/** 清空订单搜索关键词，连同客户筛选条一起复位 */
function clearOrderSearch() {
  const input = document.getElementById('orderSearch');
  if (input) { input.value = ''; input.focus(); }
  const btn = document.getElementById('clearOrderSearch');
  if (btn) btn.style.display = 'none';
  _orderFilterCustId = null;
  _orderFilterCustName = '';
  const fb = document.getElementById('orderCustFilterBar');
  if (fb) fb.style.display = 'none';
  loadOrders();
}

document.addEventListener('DOMContentLoaded', () => {
  const inp = document.getElementById('orderSearch');
  const btn = document.getElementById('clearOrderSearch');
  if (inp && btn) {
    inp.addEventListener('input', function () { btn.style.display = this.value ? 'block' : 'none'; });
    if (inp.value) btn.style.display = 'block';
  }
});

function statusTagCls(cn) {
  return {
    '草稿': 'tag tag-lifecycle 沉睡',
    '待审核': 'tag tag-lifecycle',
    '已驳回': 'tag tag-lifecycle 流失期',
    '已完成': 'tag tag-rfm 高价值',
    '已取消': 'tag tag-lifecycle 沉睡'
  }[cn] || 'tag';
}

const _ORDER_TRANSITIONS = {
  '草稿': ['待审核'],
  '待审核': ['草稿','已完成', '已驳回', '已取消'],
  '已驳回': ['待审核', '已取消'],
  '已完成': ['已取消'],
  '已取消': []
};

function canTransferOrder(from, to) {
  return (_ORDER_TRANSITIONS[normStatus(from)] || []).includes(to);
}

// ================== 订单加载与渲染 ==================

async function viewOrdersForCust(custId, custName) {
  if (!custName) {
    const c = (window._customers || []).find(x => String(x.id) === String(custId));
    custName = c ? (c.name || c[S.cName] || '客户') : '客户';
  }
  openSearchModal('📋 ' + custName + ' 的订单', '<div style="text-align:center;color:var(--text-3);padding:24px;">订单加载中...</div>');
  
  try {
    const { data, error } = await db.from('orders').select('id, order_no, order_date, total_amount, status, remark, created_at, staff_user_id').eq('customer_id', Number(custId)).order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    
    const rows = (data || []).map(r => ({ ...r, status: normStatus(r.status) }));
    const staffMap = new Map();
    (_staffRows || []).forEach(s => { if (s[S.sUserId]) staffMap.set(String(s[S.sUserId]), s[S.sName] || s.name || '-'); });
    
    if (!rows.length) {
      document.getElementById('searchModalBody').innerHTML = '<div class="empty-state"><div class="empty-icon">📋</div><div class="empty-text">该客户暂无订单</div></div>';
      return;
    }
    
    const total = rows.filter(r => r.status === '已完成').reduce((s, r) => s + (+r.total_amount || 0), 0);
    const html = rows.map(r => {
      const st = staffMap.get(String(r.staff_user_id));
      const remarkHtml = r.remark ? `<div style="font-size:12px;color:var(--text-2);margin-top:6px;">备注：${esc(r.remark)}</div>` : '';
      return `
        <div style="background:var(--white);border:1px solid var(--line-3);border-radius:10px;padding:14px;margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span style="font-family:monospace;font-size:12px;color:var(--text-7);">${esc(r.order_no || '-')}</span>
            <span class="${statusTagCls(r.status)}">${statusLabel(r.status)}</span>
          </div>
          <div style="font-size:20px;font-weight:700;color:var(--danger);margin:8px 0;">¥${fmt(r.total_amount)}</div>
          <div style="font-size:12px;color:var(--text-5);">
            日期：${r.order_date ? dateStr(r.order_date) : dateStr(r.created_at)}
            ${st ? '　|　接待：' + esc(st) : ''}
          </div>
          ${remarkHtml}
          <div style="margin-top:10px; display:flex; gap:16px; align-items:center;">
            <button class="link-btn blue" onclick="closeSearchModal(); openOrderDetail(${r.id})">查看详情</button>
            <button class="link-btn green" onclick="quickReorder(${r.id})">🔁 同款快开</button>
          </div>
        </div>`;
    }).join('');
    
    document.getElementById('searchModalBody').innerHTML =
      `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--text-2);margin-bottom:12px;">
        <span>共 ${rows.length} 单</span>
        <span>成交金额：<strong style="color:var(--danger);">¥${fmt(total)}</strong></span>
      </div>` + html;
  } catch (e) {
    closeSearchModal();
    toast('加载订单异常：' + (e && e.message || ''), 'error');
  }
}

// 同款快开：读取原订单商品明细，打开新建订单表单并预填客户与商品
async function quickReorder(orderId) {
  try {
    const { data: o, error: oErr } = await db.from('orders').select('customer_id').eq('id', orderId).maybeSingle();
    if (oErr) throw oErr;
    if (!o) { toast('原订单不存在', 'error'); return; }
    const { data: items, error: iErr } = await db.from('order_items').select('*').eq('order_id', orderId);
    if (iErr) throw iErr;
    if (!items || !items.length) { toast('原订单没有商品明细，无法同款快开', 'warning'); return; }
    if (typeof closeModal === 'function') closeModal();
    if (typeof closeSearchModal === 'function') closeSearchModal();
    await openAddOrder(o.customer_id, null, false, items);
  } catch (e) {
    toast('同款快开失败：' + (e && e.message || '未知错误'), 'error');
  }
}

// 开单实时提示：根据已填商品名，一次 RPC 拿回「买过同类商品的客户数 / 其中多次下单人数」
// 改造前是 3 次链式查询，且第 3 次 in(customer_id) 没有 limit，客户多时会拉回上千行，
// 手机 4G 下边打商品名边等；现在合并成数据库端聚合，一次往返只回两个整数。
let _orderSimTimer = null;
let _orderSimKw = '';
let _orderSimSeq = 0;
function scheduleOrderSimilarHint() {
  clearTimeout(_orderSimTimer);
  _orderSimTimer = setTimeout(updateOrderSimilarHint, 500);
}
function resetOrderSimilarHint() {
  clearTimeout(_orderSimTimer);
  _orderSimKw = '';
  _orderSimSeq++;
  const box = document.getElementById('orderSimilarHint');
  if (box) { box.style.display = 'none'; box.innerHTML = ''; }
}
async function updateOrderSimilarHint() {
  const box = document.getElementById('orderSimilarHint');
  if (!box) return;
  const first = [...document.querySelectorAll('#orderItemsContainer > div[id^="oItem_"]')]
    .map(r => (r.querySelector('.oi-name')?.value || '').trim())
    .find(Boolean);
  if (!first) { box.style.display = 'none'; _orderSimKw = ''; return; }
  const kw = first.slice(0, 8);
  if (kw === _orderSimKw) return;                // 同一个关键词不重复请求
  _orderSimKw = kw;
  const seq = ++_orderSimSeq;
  try {
    // 3 秒兜底：网络差时不至于让提示条一直挂在"查询中"或阻塞后续输入
    const reqP = Promise.resolve(db.rpc('fn_order_similar_stat', { p_kw: kw }))
      .catch(e => ({ data: null, error: e }));
    const tP = new Promise(res => setTimeout(() => res({ data: null, error: 'timeout' }), 3000));
    const { data, error } = await Promise.race([reqP, tP]);
    if (seq !== _orderSimSeq) return;            // 已有更新的输入，丢弃过期结果
    if (error || !data || !data.length) { box.style.display = 'none'; return; }
    const n = Number((data[0] || {}).similar_cust || 0);
    const r = Number((data[0] || {}).repeat_cust || 0);
    if (!n) { box.style.display = 'none'; return; }
    box.style.display = 'block';
    box.innerHTML = `💡 历史同类：<b>${n}</b> 位客户买过与「${esc(first)}」相似的商品${r ? `，其中 <b>${r}</b> 位累计下单 2 次以上` : ''}。<span style="color:var(--text-5);">（供参考）</span>`;
  } catch (e) {
    if (seq === _orderSimSeq) box.style.display = 'none';
  }
}

function clearOrderCustFilter() {
  _orderFilterCustId = null;
  _orderFilterCustName = '';
  loadOrders();
}

function clearOrderDateFilter() {
  _orderPage = 1;
  const f = document.getElementById('orderDateFrom'), t = document.getElementById('orderDateTo');
  if (f) f.value = '';
  if (t) t.value = '';
  loadOrders();
}

function drillToOrders(startDate, endDate, label) {
  _orderFilterCustId = null;
  _orderFilterCustName = '';
  const f = document.getElementById('orderDateFrom'), t = document.getElementById('orderDateTo');
  if (f) f.value = startDate || '';
  if (t) t.value = endDate || '';
  const st = document.getElementById('orderStatusFilter');
  if (st) st.value = 'completed';
  const kw = document.getElementById('orderSearch');
  if (kw) kw.value = '';
  switchPage('orders');
  if (label) toast(`趋势节点「${label}」成交订单`, 'success');
}

async function loadOrders() {
  checkOrderExportBtn();
  const _seq = ++_orderLoadSeq;
  
  try {
    const kw = (document.getElementById('orderSearch')?.value || '').trim();
    const safe = kw.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
    
    if (kw) {
      _orderFilterCustId = null;
      _orderFilterCustName = '';
      const fb = document.getElementById('orderCustFilterBar');
      if (fb) fb.style.display = 'none';
    }
    
    const rawStatus = (document.getElementById('orderStatusFilter')?.value || '').trim();
    const isSalesRole = window._currentUser?.role === '销售顾问';
    const dateFrom = document.getElementById('orderDateFrom')?.value || '';
    const dateTo = document.getElementById('orderDateTo')?.value || '';

    // 筛选条件一变就回第 1 页。
    // 否则「停在第 3 页 + 搜索后只剩 1 条」会请求 range(20,29)，PostgREST 直接回
    // 416 Requested range not satisfiable，列表就变成“加载订单异常”。
    const _sig = [kw, rawStatus, dateFrom, dateTo, _orderFilterCustId || ''].join('|');
    if (_sig !== _orderFilterSig) { _orderFilterSig = _sig; _orderPage = 1; }

    const from = (_orderPage - 1) * _orderPageSize;
    const to = from + _orderPageSize - 1;
    const tb = document.getElementById('orderTbody');
    
    if (tb && safe) {
      tb.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 40px; color:var(--brand); font-size:14px;"><div class="spinner" style="margin-bottom:8px;"></div>🔍 正在极速检索...</td></tr>';
    }
    
    // count=exact 必须保留：Supabase 只有看到这个参数才会让 PostgREST 返回 Content-Range 总数，
    // 否则 count 恒为 null，分页总数会退化成「当前页行数」，永远只显示 1 页。
    // 关键词下推后已经不需要把 500 条拉到前端过滤，但计数参数不能一起去掉。
    let statusArr = null; // 用于传给 RPC
    if (rawStatus) {
      const cn = normStatus(rawStatus);
      statusArr = _CN2EN[cn] || [cn]; // 准备状态数组
    }

    // 关键词下推到数据库。
    // 原来是把最近 500 单拉到前端再 filter，单量一多就搜不到老单，还会误报"无结果"。
    // 订单表本身没有姓名/手机号，所以先在 customers 里按关键词找候选 id，再和订单号一起 OR。
    let orExpr = '';
    if (safe) {
      const { data: cHit } = await db.from(S.cust)
        .select('id')
        .or(`${S.cName}.ilike.%${safe}%,${S.cPhone}.ilike.%${safe}%`)
        .limit(200);
      const kwCustIds = (cHit || []).map(r => r.id).filter(v => v != null);
      const parts = [`order_no.ilike.%${safe}%`];
      if (kwCustIds.length) parts.push(`customer_id.in.(${kwCustIds.join(',')})`);
      orExpr = parts.join(',');
    }

    // 数据查询与总数查询共用同一套过滤，避免两处条件写法漂移
    const COLS = 'id, order_no, order_date, total_amount, status, remark, created_at, staff_user_id, customer_id, original_amount, trade_in_amount, trade_in_weight, trade_in_details, rounding_amount, is_special_audit';
    const applyFilters = (builder) => {
      let x = builder.eq('is_deleted', false);
      if (isSalesRole) x = x.eq('staff_user_id', window._currentUser.id);
      if (statusArr) x = x.in('status', statusArr);
      if (_orderFilterCustId) x = x.eq('customer_id', _orderFilterCustId);
      if (dateFrom) x = x.gte('order_date', dateFrom);
      if (dateTo) x = x.lte('order_date', dateTo);
      if (orExpr) x = x.or(orExpr);
      return x;
    };
    const buildListQuery = () => applyFilters(db.from('orders').select(COLS, { count: 'exact' }));
    
    // 一条查询同时取数据和总数，列表与分页口径不可能再对不上
    let res = await buildListQuery().order('created_at', { ascending: false }).range(from, to);
    // 兜底：页码越界（筛选后总量变少、或别人删了单）时 PostgREST 回 416，重取第 1 页而不是报错
    if (res.error && _orderPage > 1 && /range not satisfiable|416|PGRST103/i.test(`${res.error.message || ''} ${res.error.code || ''}`)) {
      _orderPage = 1;
      res = await buildListQuery().order('created_at', { ascending: false }).range(0, _orderPageSize - 1);
    }
    const { data, error, count } = res;
    
    if (_seq !== _orderLoadSeq) return;
    if (error) throw error;
    
    let rows = data || [];
    let totalCount = (count != null) ? count : rows.length;

    // count 拿不到时（PostgREST 偶尔不回 Content-Range）单独再要一次精确总数，
    // 否则「共 N 条」会退化成当前页行数，看起来永远只有一页、怎么点都不翻页
    if (count == null) {
      try {
        const cRes = await applyFilters(db.from('orders').select('id', { count: 'exact', head: true }));
        if (cRes.count != null) totalCount = cRes.count;
        else if (cRes.error) console.warn('订单总数兜底查询失败', cRes.error.message);
      } catch (e) { console.warn('订单总数兜底查询异常', e); }
      // 连 Content-Range 都拿不到时，退一步只取 id 数行数（5000 单以内准确）
      if (totalCount === rows.length) {
        try {
          const idRes = await applyFilters(db.from('orders').select('id')).limit(5000);
          if (!idRes.error && Array.isArray(idRes.data) && idRes.data.length < 5000) {
            totalCount = idRes.data.length;
          }
        } catch (e) { console.warn('订单总数按行数兜底异常', e); }
      }
    }

    // 页码超出实际总页数（筛选/删除后总量变少）：拉回最后一页重取，避免空白页
    if (!rows.length && totalCount > 0 && _orderPage > 1 && !_orderClampRetry) {
      _orderClampRetry = true;
      _orderPage = Math.max(1, Math.ceil(totalCount / _orderPageSize));
      loadOrders().finally(() => { _orderClampRetry = false; });
      return;
    }

    const custIds = [...new Set(rows.map(r => r.customer_id).filter(id => !!id))];
    let custMap = {};
    if (custIds.length > 0) {
      const { data: custList } = await db.from(S.cust).select('id,name,phone').in('id', custIds);
      (custList || []).forEach(c => { custMap[String(c.id)] = c; });
    }
    rows = rows.map(r => ({ ...r, customers: custMap[String(r.customer_id)] || {} }));
    
    _orderRows = rows.map(r => ({ ...r, status: normStatus(r.status) }));
    _orderTotalCount = totalCount;
    
    const fb = document.getElementById('orderCustFilterBar');
    if (fb) fb.style.display = _orderFilterCustId ? 'flex' : 'none';
    if (_orderFilterCustId) {
      const fn = document.getElementById('orderCustFilterName');
      if (fn) fn.textContent = _orderFilterCustName;
    }
    
    renderOrders();
    const ce = document.getElementById('orderCount');
    if (ce) ce.textContent = `共 ${_orderTotalCount} 条`;
    
  } catch (e) {
    if (_seq === _orderLoadSeq) toast('加载订单异常：' + (e?.message || ''), 'error');
  }
}

/* ================== 批量审核（店长 / 超管） ==================
 * 口径：
 *  - 先弹出勾选窗：默认全选普通单，特价单（is_special_audit）置灰、必须逐单填审批意见
 *  - 只列「待审核」，沿用当前列表的关键词 / 日期 / 客户筛选，不受分页限制，一次最多 200 单
 *  - 每单都带乐观锁（状态仍是待审核才更新），逐单写审计日志，失败不影响其他单
 */

// 拉当前筛选下的待审核单（补客户名），最多 200 单
async function _fetchPendingOrders() {
  const kw = (document.getElementById('orderSearch')?.value || '').trim();
  const safe = kw.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
  const dateFrom = document.getElementById('orderDateFrom')?.value || '';
  const dateTo = document.getElementById('orderDateTo')?.value || '';

  let q = db.from('orders')
    .select('id, order_no, customer_id, is_special_audit, total_amount, order_date, created_at')
    .eq('is_deleted', false)
    .in('status', _CN2EN['待审核']);
  if (_orderFilterCustId) q = q.eq('customer_id', _orderFilterCustId);
  if (dateFrom) q = q.gte('order_date', dateFrom);
  if (dateTo) q = q.lte('order_date', dateTo);

  if (safe) {
    const { data: cHit } = await db.from(S.cust)
      .select('id')
      .or(`${S.cName}.ilike.%${safe}%,${S.cPhone}.ilike.%${safe}%`)
      .limit(200);
    const kwCustIds = (cHit || []).map(r => r.id).filter(v => v != null);
    const parts = [`order_no.ilike.%${safe}%`];
    if (kwCustIds.length) parts.push(`customer_id.in.(${kwCustIds.join(',')})`);
    q = q.or(parts.join(','));
  }

  const { data, error } = await q.order('created_at', { ascending: true }).limit(200);
  if (error) throw error;
  const rows = data || [];

  const custIds = [...new Set(rows.map(r => r.customer_id).filter(id => !!id))];
  if (custIds.length) {
    const { data: cs } = await db.from(S.cust).select('id,name').in('id', custIds);
    const nameMap = new Map((cs || []).map(c => [String(c.id), c.name || '']));
    rows.forEach(r => { r.customer_name = nameMap.get(String(r.customer_id)) || ''; });
  }
  return rows;
}

// 勾选窗：给店长/超管自由选择要批量通过哪些单
async function openBatchApprovePick() {
  if (typeof isAdmin !== 'function' || !isAdmin()) { toast('仅店长/超管可批量审核', 'error'); return; }
  const btn = document.getElementById('btnBatchApprove');
  if (btn && btn.dataset.busy === '1') return;

  const rawStatus = (document.getElementById('orderStatusFilter')?.value || '').trim();
  if (rawStatus && normStatus(rawStatus) !== '待审核') {
    toast('当前筛选不是「待审核」，先把状态下拉切到待审核再批量通过', 'warning');
    return;
  }

  const oldText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ 读取待审核单…'; }

  let rows = [];
  try {
    rows = await _fetchPendingOrders();
  } catch (e) {
    toast('读取待审核单失败：' + (e?.message || e), 'error');
    return;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldText || '✅ 批量审核'; }
  }

  if (!rows.length) { toast('当前筛选下没有待审核订单', 'warning'); return; }

  window._batchPickRows = rows;
  const normal = rows.filter(r => r.is_special_audit !== true);
  const special = rows.filter(r => r.is_special_audit === true);

  const trs = rows.map(r => {
    const isSpecial = r.is_special_audit === true;
    return `<tr style="border-top:1px solid var(--line-2);">
      <td style="padding:7px 4px;text-align:center;">
        <input type="checkbox" class="bp-pick" value="${r.id}" ${isSpecial ? 'disabled title="特价单需逐单填审批意见"' : 'checked'}>
      </td>
      <td style="padding:7px 6px;font-family:monospace;font-size:12px;">${esc(r.order_no || '-')}</td>
      <td style="padding:7px 6px;">${esc(r.customer_name || '-')}</td>
      <td style="padding:7px 6px;text-align:right;">¥${fmt(r.total_amount)}</td>
      <td style="padding:7px 6px;">${isSpecial
        ? '<span style="font-size:11px;color:#fff;background:#ff4d4f;padding:1px 5px;border-radius:4px;">特价待批</span>'
        : '<span style="font-size:11px;color:var(--text-6);">普通单</span>'}</td>
      <td style="padding:7px 6px;font-size:12px;color:var(--text-6);">${r.order_date ? dateStr(r.order_date) : dateStr(r.created_at)}</td>
    </tr>`;
  }).join('');

  const html = `
    <div style="font-size:13px;color:var(--text-7);line-height:1.8;margin-bottom:10px;">
      当前筛选下共 <b>${rows.length}</b> 单待审核：普通单 <b style="color:var(--success);">${normal.length}</b> 单，特价单 <b style="color:#ff4d4f;">${special.length}</b> 单（特价单必须逐单填审批意见，这里不可勾选）。
      ${rows.length >= 200 ? '<br><b>已达 200 单上限，其余请分批处理。</b>' : ''}
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
      <button class="btn-secondary" style="padding:4px 10px;font-size:12px;" onclick="_bpToggleAll(true)">全选</button>
      <button class="btn-secondary" style="padding:4px 10px;font-size:12px;" onclick="_bpToggleAll(false)">全不选</button>
      <span style="font-size:13px;color:var(--text-8);">已选 <b id="bpCount">${normal.length}</b> 单</span>
    </div>
    <div style="max-height:46vh;overflow:auto;border:1px solid var(--line-2);border-radius:6px;">
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead>
          <tr style="background:#f7f8fa;position:sticky;top:0;">
            <th style="width:36px;padding:8px 4px;"></th>
            <th style="text-align:left;padding:8px 6px;">单号</th>
            <th style="text-align:left;padding:8px 6px;">客户</th>
            <th style="text-align:right;padding:8px 6px;">金额</th>
            <th style="text-align:left;padding:8px 6px;">类型</th>
            <th style="text-align:left;padding:8px 6px;">日期</th>
          </tr>
        </thead>
        <tbody>${trs}</tbody>
      </table>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
      <button class="btn-secondary" onclick="closeModal()">取消</button>
      <button class="btn-primary" onclick="_bpConfirm()">通过已选</button>
    </div>`;

  openModal('批量审核 · 选择订单', html);
  document.querySelectorAll('#modalBody .bp-pick').forEach(cb => cb.addEventListener('change', _bpSyncCount));
  _bpSyncCount();
}

// 全选 / 全不选（只动可勾的普通单）
function _bpToggleAll(on) {
  document.querySelectorAll('#modalBody .bp-pick:not(:disabled)').forEach(cb => { cb.checked = !!on; });
  _bpSyncCount();
}

// 同步「已选 N 单」
function _bpSyncCount() {
  const ids = [...document.querySelectorAll('#modalBody .bp-pick:checked')].map(cb => cb.value);
  const el = document.getElementById('bpCount');
  if (el) el.textContent = ids.length;
  return ids;
}

async function _bpConfirm() {
  const ids = _bpSyncCount();
  if (!ids.length) { toast('先勾选要通过的订单', 'warning'); return; }
  const idSet = new Set(ids.map(String));
  const rows = (window._batchPickRows || []).filter(r => idSet.has(String(r.id)));
  const sum = rows.reduce((s, r) => s + (Number(r.total_amount) || 0), 0);
  const ok = await appConfirm(
    `确认把这 ${rows.length} 单一起审核通过吗？\n合计金额 ¥${fmt(sum)}`,
    { title: '批量审核', okText: `通过 ${rows.length} 单` }
  );
  if (!ok) return;
  closeModal();
  await _approveOrdersByIds(rows);
}

// 批量更新（一条 SQL 改一批）+ 审计日志 + 关提醒
async function _approveOrdersByIds(rows) {
  if (!rows.length) return;
  const btn = document.getElementById('btnBatchApprove');
  if (btn && btn.dataset.busy === '1') return;
  const oldText = btn ? btn.textContent : '';
  if (btn) { btn.dataset.busy = '1'; btn.disabled = true; btn.textContent = `审核中 0/${rows.length}`; }

  const fromStatusArr = _CN2EN['待审核'];
  const fails = [];
  const custIds = new Set();
  let done = 0;

  // 先走「一条 UPDATE 改全部」：50 单只花 1 次网络往返（原先是 50 次串行，十几秒）。
  // 「状态仍是待审核」这个条件保留在 where 里，乐观锁语义不变：被别人改过 / 已删除的单不命中，
  // 下面按单列成「状态已被他人改动」。
  // 万一整批被触发器或权限挡下来（批量时要么全成要么全不成），自动降级为逐单，保住「部分成功」。
  let bulkRows = null;
  try {
    const { data: upd, error: upErr } = await db.from('orders')
      .update({ status: '已完成' })
      .in('id', rows.map(r => r.id))
      .eq('is_deleted', false)
      .in('status', fromStatusArr)
      .select('id, order_no, customer_id');
    if (upErr) throw upErr;
    bulkRows = upd || [];
  } catch (e) {
    console.warn('批量 UPDATE 失败，降级为逐单审核', e && e.message);
    bulkRows = null;
  }

  if (bulkRows) {
    const okSet = new Set(bulkRows.map(r => String(r.id)));
    done = okSet.size;
    bulkRows.forEach(r => { if (r.customer_id) custIds.add(r.customer_id); });
    rows.forEach(r => { if (!okSet.has(String(r.id))) fails.push(`${r.order_no}：状态已被他人改动`); });
    // 审计日志失败不阻断主流程（批量时日志量大，异步发）
    bulkRows.forEach(r => {
      Promise.resolve()
        .then(() => logAudit('ORDER_STATUS', r.id, r.order_no || '', { from: '待审核', to: '已完成', batch: true }))
        .catch(e => console.warn('批量审核写审计日志失败', r.order_no, e));
    });
  } else {
    // 逐单兜底：一单失败不影响其他单
    let i = 0;
    for (const r of rows) {
      i++;
      if (btn) btn.textContent = `审核中 ${i}/${rows.length}`;
      try {
        const { data: upd, error: upErr } = await db.from('orders')
          .update({ status: '已完成' })
          .eq('id', r.id)
          .eq('is_deleted', false)
          .in('status', fromStatusArr)
          .select('id, customer_id');
        if (upErr) { fails.push(`${r.order_no}：${upErr.message}`); continue; }
        if (!upd || !upd.length) { fails.push(`${r.order_no}：状态已被他人改动`); continue; }
        done++;
        if (r.customer_id) custIds.add(r.customer_id);
        Promise.resolve()
          .then(() => logAudit('ORDER_STATUS', r.id, r.order_no || '', { from: '待审核', to: '已完成', batch: true }))
          .catch(e => console.warn('批量审核写审计日志失败', r.order_no, e));
      } catch (e) {
        fails.push(`${r.order_no}：${(e && e.message) || e}`);
      }
    }
  }

  if (btn) { btn.disabled = false; btn.textContent = oldText || '✅ 批量审核'; btn.dataset.busy = '0'; }

  invalidateOrderCache();
  // 与单条审核口径一致：这些客户若有超时未跟进提醒，一并关掉
  for (const cid of custIds) {
    try { await autoCloseWarnings(cid); } catch (e) { console.warn('批量审核后关闭提醒失败', cid, e); }
  }
  await loadOrders();

  if (fails.length) toast(`批量审核完成：成功 ${done} 单，失败 ${fails.length} 单 —— ${fails[0]}`, 'warning');
  else toast(`✅ 已批量审核通过 ${done} 单`, 'success');
}

// 兼容旧缓存页面里的 batchApproveOrders 调用
async function batchApproveOrders() { return openBatchApprovePick(); }

function renderOrders() {
  const tb = document.getElementById('orderTbody');
  if (!tb) return;

  const isSalesRole = (window._currentUser?.role || '') === '销售顾问';
  const thC = document.getElementById('th_consultant');
  if (thC) thC.style.display = isSalesRole ? 'none' : 'table-cell';
  // 批量审核只给店长/超管，销售看不到这个按钮
  const bb = document.getElementById('btnBatchApprove');
  if (bb) bb.style.display = (typeof isAdmin === 'function' && isAdmin()) ? 'inline-block' : 'none';
  
  let pager = document.getElementById('orderPager');
  if (!pager) {
    pager = document.createElement('div');
    pager.id = 'orderPager';
    pager.style.cssText = 'display:flex; justify-content:space-between; align-items:center; padding:16px 0; font-size:13px; color:#5f6368; flex-wrap:wrap; gap:10px;';
    tb.closest('table').parentNode.appendChild(pager);
  }
  
  if (!_orderRows.length) {
    tb.innerHTML = `<tr><td colspan="${isSalesRole ? 6 : 7}"><div class="empty-state"><div class="empty-icon">📋</div><div class="empty-text">暂无订单数据</div></div></td></tr>`;
    pager.style.display = 'none';
    return;
  }
  pager.style.display = 'flex';
  
  const staffMap = new Map();
  (_staffRows || []).forEach(s => { if (s.user_id) staffMap.set(String(s.user_id), s.full_name || s.name || '-'); });
  
  tb.innerHTML = _orderRows.map(r => {
    const cust = r.customers || {};
    const cn = normStatus(r.status);
    const staffName = staffMap.get(String(r.staff_user_id || r.staff_id)) || '-';
    
    let tradeInHtml = '';
    // 列出明细时按 type 只算换货部分；历史单无 type 时回落到 trade_in_amount
    const _rowDetails = Array.isArray(r.trade_in_details) ? r.trade_in_details : [];
    const _rowExchange = _rowDetails.length
      ? _rowDetails.filter(t => t && t.type !== 'recycle').reduce((s, t) => s + (Number(t.amount) || 0), 0)
      : Number(r.trade_in_amount) || 0;
    if (_rowExchange > 0) {
      tradeInHtml = `<br><span style="font-size:11px;color:var(--success);background:var(--success-bg);padding:1px 4px;border-radius:4px;">含抵扣 ¥${fmt(_rowExchange)}</span>`;
    }
    let roundingHtml = '';
    if (Number(r.rounding_amount) > 0) {
      roundingHtml = `<br><span style="font-size:11px;color:var(--warn);background:#fff3e0;padding:1px 4px;border-radius:4px;">已抹零 ¥${fmt(r.rounding_amount)}</span>`;
    } else if (Number(r.rounding_amount) < 0) {
      roundingHtml = `<br><span style="font-size:11px;color:var(--brand);background:var(--brand-bg);padding:1px 4px;border-radius:4px;">向上进位 +¥${fmt(Math.abs(r.rounding_amount))}</span>`;
    }
    let specialTag = '';
    if (r.is_special_audit === true) {
      // 待审核亮红「待批」，其余状态用灰标，避免历史特价单看起来像还在等审批
      specialTag = normStatus(r.status) === '待审核'
        ? `<span style="font-size:11px;color:var(--white);background:#ff4d4f;padding:1px 4px;border-radius:4px;margin-left:4px;">🔥特价待批</span>`
        : `<span style="font-size:11px;color:var(--white);background:#bdbdbd;padding:1px 4px;border-radius:4px;margin-left:4px;" title="已审批过的特价订单">特价</span>`;
    }
    
    // ⭐ 把所有的 data 属性安全地放在 tr 上，不写任何 onclick / oncontextmenu
    let h = `
      <tr data-id="${r.id}" 
          data-order-no="${esc(r.order_no || '')}"
          data-status="${cn}"
          data-cust-id="${cust.id || ''}"
          data-name="${esc(cust.name || '')}" 
          data-phone="${esc(cust.phone || '')}"
          style="cursor: pointer;" title="双击查看订单详情">
        <td><span style="font-family:monospace;font-size:12px;color:var(--text-7);">${esc(r.order_no || '-')}</span></td>
        <td>
          <div style="font-weight:500;">${esc(cust.name || '未知客户')}</div>
          <div style="font-size:11px;color:var(--text-5);">${esc(cust.phone || '')}</div>
          ${cust.id ? `<button class="link-btn blue" style="font-size:11px;margin-top:2px;padding:0;" onclick="openProfile(${cust.id})">👤 画像</button>` : ''}
        </td>
        <td>
          <span class="amount">¥${fmt(r.total_amount)}</span>
          ${tradeInHtml}
          ${roundingHtml}
        </td>
        <td><span class="${statusTagCls(cn)}">${statusLabel(cn)}</span>${specialTag}</td>
    `;
    if (!isSalesRole) h += `<td>${esc(staffName)}</td>`;
    h += `<td>${r.order_date ? dateStr(r.order_date) : dateStr(r.created_at)}</td><td>${renderOrderActions(r)}</td></tr>`;
    return h;
  }).join('');

  // ⭐ 核心改造：用原生事件绑定，绝对不出错
  tb.querySelectorAll('tr[data-id]').forEach(tr => {
    // 1. 双击行
    tr.addEventListener('dblclick', function(e) {
      if (e.target.closest('button') || e.target.closest('a') || e.target.closest('input')) return;
      openOrderDetail(this.dataset.id);
    });
    
    // 2. 右键行
    tr.addEventListener('contextmenu', function(e) {
      e.preventDefault();
      // 这里假设你已经在 app-shared.js 引入了 handleRowContextMenu
      if (typeof handleRowContextMenu === 'function') {
        handleRowContextMenu(e, this, 'order');
      }
    });
  });

  renderPager(pager, {
    total: _orderTotalCount, page: _orderPage, size: _orderPageSize,
    setVar: '_orderPage', sizeVar: '_orderPageSize', onPage: 'loadOrders()'
  });
}

function renderOrderActions(r) {
  const status = normStatus(r.status);
  const oid = r.id;
  
  if (isAdmin()) {
    let h = `<button class="link-btn blue" onclick="openOrderDetail('${oid}')">查看</button>`;
    if (status === '草稿') return h;
    
    if (status === '待审核') {
      h += `<button class="link-btn green" onclick="updateOrderStatus('${oid}','已完成')">审核通过</button>`;
      h += `<button class="link-btn danger" onclick="openRejectOrder('${oid}')">退回</button>`;
      h += `<button class="link-btn blue" onclick="openEditOrderItems('${oid}')">改商品</button>`;
      h += `<button class="link-btn danger" onclick="updateOrderStatus('${oid}','已取消')">取消</button>`;
    } else if (status === '已完成') {
      h += `<button class="link-btn green" onclick="openTransferOrderStaff('${oid}')">转移</button>`;
      h += `<button class="link-btn danger" onclick="updateOrderStatus('${oid}','已取消')">取消</button>`;
    } else if (status === '已取消' || status === '已驳回') {
      h += `<button class="link-btn danger" onclick="deleteOrder('${oid}')">删除</button>`;
    }
    return h;
  }
  
  if (isSales()) {
    let h = `<button class="link-btn blue" onclick="openOrderDetail('${oid}')">查看</button>`;
    if (status === '草稿' || status === '已驳回') {
      h += `<button class="link-btn blue" onclick="openAddOrder(null, '${oid}')">修改</button>`;
      h += `<button class="link-btn green" onclick="submitDraftOrder('${oid}')">提交审核</button>`;
      // 草稿和被退回的单都可以删（只删自己名下，服务端再校验一次）
      h += `<button class="link-btn danger" onclick="deleteOrder('${oid}')">删除</button>`;
    }
    if (status === '待审核') {
      h += `<button class="link-btn orange" onclick="recallOrderToDraft('${oid}')">撤回审核(返回草稿)</button>`;
    }
    return h;
  }
  return `<button class="link-btn blue" onclick="openOrderDetail('${oid}')">查看</button>`;
}

// ================== 状态流转操作 ==================

async function openRejectOrder(orderId) {
  if (!isAdmin()) return;
  openFormDrawer({
    title: '↩️ 退回修改', submitText: '确认退回', accent: '#d93025',
    onConfirm: async () => {
      const reason = document.getElementById('rejectReason').value.trim();
      if (!reason) { toast('请填写退回原因', 'error'); return; }
      
      const { data: curRow } = await db.from('orders').select('remark, status').eq('id', orderId).maybeSingle();
      const newRemark = curRow?.remark ? `${curRow.remark} | [店长退回：${reason}]` : `[店长退回：${reason}]`;
      
      // 并发保护：只更新状态仍等于我读到的那个的单，防止覆盖别人刚做的变更
      let q = db.from('orders').update({ status: '已驳回', remark: newRemark }).eq('id', orderId).eq('is_deleted', false);
      if (curRow?.status) q = q.eq('status', curRow.status);
      const { data: hit, error } = await q.select('id');
      if (error) { toast('退回失败：' + error.message, 'error'); return; }
      if (!hit || hit.length === 0) { toast('订单状态已被他人修改，请刷新后重试', 'error'); loadOrders(); return; }
      
      closeFormDrawer();
      toast('订单已退回销售修改', 'success');
      loadOrders();
    },
    body: `<div style="background:var(--danger-bg);color:var(--danger);padding:12px;border-radius:8px;margin-bottom:16px;font-size:13px;line-height:1.5;">⚠️ 退回后，销售在订单列表和订单详情页都能看到「修改」与「提交审核」，并在详情页顶部看到退回原因。</div><div class="fg"><label>退回原因 *</label><textarea id="rejectReason" rows="3" placeholder="例如：折扣算错、旧料没加..."></textarea></div>`
  });
}

async function submitDraftOrder(orderId) {
  if (!isSales()) { toast('无权限', 'error'); return; }
  
  let cur = (_orderRows || []).find(x => String(x.id) === String(orderId));
  if (!cur) {
    const { data } = await db.from('orders').select('status, staff_user_id').eq('id', orderId).maybeSingle();
    cur = data;
  }
  if (!cur) { toast('订单不存在或已删除', 'error'); return; }
  if (!['草稿', '已驳回'].includes(normStatus(cur.status))) { toast('当前状态不可提交审核', 'error'); return; }
  if (String(cur.staff_user_id) !== String(me.id)) { toast('只能提交自己的订单', 'error'); return; }
  
  const ok = await appConfirm('确认提交给店长审核吗？提交后将无法直接修改。', { title: '提交审核', okText: '提交' });
  if (!ok) return;
  
  // 并发保护：状态必须仍是我读到的那个，否则说明已被人改过
  let q = db.from('orders').update({ status: '待审核' }).eq('id', orderId).eq('is_deleted', false);
  if (cur.status) q = q.eq('status', cur.status);
  const { data: hit, error } = await q.select('id');
  if (error) { toast('提交失败：' + error.message, 'error'); return; }
  if (!hit || hit.length === 0) { toast('订单状态已变化，请刷新列表后重试', 'error'); loadOrders(); return; }
  toast('已提交审核', 'success');
  loadOrders();
}

async function recallOrderToDraft(orderId) {
  const oid = Number(orderId);
  const cur = (_orderRows || []).find(x => String(x.id) === String(oid));
  if (!cur || !isSales() || String(cur.staff_user_id) !== String(me.id)) { toast('权限不足', 'error'); return; }
  
  const ok = await appConfirm('确认撤回该审核单？订单状态将变回草稿，可以重新编辑后再次提交审核。', { title: '撤回审核' });
  if (!ok) return;
  
  const appendNote = '【销售撤回审核，返回草稿重新编辑】';
  const { data: currData } = await db.from('orders').select('remark, status').eq('id', oid).maybeSingle();
  const newRemark = currData?.remark ? `${currData.remark}\n${appendNote}` : appendNote;
  
  // 并发保护：只有状态仍是「待审核」时才撤回
  let q = db.from('orders').update({ status: 'draft', remark: newRemark }).eq('id', oid).eq('is_deleted', false);
  if (currData?.status) q = q.eq('status', currData.status);
  const { data: hit, error } = await q.select('id');
  if (error) { toast('撤回失败：' + error.message, 'error'); return; }
  if (!hit || hit.length === 0) { toast('订单状态已变化（可能已被审核），请刷新后重试', 'error'); loadOrders(); return; }
  
  toast('已撤回，订单回到草稿状态', 'success');
  invalidateOrderCache();
  loadOrders();
}

async function deleteOrder(orderId) {
  const oid = Number(orderId);
  // 详情页可能是从客户画像里打开的，这张单不一定在当前列表里，取不到就单独查一次
  let r = (_orderRows || []).find(x => String(x.id) === String(oid));
  if (!r) {
    const { data: row } = await db.from('orders')
      .select('id, order_no, status, staff_user_id, customer_id, is_deleted')
      .eq('id', oid).maybeSingle();
    if (!row || row.is_deleted === true) { toast('订单不存在或已删除', 'error'); return; }
    r = row;
  }
  const curStatus = normStatus(r.status);
  
  if (!['已取消', '草稿', '已驳回'].includes(curStatus)) { toast('正常流转中的订单不可删除', 'warning'); return; }
  // 销售：只能删自己名下的「草稿」和「被退回（已驳回）」；
  // 「已取消」涉及业绩/提成冲销，交给店长/超管处理
  if (!isAdmin()) {
    const own = String(r.staff_user_id || '') === String((me && me.id) || '');
    if (!own || !['草稿', '已驳回'].includes(curStatus)) {
      toast('权限不足：销售只能删除自己的草稿或被退回的订单', 'error'); return;
    }
  }
  
  const ok = await appConfirm(`确定删除此订单？\n(删除后可在回收站恢复)`, { title: '删除订单', okText: '放入回收站' });
  if (!ok) return;
  
  try {
    const { error } = await db.from('orders').update({ is_deleted: true }).eq('id', oid);
    if (error) throw error;
    toast('订单已成功放入回收站', 'success');
    invalidateOrderCache();
    loadOrders();
    await logAudit('DELETE_ORDER', oid, r.order_no || '', { customer: r.customers?.name });
  } catch (e) { toast('删除失败：' + e.message, 'error'); }
}

async function updateOrderStatus(orderId, action) {
  if (action === '已取消') {
    openFormDrawer({
      title: '⚠️ 取消订单', submitText: '确认取消', accent: '#d93025',
      onConfirm: async () => {
        const reason = document.getElementById('cancelReasonInput').value.trim();
        if (!reason) { toast('请填写取消原因', 'error'); return; }
        await _doUpdateOrderStatus(orderId, '已取消', reason);
      },
      body: `<div style="background:var(--danger-bg);color:var(--danger);padding:12px;border-radius:8px;margin-bottom:16px;font-size:13px;line-height:1.5;">取消后，该订单金额将不再计入业绩。请务必填写原因，系统将自动追加到订单备注中备查。</div><div class="fg"><label>取消原因 *</label><textarea id="cancelReasonInput" rows="3" placeholder="例如：客户退单 / 信息填错重开 / 客户跑单 / 财务做账调整..."></textarea></div>`
    });
    return;
  }
  await _doUpdateOrderStatus(orderId, action, '');
}

async function _doUpdateOrderStatus(orderId, newStatus, cancelReason = '') {
  if (!['待审核', '已完成', '已取消', '已驳回'].includes(newStatus)) { toast('未知操作', 'error'); return; }

  // 订单可能不在当前页缓存里（翻页/筛选后从详情点进来），回查一次数据库
  let cur = (_orderRows || []).find(x => String(x.id) === String(orderId));
  if (!cur) {
    const { data } = await db.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (!data) { toast('订单不存在', 'error'); return; }
    cur = { ...data, status: normStatus(data.status) };
  }
  if (!isAdmin()) { toast('无权限操作', 'error'); return; }
  if (!canTransferOrder(cur.status, newStatus)) { toast('不允许的状态变更', 'error'); return; }

  // 特价单：审核通过必须先填店长审批意见（写入独立字段，不再污染 remark）
  if (newStatus === '已完成' && Boolean(cur.is_special_audit)) {
    openFormDrawer({
      title: '📝 特价订单审批意见', submitText: '确认审核通过', accent: '#1e8e3e',
      onConfirm: async () => {
        const approveText = document.getElementById('specialApproveReason').value.trim();
        if (!approveText) { toast('特价订单必须填写店长审批意见，不能为空', 'error'); return; }
        await _commitOrderStatus(orderId, cur, newStatus, {
          special_approve_remark: approveText,
          special_approved_by: me ? me.id : null,
          special_approved_at: new Date().toISOString()
        });
      },
      body: `<div style="background:#fff3e0;padding:12px;border-radius:8px;margin-bottom:12px;color:var(--warn);">⚠️ 该订单为特价审批订单，请填写本次审批意见，系统将永久留痕。</div><div class="fg"><label>审批意见 *</label><textarea id="specialApproveReason" rows="3" placeholder="例如：老客户维护、店庆活动优惠等"></textarea></div>`
    });
    return;
  }

  const extra = {};
  if (cancelReason) extra.remark = cur.remark ? `${cur.remark}\n【取消原因：${cancelReason}】` : `【取消原因：${cancelReason}】`;
  await _commitOrderStatus(orderId, cur, newStatus, extra);
}

/**
 * 统一提交订单状态变更：普通审核、退回、取消、特价审批共用同一条收尾逻辑
 * @param {string} orderId
 * @param {object} cur        当前订单对象（成功后就地更新 status）
 * @param {string} newStatus  目标状态（中文）
 * @param {object} [extraPatch] 附加字段（取消原因 / 特价审批意见）
 * @returns {Promise<boolean>}
 */
async function _commitOrderStatus(orderId, cur, newStatus, extraPatch = {}) {
  const fromStatus = normStatus(cur.status);
  // 并发锁要用「库里实际存的值」：cur.status 已经被 normStatus 转成中文，
  // 而库里历史数据既有中文也有英文码（draft/pending_review/...），只匹配中文会误报"已被他人修改"。
  // 用 _CN2EN 把中文展开成中英两种写法一起匹配；实在没有映射才退回原值。
  const fromRawCandidates = _CN2EN[fromStatus] || [cur.status];
  let patch = { status: newStatus, ...extraPatch };

  // 乐观锁：只更新「状态仍是我读到的那个」且「没被软删」的行。
  // 不加这个条件，两个人同时操作时后一个会覆盖前一个 ——
  // 已取消的单能被改成已完成，业绩和提成都会按错的状态算。
  const doUpdate = (p) => {
    let q = db.from('orders').update(p).eq('id', orderId).eq('is_deleted', false);
    if (fromRawCandidates.length) q = q.in('status', fromRawCandidates);
    return q.select('customer_id, order_no');
  };

  let res = await doUpdate(patch);
  let error = res.error;

  // 旧库兼容：新字段尚未创建（或 PostgREST 缓存未刷新）时，退回把意见写进 remark 的老做法，避免审核彻底失败
  if (error && extraPatch.special_approve_remark) {
    const errText = [error.message, error.details, error.hint].filter(Boolean).join(' ');
    if (/special_approve|schema cache|does not exist|column/i.test(errText)) {
      console.warn('特价审批字段不可用，已回退写入 remark；请执行 db/orders_special_audit_20261209.sql');
      const legacy = ` |【店长特价审批意见：${extraPatch.special_approve_remark}】`;
      patch = { status: newStatus, remark: cur.remark ? cur.remark + legacy : legacy };
      res = await doUpdate(patch);
      error = res.error;
    }
  }

  if (error) { toast('更新失败: ' + error.message, 'error'); return false; }
  if (!res.data || res.data.length === 0) {
    toast('订单状态已被他人修改或订单已删除，请刷新后重试', 'error');
    await loadOrders();
    return false;
  }

  const orderNo = (res.data && res.data[0] && res.data[0].order_no) || cur.order_no || '';
  cur.status = newStatus;
  Object.assign(cur, extraPatch);
  if (patch.remark) cur.remark = patch.remark;

  // 审计留痕：谁、什么时候、把哪张单从什么状态改到什么状态
  const auditDetail = { from: fromStatus, to: newStatus };
  if (cur.is_special_audit) auditDetail.special = '特价单';
  if (extraPatch.special_approve_remark) auditDetail.approve = extraPatch.special_approve_remark;
  const cancelMatch = extraPatch.remark ? extraPatch.remark.match(/【取消原因：([^】]*)】/) : null;
  if (cancelMatch) auditDetail.reason = cancelMatch[1];
  await logAudit('ORDER_STATUS', orderId, orderNo, auditDetail);

  closeFormDrawer();
  invalidateOrderCache();
  if (newStatus === '已完成' && res.data && res.data[0]) await autoCloseWarnings(res.data[0].customer_id);
  await loadOrders();
  toast(`订单状态已变更为: ${newStatus}`, 'success');
  return true;
}

// ================== 开单表单 ==================

async function fillAdvisorSelect() {
  const sel = document.getElementById('oStaffId');
  const hint = document.getElementById('oStaffHint');
  if (!sel || !hint) return;
  if (!_staffRows || !_staffRows.length) await loadStaffCache();
  
  sel.innerHTML = buildStaffOptions(null, { emptyLabel: '-- 请选择接待顾问 --', activeOnly: true });
  
  if (isAdmin()) {
    sel.disabled = false;
    hint.textContent = '管理员模式：请手动选择接待顾问';
  } else {
    sel.value = me ? me.id : '';
    sel.disabled = true;
    hint.textContent = '当前身份为销售顾问，接待人自动锁定为：' + (me ? me.name : '');
  }
}

async function openAddOrder(preselectCustId = null, orderId = null, isPreFilled = false, prefillItems = null) {
  try {
    const { data: sysCfgs } = await db.from('system_settings').select('key, value').in('key', [
      'points_deduct_rate', 'points_deduct_max_percent_piece', 'points_deduct_max_percent_weight',
      'points_deduct_max_percent_gold', 'audit_discount_piece', 'audit_discount_weight', 'order_max_round_amount'
    ]);
    (sysCfgs || []).forEach(r => {
      // 数值配置一律过范围校验：空串/脏值会让 Number() 得到 0 或 NaN，
      // NaN 参与任何比较都是 false，会让积分抵扣上限整体失效（可以无限抵扣）。
      const pct = (raw, def) => {
        const v = Number(raw);
        return (Number.isFinite(v) && v >= 0 && v <= 100) ? v : def;
      };
      if (r.key === 'points_deduct_rate') {
        const v = Number(r.value);
        if (Number.isFinite(v) && v > 0) _pointsDeductRate = v;
      }
      if (r.key === 'points_deduct_max_percent_piece') _pointsDeductMaxPercentPiece = pct(r.value, 50);
      if (r.key === 'points_deduct_max_percent_weight') _pointsDeductMaxPercentWeight = pct(r.value, 30);
      if (r.key === 'points_deduct_max_percent_gold') _pointsDeductMaxPercentGold = pct(r.value, 10);
      if (r.key === 'audit_discount_piece') { const v = Number(r.value); if (Number.isFinite(v) && v > 0 && v < 10) _auditDiscountPiece = v; }
      if (r.key === 'audit_discount_weight') { const v = Number(r.value); if (Number.isFinite(v) && v > 0) _auditDiscountWeight = v; }
      if (r.key === 'order_max_round_amount') {
        const v = parseFloat(r.value);
        _maxRoundAmount = Number.isFinite(v) && v >= 0 ? v : 50; // 0 = 不限制
      }
    });
  } catch (e) { console.warn('拉取积分配置失败', e); }

  // 店长/管理岗亲自成单时是否也拿这单的个人提成（配置在「提成点数配置」里）
  // 读不到（含列还没建）就按「不计个人业绩」处理，与业务默认口径一致
  try {
    const { data: cs, error: csErr } = await db.from('commission_settings').select('manager_take_personal').eq('id', 1).maybeSingle();
    window._managerTakesPerf = (!csErr && !!(cs && cs.manager_take_personal));
    if (csErr) console.warn('读取店长个人业绩开关失败，按「不计个人业绩」处理', csErr.message);
  } catch (e) { console.warn('读取店长个人业绩开关异常', e); window._managerTakesPerf = false; }

  let editData = null;
  if (orderId) {
    const { data: o } = await db.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (!o) { toast('订单不存在或已被删除', 'error'); return; }
    if (!['草稿', '已驳回'].includes(normStatus(o.status))) { toast('当前订单状态不可修改', 'error'); return; }
    if (isSales() && String(o.staff_user_id) !== String(me.id)) { toast('只能修改自己的订单', 'error'); return; }
    
    const { data: items } = await db.from('order_items').select('*').eq('order_id', orderId);
    editData = { ...o, items: items || [] };
    _currentEditingOrderId = orderId;
    _currentEditingOrderNo = o.order_no;
  }

  const title = editData ? (normStatus(editData.status) === '已驳回' ? '✏️ 修改被驳回订单' : '✏️ 修改草稿') : '新建订单';

  const modalHtml = `
    <div class="fg" style="position:relative;">
      <label>选择客户 *</label>
      <input type="text" id="oCustSearch" placeholder="输入姓名/手机/卡号搜索..." autocomplete="off" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:6px;outline:none;" onfocus="handleCustSearchFocus(this)" oninput="debounceCustSearch(this.value)">
      <input type="hidden" id="oCustId">
      <div id="oCustDropPc" style="display:none;position:absolute;z-index:9999;width:100%;max-height:250px;overflow-y:auto;background:var(--white);border:1px solid var(--line-2);border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,0.15);top:100%;margin-top:4px;left:0;"></div>
      <div id="oCustPointsHint" style="font-size:11px;color:var(--brand);margin-top:4px;display:none;"></div>
    </div>
    
    <div class="fg" id="oStaffWrap">
      <label>接待顾问</label>
      <select id="oStaffId"></select>
      <div id="oStaffHint" style="font-size:11px;color:var(--brand);margin-top:4px;"></div>
      <div class="form-row" style="margin-top: 10px;">
        <label>业绩分配 <span id="commissionModeHint" style="font-size:11px;color:var(--brand);font-weight:normal;">（多人分业绩：新增后自动按人数均分，特殊情况可手动改比例）</span></label>
        <div id="commissionContainer" style="display:flex; flex-direction:column; margin-top:6px;"></div>
        <div style="display:flex; align-items:center; gap:10px; margin-top:6px; flex-wrap:wrap;">
          <button type="button" id="btnAddCommission" style="padding:4px 12px; font-size:13px; border:1px solid var(--brand); color:var(--brand); background:var(--white); border-radius:6px; cursor:pointer;">+ 添加分业绩</button>
          <button type="button" id="btnAllSales" style="display:none; padding:4px 12px; font-size:13px; border:1px solid var(--brand); color:var(--brand); background:var(--white); border-radius:6px; cursor:pointer;">+ 全部销售</button>
          <button type="button" id="btnEvenCommission" style="padding:4px 12px; border:1px solid var(--success-light); color:var(--success); background:var(--white); border-radius:6px; cursor:pointer;">一键均分</button>
          <span id="commissionSum" style="font-size:13px; font-weight:600; color:var(--success);">业绩合计：100.00%</span>
        </div>
        <div id="commissionError" style="color:var(--danger); font-size:12px; margin-top:4px; display:none;"></div>
      </div>
    </div>

    <div class="fg">
      <label>订单日期</label>
      <input id="oDate" type="date" value="${editData ? editData.order_date : todayLocal()}">
    </div>
    
    <div style="margin:16px 0 8px;font-weight:700;font-size:14px;">📦 商品明细</div>
    <div id="orderSimilarHint" style="display:none;margin-bottom:10px;padding:8px 12px;background:var(--brand-bg);border:1px solid var(--brand-bg-2);border-radius:8px;font-size:12px;color:var(--brand-dark);"></div>
    <div id="orderItemsContainer"></div>
    <button class="link-btn blue" style="margin-bottom:12px;" onclick="addOrderItemRow()">+ 添加商品</button>
    
    <div style="margin:16px 0 8px;padding:12px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <div style="font-weight:600;font-size:13px;color:#166534;">♻️ 旧料抵扣明细</div>
        <button type="button" class="link-btn green" onclick="addTradeInRow()" style="font-size:12px;">+ 添加旧料</button>
      </div>
      <div id="tradeInContainer"></div>
    </div>
    
    <div style="margin-top:16px;padding:12px;background:#fef7e0;border:1px solid #fde293;border-radius:8px;">
      <div style="font-weight:600;font-size:13px;color:var(--warn);margin-bottom:8px;display:flex;justify-content:space-between;">
        <span>🪙 积分抵现</span>
        <span style="font-size:12px;color:var(--text-6);font-weight:normal;">可用积分：<span id="oAvailablePoints" style="font-weight:600;color:var(--warn);">0</span></span>
      </div>
      <div class="fg-row">
        <div class="fg" style="margin:0;">
          <label>使用积分 (<span id="deductRateShow">${_pointsDeductRate}</span>积分=1元)</label>
          <input id="oUsePoints" type="number" min="0" step="1" value="${editData ? (editData.points_deducted || 0) : 0}" oninput="calcOrderTotal()">
        </div>
        <div class="fg" style="margin:0;">
          <label>抵扣金额(元)</label>
          <input id="oPointsDiscount" type="number" readonly value="${editData ? (editData.points_discount_amount || 0) : 0}" style="background:#f9f9f9;">
        </div>
      </div>
    </div>
    
    <div class="fg-row" style="margin-top:12px;padding-top:12px;border-top:1px dashed var(--line-3);">
      <div class="fg">
        <label>备注</label>
        <input id="oRemark" placeholder="选填" value="${editData ? esc(editData.remark || '') : ''}">
      </div>
      <div class="fg">
        <label>抹零方式</label>
        <select id="oRoundMode" onchange="onRoundModeChange()">
          <option value="none" ${!editData || !editData.rounding_strategy || editData.rounding_strategy === 'none' ? 'selected' : ''}>不抹零(保留小数)</option>
          <option value="down" ${editData && editData.rounding_strategy === 'down' ? 'selected' : ''}>向下取整·抹零(手动)</option>
          <option value="up" ${editData && editData.rounding_strategy === 'up' ? 'selected' : ''}>向上取整·进位(手动)</option>
          <option value="round" ${editData && editData.rounding_strategy === 'round' ? 'selected' : ''}>四舍五入(自动)</option>
        </select>
      </div>
    </div>

    <div class="fg-row" id="oRoundAmountWrap" style="${editData && (editData.rounding_strategy === 'down' || editData.rounding_strategy === 'up') ? '' : 'display:none;'}">
      <div class="fg">
        <label>抹零 / 进位金额(元)</label>
        <input id="oRoundAmount" type="text" min="0" value="${editData && (editData.rounding_strategy === 'down' || editData.rounding_strategy === 'up') ? Math.abs(editData.rounding_amount || 0) : 0}" oninput="formatMoneyInput(this,2);calcOrderTotal();">
      </div>
      <div class="fg"></div>
    </div>

    <div style="margin-top:12px; padding:10px 12px; background:var(--danger-bg); border:1px solid #fce4ec; border-radius:8px;">
      <label style="display:flex; align-items:center; gap:8px; margin:0; cursor:pointer;">
        <input type="checkbox" id="chkSpecialPrice" ${editData && editData.is_special_audit ? 'checked' : ''}>
        <span style="font-size:13px; color:var(--danger); font-weight:500;">🚨 特价审批订单（低折扣/大克减，需要店长审批）</span>
      </label>
    </div>

    <div style="text-align:right;margin-bottom:12px;">
      <div style="font-size:13px;color:var(--text-7);">商品原价：<span id="oOriginal" style="font-weight:600;">¥0.00</span></div>
      <div style="font-size:13px;color:var(--success);margin-top:4px;">旧金抵扣（换货）：<span id="oTradeShow" style="font-weight:600;">- ¥0.00</span></div>
      <div id="oRefundRow" style="font-size:13px;color:#f2994a;margin-top:4px;display:none;">返还客户现金：<span id="oRefundShow" style="font-weight:700;">¥0.00</span></div>
      <div style="font-size:13px;color:var(--danger);margin-top:4px;">抹零 / 进位：<span id="oRoundShow" style="font-weight:600;">- ¥0.00</span></div>
    </div>

    <div class="fg" style="background:var(--danger-bg);padding:12px;border-radius:8px;border:1px solid #fce4ec;">
      <label style="color:var(--danger);font-weight:700;font-size:15px;margin-bottom:0;display:flex;justify-content:space-between;align-items:center;">
        <span id="oTotalLabel">订单实收：</span>
        <input id="oTotal" type="number" readonly style="width:120px;text-align:right;font-size:20px;font-weight:800;color:var(--danger);background:transparent;border:none;padding:0;">
      </label>
      <div id="oNegativeHint" style="display:none;font-size:12px;color:#b45309;margin-top:6px;">⚠️ 旧料价值超过货款，本单为负单，差额需退给客户</div>
    </div>
    
    <div style="display:flex; gap:12px; margin-top:12px;">
      <button class="btn-secondary" style="flex:1; padding:12px; font-size:14px; border:1px solid var(--brand); color:var(--brand);" onclick="saveOrder('draft', this)">保存为草稿</button>
      <button class="btn-primary" style="flex:2; padding:12px; font-size:14px;" onclick="saveOrder('pending_review', this)">提交店长审核</button>
    </div>
  `;

  openSearchModal(title, modalHtml, async () => {
    if (editData) {
      _currentEditingOrderId = editData.id;
      _currentEditingOrderNo = editData.order_no;
    } else {
      _currentEditingOrderId = null;
      _currentEditingOrderNo = null;
    }
    
    await fillAdvisorSelect();

    resetOrderSimilarHint();
    const _oic = document.getElementById('orderItemsContainer');
    if (_oic && !_oic.dataset.simBound) {
      _oic.dataset.simBound = '1';
      _oic.addEventListener('input', scheduleOrderSimilarHint);
    }
    
    if (_prefillCustInfo) {
      const pc = _prefillCustInfo;
      const showText = pc.phoneVal ? `${pc.nameVal}（${pc.phoneVal}）` : pc.nameVal;
      selectCustItem(pc.id, showText, pc.pts, false);
      _prefillCustInfo = null;
    }
    
    if (editData) {
      const { data: cData } = await db.from(S.cust).select('*').eq('id', editData.customer_id).maybeSingle();
      if (cData) {
        const realPhone = cData[S.cPhone] || cData['mobile'] || cData['phone'];
        const showText = realPhone ? `${cData[S.cName] || '未命名'}（${realPhone}）` : (cData[S.cName] || '未命名');
        selectCustItem(cData.id, showText, cData.current_points || 0, false);
      }
      
      const staffSel = document.getElementById('oStaffId');
      if (staffSel) staffSel.value = editData.staff_user_id;

      if (editData.trade_in_details && Array.isArray(editData.trade_in_details)) {
        editData.trade_in_details.forEach(t => {
          addTradeInRow();
          const row = document.getElementById('tradeInContainer').lastElementChild;
          const typeEl = row.querySelector('.ti-type');
          if (typeEl) typeEl.value = t.type === 'recycle' ? 'recycle' : 'exchange';
          row.querySelector('.ti-purity').value = t.purity;
          row.querySelector('.ti-weight').value = t.weight;
          row.querySelector('.ti-discount').value = t.discount;
          row.querySelector('.ti-price').value = t.price;
          if (Number(t.roundOff) > 0) row.dataset.roundOff = String(Number(t.roundOff));
        });
      }

      bindCommissionEvents();
      document.getElementById('orderItemsContainer').innerHTML = '';
      _orderItemIdx = 0;
      
      editData.items.forEach(it => {
        addOrderItemRow();
        const row = document.getElementById(`oItem_${_orderItemIdx - 1}`);
        row.querySelector('.oi-name').value = it.product_name;
        row.querySelector('.oi-model').value = it.product_moldno || '';
        row.querySelector('.oi-mode').value = it.pricing_mode;

        if (it.pricing_mode === 'weight') {
          onPricingModeChange(row.querySelector('.oi-mode'));
          row.querySelector('.oi-gram').value = it.weight_gram || '';
          row.querySelector('.oi-gprice').value = it.unit_price || '';
          row.querySelector('.oi-gram-discount').value = it.gram_discount || 0;
          row.querySelector('.oi-labor').value = it.labor_cost || 0;
        } else {
          row.querySelector('.oi-qty').value = it.quantity || 1;
          row.querySelector('.oi-price').value = it.unit_price || '';
          row.querySelector('.oi-discount').value = it.discount_rate || 10;
        }
      });
      
      onOrderCustChange();
      await loadOrderCommissions(_currentEditingOrderId);
      calcOrderTotal();
    } else {
      addOrderItemRow();
      initCommission();
      bindCommissionEvents();

      // 同款快开：按原订单明细预填商品行
      if (Array.isArray(prefillItems) && prefillItems.length) {
        document.getElementById('orderItemsContainer').innerHTML = '';
        _orderItemIdx = 0;
        prefillItems.forEach(it => {
          addOrderItemRow();
          const row = document.getElementById(`oItem_${_orderItemIdx - 1}`);
          row.querySelector('.oi-name').value = it.product_name || '';
          row.querySelector('.oi-model').value = it.product_moldno || '';
          row.querySelector('.oi-mode').value = it.pricing_mode || 'piece';
          if (it.pricing_mode === 'weight') {
            onPricingModeChange(row.querySelector('.oi-mode'));
            row.querySelector('.oi-gram').value = it.weight_gram || '';
            row.querySelector('.oi-gprice').value = it.unit_price || '';
            row.querySelector('.oi-gram-discount').value = it.gram_discount || 0;
            row.querySelector('.oi-labor').value = it.labor_cost || 0;
          } else {
            row.querySelector('.oi-qty').value = it.quantity || 1;
            row.querySelector('.oi-price').value = it.unit_price || '';
            row.querySelector('.oi-discount').value = it.discount_rate || 10;
          }
        });
        updateRemoveButtons();
        calcOrderTotal();
      }

      if (preselectCustId && !isPreFilled) {
        const { data: cData } = await db.from(S.cust).select(S.cName, S.cPhone, 'current_points').eq('id', preselectCustId).maybeSingle();
        if (cData) {
          const showText = cData[S.cPhone] ? `${cData[S.cName] || '未命名'}（${cData[S.cPhone]}）` : (cData[S.cName] || '未命名');
          setTimeout(() => { selectCustItem(cData.id, showText, cData.current_points || 0, false); }, 350);
        }
      }
    }
  });
}

/* ================== 商品明细与计算 ================== */
function addOrderItemRow() {
  const c = document.getElementById('orderItemsContainer');
  if (!c) return;
  const idx = _orderItemIdx++;
  const div = document.createElement('div');
  div.id = `oItem_${idx}`;
  div.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-bottom:10px;padding:10px;background:#fafafa;border:1px solid #eee;border-radius:8px;';
  
  div.innerHTML = `
    <div class="fg oi-name-wrap" style="flex:2; min-width:140px; margin:0; position:relative;">
      <label>商品名称 *</label>
      <div style="display:flex;">
        <input class="oi-name" placeholder="单击编辑｜双击打开选择" style="border-radius:6px 0 0 6px; border-right:none; flex:1;" onclick="this.focus()" ondblclick="renderProductPicker(this)">
        <button type="button" onclick="renderProductPicker(this)" style="padding:0 12px; background:var(--bg-2); border:1px solid var(--line-2); border-radius:0 6px 6px 0; cursor:pointer; color:var(--text-2); font-size:12px;">▼ 选</button>
      </div>
      <div class="product-picker-panel" style="display:none; position:absolute; z-index:9999; top:100%; left:0; background:var(--white); border:1px solid var(--line-2); border-radius:8px; box-shadow:0 4px 12px rgba(0,0,0,0.15); width:max(200px, 100%); padding:10px; margin-top:4px;"></div>
    </div>

    <div class="fg" style="flex:1.5;min-width:120px;margin:0;">
      <label>商品牌仔/模号</label>
      <input class="oi-model" placeholder="如：GZ-001">
    </div>
    <div class="fg" style="flex:1;min-width:110px;margin:0;">
      <label>计价方式</label>
      <select class="oi-mode" onchange="onPricingModeChange(this)">
        <option value="piece">计件</option>
        <option value="weight">计价(按克)</option>
      </select>
    </div>
    
    <div class="oi-piece-area" style="display:flex;gap:8px;">
      <div class="fg" style="margin:0;"><label>数量</label><input class="oi-qty" type="text" min="1" value="1" style="width:60px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>单价(元)</label><input class="oi-price" type="text" min="0" style="width:80px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>折扣(如8.5折填8.5)</label><input class="oi-discount" type="text" min="1" max="10" step="0.1" value="10" style="width:130px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
    </div>
    
    <div class="oi-weight-area" style="display:none;gap:8px;flex-wrap:wrap;">
      <div class="fg" style="margin:0;"><label>克重(g) *</label><input class="oi-gram" type="text" min="0" step="0.01" style="width:70px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>克单价(元/克) *</label><input class="oi-gprice" type="text" min="0" step="0.01" style="width:100px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>每克减(元)</label><input class="oi-gram-discount" type="text" min="0" step="0.01" value="0" style="width:80px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>工费(元/件)</label><input class="oi-labor" type="text" min="0" step="0.01" value="0" style="width:90px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
    </div>
    <button class="link-btn danger btn-remove-row" onclick="removeOrderItemRow(${idx})" style="display:none;">×</button>
  `;
  
  c.appendChild(div);
  updateRemoveButtons();
}

function updateRemoveButtons() {
  const rows = document.querySelectorAll('#orderItemsContainer > div[id^="oItem_"]');
  const btns = document.querySelectorAll('.btn-remove-row');
  const show = rows.length > 1;
  btns.forEach(b => b.style.display = show ? 'inline-block' : 'none');
}

function removeOrderItemRow(idx) {
  const r = document.getElementById(`oItem_${idx}`);
  if (r) { r.remove(); updateRemoveButtons(); calcOrderTotal(); }
}

function onPricingModeChange(sel) {
  const row = sel.closest('[id^="oItem_"]');
  if (!row) return;
  const isW = sel.value === 'weight';
  
  row.querySelector('.oi-piece-area').style.display = isW ? 'none' : 'flex';
  row.querySelector('.oi-weight-area').style.display = isW ? 'flex' : 'none';
  
  if (isW) { 
    row.querySelector('.oi-qty').value = ''; 
    row.querySelector('.oi-price').value = ''; 
  } else { 
    row.querySelector('.oi-gram').value = ''; 
    row.querySelector('.oi-gprice').value = ''; 
    row.querySelector('.oi-qty').value = '1'; 
  }
  calcOrderTotal();
}

/* ================== 商品字典选择器 ================== */
function renderProductPicker(btn) {
  const wrap = btn.closest('.oi-name-wrap');
  const panel = wrap.querySelector('.product-picker-panel');

  document.querySelectorAll('.product-picker-panel').forEach(p => { if (p !== panel) p.style.display = 'none'; });
  if (panel.style.display === 'block') { panel.style.display = 'none'; return; }

  const recentList = getRecentGoods();
  let recentHtml = '';
  if (recentList.length > 0) {
    recentHtml += `<div style="padding-bottom:8px; border-bottom:1px solid var(--line-3); margin-bottom:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;color:var(--text-7);font-size:12px;padding:2px 0 4px;">
        <span>📌 最近常用</span>
        <span onclick="clearRecentGoods();renderProductPicker(this);" style="color:var(--danger);cursor:pointer;">清空最近</span>
      </div>`;
    recentList.forEach(item => {
      recentHtml += `<div onclick="selectProductName(this, '${jsAttr(item.name)}')" style="padding:6px 8px; border-radius:4px; cursor:pointer; font-size:13px;" onmouseenter="this.style.background='#f1f3f4'" onmouseleave="this.style.background='transparent'">${esc(item.name)}</div>`;
    });
    recentHtml += `</div>`;
  }

  const cats = Object.keys(PRODUCT_DICT).map(c => `<div class="pp-cat" onclick="showSubCat(this, '${c}')" style="padding:8px; cursor:pointer; border-radius:4px; margin-bottom:2px; font-size:13px; color:var(--text-8);">${c}</div>`).join('');
  
  panel.innerHTML = `
    ${recentHtml}
    <div style="display:flex; gap:10px; height:220px;">
      <div style="width:70px; border-right:1px solid var(--line-3); padding-right:10px; overflow-y:auto; flex-shrink:0;">${cats}</div>
      <div id="ppSubWrap" style="flex:1; overflow-y:auto; display:flex; flex-direction:column; gap:4px;">
        <div style="color:var(--text-5); font-size:12px; text-align:center; margin-top:60px;">← 请先选材质</div>
      </div>
    </div>`;
  panel.style.display = 'block';
  // 往下展开会超出可视区域时改为向上弹，避免在详情抽屉底部被裁掉
  const _pr = panel.getBoundingClientRect();
  if (_pr.bottom > window.innerHeight - 8) {
    panel.style.top = 'auto'; panel.style.bottom = '100%';
    panel.style.marginTop = '0'; panel.style.marginBottom = '4px';
  } else {
    panel.style.top = '100%'; panel.style.bottom = 'auto';
    panel.style.marginTop = '4px'; panel.style.marginBottom = '0';
  }
}

window.showSubCat = function(catEl, catName) {
  const panel = catEl.closest('.product-picker-panel');
  panel.querySelectorAll('.pp-cat').forEach(el => { el.style.background = 'transparent'; el.style.color = '#333'; });
  catEl.style.background = '#e8f0fe';
  catEl.style.color = '#1a73e8';
  
  const subs = PRODUCT_DICT[catName] || [];
  panel.querySelector('#ppSubWrap').innerHTML = subs.map(sub => `<div onclick="selectProductName(this, '${sub}')" style="padding:6px 8px; border-radius:4px; cursor:pointer; font-size:13px;" onmouseenter="this.style.background='#f1f3f4'" onmouseleave="this.style.background='transparent'">${sub}</div>`).join('');
};

window.selectProductName = function(el, name) {
  const wrap = el.closest('.oi-name-wrap');
  wrap.querySelector('.oi-name').value = name;
  wrap.querySelector('.product-picker-panel').style.display = 'none';
  addRecentGoods({ name: name, id: name });
};

// 全局点击收起商品选择面板
document.addEventListener('click', (e) => {
  if (!e.target.closest('.oi-name-wrap')) {
    document.querySelectorAll('.product-picker-panel').forEach(p => p.style.display = 'none');
  }
});

/* ================== 金额联动计算 ================== */
function _rowSubtotal(row) {
  const mode = row.querySelector('.oi-mode')?.value || 'piece';
  if (mode === 'weight') {
    const g = parseFloat(row.querySelector('.oi-gram')?.value) || 0;
    const gp = parseFloat(row.querySelector('.oi-gprice')?.value) || 0;
    const gDiscount = parseFloat(row.querySelector('.oi-gram-discount')?.value) || 0;
    const labor = parseFloat(row.querySelector('.oi-labor')?.value) || 0;
    return (g * Math.max(0, gp - gDiscount)) + labor;
  }
  const q = parseFloat(row.querySelector('.oi-qty')?.value) || 0;
  const p = parseFloat(row.querySelector('.oi-price')?.value) || 0;
  const discount = parseFloat(row.querySelector('.oi-discount')?.value) || 10;
  return q * p * (discount / 10);
}

function onRoundModeChange() {
  const m = document.getElementById('oRoundMode')?.value || 'none';
  const wrap = document.getElementById('oRoundAmountWrap');
  if (wrap) wrap.style.display = (m === 'down' || m === 'up') ? '' : 'none';
  calcOrderTotal();
}

function calcOrderTotal() {
  const rows = document.querySelectorAll('#orderItemsContainer > div[id^="oItem_"]');
  let originalAmount = 0, maxAllowedDiscount = 0;

  rows.forEach(r => {
    const rowTotal = _rowSubtotal(r);
    originalAmount += rowTotal;
    const mode = r.querySelector('.oi-mode')?.value || 'piece';
    const name = (r.querySelector('.oi-name')?.value || '').trim();
    let rate = Number(_pointsDeductMaxPercentPiece);
    if (mode === 'weight') {
      rate = Number((name.includes('金条') || name.includes('金豆')) ? _pointsDeductMaxPercentGold : _pointsDeductMaxPercentWeight);
    }
    // 任何脏值都按 0 处理：宁可这一行不许抵扣，也不能让上限失效
    if (!Number.isFinite(rate) || rate < 0) rate = 0;
    if (rate > 100) rate = 100;
    maxAllowedDiscount += rowTotal * (rate / 100);
  });

  if (!Number.isFinite(maxAllowedDiscount) || maxAllowedDiscount < 0) maxAllowedDiscount = 0;

  const tradeAmount = getTradeInTotal();
  const _tSplit = window._currentTradeInSplit || {};
  const recycleAmount = Number(_tSplit.recycleAmount || 0);
  const usePoints = parseFloat(document.getElementById('oUsePoints')?.value) || 0;
  const maxPoints = parseInt(document.getElementById('oAvailablePoints')?.textContent) || 0;
  const rate = _pointsDeductRate || 100;

  let pointsDiscountAmount = usePoints / rate;
  let actualUsePoints = usePoints;

  // 积分抵扣兜底与上限校验
  if (maxAllowedDiscount <= 0.001) {
    pointsDiscountAmount = 0; actualUsePoints = 0;
    if (usePoints > 0) toast('当前选购商品不允许使用积分抵扣，已自动清零', 'warning');
    // 临时接待开单表单没有积分输入框，这里必须判空，否则空单会抛错中断金额计算
    const _upEl = document.getElementById('oUsePoints'); if (_upEl) _upEl.value = 0;
  } else if (pointsDiscountAmount > maxAllowedDiscount) {
    pointsDiscountAmount = maxAllowedDiscount;
    actualUsePoints = Math.floor(maxAllowedDiscount * rate);
    document.getElementById('oUsePoints').value = actualUsePoints;
    toast(`根据商品类别规则，本单最多只能抵扣 ${maxAllowedDiscount.toFixed(2)} 元`, 'warning');
  }
  if (actualUsePoints > maxPoints) {
    actualUsePoints = maxPoints;
    pointsDiscountAmount = actualUsePoints / rate;
    document.getElementById('oUsePoints').value = actualUsePoints;
  }

  const discountInput = document.getElementById('oPointsDiscount');
  if (discountInput) discountInput.value = pointsDiscountAmount.toFixed(2);

  // 旧料价值超过货款时允许为负（负数 = 公司应退客户）
  // 以前这里钳到 0，导致多出来的旧料价值直接蒸发；现在保留真实差额
  let baseAmount = originalAmount - tradeAmount - pointsDiscountAmount;
  const isNegativeOrder = baseAmount < -0.005;
  const roundMode = document.getElementById('oRoundMode')?.value || 'none';
  const roundManual = parseFloat(document.getElementById('oRoundAmount')?.value) || 0;
  const limit = Number(_maxRoundAmount);
  const hasLimit = Number.isFinite(limit) && limit > 0; // 0 = 不限制
  
  if ((roundMode === 'down' || roundMode === 'up') && hasLimit && roundManual > limit) {
    toast(`⚠️ 抹零/进位最大允许 ${limit} 元，已自动截断上限`, 'warning');
  }
  
  const finalAmount = computeRoundedAmount(baseAmount, isNegativeOrder ? 'none' : roundMode, roundManual, true);
  const roundDiff = Math.round((baseAmount - finalAmount) * 100) / 100;

  if (document.getElementById('oOriginal')) document.getElementById('oOriginal').textContent = '¥' + originalAmount.toFixed(2);
  if (document.getElementById('oTradeShow')) {
    document.getElementById('oTradeShow').textContent = '- ¥' + tradeAmount.toFixed(2) +
      (recycleAmount > 0 ? `　（另有回收 ¥${recycleAmount.toFixed(2)}）` : '');
  }
  // 回收款先抵现，抵完还有剩余就是返还给客户的现金
  const refundRow = document.getElementById('oRefundRow');
  if (refundRow) {
    const refund = Math.round((recycleAmount - finalAmount) * 100) / 100;
    if (refund > 0.005) {
      refundRow.style.display = 'block';
      const rs = document.getElementById('oRefundShow');
      if (rs) rs.textContent = '¥' + refund.toFixed(2) + '（本单不收现）';
    } else {
      refundRow.style.display = 'none';
    }
  }
  
  const elRound = document.getElementById('oRoundShow');
  if (elRound) {
    if (roundDiff > 0) elRound.textContent = '- ¥' + roundDiff.toFixed(2);
    else if (roundDiff < 0) elRound.textContent = '+ ¥' + Math.abs(roundDiff).toFixed(2) + '（向上进位）';
    else elRound.textContent = '- ¥0.00';
  }
  const elTotal = document.getElementById('oTotal');
  if (elTotal) elTotal.value = finalAmount.toFixed(2);
  // 负单一律把抹零/进位置灰，避免把应退金额再抹掉
  const roundModeEl = document.getElementById('oRoundMode');
  if (roundModeEl && isNegativeOrder) roundModeEl.value = 'none';
  const totalLabel = document.getElementById('oTotalLabel');
  if (totalLabel) totalLabel.textContent = finalAmount < -0.005 ? '应退客户：' : '订单实收：';
  const negHint = document.getElementById('oNegativeHint');
  if (negHint) negHint.style.display = finalAmount < -0.005 ? 'block' : 'none';
}

function onOrderCustChange() {
  const id = document.getElementById('oCustId')?.value;
  const hint = document.getElementById('oCustPointsHint');
  const availEl = document.getElementById('oAvailablePoints');
  if (!hint) return;
  
  if (!id) {
    hint.style.display = 'none';
    if (availEl) availEl.textContent = '0';
  }
  calcOrderTotal();
}

/* ================== 提交订单 ================== */
function collectOrderItemsFromDOM(containerSelector = '#orderItemsContainer > div[id^="oItem_"]') {
  const rows = document.querySelectorAll(containerSelector);
  const items = [];
  let totalAmount = 0;

  for (const row of rows) {
    const name = (row.querySelector('.oi-name')?.value || '').trim();
    const model = row.querySelector('.oi-model')?.value?.trim() || null;
    const mode = row.querySelector('.oi-mode')?.value || 'piece';

    if (!name) { toast('请填写所有商品名称，不能全部为空格', 'error'); return null; }

    let qty, unitPrice, gram, subtotal, discountRate = 10, gramDiscount = 0, laborCost = 0;

    if (mode === 'weight') {
      gram = parseFloat(row.querySelector('.oi-gram')?.value) || 0;
      unitPrice = parseFloat(row.querySelector('.oi-gprice')?.value) || 0;
      gramDiscount = parseFloat(row.querySelector('.oi-gram-discount')?.value) || 0;
      laborCost = parseFloat(row.querySelector('.oi-labor')?.value) || 0;
      
      const realPrice = Math.max(0, unitPrice - gramDiscount);
      qty = 1;
      subtotal = Math.round(((gram * realPrice) + laborCost) * 100) / 100;

      if (gram <= 0 || unitPrice <= 0) { toast('计价商品的克重和克单价必须大于0', 'error'); return null; }
      if (realPrice <= 0) { toast('克减金额不能大于等于克单价', 'error'); return null; }
    } else {
      qty = parseFloat(row.querySelector('.oi-qty')?.value) || 0;
      unitPrice = parseFloat(row.querySelector('.oi-price')?.value) || 0;
      discountRate = parseFloat(row.querySelector('.oi-discount')?.value) || 10;
      gram = 0;
      subtotal = Math.round((qty * unitPrice * (discountRate / 10)) * 100) / 100;

      if (qty <= 0 || unitPrice <= 0) { toast('计件商品数量和单价必须大于0', 'error'); return null; }
      if (discountRate <= 0 || discountRate > 10) { toast('折扣必须在 0.1 - 10 之间', 'error'); return null; }
    }

    items.push({ product_name: name, product_moldno: model, pricing_mode: mode, quantity: qty, unit_price: unitPrice, weight_gram: gram, subtotal, discount_rate: discountRate, gram_discount: gramDiscount, labor_cost: laborCost });
    totalAmount += subtotal;
  }

  if (!items.length) { toast('请至少添加一件商品', 'error'); return null; }
  return { items, totalAmount };
}

async function saveOrder(targetStatus = 'pending_review', btnEl = null) {
  if (_orderSubmitting) { toast('订单提交中，请勿重复点击', 'warning'); return false; }
  
  const custId = document.getElementById('oCustId')?.value;
  if (!custId) { toast('请选择客户', 'error'); return false; }
  
  const orderDate = document.getElementById('oDate')?.value;
  if (!orderDate || isNaN(new Date(orderDate).getTime())) { toast('请选择有效订单日期', 'error'); return false; }
  
  if (_currentEditingOrderId) {
    const { data: curOrder, error: curErr } = await db.from('orders').select('status, staff_user_id, is_special_audit').eq('id', _currentEditingOrderId).maybeSingle();
    if (curErr) { toast('校验订单状态失败：' + curErr.message, 'error'); return false; }
    if (!curOrder) { toast('待修改的订单不存在或已被删除', 'error'); return false; }
    if (!['草稿', '已驳回'].includes(normStatus(curOrder.status))) { toast('当前订单状态不可修改：' + statusLabel(curOrder.status), 'error'); return false; }
    if (isSales() && String(curOrder.staff_user_id) !== String(me.id)) { toast('只能修改自己的订单', 'error'); return false; }
  }
  
  const collected = collectOrderItemsFromDOM();
  if (!collected) return false;
  const { items, totalAmount } = collected;

  // 特价单自动规则判定
  let autoIsSpecialAudit = false;
  if (targetStatus === 'pending_review' || targetStatus === 'draft') {
    items.forEach(it => {
      if (it.pricing_mode === 'piece' && it.discount_rate < _auditDiscountPiece) autoIsSpecialAudit = true;
      else if (it.pricing_mode === 'weight' && it.gram_discount >= _auditDiscountWeight) autoIsSpecialAudit = true;
    });
  }
  const manualCheck = document.getElementById('chkSpecialPrice')?.checked ?? false;
  const isSpecialAudit = autoIsSpecialAudit || manualCheck;

  let finalRemark = (document.getElementById('oRemark')?.value || '').trim();
  if (isSpecialAudit) {
    if (targetStatus === 'pending_review') {
      if (!finalRemark) {
        toast('⚠️ 此单触发了特价审批，必须在【备注】中填写特价原因！', 'warning');
        const remarkEl = document.getElementById('oRemark');
        if (remarkEl) { remarkEl.style.border = '2px solid #d93025'; remarkEl.style.backgroundColor = '#fff5f5'; remarkEl.focus(); remarkEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
        return false;
      }
      toast('⚠️ 该订单包含低折扣/大克减，标记为特价单提交，请等待店长重点审批。', 'warning');
    } else {
      toast('⚠️ 当前草稿包含特价商品，已标记为特价审批单', 'warning');
    }
  }

  // 金额与业绩基数：只算一次，后面直接复用，避免两套口径逐渐漂移
  const tradeWeight = window._currentTradeInWeight || 0;
  const tradeAmount = getTradeInTotal();
  const pointsDiscountAmount = parseFloat(document.getElementById('oPointsDiscount')?.value) || 0;
  const usePoints = parseInt(document.getElementById('oUsePoints')?.value) || 0;
  // 旧料价值超过货款时允许为负（负数 = 公司应退客户现金），负数不抹零
  const baseAmount = totalAmount - tradeAmount - pointsDiscountAmount;
  const isNegativeOrder = baseAmount < -0.005;
  const roundingStrategy = document.getElementById('oRoundMode')?.value || 'none';
  const roundManual = parseFloat(document.getElementById('oRoundAmount')?.value) || 0;
  const actualAmount = computeRoundedAmount(baseAmount, isNegativeOrder ? 'none' : roundingStrategy, roundManual, true);
  const roundingAmount = Math.round((baseAmount - actualAmount) * 100) / 100;

  const commissionData = getCommissionData(actualAmount);
  if (!commissionData) return false;

  _orderSubmitting = true;
  const btn = btnEl || document.querySelector('.btn-primary');
  const btnOrigHtml = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.textContent = '提交中...'; }

  try {
    const staffId = document.getElementById('oStaffId')?.value || me.id;

    let finalOrderNo = _currentEditingOrderNo;
    if (!_currentEditingOrderId) finalOrderNo = genOrderNo();
    
    const orderFields = {
      order_no: finalOrderNo, order_date: orderDate, total_amount: actualAmount, original_amount: totalAmount,
      rounding_amount: roundingAmount, rounding_strategy: roundingStrategy, trade_in_weight: tradeWeight,
      trade_in_amount: tradeAmount, trade_in_details: window._currentTradeInDetails || [],
      points_deducted: usePoints, points_discount_amount: pointsDiscountAmount, status: targetStatus,
      remark: finalRemark, staff_user_id: staffId, commissions: commissionData, is_special_audit: isSpecialAudit
    };
    
    const body = { order_id: _currentEditingOrderId || null, order_no: finalOrderNo, customer_id: Number(custId), order_data: orderFields, items: items };
    const ret = await callEdgeFn("create_order_with_customer", body);
    if (!ret?.order?.id) throw new Error('订单创建返回异常：缺少订单ID');
    
    const isEditingMsg = !!_currentEditingOrderId;
    const resOrderNo = ret.order.order_no || '';
    
    // 安全关闭弹窗并清理状态
    resetOrderForm();
    _currentEditingOrderId = null; _currentEditingOrderNo = null;
    
    if (typeof closeSearchModal === 'function') closeSearchModal();
    else if (typeof closeModal === 'function') closeModal();
    else { const modal = document.querySelector('.modal-overlay') || document.querySelector('.modal'); if (modal) modal.style.display = 'none'; }

    toast(`✅ ${isEditingMsg ? '订单已修改' : '订单创建成功'}${targetStatus === 'draft' ? '（草稿）' : '，已提交审核'}，单号：${resOrderNo}`, 'success');
    
    invalidateOrderCache();
    loadOrders();
    return true;
  } catch (e) {
    console.error(e);
    toast('保存失败：' + (e?.message || ''), 'error');
    return false;
  } finally {
    _orderSubmitting = false;
    if (btn) { btn.disabled = false; btn.innerHTML = btnOrigHtml; }
  }
}

/* ================== 订单重置与转移 ================== */
function resetOrderForm() {
  const oic = document.getElementById('orderItemsContainer'); if (oic) oic.innerHTML = '';
  const oc = document.getElementById('oCustId'); if (oc) oc.value = '';
  const ocs = document.getElementById('oCustSearch'); if (ocs) { ocs.value = ''; ocs.style.color = '#333'; }
  const od = document.getElementById('oDate'); if (od) od.value = todayLocal();
  const or = document.getElementById('oRemark'); if (or) or.value = '';
  const ot = document.getElementById('oTotal'); if (ot) ot.value = '0.00';
  const oh = document.getElementById('oCustPointsHint'); if (oh) oh.style.display = 'none';
  const availEl = document.getElementById('oAvailablePoints'); if (availEl) availEl.textContent = '0';
  
  const ss = document.getElementById('oStaffId'); if (ss) { ss.disabled = false; ss.value = ''; }
  const sh = document.getElementById('oStaffHint'); if (sh) sh.textContent = '';
  
  const roundModeEl = document.getElementById('oRoundMode'); if (roundModeEl) roundModeEl.value = 'none';
  const roundAmtEl = document.getElementById('oRoundAmount'); if (roundAmtEl) roundAmtEl.value = '';
  const usePointsEl = document.getElementById('oUsePoints'); if (usePointsEl) usePointsEl.value = '0';
  const pointDiscountEl = document.getElementById('oPointsDiscount'); if (pointDiscountEl) pointDiscountEl.value = '0.00';
  const auditChk = document.getElementById('chkSpecialPrice'); if (auditChk) auditChk.checked = false;

  window._currentTradeInDetails = [];
  window._currentTradeInWeight = 0;
  window._currentTradeInSplit = null;
  window._currentCashRefund = 0;
  const tradeContainer = document.getElementById('tradeInContainer'); if (tradeContainer) tradeContainer.innerHTML = '';
  const oTradeShow = document.getElementById('oTradeShow'); if (oTradeShow) oTradeShow.textContent = '¥0.00';
  const oRefundRow = document.getElementById('oRefundRow'); if (oRefundRow) oRefundRow.style.display = 'none';
  const oOriginal = document.getElementById('oOriginal'); if (oOriginal) oOriginal.textContent = '¥0.00';
  const oRoundShow = document.getElementById('oRoundShow'); if (oRoundShow) oRoundShow.textContent = '¥0.00';

  _orderItemIdx = 0;
  _currentEditingOrderId = null;
  _currentEditingOrderNo = null;
  _commissionList = [];

  try { calcOrderTotal(); } catch (e) { console.warn('重置表单异常：', e); }
}

async function openTransferOrderStaff(orderId) {
  const r = _orderRows.find(x => String(x.id) === String(orderId));
  const custName = r ? (r.customers?.name || '未知客户') : '';
  const orderNo = r ? (r.order_no || '') : '';
  
  openModal('转移订单接待顾问', `
    <div style="margin-bottom:16px;padding:12px;background:var(--bg);border-radius:8px;border-left:4px solid var(--brand);">
      <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">订单号</span><span style="font-weight:600;">${esc(orderNo)}</span></div>
      <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">客户</span><span style="font-weight:600;">${esc(custName)}</span></div>
      <div style="font-size:12px;color:var(--danger);">⚠️ 转移后订单归属接待顾问变更</div>
    </div>
    <div class="fg"><label>选择新接待顾问 *</label><select id="transferStaffSel">${buildStaffOptions(null, { emptyLabel: '-- 请选择接待顾问 --' })}</select></div>
    <div class="fg"><label>备注</label><input id="transferStaffRemark" placeholder="可选"></div>
    <button class="btn-primary" style="width:100%;padding:12px;font-size:14px;margin-top:8px;" onclick="confirmTransferOrderStaff('${orderId}')">确认转移</button>
  `);
}

async function confirmTransferOrderStaff(orderId) {
  const newStaffId = document.getElementById('transferStaffSel')?.value;
  const _remark = document.getElementById('transferStaffRemark')?.value?.trim() || '';
  if (!newStaffId) { toast('请选择新的接待顾问', 'warning'); return; }

  const ok = await appConfirm(`确认转移订单接待顾问？备注：${_remark || '无'}`, { title: '转移接待', okText: '确认' });
  if (!ok) return;

  try {
    const { data, error } = await db.auth.getSession();
    if (error || !data?.session) { toast('登录会话失效，请刷新页面重新登录', 'error'); return; }
    const token = data.session.access_token;

    const res = await fetch(`${window.__app.SUPABASE_URL}/functions/v1/app_api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token, 'apikey': window.__app.SUPABASE_ANON_KEY },
      body: JSON.stringify({ module: 'orders', action: 'transfer_staff', order_id: orderId, new_staff_user_id: newStaffId, remark: _remark })
    });
    const ret = await res.json();
    if (!res.ok) throw new Error(ret.error || '转移失败');

    toast('订单接待顾问转移成功，提成明细已同步更新', 'success');
    closeModal(); invalidateOrderCache(); loadOrders();
  } catch (e) { toast('转移失败：' + e.message, 'error'); }
}

/* ================== 订单详情 ================== */
async function openOrderDetailFromProfile(orderId) {
  closeDrawer('profileMask', 'profileDrawer');
  if (!_orderRows.find(r => String(r.id) === String(orderId))) {
    const { data: o } = await db.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (o) _orderRows.push(o);
  }
  openOrderDetail(orderId);
}

async function openOrderDetail(orderId) {
  let order = _orderRows.find(r => String(r.id) === String(orderId));
  if (!order) {
    const { data: od, error } = await db.from('orders').select('*, customers:customer_id ( id, name, phone )').eq('id', orderId).maybeSingle();
    if (error || !od) { toast('订单不存在或已删除', 'error'); return; }
    order = od;
    _orderRows.push(order);
  }
  
  // 特价单：列表缓存里没有审批字段，补一次（字段不存在时静默跳过，不影响详情）
  if (order && Boolean(order.is_special_audit) && order.special_approved_at === undefined) {
    const { data: sp } = await db.from('orders').select('special_approve_remark, special_approved_at, special_approved_by').eq('id', orderId).maybeSingle();
    if (sp) Object.assign(order, sp);
  }
  // 审批人姓名：新字段没有建外键，单独查一次员工表
  if (order && order.special_approved_by && !order._approverName) {
    const { data: ap } = await db.from(S.staff).select('full_name').eq('id', order.special_approved_by).maybeSingle();
    order._approverName = (ap && ap.full_name) || '';
  }
  
  const cur = normStatus(order.status);
  const { data: items } = await db.from('order_items').select('*').eq('order_id', orderId).order('id', { ascending: true });
  
  const itemsHtml = (items || []).map(it => {
    const isW = it.pricing_mode === 'weight';
    let discountText = '';
    if (isW && Number(it.gram_discount) > 0) discountText = `<span style="color:var(--danger);margin-left:6px;">(每克减 ¥${it.gram_discount})</span>`;
    else if (!isW && Number(it.discount_rate) < 10) discountText = `<span style="color:var(--danger);margin-left:6px;">(享 ${it.discount_rate} 折)</span>`;
    
    const laborText = (isW && Number(it.labor_cost) > 0) ? `<span style="color:var(--brand);margin-left:6px;">+ 工费 ¥${fmt(it.labor_cost)}</span>` : '';
    const dl = isW ? `原价 ¥${fmt(it.unit_price)}/克 ${discountText} ${laborText}` : `原价 ¥${fmt(it.unit_price)} ${discountText}`;
    const mi = it.product_moldno ? `<span style="color:var(--warn);">[牌仔/模号:${esc(it.product_moldno)}]</span> ` : '';
    const bgCol = isW ? '#fff3e0' : '#e8f0fe';
    const txtCol = isW ? '#e37400' : '#1a73e8';
    const modeLabel = isW ? '按克' : '计件';
    
    return `
      <div style="display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--bg-3);">
        <div>
          <div style="font-weight:500;">${esc(it.product_name)}</div>
          <div style="font-size:12px;color:var(--text-5);">
            ${mi}<span style="background:${bgCol};color:${txtCol};padding:1px 6px;border-radius:4px;">${modeLabel}</span>
            ${isW ? `克重 ${Number(it.weight_gram || 0)}g × ${dl}` : `${it.quantity}件 × ${dl}`}
          </div>
        </div>
        <div style="font-weight:700;">¥${fmt(it.subtotal)}</div>
      </div>`;
  }).join('') || '<div style="text-align:center;color:#bbb;padding:20px;">无商品明细</div>';

  const customerBtn = order.customer_id ? `<button class="btn-profile" style="padding:3px 10px;font-size:12px;" onclick="closeModal();openProfile(${order.customer_id})">👤 画像</button>` : '';
  const remarkHtml = order.remark ? `<div style="margin-top:8px;padding:8px;background:var(--warn-bg);border-radius:6px;font-size:12px;color:#795548;">${esc(order.remark)}</div>` : '';

  let tradeInHtml = '';
  const _tiDetails = Array.isArray(order.trade_in_details) ? order.trade_in_details : [];
  // 换货金额按明细里的 type 求和；历史单没有 type 时全部算换货，与 trade_in_amount 一致
  const _tiExchange = _tiDetails.length
    ? Math.round(_tiDetails.filter(t => t && t.type !== 'recycle').reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100
    : Number(order.trade_in_amount || 0);
  const _tiRecycle = Math.round(_tiDetails.filter(t => t && t.type === 'recycle').reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100;
  const _tiRefund = _tiRecycle > 0 ? Math.max(0, Math.round((_tiRecycle - Number(order.total_amount || 0)) * 100) / 100) : 0;
  if (_tiExchange > 0 || _tiRecycle > 0 || Number(order.trade_in_amount) > 0) {
    const hasDetails = _tiDetails.length > 0;
    const titleText = hasDetails ? `♻️ 旧料明细 (${_tiDetails.length} 件)` : `♻️ 旧料换款记录`;
    const detailsHtml = hasDetails ? order.trade_in_details.map((t, index) => `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:10px 0; border-bottom:1px dashed #d1fae5;">
        <div>
          <div style="font-weight:600; font-size:13px; color:#166534;">${esc(t.purity)}
            <span style="font-weight:normal; font-size:11px; color:var(--text-7); margin-left:6px;">(旧料 ${index + 1})</span>
            <span style="font-size:10px; font-weight:700; margin-left:6px; padding:1px 6px; border-radius:8px; ${t.type === 'recycle' ? 'color:#b45309;background:#fef3c7;' : 'color:#166534;background:#dcfce7;'}">${t.type === 'recycle' ? '回收' : '换货'}</span>
          </div>
          <div style="font-size:12px; color:var(--text-6); margin-top:4px;">克重 ${t.weight}g × ${t.price}元/克 ${t.discount > 0 ? `<span style="color:var(--danger); margin-left:6px;">(折损 ${t.discount}%)</span>` : ''}${_tiRoundOffTag(t)}</div>
        </div>
        <div style="font-weight:700; color:#166534; font-size:14px;">- ¥${fmt(t.amount)}</div>
      </div>`).join('') : `<div style="font-size:12px; color:#166534; padding:10px 0;">总抵扣金额：- ¥${fmt(order.trade_in_amount)}</div>`;
      
    tradeInHtml = `
      <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:12px 16px; margin-bottom:16px;">
        <div style="display:flex; justify-content:space-between; align-items:center; font-weight:600; color:#166534; margin-bottom:8px; border-bottom:1px solid #d1fae5; padding-bottom:8px;">
          <span>${titleText}</span><span>总计：${order.trade_in_weight || 0} g</span>
        </div>
        <div style="max-height: 180px; overflow-y: auto; padding-right: 4px;">${detailsHtml}</div>
        <div style="display:flex; justify-content:space-between; font-size:14px; color:#166534; margin-top:12px; font-weight:700;">
          <span>换货抵扣：</span><span>- ¥${fmt(_tiExchange)}</span>
        </div>
        ${_tiRecycle > 0 ? `
        <div style="display:flex; justify-content:space-between; font-size:13px; color:#b45309; margin-top:6px;">
          <span>旧料回收：</span><span>¥${fmt(_tiRecycle)}</span>
        </div>
        <div style="display:flex; justify-content:space-between; font-size:13px; color:#f2994a; margin-top:4px;">
          <span>其中返还客户：</span><span>¥${fmt(_tiRefund)}</span>
        </div>` : ''}
      </div>`;
  }

  let performanceHtml = '';
  const perfList = Array.isArray(order.commissions) ? order.commissions : [];
  if (perfList.length > 0) {
    const _noMain = !perfList.some(p => p.role === 'main');
    performanceHtml = `
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 16px;margin-bottom:16px;">
        <div style="font-weight:600;color:#334155;margin-bottom:8px;border-bottom:1px solid #e2e8f0;padding-bottom:8px;">📊 业绩分配明细</div>
        ${_noMain ? `<div style="font-size:11px;color:var(--text-7);margin:-4px 0 8px;">店长/超管开单 · 不计个人业绩，本单提成已全部分给销售顾问</div>` : ''}
        <div style="max-height:160px;overflow-y:auto;padding-right:4px;">
          ${perfList.map(p=>{
            const roleLabel = p.role === 'main' ? '【主谈】' : '【协助】';
            return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px dashed #f1f5f9;">
              <div>
                <div style="font-size:13px;font-weight:500;">${esc(p.staff_name || ((_staffRows||[]).find(s=>String(s[S.sUserId])===String(p.staff_user_id))||{})[S.sName] || '未知顾问')}</div>
                <div style="font-size:12px;color:var(--text-7);">${roleLabel} · ${Number(p.commission_rate||0).toFixed(2)}%</div>
              </div>
              <div style="font-weight:700;color:var(--brand);">¥${fmt(Number(p.commission_amount||0))}</div>
            </div>`;
          }).join('')}
        </div>
      </div>`;
  }

  const _spPending = Boolean(order.is_special_audit) && cur === '待审核';
  const specialWarningHtml = Boolean(order.is_special_audit) ? `
    <div style="background:${_spPending ? 'var(--danger-bg)' : 'var(--bg-3)'}; border:1px solid ${_spPending ? '#fca5a5' : '#d9d9d9'}; border-left:4px solid ${_spPending ? 'var(--danger)' : '#9e9e9e'}; padding:12px; border-radius:6px; margin-bottom:16px;">
      <div style="font-weight:700; color:${_spPending ? 'var(--danger)' : 'var(--text-2)'}; font-size:14px; margin-bottom:4px;">${_spPending ? '🚨 特价订单 · 待审批' : '🔥 特价订单 · 已审批'}</div>
      <div style="font-size:12px; color:var(--text-2); line-height:1.5;">该订单包含了低折扣或大克减商品，请重点核对下方“商品清单”中的折扣/克减数据。</div>
      ${!_spPending && order.special_approve_remark ? `<div style="margin-top:8px;padding-top:8px;border-top:1px dashed #d9d9d9;font-size:12px;color:var(--text-8);"><b>审批意见：</b>${esc(order.special_approve_remark)}</div>` : ''}
      ${!_spPending && (order.special_approved_at || order.special_approve_remark) ? `<div style="font-size:11px;color:#9e9e9e;margin-top:4px;">审批人：${esc(order._approverName || '未记录')} · 审批时间：${order.special_approved_at ? new Date(order.special_approved_at).toLocaleString('zh-CN', { hour12: false }) : '未记录（历史数据）'}</div>` : ''}
    </div>
  ` : '';

  // 店长/超管：待审核订单在详情页直接给一套审核动作，不用退回列表右键再找
  const _canAuditHere = cur === '待审核' && (typeof isAdmin === 'function' && isAdmin());
  const auditBarHtml = _canAuditHere ? `
    <div style="margin-top:20px;padding:12px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <div style="font-size:12px;color:var(--text-7);margin-bottom:10px;">⏳ 该订单尚未审核 · 店长 / 超管可直接处理</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn-primary" style="background:var(--success);padding:8px 14px;border-radius:6px;" onclick="closeModal();updateOrderStatus('${order.id}','已完成')">✅ 审核通过</button>
        <button class="btn-secondary" style="padding:8px 14px;border-color:var(--warn);color:var(--warn);" onclick="closeModal();openRejectOrder('${order.id}')">↩️ 退回</button>
        <button class="btn-secondary" style="padding:8px 14px;" onclick="closeModal();openEditOrderItems('${order.id}')">🛒 改商品</button>
        <button class="btn-secondary" style="padding:8px 14px;border-color:var(--danger);color:var(--danger);" onclick="closeModal();updateOrderStatus('${order.id}','已取消')">🚫 取消订单</button>
      </div>
    </div>` : '';

  // 被退回 / 草稿单：详情页也要给编辑入口。
  // 原来详情页只有「同款快开」，销售被退回后从详情页根本找不到改的地方，只能自己回到列表里试。
  const _mine = !isSales() || String(order.staff_user_id) === String(me && me.id);
  const _canEditHere = ['已驳回', '草稿'].includes(cur) && _mine;
  // 退回原因写在 remark 里的 [店长退回：xxx]，多条时取最后一条
  const _rejectHits = String(order.remark || '').match(/\[店长退回[：:]\s*([^\]]*)\]/g) || [];
  const _rejectReason = _rejectHits.length ? _rejectHits[_rejectHits.length - 1].replace(/^\[店长退回[：:]\s*/, '').replace(/\]$/, '') : '';
  const rejectBannerHtml = (cur === '已驳回') ? `
    <div style="background:var(--danger-bg);border:1px solid #fca5a5;border-left:4px solid var(--danger);padding:12px;border-radius:6px;margin-bottom:16px;">
      <div style="font-weight:700;color:var(--danger);font-size:14px;margin-bottom:4px;">↩️ 本单已被退回，改完再提交</div>
      <div style="font-size:13px;color:var(--text-2);line-height:1.6;"><b>退回原因：</b>${_rejectReason ? esc(_rejectReason) : '（未填写）'}</div>
    </div>` : '';
  const editBarHtml = _canEditHere ? `
    <div style="margin-top:20px;padding:12px 14px;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;">
      <div style="font-size:12px;color:#b45309;margin-bottom:10px;">${cur === '已驳回' ? '按退回原因改好商品/金额后重新提交；确认没问题也可以直接提交审核' : '草稿单：可继续修改，改完提交审核'}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn-primary" style="padding:8px 14px;border-radius:6px;" onclick="closeModal();openAddOrder(${order.customer_id == null ? 'null' : order.customer_id}, ${order.id})">✏️ 修改订单</button>
        ${isSales() ? `<button class="btn-secondary" style="padding:8px 14px;border-color:var(--success);color:var(--success);" onclick="closeModal();submitDraftOrder('${order.id}')">📤 直接提交审核</button>` : ''}
        <button class="btn-secondary" style="padding:8px 14px;border-color:var(--danger);color:var(--danger);" onclick="deleteOrder('${order.id}')">🗑 删除</button>
      </div>
    </div>` : '';

  openModal('订单明细 · ' + (order.order_no || ''), `
    <div style="margin-bottom:16px;">
      ${specialWarningHtml}
      ${rejectBannerHtml}
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;align-items:center;">
        <span style="color:var(--text-7);">客户</span><span style="font-weight:500;display:flex;align-items:center;gap:8px;">${esc(order.customers?.name || '-')}${customerBtn}</span>
      </div>
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">状态</span><span style="font-weight:600;color:var(--danger);">${statusLabel(cur)}</span></div>
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">下单日期</span><span>${order.order_date ? dateStr(order.order_date) : dateStr(order.created_at)}</span></div>
      ${remarkHtml}
    </div>
    ${tradeInHtml}
    ${performanceHtml}
    <div style="font-weight:700;margin-bottom:8px;">商品清单</div>
    <div style="max-height:300px;overflow-y:auto;">${itemsHtml}</div>
    <div style="margin-top:16px;padding-top:12px;border-top:2px solid var(--text-8);">
      ${Number(order.original_amount) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--text-7);margin-bottom:4px;"><span>商品原价：</span><span>¥${fmt(order.original_amount)}</span></div>` : ''}
      ${_tiExchange > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--success);margin-bottom:4px;"><span>旧金抵扣（换货）：</span><span>- ¥${fmt(_tiExchange)}</span></div>` : ''}
      ${_tiRecycle > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:#b45309;margin-bottom:4px;"><span>旧料回收：</span><span>¥${fmt(_tiRecycle)}</span></div>` : ''}
      ${Number(order.rounding_amount) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--warn);margin-bottom:4px;"><span>抹零减免：</span><span>- ¥${fmt(order.rounding_amount)}</span></div>` : Number(order.rounding_amount) < 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--brand);margin-bottom:4px;"><span>向上进位：</span><span>+ ¥${fmt(Math.abs(order.rounding_amount))}</span></div>` : ''}
      ${Number(order.points_discount_amount) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--warn);margin-bottom:4px;"><span>积分抵扣 (${order.points_deducted}积分)：</span><span>- ¥${fmt(order.points_discount_amount)}</span></div>` : ''}
      <div style="display:flex;justify-content:flex-end;font-size:18px;font-weight:700;color:var(--danger);margin-top:8px;">实收合计：¥${fmt(order.total_amount)}</div>
    </div>
    
    <!-- 新增操作区 -->
    ${auditBarHtml}
    ${editBarHtml}
    <div style="margin-top:20px; display:flex; justify-content:flex-end; gap:10px;">
      ${cur === '已完成' ? `
        <button class="btn-primary" style="background:var(--danger); padding:8px 16px; border-radius:6px;" 
          onclick="closeModal(); openCreateAftersaleModal('${order.id}', '${jsAttr(order.order_no)}')">
          🔁 申请退换货
        </button>
        <button class="btn-primary" style="background:#f97316; padding:8px 16px; border-radius:6px;" 
          onclick="closeModal(); openAddTicket('${order.customer_id}', '${order.id}', '${jsAttr(order.order_no)}')">
          🛠️ 新建售后工单
        </button>
      ` : ''}
      <button class="btn-secondary" style="padding:8px 16px; border-color:var(--success); color:var(--success);" onclick="quickReorder(${order.id})">🔁 同款快开</button>
      <button class="btn-secondary" style="padding:8px 16px;" onclick="closeModal()">关闭</button>
    </div>
  `);
}

/* ================== 旧料抵扣 ================== */
function addTradeInRow(onchangeExpr, hideType, fixedType) {
  const container = document.getElementById('tradeInContainer');
  if (!container) return;
  const oc = onchangeExpr || 'calcOrderTotal()';
  const div = document.createElement('div');
  div.className = 'trade-in-row';
  div.style.cssText = 'display:flex; flex-wrap:wrap; gap:8px; margin-bottom:8px; padding:8px; background:#fff; border-radius:6px; border:1px solid #eee; align-items:center;';
  // 回收单表单隐藏了类型下拉，这里把类型钉死在 data 上，
  // 否则 getTradeInTotal 读不到 select 会按 exchange 记账
  if (fixedType) div.dataset.fixedType = fixedType;
  // 记下这个表单该用哪个函数重算合计，金额框提交后自己触发，不再依赖内联表达式
  div.dataset.recalc = oc;
  
  div.innerHTML = `
    ${hideType ? '' : `<select class="ti-type" onchange="${oc}" style="width:60px; padding:6px 2px 6px 6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px; font-weight:600; color:#166534;">
      <option value="exchange">换货</option><option value="recycle">回收</option>
    </select>`}
    <select class="ti-purity" onchange="${oc}" style="flex:1; min-width:100px; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px;">
      <option value="足金">足金 (99.9%)</option><option value="22K金">22K金 (91.6%)</option><option value="18K金">18K金 (75.0%)</option><option value="铂金">铂金 (Pt950)</option><option value="钯金">钯金 (Pd990)</option>
    </select>
    <input type="number" class="ti-weight" placeholder="克重(g)" oninput="${oc}" style="width:70px; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px;">
    <div style="position:relative; display:flex; align-items:center;">
      <input type="number" class="ti-discount" placeholder="扣损" oninput="${oc}" value="0" style="width:70px; padding:6px; padding-right:18px; border-radius:6px; border:1px solid var(--line-2); font-size:12px;">
      <span style="position:absolute; right:6px; font-size:12px; color:var(--text-5); pointer-events:none;">%</span>
    </div>
    <input type="number" class="ti-price" placeholder="克价" oninput="${oc}" style="width:70px; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px;">
    <input type="number" class="ti-amount" placeholder="抵扣额" title="可改大或改小做凑整" onchange="commitTradeInAmount(this)" style="width:84px; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px; background:#fff; color:var(--danger); font-weight:600; text-align:right;">
    <button type="button" class="link-btn danger" onclick="this.parentElement.remove(); ${oc}" style="padding:6px; font-size:16px;">×</button>
  `;
  container.appendChild(div);
}

// 凑整硬限度：单笔一行最多 1 元，整单最多 30 元，超过就拦掉不让记
const TI_ADJUST_MAX_LINE = 1;
const TI_ADJUST_MAX_TOTAL = 30;

// 这行实际凑整了多少：正数 = 抹零（比原价少给），负数 = 进位（比原价多给）
function _tiRoundOffOf(t) {
  const w = Number(t.weight) || 0, p = Number(t.price) || 0, d = Number(t.discount) || 0;
  const computed = Math.round(w * p * (1 - d / 100) * 100) / 100;
  const stored = Number(t.roundOff) || 0;
  const ro = (t.roundOff !== undefined && t.roundOff !== null && t.roundOff !== '')
    ? stored
    : Math.round((computed - (Number(t.amount) || 0)) * 100) / 100;
  return Math.abs(ro) > 0.004 ? ro : 0;
}

function _tiRoundOffTag(t) {
  const ro = _tiRoundOffOf(t);
  if (!ro) return '';
  return ro > 0
    ? `<span style="color:#c2410c; margin-left:6px;">(抹零 -${fmt(ro)})</span>`
    : `<span style="color:#1d4ed8; margin-left:6px;">(进位 +${fmt(-ro)})</span>`;
}

/**
 * 行内凑整：销售实际是一笔一笔凑整的 —— 10727.18 可能抹成 10727，也可能进位到 10728。
 * 金额框两边都能改，差额（正=抹零、负=进位）记在这行的 dataset.roundOff 上。
 * 后续改克重/克价时这个差额保留，按新原值重算净额（净额不会低于 0）。
 */
function _tiPaintAmount(row, computed, ro) {
  const el = row.querySelector('.ti-amount');
  if (!el) return;
  if (ro > 0.004) {                                   // 抹零：橙色
    el.style.borderColor = '#fdba74';
    el.style.background = '#fff7ed';
    el.style.color = '#c2410c';
    el.title = `原价 ¥${computed.toFixed(2)}，抹零 -¥${ro.toFixed(2)}`;
  } else if (ro < -0.004) {                           // 进位：蓝色
    el.style.borderColor = '#bfdbfe';
    el.style.background = '#eff6ff';
    el.style.color = '#1d4ed8';
    el.title = `原价 ¥${computed.toFixed(2)}，进位 +¥${Math.abs(ro).toFixed(2)}`;
  } else {
    el.style.borderColor = 'var(--line-2)';
    el.style.background = '#fff';
    el.style.color = 'var(--danger)';
    el.title = '可改大或改小做凑整';
  }
}

// 金额框提交后自己触发合计重算，用的是建行时记下的表达式
function _tiRecalc(row) {
  const expr = (row && row.dataset.recalc) || 'calcOrderTotal()';
  try { new Function(expr)(); } catch (e) { console.warn('[旧料] 合计重算失败', e); }
}

function commitTradeInAmount(el) {
  const row = el && el.closest ? el.closest('.trade-in-row') : null;
  if (!row) return;
  const weight = parseFloat(row.querySelector('.ti-weight').value) || 0;
  let discount = parseFloat(row.querySelector('.ti-discount').value) || 0;
  if (!isFinite(discount)) discount = 0;
  discount = Math.min(Math.max(discount, 0), 100);
  const price = parseFloat(row.querySelector('.ti-price').value) || 0;
  const computed = Math.round(weight * price * (1 - discount / 100) * 100) / 100;

  // 清空 = 恢复按克价算出的原值
  if (String(el.value).trim() === '') {
    row.dataset.roundOff = '0';
    el.value = computed > 0 ? computed.toFixed(2) : '';
    _tiPaintAmount(row, computed, 0);
    _tiRecalc(row);
    return;
  }

  let typed = Number(el.value);
  if (!isFinite(typed) || typed < 0) typed = computed;
  const ro = Math.round((computed - typed) * 100) / 100;
  const abs = Math.abs(ro);

  // 超过限度就提醒并退回，不记这一笔
  if (abs > TI_ADJUST_MAX_LINE + 0.004) {
    const prev = Number(row.dataset.roundOff) || 0;
    el.value = (Math.round((computed - prev) * 100) / 100).toFixed(2);
    _tiPaintAmount(row, computed, prev);
    _tiRecalc(row);
    toast(`单笔凑整最多 ¥${TI_ADJUST_MAX_LINE}，这行${ro > 0 ? '抹零' : '进位'} ¥${abs.toFixed(2)}，已退回原价`, 'error');
    return;
  }

  row.dataset.roundOff = String(ro);
  el.value = typed.toFixed(2);
  _tiPaintAmount(row, computed, ro);
  _tiRecalc(row);
}

function getTradeInTotal() {
  const rows = document.querySelectorAll('.trade-in-row');
  let totalAmount = 0, totalWeight = 0, details = [];
  let exchangeAmount = 0, recycleAmount = 0, exchangeWeight = 0, recycleWeight = 0;

  rows.forEach(r => {
    const type = r.dataset.fixedType || (r.querySelector('.ti-type')?.value === 'recycle' ? 'recycle' : 'exchange');
    const purity = r.querySelector('.ti-purity').value;
    const weight = parseFloat(r.querySelector('.ti-weight').value) || 0;
    let discount = parseFloat(r.querySelector('.ti-discount').value) || 0;
    const price = parseFloat(r.querySelector('.ti-price').value) || 0;

    if (discount < 0) discount = 0;
    if (discount > 100) { discount = 100; toast('旧料扣损百分比最大为100%，已自动修正', 'warning'); r.querySelector('.ti-discount').value = 100; }

    const computed = Math.round((weight * price * (1 - discount / 100)) * 100) / 100;
    // 行内凑整：正数抹零、负数进位；改基数后按新原值重算，但净额不低于 0
    const ro = Math.min(Number(r.dataset.roundOff) || 0, computed);
    const amount = Math.round((computed - ro) * 100) / 100;
    const amountInput = r.querySelector('.ti-amount');
    if (amountInput) {
      if (document.activeElement !== amountInput) amountInput.value = amount.toFixed(2);
      _tiPaintAmount(r, computed, ro);
    }

    if (weight > 0 && price > 0) {
      totalAmount += amount; totalWeight += weight;
      details.push({ type, purity, weight, discount, price, amount, gross: computed, roundOff: ro });
      if (type === 'recycle') { recycleAmount += amount; recycleWeight += weight; }
      else { exchangeAmount += amount; exchangeWeight += weight; }
    }
  });

  window._currentTradeInDetails = details;
  window._currentTradeInWeight = totalWeight;
  // 换货/回收分开记账：换货是货款抵扣，回收是公司收购、只用来抵现或返还现金
  window._currentTradeInSplit = {
    exchangeAmount: Math.round(exchangeAmount * 100) / 100,
    recycleAmount: Math.round(recycleAmount * 100) / 100,
    exchangeWeight: Math.round(exchangeWeight * 1000) / 1000,
    recycleWeight: Math.round(recycleWeight * 1000) / 1000
  };
  // 只有换货算抵扣：回收不冲减销售额，否则积分和提成基数会被这笔收购款压掉
  return Math.round(exchangeAmount * 100) / 100;
}

/* ================== 业绩分配 ================== */
// 注意：去掉了原有的 let _commissionList = []; 因为全局顶部已经声明过了，防止冲突报错
function distributeEvenly() {
  const n = _commissionList.length; if (!n) return;
  const nonPerf = mainIsNonPerfManager();
  // 店长不计个人业绩时，主谈那行不占份额，100% 全在销售之间分
  const total = nonPerf ? n : (1 + n);
  const base = Math.floor(10000 / total) / 100;
  for (let i = 0; i < n; i++) _commissionList[i].commission_rate = base;
  if (nonPerf && n > 1) {
    // 尾差补给最后一位，否则 3 人各 33.33 只有 99.99%，保存会被总额校验拦住
    const used = Math.round(base * (n - 1) * 100) / 100;
    _commissionList[n - 1].commission_rate = Math.round((100 - used) * 100) / 100;
  }
}

function getMainStaffId() { return document.getElementById('oStaffId')?.value || me.id || ''; }
function getMainStaffName() {
  const sid = String(getMainStaffId());
  const main = (_staffRows || []).find(s => String(s[S.sUserId]) === sid);
  return main ? (main[S.sName] || main.full_name || main.name || '未知') : '未知';
}

/* ---- 管理岗（店长/超管）个人业绩开关 ----
 * window._managerTakesPerf = true   → 店长亲自成单照样拿这单的个人提成（老规则）
 *                          = false  → 店长不计个人业绩，本单 100% 必须分给销售顾问（默认）
 * 开关存在 commission_settings.manager_take_personal，规则变了改配置即可，不动代码。
 */
function getStaffRoleById(uid) {
  const s = (_staffRows || []).find(x => String(x[S.sUserId]) === String(uid));
  return s ? String(s[S.sRole] || '') : '';
}
function isManageRole(role) { return ['店长', '超级管理员'].includes(String(role || '')); }
function mainIsNonPerfManager() { return !window._managerTakesPerf && isManageRole(getStaffRoleById(getMainStaffId())); }

// 把全部在职销售顾问一次性加进业绩分配（当班的那几位保留，其余的由店长手动删掉）
function seedAllSalesToCommission() {
  const mainId = String(getMainStaffId());
  let added = 0;
  (_staffRows || []).forEach(st => {
    const sid = String(st[S.sUserId]);
    if (!sid || st.is_active === false) return;
    if (String(st[S.sRole] || '') !== '销售顾问') return;
    if (sid === mainId) return;
    if (_commissionList.some(it => String(it.staff_user_id) === sid)) return;
    _commissionList.push({ staff_user_id: sid, commission_rate: 0 });
    added++;
  });
  return added;
}

function initCommission() { _commissionList = []; renderCommissionRows(); }

async function loadOrderCommissions(orderId) {
  try {
    const { data } = await db.from('order_staff_commissions').select('staff_user_id, commission_rate, role').eq('order_id', orderId).order('id', { ascending: true });
    if (data && data.length) {
      _commissionList = data.filter(c => c.role !== 'main').map(c => ({ staff_user_id: c.staff_user_id, commission_rate: parseFloat(c.commission_rate) || 0 }));
      renderCommissionRows(); return;
    }
  } catch (e) { console.warn('加载业绩分配失败', e); }
  initCommission();
}

function renderCommissionRows() {
  const container = document.getElementById('commissionContainer'); if (!container) return;
  container.innerHTML = '';
  const nonPerfMain = mainIsNonPerfManager();
  const mainStaffName = getMainStaffName();

  // 模式提示 + 按钮显隐
  const hintEl = document.getElementById('commissionModeHint');
  if (hintEl) hintEl.textContent = nonPerfMain
    ? '（接待顾问是店长/超管：不计本单个人业绩，100% 分给当班销售，可删掉不在班的）'
    : '（多人分业绩：新增后自动按人数均分，特殊情况可手动改比例）';
  const btnAll = document.getElementById('btnAllSales');
  if (btnAll) btnAll.style.display = nonPerfMain ? 'inline-block' : 'none';
  
  const mainRow = document.createElement('div');
  mainRow.className = 'commission-row commission-row-main';
  mainRow.style.cssText = 'display:flex; gap:6px; align-items:center; margin-bottom:6px;';
  mainRow.innerHTML = nonPerfMain ? `
    <div style="flex:2; padding:5px; border:1px solid var(--line-2); border-radius:6px; font-size:13px; background:var(--bg-3); color:var(--text-2);">${esc(mainStaffName)}</div>
    <div style="flex:1; padding:5px; border:1px solid var(--line-2); border-radius:6px; font-size:13px; background:var(--bg-3); color:var(--text-5); text-align:center;">不计</div>
    <div style="flex:1; padding:5px; font-size:12px; color:var(--text-5);">管理岗·只算全店业绩</div>
    <div style="flex:0 0 28px;"></div>
  ` : `
    <div style="flex:2; padding:5px; border:1px solid var(--line-2); border-radius:6px; font-size:13px; background:var(--bg-3); color:var(--text-2);">${esc(mainStaffName)}</div>
    <div style="position:relative; flex:1;">
      <input type="number" class="cm-rate-main" value="${(_commissionList.length === 0) ? 100 : ''}" readonly style="width:100%; padding:5px; padding-right:18px; border:1px solid var(--line-2); border-radius:6px; font-size:13px; background:var(--bg-3); color:var(--text-2);">
      <span style="position:absolute; right:6px; top:50%; transform:translateY(-50%); color:var(--text-5); font-size:12px; pointer-events:none;">%</span>
    </div>
    <div style="flex:1; padding:5px; font-size:13px; color:var(--brand); font-weight:600;">主谈</div>
    <div style="flex:0 0 28px;"></div>
  `;
  container.appendChild(mainRow);

  _commissionList.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'commission-row';
    row.style.cssText = 'display:flex; gap:6px; align-items:center; margin-bottom:6px;';
    row.innerHTML = `
      <select class="cm-staff" data-index="${index}" style="flex:2; padding:5px; border:1px solid var(--line-2); border-radius:6px; font-size:13px;">
        ${getAssistStaffOptions(item.staff_user_id, index)}
      </select>
      <div style="position:relative; flex:1;">
        <input type="number" class="cm-rate" data-index="${index}" value="${item.commission_rate}" min="0" max="100" step="0.01" style="width:100%; padding:5px; padding-right:18px; border:1px solid var(--line-2); border-radius:6px; font-size:13px;" placeholder="比例">
        <span style="position:absolute; right:6px; top:50%; transform:translateY(-50%); color:var(--text-5); font-size:12px; pointer-events:none;">%</span>
      </div>
      <div style="flex:1; padding:5px; font-size:13px; color:var(--text-2);">${nonPerfMain ? '分业绩' : '协助'}</div>
      <button type="button" class="cm-remove" data-index="${index}" title="删除该行" style="padding:4px 10px; color:var(--danger); border:1px solid #fca5a5; background:var(--white); border-radius:6px; cursor:pointer;">×</button>
    `;
    container.appendChild(row);
  });

  const assistTotal = _commissionList.reduce((s, it) => s + (parseFloat(it.commission_rate) || 0), 0);
  const mainRate = nonPerfMain ? 0 : Math.round((100 - assistTotal) * 100) / 100;
  const mainRateInput = mainRow.querySelector('.cm-rate-main'); if (mainRateInput) mainRateInput.value = mainRate;

  const sumEl = document.getElementById('commissionSum');
  if (sumEl) {
    const totalPct = nonPerfMain ? assistTotal : mainRate + assistTotal;
    const ok = Math.abs(totalPct - 100) <= 0.01;
    sumEl.textContent = `业绩合计：${totalPct.toFixed(2)}%`;
    sumEl.style.color = ok ? '#1e8e3e' : '#d93025';
  }
  const errorEl = document.getElementById('commissionError');
  if (errorEl) {
    const totalPct = nonPerfMain ? assistTotal : mainRate + assistTotal;
    if (Math.abs(totalPct - 100) > 0.01) {
      errorEl.textContent = nonPerfMain
        ? `销售分配合计 ${assistTotal.toFixed(2)}%，必须等于 100%（店长不计个人业绩）`
        : `业绩比例总和为 ${totalPct.toFixed(2)}%，必须等于 100%`;
      errorEl.style.display = 'block';
    } else if (nonPerfMain && _commissionList.length === 0) {
      errorEl.textContent = '店长不计个人业绩，请点「+ 全部销售」把业绩分给销售顾问';
      errorEl.style.display = 'block';
    } else { errorEl.style.display = 'none'; }
  }
}

function getAssistStaffOptions(selectedId, currentIndex) {
  const mainStaffId = String(getMainStaffId());
  const blockManage = !window._managerTakesPerf; // 店长不计个人业绩时，管理岗不参与分配
  let html = `<option value="">--选择顾问--</option>`;
  (_staffRows || []).forEach(staff => {
    const sid = String(staff[S.sUserId]); if (!sid || staff.is_active === false || sid === mainStaffId) return;
    if (blockManage && isManageRole(staff[S.sRole])) return;
    if (_commissionList.some((it, j) => j !== currentIndex && String(it.staff_user_id) === sid)) return;
    html += `<option value="${sid}" ${sid === String(selectedId) ? 'selected' : ''}>${esc(staff[S.sName] || staff.full_name || '未知')}</option>`;
  });
  return html;
}

function bindCommissionEvents() {
  const container = document.getElementById('commissionContainer'); if (!container) return;
  
  document.getElementById('btnAddCommission')?.addEventListener('click', () => { _commissionList.push({ staff_user_id: '', commission_rate: 0 }); distributeEvenly(); renderCommissionRows(); });
  document.getElementById('btnAllSales')?.addEventListener('click', () => {
    const added = seedAllSalesToCommission();
    if (!added) { toast('所有在职销售顾问都已在分配列表里了', 'warning'); return; }
    distributeEvenly(); renderCommissionRows();
    toast(`已加入 ${added} 位销售，按人数均分（不在班的点 × 删掉即可）`, 'success');
  });
  document.getElementById('btnEvenCommission')?.addEventListener('click', () => { distributeEvenly(); renderCommissionRows(); });
  
  container.addEventListener('change', (e) => {
    const idx = e.target.dataset.index; if (idx === undefined) return;
    if (e.target.classList.contains('cm-staff')) _commissionList[idx].staff_user_id = e.target.value;
    else if (e.target.classList.contains('cm-rate')) _commissionList[idx].commission_rate = parseFloat(e.target.value) || 0;
    renderCommissionRows();
  });

  container.addEventListener('click', (e) => {
    if (e.target.classList.contains('cm-remove')) {
      _commissionList.splice(parseInt(e.target.dataset.index), 1);
      distributeEvenly(); renderCommissionRows();
    }
  });
  
  document.getElementById('oStaffId')?.addEventListener('change', () => {
    // 换成店长/超管接待时，自动把全部销售挂上并均分，省得每次手点
    if (mainIsNonPerfManager() && _commissionList.length === 0) {
      const added = seedAllSalesToCommission();
      distributeEvenly();
      if (added) toast(`店长不计个人业绩，已把本单业绩默认分给 ${added} 位销售，请按当班情况删减`, 'warning');
    }
    renderCommissionRows();
  });
}

const staffSel = document.getElementById('oStaffId');
if (staffSel) staffSel.onchange = () => { renderCommissionRows(); };

function getCommissionData(orderTotalAmount) {
  const total = parseFloat(orderTotalAmount) || 0;
  const mainStaffId = getMainStaffId();
  if (!mainStaffId) { toast('请先选择接待顾问', 'error'); return null; }

  const nonPerfMain = mainIsNonPerfManager();
  if (nonPerfMain && _commissionList.length === 0) {
    toast('店长/超管不计个人业绩，请把本单业绩分配给销售顾问（可点「+ 全部销售」）', 'error');
    return null;
  }

  const seen = new Set([String(mainStaffId)]);
  for (const it of _commissionList) {
    if (!it.staff_user_id) { toast('请为每位协助者选择顾问', 'error'); return null; }
    if ((parseFloat(it.commission_rate) || 0) <= 0) { toast('每位协助者比例必须大于 0', 'error'); return null; }
    if (seen.has(String(it.staff_user_id))) { toast('同一位顾问不能重复分配业绩', 'error'); return null; }
    if (nonPerfMain && isManageRole(getStaffRoleById(it.staff_user_id))) { toast('店长/超管不计个人业绩，不能出现在分配列表里', 'error'); return null; }
    seen.add(String(it.staff_user_id));
  }

  const assistTotal = _commissionList.reduce((s, it) => s + (parseFloat(it.commission_rate) || 0), 0);
  const mainRate = nonPerfMain ? 0 : Math.round((100 - assistTotal) * 100) / 100;
  if (!nonPerfMain && mainRate <= 0) { toast('主谈比例必须大于 0，请调整协助者比例', 'error'); return null; }
  const totalPct = nonPerfMain ? assistTotal : mainRate + assistTotal;
  if (Math.abs(totalPct - 100) > 0.01) { toast(`业绩比例总和必须等于 100%（当前 ${totalPct.toFixed(2)}%）`, 'error'); return null; }

  let assistAllocated = 0;
  const _nameOf = (uid) => {
    const m = (_staffRows || []).find(s => String(s[S.sUserId]) === String(uid));
    return m ? (m[S.sName] || m.full_name || m.name || '') : '';
  };
  const assistResult = _commissionList.map((it, i) => {
    const rate = parseFloat(it.commission_rate) || 0;
    let amount = Math.round(total * rate / 100 * 100) / 100;
    // 店长不计业绩时总额必须全部分完：尾差（分币）落到最后一行，避免凭空少几毛
    if (nonPerfMain && i === _commissionList.length - 1) amount = Math.round((total - assistAllocated) * 100) / 100;
    assistAllocated = Math.round((assistAllocated + amount) * 100) / 100;
    return { staff_user_id: it.staff_user_id, staff_name: _nameOf(it.staff_user_id), commission_rate: rate, role: 'assist', commission_amount: amount };
  });

  // 店长不计个人业绩：不写 main 行，这张单在业绩表里就不归店长个人
  if (nonPerfMain) return assistResult;

  return [{ staff_user_id: mainStaffId, staff_name: _nameOf(mainStaffId), commission_rate: mainRate, role: 'main', commission_amount: Math.round((total - assistAllocated) * 100) / 100 }, ...assistResult];
}

/* ================== 修改商品明细 ================== */
async function openEditOrderItems(orderId) {
  if (!isAdmin()) { toast('仅限店长/超管修改', 'error'); return; }
  
  const { data: orderInfo, error: orderErr } = await db.from('orders').select('id, status').eq('id', orderId).maybeSingle();
  if (orderErr || !orderInfo) { toast('读取订单信息失败', 'error'); return; }
  if (['已完成', '已取消'].includes(normStatus(orderInfo.status))) { toast(`订单【${normStatus(orderInfo.status)}】，禁止修改商品明细`, 'error'); return; }

  const { data: items, error } = await db.from('order_items').select('*').eq('order_id', orderId).order('id');
  if (error || !items || items.length === 0) { toast('未找到商品明细', 'error'); return; }
  
  const html = items.map((it, index) => `
    <div style="background:#fafafa; padding:12px; border-radius:8px; margin-bottom:12px; border:1px solid var(--line-3);">
      <div style="font-weight:600; font-size:13px; margin-bottom:8px; color:var(--brand);">商品 ${index + 1}</div>
      <div class="fg oi-name-wrap" style="margin-bottom:8px; position:relative;">
        <label>商品名称</label>
        <div style="display:flex;">
          <input type="text" class="edit-oi-name oi-name" data-id="${it.id}" value="${esc(it.product_name)}" placeholder="可直接输入，或点右侧▼从商品字典选" style="padding:8px; border:1px solid var(--line-2); border-radius:6px 0 0 6px; border-right:none; width:100%;" ondblclick="renderProductPicker(this)">
          <button type="button" onclick="renderProductPicker(this)" style="padding:0 12px; background:var(--bg-2); border:1px solid var(--line-2); border-radius:0 6px 6px 0; cursor:pointer; color:var(--text-2); font-size:12px; white-space:nowrap;">▼ 选</button>
        </div>
        <div class="product-picker-panel" style="display:none; position:absolute; z-index:9999; top:100%; left:0; background:var(--white); border:1px solid var(--line-2); border-radius:8px; box-shadow:0 4px 12px rgba(0,0,0,0.15); width:max(240px,100%); padding:10px; margin-top:4px;"></div>
      </div>
      <div class="fg" style="margin-bottom:8px;"><label>商品牌仔/模号</label><input type="text" class="edit-oi-model" data-id="${it.id}" value="${esc(it.product_moldno || '')}" style="padding:8px; border:1px solid var(--line-2); border-radius:6px; width:100%;"></div>
      <div style="font-size:12px; color:var(--text-6); display:flex; gap:12px; background:var(--white); padding:6px 10px; border-radius:4px; border:1px dashed var(--line-3);">
        <span>数量: <b>${it.quantity}</b></span><span>单价: <b>¥${it.unit_price}</b></span><span>小计: <b style="color:var(--danger);">¥${it.subtotal}</b></span>${it.pricing_mode === 'weight' ? `<span>克重: <b>${it.weight_gram}g</b></span>` : ''}
      </div>
    </div>
  `).join('');

  openFormDrawer({
    title: '✏️ 修改商品资料 (仅限名称/模号)', submitText: '保存修改', accent: '#1a73e8',
    onConfirm: async () => {
      const inputsName = document.querySelectorAll('.edit-oi-name');
      const inputsModel = document.querySelectorAll('.edit-oi-model');
      const updates = [];
      for (let i = 0; i < inputsName.length; i++) {
        updates.push({ id: inputsName[i].getAttribute('data-id'), product_name: inputsName[i].value.trim(), product_moldno: inputsModel[i].value.trim() || null });
      }
      if (updates.some(u => !u.product_name)) { toast('商品名称不能为空', 'error'); return; }

      const fails = [];
      for (const item of updates) {
        const { error } = await db.from('order_items').update({ product_name: item.product_name, product_moldno: item.product_moldno }).eq('id', item.id);
        if (error) fails.push(error.message);
      }
      closeFormDrawer();
      if (fails.length) toast(`有 ${fails.length} 条商品保存失败：${fails[0]}`, 'error');
      else toast('商品信息修改成功', 'success');
      loadOrders();
    },
    body: `<div style="background:var(--warn-bg); color:var(--warn); padding:10px 12px; border-radius:8px; margin-bottom:16px; font-size:12px; line-height:1.5;">💡 为保证财务准确，此处<b>仅允许修改商品名称和模号</b>。如需修改金额、数量或抵扣，请先取消该订单后重新开单。</div><div>${html}</div>`
  });
}

/* ================== 双端自适应客户搜索 ================== */
// 注意：使用 window._custSearchTimer 避免与其他文件的 let 产生语法冲突
window.handleCustSearchFocus = function(input) {
  const isMobile = window.innerWidth <= 900 || 'ontouchstart' in window;
  if (isMobile) { input.blur(); openCustSearchPanel(); } 
  else {
    const drop = document.getElementById('oCustDropPc');
    if (drop) {
      drop.style.display = 'block';
      if (!drop.innerHTML.trim()) searchCustData('', 'pc');
    }
  }
};

window.debounceCustSearch = function(kw) {
  clearTimeout(window._custSearchTimer);
  window._custSearchTimer = setTimeout(() => {
    // 浮层开着就一律按 mobile 渲染，否则宽屏下会把结果渲染到浮层背后被遮住的 PC 下拉里
    const inOverlay = !!document.getElementById('custPickOverlay');
    const isMobile = inOverlay || window.innerWidth <= 900 || 'ontouchstart' in window;
    searchCustData(kw, isMobile ? 'mobile' : 'pc');
  }, 300);
};

async function searchCustData(kw, mode) {
  // PostgREST 的 or 表达式用 , . ( ) 等字符做语法分隔，用户输入里带这些会破坏过滤条件，
  // 必须先剥掉再拼接（与 app-customer.js、公海搜索保持一致的处理方式）。
  const safe = String(kw || '').trim().replace(/[(),.!*%]/g, '');
  let q = db.from(S.cust).select('id, name, phone, member_card_no, current_points').eq('is_deleted', false).limit(50);
  if (safe) q = q.or(`${S.cName}.ilike.%${safe}%,${S.cPhone}.ilike.%${safe}%,member_card_no.ilike.%${safe}%`);
  if (isSales()) q = q.eq(S.cOwner, me.id);
  
  const { data } = await q;
  if (mode === 'pc') renderPcDrop(data, safe);
  else renderMobilePanel(data, safe);
}

function renderPcDrop(data, kw = '') {
  const drop = document.getElementById('oCustDropPc'); if (!drop) return;
  if (!data || !data.length) {
    drop.innerHTML = `<div style="padding:15px; text-align:center; font-size:13px;"><div style="color:var(--text-5); margin-bottom:10px;">未找到匹配客户</div><button class="btn-primary" style="padding:6px 16px; font-size:13px;" onclick="event.stopPropagation(); quickAddCustInDrop('${jsAttr(kw)}', event)">+ 立即新建客户</button></div>`;
    return;
  }
  drop.innerHTML = data.map(c => {
    const text = `${c[S.cName] || '未命名'} (${c[S.cPhone] || '无手机'})`;
    return `<div onclick="selectCustItem('${c.id}', '${jsAttr(text)}', ${c.current_points || 0})" style="padding:10px;border-bottom:1px solid var(--line-3);cursor:pointer;" onmouseover="this.style.background='#f5f5f5'" onmouseout="this.style.background='#fff'">
      <div style="font-weight:600;font-size:14px;color:var(--text-8);">${esc(c[S.cName] || '未命名')}<span style="font-weight:normal;color:var(--text-7);font-size:13px;margin-left:6px;">${esc(c[S.cPhone] || '')}</span></div>
      <div style="font-size:12px;color:var(--text-6);margin-top:2px;">${c.member_card_no ? '卡号：'+esc(c.member_card_no) : ''}<span style="color:var(--warn);float:right;font-weight:600;">🪙 ${c.current_points || 0} 分</span></div>
    </div>`;
  }).join('');
}

window.openCustSearchPanel = function() {
  // 不能复用全局侧滑抽屉 #searchModal：新建订单表单本身就住在那儿（openOrderModal 用的同一个抽屉），
  // 借用它会把订单表单的 innerHTML 整个换掉，客户一选完调用 closeSearchModal 就把订单也关了。
  // 这里单独挂一层全屏浮层，订单表单原样留在下面，互不影响。
  const old = document.getElementById('custPickOverlay');
  if (old) old.remove();

  const ov = document.createElement('div');
  ov.id = 'custPickOverlay';
  ov.style.cssText = 'position:fixed;inset:0;z-index:1300;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;';
  ov.innerHTML = `
    <div style="background:var(--white,#fff);width:100%;max-height:88vh;border-radius:16px 16px 0 0;display:flex;flex-direction:column;overflow:hidden;">
      <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--line-3,#eee);">
        <div style="font-weight:600;font-size:15px;">🔍 选择客户</div>
        <div onclick="closeCustSearchPanel()" style="font-size:24px;line-height:1;color:var(--text-6,#888);cursor:pointer;padding:0 6px;">×</div>
      </div>
      <div style="padding:12px 16px 0;">
        <input type="text" id="custSearchKw" placeholder="输入姓名 / 手机号 / 会员卡号" autocomplete="off" oninput="debounceCustSearch(this.value)" style="width:100%;box-sizing:border-box;padding:12px;border:1px solid var(--brand,#1a73e8);border-radius:8px;font-size:15px;background:#f4f8fe;outline:none;">
      </div>
      <div id="custSearchList" style="flex:1;overflow-y:auto;padding:8px 16px 20px;"><div class="empty-state" style="padding:24px;text-align:center;color:var(--text-5,#999);font-size:13px;">加载客户中...</div></div>
    </div>`;
  document.body.appendChild(ov);
  setTimeout(() => document.getElementById('custSearchKw')?.focus(), 60);
  searchCustData('', 'mobile');
};

window.closeCustSearchPanel = function() {
  const ov = document.getElementById('custPickOverlay');
  if (ov) ov.remove();
};

function renderMobilePanel(data, kw = '') {
  const listEl = document.getElementById('custSearchList'); if (!listEl) return;
  if (!data || !data.length) {
    listEl.innerHTML = `<div class="empty-state" style="padding:30px 10px;"><div class="empty-text" style="color:var(--text-5); margin-bottom:15px;">未找到匹配客户</div><button class="btn-primary" style="padding:10px 20px; font-size:14px;" onclick="event.stopPropagation(); quickAddCustInMobile('${jsAttr(kw)}', event)">+ 立即新建客户</button></div>`;
    return;
  }
  listEl.innerHTML = data.map(c => {
    const text = `${c[S.cName] || '未命名'} (${c[S.cPhone] || '无手机'})`;
    return `<div onclick="selectCustItem('${c.id}', '${jsAttr(text)}', ${c.current_points || 0}, true)" style="padding:14px; border-bottom:1px solid var(--line-3); cursor:pointer;">
      <div style="font-weight:600; font-size:15px; color:var(--text-8);">${esc(c[S.cName] || '未命名')}<span style="font-weight:normal; color:var(--text-7); font-size:13px; margin-left:6px;">${esc(c[S.cPhone] || '')}</span></div>
      <div style="font-size:12px; color:var(--text-6); margin-top:4px;">${c.member_card_no ? '卡号：'+esc(c.member_card_no) : ''}<span style="color:var(--warn); float:right; font-weight:600;">🪙 ${c.current_points || 0} 分</span></div>
    </div>`;
  }).join('');
}

window.selectCustItem = function(id, text, points, isMobile = false) {
  const idEl = document.getElementById('oCustId'); if (idEl) idEl.value = id;
  
  const input = document.getElementById('oCustSearch');
  if (input) { input.value = text; input.style.color = '#333'; }
  
  const drop = document.getElementById('oCustDropPc');
  if (drop) drop.style.display = 'none';
  if (isMobile) {
    // 只关选中客户用的浮层，绝不能 closeSearchModal —— 那会把订单表单一起关掉
    const overlay = document.getElementById('custPickOverlay');
    if (overlay) overlay.remove();
    else closeSearchModal();
  }

  const hint = document.getElementById('oCustPointsHint');
  const availEl = document.getElementById('oAvailablePoints');
  if (hint && availEl) {
    hint.textContent = `该客户当前可用积分：${points}`;
    hint.style.display = 'block';
    availEl.textContent = points;
  }
  calcOrderTotal();
};

document.addEventListener('click', function(e) {
  const drop = document.getElementById('oCustDropPc');
  const input = document.getElementById('oCustSearch');
  if (drop && drop.style.display === 'block' && !e.target.closest('#oCustSearch') && !e.target.closest('#oCustDropPc')) {
    drop.style.display = 'none';
    if (!document.getElementById('oCustId')?.value && input && input.value.trim() !== '') input.value = '';
  }
});

/* ================== 原地快速新建客户 ================== */
window.quickAddCustInDrop = function(phoneKw) {
  const drop = document.getElementById('oCustDropPc');
  if (!drop) return;
  drop.style.display = 'block';
  
  const numStr = String(phoneKw || '').replace(/\D/g, '');
  const phoneVal = /^1\d{10}$/.test(numStr) ? numStr : '';
  
  drop.innerHTML = `
    <div style="padding:15px;">
      <div style="font-weight:600; margin-bottom:10px; font-size:13px; color:var(--brand);">快速新建客户</div>
      <input id="quickNewNamePc" placeholder="输入客户姓名 *" style="width:100%; padding:8px; margin-bottom:8px; border:1px solid var(--line-2); border-radius:4px; font-size:13px; outline:none;">
      <input id="quickNewPhonePc" placeholder="输入手机号" value="${phoneVal}" style="width:100%; padding:8px; margin-bottom:12px; border:1px solid var(--line-2); border-radius:4px; font-size:13px; outline:none;">
      <div style="display:flex; gap:8px;">
        <button class="btn-primary" style="flex:1; padding:8px; font-size:13px;" onclick="submitQuickNewCust('pc', event)">保存并选中</button>
        <button class="btn-secondary" style="padding:8px; font-size:13px;" onclick="document.getElementById('oCustDropPc').style.display='none'">取消</button>
      </div>
      <div style="margin-top:8px;font-size:11px;color:var(--text-6);line-height:1.6;">
        搜不到不代表库里没有：客户可能归属其他同事，或已在回收站。
        <span onclick="openSearchCustomerModal('search', document.getElementById('quickNewPhonePc')?.value)" style="color:var(--brand);cursor:pointer;text-decoration:underline;">📞 先查一下是否已有</span>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('quickNewNamePc')?.focus(), 50);
};

window.quickAddCustInMobile = function(phoneKw) {
  const listEl = document.getElementById('custSearchList');
  if (!listEl) return;
  
  const numStr = String(phoneKw || '').replace(/\D/g, '');
  const phoneVal = /^1\d{10}$/.test(numStr) ? numStr : '';
  
  listEl.innerHTML = `
    <div style="padding:15px;">
      <div style="font-weight:600; margin-bottom:12px; font-size:15px; color:var(--brand);">快速新建客户</div>
      <div class="fg"><label>姓名 *</label><input id="quickNewNameMobile" placeholder="输入姓名" style="padding:12px; font-size:15px;"></div>
      <div class="fg"><label>手机号</label><input id="quickNewPhoneMobile" placeholder="输入手机号" value="${phoneVal}" style="padding:12px; font-size:15px;"></div>
      <div style="display:flex; gap:10px; margin-top:20px;">
        <button class="btn-primary" style="flex:1; padding:12px; font-size:15px;" onclick="submitQuickNewCust('mobile', event)">保存并选中</button>
        <button class="btn-secondary" style="flex:1; padding:12px; font-size:15px;" onclick="openCustSearchPanel()">返回搜索</button>
      </div>
      <div style="margin-top:12px;font-size:12px;color:var(--text-6);line-height:1.6;">
        搜不到不代表库里没有：客户可能归属其他同事，或已在回收站。
        <span onclick="openSearchCustomerModal('search', document.getElementById('quickNewPhoneMobile')?.value)" style="color:var(--brand);cursor:pointer;text-decoration:underline;">📞 先查一下是否已有</span>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('quickNewNameMobile')?.focus(), 100);
};

window.submitQuickNewCust = async function(mode) {
  const nameInput = document.getElementById(mode === 'pc' ? 'quickNewNamePc' : 'quickNewNameMobile');
  const phoneInput = document.getElementById(mode === 'pc' ? 'quickNewPhonePc' : 'quickNewPhoneMobile');
  if (!nameInput || !phoneInput) return;
  
  const name = nameInput.value.trim();
  const phone = phoneInput.value.trim();
  
  if (!name) return toast('请填写客户姓名', 'error');
  if (phone && !/^1[3-9]\d{9}$/.test(phone)) return toast('手机号格式不正确', 'error');
  
  const btn = document.querySelector(mode === 'pc' ? '#oCustDropPc .btn-primary' : '#custSearchList .btn-primary');
  if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }
  const restoreBtn = () => { if (btn) { btn.disabled = false; btn.textContent = '保存并选中'; } };

  // customers.phone 上有唯一约束 uniq_customers_phone，软删除的客户也继续占着这个号；
  // 而销售受 RLS 限制看不到别人名下的客户，所以"搜不到"不等于"库里没有"，直接 insert 必撞。
  // 先用云函数按手机号查一次（service_role，能跨归属），把三种情况分开处理。
  if (phone) {
    try {
      const chk = await callEdgeFn('search_customer_by_phone', { phone });
      const hit = chk && chk.data;
      if (hit) {
        restoreBtn();
        if (hit.is_deleted) {
          // 回收站入口和恢复按钮都是管理员权限，销售只能找店长
          const canRestore = typeof isAdmin === 'function' && isAdmin();
          return toast(canRestore
            ? `手机号 ${phone} 是已删除客户「${hit.name || ''}」，请到「系统设置 - 数据回收站」恢复后再开单`
            : `手机号 ${phone} 曾在「${hit.name || ''}」名下建过档并已删除，请联系店长在回收站恢复`, 'error');
        }
        if (String(hit.owner_id) === String(me && me.id)) {
          toast(`该手机号已有你的客户「${hit.name || ''}」，已直接选中`, 'warning');
          selectCustItem(hit.id, `${hit.name || ''} (${hit.phone || ''})`, Number(hit.current_points || 0), mode === 'mobile');
          return;
        }
        return toast(`手机号 ${phone} 已存在，归属「${hit.owner_name || '其他同事'}」，请用「📞 手机号查客户」走临时接待`, 'error');
      }
    } catch (e) {
      // 查重失败不阻断建档，交给下面的唯一约束提示兜底
      console.warn('[submitQuickNewCust] 手机号查重失败', e);
    }
  }

  const payload = {
    name, phone: phone || null, owner_id: me.id,
    lifecycle: '潜客期', rfm: '未标注', is_deleted: false, created_at: new Date().toISOString()
  };
  
  const { data, error } = await db.from(S.cust).insert([payload]).select();
  
  if (error) {
    restoreBtn();
    const dup = /duplicate key|uniq_customers_phone/i.test(error.message || '');
    return toast('新建失败：' + (dup ? `手机号 ${phone} 已被占用（可能是已删除的客户），请联系店长到回收站确认` : error.message), 'error');
  }
  
  if (!data || !data[0]) {
    restoreBtn();
    return toast('新建失败：未返回客户数据', 'error');
  }

  const newCust = data[0];
  toast('客户创建成功', 'success');
  
  const text = `${newCust.name} (${newCust.phone || ''})`;
  selectCustItem(newCust.id, text, 0, mode === 'mobile');
};

/* ================== 订单导出 ================== */
let exportingOrder = false;

function openExportOrderModal() {
  openModal('导出订单', `
    <div style="margin-bottom:16px;">
      <label style="display:block; margin-bottom:6px; font-size:13px; font-weight:500; color:var(--text-8);">开始日期</label>
      <input type="date" id="expOrderDateFrom" style="width:100%; padding:10px; border:1px solid var(--line-2); border-radius:6px; outline:none;">
    </div>
    <div style="margin-bottom:16px;">
      <label style="display:block; margin-bottom:6px; font-size:13px; font-weight:500; color:var(--text-8);">结束日期</label>
      <input type="date" id="expOrderDateTo" style="width:100%; padding:10px; border:1px solid var(--line-2); border-radius:6px; outline:none;">
    </div>
    <div style="margin-bottom:20px; display:flex; align-items:center; gap:8px;">
      <input type="checkbox" id="expOnlyAuditPass" value="1" style="width:16px; height:16px; cursor:pointer;">
      <label for="expOnlyAuditPass" style="font-size:14px; color:var(--text-8); cursor:pointer;">只导出已审核通过订单</label>
    </div>
    <div style="color:var(--text-5); font-size:12px; margin-bottom:24px;">提示：日期留空则不限制日期范围，导出为 CSV 格式文件。</div>
    <div style="display:flex; gap:12px;">
      <button class="btn-secondary" style="flex:1; padding:12px;" onclick="closeModal()">取消</button>
      <button class="btn-primary" style="flex:2; padding:12px;" onclick="doExportOrder()">开始导出</button>
    </div>
  `);
}

async function doExportOrder() {
  if (exportingOrder) { toast("导出任务正在处理中，请不要重复点击", "warning"); return; }
  
  const dateFrom = document.getElementById('expOrderDateFrom')?.value || null;
  const dateTo = document.getElementById('expOrderDateTo')?.value || null;
  const onlyAuditPass = document.getElementById('expOnlyAuditPass')?.checked || false;

  toast('正在生成数据，请稍候...', 'warning');
  closeModal();
  exportingOrder = true;
  
  try {
    const session = await db.auth.getSession();
    const token = session?.data?.session?.access_token;
    if (!token) throw new Error('登录凭证失效');

    const res = await fetch(`${window.__app.SUPABASE_URL}/functions/v1/app_api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token, 'apikey': window.__app.SUPABASE_ANON_KEY },
      body: JSON.stringify({
        module: "orders", action: "export",
        dateFrom, dateTo, onlyAuditPass
      })
    });
    
    const data = await res.json();
    if (!res.ok || !data?.success) {
      toast("导出失败：" + (data?.error || data?.message || "请求异常"), "error");
      return;
    }
    
    const blob = new Blob([data.csvContent], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = data.filename;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast("订单导出成功", "success");
  } catch (e) {
    toast("导出调用异常：" + e.message, "error");
  } finally {
    exportingOrder = false;
  }
}

function checkOrderExportBtn() {
  const btn = document.getElementById("btnExportOrder");
  if (!btn) return;
  const r = window._currentUser?.role;
  btn.style.display = (r === "超级管理员" || r === "财务") ? "inline-block" : "none";
}

/* ================== 刷新列表 ================== */
async function refreshOrderList() {
  if (typeof invalidateOrderCache !== 'function' || typeof loadOrders !== 'function') {
    toast('列表刷新能力未就绪，请稍后重试', 'warning');
    return;
  }
  _orderLoadSeq++;
  invalidateOrderCache();
  await loadOrders();
  toast('订单列表已刷新', 'success');
}

/* ================== 2. 话术库 ================== */
const SCRIPT_TAGS_FIELD = 'tags';
const SCRIPT_CATS = ['到店接待·初访', '首购转化·逼单跟进', '品类专项', '售后维护·复购跟进', '转介绍专项', '沉睡召回·流失激活', '节日营销', '生日祝福', '纪念日关怀', '客诉处理'];
let _scriptFavs = JSON.parse(localStorage.getItem('scriptFavs') || '[]');
let _scriptCurCat = '';

async function loadScripts() {
  const kw = (document.getElementById('scriptSearch')?.value || '').trim();
  const curCat = _scriptCurCat;
  const { data, error } = await db.from(S.script).select('*').order(S.kCreated, { ascending: false });
  
  if (error) { toast('加载失败：' + error.message, 'error'); return; }
  
  _scriptAllRows = data || [];
  renderScriptCatNav(curCat);
  
  _scriptRows = _scriptAllRows.filter(r => {
    if (curCat === '__fav__') {
      if (!_scriptFavs.includes(String(r.id))) return false;
    } else if (curCat === '__other__') {
      if (SCRIPT_CATS.includes(r[S.kCat] || '')) return false;
    } else if (curCat && (r[S.kCat] || '') !== curCat) return false;
    
    if (kw && !((r[S.kTitle] || '').includes(kw) || (r[S.kContent] || '').includes(kw))) return false;
    return true;
  });
  renderScripts();
}

function renderScriptCatNav(curCat) {
  const nav = document.getElementById('scriptCatNav'); if (!nav) return;
  const counts = {};
  _scriptAllRows.forEach(r => {
    const c = r[S.kCat] || '其他';
    counts[c] = (counts[c] || 0) + 1;
  });
  const favCount = _scriptAllRows.filter(r => _scriptFavs.includes(String(r.id))).length;
  
  let h = `<div class="script-cat-item ${!curCat?'active':''}" onclick="selectScriptCat('')"><span>全部</span><span class="cnt">${_scriptAllRows.length}</span></div>`;
  h += `<div class="script-cat-item ${curCat==='__fav__'?'active':''}" onclick="selectScriptCat('__fav__')"><span>⭐ 我的收藏</span><span class="cnt">${favCount}</span></div>`;
  SCRIPT_CATS.forEach(c => {
    const n = counts[c] || 0;
    h += `<div class="script-cat-item ${curCat===c?'active':''}" onclick="selectScriptCat('${c}')"><span>${c}</span><span class="cnt">${n}</span></div>`;
  });
  const otherCats = Object.keys(counts).filter(c => !SCRIPT_CATS.includes(c));
  const otherN = otherCats.reduce((a, c) => a + counts[c], 0);
  h += `<div class="script-cat-item ${curCat==='__other__'?'active':''}" onclick="selectScriptCat('__other__')"><span>📁 其他</span><span class="cnt">${otherN}</span></div>`;
  nav.innerHTML = h;
}

function selectScriptCat(cat) { _scriptCurCat = cat; loadScripts(); }

function toggleFav(id) {
  id = String(id);
  const i = _scriptFavs.indexOf(id);
  if (i >= 0) _scriptFavs.splice(i, 1);
  else _scriptFavs.push(id);
  localStorage.setItem('scriptFavs', JSON.stringify(_scriptFavs));
  loadScripts();
}

function renderScripts() {
  const box = document.getElementById('scriptList'); if (!box) return;
  if (!_scriptRows.length) {
    box.innerHTML = '<div class="empty-state"><div class="empty-icon">📝</div><div class="empty-text">暂无话术</div></div>';
    return;
  }
  
  box.innerHTML = _scriptRows.map(r => {
    const canEdit = isSuperAdmin() || isManager() || (me?.id === r[S.kCreator] && daysSince(r[S.kCreated]) <= 2);
    const canDelete = isSuperAdmin();
    const cat = esc(r[S.kCat] || '其他');
    const faved = _scriptFavs.includes(String(r.id));
    const tags = (r[SCRIPT_TAGS_FIELD] || '').split(/[,，]/).filter(Boolean).map(t => `<span class="tag tag-source">${esc(t)}</span>`).join('');
    
    return `
      <div class="script-card cat-${cat}" style="position:relative;">
        <button class="script-fav-btn ${faved?'faved':''}" onclick="toggleFav('${r.id}')" title="收藏/取消收藏">${faved?'★':'☆'}</button>
        <div class="script-card-head">
          <span class="script-card-title">${esc(r[S.kTitle])}</span>
          <span class="script-card-cat">${cat}</span>
        </div>
        <div class="script-card-content">${esc(r[S.kContent]||'')}</div>
        ${tags ? `<div class="script-card-tags">${tags}</div>` : ''}
        <div class="script-card-actions">
          <button class="link-btn blue" onclick="copyScript('${r.id}')">复制</button>
          <button class="link-btn blue" ${canEdit?'':'disabled'} onclick="openEditScript('${r.id}')">编辑</button>
          <button class="link-btn danger" ${canDelete?'':'disabled'} onclick="deleteScript('${r.id}')">删除</button>
        </div>
      </div>`;
  }).join('');
}

async function copyScript(id) {
  const s = _scriptRows.find(r => String(r.id) === String(id)); if (!s) return;
  const ok = await copyText(s[S.kContent] || '');
  if (ok) toast('已复制'); else toast('复制失败，请手动复制', 'error');
}

function openAddScript() {
  openModal('新增话术', `
    <div class="fg"><label>话术标题 *</label><input id="esTitle"></div>
    <div class="fg-row">
      <div class="fg">
        <label>业务分类 *</label>
        <select id="esCategory">${SCRIPT_CATS.map(c => `<option>${c}</option>`).join('')}</select>
      </div>
      <div class="fg">
        <label>适用生命周期（选填）</label>
        <select id="esLifecycleTarget">${lifecycleOptionsHtml()}</select>
      </div>
    </div>
    <div class="fg"><label>话术内容 *</label><textarea id="esContent" rows="6"></textarea></div>
    <div class="fg"><label>适用标签</label><input id="esTags"></div>
    <button class="btn-primary" style="width:100%;padding:12px;font-size:14px" onclick="saveNewScript()">保存话术</button>
  `);
}

async function saveNewScript() {
  const titleEl = document.getElementById('esTitle');
  const contentEl = document.getElementById('esContent');
  if (!titleEl || !contentEl) return;
  
  const title = titleEl.value.trim();
  const content = contentEl.value.trim();
  const catValue = document.getElementById('esCategory')?.value;
  const lifecycleVal = document.getElementById('esLifecycleTarget')?.value;
  
  if (!title || !content) { toast('标题和内容不能为空', 'error'); return; }
  
  const { error } = await db.from(S.script).insert([{
    [S.kTitle]: title,
    [S.kCat]: catValue,
    [S.kTags]: lifecycleVal || null,
    [S.kContent]: content,
    [SCRIPT_TAGS_FIELD]: document.getElementById('esTags')?.value.trim() || '',
    [S.kCreator]: me.id
  }]);
  
  if (error) { toast('保存失败：' + error.message, 'error'); return; }
  closeModal(); toast('话术已保存'); loadScripts();
}

function openEditScript(id) {
  const s = _scriptRows.find(r => String(r.id) === String(id)); if (!s) return;
  const canEdit = isSuperAdmin() || isManager() || (me?.id === s[S.kCreator] && daysSince(s[S.kCreated]) <= 2);
  if (!canEdit) { toast('无权限修改该话术', 'error'); return; }
  
  const curLc = s[S.kTags] || '';
  const lcOpts = [
    { v: '', t: '通用（所有生命周期可用）' },
    { v: '潜客期,新客期', t: '潜客/新客期' },
    { v: '成长期', t: '成长期' },
    { v: '成熟期', t: '成熟期' },
    { v: '衰退期,流失期', t: '衰退/流失期' }
  ].map(o => `<option value="${o.v}" ${curLc === o.v ? 'selected' : ''}>${o.t}</option>`).join('');
  
  openModal('编辑话术', `
    <div class="fg"><label>话术标题 *</label><input id="esTitle" value="${esc(s[S.kTitle])}"></div>
    <div class="fg-row">
      <div class="fg"><label>业务分类 *</label><select id="esCategory">${SCRIPT_CATS.map(c => `<option ${s[S.kCat]===c?'selected':''}>${c}</option>`).join('')}</select></div>
      <div class="fg"><label>适用生命周期（选填）</label><select id="esLifecycleTarget">${lcOpts}</select></div>
    </div>
    <div class="fg"><label>话术内容 *</label><textarea id="esContent" rows="6">${esc(s[S.kContent])}</textarea></div>
    <div class="fg"><label>适用标签</label><input id="esTags" value="${esc(s[SCRIPT_TAGS_FIELD]||'')}"></div>
    <button class="btn-primary" style="width:100%;padding:12px;font-size:14px" onclick="saveEditScript('${id}')">保存修改</button>
  `);
}

async function saveEditScript(id) {
  const s = _scriptRows.find(r => String(r.id) === String(id)); if (!s) return;
  const canEdit = isSuperAdmin() || isManager() || (me?.id === s[S.kCreator] && daysSince(s[S.kCreated]) <= 2);
  if (!canEdit) { toast('无权限修改该话术', 'error'); return; }
  
  const catValue = document.getElementById('esCategory')?.value;
  const lifecycleVal = document.getElementById('esLifecycleTarget')?.value;
  const title = document.getElementById('esTitle')?.value.trim();
  const content = document.getElementById('esContent')?.value.trim();
  if (!title || !content) { toast('标题和内容不能为空', 'error'); return; }
  
  const { error } = await db.from(S.script).update({
    [S.kTitle]: title,
    [S.kCat]: catValue,
    [S.kTags]: lifecycleVal || null,
    [S.kContent]: content,
    [SCRIPT_TAGS_FIELD]: document.getElementById('esTags')?.value.trim() || ''
  }).eq('id', id);
  
  if (error) { toast('修改失败：' + error.message, 'error'); return; }
  closeModal(); toast('已保存'); loadScripts();
}

async function deleteScript(id) {
  const s = _scriptRows.find(r => String(r.id) === String(id)); if (!s) return;
  if (!isSuperAdmin()) { toast('无权限删除该话术', 'error'); return; }
  const ok = await appConfirm('确认删除话术「' + s[S.kTitle] + '」？', { title: '删除话术', okText: '删除' });
  if (!ok) return;
  const { error } = await db.from(S.script).delete().eq('id', id);
  if (error) { toast('删除失败：' + error.message, 'error'); return; }
  toast('已删除'); loadScripts();
}

let exportingScript = false;
async function exportScripts() {
  if (exportingScript) { toast("导出任务正在处理中，请不要重复点击", "warning"); return; }
  if (!isSuperAdmin()) { toast('权限不足', 'error'); return; }

  toast('正在生成数据，请稍候...', 'warning');
  exportingScript = true;
  try {
    const session = await db.auth.getSession(); const token = session.data.session?.access_token;
    const res = await fetch(`${window.__app.SUPABASE_URL}/functions/v1/app_api`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token, 'apikey': window.__app.SUPABASE_ANON_KEY },
      body: JSON.stringify({ module: "scripts", action: "export" })
    });
    const data = await res.json();
    if (!res.ok || !data?.success) { toast(data?.error || data?.message || "话术导出失败", "error"); return; }
    
    const blob = new Blob([data.csvContent], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = data.filename;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast("话术导出成功", "success");
  } catch (e) { toast("导出调用异常：" + e.message, "error"); } finally { exportingScript = false; }
}

function renderExportScriptsBtn() { renderSuperAdminBtn('exportScriptBtn', '导出话术', 'exportScripts()'); }

function importScripts(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async (ev) => {
    const text = ev.target?.result; if (!text) return;
    const lines = String(text).split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) { toast('CSV内容为空', 'error'); return; }
    
    const _h = (parseCsvLine(lines[0]) || []).map(x => String(x || '').replace(/^\uFEFF/, '').trim());
    const _idx = {};
    const _ALIAS = { title: ['标题', '话术标题'], cat: ['分类', '类别'], content: ['内容', '话术内容'], tags: ['标签'] };
    Object.keys(_ALIAS).forEach(k => _ALIAS[k].forEach(a => { const p = _h.indexOf(a); if (p >= 0 && _idx[k] === undefined) _idx[k] = p; }));
    if (_idx.title === undefined || _idx.content === undefined) { _idx.title = 0; _idx.cat = 1; _idx.content = 2; _idx.tags = 3; }
    
    const cell = (cols, k, d) => { const i = _idx[k]; return (i === undefined || cols[i] === undefined || String(cols[i]).trim() === '') ? (d === undefined ? '' : d) : String(cols[i]).trim(); };
    const items = [];
    
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]); if (!cols || cols.length < 2) continue;
      const content = cell(cols, 'content', ''); if (!content) continue;
      items.push({
        [S.kTitle]: cell(cols, 'title', '未命名'), [S.kCat]: cell(cols, 'cat', ''),
        [S.kContent]: content, [SCRIPT_TAGS_FIELD]: cell(cols, 'tags', ''), [S.kCreator]: me.id
      });
    }
    
    if (!items.length) { toast('未解析到有效话术', 'error'); return; }
    const ok = await appConfirm(`确认导入 ${items.length} 条话术？`, { title: '导入话术', okText: '导入' });
    if (!ok) return;
    
    let done = 0;
    for (let i = 0; i < items.length; i += 200) {
      const batch = items.slice(i, i + 200);
      const { error } = await db.from(S.script).insert(batch);
      if (error) { toast('导入中断：已成功 ' + done + ' 条，异常：' + error.message, 'error'); break; }
      done += batch.length;
    }
    if (done) toast(done === items.length ? '导入成功' : ('已导入 ' + done + '/' + items.length + ' 条'), 'success');
    loadScripts();
  };
  reader.readAsText(file, 'UTF-8');
}

/* ================== 3. AI 批量生成话术 ================== */
function openAIBatchGenerate() {
  openFormDrawer({
    title: '✨ AI 批量生成话术', submitText: '开始生成并入库', accent: '#9334e6',
    onConfirm: async () => {
      const category = document.getElementById('aiBatchCat')?.value;
      const count = parseInt(document.getElementById('aiBatchCount')?.value) || 3;
      const lifecycleTarget = document.getElementById('aiBatchLifecycle')?.value;
      const activeTags = Array.from(document.querySelectorAll('#aiTagContainer .active')).map(el => el.textContent);
      const manualReq = document.getElementById('aiBatchReq')?.value.trim();
      const finalReq = [...activeTags, manualReq, lifecycleTarget ? `针对${lifecycleTarget}客户` : ''].filter(Boolean).join('、');
      
      if (!finalReq) { toast('请至少选择一个场景标签或输入要求', 'warning'); return; }
      
      const btn = document.querySelector('.btn-primary');
      if (btn) { btn.disabled = true; btn.textContent = 'AI 正在奋笔疾书...'; }
      
      try {
        const data = await callEdgeFn('ai_script_generator', { mode: 'batch_generate', category, count, requirement: finalReq });
        const scripts = data.scripts;
        if (!scripts || !scripts.length) throw new Error('未生成有效话术');
        
        const insertData = scripts.map(s => ({
          [S.kTitle]: s.title,
          [S.kCat]: category,
          [S.kContent]: s.content,
          [SCRIPT_TAGS_FIELD]: 'AI生成',
          [S.kTags]: lifecycleTarget || null,
          [S.kCreator]: me.id
        }));
        
        const { error } = await db.from(S.script).insert(insertData);
        if (error) throw error;
        
        closeFormDrawer(); toast(`✅ 成功生成并入库 ${scripts.length} 条话术！`, 'success'); loadScripts();
      } catch (e) { toast('生成失败：' + e.message, 'error'); } 
      finally { if (btn) { btn.disabled = false; btn.textContent = '开始生成并入库'; } }
    },
    body: `
      <div style="background:#f3e8fd;color:var(--purple);padding:12px;border-radius:8px;margin-bottom:16px;font-size:13px;">💡 选好分类和场景，AI 将自动创作针对性话术并直接入库。</div>
      <div class="fg-row">
        <div class="fg"><label>话术分类</label><select id="aiBatchCat" onchange="updateAiTags(this.value)">${SCRIPT_CATS.map(c => `<option value="${c}">${c}</option>`).join('')}</select></div>
        <div class="fg"><label>适用生命周期（选填）</label>
          <select id="aiBatchLifecycle">${lifecycleOptionsHtml()}</select>
        </div>
      </div>
      <div class="fg"><label>生成数量</label><input id="aiBatchCount" type="number" min="1" max="5" value="3"></div>
      <div class="fg"><label>核心场景 / 客户痛点（点选）</label><div id="aiTagContainer" style="background:#f9fafb;border:1px dashed #d1d5db;border-radius:8px;padding:8px;min-height:40px;"></div></div>
      <div class="fg"><label>补充个性要求（选填）</label><textarea id="aiBatchReq" rows="2" placeholder="如：字数控制在50字以内 / 必须包含店铺地址..."></textarea></div>
    `
  });
  setTimeout(() => { const el = document.getElementById('aiBatchCat'); if (el) updateAiTags(el.value); }, 50);
}

function updateAiTags(category) {
  const TAG_DICT = {
    '到店接待·初访': ['随意看看', '寻找特定款式', '想了解预算', '给伴侣惊喜', '只试戴不买'],
    '首购转化·逼单跟进': ['犹豫不决', '嫌贵嫌打折少', '想对比别家', '需要家人同意', '想要赠品'],
    '售后维护·复购跟进': ['售后保养提醒', '换款咨询', '询问佩戴反馈', '周年纪念', '推荐新款'],
    '沉睡召回·流失激活': ['很久没来', '节日问候', '会员权益提醒', '大促活动邀约', '专属VIP礼遇'],
    '转介绍专项': ['感谢推荐', '老带新奖励', '朋友圈转发', '闺蜜同行礼', '亲友特惠'],
    '生日祝福': ['提前3天预热', '当天发送', '生日礼遇', '到店惊喜', 'VIP生日宴'],
    '纪念日关怀': ['求婚纪念', '结婚纪念', '相识纪念', '到店领取礼物', '定制刻字'],
    '节日营销': ['情人节', '七夕', '国庆', '元旦', '春节', '母亲节'],
    '品类专项': ['古法金', '钻戒定制', '翡翠玉石', '婚嫁五金', '彩宝'],
    '客诉处理': ['质量问题', '尺寸不合适', '退货换货', '安抚情绪', '解释售后政策'],
    '其他': ['日常问候', '天气关怀', '闲聊寒暄']
  };
  const tags = TAG_DICT[category] || TAG_DICT['其他'];
  const container = document.getElementById('aiTagContainer'); if (!container) return;
  container.innerHTML = tags.map(t => `<span onclick="this.classList.toggle('active'); this.style.background=this.classList.contains('active')?'#e8f0fe':'#fff'; this.style.color=this.classList.contains('active')?'#1a73e8':'#555'; this.style.borderColor=this.classList.contains('active')?'#1a73e8':'#e0e0e0';" style="display:inline-block;padding:4px 10px;margin:4px;border:1px solid var(--line);border-radius:14px;font-size:12px;cursor:pointer;transition:all .2s;background:var(--white);color:var(--text-9);">${t}</span>`).join('');
}

/* ================== 4. AI 单个话术生成 ================== */
async function generateAIScript(custId, inputId) {
  if (!custId) return;
  // 跨归属客户不会进 _customers（画像走 preset 渲染），原来这里直接 return，
  // 表现是点了「AI 生成话术」毫无反应。补一条 _profileCust 回落。
  let c = (window._customers || []).find(x => String(x.id) === String(custId));
  if (!c) {
    try { if (_profileCust && String(_profileCust.id) === String(custId)) c = _profileCust; } catch (e) {}
  }
  if (!c) { toast('未找到客户资料，无法生成话术', 'warning'); return; }
  
  const btn = document.getElementById('btnAIScript');
  const origText = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '✨ 思考中...'; }
  
  try {
    const tags = (_custTagMap[c.id] || []).map(t => t.name).join('、');
    const recentItem = _profileOrderItems.length > 0 ? _profileOrderItems[0].product_name : '无';
    const customRemark = c.remark || '无特殊备注';
    
    // 日期与生日计算逻辑（保持不变）
    const todayObj = new Date();
    const todayStr = `${todayObj.getFullYear()}-${String(todayObj.getMonth() + 1).padStart(2, '0')}-${String(todayObj.getDate()).padStart(2, '0')}`;
    let birthdayContext = '无';
    let isBirthdaySoon = false;
    
    if (c.birthday) {
      const bMonth = parseInt(String(c.birthday).slice(5, 7), 10);
      const bDay = parseInt(String(c.birthday).slice(8, 10), 10);
      let bDateThisYear = new Date(todayObj.getFullYear(), bMonth - 1, bDay);
      if (bDateThisYear < todayObj && (todayObj - bDateThisYear) > 180 * 86400000) {
          bDateThisYear.setFullYear(todayObj.getFullYear() + 1);
      }
      const diffDays = Math.ceil((bDateThisYear - todayObj) / 86400000);
      
      if (diffDays >= 0 && diffDays <= 15) {
          isBirthdaySoon = true;
          birthdayContext = `客户生日是 ${bMonth}月${bDay}日，距今还有 ${diffDays} 天！请务必送上生日祝福！`;
      } else if (diffDays < 0 && diffDays >= -5) {
          isBirthdaySoon = true;
          birthdayContext = `客户生日是 ${bMonth}月${bDay}日，刚刚过去 ${Math.abs(diffDays)} 天，可以做个迟到的生日问候。`;
      } else {
          birthdayContext = `客户生日是 ${bMonth}月${bDay}日（目前不临近）。`;
      }
    }

    const payload = { 
        name: c[S.cName], 
        lifecycle: c[S.cLC] || '潜客', 
        rfm: c[S.cRFM] || '普通', 
        budget: c.budget || '', 
        last_visit: c[S.cLast] || '', 
        tags, 
        remark: customRemark, 
        recent_buy: recentItem,
        today: todayStr,
        birthday_hint: birthdayContext,
        is_birthday_soon: isBirthdaySoon,
        native_place: c.native_place || '',
        address: c.address || '',
        store_city: (window._storeInfo && window._storeInfo.city) || '温州' 
    };
    
    // 🌟 改用你强大的 callEdgeFn
    const data = await callEdgeFn('ai_script_generator', { 
        customer: payload, 
        mode: 'tactics' 
    });
    
    if (data.diagnosis && data.strategy) {
      window._lastAIScript = data.script || '';
      openSearchModal('🎯 AI 销售战术板', `
        <div style="background:var(--bg);padding:12px;border-radius:8px;margin-bottom:12px;border-left:4px solid var(--danger);">
          <div style="font-weight:bold;color:var(--danger);margin-bottom:4px;">🩺 客户诊断</div>
          <div style="font-size:13px;color:var(--text-8);line-height:1.5;">${esc(data.diagnosis)}</div>
        </div>
        <div style="background:var(--bg);padding:12px;border-radius:8px;margin-bottom:12px;border-left:4px solid var(--brand);">
          <div style="font-weight:bold;color:var(--brand);margin-bottom:4px;">🎯 行动策略</div>
          <div style="font-size:13px;color:var(--text-8);line-height:1.5;">${esc(data.strategy)}</div>
        </div>
        <div style="background:var(--brand-bg);padding:12px;border-radius:8px;border-left:4px solid var(--success-light);">
          <div style="font-weight:bold;color:var(--success);margin-bottom:4px;display:flex;justify-content:space-between;">
            <span>💬 沟通话术</span>
            <button class="link-btn blue" onclick="copyText('${jsAttr(data.script)}')">📋 复制</button>
          </div>
          <div style="font-size:13px;color:var(--text-8);line-height:1.6;white-space:pre-wrap;">${esc(data.script)}</div>
        </div>
        <div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap;">
          <a href="${wechatHref('wechat')}" onclick="return copyScriptAndJump('wechat','${c.id}')" style="flex:1;min-width:150px;padding:12px;border:none;border-radius:8px;background:var(--wechat);color:var(--white);font-size:14px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;box-sizing:border-box;">💬 复制话术去微信</a>
          <a href="${wechatHref('wxwork')}" onclick="return copyScriptAndJump('wxwork','${c.id}')" style="flex:1;min-width:150px;padding:12px;border:none;border-radius:8px;background:var(--wxwork);color:var(--white);font-size:14px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;box-sizing:border-box;">🏢 复制话术去企微</a>
        </div>
        <div style="font-size:11px;color:#8a8f98;margin-top:8px;line-height:1.6;text-align:center;background:var(--bg);padding:7px 10px;border-radius:6px;">
          话术已自动复制。在微信/企微搜索框输入 <b style="color:var(--text-2);">微信号、昵称或手机号</b>，找到客户后长按粘贴发送
        </div>
        <button class="btn-primary" style="width:100%;margin-top:8px;padding:12px;" onclick="closeSearchModal()">关闭并去跟进</button>
      `);
    } else {
      const targetInput = document.getElementById(inputId);
      if (targetInput) { targetInput.value = data.text; toast('话术已生成并填入', 'success'); }
      else openSearchModal('✨ AI 生成结果', `<div style="font-size:14px;line-height:1.8;padding:10px;background:var(--bg);border-radius:8px;">${esc(data.text)}</div>`);
    }
  } catch (e) { 
    toast('生成失败：' + e.message, 'error'); 
  } finally { 
    if (btn) { btn.disabled = false; btn.innerHTML = origText; } 
  }
}

/**
 * 复制 AI 话术，唤起微信 / 企业微信
 * 客户端没有「按号码搜索」的 URL Scheme，这里只负责把话术送进剪贴板并拉起 App，
 * 找到客户的动作交给用户在搜索框完成（提示语见弹窗底部说明）
 * @param {'wechat'|'wxwork'} kind
 * @param {string} custId
 */
window.copyScriptAndJump = function (kind, custId) {
  const text = window._lastAIScript || '';
  if (!text) { toast('话术为空，请重新生成', 'warning'); return false; }
  const isWork = kind === 'wxwork';
  const appName = isWork ? '企业微信' : '微信';

  // 顺带取出可搜索的关键词，让提示更具体
  const sid = String(custId);
  let c = (window._customers || []).find(x => String(x.id) === sid) || null;
  if (!c) { try { if (_profileCust && String(_profileCust.id) === sid) c = _profileCust; } catch (e) {} }
  const key = wechatSearchKey(c);

  // 已经在该 App 的内置浏览器里，跳转必然被拦，只复制并改提示
  if (currentWebView() === kind) {
    const copiedHere = copyTextSync(text);
    toast(copiedHere
      ? `话术已复制，你现在就在${appName}里，直接粘贴发送即可`
      : `你现在就在${appName}里，直接粘贴话术发送`, 'warning');
    return false;
  }

  // 同步复制，让浏览器在同一手势里跟随 href 跳转
  const copied = copyTextSync(text);
  if (!copied) copyText(text).catch(() => {});
  toast(copied
    ? (key ? `话术已复制，在${appName}搜索「${key}」找到客户后粘贴` : `话术已复制，在${appName}搜索客户后粘贴发送`)
    : `去${appName}搜索客户后粘贴话术`, copied ? 'success' : 'warning');
  warnIfStillHere(appName, key);
  return true;
};

/* ================== 5. 营销日历模块 ================== */
let _calYear = new Date().getFullYear();
let _calMonth = new Date().getMonth();
let _calEvents = [];

function changeMonth(offset) {
  _calMonth += offset;
  if (_calMonth < 0) { _calMonth = 11; _calYear--; }
  else if (_calMonth > 11) { _calMonth = 0; _calYear++; }
  loadCalendar();
}

/**
 * 拉日历要用的客户。
 * 可见范围与 RLS 一致：
 *   店长 / 超管 → 全店
 *   销售顾问   → 自己名下的 + 最后一次接待是自己的
 * 公海客户（owner_id 为空）不进个人日历。
 * 另外 customers 有 2000+ 行，PostgREST 单次默认最多回 1000 条，必须分页。
 */
async function fetchCalendarCustomers() {
  const PAGE = 1000;
  const out = [];
  const myId = me && me.id;
  if (!myId) return out;
  const seeAll = typeof isAdmin === 'function' && isAdmin();   // 超管 + 店长

  for (let from = 0; from < 50000; from += PAGE) {
    let q = db.from('customers')
      .select('id, name, phone, birthday, anniversary, owner_id, last_visit_staff_id')
      .order('id');
    if (!seeAll) q = q.or(`owner_id.eq.${myId},last_visit_staff_id.eq.${myId}`);
    const res = await safeCall(q.range(from, from + PAGE - 1));
    const rows = res.data || [];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

async function loadCalendar() {
  const addBtn = document.querySelector('button[onclick*="openAddCalendarEvent"]');
  if (addBtn) addBtn.style.display = isAdmin() ? 'inline-block' : 'none';
  const titleEl = document.getElementById('calendarTitle'); if (titleEl) titleEl.textContent = `${_calYear}年 ${_calMonth + 1}月`;
  
  const startDate = localDateStr(new Date(_calYear, _calMonth, 1));
  const endDate = localDateStr(new Date(_calYear, _calMonth + 1, 0));
  const [evRes, remRes, allCusts] = await Promise.all([
    safeCall(db.from('marketing_events').select('*').gte('event_date', startDate).lte('event_date', endDate)),
    safeCall(db.from('reminders').select('id, title, due_date, customer_id').eq('is_done', false).gte('due_date', startDate).lte('due_date', endDate)),
    fetchCalendarCustomers()
  ]);

  _calEvents = evRes.data || [];
  const allRems = remRes.data || [];
  const dayData = {};
  
  const pushData = (dateStr, type, title, id, color) => {
    if (!dateStr) return;
    const dStr = String(dateStr).slice(0, 10);
    if (!dayData[dStr]) dayData[dStr] = [];
    dayData[dStr].push({ type, title, id, color });
  };
  
  _calEvents.forEach(e => {
    const start = new Date(e.event_date);
    const end = e.end_date ? new Date(e.end_date) : start;
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      if (d.getMonth() === _calMonth) pushData(localDateStr(d), 'event', e.title, e.id, '#d93025');
    }
  });
  allRems.forEach(r => pushData(r.due_date, 'reminder', r.title, r.id, '#e37400'));
  allCusts.forEach(c => {
    const cName = c.name ? c.name : (c.phone ? `尾号${c.phone.slice(-4)}` : '未命名');
    if (c.birthday) { const m = new Date(c.birthday).getMonth(); if (m === _calMonth) pushData(`${_calYear}-${pad2(_calMonth + 1)}-${pad2(new Date(c.birthday).getDate())}`, 'birthday', `${cName} 生日`, c.id, '#9334e6'); }
    if (c.anniversary) { const m = new Date(c.anniversary).getMonth(); if (m === _calMonth) pushData(`${_calYear}-${pad2(_calMonth + 1)}-${pad2(new Date(c.anniversary).getDate())}`, 'anniversary', `${cName} 纪念日`, c.id, '#1e8e3e'); }
  });
  
  const grid = document.getElementById('calendarGrid'); if (!grid) return;
  grid.style.gridTemplateColumns = 'repeat(7, minmax(0, 1fr))'; grid.style.gap = '4px';
  
  const firstDay = new Date(_calYear, _calMonth, 1).getDay();
  const offset = firstDay === 0 ? 6 : firstDay - 1;
  const daysInMonth = new Date(_calYear, _calMonth + 1, 0).getDate();
  const daysInPrevMonth = new Date(_calYear, _calMonth, 0).getDate();
  const todayStr = todayLocal();
  
  let html = '';
  for (let i = 0; i < offset; i++) html += `<div style="min-width:0; overflow:hidden; min-height:100px;background:#fafafa;border:1px solid var(--line-4);border-radius:8px;padding:8px;opacity:0.5;"><div style="text-align:right;font-size:12px;">${daysInPrevMonth - offset + i + 1}</div></div>`;
  for (let i = 1; i <= daysInMonth; i++) {
    const isToday = localDateStr(new Date(_calYear, _calMonth, i)) === todayStr;
    const dateStr = localDateStr(new Date(_calYear, _calMonth, i));
    const events = dayData[dateStr] || [];
    
    let eventHtml = '';
    if (events.length > 0) {
      eventHtml = events.slice(0, 2).map(ev => `<div style="font-size:11px;color:var(--white);background:${ev.color};border-radius:4px;padding:2px 4px;margin-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;" onclick="event.stopPropagation();handleCalEventClick('${ev.type}','${ev.id}')">${esc(ev.title)}</div>`).join('');
      if (events.length > 2) eventHtml += `<div style="font-size:10px; color:var(--brand); font-weight:600; text-align:center; cursor:pointer; padding:2px 0; background:var(--brand-bg); border-radius:4px; margin-bottom:4px;" onclick="event.stopPropagation();handleDayClick('${dateStr}')">还有 ${events.length - 2} 项...</div>`;
    }
    html += `
      <div style="min-width:0; overflow:hidden; min-height:100px;background:var(--white);border:1px solid ${isToday ? 'var(--brand)' : 'var(--line-4)'};border-radius:8px;padding:8px;cursor:pointer;transition:all .2s;" onclick="handleDayClick('${dateStr}')" onmouseover="this.style.boxShadow='0 4px 12px rgba(0,0,0,0.05)'" onmouseout="this.style.boxShadow='none'">
        <div style="text-align:right;font-size:14px;font-weight:${isToday ? '700' : '400'};color:${isToday ? 'var(--brand)' : 'var(--text-8)'};margin-bottom:4px;">${i}</div>
        <div style="overflow-y:auto;max-height:70px;">${eventHtml}</div>
      </div>`;
  }
  const totalCells = offset + daysInMonth, nextMonthDays = 42 - totalCells;
  for (let i = 1; i <= nextMonthDays; i++) html += `<div style="min-width:0; overflow:hidden; min-height:100px;background:#fafafa;border:1px solid var(--line-4);border-radius:8px;padding:8px;opacity:0.5;"><div style="text-align:right;font-size:12px;">${i}</div></div>`;
  
  window._calendarDayData = dayData;
  grid.innerHTML = html;
}

function handleCalEventClick(type, id) {
  if (type === 'birthday' || type === 'anniversary' || type === 'reminder') { openProfile(id); return; }
  if (type === 'event') {
    const ev = _calEvents.find(e => String(e.id) === String(id)); if (!ev) return;
    openSearchModal('📅 活动详情', `
      <div style="padding: 10px 4px;">
        <div style="font-size: 20px; font-weight: bold; color: var(--text); margin-bottom: 12px;">${esc(ev.title)}</div>
        <div style="display: flex; gap: 16px; font-size: 13px; color: var(--text-2); margin-bottom: 16px; border-bottom: 1px solid var(--line-3); padding-bottom: 12px;">
          <div>📅 开始：<b>${dateStr(ev.event_date)}</b></div>
          <div>📅 结束：<b>${dateStr(ev.end_date || ev.event_date)}</b></div>
        </div>
        <div style="font-size: 13px; font-weight: 600; margin-bottom: 8px;">📝 活动内容 / 规则</div>
        <div style="background: var(--bg); padding: 12px; border-radius: 8px; font-size: 13px; color: var(--text-8); line-height: 1.6; white-space: pre-wrap; margin-bottom: 24px;">${ev.content ? esc(ev.content) : '<span style="color:var(--text-5);">管理员未填写详细内容</span>'}</div>
        <div style="display: flex; gap: 12px; justify-content: flex-end;">
          <button class="btn-secondary" onclick="closeSearchModal()" style="padding: 10px 24px;">关闭</button>
          ${isAdmin() ? `<button class="btn-secondary" onclick="openEditCalendarEvent('${ev.id}')" style="padding: 10px 24px;">✏️ 编辑此活动</button>` : ''}
          ${isAdmin() ? `<button class="btn-primary" onclick="deleteCalendarEvent('${ev.id}')" style="padding: 10px 24px; background: var(--danger);">🗑 删除此活动</button>` : ''}
        </div>
      </div>
    `);
  }
}

async function deleteCalendarEvent(id) {
  if (!isAdmin()) return;
  const ok = await appConfirm('确定删除该营销活动？删除后不可恢复。', { title: '删除活动', okText: '删除' });
  if (!ok) return;
  const { error } = await db.from('marketing_events').delete().eq('id', id);
  if (error) toast('删除失败：' + error.message, 'error');
  else { toast('已删除'); closeSearchModal(); loadCalendar(); }
}

function openCalendarEventForm(ev, defaultDate) {
  if (!isAdmin()) { toast('仅店长/超管可编辑活动', 'warning'); return; }
  const isEdit = !!ev;
  const dateVal = isEdit ? String(ev.event_date).slice(0, 10) : (defaultDate || todayLocal());
  const endVal = isEdit ? String(ev.end_date || ev.event_date).slice(0, 10) : dateVal;
  const advanceVal = (isEdit && ev.advance_days != null) ? ev.advance_days : 7;
  openFormDrawer({
    title: isEdit ? '✏️ 编辑营销活动' : '📅 添加营销活动',
    submitText: isEdit ? '保存修改' : '保存活动',
    accent: '#1a73e8',
    onConfirm: async () => {
      const title = document.getElementById('evTitle')?.value.trim();
      const date = document.getElementById('evDate')?.value;
      const endDate = document.getElementById('evEndDate')?.value || date;
      const content = document.getElementById('evContent')?.value.trim() || null;
      const autoSop = !!document.getElementById('evAutoSop')?.checked;
      const advanceDays = Math.max(0, parseInt(document.getElementById('evAdvanceDays')?.value) || 7);
      if (!title || !date) { toast('请填写完整信息', 'error'); return; }
      if (endDate < date) { toast('结束日期不能早于开始日期', 'error'); return; }
      
      const payload = { title, event_date: date, end_date: endDate, content, auto_sop: autoSop, advance_days: advanceDays };
      const { error } = isEdit
        ? await db.from('marketing_events').update(payload).eq('id', ev.id)
        : await db.from('marketing_events').insert([{ ...payload, created_by: me.id }]);
      if (error) { toast((isEdit ? '修改' : '保存') + '失败：' + error.message, 'error'); return; }
      closeFormDrawer(); toast(isEdit ? '活动已更新' : '营销活动已添加'); loadCalendar();
    },
    body: `
      <div class="fg"><label>活动名称 *</label><input id="evTitle" value="${isEdit ? esc(ev.title) : ''}" placeholder="如：五一黄金克减 / 店庆抽奖"></div>
      <div class="fg-row">
        <div class="fg"><label>开始日期 *</label><input id="evDate" type="date" value="${dateVal}"></div>
        <div class="fg"><label>结束日期（如果是多天）</label><input id="evEndDate" type="date" value="${endVal}"></div>
      </div>
      <div class="fg"><label>活动内容/规则详情（选填）</label><textarea id="evContent" rows="3" placeholder="如：全场足金克减30，珠宝类满5000减200，进店送伴手礼...">${isEdit && ev.content ? esc(ev.content) : ''}</textarea></div>
      <div class="fg-row">
        <div class="fg"><label>自动推送 SOP 关怀</label>
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-6);">
            <input id="evAutoSop" type="checkbox" style="width:auto;" ${isEdit && ev.auto_sop ? 'checked' : ''}> 到点自动生成员工回访任务
          </label>
        </div>
        <div class="fg"><label>提前天数</label><input id="evAdvanceDays" type="number" min="0" max="60" value="${advanceVal}"></div>
      </div>
      ${isEdit ? `<div style="font-size:12px;color:var(--text-5);margin-top:4px;">提示：自动生成的节日活动若修改「活动名称」，SOP 规则里对应的 target_value 需同步改成新名称，否则不会自动推送。</div>` : ''}
    `
  });
}

function openAddCalendarEvent(defaultDate) {
  openCalendarEventForm(null, defaultDate);
}

function openEditCalendarEvent(id) {
  const ev = _calEvents.find(e => String(e.id) === String(id));
  if (!ev) { toast('未找到活动', 'error'); return; }
  closeSearchModal();
  openCalendarEventForm(ev);
}

window.handleDayClick = function(dateStr) {
  const dayData = window._calendarDayData || {};
  const events = dayData[dateStr] || [];
  if (events.length === 0) { if (isAdmin()) openAddCalendarEvent(dateStr); return; }
  
  const listHtml = events.map(ev => `<div style="display: flex; justify-content: space-between; align-items: center; padding: 12px; border-radius: 8px; background: ${ev.color}15; border-left: 4px solid ${ev.color}; margin-bottom: 8px;"><div style="font-size: 13px; color: var(--text-8); font-weight: 500;">${esc(ev.title)}</div><button class="link-btn blue" onclick="closeSearchModal(); handleCalEventClick('${ev.type}', '${ev.id}')">查看</button></div>`).join('');
  const addBtnHtml = isAdmin() ? `<button class="btn-primary" style="width: 100%; margin-top: 20px; padding: 12px;" onclick="closeSearchModal(); openAddCalendarEvent('${dateStr}')">+ 添加新事件</button>` : '';
  const html = `<div style="padding: 4px;"><div style="font-size: 15px; font-weight: 600; margin-bottom: 16px; color: var(--text);">📅 ${dateStr} 的事件</div><div style="display: flex; flex-direction: column; max-height: 50vh; overflow-y: auto;">${listHtml}</div>${addBtnHtml}</div>`;
  openSearchModal('日历详情', html);
};