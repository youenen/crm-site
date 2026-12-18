// ==========================================
// app-aftersales.js - 售后管理（售后订单 + 售后工单 双模块版）
// 模块一：售后订单（退货/换货，逆向交易，需审核）
// 模块二：售后工单（接待/维修，服务登记，状态流转 接单→完工→取件）
// 入口：renderAfterSalesPage() 提供 Tab 容器；openAddTicket() 在 360 画像调用
// ==========================================

// ---------- 通用：售后订单状态/类型请求封装 ----------
let _asPage = 1;
let _asPageSize = 15;
let _asCurrentGoodsList = [];
let _asExchangeItemIdx = 0; // 换货商品行索引

async function callAfterSalesApi(action, payload = {}) {
  return await callEdgeFn('app_api', { module: 'after_sales', action, ...payload });
}

const AS_STATUS_MAP = {
  pending:  { label: '待审核', cls: 'status-pending' },
  approved: { label: '已通过', cls: 'status-approved' },
  rejected: { label: '已驳回', cls: 'status-rejected' }
};

const AS_TYPE_MAP = {
  return:  { label: '退货', cls: 'type-return' },
  exchange:{ label: '换货', cls: 'type-exchange' }
};

function canAuditAftersales() {
  const role = me?.role || (typeof getUserRole === 'function' ? getUserRole() : '');
  return role === '店长' || role === '超级管理员';
}

// ==========================================
// 模块二专用：售后工单（接待/维修）状态与请求
// callAfterSalesApi 已覆盖售后订单 + 售后工单两种模块，callTicketApi 已合并删除

const TICKET_STATUS_MAP = {
  pending:    { label: '待接单', color: '#f9ab00', bg: '#fff8e1' },
  processing: { label: '维修中', color: '#1a73e8', bg: '#f4f8fe' },
  ready:      { label: '待取件', color: '#8b5cf6', bg: '#f5f0ff' },
  completed:  { label: '已完成', color: '#1e8e3e', bg: '#e6f4ea' },
  cancelled:  { label: '已作废', color: '#9aa0a6', bg: '#f1f3f4' },
};

const TICKET_TYPE_OPTIONS = [
  { v: '免费清洗', instant: true },
  { v: '编绳',     instant: true },
  { v: '尺寸修改', instant: false },
  { v: '维修保养', instant: false },
  { v: '补镶碎钻', instant: false },
  { v: '其他',     instant: true },
];

function ticketStatusBadge(status) {
  const m = TICKET_STATUS_MAP[status] || { label: status || '-', color: '#999', bg: '#f1f3f4' };
  return `<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;color:${m.color};background:${m.bg};">${m.label}</span>`;
}

// ==========================================
// 售后管理页 Tab 容器（售后订单 / 售后工单）
// ==========================================
let _asActiveTab = 'order';

// 售后页移动端适配样式已统一收敛到 style.css 第 14 节，此处不再内嵌 <style>

function renderAfterSalesPage() {
  const main = document.getElementById('afterSalesRoot') || document.getElementById('page-aftersales') || document.getElementById('mainContent');
  if (!main) { console.warn('[售后] 未找到挂载点 afterSalesRoot'); return; }
  main.innerHTML = `
    <div class="as-tabs" style="display:flex;gap:8px;margin-bottom:16px;border-bottom:1px solid var(--line-3);flex-wrap:wrap;">
      <div class="as-tab" data-tab="order" onclick="switchAfterSalesTab('order')"
           style="padding:10px 18px;cursor:pointer;font-weight:600;color:var(--danger);border-bottom:2px solid var(--danger);white-space:nowrap;">
        🔁 售后订单（退/换货）
      </div>
      <div class="as-tab" data-tab="ticket" onclick="switchAfterSalesTab('ticket')"
           style="padding:10px 18px;cursor:pointer;font-weight:600;color:var(--text-2);border-bottom:2px solid transparent;white-space:nowrap;">
        🛠️ 售后工单（接待/维修）
      </div>
    </div>
    <div id="asTabOrder" style="display:block;">
      <!-- 过滤条：自适应，自动换行 -->
      <div class="as-filter" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center;">
        <div style="position:relative;flex:1;min-width:140px;">
          <input id="asCustSearch" type="text" placeholder="客户姓名/手机号" oninput="searchCustomerForAftersale()"
                 style="width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--line);border-radius:8px;">
          <div id="asCustDrop" style="position:absolute;top:100%;left:0;right:0;background:var(--white);border:1px solid #ccc;z-index:9999;display:none;max-height:220px;overflow-y:auto;"></div>
        </div>
        <input id="asCustId" type="hidden"><input id="asCustName" type="hidden"><input id="asCustPhone" type="hidden">
        <select id="asStatus" style="padding:8px;border:1px solid var(--line);border-radius:8px;min-width:120px;">
          <option value="">全部状态</option><option value="pending">待审核</option>
          <option value="approved">已通过</option><option value="rejected">已驳回</option>
        </select>
        <select id="asStaff" onchange="loadAftersalesList(1)" style="display:none;padding:8px;border:1px solid var(--line);border-radius:8px;min-width:140px;">
          <option value="">全部顾问（全店）</option>
        </select>
        <input id="asSearch" type="text" placeholder="订单号" style="padding:8px;border:1px solid var(--line);border-radius:8px;min-width:140px;flex:1;">
        <div class="date-range-wrap">
        <input type="date" id="asDateFrom" title="开始日期" onchange="loadAftersalesList(1)">
        <span class="date-separator">-</span>
        <input type="date" id="asDateTo" title="结束日期" onchange="loadAftersalesList(1)">
        </div>

        <button class="btn btn-secondary" onclick="loadAftersalesList(1)">查询</button>
        <button class="btn-secondary" onclick="resetAftersalesFilter()" style="display:flex; align-items:center; gap:4px;">🔄 刷新</button>
        <button class="btn btn-primary" style="background:var(--danger);" onclick="openCreateAftersaleModal()">+ 新建售后单</button>
      </div>
      <!-- 表格外层滚动容器，手机横向滑动 -->
      <div style="overflow-x:auto;border:1px solid var(--line-3);border-radius:8px;">
        <table class="data-table as-rt" style="min-width:900px;width:100%;border-collapse:collapse;">
          <thead>
            <tr>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">ID</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">类型</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">客户</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">关联订单</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">商品</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">退款</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">差价</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">状态</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">提交人</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">时间</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">操作</th>
            </tr>
          </thead>
          <tbody id="asTableBody">
            <tr><td colspan="11" class="empty-tip">加载中...</td></tr>
          </tbody>
        </table>
      </div>
      <div id="asPageInfo" style="margin-top:10px;color:var(--text-6);font-size:12px;"></div>
    </div>

    <div id="asTabTicket" style="display:none;">
      <div class="tk-filter" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center;">
        <select id="tkStatus" style="padding:8px;border:1px solid var(--line);border-radius:8px;min-width:120px;">
          <option value="">全部状态</option><option value="pending">待接单</option>
          <option value="processing">维修中</option>
          <option value="ready">待取件</option>
          <option value="completed">已完成</option>
          <option value="cancelled">已作废</option>
        </select>
        <select id="tkType" style="padding:8px;border:1px solid var(--line);border-radius:8px;min-width:130px;">
          <option value="">全部类型</option>
          ${TICKET_TYPE_OPTIONS.map(o => `<option value="${o.v}">${o.v}</option>`).join('')}
        </select>
        <button class="btn btn-secondary" onclick="loadTicketList(1)">查询</button>
        <button class="btn btn-primary" style="background:var(--warn-light);" onclick="openTicketBoardView()">📊 维修看板</button>
        <button class="btn btn-primary" style="background:var(--warn-light);" onclick="openAddTicket()">+ 新建工单</button>
      </div>
      <div id="ticketBoardBox" style="display:none;margin-bottom:16px;"></div>
      <!-- 工单表格同样加横向滚动 -->
      <div style="overflow-x:auto;border:1px solid var(--line-3);border-radius:8px;">
        <table class="data-table as-rt" style="min-width:800px;width:100%;border-collapse:collapse;">
          <thead>
            <tr>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">ID</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">类型</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">客户</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">内容</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">费用</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">状态</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">接待人</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">创建/完工</th>
              <th style="padding:10px;border:1px solid var(--line-3);background:var(--bg);">操作</th>
            </tr>
          </thead>
          <tbody id="tkTableBody">
            <tr><td colspan="9" class="empty-tip">加载中...</td></tr>
          </tbody>
        </table>
      </div>
      <div id="tkPageInfo" style="margin-top:10px;color:var(--text-6);font-size:12px;"></div>
    </div>
  `;
  loadAftersalesList(1);
}


