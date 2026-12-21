// ==========================================
// app-shared.js - 公共通用业务库
// 依赖前置：constants.js、db-init.js、common.js
// 加载顺序：常量 -> db 实例 -> toast/权限函数 -> app-shared -> 业务js
// ==========================================

// ------------------------------
// 【DOM 辅助】等待元素出现
// ------------------------------
/**
 * 等待元素存在，超时返回 null
 * @param {string} selector
 * @param {number} maxMs 最大等待毫秒
 * @returns {Promise<Element|null>}
 */
function waitEl(selector, maxMs = 1200) {
  return new Promise((resolve) => {
    const start = Date.now();
    function tick() {
      const el = document.querySelector(selector);
      if (el) return resolve(el);
      if (Date.now() - start > maxMs) {
        warn(`waitEl 超时：${selector}`);
        return resolve(null);
      }
      requestAnimationFrame(tick);
    }
    tick();
  });
}

// ------------------------------
// 统一请求底层
// ------------------------------
async function fetchEdge(targetUrl, payload, addApiKey = false, method = 'POST') {
  const app = window.__app;
  if (!app || !app.supabase) {
    console.error('[fetchEdge] window.__app 未初始化');
    toast('系统初始化未完成，请刷新页面后重试', 'error');
    throw new Error('APP_NOT_READY');
  }
  const { supabase, SUPABASE_URL, SUPABASE_ANON_KEY } = app;

  // 统一会话获取 + 刷新
  let { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
  if (sessionErr || !sessionData?.session) {
    const r = await supabase.auth.refreshSession();
    sessionData = r.data;
    sessionErr = r.error;
  }
  if (sessionErr || !sessionData?.session) {
    toast('登录已过期，请重新登录', 'error');
    console.error('[fetchEdge] 无有效会话');
    throw new Error('NO_SESSION');
  }
  const token = sessionData.session.access_token;

  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`,
    // Supabase 网关要求 apikey；直连与代理都要带，否则会 401
    'apikey': SUPABASE_ANON_KEY
  };
  void addApiKey;

  const res = await fetch(targetUrl, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(payload)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('[fetchEdge] 异常', targetUrl, res.status, body);
    throw new Error(body.message || body.error || `HTTP ${res.status}`);
  }
  return body;
}

/** 直连 edge 函数（原有 callEdgeFn） */
async function callEdgeFn(name, payload = {}, method = 'POST') {
  const url = `${window.__app.SUPABASE_URL}/functions/v1/${name}`;
  return fetchEdge(url, payload, true, method);
}

/** 本地代理调用 app_api（原有 _callAppApi） */
async function _callAppApi(payload) {
  // 用 SUPABASE_URL 拼接：生产=同源 /api/proxy，本地=线上 worker，避免本地静态服务器 404
  const url = `${window.__app.SUPABASE_URL}/functions/v1/app_api`;
  return fetchEdge(url, payload, true, 'POST');
}

/**
 * 调用 staff_manager 员工管理云函数
 * @param {string} action
 * @param {object} payload
 * @returns {Promise<any>}
 */
async function callStaffFn(action, payload = {}) {
  return callEdgeFn('staff_manager', { action, ...payload });
}

// ------------------------------
// 【导入工具】CSV 单行解析（各页面的导出各自实现，无需通用导出函数）
// ------------------------------
/**
 * 简易 CSV 单行解析（配合导入使用）
 * @param {string} line
 * @returns {string[]}
 */
function parseCsvLine(line) {
  const r = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        q = false;
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"') {
        q = true;
      } else if (ch === ',') {
        r.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
  }
  r.push(cur.trim());
  return r;
}

// ------------------------------
// 【抽屉弹窗】searchModal 通用侧滑抽屉
// ------------------------------
/**
 * 打开侧滑抽屉
 * @param {string} title
 * @param {string} html
 * @param {Function} [onReady] DOM就绪后回调
 */
function openSearchModal(title, html, onReady) {
  // 作废进行中的关闭动画，否则它 360ms 后的 display:none 会把刚打开的抽屉一起关掉
  window._smCloseToken = (window._smCloseToken || 0) + 1;
  document.getElementById('searchModalTitle').textContent = title;
  document.getElementById('searchModalBody').innerHTML = html;
  document.getElementById('searchModalMask').style.display = 'block';

  const m = document.getElementById('searchModal');
  m.style.display = 'flex';
  void m.offsetWidth; // 触发回流，保证动画生效
  m.style.right = '0';

  if (typeof onReady === 'function') {
    Promise.resolve().then(async () => {
      try {
        await onReady();
      } catch (e) {
        console.error('openSearchModal onReady 回调异常', e);
      }
    });
  }
}

/**
 * 关闭侧滑抽屉（带动画）
 */
function closeSearchModal() {
  document.getElementById('searchModalMask')?.style.setProperty('display', 'none');
  const m = document.getElementById('searchModal');
  if (!m) return;
  m.style.right = '-820px';
  const tk = window._smCloseToken = (window._smCloseToken || 0) + 1;
  setTimeout(() => {
    if (tk !== window._smCloseToken) return;  // 期间又打开了新抽屉，别再关它
    m.style.display = 'none';
  }, 360);
}

// 表单提交抽屉封装
let _formDrawerOnConfirm = null;

/**
 * 打开带确认按钮的表单抽屉
 * @param {object} opts
 */
function openFormDrawer(opts) {
  const o = Object.assign({
    title: '',
    body: '',
    submitText: '确认',
    accent: '#1a73e8',
    onConfirm: null
  }, opts || {});
  _formDrawerOnConfirm = typeof o.onConfirm === 'function' ? o.onConfirm : null;

  const btn = _formDrawerOnConfirm
    ? `<button class="btn-primary" style="width:100%;padding:12px;font-size:14px;margin-top:8px;background:${o.accent};" onclick="_runFormDrawerConfirm(this)">${esc(o.submitText)}</button>`
    : '';
  openSearchModal(o.title, o.body + btn);
}

/**
 * 表单抽屉确认回调
 * @param {HTMLElement} btnEl
 */
async function _runFormDrawerConfirm(btnEl) {
  if (!_formDrawerOnConfirm) return closeFormDrawer();
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '处理中...';
  }
  try {
    await _formDrawerOnConfirm();
  } catch (e) {
    toast('操作失败：' + (e && e.message ? e.message : e), 'error');
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  }
}

/**
 * 关闭表单抽屉，清空确认回调
 */
function closeFormDrawer() {
  _formDrawerOnConfirm = null;
  closeSearchModal();
}

// ------------------------------
// 【下拉渲染】员工、客户、推荐人选项
// ------------------------------
/**
 * 构建员工 option 列表
 * @param {string[]|null} roles 角色过滤
 * @param {object} opt
 * @returns {string} html
 */
function buildStaffOptions(roles = null, { emptyLabel = '', activeOnly = false } = {}) {
  let list = (_staffRows || []).slice();
  if (roles) list = list.filter(s => roles.includes(s[S.sRole]));
  if (activeOnly) list = list.filter(s => s.is_active !== false);

  const opts = list.map(s =>
    `<option value="${s[S.sUserId]}">${esc(s[S.sName] || '无姓名')}（${esc(s[S.sRole] || '')}）</option>`
  ).join('');
  return (emptyLabel ? `<option value="">${esc(emptyLabel)}</option>` : '') + opts;
}

/**
 * 推荐人客户下拉选项（去重、排序，上限 800）
 * @param {string} excludeId
 * @returns {string} html
 */
function getReferredByOptions(excludeId) {
  const seen = new Set();
  const list = (_custRows || [])
    .filter(c => c && c.id != null && String(c.id) !== String(excludeId) && !seen.has(String(c.id)) && (seen.add(String(c.id)) || true))
    .sort((a, b) => String(a[S.cName] || '').localeCompare(String(b[S.cName] || ''), 'zh'))
    .slice(0, 800);
  const tail = list.length >= 800 ? '<option value="" disabled>（仅显示前 800 位，可用手机号搜索选择推荐人）</option>' : '';
  return list.map(c => `<option value="${c.id}">${esc(c.name)} (${esc(c.phone || '')})</option>`).join('') + tail;
}

/**
 * 推荐人字段完整 HTML
 * @param {boolean} isDisabled
 * @returns {string} html
 */
function getReferrerFieldHtml(isDisabled = false) {
  return `<div class="fg">
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
      <label style="margin:0; font-weight:500; color:var(--text-2); font-size:13px; white-space:nowrap;">🤝 来店推荐人（老客户）</label>
      ${!isDisabled ? `
        <button type="button" class="btn-secondary"
                style="padding:4px 10px; font-size:12px; border-radius:6px; display:inline-flex; align-items:center; gap:4px; cursor:pointer;"
                onclick="openSearchCustomerModal('referrer')">📞 手机号搜索</button>` : ''}
    </div>
    <select id="cReferredBy" ${isDisabled ? 'disabled style="background:var(--bg-2);color:var(--text-3);cursor:not-allowed;"' : ''}>
      <option value="">无（自然进店）</option>${getReferredByOptions('')}
    </select>
    ${isDisabled ? '<div style="font-size:11px;color:var(--danger);margin-top:4px;">⚠️ 推荐人绑定后不可修改</div>' : ''}
  </div>`;
}

// ------------------------------
// 【手机号查客户】走云端 search_customer_by_phone（可跨销售归属）
// ------------------------------
let _phoneCustMode = 'search';
let _phoneCustRow = null;

/**
 * 手机号查客户 / 选推荐人
 * 数据源统一为 edge 函数 search_customer_by_phone：
 * 销售角色受 RLS 限制只能读到本人客户，跨归属必须由云函数用 service_role 查。
 *
 * 注意：这里必须自建浮层，不能复用 openSearchModal —— 本按钮就长在 #searchModal
 * 的表单内部（客户新增/编辑、开单抽屉都是 openFormDrawer → openSearchModal），
 * 复用会把表单已填内容整块冲掉，回调也一起失效。
 * @param {'search'|'referrer'} mode
 * @param {string} [presetKw] 预填关键字（从开单/新建表单里带过来的手机号或卡号），填了就直接查
 */
function openSearchCustomerModal(mode = 'search', presetKw = '') {
  _phoneCustMode = mode;
  _phoneCustRow = null;
  window._phoneCustLastKey = null;
  document.getElementById('phoneCustModal')?.remove();

  const wrap = document.createElement('div');
  wrap.id = 'phoneCustModal';
  wrap.style.cssText = 'position:fixed;inset:0;z-index:99995;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;padding:16px;';
  wrap.innerHTML = `<div style="background:var(--white);border-radius:14px;width:100%;max-width:460px;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 12px 40px rgba(0,0,0,.25);">
      <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--line-3);flex-shrink:0;">
        <b style="font-size:15px;">${mode === 'referrer' ? '📞 选择来店推荐人' : mode === 'aftersale' ? '📞 手机号查客户（可查他人客户）' : '📞 手机号查客户'}</b>
        <span onclick="closePhoneCustModal()" style="cursor:pointer;color:var(--text-6);font-size:22px;line-height:1;padding:0 4px;">×</span>
      </div>
      <div style="padding:14px 16px;display:flex;flex-direction:column;min-height:0;overflow:hidden;">
        <input type="text" id="phoneCustKw" placeholder="手机号 或 会员卡号" autocomplete="off"
               oninput="onPhoneCustInput(this)"
               onkeydown="if(event.key==='Enter'){event.preventDefault();onPhoneCustInput(this,true)}"
               style="width:100%;box-sizing:border-box;padding:12px;border:1px solid var(--brand);border-radius:8px;font-size:16px;background:#f4f8fe;outline:none;">
        <div id="phoneCustList" style="margin-top:12px;overflow-y:auto;min-height:64px;">
          <div style="color:var(--text-5);font-size:13px;text-align:center;padding:20px;">手机号满 11 位 / 会员卡号满 4 位后自动查询</div>
        </div>
      </div>
    </div>`;
  wrap.addEventListener('click', e => { if (e.target === wrap) closePhoneCustModal(); });
  document.body.appendChild(wrap);
  const kwEl = document.getElementById('phoneCustKw');
  const kw = String(presetKw || '').trim();
  if (kw && kwEl) {
    kwEl.value = kw;
    setTimeout(() => { kwEl.focus(); kwEl.setSelectionRange(kw.length, kw.length); onPhoneCustInput(kwEl, true); }, 60);
  } else {
    setTimeout(() => kwEl?.focus(), 60);
  }
}

window.closePhoneCustModal = function () {
  // 清掉待触发的防抖查询，并让在途请求的结果作废（否则关掉浮层还会白打一次云函数）
  clearTimeout(window._phoneCustTimer);
  window._phoneCustSeq = (window._phoneCustSeq || 0) + 1;
  document.getElementById('phoneCustModal')?.remove();
};

/**
 * 开单抽屉此刻是否真的打开着
 * 注意：#searchModal 关闭只是 display:none + 移出屏幕，DOM 里的 #oCustId 会留在原地，
 * 只靠 getElementById 判断会把列表页的查询误认为"在开单表单里"。
 */
function _isOrderDrawerOpen() {
  const sm = document.getElementById('searchModal');
  if (!sm || sm.style.display === 'none') return false;
  if (sm.getBoundingClientRect().left >= window.innerWidth - 20) return false;
  return !!document.getElementById('oCustId');
}

/**
 * 画像抽屉(.drawer 501)会被开单抽屉(#searchModal 1100)盖死，
 * 需要压在上面时临时提层。只在"从查客户浮层跳画像"这两处用，不动全局层级。
 */
function _raiseProfileLayer() {
  const pm = document.getElementById('profileMask');
  const pd = document.getElementById('profileDrawer');
  if (pm) pm.style.zIndex = '1200';
  if (pd) pd.style.zIndex = '1201';
}

/**
 * 自动判别查询类型：11 位纯手机号走 phone，其余满 4 位按会员卡号查
 * 云函数两种参数都支持且都是精确匹配，不做模糊查询
 */
window.onPhoneCustInput = function (el, force) {
  const raw = String(el.value || '').trim();
  const listEl = document.getElementById('phoneCustList');
  if (!listEl) return;
  clearTimeout(window._phoneCustTimer);
  _phoneCustRow = null;

  if (!raw) {
    window._phoneCustLastKey = null;
    listEl.innerHTML = '<div style="color:var(--text-5);font-size:13px;text-align:center;padding:24px;">手机号满 11 位 / 会员卡号满 4 位后自动查询</div>';
    return;
  }

  const isPhone = /^1\d{10}$/.test(raw);
  // 输入手机号的中途（1 开头、未满 11 位）别当成会员卡号打云函数，
  // 否则每停一次就是一个请求，1 分钟 10 次的限流额度几下就耗光
  if (!isPhone && /^1\d{0,9}$/.test(raw)) {
    window._phoneCustLastKey = null;
    listEl.innerHTML = `<div style="color:var(--text-5);font-size:13px;text-align:center;padding:24px;">手机号还需 ${11 - raw.length} 位</div>`;
    return;
  }
  if (!isPhone && raw.length < 4) {
    window._phoneCustLastKey = null;
    listEl.innerHTML = `<div style="color:var(--text-5);font-size:13px;text-align:center;padding:24px;">会员卡号还需 ${4 - raw.length} 位</div>`;
    return;
  }

  // 同一个关键字不重复打云函数（云函数限流：1 分钟 10 次）
  const key = (isPhone ? 'p:' : 'm:') + raw;
  if (!force && key === window._phoneCustLastKey) return;
  window._phoneCustLastKey = key;

  const payload = isPhone ? { phone: raw } : { member_no: raw };
  const label = isPhone ? '手机号' : '会员卡号';
  listEl.innerHTML = `<div style="color:var(--text-5);font-size:13px;text-align:center;padding:24px;">按${label}查询中...</div>`;
  window._phoneCustTimer = setTimeout(() => lookupPhoneCust(payload, label), force ? 0 : (isPhone ? 250 : 500));
};

/**
 * 调云函数精确查询
 * 云函数内部 select('*') + service_role，返回 customers 全字段并附加 owner_name，
 * 积分/卡号已在返回体内，不需要二次请求
 */
async function lookupPhoneCust(payload, label) {
  const listEl = document.getElementById('phoneCustList');
  if (!listEl) return;

  // 请求序号：慢请求晚回来时不能覆盖用户已经改成的新关键字的结果
  window._phoneCustSeq = (window._phoneCustSeq || 0) + 1;
  const seq = window._phoneCustSeq;

  let cust = null;
  try {
    const ret = await callEdgeFn('search_customer_by_phone', payload);
    if (seq !== window._phoneCustSeq) return;
    cust = (ret && ret.data) || null;
  } catch (e) {
    if (seq !== window._phoneCustSeq) return;
    console.error('[lookupPhoneCust]', e);
    listEl.innerHTML = `<div style="color:var(--danger);padding:16px;font-size:13px;">查询失败：${esc(e.message || '网络异常')}</div>`;
    return;
  }
  if (!cust || !cust.id) {
    _phoneCustRow = null;
    listEl.innerHTML = `<div style="color:var(--text-5);font-size:13px;text-align:center;padding:24px;">未找到该${label || '客户'}<br><span style="font-size:12px;">只支持精确匹配，可到「客户」页新增后再试</span></div>`;
    return;
  }

  _phoneCustRow = cust;
  const r = _phoneCustRow;
  const isMine = String(r.owner_id || '') === String((me && me.id) || '');
  const adminMode = typeof isAdmin === 'function' && isAdmin();
  const canNormal = isMine || adminMode;
  const isReferrer = _phoneCustMode === 'referrer';
  const inOrderForm = _isOrderDrawerOpen();

  const pill = (bg) => `flex:1 1 auto;padding:8px 4px;border:none;border-radius:8px;background:${bg};color:#fff;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;box-shadow:0 2px 4px rgba(0,0,0,.10);`;
  const badge = isMine
    ? '<div style="margin-top:10px;font-size:12px;font-weight:600;color:var(--success);">✓ 归属本人</div>'
    : adminMode
      ? '<span style="display:inline-block;margin-top:10px;padding:2px 10px;border-radius:10px;font-size:11px;font-weight:700;color:var(--white);background:linear-gradient(90deg,var(--brand),var(--brand-light));">管理员模式</span>'
      : `<span style="display:inline-block;margin-top:10px;padding:2px 10px;border-radius:10px;font-size:11px;font-weight:700;color:var(--warn);background:#fff3e0;">归属：${esc(r.owner_name || '其他同事')}</span>`;

  const isAftersale = _phoneCustMode === 'aftersale';

  let btns;
  if (isAftersale) {
    // 售后选客户不涉及业绩归属，谁接待都能选，选中即可
    btns = `<button onclick="pickPhoneCust('${r.id}')" style="${pill('var(--success)')}">✅ 选中此客户</button>`;
  } else if (isReferrer) {
    // 推荐人只是绑个关系，不给开单/接待入口；仅本人或店长·超管可以顺便看画像
    btns = `<button onclick="pickPhoneCust('${r.id}')" style="${pill('var(--success)')}">🤝 设为来店推荐人</button>`;
    if (isMine || adminMode) {
      btns += `<button onclick="phoneCustAction('profile')" style="${pill('var(--brand)')}">👤 查看360画像</button>`;
    }
  } else if (inOrderForm && canNormal) {
    btns = `<button onclick="pickPhoneCust('${r.id}')" style="${pill('var(--success)')}">✅ 选中此客户</button>
            <button onclick="phoneCustAction('profile')" style="${pill('var(--brand)')}">👤 查看360画像</button>`;
  } else if (inOrderForm) {
    // 手上这张是"正常单"，客户却归属别人：硬塞进去业绩会算错，
    // 直接转成临时接待开单（openAddOrderForTempCust 会覆盖当前抽屉）
    btns = `<button onclick="phoneCustAction('tempOrder')" style="${pill('#f2994a')}">🧾 临时接待开单</button>
            <button onclick="phoneCustAction('profile')" style="${pill('var(--brand)')}">👤 查看360画像</button>`;
  } else if (canNormal) {
    btns = `<button onclick="phoneCustAction('profile')" style="${pill('var(--brand)')}">👤 查看360画像</button>
            <button onclick="phoneCustAction('order')" style="${pill('var(--success)')}">🧾 为该客户开单</button>
            <button onclick="phoneCustAction('followup')" style="${pill('#0ea5e9')}">📝 登记跟进</button>
            <button onclick="phoneCustAction('ticket')" style="${pill('#f97316')}">🛠️ 售后工单</button>`;
  } else {
    btns = `<button onclick="phoneCustAction('profile')" style="${pill('var(--brand)')}">👤 查看360画像</button>
            <button onclick="phoneCustAction('tempOrder')" style="${pill('#f2994a')}">🧾 临时接待开单</button>
            <button onclick="phoneCustAction('tempVisit')" style="${pill('#f59e0b')}">📝 临时接待</button>
            <button onclick="phoneCustAction('ticket')" style="${pill('#f97316')}">🛠️ 售后工单</button>`;
  }

  listEl.innerHTML = `
    <div style="padding:14px;border:1px solid #bbf7d0;border-radius:10px;background:#e8f5e9;">
      <div style="font-weight:700;font-size:17px;color:#1f2937;">${esc(r.name || '未填写')}</div>
      <div style="font-size:13px;color:#374151;margin-top:6px;">手机号：${esc(r.phone || '-')}${r.member_card_no ? `　｜　卡号：${esc(r.member_card_no)}` : ''}</div>
      <div style="font-size:13px;color:#374151;margin-top:4px;">生命周期：${esc(r.lifecycle || '未标注')}　｜　RFM：${esc(r.rfm || '未标注')}</div>
      <div style="font-size:13px;color:#374151;margin-top:4px;">累计贡献：¥${fmt(r.total_spend)}　｜　最近到店：${r.last_visit ? dateStr(r.last_visit) : '-'}</div>
      <div style="font-size:13px;color:#374151;margin-top:4px;">归属顾问：${esc(r.owner_name || '-')}　｜　🪙 ${r.current_points != null ? r.current_points : 0} 分</div>
      ${badge}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:12px;">${btns}</div>
      ${(!isReferrer && !inOrderForm) ? '<div style="margin-top:10px;"><button onclick="phoneCustAction(\'back\')" style="padding:8px 14px;border:1px solid var(--line);border-radius:8px;background:var(--white);color:var(--text-2);font-size:13px;cursor:pointer;">← 返回客户列表</button></div>' : ''}
    </div>`;
}

