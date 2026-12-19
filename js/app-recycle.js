// app-recycle.js - 旧料回收（纯收购业务）
// 与订单里的回收料分开记账：订单里的是"以旧换新多余回收"，这里是"只卖旧金不买货"
// 两者通过视图 v_gold_recycle_summary 合并统计克重与金额

let _recycleRows = [];
let _recyclePurity = null;      // 按成色汇总（独立回收 + 随单回收）
let _rcPurityByRecycle = {};    // { 回收单id: { 成色: 克重 } }，给列表行打标签 + 点成色筛选用
let _rcPurityFilter = null;     // 当前成色筛选（'足金' / '18K金' …），null 表示不筛
let _rcRateGold = null;         // 足金回收提成（元/克）
let _rcRateOther = null;        // 非足金回收提成（元/克）
let _recycleSearchTimer = null;
let _rcCustId = null;           // 手机号实时查到的客户档案 id，null 表示散客
let _rcCustName = '';           // 档案里的姓名，保存时用来核对有没有串号
let _rcPhoneTimer = null;       // 手机号查询防抖
let _rcPhoneSeq = 0;            // 查询序号，防止慢请求把新号码的结果覆盖掉
let _rcLockedWindow = false;    // 当前账号是否被锁在「近 2 个月」（店长/销售为 true，超管/财务 false）
let _rcPage = 1;                // 回收单列表当前页（客户端分页，数据全量已在 _recycleRows）
let _rcPageSize = (window.CONFIG?.RULES?.PAGE_SIZE) || 10;   // 每页条数，可选 10/20/50/100

/* ================== 工具 ================== */
function genRecycleNo() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  // 到秒的时分秒再加 2 位随机。
  // 原来是 4 位随机（1/9000），一天几十单时冲突概率已经不可忽略，
  // 现在只有「同一秒内 + 随机数也撞」才会重复（1/100），保存时还会自动换号重试。
  const tail = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(Math.floor(Math.random() * 100))}`;
  return `HS${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${tail}`;
}

function _rcStaffName(uid) {
  const s = (_staffRows || []).find(x => String(x.user_id || x[S.sUserId]) === String(uid));
  return s ? (s.full_name || s[S.sName] || s.name || '') : '';
}

async function _loadRecycleRate(force) {
  if (!force && _rcRateGold !== null) return;
  try {
    const { data } = await db.from('commission_settings')
      .select('recycle_per_gram_gold, recycle_per_gram_other').eq('id', 1).maybeSingle();
    _rcRateGold = data && data.recycle_per_gram_gold != null ? Number(data.recycle_per_gram_gold) : 1;
    _rcRateOther = data && data.recycle_per_gram_other != null ? Number(data.recycle_per_gram_other) : 2;
  } catch (e) {
    _rcRateGold = 1; _rcRateOther = 2;
  }
}

/** 按克计提：足金走足金单价，其余（22K/18K/铂金/钯金）走非足金单价 */
function _rcPerGram(purity) {
  return purity === '足金' ? (_rcRateGold || 0) : (_rcRateOther || 0);
}

function _rcCommissionOf(details) {
  return Math.round((details || []).reduce((s, t) => {
    const w = Number(t.weight) || 0;
    return s + w * _rcPerGram(t.purity);
  }, 0) * 100) / 100;
}

/* ================== 列表 ================== */
window.debounceSearchRecycle = function () {
  clearTimeout(_recycleSearchTimer);
  _recycleSearchTimer = setTimeout(loadRecycleOrders, 350);
};

/** 店长/超管/财务可以按顾问筛选；销售只能看自己名下的回收单 */
function _rcCanPickStaff() {
  return (typeof isAdmin === 'function' && isAdmin()) || (typeof isFinance === 'function' && isFinance());
}

function _rcStaffFilter() {
  if (!_rcCanPickStaff()) return '';
  return (document.getElementById('recycleStaff')?.value || '').trim();
}

function _fillRecycleStaffOptions() {
  const sel = document.getElementById('recycleStaff');
  if (!sel) return;
  if (!_rcCanPickStaff()) { sel.style.display = 'none'; sel.value = ''; return; }
  sel.style.display = 'inline-block';
  if (sel.options.length > 1) return;   // 只建一次，避免每次刷新把选中项冲掉
  sel.innerHTML = '<option value="">全部顾问（全店回收）</option>';
  // 不只列销售顾问：店长/超管也可能自己开回收单，台账筛选要能选到人
  (_staffRows || [])
    .filter(s => s.is_active !== false)
    .sort((a, b) => {
      const ra = (a[S.sRole] || a.role) === '销售顾问' ? 0 : 1;
      const rb = (b[S.sRole] || b.role) === '销售顾问' ? 0 : 1;
      return ra - rb;
    })
    .forEach(s => {
      const uid = s.user_id || s[S.sUserId];
      const nm = s[S.sName] || s.full_name || s.name || '';
      if (!uid) return;
      const opt = document.createElement('option');
      opt.value = String(uid);
      opt.textContent = nm || String(uid).slice(0, 8);
      sel.appendChild(opt);
    });
}

/* ================== 可见窗口（2026-12-19） ==================
 * 超管 / 财务：不限时间，全部可查。
 * 店长 / 销售顾问：只看近 2 个月——列表、统计卡、成色汇总、按顾问汇总都按这条线截断。
 * 说明：这是前端口径，SQL 里仍然取得到更早的数据。要真正「看不到」，
 *       需要配套的 RLS / 视图策略（见 db/recycle_2m_window_20261219.sql、
 *       db/recycle_finance_read_20261219.sql）。
 */
function _rcAdminAll() {
  // 2026-12-19：不限窗口的只有超管和财务。
  // 店长纳入「近 2 个月」，和销售同一口径（原来这里用的是 isAdmin()，而 ADMIN_ROLES 含店长，
  // 所以店长实际上能看到全部历史，和上面注释写的不一致）。
  // 财务对账要看全部历史：库层 recycle_orders_select_finance 已放行
  // （db/recycle_finance_read_20261219.sql），这里放行才能解开日期框。
  return (typeof isSuperAdmin === 'function' && isSuperAdmin())
      || (typeof isFinance === 'function' && isFinance());
}

/** 店长/销售的时间下界（YYYY-MM-DD）；超管返回空字符串表示不限 */
function _rcWindowStart() {
  if (_rcAdminAll()) return '';
  const d = new Date();
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() - 2);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return localDateStr(d);
}

/** 把用户选的起始日夹到窗口内，空值直接给窗口起点 */
function _rcClampFrom(from) {
  const win = _rcWindowStart();
  if (!win) return from || '';
  if (!from) return win;
  return from < win ? win : from;   // YYYY-MM-DD 可以直接字符串比较
}

async function loadRecycleOrders() {
  const tbody = document.getElementById('recycleTbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--text-5);">加载中...</td></tr>';
  if (!_staffRows || !_staffRows.length) { try { await loadStaffCache(); } catch (e) { console.warn('[旧料回收] 员工缓存加载失败，顾问姓名会显示成 ID', e); } }
  _fillRecycleStaffOptions();
  const staffFilter = _rcStaffFilter();

  const kw = (document.getElementById('recycleSearch')?.value || '').trim();
  const fromEl = document.getElementById('recycleFrom');
  const to = document.getElementById('recycleTo')?.value || '';

  // 店长/销售：起始日锁死在近 2 个月，输入框里也直接填好这条线，让限制看得见
  const winStart = _rcWindowStart();
  _rcLockedWindow = !!winStart;
  if (fromEl) {
    if (winStart) {
      fromEl.min = winStart;
      if (!fromEl.value) fromEl.value = winStart;
    } else {
      fromEl.removeAttribute('min');
    }
  }
  const from = _rcClampFrom(fromEl?.value || '');

  // 店长/销售手动把起始日往前拨 → 直接拉回窗口起点并提示，别让人以为查到了更早的数据
  if (fromEl && !window._rcFromBound) {
    window._rcFromBound = true;
    fromEl.addEventListener('change', () => {
      const win = _rcWindowStart();
      if (win && fromEl.value && fromEl.value < win) {
        fromEl.value = win;
        if (typeof toast === 'function') toast('店长/销售只能查看近 2 个月的数据，起始日已拉回 ' + win, 'warn');
      }
    });
  }

  let q = db.from('gold_recycle_orders').select('*').eq('is_deleted', false);
  if (isSales()) q = q.eq('staff_user_id', me.id);
  else if (staffFilter) q = q.eq('staff_user_id', staffFilter);
  if (from) q = q.gte('recycle_date', from);
  if (to) q = q.lte('recycle_date', to);
  if (kw) {
    const safe = kw.replace(/[(),.!*%]/g, '');
    if (safe) q = q.or(`order_no.ilike.%${safe}%,customer_name.ilike.%${safe}%,customer_phone.ilike.%${safe}%`);
  }

  const { data, error } = await q.order('recycle_date', { ascending: false }).order('id', { ascending: false }).limit(300);
  if (error) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--danger);">加载失败：${esc(error.message)}</td></tr>`;
    return;
  }

  _recycleRows = data || [];
  _rcPurityByRecycle = {};
  _rcPage = 1;                 // 换了日期/关键词重新查，回到第一页
  renderRecycleList();
  loadRecycleStat(from, to);
  loadRecyclePurity(from, to);
}

