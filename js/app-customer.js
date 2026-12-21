// ==========================================
// app-customer.js - 客户管理、360画像、公海池
// ==========================================
let _custPage = 1, _custPageSize = (window.CONFIG?.RULES?.PAGE_SIZE) || 10, _custTotalCount = 0, _custLoading = false;
let _custFilterSig = '', _custClampRetry = false, _custRerun = false;
let _custSelectAllMode = false, _custBatchCtx = null; // 跨页全选：勾的是「当前筛选」，不是 DOM 里的行
let _custGroup = 'all', _drillCustIds = null, _prefillCustInfo = null;
let _profileCust = null, _profileVisits = [], _profileOrders = [], _profileOrderItems = [], _profileSops = [], _profileTickets = [], _profileFromCloud = false, _tempVisitCust = null, _profileAftersales = [];
let _supplementDays = 30, _supplementEligible = false; // 非归属销售补充资料：窗口天数 / 当前画像是否可补充
let _autoTransferN = 3, _autoTransferWindow = 90; // 连续接待转归属：连续次数 / 时间窗（仅用于画像提示）

const CUST_GROUPS = { new: ['潜客期','新客期','成长期'], old: ['成熟期'], dev: [] };

/* 客户搜索是否包含「微信号/微信备注名」两列。
   迁移 db/customer_wechat_20261218.sql 还没跑时列不存在，查询会 400，
   这里记一个开关，出错后关掉重查一次，不让列表整体挂掉。 */
let _custWechatColsOk = true;
/* 客户表 updated_at 字段是否已就绪（迁移 db/customer_recent_update_20261221.sql）。
   未执行迁移时「最近更新」按钮会提示并自动退回「全部客户」，不影响原列表。 */
let _custUpdatedColOk = true;
const CUST_RECENT_DAYS = 7;

// 统一的客户筛选条件：列表查询、跨页全选、批量修改共用同一份，避免三处口径漂移
function applyCustFilters(q, ctx){
  const c = ctx || {};
  const kw  = c.kw  !== undefined ? c.kw  : ((document.getElementById('custSearch') || {}).value || '').trim();
  const lc  = c.lc  !== undefined ? c.lc  : ((document.getElementById('custLC') || {}).value || '');
  const rfm = c.rfm !== undefined ? c.rfm : ((document.getElementById('custRFM') || {}).value || '');
  const src = c.src !== undefined ? c.src : ((document.getElementById('custSource') || {}).value || '');
  const owner = c.owner !== undefined ? c.owner : getStaffFilterValue('custStaff');
  const group = c.group !== undefined ? c.group : _custGroup;
  const drilling = c.drilling !== undefined ? c.drilling : !!_drillCustIds;

  q = q.eq('is_deleted', false);
  if (isSales()) {
    const isPhoneKw = /^1\d{10}$/.test(kw);
    if (!isPhoneKw) q = q.eq(S.cOwner, me.id);
  } else if (owner) {
    // 管理岗按销售顾问筛选：只看这位顾问名下的客户
    q = q.eq(S.cOwner, owner);
  }
  if (!drilling) {
    if (lc) q = q.eq(S.cLC, lc);
    if (rfm) q = q.eq(S.cRFM, rfm);
    if (src && src !== '未填写') q = q.eq('source', src);
    if (group === 'new') q = q.in(S.cLC, ['潜客期','新客期','成长期']);
    else if (group === 'old') q = q.in(S.cLC, ['成熟期']);
    else if (group === 'dev') q = q.is('last_visit_staff_id', null).or('order_count.is.null,order_count.eq.0');
    else if (group === 'recent' && _custUpdatedColOk) {
      // 最近 N 天内有更新（新建/编辑/跟进/转移等都会刷新 customers.updated_at）
      q = q.gte('updated_at', new Date(Date.now() - CUST_RECENT_DAYS * 86400000).toISOString());
    }
  }
  if (kw) {
    const safe = kw.replace(/[(),.!*%]/g, '');
    if (safe) {
      // 微信号/昵称、微信备注名也参与搜索（迁移没跑时列不存在，_custWechatColsOk 会自动降级）
      const wxCols = _custWechatColsOk ? `,wechat_id.ilike.%${safe}%,wechat_remark.ilike.%${safe}%` : '';
      q = q.or(`${S.cName}.ilike.%${safe}%,${S.cPhone}.eq.${safe},member_card_no.ilike.%${safe}%${wxCols}`);
    }
  }
  return q;
}

// 精确计数：与列表数据查询共用 applyCustFilters，保证「看到几条」与「共几条」永远同一口径。
// 这个环境的 PostgREST 经 /api/proxy 转发时，HEAD 请求经常不回 Content-Range（count 为 null），
// 所以这里做三层兜底，能拿到真实数字就一定要拿到：
//   ① HEAD 精确计数（最快）→ ② GET + count:exact 只取 1 行（Content-Range 更稳）→ ③ 逐页数 id 行数（最稳）
// 只有三层全失败才返回 null，此时分页进「总数未知」模式，而不是把本页条数当总数。
async function countCustRows(ctx, ids){
  const mk = (head) => {
    let q = db.from(S.cust).select('id', { count: 'exact', head: !!head });
    q = applyCustFilters(q, ctx || {});
    if (ids && ids.length) q = q.in('id', ids);
    return q;
  };

  const h = await mk(true);
  if (!h.error && h.count != null) return h.count;
  if (h.error) warn('[客户计数] HEAD 计数失败，改走 GET 计数：', h.error.message);

  const g = await mk(false).limit(1);
  if (!g.error && g.count != null) return g.count;
  if (g.error) warn('[客户计数] GET 计数失败，改走逐页数行数：', g.error.message);

  try {
    const PAGE = 1000;
    let n = 0;
    for (let p = 0; p < 30; p++){
      const r = await mk(false).range(p * PAGE, p * PAGE + PAGE - 1);
      if (r.error) throw r.error;
      const got = (r.data || []).length;
      n += got;
      if (got < PAGE) break;
    }
    warn('[客户计数] 前两种计数不可用，已改用逐页数行数，结果 =', n);
    return n;
  } catch (e) {
    warn('[客户计数] 逐页计数也失败，本轮总数标记为未知：', e.message);
    return null;
  }
}

// ================== 1. 客户列表 ==================
const _CUST_GROUP_IDX = { all: 0, recent: 1, new: 2, old: 3, dev: 4 };
function _activateCustGroupBtn(g, btn){
  const btns = document.querySelectorAll('#custQuickGroup button');
  btns.forEach(b => { b.style.background = '#fff'; b.style.color = '#555'; b.style.borderColor = '#e0e0e0'; b.style.fontWeight = 'normal'; });
  const hit = btn || btns[_CUST_GROUP_IDX[g] || 0];
  if (hit) { hit.style.background = '#e8f0fe'; hit.style.color = '#1a73e8'; hit.style.borderColor = '#1a73e8'; hit.style.fontWeight = '600'; }
}
function setCustGroup(g, btn){
  if (g === 'recent' && !_custUpdatedColOk) {
    toast('客户表还没有 updated_at 字段，请先在 Supabase 执行 db/customer_recent_update_20261221.sql', 'warning');
    g = 'all';
  }
  _custGroup = g; clearDrillFilter();
  _activateCustGroupBtn(g, g === 'recent' ? btn : null);
  loadCustomers();
}

async function loadCustomers(){
  // 正在加载时又来一次（连按回车 / 边打字边触发）：记下来，等这次结束立刻用最新条件重跑，
  // 不要直接丢弃，否则列表会停在上一个关键词的结果上。
  if (_custLoading) { _custRerun = true; return; }
  _custLoading = true;
  if (typeof loadTransferRequests === 'function') loadTransferRequests();
  const _finish = () => { _custLoading = false; if (_custRerun) { _custRerun = false; loadCustomers(); } };
  const kw = (document.getElementById('custSearch')?.value||'').trim();
  const lc = (document.getElementById('custLC') || {}).value || '';
  const rfm = (document.getElementById('custRFM') || {}).value || '';
  const src = (document.getElementById('custSource') || {}).value || '';
  // 管理岗可按销售顾问筛选（销售固定看本人）
  await fillStaffFilterOptions('custStaff', '全部顾问（全店）');
  const ownerSel = getStaffFilterValue('custStaff');

  // 筛选条件一变就回第 1 页。
  // 否则停在第 3 页再切「新客/老客/RFM/渠道/下钻」，range(20,29) 会撞 PostgREST 416，
  // 或者落在一个只有 1 页的集合上，列表就变成「加载失败 / 暂无数据」。
  const _sig = [kw, lc, rfm, src, ownerSel, _custGroup, _drillCustIds ? `d${_drillCustIds.size}` : ''].join('|');
  if (_sig !== _custFilterSig) {
    _custFilterSig = _sig; _custPage = 1;
    clearCustSelectAll(); // 条件变了，跨页全选的勾选范围也要作废，避免误改别的客户
  }

  const from = (_custPage - 1) * _custPageSize, to = from + _custPageSize - 1;

  // 迁移未执行时不再向不存在的 updated_at 发请求，自动退回「全部客户」
  if (_custGroup === 'recent' && !_custUpdatedColOk) { _custGroup = 'all'; _activateCustGroupBtn('all'); }

  // 过滤条件（与跨页全选、批量修改共用 applyCustFilters）
  const _ctx = { kw, lc, rfm, src, owner: ownerSel, group: _custGroup, drilling: !!_drillCustIds };
  const buildFilters = (q) => applyCustFilters(q, _ctx);
  const _custSortCol = (_custGroup === 'recent' && _custUpdatedColOk) ? 'updated_at' : S.cCreated;

  try {
    // 下钻：直接按 id 集合查库，而不是在当前分页的 10 条里过滤。
    // 大集合（2000+ 人）不传 id，改由 _custGroup 走服务端条件筛选。
    const _drillIds = _drillCustIds ? [..._drillCustIds].filter(v => v != null && v !== '') : null;
    const _drillOn = !!(_drillIds && _drillIds.length);

    // 大集合下钻（如 BI 漏斗「全量客户」2000+ 人）：所有 id 拼进 .in() 会超出请求 URL 上限，
    // 改成分批取回后在前端排序分页，效果与直接按 id 查库一致。
    if (_drillOn && _drillIds.length > 800) {
      const _all = [];
      for (let i = 0; i < _drillIds.length; i += 200) {
        let dq = db.from(S.cust).select('*');
        dq = buildFilters(dq);
        dq = dq.in('id', _drillIds.slice(i, i + 200));
        const { data: dData, error: dErr } = await dq;
        if (dErr) throw dErr;
        _all.push(...(dData || []));
      }
      _all.sort((a, b) => new Date(b[_custSortCol] || 0) - new Date(a[_custSortCol] || 0));
      _custTotalCount = _all.length;
      _custRows = _all.slice(from, to);
      // 页码越界（例如下钻集合比上一页小）时回收最后一页
      if (!_custRows.length && _all.length && from > 0) {
        _custPage = Math.max(1, Math.ceil(_all.length / _custPageSize));
        const _f2 = (_custPage - 1) * _custPageSize;
        _custRows = _all.slice(_f2, _f2 + _custPageSize);
      }
      window._customers = _custRows;
      renderCustomers();
      _finish();
      return;
    }

    // 1. 获取当前页数据（去掉 count: 'exact'）
    let dataQuery = db.from(S.cust).select('*');
    dataQuery = buildFilters(dataQuery);
    if (_drillOn) dataQuery = dataQuery.in('id', _drillIds);
    const { data, error } = await dataQuery.order(_custSortCol, { ascending: false }).range(from, to);
    if(error) {
      // 微信两列还没加（迁移未执行）时，关掉那两个搜索条件重查一次
      if (_custWechatColsOk && /wechat_(id|remark)/i.test(error.message || '')) {
        _custWechatColsOk = false;
        return loadCustomers();
      }
      // 客户 updated_at 还没加（迁移未执行）时提示执行 SQL，并退回全部客户重查
      if (_custGroup === 'recent' && _custUpdatedColOk && /updated_at/i.test(error.message || '')) {
        _custUpdatedColOk = false;
        _custGroup = 'all';
        _activateCustGroupBtn('all');
        toast('客户表还没有 updated_at 字段，请先在 Supabase 执行 db/customer_recent_update_20261221.sql', 'warning');
        _custRerun = true;
        _finish();
        return;
      }
      throw error;
    }
    
    _custRows = data || [];
    window._customers = _custRows; 

    if (_drillOn) {
      // 下钻的总数 = id 集合与当前筛选的交集，不能直接拿集合大小当总数
      // （集合里可能混着已删除 / 不属于自己的客户，那样会「总数 30、实际 10 条、翻页全空」）
      _custTotalCount = await countCustRows(_ctx, _drillIds);
    } else {
      // 其余情况一律用「与数据查询完全相同的筛选条件」做精确计数（head count，只回头部计数）
      _custTotalCount = await countCustRows(_ctx, null);
    }

    // 页码超出实际总页数（删客户/收窄筛选后）：拉回最后一页重取，别留一张空表
    // 总数未知（计数失败）时也要回收，否则停在 2 页以上就是一个空表且看不到原因
    if (!_custRows.length && _custPage > 1 && !_custClampRetry && (_custTotalCount == null || _custTotalCount > 0)) {
      _custClampRetry = true;
      _custPage = _custTotalCount > 0 ? Math.max(1, Math.ceil(_custTotalCount / _custPageSize)) : 1;
      _custRerun = true;
      _finish();
      setTimeout(() => { _custClampRetry = false; }, 1200);
      return;
    }

    renderCustomers(); // 正常渲染页码
    _finish();

  } catch (error) {
    // 416：页码越界，直接回第 1 页重取（PostgREST 对越界 range 会报错而不是返回空）
    if (/range not satisfiable|416|PGRST103/i.test(`${error?.message || ''} ${error?.code || ''}`) && _custPage > 1) {
      _custPage = 1; _custRerun = true; _finish(); return;
    }
    toast('加载失败：'+error.message, 'error'); 
    _finish();
  }
}

// 客户搜索：输入即搜（300ms 防抖），回车立刻搜。原来只能按回车，2000+ 客户时体验很差。
// 注意：名字不能叫 debounceCustSearch —— app-order-detail.js 里有 window.debounceCustSearch 给开单页
// 的客户下拉用，顶层 const 会把它遮蔽掉，开单页搜客户就会失效。
const debounceCustListSearch = debounce(() => {
  if (_drillCustIds) clearDrillFilter();
  loadCustomers();
}, 300);
function custSearchKeydown(e){
  if (e.key !== 'Enter') return;
  e.preventDefault();
  clearDrillFilter(); loadCustomers();
}

function drillToCustomers({ lc = '', rfm = '', source = '', ids = null, label = '', group = '' } = {}){

  // group 用于「无法用 id 列表表达」的大集合下钻（如待开发 2000+ 人）：
  // 2000 多个 id 拼进 .in() 会让 URL 超过 80KB 直接被拒，改走服务端条件筛选。
  _drillCustIds = ids ? new Set(ids.map(String)) : null;
  _custGroup = group || 'all';
  document.getElementById('custLC').value = lc || ''; document.getElementById('custRFM').value = rfm || '';
  const srcEl = document.getElementById('custSource'); if(srcEl) srcEl.value = source || '';
  document.getElementById('custSearch').value = '';
  const _groupIdx = _CUST_GROUP_IDX;
  const _btns = document.querySelectorAll('#custQuickGroup button');
  const _hit = _btns[_groupIdx[group || 'all'] || 0];
  _activateCustGroupBtn(group || 'all', _hit);
  const bar = document.getElementById('drillBar'); if(bar){ bar.style.display = 'flex'; document.getElementById('drillLabel').textContent = label || ''; }
  switchPage('customers'); if(label) toast(`已筛选：${label}`, 'success');
}

function clearDrillFilter(){ _drillCustIds = null; const bar = document.getElementById('drillBar'); if(bar) bar.style.display = 'none'; }
function clearDrillAndReload(){
  _drillCustIds = null; _custGroup = 'all';
  document.getElementById('custLC').value = ''; document.getElementById('custRFM').value = '';
  const srcEl = document.getElementById('custSource'); if(srcEl) srcEl.value = '';
  const stEl = document.getElementById('custStaff'); if(stEl) stEl.value = '';
  document.getElementById('custSearch').value = '';
  const bar = document.getElementById('drillBar'); if(bar) bar.style.display = 'none';
  _activateCustGroupBtn('all');
  loadCustomers();
}

