// ==========================================
// app-order-list.js - 订单列表
// 筛选/分页/下钻、批量审核、状态流转、退回、删除、导出、刷新
// 2026-12-16 由 app-order.js 机械拆分：代码原样搬运，未改逻辑。
// ==========================================

/* ================== 1. 订单管理 ================== */
let _auditDiscountPiece = 6, _auditDiscountWeight = 50;
let _currentEditingOrderId = null,_currentEditingOrderNo = null;
let _orderItemIdx = 0;
let _orderLoadSeq = 0, _orderPage = 1, _orderPageSize = (window.CONFIG?.RULES?.PAGE_SIZE) || 10, _orderTotalCount = 0, _orderFilterSig = '', _orderClampRetry = false;
/* 订单表 status_priority 生成列是否已就绪（迁移 db/order_status_priority_20261221.sql）。
   未执行迁移时自动退回按创建时间排序，不影响列表加载。 */
let _orderPriorityColOk = true;
let _orderFilterCustId = null, _orderFilterCustName = '';
let _orderSubmitting = false;
let _maxRoundAmount = 50;

const PRODUCT_DICT = {
  '足金': ['足金手镯', '足金手链(串)', '足金挂坠', '足金套链(链坠)', '足金项链', '足金项圈', '足金戒指', '足金耳饰', '足金投资金条', '足金金豆', '足金工艺金条', '足金摆件'],
  '22K': ['22K套链', '22K项链', '22K戒指', '22K手镯', '22K手链', '22K耳饰', '22K挂坠'],
  '18K': ['18K套链', '18K项链', '18K戒指', '18K手镯', '18K手链', '18K耳饰', '18K钻戒', '18K挂坠'],
  '铂金': ['铂金套链', '铂金项链', '铂金戒指', '铂金钻戒', '铂金手镯', '铂金手链', '铂金耳饰', '铂金挂坠'],
  '珠宝': ['珍珠项链', '和田玉手链'], '其他': ['编织绳', '纲绳']
};

const _EN2CN = { draft: '草稿', pending_review: '待审核', completed: '已完成', cancelled: '已取消', rejected: '已驳回' };
const _CN2EN = { '草稿': ['草稿', 'draft'], '待审核': ['待审核', 'pending_review'], '已完成': ['已完成', 'completed'], '已取消': ['已取消', 'cancelled'], '已驳回': ['已驳回', 'rejected'] };