function renderRecycleList() {
  const tbody = document.getElementById('recycleTbody');
  const cnt = document.getElementById('recycleCount');
  // 成色筛选只在「独立回收单」上生效——列表本来就只列独立回收单
  const visible = _rcPurityFilter
    ? _recycleRows.filter(r => ((_rcPurityByRecycle[r.id] || {})[_rcPurityFilter] || 0) > 0)
    : _recycleRows;

  // 客户端分页：数据一次拉进内存（上限 300 条），这里只切出当前页要渲染的那段。
  // 换每页条数 / 切成色后总数变小，页码要夹回合法范围，否则会停在空页。
  const pages = Math.max(1, Math.ceil(visible.length / _rcPageSize));
  if (!(_rcPage >= 1)) _rcPage = 1;
  if (_rcPage > pages) _rcPage = pages;
  const _rcStart = (_rcPage - 1) * _rcPageSize;
  const pageRows = visible.slice(_rcStart, _rcStart + _rcPageSize);

  if (cnt) {
    const lockTip = _rcLockedWindow ? `　🔒 仅近 2 个月` : '';
    cnt.textContent = `共 ${visible.length} 条${_rcPurityFilter ? `（成色：${_rcPurityFilter}，全部 ${_recycleRows.length} 条）` : ''}${_recycleRows.length >= 300 ? '（已达 300 条上限，请缩小日期范围）' : ''}${lockTip}`;
  }
  if (!tbody) return;

  if (!_recycleRows.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:36px;color:var(--text-5);">暂无回收记录，点右上角「+ 新建回收单」</td></tr>';
    renderRecycleByStaff();
    _rcRenderPager(0);
    const pBox = document.getElementById('recyclePuritySummary');
    if (pBox) pBox.innerHTML = '';
    return;
  }

  if (!visible.length) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;padding:36px;color:var(--text-5);">没有「${esc(_rcPurityFilter || '')}」的独立回收单（这个成色可能只出现在随单回收里）<br><button class="link-btn blue" style="margin-top:8px;" onclick="clearRecyclePurityFilter()">清除成色筛选</button></td></tr>`;
    renderRecycleByStaff();
    _rcRenderPager(0);
    return;
  }

  tbody.innerHTML = pageRows.map(r => {
    const tags = _rcPurityByRecycle[r.id] || {};
    const tagHtml = Object.keys(tags)
      .sort((a, b) => (_PURITY_ORDER.indexOf(a) - _PURITY_ORDER.indexOf(b)))
      .map(k => {
        const c = _PURITY_COLOR[k] || '#6b7280';
        const on = _rcPurityFilter === k;
        return `<span onclick="filterRecycleByPurity('${k}')" title="只看 ${k}"
          style="display:inline-block;margin:1px 2px;padding:1px 6px;border-radius:9px;cursor:pointer;font-size:11px;font-weight:700;
          color:${on ? '#fff' : c};background:${on ? c : c + '1a'};${on ? 'box-shadow:0 0 0 2px ' + c + '44;' : ''}">${esc(k)}</span>`;
      }).join('');
    return `
    <tr data-rid="${r.id}">
      <td style="text-align:center;padding:10px 12px;font-size:12px;font-family:monospace;">${esc(r.order_no)}</td>
      <td style="text-align:center;padding:10px 12px;">
        <div style="font-weight:600;font-size:13px;">${esc(r.customer_name || '散客')}</div>
        <div style="font-size:11px;color:var(--text-5);">${esc(r.customer_phone || '-')}</div>
      </td>
      <td style="text-align:center;padding:10px 12px;font-weight:600;color:#b45309;">${Number(r.total_weight || 0).toFixed(2)} g</td>
      <td style="text-align:center;padding:10px 12px;min-width:120px;">${tagHtml || '<span style="color:var(--text-5);font-size:11px;">-</span>'}</td>
      <td style="text-align:center;padding:10px 12px;font-weight:700;color:var(--danger);">¥${fmt(r.total_amount)}</td>
      <td style="text-align:center;padding:10px 12px;font-size:12px;color:var(--text-7);">${esc(r.pay_method || '-')}</td>
      <td style="text-align:center;padding:10px 12px;font-size:12px;">${esc(_rcStaffName(r.staff_user_id) || '-')}</td>
      <td style="text-align:center;padding:10px 12px;font-size:12px;color:var(--success);">¥${fmt(r.commission_amount)}</td>
      <td style="text-align:center;padding:10px 12px;font-size:12px;color:var(--text-7);">${esc(r.recycle_date || '-')}</td>
      <td style="text-align:center;padding:10px 12px;">
        <button class="link-btn blue" style="font-size:12px;" onclick="viewRecycleDetail(${r.id})">详情</button>
        ${isAdmin() ? `<button class="link-btn danger" style="font-size:12px;margin-left:6px;" onclick="deleteRecycle(${r.id})">删除</button>` : ''}
      </td>
    </tr>`;
  }).join('');

  renderRecycleByStaff();
  _rcRenderPager(visible.length);
}

/**
 * 回收单列表分页条：第一次渲染时动态插到表格后面（不占 index.html 的位置）。
 * 沿用 app-shared.js 的公共 renderPager，10/20/50/100 四档和其他列表一致。
 * @param {number} total 当前筛选下的总条数；0 表示没有数据，直接隐藏分页条
 */
function _rcRenderPager(total) {
  const tbl = document.getElementById('recycleTbody')?.closest('table');
  if (!tbl) return;
  let pager = document.getElementById('recyclePager');
  if (!pager) {
    pager = document.createElement('div');
    pager.id = 'recyclePager';
    pager.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:12px 4px;font-size:13px;color:#5f6368;flex-wrap:wrap;gap:10px;';
    tbl.parentNode.appendChild(pager);
  }
  if (!total) { pager.style.display = 'none'; pager.innerHTML = ''; return; }
  pager.style.display = 'flex';
  renderPager(pager, {
    total: total, page: _rcPage, size: _rcPageSize,
    setVar: '_rcPage', sizeVar: '_rcPageSize', onPage: 'renderRecycleList()'
  });
}