function renderCustomers() {
  const tb = document.getElementById('custTbody');
  if (!tb) return;

  let pager = document.getElementById('custPager');
  if (!pager) {
    pager = document.createElement('div');
    pager.id = 'custPager';
    pager.style.cssText = 'display:flex; justify-content:space-between; align-items:center; padding:16px 0; font-size:13px; color:#5f6368; flex-wrap:wrap; gap:10px;';
    tb.closest('table').parentNode.appendChild(pager);
  }

  let batchBar = document.getElementById('custBatchBar');
  if (!batchBar) {
    batchBar = document.createElement('div');
    batchBar.id = 'custBatchBar';
    batchBar.style.cssText = 'display:none; padding: 10px 16px; background: #e8f0fe; border-radius: 8px; margin-bottom: 10px; align-items: center; justify-content: space-between; border: 1px solid #1a73e8;';
    tb.closest('table').parentNode.insertBefore(batchBar, tb.closest('table'));
  }

  const theadTr = tb.closest('table').querySelector('thead tr');
  if (theadTr && isSuperAdmin() && !theadTr.querySelector('.th-checkbox')) {
    const newTh = document.createElement('th');
    newTh.className = 'th-checkbox';
    newTh.style.width = '40px';
    newTh.style.textAlign = 'center';
    newTh.innerHTML = `<input type="checkbox" id="custSelectAll" onclick="toggleAllCustSelect(this)" ${_custSelectAllMode ? 'checked' : ''} style="cursor:pointer;">`;
    theadTr.insertBefore(newTh, theadTr.firstChild);
  }

  if (!_custRows.length) {
    tb.innerHTML = `<tr><td colspan="${isSuperAdmin() ? 8 : 7}"><div class="empty-state"><div class="empty-icon">👥</div><div class="empty-text">暂无客户数据</div></div></td></tr>`;
    pager.style.display = 'none';
    batchBar.style.display = 'none';
    return;
  }

  pager.style.display = 'flex';

  const _activeDays = (window.CONFIG?.RULES?.ACTIVE_DAYS) || 90;
  tb.innerHTML = _custRows.map(r => {
    const owner = Array.isArray(_staffRows) ? _staffRows.find(x => x.user_id === r[S.cOwner]) : null;
    const d = daysSince(r[S.cLast]);
    const isMine = String(r[S.cOwner] || r.owner_id) === String(me && me.id);
    const isSuper = isSuperAdmin();
    const canEdit = isSuper || isAdmin() || isMine;
    const canTransfer = isAdmin();
    const canDel = isSuper;

    const custTags = _custTagMap[r.id] || [];
    const tags = custTags.slice(0,4).map(t => `<span class="tag tag-source">${esc(t.name)}</span>`).join('');
    const pts = Number(r.current_points)||0;

    const checkboxTd = isSuper
      ? `<td style="text-align:center;"><input type="checkbox" class="cust-row-check" value="${r.id}" ${_custSelectAllMode ? 'checked' : ''} onclick="onCustRowCheck(this)" style="width:18px;height:18px;cursor:pointer;"></td>`
      : '';
return `
  <tr ondblclick="if(event.target.closest('button') || event.target.closest('a') || event.target.closest('input')) return; openProfile('${r.id}');" 
      oncontextmenu="handleRowContextMenu(event, this, 'customer')"
      data-id="${r.id}" 
      data-owner-id="${r[S.cOwner] || r.owner_id || ''}"
      data-name="${esc(r[S.cName])}" 
      data-phone="${esc(r[S.cPhone]||'')}"
      style="cursor: pointer;" title="双击查看360°画像">
    ${checkboxTd} 
<td>
        <div class="cust-info-cell">
          ${custAvatarHtml(r[S.cName], r.gender)}
          <div>
            <div class="name">${esc(r[S.cName])}${r.source==='售后临时' ? '<span style="margin-left:4px;padding:1px 6px;border-radius:8px;font-size:10px;background:#fff3e0;color:#e65100;vertical-align:middle;">售后临时</span>' : ''}</div>
            <div class="phone">${esc(r[S.cPhone]||'-')}</div>
          </div>
        </div>
      </td>
      <td>${tags||'<span style="color:#bbb">-</span>'}</td>
      <td>
        <div style="display:flex;flex-direction:column;gap:4px;align-items:center;">
          <span class="tag tag-lifecycle" style="white-space:nowrap;" onclick="openProfile('${r.id}')">${esc(r[S.cLC]||'未标注')}</span>
          <span class="tag tag-rfm" style="white-space:nowrap;" onclick="openProfile('${r.id}')">${esc(r[S.cRFM]||'-')}</span>
        </div>
      </td>
      <td>
        <span class="amount">¥${fmt(r[S.cTotal])}</span><br>
        <span style="font-size:11px;color:var(--warn);">🪙 ${pts} 积分</span>
      </td>
      <td title="${d == null ? '本店无到店登记' : '距最后到店 '+d+' 天'}">${d == null ? '<span style="color:#bbb">未到店</span>' : (d > _activeDays ? `<span class="days-overdue">${d} 天</span>` : `<span class="days-ok">${d} 天</span>`)}</td>
      <td>${owner?esc(owner[S.sName]):'-'}</td>
      <td>
        <button class="btn-profile" onclick="openProfile('${r.id}')">360°画像</button>
        ${canEdit ? `<button class="link-btn blue" onclick="openEditCustomer('${r.id}')">编辑</button>` : ''}
        ${canTransfer ? `<button class="link-btn green" onclick="openTransferCustOwner('${r.id}')">转移归属</button>` : ''}
        ${canDel ? `<button class="link-btn danger" onclick="deleteCustomer('${r.id}')">删除</button>` : ''}
      </td>
    </tr>`;
  }).join('');

  batchBar.innerHTML = `
    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
      <span style="font-size:14px; font-weight:600; color:var(--brand);">已选择 <span id="custSelectedCount">0</span> 位客户</span>
      <button id="custSelectAllFilterBtn" onclick="toggleSelectAllFilteredCust()" style="padding:5px 12px; font-size:12px; border-radius:6px; border:1px solid #1a73e8; background:#fff; color:#1a73e8; cursor:pointer; white-space:nowrap;">☑️ 按当前筛选全选（${_custTotalCount == null ? '?' : _custTotalCount} 位）</button>
    </div>
    <button class="btn-primary" style="padding:6px 16px; font-size:13px;" onclick="openBatchEditCust()">批量修改资料</button>
  `;
  updateCustBatchBar(); // 重建 innerHTML 后把跨页全选的选中态/文案恢复回去

  renderPager(pager, {
    total: _custTotalCount, page: _custPage, size: _custPageSize,
    // 本页是否已满：总数未知时靠它判断「有没有下一页」
    hasMore: _custRows.length >= _custPageSize,
    setVar: '_custPage', sizeVar: '_custPageSize', onPage: 'loadCustomers()'
  });
}

// ================== 2. 标签管理 ==================
async function loadAllTags(){ if(_allTags.length) return; const { data } = await db.from('tags').select('*').order('sort'); _allTags = data || []; }
function renderTagChips(selectedIds){
  _editingCustTags = Array.isArray(selectedIds) ? [...selectedIds] : [];
  const groups = [ { category:'material', label:'💎 偏好材质' }, { category:'style', label:'✨ 佩戴风格' }, { category:'purchase', label:'🛒 购物偏好' } ];
  return groups.map(g => {
    const list = _allTags.filter(t => t.category === g.category); if(!list.length) return '';
    const chips = list.map(t => {
      const on = _editingCustTags.includes(t.id);
      return `<button type="button" onclick="toggleCustTag(${t.id},this)" style="padding:4px 10px;margin:2px;border-radius:14px;font-size:12px;cursor:pointer;border:1px solid ${on?'#d4a017':'var(--line)'};background:${on?'#fef3c7':'var(--bg)'};color:${on?'#b45309':'var(--text-2)'};">${esc(t.name)}</button>`;
    }).join('');
    return `<div style="margin-bottom:8px;"><div style="font-size:12px;color:var(--text-6);margin-bottom:4px;">${g.label}</div><div style="display:flex;flex-wrap:wrap;">${chips}</div></div>`;
  }).join('');
}
function toggleCustTag(tagId, btn){
  if (!_allTags.some(t => t.id === tagId)) return;
  const i = _editingCustTags.indexOf(tagId);
  if(i >= 0){ _editingCustTags.splice(i,1); btn.style.background = '#f8f9fa'; btn.style.color = '#5f6368'; btn.style.borderColor = '#e0e0e0'; } 
  else { _editingCustTags.push(tagId); btn.style.background = '#fef3c7'; btn.style.color = '#b45309'; btn.style.borderColor = '#d4a017'; }
}
async function syncCustomerTags(customerId){
  const cid = Number(customerId);
  const { data: existing } = await db.from('customer_tags').select('tag_id').eq('customer_id', cid);
  const existingIds = (existing || []).map(r => r.tag_id);
  const toAdd = _editingCustTags.filter(tid => !existingIds.includes(tid));
  const toDel = existingIds.filter(tid => !_editingCustTags.includes(tid));
  if (toDel.length) await db.from('customer_tags').delete().eq('customer_id', cid).in('tag_id', toDel);
  if (toAdd.length) await db.from('customer_tags').insert(toAdd.map(tid => ({ customer_id: cid, tag_id: tid })));
}

// ================== 3. 客户增删改查 ==================
// cOwner 写的是 owner_id（归属），标签别再叫「接待顾问」，否则容易把接待人当成归属改掉
const OWNER_FIELD_HINT = '<div style="font-size:11px;color:var(--text-6);margin-top:4px;line-height:1.4;">接待顾问仅供追溯最近接待，不决定归属</div>';

function openAddCustomer(){
  const ownerField = isSales() ? `<div class="fg"><label>归属顾问</label><input value="${esc(me.name)}（本人）" disabled>${OWNER_FIELD_HINT}</div>` : `<div class="fg"><label>归属顾问</label><select id="cOwner">${getOwnerSelectOptions()}</select>${OWNER_FIELD_HINT}</div>`;
  openModal('新增客户', `
    <div class="fg-row">
      <div class="fg"><label>姓名 *</label><input id="cName" placeholder="客户姓名"></div>
      <div class="fg"><label>手机号 *</label><input id="cPhone" type="tel" maxlength="11" placeholder="11位手机号" oninput="this.value=this.value.replace(/\\D/g,'').slice(0,11);var _h=document.getElementById('cPhoneHint');if(_h)_h.innerHTML=''" onblur="checkCustPhoneInline(this.value)"><div id="cPhoneHint" style="margin-top:6px;"></div></div>
    </div>
    <div class="fg-row">
      <div class="fg"><label>性别</label><select id="cGender"><option value="">未知</option><option value="男">男（先生）</option><option value="女">女（女士）</option></select></div>
      <div class="fg"><label>会员卡号</label><input id="cCardNo" placeholder="选填"></div>
    </div>
    <div class="fg-row">
      <div class="fg"><label>微信号/昵称</label><input id="cWechat" placeholder="选填"></div>
      <div class="fg"><label>微信备注名</label><input id="cWechatRemark" placeholder="你在微信里给他存的名字"></div>
    </div>
    <div class="fg-row">
      <div class="fg"><label>微信渠道</label><select id="cWechatChannel"><option value="">未记录</option><option>个人微信</option><option>企业微信</option><option>两个都加</option><option>未加微信</option></select></div>
      <div class="fg"><label>籍贯</label><input id="cNativePlace" placeholder="如：浙江温州"></div>
    </div>
    <div class="fg"><label>住址</label><input id="cAddress" placeholder="选填"></div>
    <div class="fg-row">
      <div class="fg"><label>生命周期 *</label><select id="cLC"><option value="潜客期" selected>潜客期</option><option value="新客期">新客期</option><option value="成长期">成长期</option><option value="成熟期">成熟期</option><option value="衰退期">衰退期</option><option value="流失期">流失期</option></select></div>
      <div class="fg"><label>RFM 标签</label><select id="cRFM"><option value="未标注">未标注</option><option value="重要价值客户">重要价值客户</option><option value="重要发展客户">重要发展客户</option><option value="重要保持客户">重要保持客户</option><option value="重要挽留客户">重要挽留客户</option><option value="一般价值客户">一般价值客户</option><option value="一般发展客户">一般发展客户</option><option value="一般保持客户">一般保持客户</option><option value="一般挽留客户">一般挽留客户</option></select></div>
    </div>
    <div class="fg-row">
      <div class="fg"><label>客户来源</label><select id="cSource"><option>自然进店</option><option>老带新</option><option>朋友圈/小红书</option><option>商场引流</option></select></div>
      <div class="fg"><label>婚期/纪念日</label><input id="cAnniversary" type="date"></div>
    </div>
    <div class="fg">${getReferrerFieldHtml(false)}</div>
    <div class="fg-row">
      <div class="fg"><label>🎂 客户生日</label><input id="cBirthday" type="date"></div>
      <div class="fg"><label>预算(元)</label><input id="cBudget" type="number"></div>
    </div>
    <div class="fg"><label>📝 客户备注 / 特殊偏好</label><textarea id="cRemark" rows="2" placeholder="如：只喜欢古法金、圈口12号、对某金属过敏等..."></textarea></div>
    ${ownerField}
    <div class="fg"><label>最近到店</label><input id="cLast" type="date"></div>
    <div class="fg"><label>💎 客户偏好标签（点选）</label><div id="cTagChips" style="border:1px solid var(--line-3);border-radius:8px;padding:8px;max-height:220px;overflow-y:auto;"></div></div>
    <button class="btn-primary" style="width:100%; height: 44px; padding: 0; font-size:15px; margin-top:10px;" onclick="saveCustomer()">保存客户</button>
  `);
  loadAllTags().then(() => { const box = document.getElementById('cTagChips'); if(box) box.innerHTML = renderTagChips([]); });
}

// ------------------------------
// 【撞单检测】手机号唯一性
// ------------------------------
/**
 * 按手机号查找已存在的客户（跨销售归属）
 * 销售受 RLS 限制只能读自己名下客户，所以必须走云端 Edge Function；
 * 云端不可用时回退本地缓存，至少能拦住自己名下的重复。
 * @param {string} phone
 * @param {number|string} [excludeId] 编辑场景排除自身
 * @returns {Promise<object|null>} { id, name, owner_name, created_at }
 */
async function findDuplicateCustomer(phone, excludeId) {
  const p = String(phone || '').trim();
  if (!/^1[3-9]\d{9}$/.test(p)) return null;

  try {
    const ret = await callEdgeFn('search_customer_by_phone', { phone: p });
    const hit = ret && ret.data;
    if (hit && excludeId != null && String(hit.id) === String(excludeId)) return null;
    return hit || null;
  } catch (e) {
    warn('云端查重失败，回退本地缓存', e);
  }

  const local = (window._customers || []).find(c =>
    String(c[S.cPhone] || '') === p && String(c.id) !== String(excludeId)
  );
  return local
    ? { id: local.id, name: local[S.cName], owner_name: '本人名下', created_at: local.created_at }
    : null;
}

/** 撞单提示的 HTML（行内红框，带「查看客户」跳转） */
function dupWarningHtml(hit, phone) {
  const when = hit.created_at ? String(hit.created_at).slice(0, 10) : '';
  const owner = hit.owner_name || '未知归属';
  const link = hit.id
    ? ` <a href="javascript:void(0)" onclick="closeModal();openProfile(${Number(hit.id)})" style="color:var(--brand);font-weight:600;white-space:nowrap;">查看该客户 →</a>`
    : '';
  return `<div style="font-size:12px;line-height:1.7;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;padding:9px 11px;border-radius:6px;">
    ⚠️ 手机号 ${esc(phone)} 已存在：<b>${esc(hit.name || '未填写姓名')}</b>（${esc(owner)} 名下）${when ? ` · ${esc(when)} 录入` : ''}<br>
    请勿重复建客，可在原客户下跟进。${link}
  </div>`;
}

/** 手机号输入框失焦时实时查重 */
async function checkCustPhoneInline(phone) {
  const box = document.getElementById('cPhoneHint');
  if (!box) return;
  const p = String(phone || '').trim();
  if (!/^1[3-9]\d{9}$/.test(p)) { box.innerHTML = ''; return; }

  box.innerHTML = '<span style="color:var(--text-5);font-size:12px;">查重中...</span>';
  const hit = await findDuplicateCustomer(p);
  if (!box.isConnected) return;   // 弹窗已关闭
  if (!hit) {
    box.innerHTML = '<span style="color:var(--success);font-size:12px;">✓ 手机号可用</span>';
    return;
  }
  box.innerHTML = dupWarningHtml(hit, p);
}

