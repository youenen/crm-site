// app-recycle.js - 旧料回收（纯收购业务）
// 与订单里的回收料分开记账：订单里的是"以旧换新多余回收"，这里是"只卖旧金不买货"
// 两者通过视图 v_gold_recycle_summary 合并统计克重与金额

let _recycleRows = [];
let _rcRateGold = null;         // 足金回收提成（元/克）
let _rcRateOther = null;        // 非足金回收提成（元/克）
let _recycleSearchTimer = null;
let _rcCustId = null;           // 手机号实时查到的客户档案 id，null 表示散客
let _rcCustName = '';           // 档案里的姓名，保存时用来核对有没有串号
let _rcPhoneTimer = null;       // 手机号查询防抖
let _rcPhoneSeq = 0;            // 查询序号，防止慢请求把新号码的结果覆盖掉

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

async function loadRecycleOrders() {
  const tbody = document.getElementById('recycleTbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-5);">加载中...</td></tr>';
  if (!_staffRows || !_staffRows.length) { try { await loadStaffCache(); } catch (e) { console.warn('[旧料回收] 员工缓存加载失败，顾问姓名会显示成 ID', e); } }

  const kw = (document.getElementById('recycleSearch')?.value || '').trim();
  const from = document.getElementById('recycleFrom')?.value || '';
  const to = document.getElementById('recycleTo')?.value || '';

  let q = db.from('gold_recycle_orders').select('*').eq('is_deleted', false);
  if (isSales()) q = q.eq('staff_user_id', me.id);
  if (from) q = q.gte('recycle_date', from);
  if (to) q = q.lte('recycle_date', to);
  if (kw) {
    const safe = kw.replace(/[(),.!*%]/g, '');
    if (safe) q = q.or(`order_no.ilike.%${safe}%,customer_name.ilike.%${safe}%,customer_phone.ilike.%${safe}%`);
  }

  const { data, error } = await q.order('recycle_date', { ascending: false }).order('id', { ascending: false }).limit(300);
  if (error) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--danger);">加载失败：${esc(error.message)}</td></tr>`;
    return;
  }

  _recycleRows = data || [];
  renderRecycleList();
  loadRecycleStat(from, to);
}

function renderRecycleList() {
  const tbody = document.getElementById('recycleTbody');
  const cnt = document.getElementById('recycleCount');
  if (cnt) cnt.textContent = `共 ${_recycleRows.length} 条${_recycleRows.length >= 300 ? '（已达 300 条上限，请缩小日期范围）' : ''}`;
  if (!tbody) return;

  if (!_recycleRows.length) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:36px;color:var(--text-5);">暂无回收记录，点右上角「+ 新建回收单」</td></tr>';
    return;
  }

  tbody.innerHTML = _recycleRows.map(r => `
    <tr>
      <td style="text-align:center;padding:10px 12px;font-size:12px;font-family:monospace;">${esc(r.order_no)}</td>
      <td style="text-align:center;padding:10px 12px;">
        <div style="font-weight:600;font-size:13px;">${esc(r.customer_name || '散客')}</div>
        <div style="font-size:11px;color:var(--text-5);">${esc(r.customer_phone || '-')}</div>
      </td>
      <td style="text-align:center;padding:10px 12px;font-weight:600;color:#b45309;">${Number(r.total_weight || 0).toFixed(2)} g</td>
      <td style="text-align:center;padding:10px 12px;font-weight:700;color:var(--danger);">¥${fmt(r.total_amount)}</td>
      <td style="text-align:center;padding:10px 12px;font-size:12px;color:var(--text-7);">${esc(r.pay_method || '-')}</td>
      <td style="text-align:center;padding:10px 12px;font-size:12px;">${esc(_rcStaffName(r.staff_user_id) || '-')}</td>
      <td style="text-align:center;padding:10px 12px;font-size:12px;color:var(--success);">¥${fmt(r.commission_amount)}</td>
      <td style="text-align:center;padding:10px 12px;font-size:12px;color:var(--text-7);">${esc(r.recycle_date || '-')}</td>
      <td style="text-align:center;padding:10px 12px;">
        <button class="link-btn blue" style="font-size:12px;" onclick="viewRecycleDetail(${r.id})">详情</button>
        ${isAdmin() ? `<button class="link-btn danger" style="font-size:12px;margin-left:6px;" onclick="deleteRecycle(${r.id})">删除</button>` : ''}
      </td>
    </tr>`).join('');
}

/* ================== 合计（合并订单里的回收料） ================== */
async function loadRecycleStat(from, to) {
  const grid = document.getElementById('recycleStatGrid');
  if (!grid) return;

  // 每页都重新构造 query：不要依赖 builder 复用，翻页时才不会带上上一页的 range
  const buildStatQ = () => {
    let q = db.from('v_gold_recycle_summary')
      .select('source_type, source_id, weight, amount, commission_amount, biz_date');
    if (from) q = q.gte('biz_date', from);
    if (to) q = q.lte('biz_date', to);
    if (isSales()) q = q.eq('staff_user_id', me.id);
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
    card('回收提成', '¥' + fmt(cAll), '按克计提，仅独立回收单', '#1e8e3e') +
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
        <div class="fg"><label>经办人</label><select id="rcStaff">${staffOpts}</select></div>
        <div class="fg"><label>提成（元，按克自动算）</label><input id="rcCommission" readonly value="0.00" style="background:#f9f9f9;color:var(--success);font-weight:600;"></div>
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
};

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
};

/**
 * 整单凑整的限度：和行内一样，超过 TI_ADJUST_MAX 就提醒并清空，不让记。
 * 行内那一侧的同类检查在 app-order.js 的 commitTradeInAmount 里。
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
    toast(dup ? '单号连续重复，请稍后重试' : '保存失败：' + error.message, 'error');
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