/** 点成色标签/汇总行：选中或取消筛选 */
function filterRecycleByPurity(k) {
  _rcPurityFilter = (_rcPurityFilter === k) ? null : k;
  _rcPage = 1;
  renderRecycleList();
  renderRecycleByPurity();
  const t = document.querySelector('.data-table');
  if (t && _rcPurityFilter) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function clearRecyclePurityFilter() {
  _rcPurityFilter = null;
  _rcPage = 1;
  renderRecycleList();
  renderRecycleByPurity();
}

/* 提成分摊拆解：没有 shares 的老单 = 全额归经办人。
   尾差一律归经办人（不是给最后一行），保证各人合计与整单提成分毫不差，
   也保证「平分后多出来的 0.01 落在收旧料的那个人身上」。 */
function _rcSplitComm(r) {
  const total = Number(r.commission_amount) || 0;
  const arr = (r && Array.isArray(r.commission_shares)) ? r.commission_shares : [];
  if (!arr.length) return [{ staff_user_id: r.staff_user_id, comm: total, ratio: 100 }];
  const ownerId = String(r.staff_user_id || '');
  let ownerIdx = arr.findIndex(x => String(x.staff_user_id || '') === ownerId);
  if (ownerIdx < 0) ownerIdx = 0;
  const out = arr.map(x => ({
    staff_user_id: x.staff_user_id,
    ratio: Number(x.ratio) || 0,
    comm: 0
  }));
  let acc = 0;
  out.forEach((x, i) => {
    if (i === ownerIdx) return;
    x.comm = Math.round(total * x.ratio / 100 * 100) / 100;
    acc = Math.round((acc + x.comm) * 100) / 100;
  });
  out[ownerIdx].comm = Math.round((total - acc) * 100) / 100;
  return out;
}

/**
 * 成色归一：把各种写法收成「足金 / 22K金 / 18K金 / 铂金 / 钯金 / 银 / 其他」
 * 抹零、进位是凑整用的 0 克伪明细，直接返回空串跳过。
 */
function _normalizePurity(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  if (s === '抹零' || s === '进位') return '';
  if (/^足金/.test(s)) return '足金';
  if (/^22\s*K/i.test(s)) return '22K金';
  if (/^18\s*K/i.test(s)) return '18K金';
  if (/^24\s*K/i.test(s)) return '足金';
  if (s.indexOf('铂') >= 0 || /^pt/i.test(s)) return '铂金';
  if (s.indexOf('钯') >= 0 || /^pd/i.test(s)) return '钯金';
  if (s.indexOf('银') >= 0) return '银';
  return '其他';
}

const _PURITY_ORDER = ['足金', '22K金', '18K金', '铂金', '钯金', '银', '其他'];
const _PURITY_COLOR = { '足金': '#b45309', '22K金': '#c2410c', '18K金': '#a16207', '铂金': '#475569', '钯金': '#6b7280', '银': '#94a3b8', '其他': '#9ca3af' };

/**
 * 按成色汇总：独立回收单读 gold_recycle_items，随单回收读订单的 trade_in_details(type=回收)。
 * 分开列是因为统计卡本来就拆了「独立 / 随单」，这里跟着拆，数字才能和上面四张卡对上。
 */
async function loadRecyclePurity(from, to) {
  const box = document.getElementById('recyclePuritySummary');
  if (!box) return;
  from = _rcClampFrom(from);          // 成色汇总同样只按近 2 个月算
  box.innerHTML = `<div style="font-size:12px;color:var(--text-5);padding:6px 2px;">成色汇总加载中...</div>`;

  const selfMap = {}, orderMap = {};
  const byRecycle = {};

  // ① 独立回收单：按当前列表里的单 id 取明细
  const ids = (_recycleRows || []).map(r => r.id).filter(Boolean);
  if (ids.length) {
    const { data, error } = await db.from('gold_recycle_items')
      .select('recycle_id, purity, weight, amount')
      .in('recycle_id', ids);
    if (error) console.warn('[旧料回收] 成色明细加载失败', error.message);
    (data || []).forEach(it => {
      const k = _normalizePurity(it.purity);
      if (!k) return;
      const o = selfMap[k] || (selfMap[k] = { weight: 0, amount: 0, cnt: 0 });
      o.weight += Number(it.weight) || 0;
      o.amount += Number(it.amount) || 0;
      o.cnt += 1;
      const m = byRecycle[it.recycle_id] || (byRecycle[it.recycle_id] = {});
      m[k] = (m[k] || 0) + (Number(it.weight) || 0);
    });
  }
  _rcPurityByRecycle = byRecycle;

  // ② 随单回收：订单旧料明细里 type=回收 的部分（没有 type 的老单按回收算，和订单详情页一致）
  try {
    let q = db.from('orders')
      .select('trade_in_details, order_date, total_amount')
      .eq('status', '已完成')
      .eq('is_deleted', false);
    if (from) q = q.gte('order_date', from);
    if (to) q = q.lte('order_date', to);
    if (isSales()) q = q.eq('staff_user_id', me.id);
    else {
      const sf = _rcStaffFilter();
      if (sf) q = q.eq('staff_user_id', sf);
    }
    const { data, error } = await q.order('order_date', { ascending: false }).limit(1000);
    if (error) console.warn('[旧料回收] 随单回收加载失败', error.message);
    (data || []).forEach(o => {
      const arr = Array.isArray(o.trade_in_details) ? o.trade_in_details : [];
      arr.forEach(t => {
        if (!t) return;
        // type 落库是英文 'recycle' / 'exchange'（见订单表单/详情页），
        // 老单没有 type 时按回收算，和订单详情「旧料明细」的判定一致。
        if (t.type === 'exchange' || t.type === '换货') return;
        const k = _normalizePurity(t.purity);
        if (!k) return;
        const rec = orderMap[k] || (orderMap[k] = { weight: 0, amount: 0, cnt: 0 });
        rec.weight += Number(t.weight) || 0;
        rec.amount += Number(t.amount) || 0;
        rec.cnt += 1;
      });
    });
  } catch (e) {
    console.warn('[旧料回收] 随单回收统计异常', e && e.message);
  }

  _recyclePurity = { self: selfMap, order: orderMap };
  renderRecycleList();      // 列表行要拿到成色标签
  renderRecycleByPurity();
}

function renderRecycleByPurity() {
  const box = document.getElementById('recyclePuritySummary');
  if (!box) return;
  const p = _recyclePurity;
  if (!p) { box.innerHTML = ''; return; }

  const rows = _PURITY_ORDER
    .map(k => {
      const a = p.self[k] || { weight: 0, amount: 0, cnt: 0 };
      const b = p.order[k] || { weight: 0, amount: 0, cnt: 0 };
      return { k, sw: a.weight, sa: a.amount, ow: b.weight, oa: b.amount, cnt: a.cnt + b.cnt };
    })
    .filter(r => r.sw > 0.001 || r.ow > 0.001 || r.cnt > 0);

  if (!rows.length) { box.innerHTML = ''; return; }

  const totW = rows.reduce((s, r) => s + r.sw + r.ow, 0);
  const totSelfW = rows.reduce((s, r) => s + r.sw, 0);
  const totOrderW = rows.reduce((s, r) => s + r.ow, 0);
  const totA = rows.reduce((s, r) => s + r.sa + r.oa, 0);

  const th = t => `<th style="text-align:center;padding:8px 10px;font-size:12px;color:var(--text-7);background:var(--bg);white-space:nowrap;">${t}</th>`;
  const td = (v, extra = '') => `<td style="text-align:center;padding:8px 10px;font-size:12px;${extra}">${v}</td>`;
  const pct = w => totW > 0 ? (w / totW * 100).toFixed(1) + '%' : '0%';

  box.innerHTML = `
    <div style="font-size:12px;color:var(--text-6);margin:0 0 6px 2px;">
      🧩 按成色汇总（当前筛选范围：独立回收 ${totSelfW.toFixed(2)} g / 随单回收 ${totOrderW.toFixed(2)} g）
      <span style="color:var(--text-5);">· 点成色行只显示含该成色的回收单</span>
      ${_rcPurityFilter ? `<button class="link-btn blue" style="margin-left:6px;font-size:11px;" onclick="clearRecyclePurityFilter()">✕ 清除「${esc(_rcPurityFilter)}」筛选</button>` : ''}
    </div>
    <div style="overflow-x:auto;background:var(--bg-card);border-radius:8px;box-shadow:var(--shadow-sm);">
      <table style="width:100%;border-collapse:collapse;">
        <thead><tr>
          ${th('成色')}${th('独立回收')}${th('随单回收')}${th('合计克重')}${th('克重占比')}${th('回收金额')}${th('明细条数')}
        </tr></thead>
        <tbody>
          ${rows.map(r => {
            const color = _PURITY_COLOR[r.k] || '#6b7280';
            const total = r.sw + r.ow;
            const on = _rcPurityFilter === r.k;
            return `<tr onclick="filterRecycleByPurity('${r.k}')" title="只显示含 ${r.k} 的独立回收单"
              style="cursor:pointer;${on ? 'background:' + color + '14;box-shadow:inset 3px 0 0 ' + color + ';' : ''}">
              ${td(`<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-weight:700;color:${color};background:${color}1a;">${esc(r.k)}</span>${on ? ' <span style="font-size:10px;color:' + color + ';">✓筛选</span>' : ''}`, '')}
              ${td(r.sw > 0 ? r.sw.toFixed(2) + ' g' : '-', 'color:var(--text-6);')}
              ${td(r.ow > 0 ? r.ow.toFixed(2) + ' g' : '-', 'color:var(--text-6);')}
              ${td(total.toFixed(2) + ' g', `font-weight:700;color:${color};`)}
              ${td(pct(total), 'color:var(--text-7);')}
              ${td('¥' + fmt(r.sa + r.oa), 'font-weight:600;color:var(--danger);')}
              ${td(r.cnt + ' 条', 'color:var(--text-6);')}
            </tr>`;
          }).join('')}
        </tbody>
        <tfoot><tr style="background:var(--bg);">
          ${td('合计', 'font-weight:700;')}
          ${td(totSelfW.toFixed(2) + ' g', 'font-weight:700;')}
          ${td(totOrderW.toFixed(2) + ' g', 'font-weight:700;')}
          ${td(totW.toFixed(2) + ' g', 'font-weight:800;color:#b45309;')}
          ${td('100%', 'font-weight:700;')}
          ${td('¥' + fmt(totA), 'font-weight:700;color:var(--danger);')}
          ${td(rows.reduce((s, r) => s + r.cnt, 0) + ' 条', 'font-weight:700;')}
        </tr></tfoot>
      </table>
    </div>
    <div style="font-size:11px;color:var(--text-5);margin:6px 0 0 2px;line-height:1.6;">
      独立回收＝「新建回收单」里录的旧料；随单回收＝订单里以旧换新时选「回收」的那部分（换货不算），最多取最近 1000 张已完成单。抹零/进位是 0 克凑整行，不计入成色。
    </div>`;
}

/**
 * 列表下方「按顾问汇总」小计：只统计当前列表里已经筛出来的那些单，
 * 所以和上方统计卡、左上角筛选条永远同一批数据，不会出现"列表是一个月、小计是全店"。
 */
function renderRecycleByStaff() {
  const box = document.getElementById('recycleStaffSummary');
  if (!box) return;
  const g = {};
  // 跟着成色筛选走：筛了成色就只算筛出来的单，否则算全部（和列表计数同一口径）
  const src = _rcPurityFilter
    ? (_recycleRows || []).filter(r => ((_rcPurityByRecycle[r.id] || {})[_rcPurityFilter] || 0) > 0)
    : (_recycleRows || []);
  src.forEach(r => {
    const k = String(r.staff_user_id || '');
    if (!k) return;
    const o = g[k] || (g[k] = { cnt: 0, weight: 0, amount: 0, comm: 0 });
    o.cnt += 1;
    o.weight += Number(r.total_weight) || 0;
    o.amount += Number(r.total_amount) || 0;
    // 提成按分摊比例拆，克重/金额仍算经办人（纯收购不产生销售业绩，这里只管提成归属）
    _rcSplitComm(r).forEach(x => {
      const kk = String(x.staff_user_id || '');
      if (!kk) return;
      const oo = g[kk] || (g[kk] = { cnt: 0, weight: 0, amount: 0, comm: 0 });
      oo.comm += x.comm;
    });
  });
  const keys = Object.keys(g);
  if (keys.length <= 1) { box.innerHTML = ''; return; }   // 只有一个人时，统计卡已经说清楚了

  keys.sort((a, b) => g[b].comm - g[a].comm || g[b].amount - g[a].amount);
  const tot = { cnt: 0, weight: 0, amount: 0, comm: 0 };
  keys.forEach(k => { tot.cnt += g[k].cnt; tot.weight += g[k].weight; tot.amount += g[k].amount; tot.comm += g[k].comm; });

  const th = t => `<th style="text-align:center;padding:8px 12px;font-size:12px;color:var(--text-7);background:var(--bg);">${t}</th>`;
  const td = (v, extra = '') => `<td style="text-align:center;padding:8px 12px;font-size:12px;${extra}">${v}</td>`;

  box.innerHTML = `
    <div style="font-size:12px;color:var(--text-6);margin:0 0 6px 2px;">📊 按顾问汇总（${_rcPurityFilter ? '成色 ' + esc(_rcPurityFilter) + ' · ' + src.length + ' 条' : '当前筛选结果'}）</div>
    <div style="overflow-x:auto;background:var(--bg-card);border-radius:8px;box-shadow:var(--shadow-sm);">
      <table style="width:100%;border-collapse:collapse;">
        <thead><tr>${th('顾问')}${th('笔数')}${th('克重')}${th('回收金额')}${th('回收提成')}</tr></thead>
        <tbody>
          ${keys.map(k => `<tr>
            ${td(esc(_rcStaffName(k) || '未分配'), 'font-weight:600;')}
            ${td(g[k].cnt + ' 笔')}
            ${td(g[k].weight.toFixed(2) + ' g', 'color:#b45309;font-weight:600;')}
            ${td('¥' + fmt(g[k].amount), 'color:var(--danger);font-weight:600;')}
            ${td('¥' + fmt(g[k].comm), 'color:var(--success);font-weight:600;')}
          </tr>`).join('')}
        </tbody>
        <tfoot><tr style="background:var(--bg);">
          ${td('合计', 'font-weight:700;')}
          ${td(tot.cnt + ' 笔', 'font-weight:700;')}
          ${td(tot.weight.toFixed(2) + ' g', 'font-weight:700;')}
          ${td('¥' + fmt(tot.amount), 'font-weight:700;')}
          ${td('¥' + fmt(tot.comm), 'font-weight:700;color:var(--success);')}
        </tr></tfoot>
      </table>
    </div>`;
}

/**
 * 从别处（BI 提成报表的「回收明细下钻」）跳过来定位某张回收单。
 * 做法：把日期筛选压到这一单当天 + 清掉顾问/关键词（免得自己被筛掉），
 * 切到旧料回收页，等行渲染出来后高亮 + 滚到屏幕中间。
 */
window.gotoRecycleOrder = async function (id, date) {
  if (!id) return;
  if (typeof closeModal === 'function') closeModal();

  const staffEl = document.getElementById('recycleStaff');
  const kwEl    = document.getElementById('recycleSearch');
  const fromEl  = document.getElementById('recycleFrom');
  const toEl    = document.getElementById('recycleTo');
  if (staffEl) staffEl.value = '';
  if (kwEl)    kwEl.value = '';
  if (fromEl)  fromEl.value = date || '';
  if (toEl)    toEl.value = date || '';

  if (typeof switchPage === 'function') switchPage('recycle');   // 内部会触发一次 loadRecycleOrders

  let tr = null;
  for (let i = 0; i < 25 && !tr; i++) {
    await new Promise(r => setTimeout(r, 120));
    tr = document.querySelector('#recycleTbody tr[data-rid="' + id + '"]');
  }
  if (!tr) {                       // 没等到（比如列表还在跑）就再拉一次
    await loadRecycleOrders();
    tr = document.querySelector('#recycleTbody tr[data-rid="' + id + '"]');
  }
  if (!tr) {
    if (typeof toast === 'function') toast('列表里没找到这张回收单，可能已被删除', 'warning');
    return;
  }
  tr.scrollIntoView({ block: 'center', behavior: 'smooth' });
  tr.style.background = '#fff7cc';
  tr.style.boxShadow = 'inset 3px 0 0 #f59e0b';
  setTimeout(() => { tr.style.background = ''; tr.style.boxShadow = ''; }, 2600);
};

/* ================== 合计（合并订单里的回收料） ================== */
async function loadRecycleStat(from, to) {
  const grid = document.getElementById('recycleStatGrid');
  if (!grid) return;
  from = _rcClampFrom(from);          // 店长/销售：统计也只算近 2 个月
  const staffFilter = _rcStaffFilter();

  // 每页都重新构造 query：不要依赖 builder 复用，翻页时才不会带上上一页的 range
  const buildStatQ = () => {
    let q = db.from('v_gold_recycle_summary')
      .select('source_type, source_id, weight, amount, commission_amount, biz_date');
    if (from) q = q.gte('biz_date', from);
    if (to) q = q.lte('biz_date', to);
    if (isSales()) q = q.eq('staff_user_id', me.id);
    else if (staffFilter) q = q.eq('staff_user_id', staffFilter);
    // 必须带稳定排序，否则 offset 翻页会重复或漏行
    return q.order('source_type', { ascending: true }).order('source_id', { ascending: true });
  };

  // Supabase 单次最多返回 1000 行，分页拉全量，避免统计被截断
  let data = [], offset = 0, err = null;
  for (let page = 0; page < 10; page++) {
    const res = await buildStatQ().range(offset, offset + 999);
    if (res.error) { err = res.error; break; }
    const chunk = res.data || [];
    data = data.concat(chunk);
    if (chunk.length < 1000) break;
    offset += 1000;
  }
  if (err) {
    grid.innerHTML = `<div style="grid-column:1/-1;color:var(--text-5);font-size:12px;padding:8px;">统计加载失败：${esc(err.message)}</div>`;
    return;
  }

  let wAll = 0, aAll = 0, cAll = 0, wOrder = 0, aOrder = 0, wSelf = 0, aSelf = 0;
  (data || []).forEach(r => {
    const w = Number(r.weight) || 0, a = Number(r.amount) || 0;
    wAll += w; aAll += a; cAll += Number(r.commission_amount) || 0;
    if (r.source_type === 'order') { wOrder += w; aOrder += a; }
    else { wSelf += w; aSelf += a; }
  });

  const card = (label, value, sub, color) => `
    <div style="background:var(--white);border:1px solid var(--line-3);border-radius:10px;padding:14px;">
      <div style="font-size:12px;color:var(--text-6);">${label}</div>
      <div style="font-size:20px;font-weight:800;color:${color};margin-top:4px;">${value}</div>
      ${sub ? `<div style="font-size:11px;color:#aaa;margin-top:4px;">${sub}</div>` : ''}
    </div>`;

  grid.innerHTML =
    card('旧料回收总克重', wAll.toFixed(2) + ' g', `独立回收 ${wSelf.toFixed(2)} g / 随单回收 ${wOrder.toFixed(2)} g`, '#b45309') +
    card('回收总金额', '¥' + fmt(aAll), `独立 ¥${fmt(aSelf)} / 随单 ¥${fmt(aOrder)}`, '#d93025') +
    card('回收提成', '¥' + fmt(cAll), '仅独立回收单，与 BI 提成报表「回收提成」同源', '#1e8e3e') +
    card('回收单笔数', _recycleRows.length + ' 笔', '当前筛选范围内', '#1a73e8');
}

/* ================== 新建回收单 ================== */
window.openAddRecycle = async function () {
  await _loadRecycleRate(true);   // 每次打开都取最新系数，改完设置不用刷页面
  if (!_staffRows || !_staffRows.length) { try { await loadStaffCache(); } catch (e) { console.warn('[旧料回收] 员工缓存加载失败，顾问姓名会显示成 ID', e); } }
  // 提成直接挂经办人，销售不允许给别人记：只有店长/超管能选人
  const canPickStaff = (typeof isAdmin === 'function') && isAdmin();
  const staffOpts = canPickStaff
    ? ((_staffRows || []).map(s => {
        const id = s.user_id || s[S.sUserId];
        const nm = s.full_name || s[S.sName] || s.name || '';
        return `<option value="${id}" ${String(id) === String(me.id) ? 'selected' : ''}>${esc(nm)}</option>`;
      }).join('') || `<option value="${me.id}" selected>${esc(me[S.sName] || me.name || '本人')}</option>`)
    : `<option value="${me.id}" selected>${esc(me[S.sName] || me.name || '本人')}</option>`;

  // 每次打开都重置：客户还没匹配
  _rcCustId = null;
  _rcCustName = '';
  _rcPhoneSeq++;

  openFormDrawer({
    title: '♻️ 新建旧料回收单',
    submitText: '保存回收单',
    accent: '#b45309',
    onConfirm: saveRecycleOrder,
    body: `
      <div style="background:#fef3c7;padding:10px 12px;border-radius:8px;margin-bottom:14px;font-size:12px;color:#b45309;">
        这是"客户只卖旧金、不买货"的纯收购单。若客户以旧换新，请在订单的旧料明细里把类型选成「回收」，不用在这里重复录。
      </div>
      <div class="fg-row">
        <div class="fg"><label>客户姓名 *</label><input id="rcName" placeholder="客户姓名，散客可留空"></div>
        <div class="fg"><label>手机号</label><input id="rcPhone" placeholder="11 位手机号" oninput="onRcPhoneInput(this.value)"></div>
      </div>
      <div id="rcCustHint" style="font-size:12px;margin:-8px 0 12px;min-height:16px;line-height:1.4;"><span style="color:var(--text-5);">填写手机号可自动识别老客户；留空按散客记录</span></div>
      <div class="fg-row">
        <div class="fg"><label>回收日期</label><input id="rcDate" type="date" value="${todayLocal()}"></div>
        <div class="fg"><label>支付方式</label>
          <select id="rcPay"><option>现金</option><option>转账</option><option>抵订单</option></select>
        </div>
      </div>
      <div class="fg">
        <label>旧料明细 *</label>
        <div id="tradeInContainer"></div>
        <div id="rcAdjRow" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 8px;padding:8px 10px;background:#fff7ed;border:1px dashed #fdba74;border-radius:6px;">
          <span style="font-size:12px;font-weight:700;color:#9a3412;flex:none;">整单凑整</span>
          <span id="rcAdjSign" style="font-size:13px;font-weight:700;color:#c2410c;flex:none;">− ¥</span>
          <input id="rcRoundOffInput" type="number" step="0.01" inputmode="decimal" placeholder="0.00" oninput="calcRecycleTotal()" onchange="checkRcAdjust()" style="width:96px;padding:6px 8px;border:1px solid #fdba74;border-radius:6px;font-size:13px;font-weight:700;color:#c2410c;text-align:right;background:#fff;outline:none;">
          <span style="font-size:11px;color:#b45309;line-height:1.4;">每笔的零头在上面的金额框里改（单笔最多 ${TI_ADJUST_MAX_LINE} 元）；这里填整单再凑整的数，正数=抹零、负数=进位，最多 ${TI_ADJUST_MAX_TOTAL} 元</span>
        </div>
        <button type="button" class="link-btn green" onclick="addTradeInRow('calcRecycleTotal()', true, 'recycle')" style="font-size:12px;">+ 添加旧料</button>
      </div>
      <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:12px;margin:10px 0;display:flex;justify-content:space-between;align-items:center;">
        <div>
          <div style="font-size:13px;color:#166534;">合计：<b id="rcWeightShow">0.00</b> g</div>
          <div id="rcGrossLine" style="font-size:11px;color:var(--text-5);margin-top:3px;min-height:14px;"></div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:11px;color:#166534;">实付料款</div>
          <div style="font-size:18px;font-weight:800;color:var(--danger);">¥<span id="rcAmountShow">0.00</span></div>
        </div>
      </div>
      <div class="fg-row">
        <div class="fg"><label>经办人</label><select id="rcStaff" onchange="onRcStaffChange(this.value)">${staffOpts}</select></div>
        <div class="fg"><label>提成（元，按克自动算）</label><input id="rcCommission" readonly value="0.00" style="background:#f9f9f9;color:var(--success);font-weight:600;"></div>
      </div>
      <div class="fg">
        <label>提成分摊 <span style="font-size:11px;color:var(--text-5);font-weight:400;">（默认全部归经办人；加人自动按人数均分、零头归经办人，可手改比例）</span></label>
        <div id="rcShareBox" style="display:flex;flex-direction:column;"></div>
        <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">
          <button type="button" onclick="addRcSharer()" style="padding:4px 12px;font-size:13px;border:1px solid var(--brand);color:var(--brand);background:var(--white);border-radius:6px;cursor:pointer;">+ 添加分摊人</button>
          <button type="button" onclick="addRcAllSales()" style="padding:4px 12px;font-size:13px;border:1px solid var(--brand);color:var(--brand);background:var(--white);border-radius:6px;cursor:pointer;">+ 全部销售</button>
          <button type="button" onclick="evenRcShares()" style="padding:4px 12px;font-size:13px;border:1px solid var(--success-light);color:var(--success);background:var(--white);border-radius:6px;cursor:pointer;">一键均分</button>
          <span id="rcShareSum" style="font-size:13px;font-weight:600;color:var(--success);">提成合计：100.00%</span>
        </div>
        <div id="rcShareError" style="color:var(--danger);font-size:12px;margin-top:4px;display:none;"></div>
        <div id="rcShareTip" style="font-size:11px;color:var(--text-5);margin-top:6px;line-height:1.5;"></div>
      </div>
      <div class="fg"><label>备注</label><input id="rcRemark" placeholder="选填，如成色争议、来源说明"></div>
    `
  });

  // 清掉订单表单可能残留的旧料缓存，避免串到回收单
  window._currentTradeInDetails = [];
  window._currentTradeInWeight = 0;
  window._currentTradeInSplit = null;

  addTradeInRow('calcRecycleTotal()', true, 'recycle');
  calcRecycleTotal();   // 初始化实付与抹零显示
  initRcShares();
};

/* ================== 提成分摊 ==================
   纯回收单可以两个人（或更多）一起收，提成默认按人数平分、比例可手改。
   口径：只拆提成；回收克重/金额仍算经办人（业务上"这单是谁收的"不变）。 */
/* 分摊人下拉：排除经办人本人、排除已被别行选走的人（当前行自己选中的保留，否则回显会丢） */
function _rcShareStaffOptions(selected) {
  const ownerId = _rcOwnerUid();
  const used = _rcShareRows().map(r => String((r.querySelector('.rc-share-staff') || {}).value || ''));
  const html = (_staffRows || []).map(s => {
    const id = String(s.user_id || s[S.sUserId] || '');
    if (!id || id === ownerId || s.is_active === false) return '';
    if (used.includes(id) && id !== String(selected)) return '';
    const nm = s.full_name || s[S.sName] || s.name || '';
    return `<option value="${id}" ${id === String(selected) ? 'selected' : ''}>${esc(nm)}</option>`;
  }).join('');
  return `<option value="">--选择顾问--</option>` + html;
}

/* 经办人姓名（主行展示用） */
function _rcOwnerName() {
  const uid = String(_rcOwnerUid());
  const row = (_staffRows || []).find(s => String(s.user_id || s[S.sUserId] || '') === uid);
  if (row) return row.full_name || row[S.sName] || row.name || '';
  if (me && String(me.id) === uid) return me[S.sName] || me.name || '本人';
  return '经办人';
}

function _rcShareRows() {
  const box = document.getElementById('rcShareBox');
  return box ? Array.from(box.querySelectorAll('.rc-share-row')) : [];
}

/* 经办人：以「经办人」下拉为准，没取到就退回当前登录人 */
function _rcOwnerUid() {
  return String((document.getElementById('rcStaff') || {}).value || (me && me.id) || '');
}

/* 均分：按「经办人 + 分摊人」总人数平摊，零头全部给经办人。
   2 人 = 50 / 50；3 人 = 33.34 / 33.33 / 33.33；4 人 = 25 / 25 / 25 / 25 */
function _rcShareSplitEqual() {
  const rows = _rcShareRows();
  if (!rows.length) { syncRcSharePreview(); return; }
  const n = rows.length + 1;
  const base = Math.floor((100 / n) * 100) / 100;
  rows.forEach(row => {
    const inp = row.querySelector('.rc-share-ratio');
    if (inp) inp.value = base;
  });
  syncRcSharePreview();   // 主行比例 = 100 - 其他人合计，差额自然落回经办人
}

function _rcExtraSum() {
  return Math.round(_rcShareRows().reduce((s, row) => s + (Number((row.querySelector('.rc-share-ratio') || {}).value) || 0), 0) * 100) / 100;
}

/* 每人拿多少钱：经办人 + 各分摊人，金额按当前提成实时折算 */
function _rcSharePreviewBody(ownerRatio) {
  const totalComm = Number((document.getElementById('rcCommission') || {}).value) || 0;
  const money = r => fmt(Math.round(totalComm * r / 100 * 100) / 100);
  const parts = [`${esc(_rcOwnerName())} ${ownerRatio}%（¥${money(ownerRatio)}）`];
  _rcShareRows().forEach(row => {
    const sel = row.querySelector('.rc-share-staff');
    const inp = row.querySelector('.rc-share-ratio');
    const nm = sel ? ((sel.options[sel.selectedIndex] || {}).text || '') : '';
    if (!nm || !String((sel || {}).value || '')) return;
    const r = Number((inp || {}).value) || 0;
    parts.push(`${esc(nm)} ${r}%（¥${money(r)}）`);
  });
  return parts.join(' · ');
}

/* 主行（经办人）比例 = 100 −（其他分摊人合计）：零头天然归他，超了就报错 */
window.syncRcSharePreview = function () {
  const box = document.getElementById('rcShareBox');
  if (!box) return;
  const rows = _rcShareRows();
  const extraSum = _rcExtraSum();
  const ownerRatio = Math.round(Math.max(0, 100 - extraSum) * 100) / 100;

  const mainName = box.querySelector('.rc-main-name');
  if (mainName) mainName.textContent = _rcOwnerName();
  const mainInp = box.querySelector('.rc-main-ratio');
  if (mainInp) mainInp.value = ownerRatio.toFixed(2);

  const total = Math.round((ownerRatio + extraSum) * 100) / 100;
  const sumEl = document.getElementById('rcShareSum');
  if (sumEl) {
    const ok = extraSum <= 100.01;
    sumEl.textContent = `提成合计：${total.toFixed(2)}%`;
    sumEl.style.color = ok ? '#1e8e3e' : '#d93025';
  }

  const errEl = document.getElementById('rcShareError');
  if (errEl) {
    if (extraSum > 100.01) {
      errEl.textContent = `分摊比例合计 ${extraSum.toFixed(2)}%，不能超过 100%`;
      errEl.style.display = 'block';
    } else if (rows.some(r => !String((r.querySelector('.rc-share-staff') || {}).value || ''))) {
      errEl.textContent = '有分摊人还没选，请选一个顾问或删掉那一行';
      errEl.style.display = 'block';
    } else {
      errEl.style.display = 'none';
    }
  }

  const tip = document.getElementById('rcShareTip');
  if (tip) {
    const comm = Number((document.getElementById('rcCommission') || {}).value) || 0;
    tip.innerHTML = rows.length
      ? _rcSharePreviewBody(ownerRatio)
      : `${esc(_rcOwnerName())} 100%（¥${fmt(comm)}）· 没加人就是经办人全额`;
  }
};

/* 追加一行分摊人（新人自动落在空位上），随后按人数均分 */
window.addRcSharer = function () {
  const box = document.getElementById('rcShareBox');
  if (!box) return;
  const rows = _rcShareRows();
  if (rows.length >= 8) { toast('最多再分给 8 个人', 'warning'); return; }
  const used = rows.map(r => String((r.querySelector('.rc-share-staff') || {}).value || ''));
  const ownerId = _rcOwnerUid();
  const next = (_staffRows || [])
    .filter(s => s.is_active !== false)
    .map(s => String(s.user_id || s[S.sUserId] || ''))
    .find(id => id && id !== ownerId && !used.includes(id)) || '';
  const div = document.createElement('div');
  div.className = 'rc-share-row';
  div.style.cssText = 'display:flex;gap:6px;align-items:center;margin-bottom:6px;';
  div.innerHTML = `
    <select class="rc-share-staff" onchange="syncRcSharePreview()" style="flex:2;min-width:0;padding:5px;border:1px solid var(--line-2);border-radius:6px;font-size:13px;">${_rcShareStaffOptions(next)}</select>
    <div style="position:relative;flex:1;">
      <input class="rc-share-ratio" type="number" min="0" max="100" step="0.01" inputmode="decimal" oninput="syncRcSharePreview()" value="0" style="width:100%;padding:5px;padding-right:18px;border:1px solid var(--line-2);border-radius:6px;font-size:13px;">
      <span style="position:absolute;right:6px;top:50%;transform:translateY(-50%);color:var(--text-5);font-size:12px;pointer-events:none;">%</span>
    </div>
    <div style="flex:1;padding:5px;font-size:13px;color:var(--text-2);">分摊</div>
    <button type="button" onclick="removeRcSharer(this)" title="删除该行" style="padding:4px 10px;color:var(--danger);border:1px solid #fca5a5;background:var(--white);border-radius:6px;cursor:pointer;">×</button>`;
  box.appendChild(div);
  _rcShareSplitEqual();
};

/* 一键把在职的销售顾问全部加进来（不在班的删掉即可） */
window.addRcAllSales = function () {
  const box = document.getElementById('rcShareBox');
  if (!box) return;
  const ownerId = _rcOwnerUid();
  const used = _rcShareRows().map(r => String((r.querySelector('.rc-share-staff') || {}).value || ''));
  const cand = (_staffRows || []).filter(s => {
    const id = String(s.user_id || s[S.sUserId] || '');
    const role = String(s[S.sRole] || s.role || '');
    return id && id !== ownerId && s.is_active !== false && role === '销售顾问' && !used.includes(id);
  });
  if (!cand.length) { toast('在职销售顾问都已经在分摊名单里了', 'warning'); return; }
  const rows = _rcShareRows();
  if (rows.length + cand.length > 8) { toast('最多 8 个人，请手动添加', 'warning'); return; }
  cand.forEach(s => {
    const div = document.createElement('div');
    div.className = 'rc-share-row';
    div.style.cssText = 'display:flex;gap:6px;align-items:center;margin-bottom:6px;';
    div.innerHTML = `
      <select class="rc-share-staff" onchange="syncRcSharePreview()" style="flex:2;min-width:0;padding:5px;border:1px solid var(--line-2);border-radius:6px;font-size:13px;">${_rcShareStaffOptions(String(s.user_id || s[S.sUserId]))}</select>
      <div style="position:relative;flex:1;">
        <input class="rc-share-ratio" type="number" min="0" max="100" step="0.01" inputmode="decimal" oninput="syncRcSharePreview()" value="0" style="width:100%;padding:5px;padding-right:18px;border:1px solid var(--line-2);border-radius:6px;font-size:13px;">
        <span style="position:absolute;right:6px;top:50%;transform:translateY(-50%);color:var(--text-5);font-size:12px;pointer-events:none;">%</span>
      </div>
      <div style="flex:1;padding:5px;font-size:13px;color:var(--text-2);">分摊</div>
      <button type="button" onclick="removeRcSharer(this)" title="删除该行" style="padding:4px 10px;color:var(--danger);border:1px solid #fca5a5;background:var(--white);border-radius:6px;cursor:pointer;">×</button>`;
    box.appendChild(div);
  });
  _rcShareSplitEqual();
  toast(`已加入 ${cand.length} 位销售，按人数均分（不在班的点 × 删掉即可）`, 'success');
};

window.evenRcShares = function () { _rcShareSplitEqual(); };

window.removeRcSharer = function (btn) {
  const row = btn && btn.closest ? btn.closest('.rc-share-row') : null;
  if (row && row.parentNode) row.parentNode.removeChild(row);
  syncRcSharePreview();   // 剩下的人比例不动，差额回到经办人
};

// 换经办人：主行姓名跟着换；若新经办人正占着一行分摊，把那行清掉，避免重复
window.onRcStaffChange = function (val) {
  const rows = _rcShareRows();
  if (rows.length) {
    rows.forEach(row => {
      const sel = row.querySelector('.rc-share-staff');
      if (sel && sel.value && String(sel.value) === String(val) && row.parentNode) row.parentNode.removeChild(row);
    });
  }
  syncRcSharePreview();
};

function initRcShares() {
  const box = document.getElementById('rcShareBox');
  if (!box) return;
  box.innerHTML = `
    <div class="rc-main-row" style="display:flex;gap:6px;align-items:center;margin-bottom:6px;">
      <div class="rc-main-name" style="flex:2;min-width:0;padding:5px;border:1px solid var(--line-2);border-radius:6px;font-size:13px;background:var(--bg-3);color:var(--text-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(_rcOwnerName())}</div>
      <div style="position:relative;flex:1;">
        <input class="rc-main-ratio" type="number" value="100.00" readonly style="width:100%;padding:5px;padding-right:18px;border:1px solid var(--line-2);border-radius:6px;font-size:13px;background:var(--bg-3);color:var(--text-2);">
        <span style="position:absolute;right:6px;top:50%;transform:translateY(-50%);color:var(--text-5);font-size:12px;pointer-events:none;">%</span>
      </div>
      <div style="flex:1;padding:5px;font-size:13px;color:var(--brand);font-weight:600;">经办人</div>
      <div style="flex:0 0 46px;"></div>
    </div>`;
  syncRcSharePreview();
}

/** 收集分摊：返回 {ok, shares|null, msg}
 *  规则（与订单「业绩分配」同一套）：
 *   - 没加分摊人 → 全部归经办人，库里存 NULL（报表按全额处理）
 *   - 加人后按人数均分，除不尽的零头归经办人
 *   - 其他人比例可手改，合计不能超 100%；没填满的部分自动算给经办人 */
function _rcSharesCollect() {
  const rows = _rcShareRows();
  if (!rows.length) return { ok: true, shares: null };
  const ownerId = _rcOwnerUid();
  const extras = [];
  const seen = new Set([String(ownerId)]);
  for (const row of rows) {
    const id = String((row.querySelector('.rc-share-staff') || {}).value || '');
    const r = Math.round((Number((row.querySelector('.rc-share-ratio') || {}).value) || 0) * 100) / 100;
    if (!id) return { ok: false, msg: '有分摊人还没选，请选一个顾问或删掉那一行' };
    if (seen.has(id)) return { ok: false, msg: '同一个人不能重复分摊' };
    seen.add(id);
    if (r <= 0) return { ok: false, msg: '分摊比例要大于 0，不想给他就直接删掉那一行' };
    extras.push({ staff_user_id: id, ratio: r });
  }
  const extraSum = Math.round(extras.reduce((s, x) => s + x.ratio, 0) * 100) / 100;
  if (extraSum > 100.01) return { ok: false, msg: `分摊比例合计 ${extraSum}%，不能超过 100%` };
  const ownerRatio = Math.round((100 - extraSum) * 100) / 100;
  if (ownerRatio <= 0) return { ok: false, msg: '经办人份额已经为 0，请调低其他人的比例' };

  // 单人独享 → 不写库，保持「老单」语义，报表直接全额
  if (!extras.length) return { ok: true, shares: null };

  return { ok: true, shares: [{ staff_user_id: ownerId, ratio: ownerRatio }, ...extras] };
}

window.calcRecycleTotal = function () {
  getTradeInTotal();                                  // 刷新 _currentTradeInDetails 等缓存
  const details = window._currentTradeInDetails || [];
  const subtotal = Math.round(details.reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100;
  const weight = window._currentTradeInWeight || 0;
  const wEl = document.getElementById('rcWeightShow');
  const aEl = document.getElementById('rcAmountShow');
  if (wEl) wEl.textContent = weight.toFixed(2);

  // 整单凑整：正数 = 抹零（减），负数 = 进位（加）；减过头就拦在保存时
  const roInput = document.getElementById('rcRoundOffInput');
  let adj = roInput ? Number(roInput.value) : 0;
  if (!isFinite(adj)) adj = 0;
  adj = Math.round(adj * 100) / 100;
  const over = adj > subtotal + 0.005;
  const paid = Math.round((subtotal - (over ? subtotal : adj)) * 100) / 100;

  // 正数显示为「− ¥」，负数显示为「+ ¥」，一眼看得出是抹零还是进位
  const signEl = document.getElementById('rcAdjSign');
  if (signEl) {
    signEl.textContent = adj < 0 ? '+ ¥' : '− ¥';
    signEl.style.color = adj < 0 ? '#1d4ed8' : '#c2410c';
  }
  if (roInput) {
    roInput.style.color = adj < 0 ? '#1d4ed8' : '#c2410c';
    roInput.style.borderColor = adj < 0 ? '#bfdbfe' : '#fdba74';
    roInput.style.background = adj < 0 ? '#eff6ff' : '#fff';
  }

  if (aEl) aEl.textContent = fmt(over ? 0 : paid);
  const glEl = document.getElementById('rcGrossLine');
  if (glEl) {
    const inlineDown = Math.round(details.reduce((s, t) => s + Math.max(Number(t.roundOff) || 0, 0), 0) * 100) / 100;
    const inlineUp = Math.round(details.reduce((s, t) => s + Math.max(-(Number(t.roundOff) || 0), 0), 0) * 100) / 100;
    if (over) {
      glEl.innerHTML = `<span style="color:var(--danger);font-weight:600;">整单抹零 ${fmt(adj)} 超过小计 ${fmt(subtotal)}</span>`;
    } else {
      const parts = [];
      if (inlineDown > 0.004) parts.push(`行内抹零 -${fmt(inlineDown)}`);
      if (inlineUp > 0.004) parts.push(`行内进位 +${fmt(inlineUp)}`);
      if (adj > 0.005) parts.push(`整单抹零 -${fmt(adj)}`);
      if (adj < -0.005) parts.push(`整单进位 +${fmt(-adj)}`);
      glEl.innerHTML = parts.length ? `小计 ${fmt(subtotal)} · ${parts.join(' · ')}` : '';
    }
  }
  const cEl = document.getElementById('rcCommission');
  if (cEl) cEl.value = fmt(_rcCommissionOf(details));
  if (document.getElementById('rcShareTip')) syncRcSharePreview();   // 提成变了，分摊预览跟着变
};

/**
 * 整单凑整的限度：和行内一样，超过 TI_ADJUST_MAX 就提醒并清空，不让记。
 * 行内那一侧的同类检查在 app-order-detail.js 的 commitTradeInAmount 里。
 */
window.checkRcAdjust = function () {
  const el = document.getElementById('rcRoundOffInput');
  if (!el) return;
  let adj = Number(el.value) || 0;
  adj = Math.round(adj * 100) / 100;
  if (Math.abs(adj) <= TI_ADJUST_MAX_TOTAL + 0.004) return;
  el.value = '';
  calcRecycleTotal();
  toast(`整单凑整最多 ¥${TI_ADJUST_MAX_TOTAL}，已清空请重填`, 'error');
};

/**
 * 手机号实时识别：填满 11 位后查一次，告诉开单人这是老客户还是散客。
 * 只按手机号查，不按姓名查 —— 姓名重名率高，而且销售账号受 RLS 限制查不到别人的客户，
 * 按姓名匹配会把老客户误判成散客；手机号走 edge function，不受 RLS 影响。
 */
window.onRcPhoneInput = function (v) {
  clearTimeout(_rcPhoneTimer);
  const phone = String(v || '').trim();
  const hint = document.getElementById('rcCustHint');
  _rcCustId = null;
  _rcCustName = '';

  if (!/^1\d{10}$/.test(phone)) {
    if (hint) {
      hint.innerHTML = phone
        ? '<span style="color:var(--text-5);">手机号满 11 位后自动识别是不是老客户</span>'
        : '<span style="color:var(--text-5);">填写手机号可自动识别老客户；留空按散客记录</span>';
    }
    return;
  }

  if (hint) hint.innerHTML = '<span style="color:var(--text-5);">查询中...</span>';
  const seq = ++_rcPhoneSeq;
  _rcPhoneTimer = setTimeout(async () => {
    let r = null;
    try {
      const res = await callEdgeFn('search_customer_by_phone', { phone });
      r = res && res.data ? res.data : null;
    } catch (e) {
      console.warn('[回收单] 客户查询失败，按散客处理', e);
    }
    if (seq !== _rcPhoneSeq) return;   // 期间又改了号码，丢弃这次结果
    const h = document.getElementById('rcCustHint');
    if (!h) return;
    if (r && r.id) {
      _rcCustId = r.id;
      _rcCustName = r.name || '';
      const owner = r.owner_name ? `　归属：${esc(r.owner_name)}` : '';
      h.innerHTML = `<span style="color:var(--success);font-weight:600;">✓ 老客户：${esc(r.name || '未命名')}</span><span style="color:var(--text-6);">${owner}</span>`;
      const nameEl = document.getElementById('rcName');
      if (nameEl && !nameEl.value.trim()) nameEl.value = r.name || '';
    } else {
      h.innerHTML = '<span style="color:var(--warn);">⚠️ 没有这个手机号的客户档案，将按散客记录</span>';
    }
  }, 400);
};

async function saveRecycleOrder() {
  const name = (document.getElementById('rcName')?.value || '').trim();
  const phone = (document.getElementById('rcPhone')?.value || '').trim();
  const date = document.getElementById('rcDate')?.value || todayLocal();
  const pay = document.getElementById('rcPay')?.value || '现金';
  const staff = document.getElementById('rcStaff')?.value || me.id;
  const remark = (document.getElementById('rcRemark')?.value || '').trim();

  if (phone && !/^1\d{10}$/.test(phone)) { toast('手机号格式不正确', 'error'); return; }
  const details = window._currentTradeInDetails || [];
  if (!details.length) { toast('请至少填写一条旧料明细', 'error'); return; }

  const amount = Math.round(details.reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100;
  const weight = Math.round(details.reduce((s, t) => s + (Number(t.weight) || 0), 0) * 1000) / 1000;
  if (amount <= 0) { toast('旧料金额必须大于 0', 'error'); return; }

  // 整单凑整：正数抹零（减），负数进位（加）
  const roInput = document.getElementById('rcRoundOffInput');
  let adj = roInput ? Number(roInput.value) : 0;
  if (!isFinite(adj)) adj = 0;
  adj = Math.round(adj * 100) / 100;
  if (adj > amount + 0.005) { toast('整单抹零不能大于明细小计，请检查金额', 'error'); return; }
  if (Math.abs(adj) > TI_ADJUST_MAX_TOTAL + 0.004) { toast(`整单凑整最多 ¥${TI_ADJUST_MAX_TOTAL}，请改小`, 'error'); return; }
  const paid = Math.round((amount - adj) * 100) / 100;
  if (paid <= 0) { toast('凑整后实付不能为 0，请检查金额', 'error'); return; }
  // roundOff 是「实付 − 小计」：抹零为负、进位为正，写库时正好当成一条调整明细
  const roundOff = -adj;

  await _loadRecycleRate();
  const commission = _rcCommissionOf(details);
  const avgRate = weight > 0 ? Math.round(commission / weight * 100) / 100 : 0;

  // 提成分摊：默认一人 100%，加了人就是平分（可手改）
  const shareChk = _rcSharesCollect();
  if (!shareChk.ok) { toast(shareChk.msg, 'error'); return; }
  const shares = shareChk.shares;
  if (shares && shares.length > 1) {
    const whoTxt = shares.map(x => `${_rcStaffName(x.staff_user_id) || '未知'} ${x.ratio}%`).join(' / ');
    const okShare = await appConfirm(`这张单的提成 ¥${fmt(commission)} 将按 ${whoTxt} 分摊，确认吗？`, { title: '提成分摊', okText: '确认保存' });
    if (!okShare) return;
  }
  // 足金 / 非足金克重快照，便于事后核对提成怎么来的
  const goldW = Math.round(details.filter(t => t.purity === '足金')
    .reduce((s, t) => s + (Number(t.weight) || 0), 0) * 1000) / 1000;
  const otherW = Math.round((weight - goldW) * 1000) / 1000;

  // 客户档案：优先用手机号实时识别的结果，没识别过就保存时补查一次
  let custId = _rcCustId;
  if (!custId && phone) {
    try {
      const chk = await callEdgeFn('search_customer_by_phone', { phone });
      custId = chk && chk.data ? chk.data.id : null;
    } catch (e) { /* 查不到就按散客存 */ }
  }

  // 认出了档案，但手填姓名和档案不一致，先确认一次，防止号码串号记错人
  if (custId && name && _rcCustName && name !== _rcCustName) {
    const okName = await appConfirm(`这个手机号在档案里是「${_rcCustName}」，你现在填的是「${name}」。确认按「${name}」记这张回收单？`, { title: '姓名不一致', okText: '继续保存', cancelText: '返回修改' });
    if (!okName) return;
  }

  const row = {
    order_no: genRecycleNo(),
    customer_id: custId,
    customer_name: name || null,
    customer_phone: phone || null,
    recycle_date: date,
    total_weight: weight,
    total_amount: paid,          // 记实付：这才是公司真正付出去的钱
    gold_weight: goldW,
    other_weight: otherW,
    pay_method: pay,
    staff_user_id: staff,
    commission_rate: avgRate,
    commission_amount: commission,
    commission_shares: shares,
    remark: remark || null,
    created_by: me.id
  };

  // 单号万一撞了（唯一索引报 duplicate key），换一个号再试，不让用户手动重提
  let data = null, error = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await db.from('gold_recycle_orders').insert([row]).select();
    data = r.data; error = r.error;
    if (!error) break;
    if (!/duplicate key/i.test(error.message || '')) break; // 不是单号冲突，别重试
    row.order_no = genRecycleNo();
  }

  if (error) {
    const dup = /duplicate key/i.test(error.message || '');
    const noCol = /commission_shares/i.test(error.message || '');
    toast(noCol
      ? '数据库还缺「提成分摊」字段：请先执行 db/gold_recycle_commission_split_20261217.sql 第 1 步'
      : (dup ? '单号连续重复，请稍后重试' : '保存失败：' + error.message), 'error');
    return;
  }

  const rid = data && data[0] ? data[0].id : null;
  if (rid) {
    const items = details.map(t => {
      const w = Number(t.weight) || 0;
      return {
        recycle_id: rid,
        purity: t.purity,
        weight: w,
        discount: Number(t.discount) || 0,
        price: Number(t.price) || 0,
        amount: Number(t.amount) || 0,
        commission_amount: Math.round(w * _rcPerGram(t.purity) * 100) / 100
      };
    });
    // 整单凑整单独记一条 0 克明细：台账视图是按明细汇总的，这样统计金额才能和实付对上；
    // 抹零记负数、进位记正数，提成按克重算，0 克不影响任何人
    if (Math.abs(roundOff) >= 0.01) {
      items.push({
        recycle_id: rid,
        purity: roundOff < 0 ? '抹零' : '进位',
        weight: 0,
        discount: 0,
        price: 0,
        amount: roundOff,
        commission_amount: 0
      });
    }
    const { error: ie } = await db.from('gold_recycle_items').insert(items);
    if (ie) {
      // 明细没写进去就把主单撤掉，避免出现"有单没料"的脏数据
      await db.from('gold_recycle_orders').delete().eq('id', rid);
      toast('明细保存失败，已回滚：' + ie.message, 'error');
      return;
    }
  }

  const inlineRO = Math.round(details.reduce((s, t) => s + (Number(t.roundOff) || 0), 0) * 100) / 100;
  closeFormDrawer();
  window._currentTradeInDetails = [];
  window._currentTradeInWeight = 0;
  window._currentTradeInSplit = null;
  // 用「实付 vs 未凑整的原价」算总偏差，行内和整单的凑整一并算进去
  const grossAll = Math.round((amount + inlineRO) * 100) / 100;
  const dev = Math.round((paid - grossAll) * 100) / 100;
  const roTxt = dev < -0.005 ? `（抹零 ¥${fmt(-dev)}）` : (dev > 0.005 ? `（进位 ¥${fmt(dev)}）` : '');
  toast(`回收单已保存：${weight.toFixed(2)} g / 实付 ¥${fmt(paid)}${roTxt}`, 'success');
  loadRecycleOrders();
}

/* ================== 详情 / 删除 ================== */
window.viewRecycleDetail = async function (id) {
  const row = _recycleRows.find(r => Number(r.id) === Number(id));
  if (!row) return;
  const { data: items } = await db.from('gold_recycle_items').select('*').eq('recycle_id', id).order('id');
  const list = items || [];
  const itemsHtml = list.length ? list.map((t, i) => {
    // 整单凑整行：0 克、不计提成，抹零记负、进位记正
    if (t.purity === '抹零' || t.purity === '进位') {
      const off = Number(t.amount) || 0;
      const isDown = off < 0;
      return `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px dashed var(--line-4);">
      <div>
        <div style="font-weight:600;font-size:13px;color:${isDown ? '#b45309' : '#1d4ed8'};">${isDown ? '整单抹零' : '整单进位'}</div>
        <div style="font-size:12px;color:var(--text-6);margin-top:3px;">实付与明细小计的差额，不计提成</div>
      </div>
      <div style="font-weight:700;color:${isDown ? 'var(--danger)' : '#1d4ed8'};">${isDown ? '-¥' : '+¥'}${fmt(Math.abs(off))}</div>
    </div>`;
    }
    const isGold = t.purity === '足金';
    return `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px dashed var(--line-4);">
      <div>
        <div style="font-weight:600;font-size:13px;color:#b45309;">${esc(t.purity)}
          <span style="font-weight:normal;font-size:11px;color:var(--text-5);">(旧料 ${i + 1})</span>
          <span style="font-size:10px;font-weight:600;padding:1px 5px;border-radius:4px;background:${isGold ? '#fef3c7' : 'var(--brand-bg)'};color:${isGold ? '#b45309' : 'var(--brand)'};">${isGold ? '足金档' : '非足金档'}</span>
        </div>
        <div style="font-size:12px;color:var(--text-6);margin-top:3px;">${Number(t.weight).toFixed(2)}g × ${t.price} 元/克${Number(t.discount) > 0 ? ` · 折损 ${t.discount}%` : ''}　<span style="color:var(--success);">提成 ¥${fmt(t.commission_amount)}</span></div>
        ${_tiRoundOffOf(t) > 0
          ? `<div style="font-size:11px;color:#c2410c;margin-top:3px;">原价 ¥${fmt(Number(t.amount) + _tiRoundOffOf(t))}，行内抹零 -¥${fmt(_tiRoundOffOf(t))}</div>`
          : (_tiRoundOffOf(t) < 0
            ? `<div style="font-size:11px;color:#1d4ed8;margin-top:3px;">原价 ¥${fmt(Number(t.amount) + _tiRoundOffOf(t))}，行内进位 +¥${fmt(-_tiRoundOffOf(t))}</div>`
            : '')}
      </div>
      <div style="font-weight:700;color:var(--danger);">¥${fmt(t.amount)}</div>
    </div>`;
  }).join('') : '<div style="color:var(--text-5);font-size:12px;padding:10px 0;">无明细</div>';

  openModal('♻️ 回收单详情', `
    <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-7);margin-bottom:12px;">
      <span>单号：${esc(row.order_no)}</span><span>${esc(row.recycle_date || '')}</span>
    </div>
    <div style="font-size:13px;margin-bottom:12px;">
      <div style="font-weight:600;">${esc(row.customer_name || '散客')} <span style="color:var(--text-5);font-weight:400;">${esc(row.customer_phone || '')}</span></div>
      <div style="color:var(--text-6);font-size:12px;margin-top:4px;">经办人：${esc(_rcStaffName(row.staff_user_id) || '-')}　｜　支付：${esc(row.pay_method || '-')}</div>
      ${(Array.isArray(row.commission_shares) && row.commission_shares.length > 1)
        ? `<div style="color:var(--purple);font-size:12px;margin-top:4px;">提成分摊：${row.commission_shares.map(x => `${esc(_rcStaffName(x.staff_user_id) || '-')} ${x.ratio}%`).join(' · ')}</div>`
        : ''}
    </div>
    <div style="max-height:260px;overflow-y:auto;">${itemsHtml}</div>
    <div style="display:flex;justify-content:space-between;margin-top:12px;padding-top:10px;border-top:1px solid var(--line-3);font-size:14px;font-weight:700;">
      <span>合计 ${Number(row.total_weight).toFixed(2)} g</span><span style="color:var(--danger);">¥${fmt(row.total_amount)}</span>
    </div>
    <div style="text-align:right;font-size:12px;color:var(--success);margin-top:6px;">提成 ¥${fmt(row.commission_amount)}<span style="color:var(--text-5);">（足金 ${Number(row.gold_weight || 0).toFixed(2)}g / 非足金 ${Number(row.other_weight || 0).toFixed(2)}g，加权 ${Number(row.commission_rate || 0).toFixed(2)} 元/克）</span></div>
    ${row.remark ? `<div style="margin-top:8px;padding:8px;background:var(--warn-bg);border-radius:6px;font-size:12px;color:#795548;">${esc(row.remark)}</div>` : ''}
  `);
};

window.deleteRecycle = async function (id) {
  const ok = await appConfirm('确认删除这张回收单？删除后可在回收站恢复。', { title: '删除回收单', okText: '删除' });
  if (!ok) return;
  const { error } = await db.from('gold_recycle_orders').update({ is_deleted: true }).eq('id', id);
  if (error) { toast('删除失败：' + error.message, 'error'); return; }
  toast('已删除'); loadRecycleOrders();
};