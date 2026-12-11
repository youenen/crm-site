// app-recycle.js - 旧料回收（纯收购业务）
// 与订单里的回收料分开记账：订单里的是"以旧换新多余回收"，这里是"只卖旧金不买货"
// 两者通过视图 v_gold_recycle_summary 合并统计克重与金额

let _recycleRows = [];
let _rcRateGold = null;         // 足金回收提成（元/克）
let _rcRateOther = null;        // 非足金回收提成（元/克）
let _recycleSearchTimer = null;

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
        <div class="fg"><label>手机号</label><input id="rcPhone" placeholder="11 位手机号"></div>
      </div>
      <div class="fg-row">
        <div class="fg"><label>回收日期</label><input id="rcDate" type="date" value="${todayLocal()}"></div>
        <div class="fg"><label>支付方式</label>
          <select id="rcPay"><option>现金</option><option>转账</option><option>抵订单</option></select>
        </div>
      </div>
      <div class="fg">
        <label>旧料明细 *</label>
        <div id="tradeInContainer"></div>
        <button type="button" class="link-btn green" onclick="addTradeInRow('calcRecycleTotal()', true, 'recycle')" style="font-size:12px;">+ 添加旧料</button>
      </div>
      <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:12px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;">
        <span style="font-size:13px;color:#166534;">合计：<b id="rcWeightShow">0.00</b> g</span>
        <span style="font-size:18px;font-weight:800;color:var(--danger);">¥<span id="rcAmountShow">0.00</span></span>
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
};

window.calcRecycleTotal = function () {
  getTradeInTotal();                                  // 刷新 _currentTradeInDetails 等缓存
  const details = window._currentTradeInDetails || [];
  const amount = Math.round(details.reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100;
  const weight = window._currentTradeInWeight || 0;
  const wEl = document.getElementById('rcWeightShow');
  const aEl = document.getElementById('rcAmountShow');
  if (wEl) wEl.textContent = weight.toFixed(2);
  if (aEl) aEl.textContent = fmt(amount);
  const cEl = document.getElementById('rcCommission');
  if (cEl) cEl.value = fmt(_rcCommissionOf(details));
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

  await _loadRecycleRate();
  const commission = _rcCommissionOf(details);
  const avgRate = weight > 0 ? Math.round(commission / weight * 100) / 100 : 0;
  // 足金 / 非足金克重快照，便于事后核对提成怎么来的
  const goldW = Math.round(details.filter(t => t.purity === '足金')
    .reduce((s, t) => s + (Number(t.weight) || 0), 0) * 1000) / 1000;
  const otherW = Math.round((weight - goldW) * 1000) / 1000;

  let custId = null;
  if (phone) {
    try {
      const chk = await callEdgeFn('search_customer_by_phone', { phone });
      custId = chk && chk.data ? chk.data.id : null;
    } catch (e) { /* 查不到就按散客存 */ }
  }

  const row = {
    order_no: genRecycleNo(),
    customer_id: custId,
    customer_name: name || null,
    customer_phone: phone || null,
    recycle_date: date,
    total_weight: weight,
    total_amount: amount,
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
    const { error: ie } = await db.from('gold_recycle_items').insert(items);
    if (ie) {
      // 明细没写进去就把主单撤掉，避免出现"有单没料"的脏数据
      await db.from('gold_recycle_orders').delete().eq('id', rid);
      toast('明细保存失败，已回滚：' + ie.message, 'error');
      return;
    }
  }

  closeFormDrawer();
  window._currentTradeInDetails = [];
  window._currentTradeInWeight = 0;
  window._currentTradeInSplit = null;
  toast(`回收单已保存：${weight.toFixed(2)} g / ¥${fmt(amount)}`, 'success');
  loadRecycleOrders();
}

/* ================== 详情 / 删除 ================== */
window.viewRecycleDetail = async function (id) {
  const row = _recycleRows.find(r => Number(r.id) === Number(id));
  if (!row) return;
  const { data: items } = await db.from('gold_recycle_items').select('*').eq('recycle_id', id).order('id');
  const list = items || [];
  const itemsHtml = list.length ? list.map((t, i) => {
    const isGold = t.purity === '足金';
    return `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px dashed var(--line-4);">
      <div>
        <div style="font-weight:600;font-size:13px;color:#b45309;">${esc(t.purity)}
          <span style="font-weight:normal;font-size:11px;color:var(--text-5);">(旧料 ${i + 1})</span>
          <span style="font-size:10px;font-weight:600;padding:1px 5px;border-radius:4px;background:${isGold ? '#fef3c7' : 'var(--brand-bg)'};color:${isGold ? '#b45309' : 'var(--brand)'};">${isGold ? '足金档' : '非足金档'}</span>
        </div>
        <div style="font-size:12px;color:var(--text-6);margin-top:3px;">${Number(t.weight).toFixed(2)}g × ${t.price} 元/克${Number(t.discount) > 0 ? ` · 折损 ${t.discount}%` : ''}　<span style="color:var(--success);">提成 ¥${fmt(t.commission_amount)}</span></div>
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