/**
 * 手机号查客户结果卡上的动作分派
 * @param {'profile'|'order'|'followup'|'tempOrder'|'tempVisit'|'back'} action
 */
/**
 * 打开客户画像并滚到「新增跟进记录」表单。
 * 右键「接待跟进」和手机号查客弹窗的「跟进」共用这一处。
 * 注意：右键那个入口以前调的是不存在的 openProfileFromCloud，
 * 报错被菜单的 try/catch 吞掉，所以点了完全没反应。
 */
async function openFollowUpPanel(id, row, fromCloud) {
  if (!id || typeof openProfile !== 'function') { toast('暂时打不开客户画像，请刷新页面重试', 'error'); return; }
  _raiseProfileLayer();
  await openProfile(id, !!fromCloud, row || undefined);
  // 抽屉有滑入动画，等它稳定再滚，否则滚到一半被重排顶回去
  setTimeout(() => {
    // 画像没打开（客户被删/无权限）时不要拿上一个客户的表单瞎滚
    const shown = (typeof _profileCust !== 'undefined' && _profileCust) ? String(_profileCust.id) : '';
    if (shown !== String(id)) return;
    const form = document.querySelector('#profileBody .record-form');
    if (!form) { toast('这个客户当前没有跟进填写的权限', 'warning'); return; }
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => {
      try { document.getElementById('vContent')?.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    }, 380);
  }, 420);
}