function switchAfterSalesTab(tab) {
  _asActiveTab = tab;
  const orderOn = tab === 'order';
  document.getElementById('asTabOrder').style.display = orderOn ? 'block' : 'none';
  document.getElementById('asTabTicket').style.display = orderOn ? 'none' : 'block';
  document.querySelectorAll('.as-tab').forEach(el => {
    const active = el.dataset.tab === tab;
    el.style.color = active ? (tab === 'order' ? '#d93025' : '#f9ab00') : '#5f6368';
    el.style.borderBottom = active ? `2px solid ${tab === 'order' ? '#d93025' : '#f9ab00'}` : '2px solid transparent';
  });
  if (tab === 'ticket') loadTicketList(1);
}

function openTicketBoardView() {
  const box = document.getElementById('ticketBoardBox');
  if (!box) return;
  const show = box.style.display === 'none';
  box.style.display = show ? 'block' : 'none';
  if (show) loadTicketBoard();
}

/* ==================================================================
   模块一：售后订单（原有逻辑，完整保留）
   ================================================================== */
async function searchCustomerForAftersale() {
  clearTimeout(window._custSearchTimer);
  const input = document.getElementById('asCustSearch');
  const drop = document.getElementById('asCustDrop');
  const val = input?.value.trim() || '';
  if (!val || val.length < 2) { drop.style.display = 'none'; return; }
  window._custSearchTimer = setTimeout(async () => {
    try {
      const ret = await callEdgeFn('app_api', { module: 'customers', action: 'list', keyword: val });
      const list = Array.isArray(ret.result) ? ret.result : (ret.data || []);
      if (list.length === 0) { drop.style.display = 'none'; return; }
      let html = '';
      for (const c of list) {
        html += `<div style="padding:8px 12px;cursor:pointer;border-bottom:1px solid var(--line-3);" onclick="selectAftersaleCustomer('${jsAttr(c.id)}','${jsAttr(c.name)}','${jsAttr(c.phone || '')}')">
          ${esc(c.name)}｜${esc(c.phone || '无手机号')}</div>`;
      }
      drop.innerHTML = html; drop.style.display = 'block';
    } catch (e) { toast('客户查询失败', 'error'); }
  }, 250);
}

function selectAftersaleCustomer(id, name, phone) {
  document.getElementById('asCustId').value = id;
  document.getElementById('asCustName').value = name;
  document.getElementById('asCustPhone').value = phone;
  document.getElementById('asCustSearch').value = `${name} ${phone}`;
  document.getElementById('asCustDrop').style.display = 'none';
}

function openAftersaleDetail(item) {
  const title = `🔁 售后详情 · ${item.aftersale_no || '-'}`;
  document.getElementById('searchModalTitle').innerText = title;
  let statusHtml = '';
  if(item.status === 'pending') statusHtml = `<span style="color:var(--danger);font-weight:600;">待审核</span>`;
  else if(item.status === 'approved') statusHtml = `<span style="color:var(--success);font-weight:600;">已通过</span>`;
  else if(item.status === 'rejected') statusHtml = `<span style="color:var(--text-2);font-weight:600;">已驳回</span>`;
  else statusHtml = `<span>${item.status || '-'}</span>`;
  let goodsHtml = '';
  if(Array.isArray(item.goods_list) && item.goods_list.length > 0){
    goodsHtml = item.goods_list.map(g=>`
    <div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--bg-2);">
      <span>${esc(g.product_name || g.goods_name) || '未命名'} ×${g.quantity || g.qty || 1}</span>
      <span>¥${Number(g.item_amount || g.amount || 0).toFixed(2)}</span></div>`).join('');
  }else{ goodsHtml = `<div style="color:var(--text-6);padding:8px 0;">无商品明细</div>`; }
  let auditHtml = '';
  if(item.audit_remark){ auditHtml = `
    <div style="margin-top:16px;"><div style="color:var(--text-7);margin-bottom:4px;">审核备注</div>
      <div style="background:var(--bg);padding:10px;border-radius:8px;">${esc(item.audit_remark)}</div></div>`; }
  let actionBtnHtml = '';
  if(isAuditable(item)){ actionBtnHtml = `
    <div style="margin-top:24px;display:flex;gap:10px;">
      <button class="btn-primary" style="flex:1;background:var(--success);" onclick="closeSearchModal();openAftersalesAudit('${item.id}','approved')">✅ 通过售后</button>
      <button class="btn-primary" style="flex:1;background:var(--danger);" onclick="closeSearchModal();openAftersalesAudit('${item.id}','rejected')">❌ 驳回售后</button></div>`; }
  const html = `
  <div style="padding:4px 0;">
    <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">售后单号</span><span style="font-weight:500;">${item.aftersale_no || '-'}</span></div>
    <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">关联订单</span><span style="font-weight:500;">${item.source_order_no || '-'}</span></div>
    <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">客户</span><span style="font-weight:500;">${esc(item.customer_name) || '-'}${item.customer_phone ? ` ｜ <a href="javascript:void(0)" onclick="callCustomer('${jsAttr(item.customer_phone)}')" title="点击联系客户" style="color:var(--brand);text-decoration:none;">📞 ${esc(item.customer_phone)}</a>` : ''}</span></div>
    <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">售后类型</span><span style="font-weight:500;">${item.aftersale_type === 'return' ? '退货' : '换货'}</span></div>
    <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">状态</span>${statusHtml}</div>
    ${item.aftersale_type === 'return' ? `
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">退款金额</span><span style="font-weight:500;color:var(--danger);">¥${Number(item.refund_amount||0).toFixed(2)}</span></div>` : `
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">差价</span><span style="font-weight:500;">¥${Number(item.net_amount||0).toFixed(2)}</span></div>`}
    <div style="display:flex;justify-content:space-between;margin-bottom:16px;"><span style="color:var(--text-7);">提交人 / 时间</span><span style="font-weight:500;">${item.creator_name || '-'} / ${item.created_at || '-'}</span></div>
    <div style="border-top:1px solid var(--line-3);padding-top:12px;"><div style="font-weight:600;margin-bottom:8px;">退回商品</div>${goodsHtml}</div>
    ${item.exchange_items && item.exchange_items.length ? `
    <div style="border-top:1px solid var(--line-3);padding-top:12px;margin-top:12px;"><div style="color:var(--brand);font-weight:600;margin-bottom:8px;">换出新商品</div>
      ${item.exchange_items.map(g=>`<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--bg-2);"><span>${esc(g.product_name) || '未命名'} ×${g.quantity || 1}</span><span>¥${Number(g.item_amount || 0).toFixed(2)}</span></div>`).join('')}</div>` : ''}
    <div style="margin-top:16px;"><div style="color:var(--text-7);margin-bottom:4px;">售后原因</div><div style="background:var(--bg);padding:10px;border-radius:8px;">${esc(item.remark) || '未填写'}</div></div>
    ${auditHtml}${actionBtnHtml}
  </div>`;
  document.getElementById('searchModalBody').innerHTML = html;
  openSearchModal();
}

async function loadAftersalesList(page = 1) {
  _asPage = page;
  // 管理岗可按销售顾问筛选（销售固定只看本人，getStaffFilterValue 返回空）
  await fillStaffFilterOptions('asStaff', '全部顾问（全店）');
  const body = {
    page, size: _asPageSize,
    customer_id: document.getElementById('asCustId')?.value || undefined,
    status: document.getElementById('asStatus')?.value || undefined,
    source_order_id: document.getElementById('asSearch')?.value?.trim() || undefined,
    dateFrom: document.getElementById('asDateFrom')?.value || undefined,
    dateTo: document.getElementById('asDateTo')?.value || undefined,
    staff_uid: getStaffFilterValue('asStaff') || undefined,
  };
  const tbody = document.getElementById('asTableBody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="11" class="empty-tip">加载中...</td></tr>';
  try {
    const ret = await callAfterSalesApi('aftersale_list', body);
    if (!ret?.success) throw new Error(ret?.message || '查询失败');
    const list = ret.result || [];
    renderAftersalesTable(list);
    renderPager(document.getElementById('asPageInfo'), {
      // 后端没回总数时不要拿本页条数冒充总数（会变成「共 10 条」+翻页按钮全灰），交给未知总数模式
      total: (ret.total != null) ? Number(ret.total) : null,
      hasMore: list.length >= _asPageSize,
      page: _asPage,
      size: _asPageSize,
      setVar: '_asPage',
      sizeVar: '_asPageSize',
      onPage: 'loadAftersalesList(_asPage)'
    });
  } catch (e) {
    console.error(e);
    if (tbody) tbody.innerHTML = `<tr><td colspan="11" class="empty-tip">${esc(e.message)}</td></tr>`;
    toast('售后列表加载失败：' + e.message, 'error');
  }
}

function renderAftersalesTable(list) {
  const tbody = document.getElementById('asTableBody');
  if (!list.length) { tbody.innerHTML = '<tr><td colspan="11" class="empty-tip">暂无售后单据</td></tr>'; return; }
  tbody.innerHTML = list.map(t => {
    const type = AS_TYPE_MAP[t.aftersale_type] || { label: t.aftersale_type || '未知', cls: '' };
    const st = AS_STATUS_MAP[t.status] || { label: t.status, cls: '' };
    const refund = Number(t.refund_amount || 0).toFixed(2);
    const diff = Number(t.net_amount || 0).toFixed(2);
    const diffHtml = Number(t.net_amount || 0) > 0 ? `<span class="diff-plus">+¥${diff}</span>`
      : Number(t.net_amount || 0) < 0 ? `<span class="diff-minus">-¥${Math.abs(diff)}</span>` : `<span>¥0.00</span>`;
    const auditBtn = (t.status === 'pending' && canAuditAftersales())
      ? `<button class="btn btn-sm btn-primary" onclick="openAftersalesAudit('${t.id}', 'approved')">通过</button>
         <button class="btn btn-sm btn-danger" onclick="openAftersalesAudit('${t.id}', 'rejected')">驳回</button>`
      : `<button class="btn btn-sm" onclick="openAftersaleDetail(${JSON.stringify(t).replace(/"/g,'&quot;')})">详情</button>`;
    return `<tr data-as-id="${t.id}">
        <td data-label="ID">${t.id}</td><td data-label="类型"><span class="tag ${type.cls}">${type.label}</span></td>
        <td data-label="客户">${esc(t.customer_name || '-')}<div class="muted">${t.customer_phone ? `<a href="javascript:void(0)" onclick="callCustomer('${jsAttr(t.customer_phone)}')" title="点击联系客户" style="color:var(--brand);text-decoration:none;">📞 ${esc(t.customer_phone)}</a>` : ''}</div></td>
        <td data-label="关联订单">${t.source_order_no || '-'}</td><td data-label="商品" class="as-items">-</td>
        <td data-label="退款">¥${refund}</td><td data-label="差价">${diffHtml}</td>
        <td data-label="状态"><span class="status-tag ${st.cls}">${st.label}</span></td>
        <td data-label="提交人">${t.creator_name || '-'}</td><td data-label="时间">${formatTime(t.created_at)}</td><td data-label="操作">${auditBtn}</td></tr>`;
  }).join('');
}