function normStatus(v) { return _EN2CN[v] || v || '草稿'; }
const statusLabel = v => normStatus(v);
// 未审核/草稿优先：与数据库生成列 orders.status_priority 口径保持一致，用于兜底与客户订单弹窗排序
function orderPriorityRank(r) {
  const raw = String((r && r.status) || '').trim().toLowerCase();
  if (raw === 'draft' || raw === '草稿') return 1;
  if (raw === 'pending_review' || raw === '待审核' || raw === 'pending' || raw === '待处理') return 2;
  if (raw === 'rejected' || raw === '已驳回') return 3;
  return 4;
}
function sortOrderRows(rows) {
  return (rows || []).slice().sort((a, b) => {
    const d = orderPriorityRank(a) - orderPriorityRank(b);
    if (d) return d;
    return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
  });
}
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
    
    const rows = sortOrderRows((data || []).map(r => ({ ...r, status: normStatus(r.status) })));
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
            <button class="link-btn blue" onclick="closeSearchModal(); openOrderDetailLazy(${r.id})">查看详情</button>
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
    await openAddOrderLazy(o.customer_id, null, false, items);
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
  if (typeof checkOrderExportBtn === 'function') checkOrderExportBtn(); // 来自懒加载的 app-order-detail，其它页触发刷新时可能还没加载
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
    // 管理岗可按销售顾问筛选（销售固定看本人，getStaffFilterValue 会自动返回空）
    await fillStaffFilterOptions('orderStaff', '全部顾问（全店）');
    const staffSel = getStaffFilterValue('orderStaff');

    // 筛选条件一变就回第 1 页。
    // 否则「停在第 3 页 + 搜索后只剩 1 条」会请求 range(20,29)，PostgREST 直接回
    // 416 Requested range not satisfiable，列表就变成“加载订单异常”。
    const _sig = [kw, rawStatus, dateFrom, dateTo, _orderFilterCustId || '', staffSel].join('|');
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
      else if (staffSel) x = x.eq('staff_user_id', staffSel);
      if (statusArr) x = x.in('status', statusArr);
      if (_orderFilterCustId) x = x.eq('customer_id', _orderFilterCustId);
      if (dateFrom) x = x.gte('order_date', dateFrom);
      if (dateTo) x = x.lte('order_date', dateTo);
      if (orExpr) x = x.or(orExpr);
      return x;
    };
    const buildListQuery = () => applyFilters(db.from('orders').select(COLS, { count: 'exact' }));
    // 列表排序：先在数据库端全局置顶「草稿 → 待审核 → 已驳回」，同状态再按创建时间倒序。
    // count=exact + range 分页依赖服务端全局排序，不能只在前端重排当前页。
    const applyOrderSort = (q) => _orderPriorityColOk
      ? q.order('status_priority', { ascending: true }).order('created_at', { ascending: false })
      : q.order('created_at', { ascending: false });

    // 一条查询同时取数据和总数，列表与分页口径不可能再对不上
    let res = await applyOrderSort(buildListQuery()).range(from, to);
    // 未执行排序字段迁移时，自动降级为原来的按时间排序并提示一次
    if (res.error && _orderPriorityColOk && /status_priority/i.test(`${res.error.message || ''} ${res.error.code || ''}`)) {
      _orderPriorityColOk = false;
      toast('订单表还没有 status_priority 字段，请先在 Supabase 执行 db/order_status_priority_20261221.sql（当前暂按创建时间排序）', 'warning');
      res = await buildListQuery().order('created_at', { ascending: false }).range(from, to);
    }
    // 兜底：页码越界（筛选后总量变少、或别人删了单）时 PostgREST 回 416，重取第 1 页而不是报错
    if (res.error && _orderPage > 1 && /range not satisfiable|416|PGRST103/i.test(`${res.error.message || ''} ${res.error.code || ''}`)) {
      _orderPage = 1;
      res = await applyOrderSort(buildListQuery()).range(0, _orderPageSize - 1);
    }
    const { data, error, count } = res;
    
    if (_seq !== _orderLoadSeq) return;
    if (error) throw error;
    
    let rows = data || [];
    // 服务端已按状态权重排好；这里再稳一次，确保降级模式/混合状态值下当前页也是未审核在前
    if (rows.length > 1) rows = sortOrderRows(rows);
    let totalCount = (count != null) ? count : rows.length;

    // count 拿不到时（PostgREST 偶尔不回 Content-Range）单独再要一次精确总数，
    // 否则「共 N 条」会退化成当前页行数，看起来永远只有一页、怎么点都不翻页
    if (count == null) {
      try {
        const cRes = await applyFilters(db.from('orders').select('id', { count: 'exact', head: true }));
        if (cRes.count != null) totalCount = cRes.count;
        else if (cRes.error) warn('订单总数兜底查询失败', cRes.error.message);
      } catch (e) { warn('订单总数兜底查询异常', e); }
      // 连 Content-Range 都拿不到时，退一步只取 id 数行数（5000 单以内准确）
      if (totalCount === rows.length) {
        try {
          const idRes = await applyFilters(db.from('orders').select('id')).limit(5000);
          if (!idRes.error && Array.isArray(idRes.data) && idRes.data.length < 5000) {
            totalCount = idRes.data.length;
          }
        } catch (e) { warn('订单总数按行数兜底异常', e); }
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
      const { data: custList } = await db.from(S.cust).select('id,name,phone,gender').in('id', custIds);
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

    // 开单 RPC 曾漏写 is_special_audit，历史单可能是 false → 店长看不到特价标。
    // 原来 await 在渲染前，每翻一页多 2~3 个请求、列表要等它才出来；
    // 现在先出列表，兜底跑完只在「确实补到标」且没被新翻页顶掉时局部重画一次。
    const _seqAt = _seq;
    _backfillSpecialFlags(_orderRows).then(n => {
      if (n > 0 && _seqAt === _orderLoadSeq) {   // 期间又翻了页/换了筛选就不重画，免得把新列表盖回旧数据
        try { renderOrders(); } catch (e) { warn('[特价兜底] 重画失败', e && e.message); }
      }
    });
    
  } catch (e) {
    if (_seq === _orderLoadSeq) toast('加载订单异常：' + (e?.message || ''), 'error');
  }
}