window.phoneCustAction = async function (action) {
  const r = _phoneCustRow || {};
  const id = r.id;

  if (action === 'back') {
    closePhoneCustModal();
    const pc = document.getElementById('page-customers');
    if (pc && pc.offsetParent === null && typeof switchPage === 'function') switchPage('customers');
    return;
  }

  closePhoneCustModal();
  if (!id) return;

  if (action === 'profile') {
    _raiseProfileLayer();
    if (typeof openProfile === 'function') await openProfile(id, false, r);
    return;
  }
  if (action === 'order') {
    if (typeof routeOrderByOwnership === 'function') await routeOrderByOwnership(id, r);
    return;
  }
  if (action === 'followup') {
    // 正常跟进表单在画像里，先开画像再滚到跟进区
    await openFollowUpPanel(id, r, false);
    return;
  }
  if (action === 'tempOrder') {
    if (typeof openAddOrderForTempCust === 'function') await openAddOrderForTempCust(id, r);
    return;
  }
  if (action === 'tempVisit') {
    if (typeof openProfileVisitRecord === 'function') await openProfileVisitRecord(id, r);
    return;
  }
  if (action === 'ticket') {
    // 售后接待常见路径：客户拿货来修，用手机号查到人直接开工单
    openAddTicketLazy(id, '', '', r);
    return;
  }
};

window.pickPhoneCust = function (id) {
  const r = _phoneCustRow || {};
  if (!id || String(r.id) !== String(id)) return;   // 结果卡已过期，别再往里回填
  const text = `${r.name || '未命名'} (${r.phone || ''})`;
  const mode = _phoneCustMode;
  closePhoneCustModal();

  // 0) 售后：回填到售后表单
  //    列表过滤条用不带后缀的 id，建档弹窗用 *M 后缀（同 id 会串，必须分开）
  if (mode === 'aftersale') {
    const wrapM = document.getElementById('asDirectCustWrap');
    const suffix = (wrapM && wrapM.offsetParent !== null) ? 'M' : '';
    const idEl = document.getElementById(`asCustId${suffix}`);
    if (!idEl) { if (typeof toast === 'function') toast('售后表单未就绪，请重新打开', 'error'); return; }
    idEl.value = String(id);
    const setVal = (key, val) => {
      const el = document.getElementById(`asCust${key}${suffix}`);
      if (el) el.value = val;
    };
    setVal('Name', r.name || '');
    setVal('Phone', r.phone || '');
    setVal('Search', `${r.name || ''} ${r.phone || ''}`.trim());
    // 过滤条选完客户直接刷新列表；建档弹窗里只回填不刷新
    if (!suffix && typeof loadAftersalesList === 'function') loadAftersalesList(1);
    return;
  }

  // 1) 推荐人：写入 cReferredBy（下拉只含前 800 位，必要时补 option）
  if (mode === 'referrer') {
    const sel = document.getElementById('cReferredBy');
    if (!sel) { if (typeof toast === 'function') toast('推荐人字段未就绪，请重新打开表单', 'error'); return; }
    if (!Array.from(sel.options).some(o => o.value === String(id))) {
      const opt = document.createElement('option');
      opt.value = String(id);
      opt.textContent = text;
      sel.appendChild(opt);
    }
    sel.value = String(id);
    return;
  }

  // 2) 开单抽屉内：同时回填客户，避免"查到了却没选中"
  const custSel = _isOrderDrawerOpen() ? document.getElementById('oCustId') : null;
  if (custSel) {
    // 正常单只能开给本人/管理员名下客户，归属别人的必须走临时接待。
    // 例外：正在「修改」一张已存在的订单（_currentEditingOrderId 有值）时不拦——
    // 临时接待开出的单归属人不是当前销售，退回后要改商品就必须回填这个客户，
    // 被这里挡住会表现成"客户没回填 + 一个看不懂的提示"，订单也就改不了了。
    // 订单所属客户由服务端 update_order_with_items 锁定，前端放开选人不会改错客户。
    const _editingOrder = (typeof _currentEditingOrderId !== 'undefined' && !!_currentEditingOrderId);
    if (!_editingOrder && String(r.owner_id || '') !== String(me && me.id) && !(typeof isAdmin === 'function' && isAdmin())) {
      if (typeof toast === 'function') toast('该客户归属他人，请用「临时接待开单」', 'error');
      return;
    }
    if (!Array.from(custSel.options).some(o => o.value === String(id))) {
      const opt = document.createElement('option');
      opt.value = String(id);
      opt.textContent = text;
      custSel.appendChild(opt);
    }
    custSel.value = String(id);
    const inp = document.getElementById('oCustSearch');
    // 程序回填是直接给 input.value 赋值，不会触发 input 事件，不需要额外落地"回填中"标记
    if (inp) { inp.value = text; inp.style.color = '#333'; }

    const hint = document.getElementById('oCustPointsHint');
    const availEl = document.getElementById('oAvailablePoints');
    if (hint) {
      if (r.current_points != null) {
        hint.textContent = `该客户当前可用积分：${r.current_points}`;
        hint.style.display = 'block';
      } else {
        hint.style.display = 'none';
      }
    }
    if (availEl && r.current_points != null) availEl.textContent = r.current_points;

    if (typeof onOrderCustChange === 'function') onOrderCustChange();
    // 开单抽屉里"选中此客户"只负责选中，画像走卡片上单独的按钮，别打断开单
    return;
  }

  // 3) 客户列表页：同步按手机号定位，避免"查完人列表还停在原来那一页"
  // 不要往 window._customers 里写：它和 _custRows 是同一个数组引用，
  // 塞进去会把客户混入当前页数据，分页条数也对不上
  const ce = document.getElementById('custSearch');
  if (ce) {
    ce.value = r.phone || r.member_card_no || '';
    if (typeof clearDrillFilter === 'function') clearDrillFilter();
    if (typeof loadCustomers === 'function') {
      // 不重置页码会沿用原来的第 N 页，跨页取不到这个客户就渲染成"暂无数据"
      _custPage = 1;
      if (_custLoading) setTimeout(loadCustomers, 150);
      else loadCustomers();
    }
  }

  // 4) 弹 360° 画像（客户对象直接传进去，跨归属客户不必回表查）
  _raiseProfileLayer();
  if (typeof openProfile === 'function') openProfile(id, false, r);
};

// ------------------------------
// 【通用分页条】客户列表 / 订单 / 公海共用
// ------------------------------
/**
 * 画一条分页：共 N 条 + 首页/上一页/页码/下一页/末页 + 每页条数
 * onclick 里直接赋值顶层 let 变量（_custPage 这类），和原来各写一套时的写法保持一致——
 * 顶层 let 不挂在 window 上，但内联事件在全局词法作用域里能访问到。
 * @param {HTMLElement} el 容器
 * @param {{total:number, page:number, size:number,
 *          setVar:string, sizeVar:string, onPage:string,
 *          sizes?:number[], unit?:string}} o
 */