function resetAftersalesFilter() {
  const t = document.getElementById('asTicketType'); if(t) t.value = '';
  const s = document.getElementById('asStatus'); if(s) s.value = '';
  const st = document.getElementById('asStaff'); if(st) st.value = '';
  const search = document.getElementById('asSearch'); if(search) search.value = '';
  const dFrom = document.getElementById('asDateFrom'); if(dFrom) dFrom.value = '';
  const dTo = document.getElementById('asDateTo'); if(dTo) dTo.value = '';
  loadAftersalesList(1);
}
function openAftersalesAudit(ticketId, auditStatus) {
  const actionLabel = auditStatus === 'approved' ? '通过' : '驳回';
  const danger = auditStatus === 'rejected';
  const html = `
    <div class="form-row"><label>审核结论</label><span class="tag ${danger ? 'type-return' : 'type-exchange'}">${actionLabel}</span></div>
    <div class="form-row"><label>审核备注</label><textarea id="asAuditRemark" rows="3" placeholder="请填写审核意见（驳回建议说明原因）"></textarea></div>
    <div class="modal-footer"><button class="btn" onclick="closeSearchModal()">取消</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="asAuditSubmitBtn" onclick="submitAftersalesAudit('${ticketId}', '${auditStatus}')">确认${actionLabel}</button></div>`;
  openSearchModal(`售后审核 - ${actionLabel}`, html, () => {
    const remarkEl = document.getElementById('asAuditRemark'); if (remarkEl) remarkEl.focus();
  });
}
async function submitAftersalesAudit(ticketId, auditStatus) {
  const remark = document.getElementById('asAuditRemark')?.value?.trim() || '';
  if (auditStatus === 'rejected' && !remark) { toast('驳回时必须填写审核原因', 'warning'); return; }
  const btn = document.getElementById('asAuditSubmitBtn');
  if (btn) { btn.disabled = true; btn.textContent = '提交中...'; }
  let actionLabel = auditStatus === 'approved' ? '通过' : '驳回';
  try {
    const ret = await callAfterSalesApi('aftersale_audit', { id: ticketId, pass: auditStatus === 'approved', audit_remark: remark });
    if (!ret?.success) throw new Error(ret?.message || '审核失败');
    toast(`售后单已${actionLabel}`, 'success'); closeSearchModal(); loadAftersalesList(_asPage);
  } catch (e) { console.error('[售后审核]', e); toast('审核失败：' + e.message, 'error'); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '确认' + actionLabel; } }
}
function isAuditable(row){
  const role = me?.role || (typeof getUserRole === 'function' ? getUserRole() : '');
  if(role !== '超级管理员' && role !== '店长') return false;
  return row.status === 'pending';
}

// ================= 新建售后单（订单）模块 =================
function openCreateAftersaleModal(orderId = null, orderNo = null, custId = null, custName = null, custPhone = null) {
  const html = `
    <div class="form-row" style="margin-bottom:16px;background:var(--bg);padding:10px;border-radius:8px;">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0;font-weight:normal;color:var(--text-2);">
        <input type="checkbox" id="chkNoOrder" onchange="toggleNoOrderMode(this)" style="width:16px;height:16px;" ${!orderId && custId ? 'checked' : ''}>
        <span>无关联订单（特殊售后，直接选择客户）</span></label></div>
    
    <!-- 模块一：关联订单 -->
    <div class="form-row" id="asOrderWrap" style="${!orderId && custId ? 'display:none;' : ''}">
      <label>关联订单 <span style="color:red;">*</span></label>
      <div style="position:relative;display:flex;gap:8px;">
        <div style="position:relative;flex:1;">
          <input type="text" id="asOrderNo" value="${orderNo||''}" ${orderNo?'readonly':''} placeholder="输入单号/手机号/姓名搜索..." style="width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid var(--line);border-radius:8px;${orderNo?'background:var(--bg-3);':''}" onkeydown="if(event.key==='Enter') searchOrderForAftersale()" oninput="clearBoundOrder()">
          <div id="asOrderDrop" style="position:absolute;top:100%;left:0;right:0;background:var(--white);border:1px solid #ccc;z-index:9999;display:none;max-height:220px;overflow-y:auto;box-shadow:0 4px 12px rgba(0,0,0,0.1);"></div></div>
        ${!orderNo ? '<button class="btn btn-secondary" onclick="searchOrderForAftersale()">查询</button>' : ''}
      </div>
      <div id="asOrderInfo" style="margin-top:8px;font-size:12px;color:var(--text-3);"></div>
      <input type="hidden" id="bindOrderId" value="${orderId||''}"></div>
      
    <!-- 模块二：直接选择客户 -->
    <div class="form-row" id="asDirectCustWrap" style="${!orderId && custId ? 'display:block;' : 'display:none;'}">
      <label>选择客户 <span style="color:red;">*</span></label>
      <div style="display:flex;gap:8px;align-items:center;">
        <input id="asCustSearchM" type="text" value="${custName ? `${custName} ${custPhone || ''}`.trim() : ''}" readonly placeholder="点右侧按钮，按手机号查客户"
               style="flex:1;width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid var(--line);border-radius:8px;background:#fafafa;">
        <button type="button" onclick="openSearchCustomerModal('aftersale')"
                style="padding:9px 12px;border:1px solid var(--brand);background:#f4f8fe;color:var(--brand);border-radius:8px;font-size:13px;white-space:nowrap;cursor:pointer;">📞 手机号查</button>
      </div>
      <input type="hidden" id="asCustIdM" value="${custId||''}">
      <input type="hidden" id="asCustNameM" value="${custName||''}">
      <input type="hidden" id="asCustPhoneM" value="${custPhone||''}"></div>
      
    <div class="form-row" style="margin-bottom:14px;"><label>售后类型 <span style="color:red;">*</span></label>
      <select id="asTicketTypeModal" onchange="onAsTicketTypeChange(this)" style="width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid var(--line);border-radius:8px;">
        <option value="return">退货（仅退回商品）</option><option value="exchange">换货（退回并拿走新商品）</option></select></div>
        
    <div class="form-row" style="margin-bottom:14px;"><label id="asGoodsLabel">售后退回商品 <span style="color:red;">*</span></label>
      <div id="asGoodsSelectWrap" style="border:1px solid var(--line-3);border-radius:8px;padding:10px 12px;max-height:200px;overflow-y:auto;background:#fafafa;font-size:13px;color:var(--text-6);">${orderId ? '加载中...' : '请先在上方搜索并关联订单'}</div></div>
      
    <div class="form-row" id="asNewGoodsWrap" style="margin-bottom:14px;display:none;border-top:1px dashed var(--line-3);padding-top:14px;">
      <label style="color:var(--brand);">换出的新商品（请手动录入）<span style="color:red;">*</span></label>
      <div id="asExchangeItemsContainer" style="margin-bottom:10px;"></div>
      <button type="button" class="btn-secondary" onclick="addAsExchangeItemRow()" style="font-size:12px;padding:6px 12px;border:1px dashed var(--brand);color:var(--brand);align-self:flex-start;">+ 添加换货商品</button></div>
      
    <div class="form-row" id="refundRow" style="margin-bottom:14px;"><label>退款金额（元）<span style="color:red;">*</span></label>
      <input type="number" id="asRefundAmount" step="0.01" min="0" placeholder="0.00" style="width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid var(--line);border-radius:8px;"></div>
      
    <div class="form-row" id="diffRow" style="margin-bottom:14px;display:none;"><label>差价（换货时，客户需补交的金额）</label>
      <input type="number" id="asDiffAmount" step="0.01" value="0" placeholder="0.00" style="width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid var(--line);border-radius:8px;"></div>
      
    <div class="form-row" style="margin-bottom:14px;"><label>售后原因 <span style="color:red;">*</span></label>
      <textarea id="asReason" rows="3" placeholder="请描述售后原因" style="width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid var(--line);border-radius:8px;resize:vertical;"></textarea></div>
      
    <div class="modal-footer" style="margin-top:22px;display:flex;justify-content:flex-end;gap:10px;padding-top:14px;border-top:1px solid var(--bg-2);">
      <button class="btn" onclick="closeSearchModal()">取消</button>
      <button class="btn btn-primary" id="submitCreateAftersaleBtn" onclick="submitCreateAftersale()">提交售后申请</button></div>`;
      
  openSearchModal('新建售后单', html, async () => {
    document.getElementById('asExchangeItemsContainer').innerHTML = '';
    _asCurrentGoodsList = []; _asExchangeItemIdx = 0;
    document.getElementById('asRefundAmount').value = ''; document.getElementById('asDiffAmount').value = '0';
    document.getElementById('asReason').value = '';
    document.getElementById('asTicketTypeModal').value = 'return'; onAsTicketTypeChange();
    
    // ⭐ 核心：如果是从订单进来的，自动查订单信息并加载商品
    if (orderId) {
      try {
        const { data: order } = await db.from('orders').select('*, customers(name, phone), order_items(*)').eq('id', orderId).maybeSingle();
        if (order) {
          document.getElementById('asOrderInfo').innerHTML = `客户：${esc(order.customers?.name) || '-'}｜电话：${esc(order.customers?.phone) || '-'}｜订单金额：¥${Number(order.total_amount||0).toFixed(2)}`;
          selectOrderForAftersale(order); // 复用我们已有的函数
        }
      } catch(e) { console.error('自动加载订单失败', e); }
    }
  });
}