/* ================== 特价标记兜底 ==================
 * 背景：正式开单与临时开单都走 RPC create_order_with_items，
 *   该函数原版只写 16 个字段、没有 is_special_audit（修复脚本 db\fix_create_order_special_audit_20261215.sql），
 *   在跑修复脚本之前，凡是「大克减 / 低折扣」的单，库里的标记都是 false，
 *   于是店长在列表里看到的只是普通「待审核」，白白放过了该重点核价的单。
 * 做法：对当页「待审核且未标记」的单，按 order_items 现算一次规则，
 *   命中就在本页补显 🔥特价待批，并回写库（回写失败只影响下次加载，不影响本页）。
 * 口径与开单页完全一致：计价 gram_discount >= 克减线，计件 discount_rate < 折扣线。
 */
let _specialTh = null;
async function _loadSpecialThresholds(){
  if (_specialTh) return _specialTh;
  let piece = _auditDiscountPiece || 6, weight = _auditDiscountWeight || 50;
  try {
    const { data, error } = await db.from('system_settings')
      .select('key,value').in('key', ['audit_discount_piece', 'audit_discount_weight']);
    if (error) throw error;
    (data || []).forEach(r => {
      const v = Number(r.value);
      if (r.key === 'audit_discount_piece' && Number.isFinite(v) && v > 0 && v < 10) piece = v;
      if (r.key === 'audit_discount_weight' && Number.isFinite(v) && v > 0) weight = v;
    });
  } catch (e) {
    warn('[特价兜底] 审批线读取失败，改用默认 6 折 / 50 元/克', e && e.message);
  }
  _specialTh = { piece, weight };
  return _specialTh;
}