function renderPager(el, o) {
  if (!el) return;
  // total 为 null/undefined 表示「计数失败，总数未知」：
  // 以前这种情况会把本页条数当总数，页码永远只剩 1 页，翻页按钮全变灰 —— 看着像摆设。
  // 现在改成未知模式：显示「共 ? 条」，用 hasMore（本页是否已满）判断有没有下一页。
  const unknown = (o.total === null || o.total === undefined || o.total === '');
  const total = unknown ? 0 : (Number(o.total) || 0);
  const size = Number(o.size) || 20;
  const page = Math.max(1, Number(o.page) || 1);
  const hasMore = typeof o.hasMore === 'boolean' ? o.hasMore : (page * size < total);
  const pages = unknown ? page + (hasMore ? 1 : 0) : Math.max(1, Math.ceil(total / size));
  const sizes = o.sizes || [10, 20, 50, 100];

  const go = n => `${o.setVar}=${n};${o.onPage}`;
  const btn = (txt, n, off, title) =>
    `<button title="${title}" ${off ? 'disabled' : ''} onclick="${go(n)}" style="padding:3px 9px;border-radius:4px;border:1px solid var(--line-2);background:var(--white);cursor:${off ? 'not-allowed' : 'pointer'};color:${off ? '#ccc' : 'var(--text-8)'};">${txt}</button>`;

  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <span style="font-size:13px;color:var(--text-7);">共 ${unknown ? '?' : total} ${o.unit || '条'}${unknown ? '（总数统计失败，可逐页翻看）' : ''}</span>
      ${btn('|&lt;', 1, unknown ? page <= 1 : page <= 1, '首页')}
      ${btn('&lt;', page - 1, page <= 1, '上一页')}
      <span style="font-size:13px;color:var(--text-8);">第 ${page} / ${unknown ? '?' : pages} 页</span>
      ${btn('&gt;', page + 1, page >= pages, '下一页')}
      ${btn('&gt;|', pages, unknown || page >= pages, '末页')}
      <select onchange="${o.sizeVar}=Number(this.value);${o.setVar}=1;${o.onPage}" style="padding:3px 6px;border-radius:4px;border:1px solid var(--line-2);outline:none;">
        ${sizes.map(n => `<option value="${n}" ${size === n ? 'selected' : ''}>每页 ${n} 条</option>`).join('')}
      </select>
    </div>`;
}
window.renderPager = renderPager;

// ------------------------------
// 【按需加载】图表库 Chart.js
// 以前在 index.html 的 <head> 里同步引入（205KB），会阻塞首屏。
// 现在改成第一次真要画图时才插 <script>，之后全局复用；并发调用共用同一个 Promise，不会重复下载。
// 调用方约定：函数开头 if(!window.Chart){ ensureChartLib().then(()=>自己再跑一次); return; }
// ------------------------------
let _chartLibPromise = null;
function ensureChartLib() {
  if (window.Chart) return Promise.resolve(window.Chart);
  if (_chartLibPromise) return _chartLibPromise;
  _chartLibPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    // 相对路径：本地 file:// 验证和 Cloudflare Pages 都能用
    s.src = 'js/chart.umd.min.js';
    s.async = true;
    s.onload = () => {
      if (window.Chart) { resolve(window.Chart); return; }
      _chartLibPromise = null; // 允许下次重试
      reject(new Error('chart.umd.min.js 已加载但没有暴露 Chart'));
    };
    s.onerror = () => {
      _chartLibPromise = null;
      reject(new Error('chart.umd.min.js 加载失败（文件是否已上传到部署目录？）'));
    };
    document.head.appendChild(s);
  });
  return _chartLibPromise;
}
window.ensureChartLib = ensureChartLib;

// ------------------------------
// 【按需加载】二维码库 qrcode.min.js（20KB）
// 只有点「专属护照」看二维码时才用得上，没必要让所有人在首屏都下一个。
// 用法与 ensureChartLib 一致：await 之后再判断 window.QRCode。
// ------------------------------
let _qrcodeLibPromise = null;
function ensureQrcodeLib() {
  if (window.QRCode) return Promise.resolve(window.QRCode);
  if (_qrcodeLibPromise) return _qrcodeLibPromise;
  _qrcodeLibPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'js/qrcode.min.js';
    s.async = true;
    s.onload = () => {
      if (window.QRCode) { resolve(window.QRCode); return; }
      _qrcodeLibPromise = null;
      reject(new Error('qrcode.min.js 已加载但没有暴露 QRCode'));
    };
    s.onerror = () => {
      _qrcodeLibPromise = null;
      reject(new Error('qrcode.min.js 加载失败'));
    };
    document.head.appendChild(s);
  });
  return _qrcodeLibPromise;
}

// ------------------------------
// 【缓存加载】员工、客户标签缓存
// ------------------------------
/**
 * 加载员工缓存（优先云函数，失败兜底直查表）
 */
/** 正在进行的员工列表请求：启动时 app-boot 和 initRoleUI 会几乎同时调这里，
 *  没有这层去重就会把同一个 staff_manager 云函数（约 1 秒）跑两遍。 */
let _staffLoading = null;
async function loadStaffCache() {
  if (_staffLoading) return _staffLoading;      // 并发调用共用同一个请求
  _staffLoading = (async () => {
    try {
      if (typeof isFinance === 'function' && isFinance()) {
        const { data } = await db.from('staff_roles').select('*').order('id');
        _staffRows = data || [];
        return;
      }
      const result = await callStaffFn('list');
      _staffRows = Array.isArray(result.data) ? result.data : [];
    } catch (e) {
      try {
        const { data } = await db.from('staff_roles').select('*').order('id');
        _staffRows = data || [];
      } catch (e2) {
        _staffRows = [];
      }
    }
  })().finally(() => { _staffLoading = null; });
  return _staffLoading;
}

/**
 * 加载客户标签映射表 _custTagMap
 */
async function loadCustTagMap() {
  try {
    const { data } = await db.from('customer_tags').select('customer_id, tag_id, tags(name,category)');
    const map = {};
    (data || []).forEach(r => {
      const name = r.tags && r.tags.name;
      if (!name) return;
      if (!map[r.customer_id]) map[r.customer_id] = [];
      map[r.customer_id].push({ id: r.tag_id, name, category: r.tags.category });
    });
    _custTagMap = map;
  } catch (e) {
    _custTagMap = {};
  }
}

// ------------------------------
// 【短信模板常量】客户关怀文案
// ------------------------------
const BIRTHDAY_PRE_SCRIPT = '您好，提前祝您生日快乐！我们为您预留了生日专属到店礼遇，期待您近期来店品鉴。';
const BIRTHDAY_DAY_SCRIPT  = '生日快乐！愿您新的一岁平安喜乐、所愿皆成，店里已为您备好生日专属礼遇，有空来坐坐呀~';
const ANNIV_PRE_SCRIPT     = '您好，您的纪念日临近，我们为您提前准备了专属关怀礼遇，欢迎近期到店领取。';
const ANNIV_DAY_SCRIPT     = '纪念日快乐！感谢一路相伴，店里为您准备了专属关怀礼，欢迎到店领取。';
const SLEEP_WAKE_SCRIPT    = '好久不见，最近店里上了不少新款，为您留了一份专属礼遇，有空来看看呀~';

/**
 * 客户头像（2026-12-19）
 * 以前一律是同一个蓝圈 + 姓氏首字，男女看不出来。现在按 customers.gender 分色，并在右下角挂 ♂ / ♀ 角标。
 * @param {string} name   客户名（取首字）
 * @param {string} gender '男' / '女' / 空
 * @param {string} [extra] 额外 class，如 'cust-avatar-sm'（订单列表用的小号）
 */
function custAvatarHtml(name, gender, extra){
  const nm = String(name || '').trim();
  const ch = nm ? nm.slice(0, 1) : '?';
  const g = String(gender || '');
  const gc = g.indexOf('女') >= 0 ? 'female' : (g.indexOf('男') >= 0 ? 'male' : 'unknown');
  return '<div class="cust-avatar ' + gc + (extra ? ' ' + extra : '') + '" title="' + (gc === 'female' ? '女' : gc === 'male' ? '男' : '性别未填') + '">' + esc(ch) + '</div>';
}

/** 称呼兜底（没加载 app-order-ai.js 时用） */
function _bdCall(name, gender){
  const nm = String(name || '').trim();
  if(!nm) return '您';
  const surname = nm.charAt(0);
  if(gender === '女') return surname + '姐';
  if(gender === '男') return nm.length >= 3 ? surname + '先生' : surname + '哥';
  return nm.length <= 3 ? nm : '您';
}

/** 量词：手链说「条」、戒指说「枚」，说错一眼假 */
const _BD_MEASURE = [['手链','条'],['手镯','只'],['戒指','枚'],['项链','条'],['耳钉','对'],['耳环','对'],['吊坠','个'],['金条','根'],['转运珠','颗'],['镯','只'],['戒','枚'],['链','条'],['坠','个'],['珠','颗'],['耳','对']];
function _bdMeasure(item){
  const s = String(item || '');
  for(const [k, v] of _BD_MEASURE) if(s.includes(k)) return v;
  return '件';
}

/**
 * 生日祝福话术生成器（2026-12-17 首版，2026-12-18 重写）
 *
 * 不再「一条文案发全店」。现在的做法：
 *   ① 先分场景：今天 / 提前 N 天 × 有上次购买 / 很久没来（≥120 天）/ 信息很少
 *   ② 每个场景 3 句，重要客户（核心/重要/VIP）再多一句更亲近的
 *   ③ 同一客户稳定命中同一句（按 id 做种子），换客户才换语气——
 *      每次刷新都随机换一句反而像机器人在试模板
 *   ④ 语气基调：短、像人说话、只留一句轻邀约，不硬推销
 *
 * @param {object} c     客户对象（name/gender/last_visit/rfm 可选）
 * @param {object} opt   { days: 距生日天数(0=今天), lastItem: 上次买的品类, rfm, storeName, variant }
 * @returns {string}
 */
function buildBlessingScript(c, opt) {
  opt = opt || {};
  const cust = c || {};
  const name = String(cust[S.cName] || cust.name || '').trim();
  const gender = String(cust.gender || '');
  // 注意：_aiSalutation 返回的是 {friendly, formal} 对象，不是字符串。
  // 以前直接拿来拼字符串，话术开头就变成了「[object Object]，生日快乐！…」
  let call = _bdCall(name, gender);
  if (typeof _aiSalutation === 'function') {
    const sal = _aiSalutation(name, gender);
    if (sal && typeof sal === 'object' && sal.friendly) call = String(sal.friendly);
    else if (typeof sal === 'string' && sal) call = sal;
  }
  const store = opt.storeName || '周大福双塔路店';
  const meName = (typeof me !== 'undefined' && me && typeof isSales === 'function' && isSales()) ? (me[S.sName] || '') : '';
  const intro = meName ? `我是${store}的${meName}，` : '';
  const lastVisit = cust[S.cLast] || cust.last_visit;
  const daysSince = lastVisit ? Math.floor((Date.now() - new Date(lastVisit).getTime()) / 86400000) : null;
  const item = String(opt.lastItem || '').trim();
  const thing = item ? `那${_bdMeasure(item)}${item}` : '';
  const isToday = (opt.days == null) || Number(opt.days) === 0;
  const n = Math.max(1, Math.round(Number(opt.days) || 0));
  const rfm = String(opt.rfm || cust.rfm || cust['RFM'] || '');
  const isVip = /核心|重要|VIP|金卡|钻石/i.test(rfm);
  const far = daysSince != null && daysSince >= 120;
  const bank = [];

  if (isToday) {
    if (item) {
      bank.push(`${call}，生日快乐！今天想起您了。上次您挑的${thing}还喜欢吧？生日月过来我帮您免费清洗保养一次，顺带看看新到的款，位置我给您留着。`);
      bank.push(`${call}，祝您生日快乐！新的一岁，愿您被生活温柔对待。${intro}店里给寿星备了份小心意，不着急，哪天路过进来拿就行。`);
      bank.push(`${call}，生日快乐！不打扰您过节，就说一句真心的：一年比一年顺。生日礼我给您留着，什么时候方便什么时候来。`);
    } else if (far) {
      bank.push(`${call}，生日快乐！算了算有 ${daysSince} 天没见您了，不知道最近忙不忙。今天先祝您顺顺当当，有空回店里坐坐，我还记得您喜欢什么样的。`);
      bank.push(`${call}，今天是您生日，先祝您生日快乐。好久没见，不推销，就想说声祝福。要是首饰想做次保养，随时来，我给您排个不用等的时段。`);
      bank.push(`${call}，生日快乐！这一年辛苦了。生日月给自己挑点什么也好，什么都不买也行，进来喝杯茶我都高兴。`);
    } else {
      bank.push(`${call}，生日快乐！${intro}没什么事，就想跟您说声祝福：新的一岁，平安、健康、心里踏实。店里有份生日小礼，您哪天方便过来拿就好。`);
      bank.push(`${call}，今天您生日，先祝您生日快乐！愿这一年少操心、多开心。生日礼我给您留着，随时来取，不用特意挑日子。`);
      bank.push(`${call}，生日快乐！认识您挺开心的，谢谢您一直照顾生意。生日月到店有份专属礼遇，您有空时言语一声，我提前备好。`);
    }
    if (isVip) bank.push(`${call}，生日快乐！您是我们最念着的老朋友，这天必须亲自说句祝福。专属礼遇已经给您备好，您定个时间，我等着您。`);
  } else {
    if (item) {
      bank.push(`${call}，还有 ${n} 天就是您的生日，先提前说声生日快乐！生日月到店能免费给${thing}做次保养，还能用上生日工费礼，您看哪天方便，我提前留位置。`);
      bank.push(`${call}，提前祝您生日快乐，还有 ${n} 天。我记着您上次挑的${thing}，生日月正好过来保养翻新一下，顺手看看新到的款，不催您买。`);
    } else if (far) {
      bank.push(`${call}，您的生日还有 ${n} 天，提前祝您生日快乐！好久没见您了，趁生日月回来看看？我留了份小心意，时间您定，我配合。`);
      bank.push(`${call}，还有 ${n} 天就生日啦，先提前道声祝福。这段时间要是有首饰想保养、改圈，趁生日月一块儿过来，我帮您弄好。`);
    } else {
      bank.push(`${call}，还有 ${n} 天就是您生日，先提前祝您生日快乐！店里给寿星备了小心意，我先帮您留一份，您哪天空了过来拿。`);
      bank.push(`${call}，提前祝您生日快乐，还有 ${n} 天。生日月的礼遇我给您记着了，等您有空过来，不着急。`);
      bank.push(`${call}，您的生日快到了（还有 ${n} 天），先提前道一声祝福。生日礼我放在柜台，您什么时候方便什么时候来。`);
    }
    if (isVip) bank.push(`${call}，还有 ${n} 天就是您生日，提前祝您生日快乐！老朋友的生日我们记着，专属礼遇已备好，您定时间我候着。`);
  }

  // 稳定轮换：同一客户固定命中同一句，换客户才换语气
  const seedStr = String(cust.id || name || 'x');
  let seed = 0;
  for (let i = 0; i < seedStr.length; i++) seed = (seed * 31 + seedStr.charCodeAt(i)) % 100000;
  const idx = (opt.variant != null) ? (Math.abs(Number(opt.variant)) % bank.length) : (seed % bank.length);
  return bank[idx] || bank[0];
}

/**
 * 客户在微信里能被搜到的关键词：优先微信号/昵称，没有则退回手机号
 * @param {object} c 客户对象
 * @returns {string}
 */
function wechatSearchKey(c) {
  if (!c) return '';
  const wx = String(c.wechat_id || '').trim();
  if (wx) return wx;
  // 微信号没填时，微信里的「备注名」同样能在搜索框搜到人，比手机号更好使
  const remark = String(c.wechat_remark || '').trim();
  if (remark) return remark;
  return String(c.phone || '').trim();
}

/**
 * 生成唤起对应 App 的链接
 *
 * Android 必须用 intent:// 写法：Chromium 内核的浏览器（华为/小米/OPPO/vivo 自带、
 * Chrome）对网页里直接跳 weixin:// 会静默丢弃，表现就是"点了只弹提示、App 不打开"。
 * intent:// 交给系统解析，能按包名找到已安装的 App。
 *
 * 判定刻意做成"排除法"而不是"找 Android 字样"：浏览器「添加到桌面」生成的快捷方式
 * 往往跑在独立容器里，UA 被改写、可能不含 Android，按关键字判会误退到 weixin://，
 * 于是快捷方式里点了没反应。所以只有确定是 iOS 或桌面才用裸 scheme，其余全走 intent。
 * @param {'wechat'|'wxwork'} kind
 * @returns {string} 可直接放进 <a href> 的地址
 */
function wechatHref(kind) {
  const ua = navigator.userAgent || '';
  const isWork = kind === 'wxwork';
  const scheme = isWork ? 'wxwork' : 'weixin';

  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isDesktop = !/Android/i.test(ua) && /Windows|Macintosh|CrOS|X11|Linux x86|Linux i686/i.test(ua);
  if (isIOS || isDesktop) return scheme + '://';

  const pkg = isWork ? 'com.tencent.wework' : 'com.tencent.mm';
  return `intent://#Intent;scheme=${scheme};package=${pkg};end`;
}