function toggleNoOrderMode(chk) {
  const isNoOrder = chk.checked;
  document.getElementById('asOrderWrap').style.display = isNoOrder ? 'none' : 'block';
  document.getElementById('asDirectCustWrap').style.display = isNoOrder ? 'block' : 'none';
  if (isNoOrder) {
    document.getElementById('bindOrderId').value = ''; document.getElementById('asOrderNo').value = '';
    document.getElementById('asOrderInfo').innerText = '';
    document.getElementById('asGoodsSelectWrap').innerHTML = '无关联订单，无需选择退回商品明细（直接填退款金额即可）';
    _asCurrentGoodsList = [];
  } else {
    document.getElementById('asCustIdM').value = ''; document.getElementById('asCustNameM').value = '';
    document.getElementById('asCustPhoneM').value = ''; document.getElementById('asCustSearchM').value = '';
  }
}
function onAsTicketTypeChange(sel) {
  const el = sel || document.getElementById('asTicketTypeModal'); if (!el) return;
  const type = el.value;
  if (type === 'exchange') {
    document.getElementById('refundRow').style.display = 'none';
    document.getElementById('diffRow').style.display = 'block';
    document.getElementById('asNewGoodsWrap').style.display = 'flex';
    document.getElementById('asNewGoodsWrap').style.flexDirection = 'column';
    // 换货不退款：把退款额清零，否则切类型后隐藏的输入框还会把旧值提交上去
    const rf = document.getElementById('asRefundAmount'); if (rf) rf.value = '0';
    if (document.getElementById('asExchangeItemsContainer').children.length === 0) addAsExchangeItemRow();
  } else {
    document.getElementById('refundRow').style.display = 'block';
    document.getElementById('diffRow').style.display = 'none';
    document.getElementById('asNewGoodsWrap').style.display = 'none';
  }
  calcExchangeDiff();
}
function addAsExchangeItemRow() {
  const c = document.getElementById('asExchangeItemsContainer'); if (!c) return;
  const idx = _asExchangeItemIdx++;
  const div = document.createElement('div'); div.id = `asItem_${idx}`;
  div.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-bottom:10px;padding:10px;background:#fafafa;border:1px solid #eee;border-radius:8px;';
  div.innerHTML = `
    <div class="fg oi-name-wrap" style="flex:2;min-width:140px;margin:0;position:relative;"><label>商品名称 *</label>
      <div style="display:flex;"><input class="oi-name" placeholder="双击打开选择" style="border-radius:6px 0 0 6px;border-right:none;flex:1;" onclick="this.focus()" ondblclick="renderProductPicker(this)">
      <button type="button" onclick="renderProductPicker(this)" style="padding:0 12px;background:var(--bg-2);border:1px solid var(--line-2);border-radius:0 6px 6px 0;cursor:pointer;color:var(--text-2);font-size:12px;">▼ 选</button></div>
      <div class="product-picker-panel" style="display:none;position:absolute;z-index:9999;top:100%;left:0;background:var(--white);border:1px solid var(--line-2);border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,0.15);width:max(200px,100%);padding:10px;margin-top:4px;"></div></div>
    <div class="fg" style="flex:1.5;min-width:120px;margin:0;"><label>商品牌仔/模号</label><input class="oi-model" value="ZM" placeholder="中央模号 ZM…" onfocus="modelCaretEnd(this)" oninput="autoModeFromModel(this)"></div>
    <div class="fg" style="flex:1;min-width:110px;margin:0;"><label>计价方式</label>
      <select class="oi-mode" onchange="onAsPricingModeChange(this)"><option value="piece">计件</option><option value="weight">计价(按克)</option></select></div>
    <div class="oi-piece-area" style="display:flex;gap:8px;">
      <div class="fg" style="margin:0;"><label>数量</label><input class="oi-qty" type="text" min="1" value="1" style="width:60px;" oninput="calcExchangeDiff()"></div>
      <div class="fg" style="margin:0;"><label>单价(元)</label><input class="oi-price" type="text" min="0" style="width:80px;" oninput="calcExchangeDiff()"></div>
      <div class="fg" style="margin:0;"><label>折扣</label><input class="oi-discount" type="text" min="1" max="10" step="0.1" value="10" style="width:80px;" oninput="calcExchangeDiff()"></div></div>
    <div class="oi-weight-area" style="display:none;gap:8px;flex-wrap:wrap;">
      <div class="fg" style="margin:0;"><label>克重(g) *</label><input class="oi-gram" type="text" min="0" step="0.01" style="width:70px;" oninput="calcExchangeDiff()"></div>
      <div class="fg" style="margin:0;"><label>克单价(元/克) *</label><input class="oi-gprice" type="text" min="0" step="0.01" style="width:100px;" oninput="calcExchangeDiff()"></div>
      <div class="fg" style="margin:0;"><label>每克减(元)</label><input class="oi-gram-discount" type="text" min="0" step="0.01" value="0" style="width:80px;" oninput="calcExchangeDiff()"></div>
      <div class="fg" style="margin:0;"><label>工费(元/件)</label><input class="oi-labor" type="text" min="0" step="0.01" value="0" style="width:90px;" oninput="calcExchangeDiff()"></div></div>
    <div style="flex:1;display:flex;align-items:center;justify-content:flex-end;"><button type="button" class="link-btn danger" onclick="this.closest('[id^=\\'asItem_\\']').remove(); calcExchangeDiff();" style="font-size:18px;padding:0 8px;">×</button></div>`;
  c.appendChild(div);
}
function onAsPricingModeChange(sel) {
  const row = sel.closest('[id^="asItem_"]'); if (!row) return;
  const isW = sel.value === 'weight';
  row.querySelector('.oi-piece-area').style.display = isW ? 'none' : 'flex';
  row.querySelector('.oi-weight-area').style.display = isW ? 'flex' : 'none';
  if (isW) { row.querySelector('.oi-qty').value = ''; row.querySelector('.oi-price').value = ''; }
  else { row.querySelector('.oi-gram').value = ''; row.querySelector('.oi-gprice').value = ''; row.querySelector('.oi-qty').value = 1; }
  calcExchangeDiff();
}
function calcExchangeDiff() {
  let newGoodsTotal = 0;
  document.querySelectorAll('#asExchangeItemsContainer > div[id^="asItem_"]').forEach(row => { newGoodsTotal += _rowSubtotal(row); });
  let returnGoodsTotal = 0;
  document.querySelectorAll('input[name="asGoodsItem"]:checked, .as-goods-chk:checked').forEach(el => {
    returnGoodsTotal += Number(el.dataset.amount) || 0;
  });
  const diffAmount = newGoodsTotal - returnGoodsTotal;
  const diffInput = document.getElementById('asDiffAmount'); if (diffInput) diffInput.value = diffAmount.toFixed(2);
}
async function searchOrderForAftersale() {
  const kw = document.getElementById('asOrderNo')?.value?.trim();
  if (!kw) { toast('请输入单号或手机号', 'warning'); return; }
  const infoWrap = document.getElementById('asOrderInfo'); const drop = document.getElementById('asOrderDrop');
  infoWrap.innerText = '查询中...'; drop.innerHTML = ''; drop.style.display = 'none'; document.getElementById('bindOrderId').value = '';
  try {
    const ret = await callAfterSalesApi('get_order_simple', { keyword: kw });
    const list = ret.list || [];
    if (list.length === 0) { infoWrap.innerText = '未找到相关的已成交订单'; return; }
    if (list.length === 1) { selectOrderForAftersale(list[0]); return; }
    infoWrap.innerText = `找到了 ${list.length} 个订单，请点击选择：`;
    let html = '';
    list.forEach((o, i) => {
      const c = o.customers || {}; const dateStr = new Date(o.created_at).toLocaleDateString();
      html += `<div class="as-order-pick" data-order-idx="${i}" style="padding:10px 12px;cursor:pointer;border-bottom:1px solid var(--line-3);" onmouseover="this.style.background='#f5f5f5'" onmouseout="this.style.background=''">
        <div style="font-weight:600;font-size:13px;">单号：${esc(o.order_no)}<span style="font-weight:normal;color:var(--text-6);margin-left:10px;">${esc(dateStr)}</span></div>
        <div style="font-size:12px;color:var(--text-7);margin-top:4px;">客户：${esc(c.name) || '-'} (${esc(c.phone) || '-'})｜金额：¥${Number(o.total_amount || 0).toFixed(2)}${o.staff_name ? `｜销售：${esc(o.staff_name)}` : ''}</div></div>`;
    });
    drop.innerHTML = html; drop.style.display = 'block';
    // 订单对象放进事件闭包，不再序列化塞进 onclick 属性
    drop.querySelectorAll('[data-order-idx]').forEach(el => {
      el.addEventListener('click', () => selectOrderForAftersale(list[Number(el.dataset.orderIdx)]));
    });
  } catch (e) { console.error(e); infoWrap.innerText = e.message || '搜索失败'; toast('搜索失败：' + e.message, 'error'); }
}
function selectOrderForAftersale(order) {
  const infoWrap = document.getElementById('asOrderInfo'); const goodsWrap = document.getElementById('asGoodsSelectWrap');
  const drop = document.getElementById('asOrderDrop');
  drop.style.display = 'none'; document.getElementById('bindOrderId').value = order.id; document.getElementById('asOrderNo').value = order.order_no;
  const c = order.customers || {};
  infoWrap.innerHTML = `客户：${esc(c.name) || '-'}｜电话：${esc(c.phone) || '-'}｜订单金额：¥${Number(order.total_amount || 0).toFixed(2)}`;
  document.getElementById('asRefundAmount').value = '0'; document.getElementById('asDiffAmount').value = '0';
  document.getElementById('asExchangeItemsContainer').innerHTML = '';
  try {
    const items = order.order_items || []; _asCurrentGoodsList = items;
    const orderTotal = Number(order.total_amount || 0);
    const rawSum = items.reduce((s, it) => s + Number(it.subtotal ?? 0), 0);
    const ratio = rawSum > 0 ? orderTotal / rawSum : 1;
    goodsWrap.innerHTML = items.map((it, i) => {
      const qty = Number(it.quantity ?? 0); const sub = Number(it.subtotal ?? 0); const unit = Number(it.unit_price ?? 0);
      const lineTotal = sub * ratio;
      return `<label style="display:flex;align-items:center;gap:8px;padding:6px 0;cursor:pointer;border-bottom:1px dashed var(--line-4);">
        <input type="checkbox" name="asGoodsItem" class="as-goods-chk" data-idx="${i}" value="${i}" checked data-amount="${lineTotal.toFixed(2)}" style="width:16px;height:16px;flex-shrink:0;" onchange="calcSelectedGoodsAmount()">
        <span style="flex:1;">${esc(it.product_name || '未命名商品')}</span><span style="color:var(--text-6);">× ${qty || 1}</span>
        <span style="margin-left:auto;color:var(--brand);font-weight:600;min-width:70px;text-align:right;">¥${lineTotal.toFixed(2)}</span></label>`;
    }).join('');
  } catch (err) { console.error("查商品明细失败", err); goodsWrap.innerHTML = `<span style="color:var(--danger);">查询商品明细失败</span>`; }
}
function clearBoundOrder() {
  document.getElementById('bindOrderId').value = ''; document.getElementById('asCustIdM').value = '';
  document.getElementById('asCustNameM').value = ''; document.getElementById('asCustPhoneM').value = '';
  document.getElementById('asCustSearchM').value = '';
  document.getElementById('asGoodsSelectWrap').innerHTML = '请先在上方搜索并关联订单'; _asCurrentGoodsList = [];
}
function calcSelectedGoodsAmount() {
  // 统一口径：展示、自动填入、提交都以勾选行的 data-amount（已按订单实付校准的整行金额）为准，
  // 不再用 item_amount × qty 另算一遍，三个地方该是同一个数
  let total = 0;
  document.querySelectorAll('.as-goods-chk:checked').forEach(el => {
    total += Number(el.dataset.amount) || 0;
  });
  const refundInput = document.getElementById('asRefundAmount'); if (refundInput) refundInput.value = total.toFixed(2);
  if(document.getElementById('asTicketTypeModal').value === 'exchange') calcExchangeDiff();
}
async function submitCreateAftersale() {
  const isNoOrder = document.getElementById('chkNoOrder').checked;
  const orderId = document.getElementById('bindOrderId')?.value || ''; const custId = document.getElementById('asCustIdM')?.value || '';
  const ticketType = document.getElementById('asTicketTypeModal')?.value;
  // 换货不退款：退款额只从「退货」场景取，否则切换类型后隐藏的输入框还会把旧值带上去
  const refundAmount = ticketType === 'return' ? (Number(document.getElementById('asRefundAmount')?.value) || 0) : 0;
  const diffAmount = Number(document.getElementById('asDiffAmount')?.value) || 0;
  const reason = document.getElementById('asReason')?.value?.trim();
  const goodsInputs = document.querySelectorAll('.as-goods-chk:checked');
  const returnGoods = [];
  goodsInputs.forEach(el => {
    const g = _asCurrentGoodsList[Number(el.value)];
    if (!g) return;
    const qty = Number(g.quantity || g.qty || 1);
    // 与展示、退款自动填入同一口径：取该行校准后的整行金额，再折算回单价存进明细
    const lineTotal = Number(el.dataset.amount) || 0;
    returnGoods.push({
      product_name: g.product_name || g.goods_name || g.name || '未命名商品',
      quantity: qty,
      item_amount: qty > 0 ? Math.round((lineTotal / qty) * 100) / 100 : lineTotal,
    });
  });
  const exchangeGoods = [];
  if (ticketType === 'exchange') {
    const exchangeResult = collectOrderItemsFromDOM('#asExchangeItemsContainer > div[id^="asItem_"]');
    if (!exchangeResult) return;
    exchangeResult.items.forEach(item => exchangeGoods.push({ product_name: item.product_name, quantity: item.quantity, unit_price: item.unit_price, item_amount: item.subtotal }));
  }
  if (isNoOrder) { if (!custId) { toast('请选择客户', 'warning'); return; } }
  else { if (!orderId) { toast('请关联订单，或者勾选"无关联订单"', 'warning'); return; } if (returnGoods.length === 0) { toast('请至少选择一件退回的商品', 'warning'); return; } }
  if (ticketType === 'return' && refundAmount <= 0) { toast('退款金额必须大于0', 'warning'); return; }
  if (!reason) { toast('请填写售后原因', 'warning'); return; }
  const btn = document.getElementById('submitCreateAftersaleBtn'); if (btn) { btn.disabled = true; btn.textContent = '提交中...'; }
  try {
    const payload = { aftersale_type: ticketType, refund_amount: refundAmount, add_amount: diffAmount, net_amount: diffAmount - refundAmount, remark: reason, return_items: returnGoods, exchange_items: exchangeGoods };
    if (!isNoOrder && orderId) { payload.source_order_id = orderId; payload.source_order_no = document.getElementById('asOrderNo').value; }
    else { payload.customer_id = custId; payload.customer_name = document.getElementById('asCustNameM').value; payload.customer_phone = document.getElementById('asCustPhoneM').value; }
    const ret = await callAfterSalesApi('aftersale_create', payload);
    if (!ret?.success) throw new Error(ret?.message || '创建售后失败');
    toast('售后申请提交成功，等待审核', 'success'); closeSearchModal(); loadAftersalesList(_asPage);
  } catch (e) { console.error('[新建售后]', e); toast('提交失败：' + e.message, 'error'); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '提交售后申请'; } }
}