async function _backfillSpecialFlags(rows){
  try {
    // 待审核：兜底保证店长审之前就能看到红标
    // 已完成：历史单当年被 RPC 丢了标记，灰「特价」标也跟着消失，这里一并补（限近 90 天，别去动远古单）
    const cand = (rows || []).filter(r => {
      if (!r || r.is_special_audit === true) return false;
      const st = r.status === undefined ? '待审核' : normStatus(r.status);
      if (st === '待审核') return true;
      if (st === '已完成') {
        const d = r.order_date || r.created_at;
        return !!d && (Date.now() - new Date(d).getTime()) / 86400000 <= 90;
      }
      return false;
    });
    if (!cand.length) return 0;
    const th = await _loadSpecialThresholds();
    const ids = cand.map(r => r.id);
    const { data: items, error } = await db.from('order_items')
      .select('order_id, pricing_mode, discount_rate, gram_discount').in('order_id', ids);
    if (error) { warn('[特价兜底] 明细读取失败', error.message); return 0; }

    const hit = new Set();
    (items || []).forEach(it => {
      const rate = Number(it.discount_rate), gd = Number(it.gram_discount);
      const lowPiece = it.pricing_mode === 'piece' && Number.isFinite(rate) && rate > 0 && rate < th.piece;
      const bigWeight = it.pricing_mode === 'weight' && Number.isFinite(gd) && gd >= th.weight;
      if (lowPiece || bigWeight) hit.add(String(it.order_id));
    });
    if (!hit.size) return 0;

    cand.forEach(r => { if (hit.has(String(r.id))) r.is_special_audit = true; });
    const fixIds = cand.filter(r => hit.has(String(r.id))).map(r => r.id);

    // 回写是永久改历史数据，销售没有 orders 的写权限（成不成全看线上 RLS）→
    // 只在店长 / 超管端落库；销售端仅在本页补显红标 / 灰标。
    if (!(typeof isAdmin === 'function' && isAdmin())) return fixIds.length;

    const { error: upErr } = await db.from('orders')
      .update({ is_special_audit: true })
      .in('id', fixIds)
      .in('status', ['待审核', 'pending_review', '已完成']);
    if (upErr) warn('[特价兜底] 回写库失败（权限或 RLS），本页显示不受影响：', upErr.message);
    return fixIds.length;
  } catch (e) {
    warn('[特价兜底] 异常', e && e.message);
    return 0;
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

  // 批量审批这块也必须兜底：库里的标记可能是旧的 false，否则特价单会被当普通单一键通过
  await _backfillSpecialFlags(rows);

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
    warn('批量 UPDATE 失败，降级为逐单审核', e && e.message);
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
        .catch(e => warn('批量审核写审计日志失败', r.order_no, e));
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
          .catch(e => warn('批量审核写审计日志失败', r.order_no, e));
      } catch (e) {
        fails.push(`${r.order_no}：${(e && e.message) || e}`);
      }
    }
  }

  if (btn) { btn.disabled = false; btn.textContent = oldText || '✅ 批量审核'; btn.dataset.busy = '0'; }

  invalidateOrderCache();
  // 与单条审核口径一致：这些客户若有超时未跟进提醒，一并关掉
  for (const cid of custIds) {
    try { await autoCloseWarnings(cid); } catch (e) { warn('批量审核后关闭提醒失败', cid, e); }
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
          <div class="order-cust-cell">
            ${custAvatarHtml(cust.name, cust.gender, 'cust-avatar-sm')}
            <div>
              <div style="font-weight:500;">${esc(cust.name || '未知客户')}</div>
              <div style="font-size:11px;color:var(--text-5);">${esc(cust.phone || '')}</div>
              ${cust.id ? `<button class="link-btn blue" style="font-size:11px;margin-top:2px;padding:0;" onclick="openProfile(${cust.id})">👤 画像</button>` : ''}
            </div>
          </div>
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
      openOrderDetailLazy(this.dataset.id);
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
    let h = `<button class="link-btn blue" onclick="openOrderDetailLazy('${oid}')">查看</button>`;
    if (status === '草稿') return h;
    
    if (status === '待审核') {
      h += `<button class="link-btn green" onclick="updateOrderStatus('${oid}','已完成')">审核通过</button>`;
      h += `<button class="link-btn danger" onclick="openRejectOrder('${oid}')">退回</button>`;
      h += `<button class="link-btn blue" onclick="openEditOrderItemsLazy('${oid}')">改商品</button>`;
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
    let h = `<button class="link-btn blue" onclick="openOrderDetailLazy('${oid}')">查看</button>`;
    if (status === '草稿' || status === '已驳回') {
      h += `<button class="link-btn blue" onclick="openAddOrderLazy(null, '${oid}')">修改</button>`;
      h += `<button class="link-btn green" onclick="submitDraftOrder('${oid}')">提交审核</button>`;
      // 草稿和被退回的单都可以删（只删自己名下，服务端再校验一次）
      h += `<button class="link-btn danger" onclick="deleteOrder('${oid}')">删除</button>`;
    }
    if (status === '待审核') {
      h += `<button class="link-btn orange" onclick="recallOrderToDraft('${oid}')">撤回审核(返回草稿)</button>`;
    }
    return h;
  }
  return `<button class="link-btn blue" onclick="openOrderDetailLazy('${oid}')">查看</button>`;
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
    // 销售申请特价时被强制在【备注】里写原因，这里回查一次带出来给审批人看，
    // 列表查询可能没取 remark（COLS 里没有），所以单独查一列，不依赖缓存。
    let applyReason = cur.remark;
    if (applyReason === undefined) {
      const { data: _rmk } = await db.from('orders').select('remark').eq('id', orderId).maybeSingle();
      applyReason = _rmk ? _rmk.remark : '';
    }
    applyReason = String(applyReason || '').trim();
    const reasonHtml = applyReason
      ? `<div style="background:#f7f8fa;border-left:3px solid var(--brand,#1a73e8);padding:10px 12px;border-radius:0 6px 6px 0;margin-bottom:12px;">
           <div style="font-size:12px;color:var(--text-6,#888);margin-bottom:4px;">销售填写的特价原因</div>
           <div style="font-size:13px;color:var(--text-8,#222);line-height:1.6;white-space:pre-wrap;">${esc(applyReason)}</div>
         </div>`
      : `<div style="background:#fdecea;color:#b3261e;padding:10px 12px;border-radius:6px;margin-bottom:12px;font-size:13px;">⚠️ 这张单没有填写特价原因（多为老订单），建议退回让销售补一句。</div>`;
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
      body: `<div style="background:#fff3e0;padding:12px;border-radius:8px;margin-bottom:12px;color:var(--warn);">⚠️ 该订单为特价审批订单，请看完销售填的原因再写审批意见，系统将永久留痕。</div>${reasonHtml}<div class="fg"><label>审批意见 *</label><textarea id="specialApproveReason" rows="3" placeholder="例如：老客户维护、店庆活动优惠等"></textarea></div>`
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
      warn('特价审批字段不可用，已回退写入 remark；请执行 db/orders_special_audit_20261209.sql');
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