/**
 * 当前页面跑在哪个内置浏览器里
 *
 * 微信/企业微信的内置浏览器不允许唤起"自己"：在微信里点 weixin:// ，
 * 系统会直接丢掉这个请求，表现就是点了只弹提示、什么都不发生。
 * 这种情况必须提前判断并改话术，不能硬跳。
 * @returns {'wechat'|'wxwork'|''}
 */
function currentWebView() {
  const ua = navigator.userAgent || '';
  // 企业微信的 UA 同时含 wxwork 和 MicroMessenger，必须先判 wxwork
  if (/wxwork/i.test(ua)) return 'wxwork';
  if (/MicroMessenger/i.test(ua)) return 'wechat';
  return '';
}

/**
 * 原生链接版跳转（配合 <a href> 使用，地址由 wechatHref 生成）
 *
 * 为什么不用 JS 抛跳转：移动浏览器只认"元素被真实点击后跟随 href"这条路，
 * JS 里 location.href 赋值、动态 <a>.click() 在不少手机浏览器和 WebView 里
 * 会被静默拦截。所以按钮必须是真 <a href>，onclick 只负责复制，
 * 返回 true 让浏览器自己完成跳转，返回 false 阻止跳转。
 * @param {'wechat'|'wxwork'} kind
 * @param {string|object} cust
 * @param {string} [overrideKey]
 * @returns {boolean} true = 允许浏览器按 href 跳转
 */
function jumpWechatLink(kind, cust, overrideKey) {
  const isWork = kind === 'wxwork';
  const appName = isWork ? '企业微信' : '微信';

  let c = (cust && typeof cust === 'object') ? cust : null;
  if (!c && cust != null) {
    const sid = String(cust);
    c = (window._customers || []).find(x => String(x.id) === sid) || null;
    if (!c) { try { if (_profileCust && String(_profileCust.id) === sid) c = _profileCust; } catch (e) {} }
  }
  const key = String(overrideKey || '').trim() || wechatSearchKey(c);
  if (!key) {
    // 本地对象缺字段（精简 preset / 旧缓存）时查库补救。
    // 这一跳是异步的，赶不上本次点击的手势，所以只复制并提示用户再点一次。
    if (cust != null && /^\d+$/.test(String(cust))) {
      db.from('customers').select('phone,wechat_id,wechat_remark').eq('id', Number(cust)).maybeSingle()
        .then(({ data }) => {
          const k2 = wechatSearchKey(data);
          if (k2) {
            copyTextSync(k2);
            toast(`已复制「${k2}」，再点一次按钮就能跳转`, 'success');
          } else {
            toast(`该客户没填微信号和手机号，无法在${appName}搜索`, 'warning');
          }
        })
        .catch(() => toast(`该客户没填微信号和手机号，无法在${appName}搜索`, 'warning'));
    } else {
      toast(`该客户没填微信号和手机号，无法在${appName}搜索`, 'warning');
    }
    return false;
  }

  // 已经在该 App 的内置浏览器里，跳转必然失败，直接告诉用户怎么用
  if (currentWebView() === kind) {
    toast(`你现在就在${appName}里，直接粘贴「${key}」到搜索框即可`, 'warning');
    return false;
  }

  const copied = copyTextSync(key);
  const pasteHint = isMobileDevice()
    ? '长按粘贴'
    : (/Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘V 粘贴' : 'Ctrl+V 粘贴');
  toast(copied
    ? `已复制「${key}」，在${appName}搜索框${pasteHint}`
    : `在${appName}搜索「${key}」`, copied ? 'success' : 'warning');
  warnIfStillHere(appName, key);
  return true;
}

/**
 * 纯唤起 App（不复制任何内容），配合 <a href> 使用
 * @param {'wechat'|'wxwork'} kind
 * @returns {boolean} true = 允许浏览器按 href 跳转
 */
function openAppLink(kind) {
  const appName = kind === 'wxwork' ? '企业微信' : '微信';
  if (currentWebView() === kind) {
    toast(`你现在就在${appName}里，无需再次打开`, 'warning');
    return false;
  }
  return true;
}

/**
 * 唤起失败后的手动指引卡片
 *
 * 独立窗口（桌面图标）里浏览器会把 scheme 整层拦掉，页面无法突破。
 * 所以这里不再给"再试一次"这类按钮，只把该怎么做说清楚，让用户
 * 手动打开 App 粘贴。卡片 3 秒后自动消失，不需要用户专门去关。
 * @param {string} appName
 * @param {string} [key] 已复制到剪贴板的内容
 */
function showJumpFallback(appName, key) {
  const old = document.getElementById('jumpFallbackBox');
  if (old) old.remove();
  const box = document.createElement('div');
  box.id = 'jumpFallbackBox';
  box.style.cssText = 'position:fixed;left:12px;right:12px;bottom:16px;z-index:99999;background:#fff;border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.22);padding:14px;';
  box.innerHTML = `
    <div style="font-size:14px;color:var(--text);font-weight:600;line-height:1.6;margin-bottom:4px;">${key ? `已复制「${esc(key)}」` : '内容已复制'}</div>
    <div style="font-size:13px;color:var(--text-2);line-height:1.7;margin-bottom:12px;">请手动打开${appName}，在搜索框长按粘贴，即可找到该客户</div>
    <button onclick="document.getElementById('jumpFallbackBox').remove()" style="width:100%;padding:12px;border:none;border-radius:10px;background:var(--bg-2);color:#37474f;font-size:15px;font-weight:600;cursor:pointer;">关闭</button>
  `;
  document.body.appendChild(box);
  // 3 秒后自动收掉，用户不用专门去关
  setTimeout(() => {
    const el = document.getElementById('jumpFallbackBox');
    if (el) el.remove();
  }, 3000);
}

/* ================== 跳转结果判定 ================= */

// 待弹出的兜底卡片计时器；App 真被拉起来时会被取消
let _jumpFallbackTimer = null;
// 本次点击后页面是否真的离开过——离开过就等于跳转成功
let _jumpLeftPage = false;

/**
 * 页面可见性变化：这是判断"App 到底有没有被拉起来"最可靠的信号
 *
 * 切到微信时页面必然进入后台，比用计时器猜准确。所以：
 * 一旦离开过，就取消待弹的卡片；从 App 返回时，把还挂着的卡片收掉。
 */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    _jumpLeftPage = true;
    if (_jumpFallbackTimer) {
      clearTimeout(_jumpFallbackTimer);
      _jumpFallbackTimer = null;
    }
  } else if (_jumpLeftPage) {
    const box = document.getElementById('jumpFallbackBox');
    if (box) box.remove();
  }
});