/* ==================================================================
   模块二：售后工单（接待/维修）—— 列表 / 建单 / 状态流转 / 看板
   ================================================================== */
let _tkPage = 1; let _tkPageSize = 15;

async function loadTicketList(page = 1) {
  _tkPage = page;
  const tbody = document.getElementById('tkTableBody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="9" class="empty-tip">加载中...</td></tr>';
  try {
    const ret = await callAfterSalesApi('ticket_list', {
      page, size: _tkPageSize,
      status: document.getElementById('tkStatus')?.value || undefined,
      ticket_type: document.getElementById('tkType')?.value || undefined,
    });
    if (!ret?.success) throw new Error(ret?.message || '查询失败');
    const data = ret.result || {};
    const list = Array.isArray(data) ? data : (data.list || []);
    const total = Array.isArray(data) ? null : (data.total ?? null); // null = 未知，别再拿本页条数当总数
    renderTicketTable(list);
    renderPager(document.getElementById('tkPageInfo'), {
      total, page: _tkPage, size: _tkPageSize, unit: '条工单',
      hasMore: list.length >= _tkPageSize,
      sizes: [15, 30, 50, 100],
      setVar: '_tkPage', sizeVar: '_tkPageSize',
      onPage: 'loadTicketList(_tkPage)'
    });
  } catch (e) { console.error(e); tbody.innerHTML = `<tr><td colspan="9" class="empty-tip">${esc(e.message)}</td></tr>`; }
}

function renderTicketTable(list) {
  const tbody = document.getElementById('tkTableBody'); if (!tbody) return;
  if (!list.length) { tbody.innerHTML = '<tr><td colspan="9" class="empty-tip">暂无售后工单</td></tr>'; return; }
  tbody.innerHTML = list.map(t => {
    const fee = Number(t.repair_fee || 0);
    const daysWait = t.status === 'ready' && t.finished_at ? Math.floor((Date.now() - new Date(t.finished_at)) / 86400000) : null;
    const warn = daysWait != null && daysWait >= 7 ? ` <span style="color:var(--danger);font-size:11px;">${daysWait}天未取</span>` : '';
    return `<tr data-tk-id="${t.id}">
      <td data-label="工单号">${t.id}</td>
      <td data-label="类型">${esc(t.ticket_type || '其他')}</td>
      <td data-label="客户">${esc(t.customer_name || ('客户#' + t.customer_id))}</td>
      <td data-label="内容" style="max-width:200px;">${esc((t.description||'').slice(0,30))}${(t.description||'').length>30?'...':''}</td>
      <td data-label="费用">${fee > 0 ? '<span style="color:var(--danger);">¥'+fee.toFixed(2)+'</span>' : '免费'}</td>
      <td data-label="状态">${ticketStatusBadge(t.status)}${warn}</td>
      <td data-label="接待人">${esc(t.creator_name || '-')}</td>
      <td data-label="创建/完工"><div>${formatTime(t.created_at)}</div><div class="muted">${t.finished_at?('完工 '+dateStr(t.finished_at)):''}</div></td>
      <td data-label="操作">${renderTicketActions(t)}</td></tr>`;
  }).join('');
}

function renderTicketActions(t) {
  const id = Number(t.id);
  if (t.status === 'pending')
    return `<button class="btn btn-sm" style="background:var(--warn-light);color:var(--white);" onclick="ticketAccept(${id})">接单</button>`;
  if (t.status === 'processing')
    return `<button class="btn btn-sm" style="background:var(--success);color:var(--white);" onclick="ticketFinishModal(${id})">完工</button>
            <button class="btn btn-sm" onclick="ticketCancelModal(${id})">作废</button>`;
  if (t.status === 'ready')
    return `<button class="btn btn-sm" style="background:var(--purple-2);color:var(--white);" onclick="ticketComplete(${id})">已取件</button>`;
  return '<span class="muted">—</span>';
}

async function ticketAccept(ticketId) {
  if (!confirm('确认接单？接单后进入维修中状态')) return;
  try {
    const ret = await callAfterSalesApi('ticket_accept', { ticket_id: ticketId });
    if (!ret?.success) throw new Error(ret?.message || '接单失败');
    toast('已接单', 'success'); loadTicketList(_tkPage);
  } catch (e) { toast(e.message, 'error'); }
}

async function ticketComplete(ticketId) {
  if (!confirm('确认客户已取件？取件后工单闭环')) return;
  try {
    const ret = await callAfterSalesApi('ticket_complete', { ticket_id: ticketId });
    if (!ret?.success) throw new Error(ret?.message || '操作失败');
    toast('工单已闭环', 'success'); loadTicketList(_tkPage);
    if (document.getElementById('ticketBoardBox')?.style.display === 'block') loadTicketBoard();
  } catch (e) { toast(e.message, 'error'); }
}

function ticketFinishModal(ticketId) {
  openFormDrawer({
    title: '✅ 维修完工', submitText: '确认完工', accent: '#1e8e3e',
    onConfirm: async () => {
      const fee = Number(document.getElementById('finFee').value) || 0;
      const note = document.getElementById('finNote').value.trim();
      try {
        const ret = await callAfterSalesApi('ticket_finish', { ticket_id: ticketId, repair_fee: fee, repair_note: note });
        if (!ret?.success) throw new Error(ret?.message || '保存失败');
        closeFormDrawer(); toast('已完工，记得邀约客户取件', 'success'); loadTicketList(_tkPage);
      } catch (e) { toast('保存失败：' + e.message, 'error'); }
    },
    body: `<div style="background:var(--success-bg);color:var(--success);padding:10px;border-radius:8px;margin-bottom:14px;font-size:13px;">完工后系统会自动生成一条「待取件」跟进记录，提醒顾问邀约客户。</div>
      <div class="fg"><label>实际维修费（元）</label><input id="finFee" type="number" min="0" step="0.01" placeholder="免费填 0"></div>
      <div class="fg"><label>维修说明</label><textarea id="finNote" rows="3" placeholder="如：更换了卡扣，抛光处理，已复检"></textarea></div>`
  });
}

function ticketCancelModal(ticketId) {
  openFormDrawer({
    title: '🚫 作废工单', submitText: '确认作废', accent: '#9aa0a6',
    onConfirm: async () => {
      const reason = document.getElementById('cancelReason').value.trim();
      try {
        const ret = await callAfterSalesApi('ticket_cancel', { ticket_id: ticketId, reason });
        if (!ret?.success) throw new Error(ret?.message || '作废失败');
        closeFormDrawer(); toast('工单已作废', 'success'); loadTicketList(_tkPage);
      } catch (e) { toast('操作失败：' + e.message, 'error'); }
    },
    body: `<div class="fg"><label>作废原因</label><textarea id="cancelReason" rows="3" placeholder="如：客户取消维修"></textarea></div>`
  });
}

// ---------- 维修看板（店长视角）----------
let _ticketBoardCache = null;
async function loadTicketBoard() {
  const box = document.getElementById('ticketBoardBox'); if (!box) return;
  box.innerHTML = '<div class="empty-tip" style="padding:20px;text-align:center;color:var(--text-6);">看板加载中...</div>';
  try {
    const ret = await callAfterSalesApi('ticket_board');
    if (!ret?.success) throw new Error(ret?.message || '加载失败');
    _ticketBoardCache = ret.result; renderTicketBoard(ret.result);
  } catch (e) { box.innerHTML = `<div style="padding:20px;text-align:center;color:var(--danger);">加载失败：${esc(e.message)}</div>`; }
}

function renderTicketBoard(data) {
  const box = document.getElementById('ticketBoardBox'); if (!box) return;
  const { board, overdue, summary } = data;
  const col = (title, list, color, bg) => `
    <div style="flex:1;min-width:220px;background:${bg};border-radius:10px;padding:12px;">
      <div style="font-weight:700;color:${color};margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;">
        <span>${title}</span><span style="background:${color};color:var(--white);border-radius:10px;padding:1px 8px;font-size:12px;">${list.length}</span></div>
      <div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto;">
        ${list.length ? list.map(t => boardCard(t)).join('') : '<div style="color:#aaa;font-size:12px;text-align:center;padding:20px 0;">暂无</div>'}</div></div>`;
  box.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:16px;">
      ${statCard('在修工单', summary.total_open, '#1a73e8')}
      ${statCard('待取件', summary.ready_count, '#8b5cf6')}
      ${statCard('超期未取', summary.overdue_count, summary.overdue_count > 0 ? '#d93025' : '#5f6368')}
      ${statCard('超期货值', '¥' + Number(summary.overdue_fee).toFixed(0), '#e37400')}
      ${statCard('平均维修', summary.avg_repair_days + '天', '#1e8e3e')}
    </div>
    ${overdue.length ? `
      <div style="background:var(--danger-bg-2);border:1px solid #f5c6c2;border-radius:10px;padding:12px;margin-bottom:16px;">
        <div style="font-weight:700;color:var(--danger);margin-bottom:8px;">🔔 超期未取件提醒（${overdue.length} 件）</div>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:180px;overflow-y:auto;">
          ${overdue.map(t => `<div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;background:var(--white);padding:8px 10px;border-radius:6px;">
            <span><b>${esc(t.customer_name)}</b> · ${esc(t.ticket_type)} · 已 ${t.days_waiting} 天</span>
            <span style="display:flex;gap:6px;"><button class="link-btn blue" style="font-size:11px;" onclick="openProfile('${t.customer_id}')">画像</button></span></div>`).join('')}
        </div></div>` : ''}
    <div style="display:flex;gap:12px;flex-wrap:wrap;">
      ${col('🟡 待接单', board.pending, '#f9ab00', '#fff8e1')}
      ${col('🔵 维修中', board.processing, '#1a73e8', '#f4f8fe')}
      ${col('🟣 待取件', board.ready, '#8b5cf6', '#f5f0ff')}
    </div>`;
}
function statCard(label, value, color) {
  return `<div style="background:var(--white);border-radius:10px;padding:12px;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,.06);">
    <div style="font-size:12px;color:var(--text-5);">${label}</div><div style="font-size:22px;font-weight:700;color:${color};">${value}</div></div>`;
}
function boardCard(t) {
  const warn = t.days_waiting != null && t.days_waiting >= 7
    ? `<div style="font-size:11px;color:var(--danger);font-weight:600;margin-top:2px;">⚠️ 已等待 ${t.days_waiting} 天</div>` : '';
  const fee = Number(t.repair_fee) > 0 ? `<div style="font-size:12px;color:var(--danger);font-weight:600;">维修费 ¥${Number(t.repair_fee).toFixed(2)}</div>` : '';
  let actions = '';
  if (t.status === 'pending') actions = `<button class="link-btn" style="font-size:11px;color:var(--warn-light);border:1px solid var(--warn-light);padding:2px 8px;border-radius:10px;" onclick="ticketAccept(${Number(t.id)})">接单</button>`;
  else if (t.status === 'processing') actions = `<button class="link-btn" style="font-size:11px;color:var(--success);border:1px solid var(--success);padding:2px 8px;border-radius:10px;" onclick="ticketFinishModal(${Number(t.id)})">完工</button>`;
  else if (t.status === 'ready') actions = `<button class="link-btn" style="font-size:11px;color:var(--purple-2);border:1px solid var(--purple-2);padding:2px 8px;border-radius:10px;" onclick="ticketComplete(${Number(t.id)})">已取件</button>`;
  return `<div style="background:var(--white);border-radius:8px;padding:10px;box-shadow:0 1px 3px rgba(0,0,0,.06);">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;"><b style="font-size:13px;">${esc(t.customer_name)}</b><span style="font-size:11px;color:var(--text-5);">${dateStr(t.created_at)}</span></div>
    <div style="font-size:12px;color:var(--text-9);margin-bottom:4px;">${esc(t.ticket_type)} · ${esc((t.description||'').slice(0,30))}${(t.description||'').length>30?'...':''}</div>
    ${fee}${warn}<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">${actions}</div></div>`;
}
/** 一键联系客户：手机端拨号，电脑端复制号码（行为与画像页手机号一致） */
function callCustomer(phone) {
  if (!phone) { toast('无联系电话', 'warning'); return; }
  phoneTap(phone);
}

// ---------- 建单（360 画像入口调用此函数）----------
function openAddTicket(custId, presetOrderId = '', presetOrderNo = '', preset = null) {
  const isTemp = !custId;
  const cust = isTemp ? {} : (preset || _profileCust || {});
  const custName = isTemp ? '临时客户' : (cust[S.cName] || cust.name || '客户');
  
  // 暂存查到的老客户 ID
  window._tempTicketCustId = custId ? Number(custId) : null;

  openFormDrawer({
    title: isTemp ? '🛠️ 新建售后工单（临时客户）' : '🛠️ 新建售后工单',
    submitText: '提交工单',
    accent: '#f97316',
    onConfirm: async () => {
      const type = document.getElementById('ticketType').value;
      const desc = document.getElementById('ticketDesc').value.trim();
      const fee = Number(document.getElementById('ticketFee')?.value) || 0;
      const phoneEl = document.getElementById('ticketPhone');
      const phone = phoneEl ? phoneEl.value.trim() : '';
      const nameEl = document.getElementById('ticketName');
      const name = nameEl ? nameEl.value.trim() : '';
      const orderNo = document.getElementById('ticketOrderNo')?.value.trim();

      // 统一正则
      if (isTemp && !/^1[3-9]\d{9}$/.test(phone)) {
        toast('请填写正确的11位手机号', 'error');
        if (phoneEl) phoneEl.focus();
        return;
      }
      if (!desc) { toast('请填写服务内容', 'error'); return; }

      const btn = document.querySelector('#formDrawer .btn-save');
      if (btn) { btn.disabled = true; btn.textContent = '提交中...'; }

      try {
        const finalCustId = window._tempTicketCustId;
        
        const ret = await callAfterSalesApi('ticket_create', {
          customer_id: finalCustId || null,
          temp_phone: (isTemp && !finalCustId) ? phone : null,
          temp_name: (isTemp && !finalCustId) ? name : null,
          ticket_type: type,
          description: desc,
          repair_fee: fee,
          // 如果用户手动输入了订单号，也传给后端
          source_order_no: orderNo || presetOrderNo || null,
          source_order_id: presetOrderId ? Number(presetOrderId) : null,
        });
        if (!ret?.success) throw new Error(ret?.message || '创建工单失败');

        closeFormDrawer();
        const isInstant = TICKET_TYPE_OPTIONS.find(t => t.v === type)?.instant;
        toast(isInstant ? '已记录，工单自动完成' : '工单已创建，等待接单', 'success');
        
        if (finalCustId) openProfile(finalCustId);
        else if (typeof loadTicketList === 'function') loadTicketList();
        
      } catch (e) {
        toast('保存失败：' + e.message, 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '提交工单'; }
      }
    },
    body: `
      ${isTemp ? `
      <div style="background:#fff3e0;color:#e65100;padding:10px;border-radius:8px;margin-bottom:14px;font-size:13px;line-height:1.6;">
        💡 临时客户模式：填写手机号即可建单，系统会自动关联已有档案或创建新客户。
      </div>
      <div class="fg-row">
        <div class="fg"><label>客户姓名</label><input id="ticketName" placeholder="选填，如：王女士"></div>
        <div class="fg">
          <label>手机号 *</label>
          <input id="ticketPhone" type="tel" inputmode="search" enterkeyhint="search" maxlength="11" placeholder="必填，11位手机号" 
                 oninput="this.value=this.value.replace(/\\D/g,'').slice(0,11)" 
                 onkeydown="if(event.key==='Enter'){event.preventDefault(); lookupTempCustomer(this.value);}" 
                 onblur="lookupTempCustomer(this.value)">
          <div id="ticketPhoneHint" style="font-size:12px;margin-top:4px;min-height:16px;color:var(--text-5);"></div>
        </div>
      </div>` : ''}
      <div class="fg">
        <label>服务类型 *</label>
        <select id="ticketType" onchange="onTicketTypeChange()">
          ${TICKET_TYPE_OPTIONS.map(t => `<option value="${t.v}">${t.v}${t.instant ? '' : '（走维修流程）'}</option>`).join('')}
        </select>
      </div>
            <div class="fg">
        <label>关联订单 ${presetOrderNo ? `<span style="color:var(--brand);font-size:12px;">（已锁定：${esc(presetOrderNo)}）</span>` : '<span style="color:var(--text-5);font-size:12px;">（选填）</span>'}</label>
        <input id="ticketOrderNo" value="${esc(presetOrderNo)}" ${presetOrderNo ? 'readonly' : ''} 
               placeholder="${presetOrderNo ? '' : '输入单号后按回车或移开光标查询'}"
               inputmode="${presetOrderNo ? 'text' : 'search'}" 
               enterkeyhint="${presetOrderNo ? 'done' : 'search'}"
               ${presetOrderNo ? '' : `onblur="autoLinkOrder(this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault(); this.blur(); autoLinkOrder(this.value);}"`}
               style="${presetOrderNo ? 'background:#f9f9f9;color:var(--text-7);' : ''}">
        <div id="ticketOrderHint" style="font-size:12px;margin-top:4px;min-height:16px;color:var(--text-5);"></div>
      </div>
      <div class="fg" id="ticketFeeWrap" style="display:none;">
        <label>预估维修费（元）</label>
        <input id="ticketFee" type="number" min="0" step="0.01" placeholder="免费维修填 0 或留空">
      </div>
      <div class="fg">
        <label>详细说明 *</label>
        <textarea id="ticketDesc" rows="3" placeholder="例如：清洗了古法金手镯，补了2颗小碎钻，客户很满意..."></textarea>
      </div>
    `
  });
  onTicketTypeChange();
}
// ---------- 手机号 -> 已有客户 自动回填（临时客户建单体验层）----------
async function lookupTempCustomer(phone) {
  if (!/^1[3-9]\d{9}$/.test(phone)) return;

  const nameEl = document.getElementById('ticketName');
  const hintEl = document.getElementById('ticketPhoneHint');
  if (!nameEl || !hintEl) return;

  hintEl.textContent = '查询中...';
  hintEl.style.color = '#999';

  try {
    const ret = await callEdgeFn('search_customer_by_phone', { phone });
    const cust = ret && ret.data;

    if (cust) {
      // 关键：记录查到的老客户 ID，提交时直接绑定，不再走临时建客户
      window._tempTicketCustId = cust.id;
      nameEl.value = cust.name || '';
      const isTemp = cust.source === '售后临时';
      const owner = cust.owner_name ? ' · 归属：' + esc(cust.owner_name) : '';
      hintEl.innerHTML = '✅ 已关联老客户：<b>' + esc(cust.name || '') + '</b>' + (isTemp ? '（售后临时）' : '') + owner;
      hintEl.style.color = '#1e8e3e';
    } else {
      window._tempTicketCustId = null;
      nameEl.value = '';
      hintEl.textContent = '新客户，可填写姓名（选填）';
      hintEl.style.color = '#999';
    }
  } catch (e) {
    console.error('[lookupTempCustomer]', e);
    hintEl.textContent = '查询失败，可手动填写姓名';
    hintEl.style.color = '#999';
  }
}

async function autoLinkOrder(kw) {
  kw = (kw || '').trim();
  if (!kw || kw.length < 3) return;
  
  const hintEl = document.getElementById('ticketOrderHint');
  if (hintEl) { hintEl.textContent = '查询中...'; hintEl.style.color = '#999'; }

  try {
    let orders = [];
    
    // 1. 先按订单号精确查
    let { data: exactOrders } = await db.from('orders').select('id, order_no, customer_id, total_amount').eq('order_no', kw).eq('is_deleted', false).limit(1);
    
    if (exactOrders && exactOrders.length > 0) {
      orders = exactOrders;
    } else {
      // 2. 如果不是精确单号，可能输入的是手机号或姓名，去客户表找
      let qCust = db.from(S.cust).select('id').eq('is_deleted', false);
      if (/^1[3-9]\d{9}$/.test(kw)) {
        qCust = qCust.eq(S.cPhone, kw);
      } else {
        qCust = qCust.ilike(S.cName, `%${kw}%`);
      }
      const { data: custs } = await qCust.limit(5);
      const cids = (custs || []).map(c => c.id);
      
      if (cids.length > 0) {
        const { data: ords } = await db.from('orders')
          .select('id, order_no, customer_id, total_amount')
          .in('customer_id', cids)
          .eq('is_deleted', false)
          .order('created_at', { ascending: false })
          .limit(1);
        orders = ords || [];
      }
    }

    if (orders.length > 0) {
      const order = orders[0];
      let cust = null;
      
      // 取客户详细信息
      if (order.customer_id) {
        const { data: c } = await db.from(S.cust).select('id, name, phone').eq('id', order.customer_id).maybeSingle();
        cust = c;
      }
      
      // 自动填入表单
      const phoneEl = document.getElementById('ticketPhone');
      const nameEl = document.getElementById('ticketName');
      if (phoneEl && cust?.phone) phoneEl.value = cust.phone;
      if (nameEl && cust?.name) nameEl.value = cust.name;
      
      // 记录全局客户 ID
      if (cust?.id) window._tempTicketCustId = cust.id;

      if (hintEl) { 
        hintEl.innerHTML = `✅ 已自动关联订单：<b>${esc(order.order_no)}</b>（客户：${esc(cust?.name || '未知')}）`; 
        hintEl.style.color = '#1e8e3e'; 
      }
    } else {
      if (hintEl) { hintEl.textContent = '未找到相关订单，可直接建单'; hintEl.style.color = '#d93025'; }
    }
  } catch(e) { 
    console.error('自动关联订单失败:', e);
    if (hintEl) { hintEl.textContent = '查询失败：' + e.message; hintEl.style.color = '#d93025'; }
  }
}

function onTicketTypeChange() {
  const type = document.getElementById('ticketType')?.value;
  const wrap = document.getElementById('ticketFeeWrap');
  const instant = TICKET_TYPE_OPTIONS.find(t => t.v === type)?.instant;
  if (wrap) wrap.style.display = instant ? 'none' : 'block';
}


// ==========================================
// 驾驶舱：售后工单汇总卡片（复用 ticket_board 的 summary，零新增后端）
// ==========================================
let _dashTicketLastTs = 0;
async function loadTicketCardsIntoDash(force) {
  const box = document.getElementById('dashTicketRow');
  if (!box) return;                 // 非驾驶舱页直接跳过
  const now = Date.now();
  if (!force && now - _dashTicketLastTs < 30000) return;  // 30s 节流
  _dashTicketLastTs = now;
  try {
    const ret = await callAfterSalesApi('ticket_board');
    if (!ret?.success) throw new Error(ret?.message || '加载失败');
    const s = (ret.result && ret.result.summary) || {};
    const card = (label, value, color) =>
      '<div class="kpi-card" style="cursor:pointer;" onclick="gotoTicketTab()">' +
        '<div class="kpi-title">' + label + '</div>' +
        '<div class="kpi-value" style="color:' + color + ';font-size:26px;">' + value + '</div>' +
        '<div class="kpi-sub">点击进维修看板</div></div>';
    box.innerHTML =
      card('在修工单', (s.total_open ?? 0), '#1a73e8') +
      card('待取件', (s.ready_count ?? 0), '#8b5cf6') +
      card('超期未取', (s.overdue_count ?? 0), (s.overdue_count > 0 ? '#d93025' : '#5f6368')) +
      card('待收维修费', '¥' + Number(s.overdue_fee || 0).toFixed(0), '#e37400');
  } catch (e) {
    box.innerHTML = '';
    console.error('[驾驶舱工单卡片]', e);
  }
}

// 从驾驶舱卡片跳到售后工单 Tab
function gotoTicketTab() {
  if (typeof switchPage === 'function') switchPage('aftersales');
  setTimeout(() => { if (typeof switchAfterSalesTab === 'function') switchAfterSalesTab('ticket'); }, 80);
}

// ==========================================
// 自动接线：切到售后页时渲染双 Tab；切回驾驶舱时刷新工单卡片
// （不依赖在 app-boot 里手工改 switchPage；仅首次包装一次）
// ==========================================
(function hookSwitchPageForAfterSales() {
  if (typeof switchPage === 'function' && !window.__asDashHooked) {
    window.__asDashHooked = true;
    const _origSwitchPage = window.switchPage;
    window.switchPage = function (page, el) {
      const r = _origSwitchPage.apply(this, arguments);
      try {
        if (page === 'aftersales' && typeof renderAfterSalesPage === 'function') renderAfterSalesPage();
        if (page === 'cockpit') loadTicketCardsIntoDash(true);
      } catch (e) { console.error('[售后接线]', e); }
      return r;
    };
  }
})();