async function saveCustomer(){
  const name = document.getElementById('cName').value.trim();
  const phone = document.getElementById('cPhone').value.trim();
  const cardNo = document.getElementById('cCardNo').value.trim();

  if(!name){ toast('请填写客户姓名', 'error'); return; }
  if(!/^1[3-9]\d{9}$/.test(phone)){ toast('请填写正确的11位手机号', 'error'); return; }

  // 撞单检测：跨归属查手机号（云端 Edge Function，失败自动回退本地缓存）
  const dup = await findDuplicateCustomer(phone);
  if (dup) {
    const box = document.getElementById('cPhoneHint');
    if (box) {
      box.innerHTML = dupWarningHtml(dup, phone);
      box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    toast(`撞单拦截：${phone} 已被 ${dup.owner_name || '其他同事'} 录入`, 'error');
    return;
  }

  if (cardNo) {
    const { data: existCard } = await db.from(S.cust).select('id').eq('member_card_no', cardNo).maybeSingle();
    if(existCard) { toast(`❌ 撞单拦截：会员卡号 ${cardNo} 已被录入！`, 'error'); return; }
  }

  const refVal = document.getElementById('cReferredBy').value;
  const payload = {
    [S.cName]: name, [S.cPhone]: phone, [S.cLC]: document.getElementById('cLC').value || '潜客期',
    [S.cRFM]: document.getElementById('cRFM').value || '普通', [S.cOwner]: isSales() ? me.id : document.getElementById('cOwner').value,
    source: document.getElementById('cSource').value, anniversary: document.getElementById('cAnniversary').value || null,
    birthday: document.getElementById('cBirthday').value || null, budget: +document.getElementById('cBudget').value || null,
    [S.cLast]: document.getElementById('cLast').value || null, [S.cReferrer]: refVal ? Number(refVal) : null,
    remark: document.getElementById('cRemark').value.trim() || null, gender: document.getElementById('cGender').value || null,
    member_card_no: cardNo || null, wechat_id: document.getElementById('cWechat').value.trim() || null,
    wechat_remark: (document.getElementById('cWechatRemark') || {}).value?.trim() || null,
    wechat_channel: (document.getElementById('cWechatChannel') || {}).value || null,
    native_place: document.getElementById('cNativePlace').value.trim() || null, address: document.getElementById('cAddress').value.trim() || null
  };

  const { data: ins, error } = await db.from(S.cust).insert([payload]).select();
  if(error){
    if(error.code === '23505'){ toast('手机号 ' + phone + ' 已存在，请勿重复添加', 'error'); return; }
    toast('保存失败：'+error.message, 'error'); return;
  }
  if(ins && ins[0]) await syncCustomerTags(ins[0].id);

  closeModal(); toast('客户已保存'); loadCustomers();
}

function openEditCustomer(id){
  (async () => {
    const { data: c, error } = await db.from(S.cust).select('*').eq('id', Number(id)).maybeSingle();
    if(error || !c){ toast('加载客户数据失败', 'error'); return; }
    const canEdit = isAdmin() || (isSales() && String(c[S.cOwner]) === String(me.id));
    if(!canEdit){ toast('无权限修改该客户', 'error'); return; }
    const isSalesRole = isSales(); const disableStyle = 'background:#f1f3f4;color:#80868b;cursor:not-allowed;';
    const opts = Array.isArray(_staffRows) ? _staffRows.map(s => `<option value="${s.user_id}" ${c[S.cOwner] === s.user_id ? 'selected' : ''}>${esc(s[S.sName])}（${esc(s.role||'')}）</option>`).join('') : '';
    const ownerField = isSalesRole ? `<div class="fg"><label>归属顾问</label><input value="${esc(me.name)}（本人）" disabled>${OWNER_FIELD_HINT}</div>` : `<div class="fg"><label>归属顾问</label><select id="cOwner">${opts}</select>${OWNER_FIELD_HINT}</div>`;
    const { data: rel } = await db.from('customer_tags').select('tag_id').eq('customer_id', Number(id)); const existingTagIds = (rel||[]).map(r => r.tag_id);

    openModal('编辑客户', `
      <div class="fg-row">
        <div class="fg"><label>姓名</label><input id="cName" value="${esc(c[S.cName])}"></div>
        <div class="fg"><label>手机号</label><input id="cPhone" value="${esc(c[S.cPhone]||'')}" ${isSalesRole ? `disabled style="${disableStyle}"` : ''}></div>
      </div>
      <div class="fg-row">
        <div class="fg"><label>性别</label><select id="cGender"><option value="">未知</option><option value="男" ${c.gender==='男'?'selected':''}>男（先生）</option><option value="女" ${c.gender==='女'?'selected':''}>女（女士）</option></select></div>
        <div class="fg"><label>会员卡号</label><input id="cCardNo" value="${esc(c.member_card_no||'')}" ${isSalesRole ? `disabled style="${disableStyle}"` : ''}></div>
      </div>
      <div class="fg-row">
        <div class="fg"><label>微信号/昵称</label><input id="cWechat" value="${esc(c.wechat_id||'')}"></div>
        <div class="fg"><label>微信备注名</label><input id="cWechatRemark" value="${esc(c.wechat_remark||'')}" placeholder="你在微信里给他存的名字"></div>
      </div>
      <div class="fg-row">
        <div class="fg"><label>微信渠道</label><select id="cWechatChannel">${['','个人微信','企业微信','两个都加','未加微信'].map(x => `<option value="${x}" ${(c.wechat_channel||'') === x ? 'selected' : ''}>${x || '未记录'}</option>`).join('')}</select></div>
        <div class="fg"><label>籍贯</label><input id="cNativePlace" value="${esc(c.native_place||'')}"></div>
      </div>
      <div class="fg"><label>住址</label><input id="cAddress" value="${esc(c.address||'')}"></div>
      <div class="fg-row">
        <div class="fg"><label>生命周期</label><select id="cLC">${['潜客期','新客期','成长期','成熟期','衰退期','流失期'].map(x => `<option ${c[S.cLC] === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        <div class="fg"><label>RFM</label><select id="cRFM">${['未标注','重要价值客户','重要发展客户','重要保持客户','重要挽留客户','一般价值客户','一般发展客户','一般保持客户','一般挽留客户'].map(x => `<option ${c[S.cRFM] === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
      </div>
      <div class="fg-row">
        <div class="fg"><label>客户来源</label><select id="cSource">${['自然进店','老带新','朋友圈/小红书','商场引流'].map(x => `<option ${c.source === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        <div class="fg"><label>纪念日</label><input id="cAnniversary" type="date" value="${c.anniversary?String(c.anniversary).slice(0,10):''}"></div>
      </div>
      <div class="fg">${getReferrerFieldHtml(isSalesRole)}</div>
      <div class="fg-row">
        <div class="fg"><label>🎂 客户生日</label><input id="cBirthday" type="date" value="${c.birthday?String(c.birthday).slice(0,10):''}"></div>
        <div class="fg"><label>预算(元)</label><input id="cBudget" type="number" value="${Number(c.budget)||''}"></div>
      </div>
      <div class="fg"><label>📝 客户备注 / 特殊偏好</label><textarea id="cRemark" rows="2" placeholder="如：只喜欢古法金、圈口12号、对某金属过敏等...">${esc(c.remark || '')}</textarea></div>
      ${ownerField}
      <div class="fg-row">
        <div class="fg"><label>累计贡献(元)</label><input id="cTotal" type="number" value="${Number(c[S.cTotal])||0}" ${isSalesRole ? `disabled style="${disableStyle}"` : ''}></div>
      </div>
      <div class="fg"><label>💎 客户偏好标签（点选）</label><div id="cTagChips" style="border:1px solid var(--line-3);border-radius:8px;padding:8px;max-height:220px;overflow-y:auto;"></div></div>
      <button class="btn-primary" style="width:100%; height: 44px; padding: 0; font-size:15px; margin-top:10px;" onclick="saveEditCustomer('${id}')">保存修改</button>
    `);

    setTimeout(() => { const refSel = document.getElementById('cReferredBy'); if(refSel) refSel.value = c[S.cReferrer] ? String(c[S.cReferrer]) : ''; }, 50);
    loadAllTags().then(() => { const box = document.getElementById('cTagChips'); if(box) box.innerHTML = renderTagChips(existingTagIds); });
  })();
}

async function saveEditCustomer(id){
  let freshC = _custRows.find(r => Number(r.id) === Number(id));
  if(!freshC){ const { data: reloaded } = await db.from(S.cust).select('*').eq('id', Number(id)).maybeSingle(); if(!reloaded){ toast('客户不存在', 'error'); return; } freshC = reloaded; }
  const canEdit = isAdmin() || (isSales() && String(freshC[S.cOwner]) === String(me.id));
  if(!canEdit){ toast('无权限修改该客户', 'error'); return; }
  const isSalesRole = isSales();
  const editName = document.getElementById('cName').value.trim();
  if(!editName){ toast('请填写客户姓名', 'error'); return; }
  const editPhone = isSalesRole ? freshC[S.cPhone] : document.getElementById('cPhone').value.trim();
  const cardNo = isSalesRole ? freshC.member_card_no : (document.getElementById('cCardNo').value.trim() || null);
  const refVal = isSalesRole ? freshC[S.cReferrer] : document.getElementById('cReferredBy').value;
  const totalSpend = isSalesRole ? freshC[S.cTotal] : (+document.getElementById('cTotal').value || 0);
  if(!isSalesRole && (!editPhone || !/^1\d{10}$/.test(editPhone))){ toast('手机号格式不正确', 'error'); return; }

  // 管理员可改手机号/卡号，改前查重（排除自身，避免把号码改到别人头上）
  if (!isSalesRole) {
    const dup = await findDuplicateCustomer(editPhone, id);
    if (dup) { toast(`撞单拦截：${editPhone} 已被 ${dup.owner_name || '其他同事'} 录入`, 'error'); return; }
    if (cardNo) {
      const { data: cardHit } = await db.from(S.cust).select('id').eq('member_card_no', cardNo).neq('id', Number(id)).maybeSingle();
      if (cardHit) { toast(`撞单拦截：会员卡号 ${cardNo} 已被占用`, 'error'); return; }
    }
  }

  const payload = {
    [S.cName]: editName,
    [S.cPhone]: editPhone,
    [S.cLC]: document.getElementById('cLC').value,
    [S.cRFM]: document.getElementById('cRFM').value,
    source: document.getElementById('cSource').value,
    anniversary: document.getElementById('cAnniversary').value || null,
    birthday: document.getElementById('cBirthday').value || null,
    remark: document.getElementById('cRemark').value.trim() || null,
    budget: +document.getElementById('cBudget').value || null,
    [S.cTotal]: totalSpend,
    [S.cLast]: freshC[S.cLast],
    [S.cOwner]: isSalesRole ? me.id : document.getElementById('cOwner').value,
    [S.cReferrer]: refVal ? Number(refVal) : null,
    gender: document.getElementById('cGender').value || null,
    member_card_no: cardNo,
    wechat_id: document.getElementById('cWechat').value.trim() || null,
    wechat_remark: (document.getElementById('cWechatRemark') || {}).value?.trim() || null,
    wechat_channel: (document.getElementById('cWechatChannel') || {}).value || null,
    native_place: document.getElementById('cNativePlace').value.trim() || null,
    address: document.getElementById('cAddress').value.trim() || null
  };
  const { error } = await db.from(S.cust).update(payload).eq('id', Number(id));
  if(error){ toast('修改失败：'+error.message, 'error'); return; }

  await syncCustomerTags(id);
  closeModal();
  toast('已保存');
  loadCustomers();
}

/* 非归属销售补充资料：画像顶部「✏️ 补充资料」按钮
   入口条件（前端）：销售顾问 + 非本人归属 + 我是最近接待人 或 近 N 天给该客户成过单
   真正校验在 RPC fn_supplement_customer（security definer），只补空白字段、不覆盖已有值 */
function openSupplementCustomer(id){
  const c = (_profileCust && String(_profileCust.id) === String(id)) ? _profileCust : null;
  if(!c){ toast('请先打开客户画像', 'error'); return; }
  const ownerStaff = (_staffRows || []).find(x => String(x[S.sUserId]) === String(c[S.cOwner] || c.owner_id || ''));
  const ownerName = ownerStaff ? ownerStaff[S.sName] : '其他顾问';
  const ph = (cur, tip) => cur ? '已有，不覆盖' : tip;
  openModal('✏️ 补充客户资料', `
    <div style="background:#f0fdfa;border:1px solid #99f6e4;color:#0f766e;padding:10px 12px;border-radius:8px;margin-bottom:14px;font-size:12px;line-height:1.7;">
      ${esc(c[S.cName] || c.name || '')} 的档案归属：${esc(ownerName)}。<br>
      你近 ${_supplementDays} 天内接待/成过单，可把了解到的更多信息补进来。<br>
      <b>只补空白项</b>，已有内容不会被覆盖；客户归属、积分、业绩一律不变。
    </div>
    <div class="fg-row">
      <div class="fg"><label>称谓 / 性别</label><select id="spGender"><option value="">${c.gender ? '不修改（当前：' + esc(c.gender) + '）' : '请选择'}</option><option value="男">男（先生）</option><option value="女">女（女士）</option></select></div>
      <div class="fg"><label>生日</label><input id="spBirthday" type="date" value=""></div>
    </div>
    <div class="fg-row">
      <div class="fg"><label>微信号 / 昵称</label><input id="spWechat" placeholder="${esc(ph(c.wechat_id, '如：wxid_xxx'))}"></div>
      <div class="fg"><label>微信备注名</label><input id="spWechatRemark" placeholder="${esc(ph(c.wechat_remark, '你在微信里给他存的名字'))}"></div>
    </div>
    <div class="fg-row">
      <div class="fg"><label>微信渠道</label><select id="spWechatChannel"><option value="">不修改</option>${['个人微信','企业微信','两个都加','未加微信'].map(x => `<option value="${x}">${x}</option>`).join('')}</select></div>
      <div class="fg"><label>籍贯</label><input id="spNativePlace" placeholder="${esc(ph(c.native_place, '如：浙江温州'))}"></div>
    </div>
    <div class="fg"><label>住址</label><input id="spAddress" placeholder="${esc(ph(c.address, '选填'))}"></div>
    <div class="fg"><label>预算(元)</label><input id="spBudget" type="number" min="0" placeholder="${esc(ph(c.budget, '选填'))}"></div>
    <div class="fg"><label>备注 / 偏好</label><textarea id="spRemark" rows="2" placeholder="${esc(ph(c.remark, '如：只喜欢古法金、圈口12号、对某金属过敏等'))}"></textarea></div>
    <button class="btn-primary" style="width:100%; height:44px; padding:0; font-size:15px; margin-top:10px;" onclick="saveSupplementCustomer('${id}')">提交补充</button>
  `);
}

async function saveSupplementCustomer(id){
  const getVal = (elId) => { const el = document.getElementById(elId); return el ? String(el.value || '').trim() : ''; };
  const patch = {};
  const put = (k, v) => { if(v) patch[k] = v; };
  put('gender', getVal('spGender'));
  put('birthday', getVal('spBirthday'));
  put('wechat_id', getVal('spWechat'));
  put('wechat_remark', getVal('spWechatRemark'));
  put('wechat_channel', getVal('spWechatChannel'));
  put('native_place', getVal('spNativePlace'));
  put('address', getVal('spAddress'));
  put('budget', getVal('spBudget'));
  put('remark', getVal('spRemark'));
  if(!Object.keys(patch).length){ toast('至少填写一项再提交', 'error'); return; }

  const { data, error } = await db.rpc('fn_supplement_customer', { p_customer_id: Number(id), p_patch: patch });
  if(error){ toast(error.message || '补充失败', 'error'); return; }

  const changed = (data && data.changed) || {};
  const skipped = (data && data.skipped) || {};
  const changedKeys = Object.keys(changed), skippedKeys = Object.keys(skipped);

  if(changedKeys.length){
    // 同步本地画像与列表缓存，不必整页重载（非归属销售本来也读不到该客户行）
    if(_profileCust && String(_profileCust.id) === String(id)) changedKeys.forEach(k => { _profileCust[k] = changed[k]; });
    [_custRows, window._customers].forEach(arr => { (arr || []).forEach(r => { if(String(r.id) === String(id)) changedKeys.forEach(k => { r[k] = changed[k]; }); }); });
    if(_profileCust && String(_profileCust.id) === String(id)) renderProfile();
  }
  closeModal();
  if(!changedKeys.length){ toast(skippedKeys.length ? '填写的项目档案里已有内容，未覆盖' : '没有可保存的内容', 'warning'); return; }
  toast('已补充 ' + changedKeys.length + ' 项' + (skippedKeys.length ? '，另有 ' + skippedKeys.length + ' 项已有未覆盖' : ''));
}

async function deleteCustomer(id){
  const c = _custRows.find(r => String(r.id) === String(id)); if(!c) return; if(!canDeleteCust(c)){ toast('无权限删除该客户', 'error'); return; }
  const ok = await appConfirm('确认删除客户「'+c[S.cName]+'」？\n(删除后可在系统设置-回收站中恢复)', { title:'删除客户', okText:'放入回收站' }); if(!ok) return;
  const { error } = await db.from(S.cust).update({ is_deleted: true }).eq('id', id); if(error){ toast('删除失败：'+error.message, 'error'); return; }
  await logAudit('DELETE_CUSTOMER', id, c[S.cName], { phone: c[S.cPhone] }); toast('客户已放入回收站'); loadCustomers();
}

async function openTransferCustOwner(custId){
  if(!isAdmin()){ toast('无权限操作', 'error'); return; } const c = _custRows.find(r => String(r.id) === String(custId)); if(!c){ toast('客户不存在', 'error'); return; }
  const custName = c[S.cName] || c.name || ('客户'+custId); const curOwner = c[S.cOwner] || c.owner_id || '';
  const opts = Array.isArray(_staffRows) ? _staffRows.filter(s => s[S.sRole] === '销售顾问').map(s => `<option value="${s[S.sUserId]}" ${String(s[S.sUserId]) === String(curOwner) ? 'selected' : ''}>${esc(s[S.sName])}（${esc(s[S.sRole])}）</option>`).join('') : '';
  openModal('转移客户归属', `<div style="background:var(--brand-bg);padding:12px;border-radius:8px;margin-bottom:16px;font-size:13px;color:var(--brand);">将客户「${esc(custName)}」的归属顾问变更为：</div><div class="fg"><label>新归属顾问</label><select id="transferNewOwner">${opts}</select></div><div class="fg"><label>转移原因</label><input id="transferReason" placeholder="选填，如：离职交接"></div><button class="btn-primary" style="width:100%;padding:12px;" onclick="doTransferCustOwner('${custId}')">确认转移</button>`);
}
async function doTransferCustOwner(custId){
  if(!isAdmin()){ toast('无权限操作', 'error'); return; } const newOwner = document.getElementById('transferNewOwner').value; if(!newOwner){ toast('请选择新归属顾问', 'error'); return; }
  const _c = (window._customers||[]).find(x => String(x.id) === String(custId)) || (_profileCust && String(_profileCust.id) === String(custId) ? _profileCust : null); const _oldOwner = _c ? (_c[S.cOwner] || _c.owner_id || '') : '';
  const { error } = await db.from(S.cust).update({ [S.cOwner]: newOwner }).eq('id', Number(custId)); if(error){ toast('转移失败：'+error.message, 'error'); return; }
  [_custRows, window._customers].forEach(arr => { (arr||[]).forEach(r => { if(String(r.id) === String(custId)){ r[S.cOwner] = newOwner; r.owner_id = newOwner; } }); });
  const _profileHit = _profileCust && String(_profileCust.id) === String(custId); if(_profileHit){ _profileCust[S.cOwner] = newOwner; _profileCust.owner_id = newOwner; }
  if(!_staffRows || !_staffRows.length) await loadStaffCache();
  const _ns = Array.isArray(_staffRows) ? _staffRows.find(x => String(x[S.sUserId]) === String(newOwner)) : null;
  const _os = Array.isArray(_staffRows) ? _staffRows.find(x => String(x[S.sUserId]) === String(_oldOwner)) : null;
  await auditTrail(_ns && _ns[S.sEmail], '客户归属转移', '客户【'+(_c?(_c[S.cName]||_c.name||custId):custId)+'】归属由 '+((_os&&_os[S.sName])||_oldOwner||'无归属')+' 调整为 '+((_ns&&_ns[S.sName])||newOwner));
  await logAudit('TRANSFER_CUSTOMER', custId, _c?(_c[S.cName]):'客户', { old_owner: _oldOwner, new_owner: newOwner });
  closeModal(); toast('客户归属已转移', 'success'); loadCustomers(); if(_profileHit) openProfile(custId);
}

// ================== 4. 导入 / 导出 ==================
let exportingCustomer = false;
async function exportCustomers() {
  if (exportingCustomer) { toast("导出任务正在处理中，请不要重复点击", "warning"); return; }
  if (typeof checkPermission === 'function' && !checkPermission('customers_export')) { toast('权限不足：仅超级管理员、财务可导出客户', 'error'); return; }

  toast("正在生成客户导出文件，请稍候...", "warning"); exportingCustomer = true;
  try {
    const session = await db.auth.getSession(); const token = session.data.session?.access_token;
    const payload = { module:"customers", action:"export" };
    const res = await fetch(`${_sbClient_URL}/functions/v1/app_api`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token }, body: JSON.stringify(payload) });
    const ret = await res.json();
    if(ret.error || !ret?.success){ toast(ret?.error || "客户导出失败", "error"); return; }
    const blob = new Blob([ret.csvContent], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = ret.filename; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast("✅ 客户导出成功", "success");
  } catch (e) { console.error("exportCustomers err:", e); toast("导出请求异常", "error"); } finally { exportingCustomer = false; }
}
function renderExportCustBtn(){ renderSuperAdminBtn('exportCustBtn', '导出客户', 'exportCustomers()'); }
// 导入会直接写积分/累计贡献/归属，只对店长和超管显示
function renderImportCustBtn(){
  const c = document.getElementById('importCustBtn');
  if(!c) return;
  c.style.display = isAdmin() ? 'inline-flex' : 'none';
}

function importCustomers(file){
  if(!file) return;
  // 导入会直接写 total_spend / current_points / owner_id，必须限管理角色
  if(!isAdmin()){ toast('权限不足：仅店长及超级管理员可导入客户', 'error'); return; }
  const reader = new FileReader();
  reader.onload = async (ev) => {
    const buffer = ev.target?.result; if(!buffer) return;
    let text = '';
    try { text = new TextDecoder('utf-8').decode(buffer); if (text.includes('\uFFFD')) text = new TextDecoder('gbk').decode(buffer); } catch (e) { text = new TextDecoder('gbk').decode(buffer); }
    const lines = String(text).split(/\r?\n/).filter(Boolean); if(lines.length < 2){ toast('CSV内容不足', 'error'); return; }
    const _h = (parseCsvLine(lines[0])||[]).map(x => String(x||'').replace(/^\uFEFF/,'').trim()); const _idx = {};
    const _ALIAS = { name: ['姓名','客户姓名'], phone: ['手机号','手机','电话'], gender: ['性别', '称谓'], card_no: ['会员卡号', '卡号', '会员编号'], wechat: ['微信号/昵称', '微信号', '微信', '微信昵称'], native: ['籍贯', '祖籍'], address: ['住址', '地址', '家庭住址'], lc: ['生命周期'], rfm: ['RFM'], source: ['客户来源','来源'], anniversary: ['纪念日'], birthday: ['生日'], budget: ['预算'], total: ['累计贡献','累计贡献(元)'], points: ['当前积分','积分'], last: ['最近到店'], referrer: ['推荐人客户ID'], owner: ['接待顾问ID','归属顾问ID'] };
    Object.keys(_ALIAS).forEach(k => { _ALIAS[k].forEach(a => { const p = _h.indexOf(a); if(p >= 0 && _idx[k] === undefined) _idx[k] = p; }); });
    if(_idx.name === undefined || _idx.phone === undefined){ _idx.name = 0; _idx.phone = 1; _idx.gender = 2; _idx.card_no = 3; _idx.wechat = 4; _idx.address = 5; _idx.lc = 6; _idx.rfm = 7; _idx.source = 8; _idx.anniversary = 9; _idx.birthday = 10; _idx.budget = 11; _idx.total = 12; _idx.points = 13; _idx.last = 14; _idx.referrer = 16; _idx.owner = 17; }
    const cell = (cols, k, d) => { const i = _idx[k]; return (i === undefined || cols[i] === undefined || String(cols[i]).trim() === '') ? (d === undefined ? null : d) : String(cols[i]).trim(); };

    // 数值列一律过范围校验：导入文件是人工填的，脏值不能直接写进金额和积分
    const numIn = (raw, min, max, def) => {
      if (raw === null || raw === undefined || String(raw).trim() === '') return def;
      const v = Number(String(raw).replace(/[,，\s¥$]/g, ''));
      return (Number.isFinite(v) && v >= min && v <= max) ? v : def;
    };
    // 日期列只接受 2020-1-5 / 2020/01/05 这类，其它一律置空，避免整批 insert 被一条脏数据打回
    const dateOnly = (raw) => {
      if (!raw) return null;
      const m = String(raw).trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
      if (!m) return null;
      const y = +m[1], mo = +m[2], d = +m[3];
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      return `${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    };

    if (!_staffRows || !_staffRows.length) await loadStaffCache();
    const staffIds = new Set((_staffRows || []).map(s => String(s[S.sUserId])));

    const items = []; const seenPhone = new Set();
    let skipped = 0, badOwner = 0, badNum = 0;

    for(let i = 1; i < lines.length; i++){
      const cols = parseCsvLine(lines[i]); if(!cols || cols.length < 2) continue;
      const name = cell(cols,'name',''); const phone = cell(cols,'phone','').replace(/[(),.!*%]/g, '');
      if(!name || !/^1\d{10}$/.test(phone)) { skipped++; continue; }
      if(seenPhone.has(phone)) continue; seenPhone.add(phone);

      // 归属顾问：只有管理角色能指定，且必须是真实在职员工；销售导入一律挂自己名下
      let ownerId = me.id;
      const ownerRaw = cell(cols,'owner');
      if(isAdmin() && ownerRaw){
        if(staffIds.has(String(ownerRaw))) ownerId = ownerRaw;
        else badOwner++;
      }

      const ptsRaw = cell(cols,'points'); const totalRaw = cell(cols,'total');
      const pts = numIn(ptsRaw, 0, 1000000, 0);
      const total = numIn(totalRaw, 0, 100000000, 0);
      if((ptsRaw !== null && pts === 0 && Number(String(ptsRaw).replace(/[,，\s¥$]/g,'')) !== 0) ||
         (totalRaw !== null && total === 0 && Number(String(totalRaw).replace(/[,，\s¥$]/g,'')) !== 0)) badNum++;

      items.push({ [S.cName]: name, [S.cPhone]: phone, gender: cell(cols,'gender'), member_card_no: cell(cols,'card_no'), wechat_id: cell(cols,'wechat'), native_place: cell(cols,'native'), address: cell(cols,'address'), [S.cLC]: cell(cols,'lc','潜客期'), [S.cRFM]: cell(cols,'rfm','未标注'), source: cell(cols,'source','自然进店'), anniversary: dateOnly(cell(cols,'anniversary')), birthday: dateOnly(cell(cols,'birthday')), budget: numIn(cell(cols,'budget'), 0, 100000000, null), [S.cTotal]: total, current_points: pts, [S.cLast]: dateOnly(cell(cols,'last')), [S.cReferrer]: cell(cols,'referrer') ? Number(cell(cols,'referrer')) || null : null, [S.cOwner]: ownerId });
    }
    
    if(!items.length){ toast('未解析到有效数据，请检查文件内容或表头', 'error'); return; } 
    if(items.length > 2000){ toast('单次导入上限 2000 条，请拆分文件后重试', 'error'); return; }
    
    // 把丢弃掉的行说清楚，别让人以为全导进去了
    const warns = [];
    if(skipped) warns.push(`跳过 ${skipped} 行（姓名或手机号不合规）`);
    if(badOwner) warns.push(`${badOwner} 行归属顾问 ID 无效，已改挂到您名下`);
    if(badNum) warns.push('部分积分/累计贡献超出范围或不是数字，已按 0 处理');
    if(warns.length) toast('数据校验：' + warns.join('；'), 'warning');
    
    toast('正在校验数据，请稍候...', 'warning'); const phones = [...seenPhone]; const existSet = new Set();
    for(let i = 0; i < phones.length; i += 200){
      const { data: ex } = await db.from(S.cust).select(S.cPhone).in(S.cPhone, phones.slice(i, i+200));
      (ex||[]).forEach(r => existSet.add(String(r[S.cPhone])));
    }
    const fresh = items.filter(x => !existSet.has(String(x[S.cPhone])));
    const dup = items.length - fresh.length;
    if(!fresh.length){ toast('待导入的 '+dup+' 条手机号已存在，未做任何写入', 'warning'); return; }
    const ok = await appConfirm('确认导入 '+fresh.length+' 条客户数据？'+(dup?('（已自动跳过重复手机号 '+dup+' 条）'):''), { title:'导入客户', okText:'导入' });
    if(!ok) return;

    let done = 0; const totalBatches = Math.ceil(fresh.length / 200);
    for(let i = 0; i < fresh.length; i += 200){
      const batch = fresh.slice(i, i+200); const currentBatch = Math.floor(i / 200) + 1;
      if (totalBatches > 1) toast(`正在保存：第 ${currentBatch}/${totalBatches} 批数据...`, 'warning');
      try{
        const { error: upErr } = await db.from(S.cust).insert(batch);
        if(upErr){ toast(`导入异常，第${currentBatch}批失败：${upErr.message}`, 'error'); return; }
        done += batch.length;
      }catch(ex){ toast(`导入中断，已成功${done}条，异常：${ex.message}`,'error'); return; }
    }
    if(done) toast(done === fresh.length ? ('✅ 导入成功 '+done+' 条'+(dup?('，跳过重复 '+dup+' 条'):'')) : ('已导入 '+done+'/'+fresh.length+' 条，其余未导入'), 'success');
    invalidateAllCaches(); loadCustomers();
  };
  reader.readAsArrayBuffer(file);
}

// ================== 5. 批量操作 ==================
function toggleAllCustSelect(master) {
  if (master && !master.checked) _custSelectAllMode = false; // 取消表头勾 = 同时清掉跨页全选
  const checks = document.querySelectorAll('.cust-row-check');
  checks.forEach(c => c.checked = !!(master && master.checked));
  updateCustBatchBar();
}
function clearCustSelectAll() {
  if (!_custSelectAllMode) return;
  _custSelectAllMode = false; _custBatchCtx = null;
  updateCustBatchBar();
}
// 按当前筛选一次性全选（跨页）：勾选范围 = 服务端筛选条件，而不是当前 DOM 的这 10 行
function selectAllFilteredCust() {
  if (_custTotalCount === 0) { toast('当前筛选没有客户', 'warning'); return; }
  _custSelectAllMode = true;
  _custBatchCtx = {
    kw: (document.getElementById('custSearch')?.value || '').trim(),
    lc: (document.getElementById('custLC') || {}).value || '',
    rfm: (document.getElementById('custRFM') || {}).value || '',
    src: (document.getElementById('custSource') || {}).value || '',
    group: _custGroup,
    drilling: !!_drillCustIds,
    sig: _custFilterSig
  };
  document.querySelectorAll('.cust-row-check').forEach(c => c.checked = true);
  const master = document.getElementById('custSelectAll'); if (master) master.checked = true;
  updateCustBatchBar();
}
function updateCustBatchBar() {
  const bar = document.getElementById('custBatchBar'); const countEl = document.getElementById('custSelectedCount');
  if (!bar || !countEl) return;
  const checked = document.querySelectorAll('.cust-row-check:checked').length;
  const totalTxt = _custTotalCount == null ? '?' : _custTotalCount;
  const n = _custSelectAllMode ? (_custTotalCount == null ? checked : _custTotalCount) : checked;
  const allBtn = document.getElementById('custSelectAllFilterBtn');
  if (allBtn) {
    allBtn.textContent = _custSelectAllMode
      ? `✅ 已按当前筛选全选 ${n} 位（点此取消）`
      : `☑️ 按当前筛选全选（${totalTxt} 位）`;
    allBtn.style.background = _custSelectAllMode ? '#1a73e8' : '#fff';
    allBtn.style.color = _custSelectAllMode ? '#fff' : '#1a73e8';
  }
  if (n > 0) {
    bar.style.display = 'flex';
    countEl.textContent = n + (_custSelectAllMode ? '（跨页全选）' : '');
  } else {
    // 超管即使没勾选也保留这条栏，否则「按当前筛选全选」按钮会被一起藏起来、点不到
    bar.style.display = isSuperAdmin() ? 'flex' : 'none';
    countEl.textContent = '0';
    const master = document.getElementById('custSelectAll'); if (master) master.checked = false;
  }
}
function toggleSelectAllFilteredCust() {
  if (_custSelectAllMode) { clearCustSelectAll(); return; }
  selectAllFilteredCust();
}
// 单行勾选：如果在「按筛选全选」状态下取消了一行，就自动退回普通勾选，避免误改全量
function onCustRowCheck(el) {
  if (_custSelectAllMode && el && !el.checked) { _custSelectAllMode = false; _custBatchCtx = null; }
  updateCustBatchBar();
}
// 把「勾选 / 跨页全选」解析成真正要改的 id 列表（全选状态下去服务端取，最多 2 万条保护）
async function _resolveBatchCustIds() {
  if (!_custSelectAllMode) {
    return Array.from(document.querySelectorAll('.cust-row-check:checked')).map(c => Number(c.value));
  }
  if (_drillCustIds && _drillCustIds.size) return [..._drillCustIds].map(Number);
  const ids = []; const pageSize = 1000;
  for (let p = 0; p < 20; p++) {
    let q = db.from(S.cust).select('id');
    q = applyCustFilters(q, _custBatchCtx);
    const { data, error } = await q.range(p * pageSize, p * pageSize + pageSize - 1);
    if (error) throw error;
    const got = (data || []).map(r => Number(r.id));
    ids.push(...got);
    if (got.length < pageSize) break;
  }
  return ids;
}
async function openBatchEditCust() {
  if (!isSuperAdmin()) { toast('权限不足，仅超级管理员可操作', 'error'); return; }
  let ids;
  if (_custSelectAllMode && _drillCustIds) {
    // 下钻集合本身就在内存里（Set），直接用它；否则会退化成只改当前页 10 条
    ids = [..._drillCustIds].map(Number).filter(v => Number.isFinite(v));
    if (!ids.length) return;
  } else if (_custSelectAllMode) {
    ids = null; // 服务端直接按筛选条件改，不逐条发 id
    if (_custTotalCount === 0) return;
  } else {
    const checked = document.querySelectorAll('.cust-row-check:checked'); if (checked.length === 0) return;
    ids = Array.from(checked).map(c => Number(c.value));
  }
  const targetCount = _custSelectAllMode ? (ids === null ? (_custTotalCount == null ? '?' : _custTotalCount) : ids.length) : ids.length;
  if (!_staffRows || !_staffRows.length) await loadStaffCache();
  await loadAllTags();

  const staffOpts = (_staffRows || []).filter(s => s[S.sRole] === '销售顾问' || s[S.sRole] === '店长').map(s => `<option value="${s[S.sUserId]}">${esc(s[S.sName])}（${esc(s[S.sRole])}）</option>`).join('');
  const tagOpts = (_allTags || []).map(t => `<option value="${t.id}">${esc(t.name)} (${esc(t.category)})</option>`).join('');

  openFormDrawer({
    title: `✏️ 批量修改客户 (${targetCount} 位)`, submitText: '确认批量修改', accent: '#1a73e8',
    onConfirm: async () => {
      const newOwner = document.getElementById('batchOwner').value;
      const newVisitor = document.getElementById('batchVisitor').value;
      const newSource = document.getElementById('batchSource').value;
      const newNativePlace = document.getElementById('batchNativePlace').value.trim();
      const newTagId = document.getElementById('batchTag').value;

      if (!newOwner && !newVisitor && !newSource && !newNativePlace && !newTagId) { toast('请至少选择或填写一项要修改的内容', 'warning'); return; }
      const ok = await appConfirm(`确认将${_custSelectAllMode ? '「当前筛选全部」' : '选中的'} ${targetCount} 位客户资料进行批量修改？\n${newTagId ? '注意：标签操作将追加，不会覆盖原有标签。' : ''}`, { title: '批量修改', okText: '确认执行' });
      if (!ok) return;

      const btn = document.querySelector('.btn-primary'); if (btn) { btn.disabled = true; btn.textContent = '处理中...'; }
      try {
        const updateData = {};
        if (newOwner) updateData[S.cOwner] = newOwner;
        if (newVisitor) updateData.last_visit_staff_id = newVisitor;
        if (newSource) updateData.source = newSource;
        if (newNativePlace) updateData.native_place = newNativePlace;

        // 跨页全选且非下钻：一条带筛选条件的 UPDATE 直接改服务端，不用逐条发 id
        if (Object.keys(updateData).length > 0) {
          if (ids === null) {
            let uq = db.from(S.cust).update(updateData);
            uq = applyCustFilters(uq, _custBatchCtx);
            const { error } = await uq;
            if (error) throw error;
          } else {
            for (let i = 0; i < ids.length; i += 50) {
              const chunk = ids.slice(i, i + 50);
              const { error } = await db.from(S.cust).update(updateData).in('id', chunk);
              if (error) throw error;
            }
          }
        }

        if (newTagId) {
          if (!ids) ids = await _resolveBatchCustIds(); // 标签要按人插，先取回 id
          for (let i = 0; i < ids.length; i += 200) {
            const chunk = ids.slice(i, i + 200);
            const { data: existingTags } = await db.from('customer_tags').select('customer_id, tag_id').in('customer_id', chunk).eq('tag_id', Number(newTagId));
            const have = new Set((existingTags || []).map(et => Number(et.customer_id)));
            const insertData = chunk.filter(cid => !have.has(Number(cid))).map(cid => ({ customer_id: Number(cid), tag_id: Number(newTagId) }));
            if (insertData.length > 0) { const { error: tagErr } = await db.from('customer_tags').insert(insertData); if (tagErr) throw tagErr; }
          }
        }

        await logAudit('BATCH_EDIT_CUSTOMERS', 'multiple', `批量修改了${targetCount}位客户${_custSelectAllMode ? '（按筛选全选）' : ''}`, { updateData, tagId: newTagId, scope: _custSelectAllMode ? 'filtered' : 'picked' });
        toast(`✅ 成功批量修改 ${targetCount} 位客户`, 'success');
        _custSelectAllMode = false; _custBatchCtx = null;
        closeFormDrawer(); _custTagMap = {}; loadCustomers();
      } catch (e) { toast('批量修改失败：' + e.message, 'error'); if (btn) { btn.disabled = false; btn.textContent = '确认批量修改'; } }
    },
    body: `
      <div style="background:var(--warn-bg); color:var(--warn); padding:12px; border-radius:8px; margin-bottom:16px; font-size:13px; line-height:1.5;">
        ⚠️ 你正在批量修改 <b>${targetCount}</b> 位客户的资料${_custSelectAllMode ? '（已按当前筛选跨页全选）' : ''}。<br>留空的输入框或下拉框将<b>保持原样不变</b>。
      </div>
      <div class="fg-row">
        <div class="fg"><label>修改归属销售</label><select id="batchOwner"><option value="">-- 不修改 --</option>${staffOpts}</select></div>
        <div class="fg"><label>修改最近接待人</label><select id="batchVisitor"><option value="">-- 不修改 --</option>${staffOpts}</select>
          <div style="font-size:11px;color:var(--text-6);margin-top:4px;line-height:1.4;">接待顾问仅供追溯最近接待，不决定归属</div></div>
      </div>
      <div class="fg-row">
        <div class="fg"><label>修改客户来源</label><select id="batchSource"><option value="">-- 不修改 --</option><option value="自然进店">自然进店</option><option value="老带新">老带新</option><option value="朋友圈/小红书">朋友圈/小红书</option><option value="商场引流">商场引流</option><option value="其他">其他</option></select></div>
        <div class="fg"><label>修改籍贯</label><input id="batchNativePlace" placeholder="留空则不修改，如：浙江温州"></div>
      </div>
      <div class="fg">
        <label>批量追加标签 (不会覆盖原有标签)</label>
        <select id="batchTag"><option value="">-- 不追加标签 --</option>${tagOpts}</select>
      </div>
    `
  });
}

// ================== 6. 360° 画像 ==================
async function openProfileVisitRecord(custId, preset){
  const c = preset || (window._customers||[]).find(x => String(x.id) === String(custId)) || (_tempVisitCust && String(_tempVisitCust.id) === String(custId) ? _tempVisitCust : null);
  let custDisplay = '';
  if(c){
    const nameVal = c.name || c[S.cName] || ('客户'+custId);
    const phoneVal = c.phone || c[S.cPhone] || '';
    custDisplay = phoneVal ? `${nameVal}（${phoneVal}）` : nameVal;
  } else custDisplay = '客户'+custId;

  closeSearchModal(); closeDrawer('profileMask','profileDrawer');
  openModal('临时接待登记', `
    <div style="background:var(--warn-bg);padding:12px;border-radius:8px;margin-bottom:16px;font-size:13px;color:var(--warn);">当前为临时接待模式（客户归属不变），仅登记最近接待记录。</div>
    <div class="fg"><label>客户</label><input value="${esc(custDisplay)}" disabled></div>
    <div class="fg-row">
      <div class="fg"><label>接待日期</label><input id="tmpvDate" type="date" value="${todayLocal()}"></div>
      <div class="fg"><label>接待方式</label><select id="tmpvType"><option>到店接待</option><option>电话</option><option>微信</option></select></div>
    </div>
    <div class="fg"><label>沟通内容</label><textarea id="tmpvContent" rows="3" placeholder="记录本次接待要点..."></textarea></div>
    <button class="btn-primary" style="width:100%;padding:12px;" onclick="saveTempVisitRecord(${custId})">保存接待记录</button>
  `);
}

async function saveTempVisitRecord(custId){
  const visitorId = me.id; const visitDate = document.getElementById('tmpvDate').value || todayLocal();
  const type = document.getElementById('tmpvType').value; const content = document.getElementById('tmpvContent').value.trim();
  // 与 saveVisitRecord 同一条通道：归属不是自己时，只有函数能安全地改「最近接待」
  const { error: rpcErr } = await db.rpc('fn_save_followup', {
    p_customer_id: Number(custId), p_visit_date: visitDate, p_type: type, p_content: content
  });
  if (rpcErr) {
    if (rpcErr.code === '42883' || /fn_save_followup/.test(rpcErr.message || '')) {
      const payload = { customer_id: Number(custId), created_by: visitorId, created_at: new Date().toISOString(), visit_date: visitDate, type, content };
      const { error } = await db.from(S.visit).insert([payload]);
      if(error){ toast('保存失败：'+error.message, 'error'); return; }
      const { error: upErr } = await db.from(S.cust).update({ last_visit_staff_id: visitorId, [S.cLast]: visitDate }).eq('id', Number(custId));
      if (upErr) warn('最近接待更新失败，接待记录已保存：', upErr.message);
    } else {
      toast('保存失败：' + rpcErr.message, 'error'); return;
    }
  }
  const _closedSop2 = await sopCloseOneByFollowup(custId, visitDate);
  closeModal();
  toast(_closedSop2
    ? `接待记录已保存 · 同步完成 SOP：${String(_closedSop2.task_name || '').slice(0, 16)}`
    : '接待记录已保存（归属不变）', 'success');
  openProfile(custId, true);
}

function getProfileActionButtons(c) {
  const custId = c.id;
  const isMine = String(c[S.cOwner] || c.owner_id) === String(me && me.id);
  const canNormal = isMine || isAdmin();
  const followAction = canNormal ? `document.querySelector('.record-form')?.scrollIntoView({behavior:'smooth',block:'center'})` : `openProfileVisitRecord('${custId}')`;

  const pillMine = (bg) => `flex:1;min-width:110px;padding:8px 6px;border:none;border-radius:999px;background:${bg};color:#fff;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;box-shadow:0 2px 4px rgba(0,0,0,.08);`;
  const pillForeign = `flex:1;min-width:110px;padding:8px 6px;border:none;border-radius:999px;background:#f2994a;color:#fff;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;box-shadow:0 2px 4px rgba(242,153,74,.15);`;
  // 「去微信 / 去企微」统一放在下方跟进表单里（和「AI 生成话术」并排），顶部不再重复
  const mineButtons = `
    <button onclick="routeOrderByOwnership('${custId}')" style="${pillMine('#22c55e')}">🧾 为此客户开单</button>
    <button onclick="${followAction}" style="${pillMine('#0ea5e9')}">📝 接待登记</button>
    <button onclick="viewOrdersForCust('${custId}')" style="${pillMine('#f59e0b')}">📋 查看订单</button>
    <button onclick="openAddTicketLazy('${custId}')" style="${pillMine('#f97316')}">🛠️ 售后工单</button>
    <button onclick="openReminderDialog('${custId}')" style="${pillMine('var(--purple-2)')}">📌 加提醒</button>
  `;
  const foreignButtons = `
    <button onclick="routeOrderByOwnership('${custId}')" style="${pillForeign}">🧾 为此客户开单</button>
    <button onclick="${followAction}" style="${pillForeign}">📝 接待登记</button>
    <button onclick="viewOrdersForCust('${custId}')" style="${pillForeign}">📋 查看订单</button>
    <button onclick="openAddTicketLazy('${custId}')" style="${pillForeign}">🛠️ 售后工单</button>
    <button onclick="openReminderDialog('${custId}')" style="${pillForeign}">📌 加提醒</button>
  `;

  const wrapStyle = `display:flex;gap:8px;margin-top:16px;width:100%;flex-wrap:wrap;`;
  return canNormal ? `<div style="${wrapStyle}">${mineButtons}</div>` : `<div style="${wrapStyle}">${foreignButtons}</div>`;
}

async function routeOrderByOwnership(custId, preset){
  const c = preset || (window._customers||[]).find(x => String(x.id) === String(custId));
  const owner = c ? (c.owner_id != null ? c.owner_id : c[S.cOwner]) : null;
  const isMine = String(owner) === String(me && me.id);
  const canNormal = isMine || isAdmin();
  closeSearchModal(); closeDrawer('profileMask','profileDrawer');

  if(canNormal){
    if(c) _profileCust = c;
    toast(isMine ? '该客户归属本人，按正常单/跟进单开单' : '管理员权限，按正常单开单', 'success');
    if(c){
      _prefillCustInfo = { id: custId, nameVal: c.name || c[S.cName] || '未填写', phoneVal: c.phone || c[S.cPhone] || '', pts: Number(c.current_points || 0) };
    }
    await openAddOrderLazy(custId, null, true);
  } else {
    const ownerName = (c && c.owner_name) ? c.owner_name : '他人';
    toast('该客户归属「'+ownerName+'」，已按临时接待登记', 'warning');
    openProfileVisitRecord(custId);
  }
}

async function openAddOrderForTempCust(custId, preset){
  if (typeof _ensureOrderDetail === 'function') await _ensureOrderDetail();
  const _tc = preset || (window._customers||[]).find(x => String(x.id) === String(custId)) || (window._tempVisitCust && String(window._tempVisitCust.id) === String(custId) ? window._tempVisitCust : null);
  const custName = _tc ? (_tc.name || _tc[S.cName] || ('客户'+custId)) : ('客户'+custId); const custPhone = _tc ? (_tc.phone || _tc[S.cPhone] || '') : '';
  closeDrawer('profileMask','profileDrawer'); closeModal(); _profileFromCloud = true; _tempVisitCust = { id: custId, name: custName, phone: custPhone };
  
  openSearchModal('🧾 临时接待开单（业绩归本人）', `
    <div style="background:var(--warn-bg);padding:12px;border-radius:8px;margin-bottom:16px;font-size:13px;color:var(--warn);">临时接待模式：客户归属保持不变，本单业绩归当前接待人。</div>
    <div class="fg"><label>客户（已锁定）</label><input value="${esc(custName)} (${esc(custPhone||'')})" disabled></div>
    <div class="fg"><label>订单日期</label><input id="oDate" type="date" value="${todayLocal()}"></div>
    <div style="margin:16px 0 8px;font-weight:700;font-size:14px;">📦 商品明细</div>
    <div id="orderItemsContainer"></div>
    <button class="link-btn blue" style="margin-bottom:12px;" onclick="addOrderItemRow()">+ 添加商品</button>
    <div style="margin-top:16px;padding:12px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;">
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
          <input id="oUsePoints" type="number" min="0" step="1" value="0" oninput="calcOrderTotal()">
        </div>
        <div class="fg" style="margin:0;">
          <label>抵扣金额(元)</label>
          <input id="oPointsDiscount" type="number" readonly value="0" style="background:#f9f9f9;">
        </div>
      </div>
    </div>
    <div class="fg-row" style="margin-top:12px;padding-top:12px;border-top:1px dashed var(--line-3);">
      <div class="fg"><label>备注</label><input id="oRemark" placeholder="选填"></div>
      <div class="fg">
        <label>抹零方式</label>
        <select id="oRoundMode" onchange="onRoundModeChange()">
          <option value="none" selected>不抹零(保留小数)</option>
          <option value="down">向下取整·抹零(手动)</option>
          <option value="up">向上取整·进位(手动)</option>
          <option value="round">四舍五入(自动)</option>
        </select>
      </div>
    </div>
    <div class="fg-row" id="oRoundAmountWrap" style="display:none;">
      <div class="fg">
        <label>抹零 / 进位金额(元)</label>
        <input id="oRoundAmount" type="text" min="0" value="0" oninput="formatMoneyInput(this,2);calcOrderTotal();">
      </div>
      <div class="fg"></div>
    </div>
    <div style="margin-top:12px; padding:10px 12px; background:var(--danger-bg); border:1px solid #fce4ec; border-radius:8px;">
      <label style="display:flex; align-items:center; gap:8px; margin:0; cursor:pointer;">
        <input type="checkbox" id="chkSpecialPrice">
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
        <span id="oTotalLabel">订单实收：</span><input id="oTotal" type="number" readonly style="width:120px;text-align:right;font-size:20px;font-weight:800;color:var(--danger);background:transparent;border:none;padding:0;">
      </label>
      <div id="oNegativeHint" style="display:none;font-size:12px;color:#b45309;margin-top:6px;">⚠️ 旧料价值超过货款，本单为负单，差额需退给客户</div>
    </div>
    <button class="btn-primary" style="width:100%;padding:12px;font-size:14px;margin-top:12px;" onclick="saveTempOrder(${custId})">创建订单（业绩归本人）</button>
  `, async () => {
    addOrderItemRow();
    // 积分抵现要读客户当前积分；客户归属他人时 RLS 可能读不到，读不到就按 0 显示（不会放行超额抵扣）
    try {
      const { data: cp } = await db.from('customers').select('current_points').eq('id', Number(custId)).maybeSingle();
      const el = document.getElementById('oAvailablePoints');
      if (el) el.textContent = String(Number(cp?.current_points || 0));
    } catch (e) { warn('[临时开单] 读取客户积分失败', e.message); }
  });
}

async function saveTempOrder(custId){
  if(_orderSubmitting){ toast('订单提交中，请勿重复点击', 'warning'); return; }
  const { data: tempCustCheck, error: checkErr } = await db.from('customers').select('id').eq('id', Number(custId)).maybeSingle();
  if(checkErr || !tempCustCheck){ toast('客户不存在，无法创建订单','error'); return; }
  const orderDate = document.getElementById('oDate')?.value;
  if(!orderDate || isNaN(new Date(orderDate).getTime())){ toast('请选择有效订单日期', 'error'); return; }
  
  const remark = document.getElementById('oRemark')?.value?.trim() || null;
  const collected = collectOrderItemsFromDOM();
  if(!collected) return;
  const { items, totalAmount } = collected;

  // 特价审批：与正式开单同一套规则（低折扣/大克减自动触发 + 手动勾选）
  let autoSpecial = false;
  items.forEach(it => {
    if (it.pricing_mode === 'piece' && it.discount_rate < _auditDiscountPiece) autoSpecial = true;
    else if (it.pricing_mode === 'weight' && it.gram_discount >= _auditDiscountWeight) autoSpecial = true;
  });
  const isSpecialAudit = autoSpecial || (document.getElementById('chkSpecialPrice')?.checked ?? false);
  if (isSpecialAudit && !remark) {
    toast('⚠️ 此单触发了特价审批，必须在【备注】中填写特价原因！', 'warning');
    const rEl = document.getElementById('oRemark');
    if (rEl) { rEl.style.border = '2px solid #d93025'; rEl.style.backgroundColor = '#fff5f5'; rEl.focus(); }
    return;
  }
  if (isSpecialAudit) toast('⚠️ 该订单包含低折扣/大克减，已标记为特价单，请等待店长重点审批。', 'warning');

  _orderSubmitting = true;
  const btn = document.querySelector('#searchModalBody .btn-primary') || document.querySelector('.btn-primary');
  const origBtnText = btn ? btn.textContent : '';
  if(btn){ btn.disabled = true; btn.textContent = '提交中...'; }

  try{
    const session = await db.auth.getSession(); const token = session.data.session?.access_token;
    const tradeWeight = window._currentTradeInWeight || 0;
    const tradeAmount = getTradeInTotal();
    // 抹零口径与正式开单保持一致：方式（不抹/手动抹/手动进位/四舍五入）+ 金额，上限由 _maxRoundAmount 控制
    const roundMode = document.getElementById('oRoundMode')?.value || 'none';
    const roundManual = parseFloat(document.getElementById('oRoundAmount')?.value) || 0;
    const usePoints = parseInt(document.getElementById('oUsePoints')?.value) || 0;
    const pointsDiscountAmount = parseFloat(document.getElementById('oPointsDiscount')?.value) || 0;
    const baseAmount = Math.round((totalAmount - tradeAmount - pointsDiscountAmount) * 100) / 100;
    const isNeg = baseAmount < -0.005;
    const actualAmount = computeRoundedAmount(baseAmount, isNeg ? 'none' : roundMode, roundManual, true);
    const roundingAmount = Math.round((baseAmount - actualAmount) * 100) / 100;
    const roundingStrategy = isNeg ? 'none' : roundMode;

    const bodyPayload = {
      module: "orders", action: "create", customer_id: Number(custId),
      order_data: {
        order_no: null, order_date: orderDate, total_amount: actualAmount, original_amount: totalAmount,
        rounding_amount: roundingAmount, rounding_strategy: roundingStrategy, trade_in_weight: tradeWeight, trade_in_amount: tradeAmount,
        trade_in_details: window._currentTradeInDetails || [], points_deducted: usePoints, points_discount_amount: pointsDiscountAmount,
        status: "pending_review", remark: remark, staff_user_id: me.id, is_special_audit: isSpecialAudit,
        // 临时接待单「业绩归本人」必须显式写业绩分配：审核通过时触发器靠这个数组生成提成快照，
        // 漏了它这张单就是「已完成但没有任何提成」，详情页只会给一条读不到快照的提示。
        commissions: [{ staff_user_id: me.id, commission_rate: 100, commission_amount: Math.max(0, Math.round((totalAmount - tradeAmount) * 100) / 100), role: 'main' }]
      },
      items: items
    };

    const res = await fetch(`${_sbClient_URL}/functions/v1/app_api`, {
      method:'POST', headers: { 'Content-Type':'application/json', 'Authorization': `Bearer ${token}` }, body: JSON.stringify(bodyPayload)
    });

    const ret = await res.json();
    if(ret.error || !res.ok) throw new Error(ret.error || '请求失败');
    if(!ret.order?.id) throw new Error('缺少订单ID');

    // 特价标记：老版 create_order_with_items 不写 is_special_audit，
    // 提交后回读一次，没落库就明确报出来（跑过 db\fix_create_order_special_audit_20261215.sql 后即正常）
    if (isSpecialAudit) {
      try {
        const { data: chk } = await db.from('orders').select('is_special_audit').eq('id', ret.order.id).maybeSingle();
        if (chk && chk.is_special_audit !== true) {
          warn('[临时开单] is_special_audit 未写入，尝试回写补齐');
          const { error: upErr } = await db.from('orders').update({ is_special_audit: true }).eq('id', ret.order.id);
          if (upErr) {
            warn('[临时开单] 回写失败', upErr.message);
            toast('订单已创建，但「特价审批」标记没写进库（需执行 db\\fix_create_order_special_audit_20261215.sql），请提醒店长手工核价', 'warning');
          } else {
            log('[临时开单] 已回写 is_special_audit=true, order_id=', ret.order.id);
          }
        }
      } catch (e) { warn('[临时开单] 特价标记回读失败', e.message); }
    }

    closeSearchModal(); toast('临时接待订单已创建，业绩归本人！', 'success'); invalidateOrderCache();
    if (typeof loadOrders === 'function') loadOrders();
    if (_profileCust && String(_profileCust.id) === String(custId)) openProfile(custId, _profileFromCloud);
    _profileFromCloud = false;
  } catch(e) { toast('创建订单失败：'+ (e?.message||'未知错误'), 'error'); } 
  finally { _orderSubmitting = false; if(btn){ btn.disabled = false; btn.textContent = origBtnText; } }
}

async function openProfile(id, fromCloud, preset){
  _profileFromCloud = !!fromCloud; if(!_profileFromCloud){ _tempVisitCust = null; } const sid = String(id);
  // preset：云函数已查到的客户对象。跨归属客户走 DB 会因 RLS 读不到，
  // 用 preset 直接渲染，避免写进 window._customers 污染客户列表数据源
  let c = preset || (window._customers||[]).find(x => String(x.id) === sid);
  if(!c){ const { data: cd, error: ce } = await db.from(S.cust).select('*').eq('id', sid).maybeSingle(); if(ce || !cd){ toast('客户不存在', 'error'); return; } c = cd; const arr = window._customers || (window._customers = []); if(!arr.find(x => String(x.id) === sid)) arr.push(c); }
  // 云端预设 / 精简查询返回的对象可能缺 phone、wechat_id、member_card_no 等列，
  // 画像里会全部显示成'-'，微信跳转也拿不到号码。缺字段（undefined，不是空串）时补一次全量查询
  if (c && (c.phone === undefined || c.member_card_no === undefined || c.wechat_id === undefined
            || c.birthday === undefined || c.current_points === undefined || c.category_prefs === undefined)) {
    try {
      const { data: full } = await db.from(S.cust).select('*').eq('id', sid).maybeSingle();
      if (full) {
        c = Object.assign({}, c, full);
        // 同步回列表数据源，避免后续开单/跳转仍用那个不完整的对象
        const _list = window._customers || [];
        const _idx = _list.findIndex(x => String(x.id) === sid);
        if (_idx >= 0) _list[_idx] = c;
      }
    } catch (e) { warn('画像补全客户资料失败', e); }
  }
  _profileCust = c; const custIdNum = Number(sid); const custIdForQuery = isNaN(custIdNum) ? sid : custIdNum;
  
  // 商品图库（懒加载）：画像「买过的商品」需要用它把订单商品名匹配到图片；失败不影响画像打开
  const _productReady = (async () => {
    try {
      if (typeof loadProductCatalogForProfile !== 'function' && typeof ensureScript === 'function' && typeof _lazyPageModule !== 'undefined' && _lazyPageModule.products) {
        await ensureScript(_lazyPageModule.products);
      }
      if (typeof loadProductCatalogForProfile === 'function') await loadProductCatalogForProfile();
    } catch (e) { warn('商品图库加载失败', e && e.message); }
  })();

  const [visitRes, orderRes, sopRes, tagRes, ticketRes, aftersaleRes, suppSetRes] = await Promise.all([
    db.from(S.visit).select('*').eq('customer_id', sid).order('created_at', { ascending: false }),
    db.from('orders').select('*').eq('customer_id', custIdForQuery).order('created_at', { ascending: false }),
    db.from('sop_tasks').select('*').eq('customer_id', custIdForQuery).eq('status','待完成').order('task_date', { ascending: false }).limit(3),
    db.from('customer_tags').select('tag_id, tags(name,category)').eq('customer_id', custIdForQuery),
    db.from('after_sales_tickets').select('*').eq('customer_id', custIdForQuery).order('created_at', { ascending: false }),
    db.from('aftersale_orders').select('*').eq('customer_id', custIdForQuery).order('created_at', { ascending: false }),
    db.from('system_settings').select('key,value').in('key', ['cust_supplement_days', 'auto_transfer_visit_times', 'auto_transfer_window_days']),
    _productReady
  ]);
  
  _profileTickets = ticketRes.data || []; 
  _profileAftersales = aftersaleRes.data || []; 
  _profileVisits = ((visitRes.data)||[]).filter(x => x.source !== 'system_order'); 
  _profileOrders = ((orderRes.data)||[]).filter(o => o.status !== '已取消' && o.status !== 'cancelled'); 
  _profileSops = sopRes.data || [];
  { const smap = {}; ((suppSetRes && suppSetRes.data) || []).forEach(r => { smap[r.key] = r.value; });
    const rawDays = smap['cust_supplement_days'];
    const nDays = (rawDays !== null && rawDays !== undefined && rawDays !== '' && Number.isFinite(Number(rawDays))) ? Number(rawDays) : 30;
    _supplementDays = nDays;
    const rawN = smap['auto_transfer_visit_times'];
    _autoTransferN = (rawN !== null && rawN !== undefined && rawN !== '' && Number.isFinite(Number(rawN))) ? Number(rawN) : 3;
    const rawW = smap['auto_transfer_window_days'];
    _autoTransferWindow = (rawW !== null && rawW !== undefined && rawW !== '' && Number.isFinite(Number(rawW))) ? Number(rawW) : 90;
    // 非归属销售补充资料：有资格 = 我是最近接待人 或 近 N 天内给该客户成过单
    _supplementEligible = false;
    const ownerIdStr = String(c[S.cOwner] || c.owner_id || '');
    if (isSales() && ownerIdStr !== String(me.id) && nDays > 0) {
      const sinceStr = localDateStr(new Date(Date.now() - nDays * 86400000));
      _supplementEligible = String(c.last_visit_staff_id || '') === String(me.id)
        || _profileOrders.some(o => String(o.staff_user_id || '') === String(me.id)
             && ['已完成', 'completed'].includes(o.status)
             && !o.is_deleted
             && String(o.order_date || (o.created_at || '').slice(0, 10)) >= sinceStr);
    }
  }
  // 登记一份，详情弹窗 / 复制完成只拿得到 id，靠这张表回查
  window._sopTaskMap = window._sopTaskMap || {};
  _profileSops.forEach(t => { if(t && t.id) window._sopTaskMap[String(t.id)] = t; });
  c._tags = tagRes.error ? [] : ((tagRes.data)||[]).filter(x => x.tags).map(x => ({ id: x.tag_id, name: x.tags.name, category: x.tags.category }));
  
  if(_profileOrders.length){ const oIds = _profileOrders.map(o => o.id); const { data: oiData } = await db.from('order_items').select('order_id,product_name,product_moldno,quantity,subtotal').in('order_id', oIds); _profileOrderItems = oiData || []; }
  else { _profileOrderItems = []; }
  
  renderProfile(); openDrawer('profileMask','profileDrawer');
}

async function loadPointsHistory(customerId, containerId){
  const box = document.getElementById(containerId); if(!box) return; box.innerHTML = '<div style="text-align:center;padding:10px;color:var(--text-5);font-size:12px;">加载中...</div>';
  const { data, error } = await db.from('points_history').select('*').eq('customer_id', Number(customerId)).order('created_at', { ascending: false }).limit(20);
  if(error || !data || !data.length){ box.innerHTML = '<div style="text-align:center;padding:10px;color:#bbb;font-size:12px;">暂无积分记录</div>'; return; }
  box.innerHTML = data.map(r => { const isPlus = r.change_amount > 0; const bal = r.balance_after != null ? `<span style="color:#bbb;font-weight:400;margin-left:6px;">余${r.balance_after}</span>` : ''; return `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--bg-3);font-size:12px;"><div style="flex:1;min-width:0;"><span style="color:var(--text-8);">${esc(r.reason)}</span><span style="color:#bbb;margin-left:8px;">${dateStr(r.created_at)}</span></div><div style="font-weight:700;color:${isPlus?'var(--success)':'var(--danger)'};flex-shrink:0;">${isPlus?'+':''}${r.change_amount}${bal}</div></div>`; }).join('');
}

function renderProfile(){
  const c = _profileCust, v = _profileVisits; 
  const owner = (_staffRows||[]).find(x => x.user_id === c[S.cOwner]); 
  const recentStaff = c.last_visit_staff_id ? (_staffRows||[]).find(x => x.user_id === c.last_visit_staff_id) : null; 
  const d = daysSince(c[S.cLast]); 
  const tagObjs = Array.isArray(c._tags) ? c._tags : [];

  const tagsHtml = tagObjs.length ? (() => { 
    const shown = tagObjs.slice(0,8).map(t => `<span class="tag tag-source">${esc(t.name)}</span>`).join(''); 
    const hiddenTags = tagObjs.slice(8); 
    const hiddenHtml = hiddenTags.length ? `<span id="moreTags" style="display:none;">${hiddenTags.map(t => `<span class="tag tag-source">${esc(t.name)}</span>`).join('')}</span><span class="tag tag-source" style="cursor:pointer;background:var(--brand-bg);color:var(--brand);" onclick="var h=document.getElementById('moreTags');var b=this;if(h.style.display==='none'){h.style.display='';b.textContent='收起';}else{h.style.display='none';b.textContent='展开全部(+${hiddenTags.length})';}">展开全部(+${hiddenTags.length})</span>` : ''; 
    return `<div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">${shown}${hiddenHtml}</div>`; 
  })() : '-';

  const prefHtml = (() => {
    const p = c.category_prefs;
    if (!p || typeof p !== 'object') return '<span style="color:var(--text-5);font-size:12px;">暂无成交数据</span>';
    const cats = p.categories || {}, mats = p.materials || {}, pr = p.pricing || {};
    const chip = (txt, fg, bg) => `<span style="display:inline-block;padding:2px 10px;border-radius:12px;font-size:12px;font-weight:600;background:var(${bg});color:var(${fg});margin:0 6px 6px 0;">${txt}</span>`;
    const chips = (obj, fg, bg) => Object.entries(obj)
      .sort((a, b) => (b[1]?.count || 0) - (a[1]?.count || 0))
      .map(([k, val]) => chip(`${esc(k)} ×${val?.count || 0}`, fg, bg))
      .join('');
    const catStr = chips(cats, '--brand', '--brand-bg');
    const matStr = chips(mats, '--warn', '--warn-bg');
    const piece = Number(pr.piece || 0), weight = Number(pr.weight || 0);
    let prStr = '';
    if (piece) prStr += chip(`计件 ×${piece}`, '--success', '--success-bg');
    if (weight) prStr += chip(`计价(克重) ×${weight}`, '--purple', '--purple-bg');
    if (!catStr && !matStr && !prStr) return '<span style="color:var(--text-5);font-size:12px;">暂无成交数据</span>';
    return `<div style="line-height:1.9;">
      ${catStr ? `<div><span style="color:var(--text-5);font-size:12px;margin-right:6px;">品类</span>${catStr}</div>` : ''}
      ${matStr ? `<div><span style="color:var(--text-5);font-size:12px;margin-right:6px;">材质</span>${matStr}</div>` : ''}
      ${prStr ? `<div><span style="color:var(--text-5);font-size:12px;margin-right:6px;">方式</span>${prStr}</div>` : ''}
    </div>`;
  })();

  let boughtHtml = '';
  try {
    boughtHtml = (typeof buildPurchasedProductsHtml === 'function')
      ? buildPurchasedProductsHtml(_profileOrders, _profileOrderItems)
      : '<span style="color:var(--text-5);font-size:12px;font-weight:400;">暂无商品图库</span>';
  } catch (e) { warn('渲染买过的商品失败', e && e.message); boughtHtml = '<span style="color:var(--text-5);font-size:12px;font-weight:400;">暂无商品信息</span>'; }

  const pts = Number(c.current_points)||0; 
  const totalPts = Number(c.total_points_earned)||0; 
  const orderCnt = Number(c.order_count)||_profileOrders.length||0;
  
  const followups = v.map(x => ({ _type:'visit', date: x.visit_date||x.created_at, data: x }));
  const orders = _profileOrders.map(o => { const items = _profileOrderItems.filter(oi => oi.order_id === o.id); return { _type:'order', date: o.order_date||o.created_at, data: o, items }; });
  const tickets = (_profileTickets || []).map(t => ({ _type:'ticket', date: t.created_at, data: t }));
  const aftersales = (_profileAftersales || []).map(a => ({ _type:'aftersale', date: a.created_at, data: a }));
  
  const allTimeline = [...followups, ...orders, ...tickets, ...aftersales].sort((a,b) => new Date(b.date) - new Date(a.date));
  
  const followCount = v.length; 
  const orderCount = _profileOrders.length; 
  const firstOrderDate = orders.length ? new Date(Math.min(...orders.map(o => new Date(o.date)))) : null; 
  let dividerShown = false;

  const timeline = allTimeline.length ? allTimeline.map(item => {
    if(item._type === 'ticket'){ 
      const t = item.data; 
      const _tst = { pending:['#f9ab00','待接单','#fff8e1'], processing:['#1a73e8','维修中','#f4f8fe'], ready:['#8b5cf6','待取件','#f5f0ff'], completed:['#1e8e3e','已完成','#e6f4ea'], cancelled:['#9aa0a6','已作废','#f1f3f4'] };
      const _st = _tst[t.status] || ['#f9ab00', (t.status||'待接单'), '#fff8e1'];
      const _fee = Number(t.repair_fee||0);
      const _isReady = t.status === 'ready';
      const _wait = (_isReady && t.finished_at) ? Math.floor((Date.now()-new Date(t.finished_at))/86400000) : 0;
      const _over = _isReady && _wait>=7;
      let _actBtn = '';
      if(t.status==='pending') _actBtn = `<button class="link-btn blue" style="font-size:11px;flex-shrink:0;" onclick="profileTicketAction(${t.id},'accept')">接单</button>`;
      else if(t.status==='processing') _actBtn = `<button class="link-btn green" style="font-size:11px;flex-shrink:0;" onclick="profileTicketAction(${t.id},'finish')">完工</button>`;
      else if(_isReady) _actBtn = `<button class="link-btn" style="font-size:11px;color:var(--purple-2);flex-shrink:0;" onclick="profileTicketAction(${t.id},'complete')">取件</button>`;
      return `<div class="timeline-item">
        <div class="timeline-date" style="color:${_st[0]};">${dateStr(item.date)} · 售后工单</div>
        <div class="timeline-card" style="border-left:3px solid ${_st[0]};background:${_st[2]};padding:8px 12px;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div style="flex:1;min-width:0;font-size:13px;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <b style="color:${_st[0]};">${esc(t.ticket_type||'其他')}</b>
                <span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;color:${_st[0]};background:var(--white);">${_st[1]}</span>
                ${_fee>0?`<span style="color:var(--danger);font-weight:600;font-size:12px;">维修费 ¥${_fee.toFixed(2)}</span>`:''}
              </div>
              <div style="margin-top:4px;color:var(--text-9);">${esc(t.description||'无备注')}</div>
              <div style="margin-top:4px;color:var(--text-5);font-size:11px;">接待：${esc(t.creator_name||'系统')}${t.source_order_no?` · 关联订单：${esc(t.source_order_no)}`:''}${t.finished_at?` · 完工：${dateStr(t.finished_at)}`:''}</div>
              ${_over?`<div style="margin-top:6px;background:var(--danger-bg-2);color:var(--danger);padding:4px 8px;border-radius:4px;font-size:12px;font-weight:600;">已完工 ${_wait} 天未取件，请尽快邀约客户到店</div>`:''}
            </div>
            <div style="flex-shrink:0;">${_actBtn}</div>
          </div>
        </div>
      </div>`; 
    }

    if(item._type === 'aftersale'){ 
      const a = item.data; 
      const isReturn = a.aftersale_type === 'return';
      const statusMap = { pending: '待审核', approved: '已通过', rejected: '已驳回' };
      return `<div class="timeline-item">
        <div class="timeline-date" style="color:var(--brand);">${dateStr(item.date)} · 🔁 售后${isReturn ? '退货' : '换货'}</div>
        <div class="timeline-card" style="border-left:3px solid var(--brand);background:#f4f8fe;padding:8px 12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div style="flex:1;min-width:0;font-size:13px;">
              <b style="color:var(--brand);">单号：${esc(a.aftersale_no)}</b><span style="color:var(--text-5);font-size:11px;margin-left:8px;">关联订单: ${esc(a.source_order_no||'-')}</span>
              <div style="margin-top:4px;">状态：<span style="font-weight:600;color:${a.status==='pending'?'var(--danger)':(a.status==='approved'?'var(--success)':'var(--text-2)')}">${statusMap[a.status] || a.status}</span>${isReturn ? ` · 退款：<b style="color:var(--danger);">¥${Number(a.refund_amount||0).toFixed(2)}</b>` : ` · 差价：<b>¥${Number(a.net_amount||0).toFixed(2)}</b>`}</div>
              <div style="color:var(--text-7);font-size:12px;margin-top:6px;background:var(--white);padding:6px;border-radius:4px;">原因：${esc(a.remark||'无')}</div>
            </div>
          </div>
        </div>
      </div>`; 
    }

    if(item._type === 'order'){ 
      const o = item.data; 
      const itemNames = (item.items||[]).map(it => esc(it.product_name)).join('、') || '—'; 
      const warranty = o.warranty_end ? ` · 质保${dateStr(o.warranty_end)}` : ''; 
      const isFirstOrder = firstOrderDate && new Date(item.date).getTime() === firstOrderDate.getTime(); 
      const dividerAfter = isFirstOrder && !dividerShown ? (() => { 
        dividerShown = true; 
        return `<div style="text-align:center;color:var(--text-5);font-size:11px;padding:6px 0;margin:6px 0;border-top:1px dashed #ccc;border-bottom:1px dashed #ccc;">—— 成交分界线 · 以上为售后复购，以下为首购前跟进 ——</div>`; 
      })() : ''; 
      return `<div class="timeline-item">
        <div class="timeline-date" style="color:var(--danger);">${dateStr(item.date)} · 🔴 成交</div>
        <div class="timeline-card" style="border-left:3px solid var(--danger);background:var(--danger-bg);padding:8px 12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div style="flex:1;min-width:0;font-size:12px;"><span style="color:var(--text-5);">${esc(o.order_no||'-')}</span> · ${itemNames} · <b style="color:var(--danger);">¥${fmt(o.total_amount)}</b>${warranty}</div>
            <button class="link-btn blue" style="font-size:11px;flex-shrink:0;" onclick="openOrderDetailFromProfileLazy('${o.id}')">详情</button>
          </div>
        </div>
      </div>${dividerAfter}`; 
    }
    
    const x = item.data; 
    const hasPlan = !!x.next_plan; 
    const dotColor = hasPlan ? '#1e8e3e' : '#1a73e8'; 
    const borderColor = hasPlan ? '#e6f4ea' : '#f8f9fa';
    let vName = x.visitor_name || ''; 
    if(!vName && x.created_by){ const vs = (_staffRows||[]).find(s => s[S.sUserId] === x.created_by); vName = vs ? vs[S.sName] : ''; } 
    vName = esc(vName || '系统');
    const rows = []; 
    if(x.type) rows.push(`<div class="timeline-row"><span class="tl-label">方式</span><span class="tl-value">${esc(x.type)}</span></div>`); 
    if(x.demand) rows.push(`<div class="timeline-row"><span class="tl-label">需求</span><span class="tl-value">${esc(x.demand)}</span></div>`); 
    if(x.expect_budget) rows.push(`<div class="timeline-row"><span class="tl-label">本轮预算</span><span class="tl-value" style="color:var(--warn);">¥${fmt(x.expect_budget)}</span></div>`); 
    if(x.content) rows.push(`<div class="timeline-row"><span class="tl-label">沟通</span><span class="tl-value">${esc(x.content)}</span></div>`); 
    if(x.result) {
      const _bad = ['未接通','客户拒绝','无需再跟进'].includes(x.result);
      const _good = ['已到店','已接通未定','已联系未到店'].includes(x.result);
      const _c = _bad ? { bg:'#fef2f2', fg:'#b91c1c', bd:'#fecaca' } : _good ? { bg:'#ecfdf5', fg:'#047857', bd:'#a7f3d0' } : { bg:'#f1f5f9', fg:'#475569', bd:'#e2e8f0' };
      rows.push(`<div class="timeline-row"><span class="tl-label">本次结果</span><span class="tl-value"><span style="background:${_c.bg};color:${_c.fg};border:1px solid ${_c.bd};border-radius:999px;padding:1px 8px;font-size:11px;font-weight:600;">${esc(x.result)}</span></span></div>`);
    }
    if(x.next_plan) rows.push(`<div class="timeline-row" style="background:var(--success-bg);padding:4px 8px;border-radius:4px;margin-top:4px;"><span class="tl-label">📌 下一步</span><span class="tl-value" style="color:var(--success);font-weight:600;">${esc(x.next_plan)}</span></div>`); 
    if(x.remind_date) rows.push(`<div class="timeline-reminder">🔔 提醒时间：${dateStr(x.remind_date)}</div>`); 
    if(!rows.length) rows.push(`<div style="color:#aaa;font-size:12px;">（本条跟进未填写内容）</div>`);
    return `<div class="timeline-item">
      <div class="timeline-date" style="color:${dotColor};">${dateStr(x.created_at)} · ${vName}${hasPlan?' · 📌':''}</div>
      <div class="timeline-card" style="border-left:3px solid ${dotColor};background:${borderColor};">${rows.join('')}</div>
    </div>`;
  }).join('') : '<div class="empty-state"><div class="empty-text">暂无跟进记录</div></div>';
  
  const titlePrefix = c.gender === '男' ? '先生' : c.gender === '女' ? '女士' : ''; 
  const custNameForQR = c[S.cName] || c.name || '客户';
  const titleEl = document.getElementById('profileTitle'); 
  if (titleEl) { 
    titleEl.innerHTML = `
      <div style="display:flex; align-items:center; flex-wrap:wrap; gap:8px;">
        <span>360° 画像 · ${esc(custNameForQR)} ${titlePrefix}</span>
        <button class="btn-secondary" onclick="showCustomerQRCode('${c.id}', '${jsAttr(custNameForQR)}')" style="padding:4px 10px; font-size:12px; display:inline-flex; align-items:center; gap:4px; border-radius:12px; color:var(--brand); border-color:#c6dafc; background:#f4f8fe; cursor:pointer;">📱 专属护照</button>
        ${_supplementEligible ? `<button class="btn-secondary" onclick="openSupplementCustomer('${c.id}')" style="padding:4px 10px; font-size:12px; display:inline-flex; align-items:center; gap:4px; border-radius:12px; color:#0f766e; border-color:#99f6e4; background:#f0fdfa; cursor:pointer;">✏️ 补充资料</button>` : ''}
      </div>`; 
  }
  
  const LC_STAGES = ['潜客期','新客期','成长期','成熟期','衰退期','流失期']; 
  const curLC = LC_STAGES.indexOf(c[S.cLC]);
  const lcBar = LC_STAGES.map((s,i) => { const reached = i <= curLC, isCur = i === curLC; return `<div class="lc-step ${reached?'reached':''} ${isCur?'current':''}"><div class="lc-dot">${isCur?'★':(reached?'✓':(i+1))}</div><div class="lc-label">${s}</div></div>`; }).join('');

  let sopHtml = '';
  if (_profileSops.length) {
    sopHtml = `
      <div class="timeline-section">
        <div class="timeline-title">📋 待办SOP任务 <span style="font-size:12px;color:var(--danger);font-weight:normal;margin-left:8px;">${_profileSops.length} 项待处理</span></div>
        <div style="display:flex;flex-direction:column;gap:8px;max-height:160px;overflow-y:auto;padding-right:6px;">
          ${_profileSops.map((s, i) => `
            <div class="profile-sop-row" onclick="openProfileSopTask(${i})" title="点开看任务详情">
              <div class="psr-top">
                <div class="psr-name">${esc(s.task_name||s.rule_code||'SOP任务')}</div>
                <span class="psr-go">›</span>
              </div>
              <div class="psr-script">${esc(s.script_snippet||'')}</div>
              <div class="psr-foot">
                <span class="psr-date">计划日期：${dateStr(s.task_date)}</span>
                <span class="psr-acts">
                  ${String(s.script_snippet||'').trim() ? `<button class="psr-btn primary" onclick="event.stopPropagation();profileSopCopyAndComplete('${s.id}')">📋 复制并完成</button>` : ''}
                  <button class="psr-btn done" onclick="event.stopPropagation();profileSopDone('${s.id}')">✅ 完成</button>
                </span>
              </div>
            </div>`).join('')}
        </div>
      </div>`;
  }

  let recordFormHtml = '';
  const isMine = String(c[S.cOwner] || c.owner_id) === String(me && me.id); 
  const canFollowUp = isMine || isAdmin() || isSales(); // 非归属销售也可登记接待（临时接待），由 RPC 放行 + 触发器评估转归属
  if (!(_profileFromCloud && !canFollowUp)) {
    const visitorSelectHtml = (isManager()||isSuperAdmin()) 
      ? `<div class="fg"><label>接待顾问（默认归属顾问）</label><select id="vVisitorId">${(_staffRows||[]).map(s => `<option value="${s[S.sUserId]}" ${c[S.cOwner] === s[S.sUserId] ? 'selected' : ''}>${esc(s[S.sName])}（${esc(s[S.sRole])}）</option>`).join('')}</select>${OWNER_FIELD_HINT}</div>` 
      : `<input type="hidden" id="vVisitorId" value="${me.id}">`;
    recordFormHtml = `
      <div class="record-form">
        ${(!isMine && !isAdmin() && _autoTransferN > 0) ? `<div style="background:#fffaf2;border:1px solid var(--warn-light);color:#8a5a00;padding:8px 10px;border-radius:8px;margin-bottom:10px;font-size:12px;line-height:1.6;">📌 这是 <b>${esc(owner?owner[S.sName]:'他人')}</b> 的客户，你正在做<b>临时接待</b>：近 ${_autoTransferWindow} 天内连续接待满 <b>${_autoTransferN}</b> 次且名下有成单，系统会提醒店长确认是否转归属给你；客户资料可点顶部「✏️ 补充资料」。</div>` : ''}
        <div class="form-title">✍️ 新增跟进记录</div>
        <div class="fg-row">
          <div class="fg"><label>跟进日期</label><input id="vDate" type="date" value="${todayLocal()}"></div>
          <div class="fg"><label>跟进方式</label><select id="vType"><option>到店接待</option><option>电话</option><option>微信</option><option>上门</option></select></div>
        </div>
        ${visitorSelectHtml}
        <div class="fg"><label>客户需求</label><input id="vDemand" placeholder="如：婚戒 / 对戒"></div>
        <div class="fg-row">
          <div class="fg"><label>本次结果</label><select id="vResult">
            <option value="">未填写</option>
            <option>已到店</option>
            <option>已联系未到店</option>
            <option>已接通未定</option>
            <option>未接通</option>
            <option>客户拒绝</option>
            <option>无需再跟进</option>
          </select></div>
          <div class="fg"><label>下次提醒</label><input id="vRemind" type="date"></div>
        </div>
        <div class="fg-row">
          <div class="fg"><label>本次意向预算(元)</label><input id="vExpectBudget" type="number" placeholder="本轮新需求预算，选填"></div>
        </div>
        <div class="fg">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;flex-wrap:wrap;">
            <label style="margin:0;">沟通内容</label>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <a href="${wechatHref('wechat')}" onclick="return jumpWechatLink('wechat','${c.id}')" title="复制微信号/手机号并唤起微信" style="background:var(--wechat);color:var(--white);padding:2px 10px;border-radius:12px;font-size:12px;font-weight:600;text-decoration:none;white-space:nowrap;">💬 去微信</a>
              <a href="${wechatHref('wxwork')}" onclick="return jumpWechatLink('wxwork','${c.id}')" title="复制微信号/手机号并唤起企业微信" style="background:var(--wxwork);color:var(--white);padding:2px 10px;border-radius:12px;font-size:12px;font-weight:600;text-decoration:none;white-space:nowrap;">🏢 去企微</a>
              <button type="button" id="btnAIScript" class="link-btn blue" style="background:var(--brand-bg);padding:2px 8px;border-radius:12px;font-size:12px;" onclick="openAIScriptPurpose('${c.id}', 'vContent')">✨ AI 生成话术</button>
            </div>
          </div>
          <textarea id="vContent" placeholder="记录本次沟通要点，或点击右上角 AI 生成..."></textarea>
        </div>
        <div class="fg"><label>下一步计划</label><input id="vNext" placeholder="如：3天后邀约试戴"></div>
        <button class="btn-save" onclick="saveVisitRecord('${c.id}')">保存跟进记录</button>
      </div>`;
  }

  const profileBodyHtml = `
    <div class="lc-progress">${lcBar}</div>
    ${getProfileActionButtons(c)}
    <div class="profile-info-grid">
      <div class="info-card"><div class="label">生命周期</div><div class="value"><span class="tag tag-lifecycle ${esc(c[S.cLC]||'')}">${esc(c[S.cLC]||'未标注')}</span></div></div>
      <div class="info-card"><div class="label">RFM 分层</div><div class="value"><span class="tag tag-rfm ${esc(c[S.cRFM]||'')}">${esc(c[S.cRFM]||'-')}</span></div></div>
      <div class="info-card"><div class="label">🪙 当前积分</div><div class="value" style="color:var(--warn);">${pts}<span style="font-size:10px;color:#aaa;font-weight:400;"> / ${totalPts}</span></div></div>
      <div class="info-card"><div class="label">累计贡献</div><div class="value" style="color:var(--danger);">¥${fmt(c[S.cTotal])}</div></div>
      <div class="info-card"><div class="label">消费次数</div><div class="value">${orderCnt} 次</div></div>
      <div class="info-card"><div class="label">距上次到店</div><div class="value">${d == null ? '<span style="color:#bbb;font-size:13px;">未到店</span>' : d+' 天'}</div></div>
      <div class="info-card"><div class="label">意向预算</div><div class="value" style="color:var(--warn);">${c.budget?'¥'+fmt(c.budget):'-'}</div></div>
      <div class="info-card"><div class="label">客户来源</div><div class="value">${esc(c.source||'-')}</div></div>
      <div class="info-card"><div class="label">📞 手机号</div><div class="value">${c.phone ? `<span onclick="phoneTap('${jsAttr(c.phone)}')" title="${isMobileDevice()?'点击拨号':'点击复制手机号'}" style="cursor:pointer;font-family:monospace;font-weight:600;color:var(--brand);">${esc(c.phone)}</span>` : '-'}</div></div>
      <div class="info-card"><div class="label">会员卡号</div><div class="value" style="font-family:monospace;font-weight:600;color:var(--brand);">${esc(c.member_card_no||'-')}</div></div>
      <div class="info-card"><div class="label">微信号/昵称</div><div class="value">${c.wechat_id ? `<a href="${wechatHref('wechat')}" onclick="return jumpWechatLink('wechat','${c.id}')" title="点击复制并唤起微信搜索" style="cursor:pointer;color:var(--wechat);font-weight:600;text-decoration:none;">${esc(c.wechat_id)} 💬</a>` : '-'}</div></div>
      <div class="info-card"><div class="label">微信备注名</div><div class="value" style="font-size:12px;">${c.wechat_remark ? `<span onclick="copyText('${jsAttr(c.wechat_remark)}')" title="点击复制备注名，去微信搜他" style="cursor:pointer;font-weight:600;color:var(--wechat);">${esc(c.wechat_remark)}</span>` : '<span style="color:#bbb;">未记录</span>'}</div></div>
      <div class="info-card"><div class="label">微信渠道</div><div class="value">${c.wechat_channel ? `<span class="tag" style="background:${c.wechat_channel.includes('企业') ? '#e8f0fe' : c.wechat_channel === '两个都加' ? '#ecfdf5' : '#f3f4f6'};color:${c.wechat_channel.includes('企业') ? '#1a73e8' : c.wechat_channel === '两个都加' ? '#047857' : '#4b5563'};">${esc(c.wechat_channel)}</span>` : '<span style="color:#bbb;">未记录</span>'}</div></div>
      <div class="info-card"><div class="label">籍贯</div><div class="value" style="color:var(--danger);font-weight:600;">${esc(c.native_place||'-')} ${c.native_place && !c.native_place.includes('温州') ? '<span style="font-size:10px;background:#fef3c7;color:#b45309;padding:1px 4px;border-radius:4px;margin-left:4px;">外地</span>' : ''}</div></div>
      <div class="info-card"><div class="label">住址</div><div class="value" style="font-size:12px;">${esc(c.address||'-')}</div></div>
      <div class="info-card"><div class="label">称谓</div><div class="value">${c.gender ? (c.gender === '男' ? '先生' : '女士') : '-'}</div></div>
      <div class="info-card"><div class="label">归属顾问</div><div class="value">${esc(owner?owner[S.sName]:'-')}</div></div>
      <div class="info-card"><div class="label">最近接待</div><div class="value">${esc(recentStaff?recentStaff[S.sName]:'-')}</div></div>
      <div class="info-card"><div class="label">🎂 生日</div><div class="value">${c.birthday?dateStr(c.birthday):'-'}</div></div>
      <div class="info-card"><div class="label">纪念日</div><div class="value">${c.anniversary?dateStr(c.anniversary):'-'}</div></div>
      <div class="info-card" style="grid-column:1 / -1;"><div class="label">标签</div><div class="value" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">${tagsHtml}</div></div>
      <div class="info-card" style="grid-column:1 / -1;"><div class="label">💎 品类偏好</div><div class="value">${prefHtml}</div></div>
      <div class="info-card" style="grid-column:1 / -1;"><div class="label" style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><span>🛍️ 买过的商品</span>${isAdmin() ? `<span style="font-size:11px;color:var(--brand);cursor:pointer;font-weight:500;" onclick="closeDrawer('profileMask','profileDrawer');switchPage('products')">管理图库 ›</span>` : ''}</div><div class="value" style="font-weight:400;">${boughtHtml}</div></div>
    </div>
    <div class="timeline-section">
      <div class="timeline-title">🕒 跟进时间轴 <span style="font-size:12px;color:var(--text-5);font-weight:normal;margin-left:8px;">共 ${followCount} 次跟进 · ${orderCount} 笔成交</span></div>
      <div class="timeline" style="max-height:400px;overflow-y:auto;padding-right:6px;">${timeline}</div>
    </div>
    ${sopHtml}
    <div class="timeline-section">
      <div class="timeline-title">🪙 积分流水 ${isAdmin() ? `<button class="link-btn green" style="font-size:11px;margin-left:8px;" onclick="openPointAdjustDialog('${c.id}')">✏️ 手动调整</button>` : ''}</div>
      <div id="pointsHistoryBox" style="background:var(--white);border-radius:10px;padding:10px 14px;box-shadow:0 1px 3px rgba(0,0,0,.04);max-height:220px;overflow-y:auto;"></div>
    </div>
    ${recordFormHtml}
  `;
  document.getElementById('profileBody').innerHTML = profileBodyHtml;
  loadPointsHistory(c.id, 'pointsHistoryBox');
}

/* 画像里的 SOP 卡（2026-12-19）：以前只能看、点了没反应。
   现在整卡点开任务详情，卡上另给「复制并完成 / 完成」两个直通按钮，完成后画像就地刷新。 */
function openProfileSopTask(i){
  const t = (_profileSops || [])[i];
  if(!t){ toast('任务已刷新，请重新打开画像', 'warning'); return; }
  openSopTaskDetail(t);
}
async function profileSopCopyAndComplete(id){
  const t = _sopAssignedGet(id);
  if(!t){ toast('任务已刷新，请重新打开画像', 'warning'); return; }
  const raw = String(t.script_snippet || '').replace(/^【[^】]*】\s*/, '').trim();
  const r = await sopCopyAndComplete(t.id, raw);
  if(!r.ok) return;
  toast(r.copied ? '✅ 已复制话术并完成任务' : '✅ 任务已完成', 'success');
  sopPruneTodoRow(t.id, true);
  _refreshProfileAfterSop();
}
async function profileSopDone(id){
  const t = _sopAssignedGet(id);
  if(!t){ toast('任务已刷新，请重新打开画像', 'warning'); return; }
  if(!await appConfirm('确认这条任务已经做完了？', { title:'标记完成', okText:'已完成' })) return;
  const r = await sopCopyAndComplete(t.id, '');
  if(!r.ok) return;
  toast('✅ 任务已完成', 'success');
  sopPruneTodoRow(t.id, true);
  _refreshProfileAfterSop();
}
function _refreshProfileAfterSop(){
  try{
    if(_profileCust && typeof openProfile === 'function') openProfile(_profileCust.id, _profileFromCloud);
  }catch(e){ warn('画像刷新失败', e && e.message); }
}

/* ================== 连续接待 → 转归属（店长确认） ==================
   后台：followups 插入后由触发器 trg_followup_auto_transfer 评估，
   达标生成 customer_transfer_requests(pending) + 站内消息；店长在这里点同意才真正转归属。 */
async function loadTransferRequests(){
  const bar = document.getElementById('transferReqBar');
  if(!bar) return;
  if(!isAdmin()){ bar.style.display = 'none'; bar.innerHTML = ''; return; }
  try {
    const { data, error } = await db.from('customer_transfer_requests').select('*')
      .eq('status', 'pending').order('created_at', { ascending: true }).limit(20);
    if(error || !data || !data.length){ bar.style.display = 'none'; bar.innerHTML = ''; return; }
    const now = Date.now();
    const rows = data.map(r => {
      const ago = Math.max(0, Math.floor((now - new Date(r.created_at).getTime()) / 60000));
      const when = ago < 60 ? (ago + ' 分钟前') : ago < 1440 ? (Math.floor(ago/60) + ' 小时前') : (Math.floor(ago/1440) + ' 天前');
      return `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 0;border-bottom:1px dashed var(--warn-light);">
        <div style="flex:1;min-width:220px;font-size:13px;line-height:1.6;">
          <b>客户【${esc(r.customer_name||('#'+r.customer_id))}】</b>：<b>${esc(r.to_staff_name||'')}</b> 近 ${r.window_days} 天内连续接待 <b>${r.visit_count}</b> 次且名下有成单
          <span style="color:var(--text-5);">（原归属：${esc(r.from_owner_name||'无')} · ${when}）</span>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0;">
          <button class="btn-secondary" style="padding:4px 10px;font-size:12px;" onclick="openProfile(${Number(r.customer_id)})">看画像</button>
          <button class="btn-primary" style="padding:4px 12px;font-size:12px;background:var(--success);" onclick="handleTransferRequest(${Number(r.id)}, true)">✅ 同意转移</button>
          <button class="btn-secondary" style="padding:4px 12px;font-size:12px;color:var(--danger);border-color:#fecaca;" onclick="handleTransferRequest(${Number(r.id)}, false)">忽略</button>
        </div>
      </div>`;
    }).join('');
    bar.style.display = 'block';
    bar.innerHTML = `<div style="background:#fffaf2;border:1px solid var(--warn-light);border-radius:8px;padding:10px 14px;">
      <div style="font-size:13px;font-weight:700;color:var(--warn);margin-bottom:4px;">🔁 待确认的转归属申请（${data.length}）</div>
      ${rows}
      <div style="font-size:11px;color:var(--text-5);margin-top:6px;">规则：某销售连续 N 次接待非归属客户（近 W 天内）且名下有已完成订单，店长同意后才转移归属；已有订单的业绩/提成不受影响。</div>
    </div>`;
  } catch (e) { warn('加载转归属申请失败', e); }
}

async function handleTransferRequest(id, approve){
  const ok = await appConfirm(approve
    ? '同意后，该客户归属将转给接待销售（原归属销售会收到通知，待办 SOP 同步改派，已有订单业绩/提成不变）。确认同意？'
    : '忽略后客户归属保持不变，并通知接待销售。确认忽略？', { title: approve ? '同意转归属' : '忽略转归属申请', okText: approve ? '同意转移' : '确认忽略' });
  if(!ok) return;
  try {
    const { data, error } = await db.rpc('fn_handle_transfer_request', { p_request_id: Number(id), p_approve: !!approve });
    if(error) throw error;
    toast(approve ? '✅ 已同意，客户归属已转移' : '已忽略该申请', 'success');
    loadTransferRequests();
    loadCustomers();
  } catch (e) { toast('处理失败：' + (e && e.message ? e.message : e), 'error'); }
}

async function saveVisitRecord(cid) {
  try {
    const visitorId = document.getElementById('vVisitorId')?.value;
    const vDate = document.getElementById('vDate')?.value || todayLocal();
    const type = document.getElementById('vType')?.value;
    const demand = document.getElementById('vDemand')?.value.trim();
    const expectBudget = Number(document.getElementById('vExpectBudget')?.value) || null;
    const content = document.getElementById('vContent')?.value.trim();
    const next_plan = document.getElementById('vNext')?.value.trim();
    const remind_date = document.getElementById('vRemind')?.value || null;
    const result = (document.getElementById('vResult')?.value || '').trim() || null;

    if (!visitorId) { toast('接待顾问异常', 'error'); return; }

    /* 走统一写入函数：一次搞定「记跟进 + 更新最近接待」。
       原因：客户归属是 A、最近接待是 B 时，B 直接 update customers 会被 RLS 挡，
       表现就是跟进存不上 / 最近接待不变。函数内部按业务规则放行，见 db/fn_save_followup_20261217.sql */
    let { error: rpcErr } = await db.rpc('fn_save_followup', {
      p_customer_id: Number(cid), p_visit_date: vDate, p_type: type, p_content: content,
      p_demand: demand, p_expect_budget: expectBudget, p_next_plan: next_plan, p_remind_date: remind_date,
      p_result: result
    });
    // 迁移之前的老函数只有 8 个参数，多传 p_result 会报「函数不存在」→ 去掉该参数重试一次
    if (rpcErr && /p_result|function .*fn_save_followup/i.test(rpcErr.message || '')) {
      const retry = await db.rpc('fn_save_followup', {
        p_customer_id: Number(cid), p_visit_date: vDate, p_type: type, p_content: content,
        p_demand: demand, p_expect_budget: expectBudget, p_next_plan: next_plan, p_remind_date: remind_date
      });
      rpcErr = retry.error;
    }
    if (rpcErr) {
      // 函数还没建（42883）时退回旧路径，别让线上直接断掉
      if (rpcErr.code === '42883' || /fn_save_followup/.test(rpcErr.message || '')) {
        const payload = { customer_id: Number(cid), created_by: visitorId, created_at: new Date().toISOString(), visit_date: vDate, type, demand, expect_budget: expectBudget, content, next_plan, remind_date };
        if (result) payload.result = result;
        const { error } = await db.from(S.visit).insert([payload]);
        if (error) throw error;
        const { error: _upErr } = await db.from(S.cust).update({ last_visit_staff_id: visitorId, last_visit: vDate }).eq('id', Number(cid));
        if (_upErr) warn('最近接待更新失败，跟进记录已保存：', _upErr.message);
      } else {
        throw rpcErr;
      }
    }

    [_custRows, window._customers].forEach(arr => {
      if (!Array.isArray(arr)) return;
      arr.forEach(r => { if (String(r.id) === String(cid)) { r.last_visit = vDate; r.last_visit_staff_id = visitorId; } });
    });
    _followCache = null;
    await autoCloseWarnings(cid);
    // 跟进记录联动销卡：一次跟进只完成最急的 1 条，销了哪条要在 toast 里说清楚
    const _closedSop = await sopCloseOneByFollowup(cid, vDate);
    toast(_closedSop
      ? `跟进记录已保存 · 同步完成 SOP：${String(_closedSop.task_name || '').slice(0, 16)}`
      : '跟进记录已保存');
    await openProfile(cid, _profileFromCloud);
  } catch (e) { console.error(e); toast('保存跟进记录失败：' + e.message, 'error'); }
}


async function showCustomerQRCode(custId, custName) {
  const domain = window.location.origin + window.location.pathname.replace('index.html', '');
  // 护照链接带签名令牌，只能由有权限的员工现取，7 天后自动失效（缩短暴露窗口）
  let h5Url = '';
  try {
    const { data: tk, error: tkErr } = await db.rpc('issue_passport_token', { p_id: Number(custId), p_days: 7 });
    if (tkErr) throw tkErr;
    if (!tk) throw new Error('未取到令牌');
    h5Url = `${domain}h5.html?cid=${encodeURIComponent(custId)}&t=${encodeURIComponent(tk)}`;
  } catch (e) {
    toast('生成护照链接失败：' + (e.message || e), 'error');
    return;
  }
  const fallbackApiUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(h5Url)}`;
  openSearchModal('📱 客户专属护照', `<div style="text-align:center; padding:20px;">
    <div style="font-size:18px; font-weight:bold; color:var(--text); margin-bottom:8px;">${esc(custName)} 的专属微网页</div>
    <div style="font-size:13px; color:var(--text-6); margin-bottom:20px;">扫码即可查看专属积分与珠宝柜，可直接发至客户微信</div>
    <div id="qrContainer" style="background:var(--white); padding:20px; border-radius:12px; box-shadow:0 4px 12px rgba(0,0,0,0.1); min-width: 200px; min-height: 200px; display: flex; align-items: center; justify-content: center; margin: 0 auto;"><span style="color:var(--text-5); font-size:13px;">二维码加载中...</span></div>
    <div style="margin-top:24px;"><button class="btn-primary" style="width:100%; padding:12px;" onclick="copyText('${h5Url}')">📋 复制 H5 链接</button></div>
  </div>`);
  
  // 二维码库 20KB，加载失败才走外部备用接口
  const _drawQR = () => {
    const container = document.getElementById('qrContainer'); if (!container) return;
    if (typeof QRCode !== 'undefined' && QRCode.toDataURL) {
      QRCode.toDataURL(h5Url, { width: 200, margin: 1 }, function (error, url) {
        if (!error && url) container.innerHTML = `<img src="${url}" style="width:200px; height:200px; display:block;">`;
        else useFallbackApi(container, fallbackApiUrl);
      });
    } else { useFallbackApi(container, fallbackApiUrl); }
  };
  if (typeof ensureQrcodeLib === 'function') {
    ensureQrcodeLib().then(_drawQR).catch(() => {
      const container = document.getElementById('qrContainer');
      if (container) useFallbackApi(container, fallbackApiUrl);
    });
  } else {
    setTimeout(_drawQR, 100); // 旧缓存页面里没有懒加载函数时按老逻辑走
  }
}
function useFallbackApi(container, apiUrl) {
  container.innerHTML = `<span style="color:var(--text-5); font-size:13px;">正在切换备用通道...</span>`; 
  const img = new Image(); img.style.width = '200px'; img.style.height = '200px'; img.style.display = 'block';
  img.onload = function() { container.innerHTML = ''; container.appendChild(img); };
  img.onerror = function() { container.innerHTML = '<span style="color:var(--danger); font-size:13px;">二维码生成失败，请使用下方链接</span>'; };
  img.src = apiUrl + '&t=' + Date.now();
}

// ================== 画像内售后工单状态流转 ==================
async function profileTicketAction(ticketId, act){
  const cid = _profileCust ? _profileCust.id : null;
  const req = (a, extra) => (typeof callAfterSalesApi==='function')
    ? callAfterSalesApi(a, Object.assign({ticket_id:Number(ticketId)}, extra||{}))
    : callEdgeFn('app_api', Object.assign({module:'after_sales', action:a, ticket_id:Number(ticketId)}, extra||{}));
  try{
    if(act==='accept'){
      if(!confirm('确认接单？接单后进入维修中')) return;
      const ret = await req('ticket_accept');
      if(!ret?.success) throw new Error(ret?.message||'接单失败'); toast('已接单','success');
    } else if(act==='complete'){
      if(!confirm('确认客户已取件？工单将闭环')) return;
      const ret = await req('ticket_complete');
      if(!ret?.success) throw new Error(ret?.message||'操作失败'); toast('工单已闭环','success');
    } else if(act==='finish'){
      if(typeof openTicketFinish==='function'){ openTicketFinish(ticketId); return; }
      const fee = prompt('维修费用（元），免费填0', '0'); if(fee===null) return;
      const note = prompt('维修说明', '') || '';
      const ret = await req('ticket_finish', {repair_fee:Number(fee)||0, repair_note:note});
      if(!ret?.success) throw new Error(ret?.message||'完工失败'); toast('已完工，待客户取件','success');
    }
    if(cid) await openProfile(cid, _profileFromCloud);
  }catch(e){ toast((e && e.message) || '操作失败','error'); }
}

// ================== 7. 公海池 ==================
let _poolRows = [], _poolPage = 1, _poolPageSize = 20, _poolTotal = 0;
async function loadPool() {
  const kw = (document.getElementById('poolSearch').value || '').trim();
  const { data: cfg } = await db.from('system_settings').select('key,value').in('key', ['pool_drop_days', 'pool_max_claim']);
  const cMap = {}; (cfg||[]).forEach(r => cMap[r.key] = r.value);
  document.getElementById('poolRuleTip').textContent = `规则：超过 ${cMap.pool_drop_days || 30} 天未跟进掉落，每人每天最多抢 ${cMap.pool_max_claim || 10} 个`;

  const from = (_poolPage - 1) * _poolPageSize, to = from + _poolPageSize - 1;
  let q = db.from('customers')
    .select('id, name, phone, lifecycle, total_spend, last_visit, created_at', { count: 'exact' })
    .is('owner_id', null).eq('is_deleted', false);
  if(kw){
    // 剥掉 PostgREST or 表达式的语法字符，避免用户输入破坏过滤条件
    const safeKw = String(kw).replace(/[(),.!*%]/g, '');
    if(safeKw) q = q.or(`name.ilike.%${safeKw}%,phone.eq.${safeKw}`);
  }
  const { data, count, error } = await q.order('created_at', { ascending: true }).range(from, to);
  if(error) { toast('加载公海池失败', 'error'); return; }

  _poolRows = data || []; _poolTotal = (count != null) ? count : null;
  const tb = document.getElementById('poolTbody');
  if(!_poolRows.length) {
    tb.innerHTML = '<tr><td colspan="6"><div class="empty-state"><div class="empty-text">公海池空空如也，大家都很勤奋！</div></div></td></tr>';
  } else {
    tb.innerHTML = _poolRows.map(r => `<tr>
    <td><div style="font-weight:600;">${esc(r.name)}</div></td>
    <td>${esc(r.phone)}</td>
    <td><span class="tag tag-lifecycle ${esc(r.lifecycle||'')}">${esc(r.lifecycle||'潜客期')}</span></td>
    <td><span style="color:var(--danger);font-weight:600;">¥${fmt(r.total_spend)}</span></td>
    <td><span style="color:var(--text-5);">${r.last_visit ? dateStr(r.last_visit) : '无记录'}</span></td>
    <td><button class="btn-profile" onclick="claimPoolCustomer('${r.id}', '${jsAttr(r.name)}')">抢到我的名下</button></td>
  </tr>`).join('');
  }
  renderPoolPager();
}

function renderPoolPager(){
  const el = document.getElementById('poolPager'); if(!el) return;
  if(_poolTotal != null){
    const pages = Math.max(1, Math.ceil(_poolTotal / _poolPageSize));
    if(_poolPage > pages) _poolPage = pages;
  }
  renderPager(el, {
    total: _poolTotal, page: _poolPage, size: _poolPageSize,
    hasMore: (_poolRows || []).length >= _poolPageSize,
    setVar: '_poolPage', sizeVar: '_poolPageSize', onPage: 'loadPool()',
    sizes: [20, 50, 100], unit: '人'
  });
}

async function claimPoolCustomer(custId, custName) {
  const ok = await appConfirm(`确定要认领客户「${custName}」吗？认领后将归入您的名下。`, { title: '认领客户', okText: '确认认领' });
  if (!ok) return;

  // 认领和「每日上限」交给数据库函数一次做完。
  // 原来的写法是先 count 再 update，两个销售同时点会双双通过，直接突破上限；
  // 而且上限判断和写入不在同一个事务里，中间被人插队也拦不住。
  const { data, error } = await db.rpc('claim_pool_customer', { p_id: Number(custId) });
  if (error) { toast('领取失败：' + error.message, 'error'); return; }

  const r = (typeof data === 'string') ? JSON.parse(data) : (data || {});
  if (!r.ok) {
    toast(r.msg || '领取失败', r.code === 'LIMIT' ? 'warning' : 'error');
    if (r.code === 'TAKEN') loadPool();
    return;
  }

  toast('🎉 抢单成功！客户已进入您的名下', 'success'); loadPool(); loadCustomers();
}

function clearCustSearch() {
  const input = document.getElementById('custSearch'); input.value = '';
  document.getElementById('clearCustSearch').style.display = 'none';
  if(typeof clearDrillFilter === 'function') clearDrillFilter();
  _custPage = 1; loadCustomers(); input.focus(); 
}

document.addEventListener('DOMContentLoaded', () => {
  const searchInput = document.getElementById('custSearch'); const clearBtn = document.getElementById('clearCustSearch');
  if (searchInput && clearBtn) { searchInput.addEventListener('input', function() { clearBtn.style.display = this.value.length > 0 ? 'block' : 'none'; }); }
});