/**
 * 唤起没成功时，1.5 秒后弹手动指引卡片
 * @param {string} appName
 * @param {string} [key] 已复制到剪贴板的内容
 */
function warnIfStillHere(appName, key) {
  if (!isMobileDevice()) return;
  // 每次点击重置状态并清掉上一轮待弹的计时器
  _jumpLeftPage = false;
  if (_jumpFallbackTimer) clearTimeout(_jumpFallbackTimer);
  _jumpFallbackTimer = setTimeout(() => {
    _jumpFallbackTimer = null;
    // 离开过页面 = App 已经起来了，卡片没有存在意义
    if (document.hidden || _jumpLeftPage) return;
    showJumpFallback(appName, key);
  }, 1500);
}

/**
 * 是否移动端设备（手机 / 平板）
 * UA 优先；iPadOS 13+ 的 UA 伪装成 Mac，靠 maxTouchPoints + coarse pointer 兜住
 * @returns {boolean}
 */
function isMobileDevice() {
  try {
    if (/Android|iPhone|iPod|iPad|HarmonyOS|Mobile/i.test(navigator.userAgent || '')) return true;
    if ((navigator.maxTouchPoints || 0) > 1 &&
        window.matchMedia('(pointer: coarse)').matches &&
        window.innerWidth <= 1024) return true;
  } catch (e) {}
  return false;
}

/**
 * 点手机号的统一行为：手机端直接拨号，电脑端复制到剪贴板
 * @param {string} phone
 */
function phoneTap(phone) {
  const p = String(phone || '').trim();
  if (!p) { toast('该客户没填手机号', 'warning'); return; }
  if (isMobileDevice()) {
    window.location.href = 'tel:' + p.replace(/[^\d+]/g, '');
    return;
  }
  copyText(p).then(function (ok) {
    toast(ok ? '手机号已复制：' + p : '复制失败，请手动记下：' + p, ok ? 'success' : 'warning');
  });
}

// ------------------------------
// 【基础工具】转义、日期、金额、抹零
// ------------------------------
// esc / jsAttr 统一由 app-core.js 提供，此文件不再重复定义
// （同名 function 会被后加载的文件覆盖，曾导致 onclick 里的引号转义失效）

/**
 * 计算距离给定日期多少天
 * @param {string} dateStr
 * @returns {number|null}
 */
function daysSince(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  const now = new Date();
  const diffMs = now - d;
  return Math.floor(diffMs / (1000 * 60 * 60 * 24));
}

/**
 * 格式化时间：yyyy-MM-dd HH:mm
 * @param {string|number} ts
 * @returns {string}
 */
function formatTime(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return esc(ts);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 金额格式化，千分位 + 固定小数
 * @param {number|string} val
 * @param {number} decimals 小数位数，默认2
 * @returns {string}
 */
function formatMoney(val, decimals = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0.00';
  return n.toLocaleString('zh-CN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

/**
 * 订单抹零计算
 * 抹零方式：down=向下取整(手动抹), up=向上取整(手动进), round=四舍五入(自动), none=保留小数
 * @param {number} baseAmount
 * @param {'down'|'up'|'round'|'none'} mode
 * @param {number} manual 手动抹零金额
 * @returns {number}
 */
function computeRoundedAmount(baseAmount, mode, manual, allowNegative) {
  let base = Number(baseAmount) || 0;
  if (!allowNegative) base = Math.max(0, base);
  // 负单（旧料价值超过货款，公司应退客户）不做抹零/进位，否则会把该退的钱抹掉
  if (base < 0) return Math.round(base * 100) / 100;
  let amt = Number(manual) || 0;
  amt = Math.max(0, amt);

  const limit = Number(_maxRoundAmount);
  const cap = Number.isFinite(limit) && limit > 0 ? limit : Infinity; // 配置为 0 表示不限制
  if ((mode === 'down' || mode === 'up') && amt > cap) {
    amt = cap;
  }

  let v;
  switch (mode) {
    case 'down':
      v = base - amt;
      break;
    case 'up':
      v = base + amt;
      break;
    case 'round':
      v = Math.round(base);
      break;
    case 'none':
    default:
      v = base;
      break;
  }
  v = Math.max(0, v);
  // 固定保留两位小数，解决浮点误差
  return Math.round(v * 100) / 100;
}

/**
 * 金额输入框清洗
 * @param {HTMLInputElement} el
 * @param {number} maxDecimals 最大小数位数，默认2
 */
function formatMoneyInput(el, maxDecimals = 2) {
  const pos = el.selectionStart;
  let val = el.value;
  val = val.replace(/[^0-9.]/g, '');
  const dotIdx = val.indexOf('.');
  if (dotIdx !== -1) {
    val = val.slice(0, dotIdx + 1) + val.slice(dotIdx + 1).replace(/\./g, '');
    val = val.slice(0, dotIdx + 1 + maxDecimals);
  }
  if (val.startsWith('.')) val = '0' + val;
  if (val !== '') {
    const [intPart, decPart] = val.split('.');
    const cleanInt = intPart.replace(/^0+/, '') || '0';
    val = decPart !== undefined ? `${cleanInt}.${decPart}` : cleanInt;
  }
  el.value = val;
  el.selectionStart = el.selectionEnd = pos;
}


// 最近商品缓存（localStorage）
const RECENT_GOODS_KEY = 'crm_recent_goods';
const RECENT_MAX = 6;
/**
 * 加入最近商品，去重，保持最多 RECENT_MAX 条
 * @param {object} item 必须带 id
 */
function addRecentGoods(item) {
  let list = JSON.parse(localStorage.getItem(RECENT_GOODS_KEY) || '[]');
  list = list.filter(x => x.id !== item.id);
  list.unshift(item);
  if (list.length > RECENT_MAX) list = list.slice(0, RECENT_MAX);
  localStorage.setItem(RECENT_GOODS_KEY, JSON.stringify(list));
}
function getRecentGoods() {
  return JSON.parse(localStorage.getItem(RECENT_GOODS_KEY) || '[]');
}
function clearRecentGoods() {
  localStorage.removeItem(RECENT_GOODS_KEY);
  toast('已清空最近常用商品');
}
function genOrderNo(){
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,'0');
  const day = String(d.getDate()).padStart(2,'0');
  const ms = String(d.getMilliseconds()).padStart(3,'0');
  const rnd = String(Math.floor(Math.random() * 100)).padStart(2,'0');
  return `ORD${y}${m}${day}${ms}${rnd}`;
}

/* ================== 全局自定义右键菜单 ================== */
let _ctxMenuEl = null;
function showCustomContextMenu(e, items) {
  e.preventDefault();
  e.stopPropagation();
  
  if (!_ctxMenuEl) {
    _ctxMenuEl = document.createElement('div');
    _ctxMenuEl.id = 'customContextMenu';
    _ctxMenuEl.style.cssText = 'position:fixed;z-index:99999;background:#fff;border-radius:6px;box-shadow:0 4px 16px rgba(0,0,0,0.15);padding:6px 0;min-width:150px;border:1px solid #eee;display:none;';
    document.body.appendChild(_ctxMenuEl);
  }

  // 菜单项不再拼进 onclick 属性，改为渲染后用 addEventListener 绑定。
  // 以前客户名/手机号/订单号是拼进内联 JS 的，名字里带个引号就能执行任意脚本。
  _ctxMenuEl.innerHTML = items.map((item, i) => {
    if (item.divider) return `<div style="height:1px;background:var(--line-3);margin:4px 0;"></div>`;
    return `<div class="ctx-item" data-ctx-i="${i}" style="padding:8px 16px;font-size:13px;color:var(--text-8);cursor:pointer;display:flex;align-items:center;gap:8px;transition:background 0.2s;"
      onmouseover="this.style.background='#f5f5f5'" onmouseout="this.style.background='transparent'">${esc(item.icon || '')} ${esc(item.label)}</div>`;
  }).join('');

  _ctxMenuEl.querySelectorAll('[data-ctx-i]').forEach(el => {
    el.addEventListener('click', () => {
      hideContextMenu();
      const item = items[Number(el.dataset.ctxI)];
      if (!item) return;
      try {
        if (typeof item.onClick === 'function') item.onClick();
        else if (typeof item.onClick === 'string') new Function(item.onClick)();
      } catch (err) {
        // 以前只往控制台丢一行，界面上完全没反应，用户只会说"点了没用"。
        // 现在至少给一句提示，别让错误静默消失。
        console.error('[右键菜单]', item.label, err);
        toast('「' + (item.label || '该操作') + '」执行失败：' + ((err && err.message) || '未知错误'), 'error');
      }
    });
  });

  _ctxMenuEl.style.display = 'block';
  
  const winW = window.innerWidth, winH = window.innerHeight;
  const menuW = _ctxMenuEl.offsetWidth, menuH = _ctxMenuEl.offsetHeight;
  const x = e.clientX + menuW > winW ? e.clientX - menuW : e.clientX;
  const y = e.clientY + menuH > winH ? e.clientY - menuH : e.clientY;
  
  _ctxMenuEl.style.left = x + 'px';
  _ctxMenuEl.style.top = y + 'px';
}
function hideContextMenu() { if (_ctxMenuEl) _ctxMenuEl.style.display = 'none'; }
document.addEventListener('click', hideContextMenu);

// 行右键统一处理函数
function handleRowContextMenu(e, row, type) {
  const id = row.dataset.id;
  const name = row.dataset.name || '';
  const phone = row.dataset.phone || '';
  const orderNo = row.dataset.orderNo || '';
  const status = row.dataset.status || '';
  const ownerId = row.dataset.ownerId || '';
  
  // 当前用户角色判断（依赖全局的 me 和 isAdmin 等方法）
  const myId = String(me?.id || '');
  const isSuper = typeof isSuperAdmin === 'function' && isSuperAdmin();
  const isAdminUser = typeof isAdmin === 'function' && isAdmin();
  const isSalesUser = typeof isSales === 'function' && isSales();

  if (type === 'customer') {
    const custId = row.dataset.custId || id;
    const items = [
      { label: '360° 画像', icon: '👤', onClick: () => openProfile(custId) },
      { label: '查看订单', icon: '📋', onClick: () => viewOrdersForCust(custId) },
      { label: '新建订单', icon: '🧾', onClick: () => routeOrderByOwnership(custId) },
      { label: '接待跟进', icon: '📝', onClick: () => { openFollowUpPanel(custId); } },
      { divider: true },
      { label: '新建售后工单', icon: '🛠️', onClick: () => openAddTicketLazy(custId) },
      { label: '新建退换货单', icon: '🔁', onClick: () => openCreateAftersaleModalLazy(null, null, custId, name, phone) },
      { label: '加提醒', icon: '📌', onClick: () => openReminderDialog(custId) }
    ];

    // 客户编辑/转移/删除权限判断
    if (isAdminUser || (isSalesUser && String(ownerId) === myId)) {
      items.push({ divider: true });
      items.push({ label: '编辑客户', icon: '✏️', onClick: () => openEditCustomer(custId) });
    }
    if (isSuper || isAdminUser) {
      items.push({ label: '转移归属', icon: '🔄', onClick: () => openTransferCustOwner(custId) });
    }
    if (isSuper) {
      items.push({ label: '删除客户', icon: '🗑️', onClick: () => deleteCustomer(custId) });
    }

    showCustomContextMenu(e, items);
  } 
  
  else if (type === 'order') {
    const orderId = row.dataset.id;
    const custId = row.dataset.custId || '';
    const items = [
      { label: '查看订单详情', icon: '📄', onClick: () => openOrderDetailLazy(orderId) }
    ];

    // 根据订单状态和角色动态调整
    if (status === '草稿' || status === '已驳回') {
      items.push({ label: '修改订单', icon: '✏️', onClick: () => openAddOrderLazy(null, orderId) });
      items.push({ label: '提交审核', icon: '📤', onClick: () => submitDraftOrder(orderId) });
      items.push({ label: '删除订单', icon: '🗑️', onClick: () => deleteOrder(orderId) });
    } 
    else if (status === '待审核') {
      if (isAdminUser) {
        items.push({ label: '审核通过', icon: '✅', onClick: () => updateOrderStatus(orderId, '已完成') });
        items.push({ label: '退回修改', icon: '↩️', onClick: () => openRejectOrder(orderId) });
        items.push({ label: '改商品', icon: '🛒', onClick: () => openEditOrderItemsLazy(orderId) });
      }
      if (isSalesUser) {
        items.push({ label: '撤回审核', icon: '↩️', onClick: () => recallOrderToDraft(orderId) });
      }
      items.push({ divider: true });
      items.push({ label: '取消订单', icon: '🚫', onClick: () => updateOrderStatus(orderId, '已取消') });
    } 
    else if (status === '已完成') {
      items.push({ divider: true });
      items.push({ label: '新建退换货单', icon: '🔁', onClick: () => openCreateAftersaleModalLazy(orderId, orderNo, custId, name, phone) });
      items.push({ label: '为订单建工单', icon: '🛠️', onClick: () => openAddTicketLazy(custId, orderId, orderNo) });
      if (isAdminUser) {
        items.push({ divider: true });
        items.push({ label: '转移接待顾问', icon: '🔄', onClick: () => openTransferOrderStaff(orderId) });
        items.push({ label: '取消订单', icon: '🚫', onClick: () => updateOrderStatus(orderId, '已取消') });
      }
    } 
    else if (status === '已取消') {
      if (isSuper || isAdminUser) {
        items.push({ label: '删除订单', icon: '🗑️', onClick: () => deleteOrder(orderId) });
      }
    }

    items.push({ divider: true });
    items.push({ label: '刷新列表', icon: '🔄', onClick: () => loadOrders() });

    showCustomContextMenu(e, items);
  }
}

// ==========================================
// 以下由 app-ui.js 并入（2026-12-16）：通用抽屉/弹窗开合、导航路由切换、toast 等界面动作
// ==========================================
// ==== 1. 通用抽屉打开/关闭 ====
function openDrawer(mask, drawer){
  const m = document.getElementById(mask);
  const el = document.getElementById(drawer);
  if(!m || !el) return;
  m.style.display = 'block';
  el.style.display = 'flex'; void el.offsetWidth; el.style.right = '0';
}
function closeDrawer(mask, drawer){
  const m = document.getElementById(mask);
  const el = document.getElementById(drawer);
  if(!m || !el) return;
  m.style.display = 'none';
  el.style.right = '-820px';
  setTimeout(() => { if(el.style.right === '-820px') el.style.display = 'none'; }, 360);
}
// ==== 1.5 列表页「按销售顾问筛选」（订单 / 客户 / 售后 / 旧料回收共用）====
// 只有管理岗（超管、店长、财务）给下拉；销售顾问固定只看本人，下拉隐藏。
function canFilterByStaff() {
  return (typeof isAdmin === 'function' && isAdmin()) || (typeof isFinance === 'function' && isFinance());
}

/** 往指定的 select 里灌顾问选项（异步，第一次调用会顺带拉员工缓存） */
async function fillStaffFilterOptions(selId, placeholder) {
  const sel = document.getElementById(selId);
  if (!sel) return;
  if (!canFilterByStaff()) { sel.style.display = 'none'; sel.value = ''; return; }
  sel.style.display = '';

  if (!(typeof _staffRows !== 'undefined' && _staffRows && _staffRows.length)) {
    try { if (typeof loadStaffCache === 'function') await loadStaffCache(); }
    catch (e) { warn('[筛选] 员工缓存加载失败，顾问下拉可能不全', e); }
  }
  if (sel.options.length > 1) return;   // 只建一次，避免每次刷新把选中项冲掉

  const rows = (typeof _staffRows !== 'undefined' && _staffRows) ? _staffRows : [];
  sel.innerHTML = '';
  const first = document.createElement('option');
  first.value = '';
  first.textContent = placeholder || '全部顾问（全店）';
  sel.appendChild(first);

  rows.filter(s => s.is_active !== false)
    .sort((a, b) => {
      const ra = (a[S.sRole] || a.role) === '销售顾问' ? 0 : 1;
      const rb = (b[S.sRole] || b.role) === '销售顾问' ? 0 : 1;
      return ra - rb;
    })
    .forEach(s => {
      const uid = s[S.sUserId] || s.user_id;
      const nm  = s[S.sName] || s.full_name || s.name || '';
      if (!uid) return;
      const opt = document.createElement('option');
      opt.value = String(uid);
      opt.textContent = nm || String(uid).slice(0, 8);
      sel.appendChild(opt);
    });
}

/** 读顾问筛选值；非管理岗一律返回空（等于不筛） */
function getStaffFilterValue(selId) {
  if (!canFilterByStaff()) return '';
  const sel = document.getElementById(selId);
  return sel ? (sel.value || '').trim() : '';
}

// ==== 2. 中间弹窗（Modal）打开/关闭 ====
function openModal(title, html){
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = html;
  document.getElementById('modalMask').style.display = 'block';
  const el = document.getElementById('modalDrawer');
  el.style.display = 'flex'; void el.offsetWidth; el.style.right = '0';
}
function closeModal(){
  document.getElementById('modalMask').style.display = 'none';
  const el = document.getElementById('modalDrawer');
  el.style.right = '-820px';
  setTimeout(() => { if(el.style.right === '-820px') el.style.display = 'none'; }, 360);
}
// ==== 3. 侧边栏及更多面板 ====
function toggleSidebar(){
  const sidebar = document.getElementById('sidebar');
  if(!sidebar) return;
  sidebar.classList.toggle('collapsed');
  const btn = document.getElementById('toggleSidebarBtn');
  if(btn) btn.title = sidebar.classList.contains('collapsed') ? '展开侧边栏' : '折叠侧边栏';
}

function openMoreSheet(){
  const mask = document.getElementById('moreSheetMask');
  const sheet = document.getElementById('moreSheet');
  if(mask) mask.style.display = 'block';
  if(sheet) sheet.classList.add('open');
}

function closeMoreSheet(){
  const mask = document.getElementById('moreSheetMask');
  const sheet = document.getElementById('moreSheet');
  if(mask) mask.style.display = 'none';
  if(sheet) sheet.classList.remove('open');
}

// ==== 4. 页面路由切换 ====
/* ======== 按需加载大模块（2026-12-19 第 2 批性能优化）========
   BI 报表（65KB）、旧料回收（66KB）、订单详情（54KB）、售后管理（57KB）从首屏脚本里摘出来，
   第一次用到才下载。售后模块加载时会包装 window.switchPage，懒加载递归切页正好经过这个包装。
   订单管理页依赖 app-order-detail 里的开单/提成/客户搜索等函数，进「订单管理」时同样先拉它
   （驾驶舱首屏不碰这两个文件，点详情/开单/进售后才下载）。
   下载过的记在 _loadedScripts，再切页不重复请求；并发调用共用同一个 Promise。 */
const _loadedScripts = new Set();
// 路径与 index.html 保持同一套产物（压缩版）。要切回未压缩调试，这里也要改成 'js/xxx.js'
const _lazyPageModule = {
  bi: 'js/min/app-bi-reports.min.js',
  recycle: 'js/min/app-recycle.min.js',
  aftersales: 'js/min/app-aftersales.min.js',
  orderDetail: 'js/min/app-order-detail.min.js',
  products: 'js/min/app-product.min.js'
};
function ensureScript(src){
  if (_loadedScripts.has(src)) return Promise.resolve();
  // 带上发布版本号：SW 缓存 key 用完整 URL，版本一变 URL 就变，不会命中旧脚本
  const ver = (typeof ASSET_VER !== 'undefined') ? ASSET_VER : String(Date.now());
  const full = src + (src.indexOf('?') >= 0 ? '&' : '?') + 'v=' + ver;
  if (!window._scriptLoading) window._scriptLoading = {};
  if (window._scriptLoading[src]) return window._scriptLoading[src];
  window._scriptLoading[src] = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = full;
    el.async = true;
    el.onload = () => { _loadedScripts.add(src); resolve(); };
    el.onerror = () => { delete window._scriptLoading[src]; reject(new Error('加载失败：' + src)); };
    document.head.appendChild(el);
  });
  return window._scriptLoading[src];
}
window.ensureScript = ensureScript;

/* ======== 懒加载模块的函数入口包装（2026-12-19 卡 3）========
   app-order-detail / app-aftersales 已移出首屏 bundle，首屏其它文件不能再直接裸调它们的函数。
   统一走这里：先 ensureScript 把对应 min 拉下来，再调真正的实现（脚本加载后函数挂在全局）。 */
function _ensureOrderDetail(){ return ensureScript(_lazyPageModule.orderDetail); }
async function openOrderDetailLazy(oid){ await _ensureOrderDetail(); return openOrderDetail(oid); }
async function openOrderDetailFromProfileLazy(oid){ await _ensureOrderDetail(); return openOrderDetailFromProfile(oid); }
async function openEditOrderItemsLazy(oid){ await _ensureOrderDetail(); return openEditOrderItems(oid); }
async function openAddOrderLazy(...args){ await _ensureOrderDetail(); return openAddOrder(...args); }
async function openExportOrderModalLazy(...args){ await _ensureOrderDetail(); return openExportOrderModal(...args); }
async function openAddTicketLazy(...args){ await ensureScript(_lazyPageModule.aftersales); return openAddTicket(...args); }
async function openCreateAftersaleModalLazy(...args){ await ensureScript(_lazyPageModule.aftersales); return openCreateAftersaleModal(...args); }
window.openOrderDetailLazy = openOrderDetailLazy;
window.openOrderDetailFromProfileLazy = openOrderDetailFromProfileLazy;
window.openEditOrderItemsLazy = openEditOrderItemsLazy;
window.openAddOrderLazy = openAddOrderLazy;
window.openExportOrderModalLazy = openExportOrderModalLazy;
window.openAddTicketLazy = openAddTicketLazy;
window.openCreateAftersaleModalLazy = openCreateAftersaleModalLazy;

function switchPage(key, el){
  // 懒加载页：第一次进来先把脚本拉下来，再走原来的切页逻辑（同一函数递归一次，避免改异步签名）
  const lazySrc = _lazyPageModule[key];
  if (lazySrc && !_loadedScripts.has(lazySrc)) {
    document.body.style.cursor = 'progress';
    ensureScript(lazySrc)
      .then(() => { document.body.style.cursor = ''; switchPage(key, el); })
      .catch(err => {
        document.body.style.cursor = '';
        toast('页面资源加载失败：' + (err && err.message || err), 'error');
      });
    return;
  }
  // 订单管理 / 旧料回收页：列表、导出、旧料明细行依赖 app-order-detail 里的函数，进页前先把它拉下来（首屏驾驶舱不触发）
  if ((key === 'orders' || key === 'recycle') && !_loadedScripts.has(_lazyPageModule.orderDetail)) {
    document.body.style.cursor = 'progress';
    _ensureOrderDetail()
      .then(() => { document.body.style.cursor = ''; switchPage(key, el); })
      .catch(err => {
        document.body.style.cursor = '';
        toast('页面资源加载失败：' + (err && err.message || err), 'error');
      });
    return;
  }
  if (isFinance() && !['cockpit', 'bi', 'remind'].includes(key)) {
    toast('财务身份仅可查看报表与个人资料', 'warning');
    return;
  }
  closeDrawer('profileMask','profileDrawer');
  closeDrawer('editProfileMask','editProfileDrawer');
  closeModal();
  closeMoreSheet(); // 新增：关闭手机端的“更多”菜单

  // 图表库（205KB）不再随首屏加载，切到驾驶舱/BI 时提前开始下载，等数据回来时基本已就绪
  if ((key === 'cockpit' || key === 'bi') && typeof ensureChartLib === 'function') ensureChartLib();
  
  // 高亮侧边栏 & 底部导航
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const sidebarItem = document.querySelector('.nav-item[onclick*="\''+key+'\'"]');
  if(sidebarItem) sidebarItem.classList.add('active');
  
  document.querySelectorAll('.bottom-nav-item').forEach(n => n.classList.remove('active'));
  const bottomItem = document.querySelector('.bottom-nav-item[onclick*="\''+key+'\'"]');
  if(bottomItem) bottomItem.classList.add('active');
  
  document.querySelectorAll('.page-content').forEach(p => p.classList.remove('active'));
  const page = document.getElementById('page-'+key);
  if(page) page.classList.add('active');
  
  destroyChartsOutside(key);
  
  const titleMap = { cockpit:'智能驾驶舱', bi:'BI 智能分析', customers:'会员深度运营', orders:'订单管理', products:'商品图库', recycle:'旧料回收', aftersales:'售后管理', scripts:'话术库', staff:'员工管理', remind:'我的待办', calendar:'营销日历', pool:'客户公海池' };
  const titleEl = document.getElementById('pageTitle');
  if(titleEl) titleEl.textContent = titleMap[key] || '';
  
  if(key === 'cockpit') loadCockpit();
  if(key === 'bi'){
    loadBI();
    // 「📥 导出客户报表」按钮平时在 updateRoleUI 里渲染，懒加载后那时函数还没到 → 进 BI 页补一次
    if(typeof renderExportBIBtn === 'function'){ try{ renderExportBIBtn(); }catch(e){ warn('[BI] 导出按钮渲染失败', e && e.message); } }
  }
  if(key === 'customers') loadCustomers();
  if(key === 'orders'){ loadStaffCache(); loadOrders(); getReferredByOptions(); }
  if(key === 'products') loadProductGallery();
  if(key === 'recycle'){ loadStaffCache(); loadRecycleOrders(); }
  if(key === 'scripts') loadScripts();
  if(key === 'staff' && isAdmin()) loadStaff();
  if(key === 'remind') loadReminders();
  if(key === 'remind' || key === 'cockpit' || key === 'pool' || key === 'orders'){
    // 切页面时顺手校一次角标，别让数字停在旧值上
    try{ if(typeof refreshTodoBadge === 'function') refreshTodoBadge(); }catch(e){}
  }
  if(key === 'calendar') loadCalendar(); 
  if(key === 'pool') { _poolPage = 1; loadPool(); }
  if((key === 'cockpit' || key === 'remind') && typeof refreshTodoBadge === 'function') refreshTodoBadge();
}
function updateBottomNavByRole(){
  if(!me) return;
  
  const isAdminUser = isAdmin();
  const isFinanceUser = isFinance();

  // 1. 最精准的按 ID 隐藏（彻底消灭销售看得到的可能）
  const staffTop = document.getElementById('staffNav');
  if (staffTop) staffTop.style.display = isAdminUser ? 'flex' : 'none';
  
  const staffSheet = document.getElementById('sheetStaff');
  if (staffSheet) staffSheet.style.display = isAdminUser ? 'flex' : 'none';
  
  const sysTop = document.getElementById('navSystemSettings'); // 如果你有系统设置的ID
  if (sysTop) sysTop.style.display = isAdminUser ? 'flex' : 'none';
  
  const sysSheet = document.getElementById('sheetSettings'); // 如果你有系统设置的ID
  if (sysSheet) sysSheet.style.display = isAdminUser ? 'flex' : 'none';

  const broadcastPanel = document.getElementById('broadcastPanel');
  if (broadcastPanel) broadcastPanel.style.display = isAdminUser ? 'block' : 'none';

  // 2. 财务角色拦截（兼容带 this 参数的写法）
  if (isFinanceUser) {
    const financeAllowed = ['cockpit', 'bi', 'remind'];
    document.querySelectorAll('.nav-item, .bottom-nav-item, .sheet-item').forEach(item => {
      const onclickStr = item.getAttribute('onclick') || '';
      if (onclickStr.includes('switchPage')) {
        // 只要包含允许的页面之一，就显示，否则隐藏
        const isAllowed = financeAllowed.some(k => onclickStr.includes(`'${k}'`) || onclickStr.includes(`"${k}"`));
        if (!isAllowed) {
          item.style.display = 'none';
        }
      }
    });
  } else {
    // 3. 如果不是财务（销售、店长），恢复所有普通菜单的显示
    document.querySelectorAll('.nav-item, .bottom-nav-item, .sheet-item').forEach(item => {
      const onclickStr = item.getAttribute('onclick') || '';
      if (onclickStr.includes('switchPage')) {
        // 如果是销售，员工和设置依然不显示
        if (!isAdminUser && (onclickStr.includes('staff') || onclickStr.includes('settings'))) {
          item.style.display = 'none';
        } else {
          item.style.display = ''; // 恢复默认
        }
      }
    });
  }

  // 渲染导出按钮
  renderExportCustBtn(); renderExportScriptsBtn(); 
  if (typeof renderImportCustBtn === 'function') {renderImportCustBtn();}
  if (typeof renderExportBIBtn === 'function') {renderExportBIBtn();}
}