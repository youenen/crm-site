// ==========================================
// app-core.js - 核心基建：全局变量、工具函数、所有基础 Helper
// ==========================================

// 生产环境日志开关：开发期（localhost/file:）放行所有 console.*；
// 生产环境静默掉 console.warn/info/log/debug，但保留 console.error（用于追踪真实异常）。
// 上线前若要完全静默，把下面 FORCE_PROD_LOG 改成 true 即可。
(function installProdLogSilencer(){
  const FORCE_PROD_LOG = false;
  const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(location.hostname)
                || location.protocol === 'file:';
  const inProd = FORCE_PROD_LOG || !isLocal;
  if (!inProd) return;

  // 保留原始方法，防止别人改写后又被覆盖
  const orig = {
    warn: console.warn.bind(console),
    info: console.info.bind(console),
    log:  console.log.bind(console),
    debug:console.debug.bind(console),
    error:console.error.bind(console),
  };
  const _noop = () => {};
  // warn / info / log / debug 全静默；error 保留用于真实异常追踪
  console.warn  = _noop;
  console.info  = _noop;
  console.log   = _noop;
  console.debug = _noop;
  // 给外部调试用的恢复入口：window.__crmRestoreLog()
  window.__crmRestoreLog = () => Object.assign(console, orig);
})();

// 1. 初始化 Supabase (代理模式)
// 生产：走当前站点同源 /api/proxy
// 本地预览：没有 worker，只能借线上 worker 转发 —— 但这意味着本地调试直接读写生产库。
//   想连自己的代理/本地库，跑之前先设 window.__LOCAL_PROXY_ORIGIN__ = 'http://127.0.0.1:8787' 之类。
const _PROD_ORIGIN = 'https://my-crm-cy6.pages.dev';
const _sbIsLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(location.hostname) || location.protocol === 'file:';
const _sbOrigin = _sbIsLocal ? (window.__LOCAL_PROXY_ORIGIN__ || _PROD_ORIGIN) : location.origin;
const _sbLocalAgainstProd = _sbIsLocal && _sbOrigin === _PROD_ORIGIN;

// 本地连生产库时挂个角标，别让人以为是本地数据在改
if (_sbLocalAgainstProd) {
  console.warn('[CRM] 当前是本地页面，但所有读写都落在生产库 ' + _PROD_ORIGIN + ' 上，改动的都是真实数据');
  const paintBadge = () => {
    if (document.getElementById('localProdBadge') || !document.body) return;
    const b = document.createElement('div');
    b.id = 'localProdBadge';
    b.textContent = '本地模式 · 连生产库';
    b.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99998;background:#d93025;color:#fff;font-size:11px;line-height:1.4;padding:3px 8px;border-radius:6px;opacity:.85;pointer-events:none;';
    document.body.appendChild(b);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paintBadge);
  else setTimeout(paintBadge, 0);
}
const _sbClient_URL = window.__SUPABASE_URL__ || (_sbOrigin + '/api/proxy');
const _sbClient_KEY = window.__SUPABASE_KEY__ || 'sb_publishable_WNbosTyyDr641rpBiXlrRA_PqRtWgNp';
if (!window.supabase) {
  alert("严重错误：Supabase 库未加载！请检查网络或 index.html。");
}
const db = window.supabase.createClient(_sbClient_URL, _sbClient_KEY, {
  auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
});
window.__app = {
  supabase: db,
  SUPABASE_URL: _sbClient_URL,
  SUPABASE_ANON_KEY: _sbClient_KEY,
  IS_LOCAL_AGAINST_PROD: _sbLocalAgainstProd
};
const STAFF_FN_URL = `${_sbClient_URL}/functions/v1/staff_manager`;

const S = {
  staff: 'staff_roles',
  cust: 'customers',
  script: 'scripts',
  visit: 'followups',
  msg: 'messages',
  bucket: 'avatars',
  sName: 'full_name',
  sEmail: 'email',
  sRole: 'role',
  sPhone: 'phone',
  sAvatar: 'avatar_url',
  sUserId: 'user_id',
  cName: 'name',
  cPhone: 'phone',
  cOwner: 'owner_id',
  cLC: 'lifecycle',
  cRFM: 'rfm',
  cTags: 'tags',
  cReferrer: 'referrer_customer_id',
  cTotal: 'total_spend',
  cLast: 'last_visit',
  cCreated: 'created_at',
  kTitle: 'title',
  kCat: 'category',
  kContent: 'content',
  kTags: 'lifecycle_target',
  kCreator: 'creator_id',
  kCreated: 'created_at'
};

// 2. 全局状态变量
let me = null;
let _booting = false, _appBooted = false, _isRecovering = false;
let _custRows = [], _scriptRows = [], _scriptAllRows = [], _staffRows = [], allOrders = [];
let _validOrders = [], _biOrders = [], _biCustRows = [], _charts = {};
let _biTrendMode = 'month';
let _allTags = [], _custTagMap = {}, _editingCustTags = [];

// 积分配置
let _pointsDeductRate = 100, _pointsExpireDays = 365, _pointsExpireNoticeDays = 30;
let _pointsDeductMaxPercentPiece = 50;   // 计件类默认 50%
let _pointsDeductMaxPercentWeight = 30;  // 计价类默认 30%
let _pointsDeductMaxPercentGold = 10;    // 金条/金豆默认 10%

let _notifiedKeys = new Set(), _notifyTimer = null, _notifyChannel = null, _visChangeListener = null;

// 各模块缓存
let _followCache = null, _sopCache = null, _orderRows = [], _reminderRows = [];
let _orderCacheKey = '__none__', _orderCacheList = [];

// 3. 初始化防错（默认隐藏主界面和弹窗）
document.addEventListener("DOMContentLoaded", () => {
  const mainApp = document.getElementById('mainApp');
  const loginPage = document.getElementById('loginPage');
  if (mainApp) mainApp.style.display = 'none';
  if (loginPage) loginPage.style.display = 'flex';
  document.querySelectorAll('.drawer').forEach(el => el.style.right = '-820px');
  document.querySelectorAll('.drawer-mask').forEach(el => el.style.display = 'none');
});

// 4. 统一权限函数
const ADMIN_ROLES = ['超级管理员', '店长'];
const STORE_MANAGED_ROLES = ['店长', '销售顾问'];
const isAdmin = () => me && ADMIN_ROLES.includes(me.role);
const isSuperAdmin = () => me && me.role === '超级管理员';
const isStoreOwner = () => me && me.role === '店长';
const isSales = () => me && me.role === '销售顾问';
const isFinance = () => me && me.role === '财务';
const isManager = isStoreOwner;
const isAdminRole = isAdmin;

// 前端权限表：只管按钮显隐和提前拦截，真正的门在服务端 Edge Function
// （以前 checkPermission 根本没定义，几处 typeof 判断永远跳过，等于没校验）
const FE_PERMISSIONS = {
  bi_export_customer_bi: ['超级管理员', '店长', '财务'],
  report_export_commission_report: ['超级管理员', '店长', '财务'],
  customers_export: ['超级管理员', '财务'],
  orders_export: ['超级管理员', '财务'],
};
function checkPermission(key) {
  const allow = FE_PERMISSIONS[key];
  if (!allow) return true;
  return !!me && allow.includes(me.role);
}

// 5. 统一请求拦截器
async function safeCall(queryBuilder, defaultErrMsg = '数据加载失败') {
  try {
    const { data, error } = await queryBuilder;
    if (error) {
      if (error.code === '42501' || error.message.includes('policy')) {
        toast(`权限不足：无法访问该数据`, 'error');
      } else {
        toast(`${defaultErrMsg}：${error.message}`, 'error');
      }
      return { data: null, error };
    }
    return { data, error: null };
  } catch (e) {
    toast('网络异常，请检查网络连接', 'error');
    return { data: null, error: e };
  }
}

// 6. 通用基础工具
function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function jsAttr(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return esc(s
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' '));
}

function todayLocal() {
  return localDateStr(new Date());
}

function localDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function fmt(n) {
  return (Number(n) || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function fmtWan(n) {
  return ((Number(n) || 0) / 10000).toFixed(2);
}

function dateStr(d) {
  return d ? new Date(d).toLocaleDateString('zh-CN') : '-';
}

// daysSince 由 app-shared.js 提供（含空值与非法日期校验），此处不重复定义

function debounce(fn, ms) {
  let t;
  return function (...a) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, a), ms);
  };
}

const _submitLocks = new Set();
function lockEnter(k) {
  if (_submitLocks.has(k)) return false;
  _submitLocks.add(k);
  return true;
}
function lockExit(k) {
  _submitLocks.delete(k);
}

// 7. 弹窗与提示
/**
 * 把 PostgREST / Supabase 甩给前端的英文原始报错翻成人话。
 * 店里的人看不懂 "new row violates row-level security policy for table ..."，
 * 看到英文只会来问我们；翻成一句能自救的提示，绝大多数情况自己就知道该干嘛。
 * 未命中任何规则时原样返回，绝不吞掉未知错误。
 */
function humanizeErr(msg) {
  const s = String(msg == null ? '' : msg);
  if (!s) return s;
  const rules = [
    [/row-level security|42501|permission denied|not authorized/i, '没有权限做这个操作（当前账号无权改动这条数据）'],
    [/duplicate key|23505|already exists|unique constraint/i, '数据重复了：这条记录已经存在'],
    [/violates foreign key|23503/i, '关联的数据已经不存在（可能被删掉了）'],
    [/JWT expired|invalid JWT|jwt malformed|JWT is expired/i, '登录已过期，刷新页面重新登录'],
    [/PGRST116|no rows returned|JSON object requested, multiple/i, '没找到这条数据（可能已被他人删除）'],
    [/statement timeout|57014|canceling statement/i, '查询超时了，把时间范围缩小一点再试'],
    [/Failed to fetch|NetworkError|Load failed|ERR_NETWORK/i, '网络断了，检查一下网络再试'],
    [/Payload too large|exceeded the maximum/i, '上传的内容太大了，压缩一下再试']
  ];
  for (const [re, cn] of rules) {
    if (!re.test(s)) continue;
    // 保留调用方自己的前缀（"更新失败：" 这类），把后面的英文原文换成人话
    const head = s.split(/[:：]/)[0].trim();
    const keepHead = head && head.length <= 12 && !/[a-z]/i.test(head) ? head + '：' : '';
    return keepHead + cn;
  }
  return s;
}

function toast(msg, type) {
  if (type === 'error') msg = humanizeErr(msg);
  const box = document.createElement('div');
  box.className = 'toast toast-' + (type || 'success');
  box.textContent = msg;
  const host = document.getElementById('toastContainer') || document.body;
  host.appendChild(box);
  setTimeout(() => box.remove(), type === 'error' ? 5000 : 3000);
}

function appConfirm(message, opts) {
  opts = opts || {};
  return new Promise(resolve => {
    let mask = document.getElementById('appConfirmMask');
    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'appConfirmMask';
      document.body.appendChild(mask);
    }
    // 如果确认框还在显示（上一个 Promise 还没 resolve），先关掉它防止 Promise 泄漏
    if (mask.style.display !== 'none' && mask.style.display !== '') {
      mask.style.display = 'none';
      resolve(false);
      return;
    }
    mask.className = 'app-confirm-mask';
    mask.innerHTML = `
      <div class="app-confirm-box" role="dialog" aria-modal="true">
        <div class="app-confirm-title">${esc(opts.title || '操作确认')}</div>
        <div class="app-confirm-msg">${esc(message)}</div>
        <div class="app-confirm-actions">
          <button type="button" id="appConfirmCancel">${esc(opts.cancelText || '取消')}</button>
          <button type="button" id="appConfirmOk" class="app-confirm-ok">${esc(opts.okText || '确定')}</button>
        </div>
      </div>`;
    mask.style.display = 'flex';
    const done = v => {
      mask.style.display = 'none';
      resolve(v);
    };
    mask.querySelector('#appConfirmCancel').onclick = e => { e.stopPropagation(); done(false); };
    mask.querySelector('#appConfirmOk').onclick = e => { e.stopPropagation(); done(true); };
    mask.onclick = e => { if (e.target === mask) done(false); };
  });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;left:-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e2) {
      return false;
    }
  }
}

// 8. 基础业务工具 (审计、缓存、订单通用)
/**
 * 同步复制：在用户手势的同一个调用栈里立即完成
 *
 * 为什么需要它：`copyText` 是异步的（navigator.clipboard 返回 Promise），
 * 一旦代码里写成「await copyText(...) → 跳转自定义协议」，await 之后的调用
 * 已经脱离用户手势，iOS Safari / 安卓 Chrome 会直接拦掉 weixin:// 之类的跳转，
 * 表现就是"只弹了提示，App 没打开"。
 * 需要「复制完立刻唤起 App」的场景（微信、企业微信、拨号）必须用这个同步版。
 * @param {string} text
 * @returns {boolean} 是否复制成功
 */
function copyTextSync(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = String(text == null ? '' : text);
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e) {
    return false;
  }
}

async function logAudit(action, targetId, targetName, detail = {}) {
  if (!me) return;
  try {
    await db.from('audit_logs').insert({
      operator_id: me.id,
      operator_name: me.name,
      action: action,
      target_id: String(targetId),
      target_name: targetName,
      detail: detail
    });
  } catch (e) {
    console.warn('审计日志写入失败', e);
  }
}

function invalidateAllCaches() {
  _custRows = [];
  _scriptRows = [];
  _scriptAllRows = [];
  allOrders = [];
  _validOrders = [];
  _biOrders = [];
  _biCustRows = [];
  _orderRows = [];
  _reminderRows = [];
  _followCache = null;
  _sopCache = null;
  _custTagMap = {};
  window._customers = [];
  invalidateOrderCache();
}

function destroyChartsOutside(keepKey) {
  try {
    if (keepKey !== 'bi') {
      Object.keys(_charts).forEach(k => {
        if (k === 'mini') return;
        const c = _charts[k];
        if (c && typeof c.destroy === 'function') {
          try { c.destroy(); } catch (e) {}
        }
        delete _charts[k];
      });
    }
    if (keepKey !== 'cockpit' && _charts.mini) {
      try { _charts.mini.destroy(); } catch (e) {}
      delete _charts.mini;
    }
  } catch (e) {}
}

const INVALID_ORDER_STATUS = ['待处理', '待审核', 'pending', 'pending_review', '已取消', 'cancelled'];

function isValidOrder(o) {
  if (!o) return false;
  return !INVALID_ORDER_STATUS.includes(String(o.status || '').trim());
}

function orderTime(o) {
  const d = o.order_date ? new Date(o.order_date) : new Date(o.created_at);
  return isNaN(d.getTime()) ? null : d;
}

// BI 取数窗口（天）：可在「系统设置 → 数据与报表 → BI 数据窗口」里调整。
// 窗口决定图表、同环比、沉睡/流失分析的订单基数，太小会让同比失真，太大则会变慢。
const BI_LOOKBACK_DEFAULT = 400;
const BI_LOOKBACK_MIN = 30, BI_LOOKBACK_MAX = 3650;
let _biLookbackCfg = null;

async function getBiLookbackDays() {
  if (_biLookbackCfg !== null) return _biLookbackCfg;
  let v = BI_LOOKBACK_DEFAULT;
  try {
    const { data } = await db.from('system_settings').select('value').eq('key', 'bi_lookback_days').maybeSingle();
    const n = data ? Number(data.value) : NaN;
    if (Number.isFinite(n) && n >= BI_LOOKBACK_MIN && n <= BI_LOOKBACK_MAX) v = Math.round(n);
  } catch (e) { console.warn('[BI] 读取取数窗口配置失败，按默认 ' + BI_LOOKBACK_DEFAULT + ' 天', e); }
  _biLookbackCfg = v;
  return v;
}

function setBiLookbackDaysCached(days) { // 设置页保存后立即生效，不用刷新
  const n = Number(days);
  _biLookbackCfg = Number.isFinite(n) && n >= BI_LOOKBACK_MIN && n <= BI_LOOKBACK_MAX ? Math.round(n) : BI_LOOKBACK_DEFAULT;
  invalidateOrderCache();
  return _biLookbackCfg;
}

/**
 * @param {string} staffId 为空表示全店
 * @param {number} minDays 本次分析至少要覆盖多少天（同环比要用到上一周期，BI 会传 range+367）
 */
async function fetchValidOrders(staffId, minDays) {
  // me 可能还未初始化（比如启动流程中），此时退回普通查询
  if (!me) me = window._currentUser || null;
  const isSalesNow = me && isSales();
  const cfgDays = await getBiLookbackDays();
  const days = Math.max(cfgDays, Number(minDays) > 0 ? Math.ceil(Number(minDays)) : 0);
  const key = (isSalesNow ? ('sales:' + me.id) : ('staff:' + (staffId || 'all'))) + ':d' + days;
  if (_orderCacheKey === key && _orderCacheList.length) return _orderCacheList;

  let q = db.from('orders').select('id,order_date,created_at,total_amount,status,staff_user_id,customer_id');
  q = q.eq('is_deleted', false);

  // 只拉取窗口内的订单用于 BI 算账，防卡顿。
  // 原来写死 400 天：选「近90天」时同比要往前 365+90=455 天，被截断后同比全靠猜，所以改成
  // 配置值与本区间所需天数的较大者。
  if (days > 0) q = q.gte('order_date', new Date(Date.now() - days * 86400000).toISOString());

  if (isSalesNow) q = q.eq('staff_user_id', me.id);
  else if (staffId) q = q.eq('staff_user_id', staffId);

  const { data, error } = await q;
  if (error) {
    console.warn('订单加载失败', error.message);
    return [];
  }
  
  _orderCacheKey = key;
  _orderCacheList = (data || []).filter(isValidOrder);
  return _orderCacheList;
}

function invalidateOrderCache() {
  _orderCacheKey = '__none__';
  _orderCacheList = [];
  // 订单/客户一变，BI 的客户画像缓存也要作废，否则审核完单回 BI 还是旧数字
  window._biFactsCache = null;
}

// ==========================================
// 合并进来的所有 Helper 函数
// ==========================================

function orderInRange(o, start, end) {
  const t = orderTime(o);
  if (!t) return false;
  if (start && t < start) return false;
  if (end && t > end) return false;
  return true;
}

function deltaHtml(cur, prev) {
  // 上期没有同口径数据时不编造百分比（以前上期为 0 会直接显示「↑100%」，
  // 等于把"从零起步"和"翻倍"混成一件事），一律给破折号。
  if (prev == null || prev === 0) return '<span class="delta-flat" title="上期无数据，无法计算">—</span>';
  const p = (cur - prev) / prev * 100;
  if (p > 0) return `<span class="delta-up">↑ ${p.toFixed(1)}%</span>`;
  if (p < 0) return `<span class="delta-down">↓ ${Math.abs(p).toFixed(1)}%</span>`;
  return '<span class="delta-flat">持平</span>';
}

async function fetchBiSummary(start, end, staffId) {
  return null;
}

function warnKind(title) {
  const s = String(title || '');
  if (s.includes('生日')) return 'birthday';
  if (s.includes('纪念')) return 'anniversary';
  if (s.includes('沉睡') || s.includes('唤醒') || s.includes('流失')) return 'sleep';
  return 'other';
}

function daysToNextOccurrence(d) {
  if (!d) return null;
  const src = new Date(d);
  if (isNaN(src.getTime())) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const next = new Date(now.getFullYear(), src.getMonth(), src.getDate());
  if (next < now) next.setFullYear(now.getFullYear() + 1);
  return Math.round((next - now) / 86400000);
}

async function purgeOldWarnings(days) {
  try {
    const before = new Date(Date.now() - days * 86400000).toISOString();
    await db.from('sop_warnings').delete().eq('status', '已处理').lt('handled_at', before);
  } catch (e) { console.warn('[SOP] 清理历史告警失败', e); }
}

async function updateWithAudit(table, patch, auditInfo, queryModifier) {
  try {
    const merged = { ...patch, ...(auditInfo || {}) };
    let q = db.from(table).update(merged);
    if (typeof queryModifier === 'function') q = queryModifier(q);
    const { data, error } = await q;
    return { data, error };
  } catch (e) {
    return { data: null, error: e };
  }
}

async function autoCloseWarnings(customerId) {
  if (!customerId) return;
  try {
    await db.from('sop_warnings').update({
      status: '已处理',
      handled_by_name: '系统自动(成交关闭)',
      handled_at: new Date().toISOString()
    }).eq('customer_id', customerId).neq('status', '已处理');
  } catch (e) {
    console.warn('自动关闭告警失败', e.message);
  }
}

async function auditTrail(toEmail, subject, content) {
  if (!toEmail) return;
  try {
    await db.from('messages').insert({
      to_email: toEmail,
      from_name: '审计通知',
      content: `【${subject}】${content}`,
      is_read: false
    });
  } catch (e) {
    console.warn('审计消息发送失败', e.message);
  }
}

// 客户编辑权限：店长/超管可编辑全部，销售可编辑自己名下的（不设时间限制）
// 由列表渲染处直接用 isSuper || isAdmin() || isMine 判断，不再单独抽函数

function canDeleteCust(c) {
  if (!c || !me) return false;
  return isAdmin();
}

function getOwnerSelectOptions() {
  return (_staffRows || []).map(s => 
    `<option value="${s[S.sUserId]}">${esc(s[S.sName] || '无姓名')}（${esc(s[S.sRole] || '')}）</option>`
  ).join('');
}

async function copyWarningScript(btn) {
  try {
    const b64 = btn.getAttribute('data-script');
    const text = decodeURIComponent(escape(atob(b64)));
    const ok = await copyText(text);
    toast(ok ? '✅ 话术已复制' : '剪贴板访问失败，请手动复制', ok ? 'success' : 'warning');
  } catch (e) {
    toast('复制失败：' + e.message, 'error');
  }
}

function renderSuperAdminBtn(containerId, label, onclick) {
  const c = document.getElementById(containerId);
  if (!c) return;
  c.innerHTML = isSuperAdmin() ? `<button class="btn-secondary" onclick="${onclick}">${label}</button>` : '';
}

/* =================================================================
   🚨 自绘下拉框接管逻辑 (原 mobile-select.js强化拦截版)
   ================================================================= */
(function () {
  // 仅在手机触屏端生效
  if (!('ontouchstart' in window) || window.innerWidth > 900) return;

  // 使用 touchstart 并且是捕获阶段，彻底干掉原生弹窗
  document.addEventListener('touchstart', function (e) {
    const sel = e.target.closest('select');
    if (!sel || sel.disabled) return;

    e.preventDefault(); // 阻止原生弹窗
    e.stopPropagation(); // 阻止冒泡

    openCustomSelect(sel);
  }, { capture: true, passive: false });

  // 兼容部分鼠标点击的触屏设备
  document.addEventListener('mousedown', function (e) {
    const sel = e.target.closest('select');
    if (!sel || sel.disabled) return;
    if (e.target.closest('.ms-mask')) return; // 如果是自绘面板内部点击则放过

    e.preventDefault();
    openCustomSelect(sel);
  }, true);

  function openCustomSelect(sel) {
    let mask = document.getElementById('ms-mask');
    if (mask) mask.remove();

    const options = Array.from(sel.options);
    let html = `
      <div id="ms-mask" class="ms-mask">
        <div class="ms-panel">
          <div class="ms-header">
            <span class="ms-cancel">取消</span>
            <span class="ms-title">请选择</span>
          </div>
          ${options.length > 12 ? '<div class="ms-search"><input type="text" placeholder="搜索选项..." id="ms-search-input"></div>' : ''}
          <div class="ms-list" id="ms-list">
            ${options.map(o => `
              <div class="ms-option ${o.value === sel.value ? 'active' : ''} ${o.disabled ? 'disabled' : ''}" data-val="${esc(o.value)}">
                ${esc(o.text)}
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;

    document.body.insertAdjacentHTML('beforeend', html);
    mask = document.getElementById('ms-mask');

    requestAnimationFrame(() => mask.classList.add('show'));

    const close = () => {
      mask.classList.remove('show');
      setTimeout(() => mask.remove(), 300);
    };

    mask.querySelector('.ms-cancel').onclick = close;
    mask.onclick = (e) => { if (e.target === mask) close(); };

    mask.querySelectorAll('.ms-option').forEach(el => {
      if (el.classList.contains('disabled')) return;
      el.onclick = () => {
        sel.value = el.dataset.val;
        // 触发原生 change 事件，让原本的逻辑生效
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        close();
      };
    });

    const searchInput = document.getElementById('ms-search-input');
    if (searchInput) {
      searchInput.oninput = function () {
        const val = this.value.toLowerCase();
        mask.querySelectorAll('.ms-option').forEach(el => {
          el.style.display = el.textContent.toLowerCase().includes(val) ? 'block' : 'none';
        });
      };
    }
  }
})();

/* ================== 终极修复：华为/安卓侧滑返回逻辑 ================== */
(function() {
  // 如果已经绑定过，先剔除旧事件避免冲突
  if (window._mobileBackBound) return;
  window._mobileBackBound = true;

  // 1. 页面加载时，悄悄压入一个垫片
  if (!history.state || history.state.page !== 'home') {
      history.pushState({ page: 'home' }, '', location.href);
  }

  // 2. 劫持打开函数，在打开弹窗时增加历史记录
  const patch = (fnName) => {
    if (typeof window[fnName] === 'function' && !window[fnName]._patched) {
      const orig = window[fnName];
      window[fnName] = function(...args) {
        history.pushState({ page: 'overlay' }, '', location.href);
        return orig.apply(this, args);
      };
      window[fnName]._patched = true;
    }
  };
  // 劫持你项目中所有可能用到的弹窗/抽屉函数
  patch('openModal');
  patch('openSearchModal');
  patch('openDrawer');
  patch('openFormDrawer');

  // 3. 监听侧滑后退事件
  window.addEventListener('popstate', function(e) {
    let hasClosedSomething = false;

    // 智能查找并关闭弹窗 (不碰样式，调用原函数)
    if (typeof closeModal === 'function') {
      const m = document.getElementById('modalMask');
      if (m && m.style.display !== 'none') { closeModal(); hasClosedSomething = true; }
    }
    
    if (typeof closeSearchModal === 'function') {
      const m = document.getElementById('searchModalMask');
      if (m && m.style.display !== 'none') { closeSearchModal(); hasClosedSomething = true; }
    }

    if (typeof closeFormDrawer === 'function') {
      const m = document.getElementById('formDrawerMask');
      if (m && m.style.display !== 'none') { closeFormDrawer(); hasClosedSomething = true; }
    }

    // 智能查找并关闭抽屉 (通过遍历遮罩层)
    const drawerMasks = document.querySelectorAll('.drawer-mask');
    drawerMasks.forEach(mask => {
      // 只要遮罩不是隐藏状态，就说明抽屉开着
      if (mask.style.display === 'block' || mask.style.display === 'flex' || window.getComputedStyle(mask).display !== 'none') {
        const maskId = mask.id;
        // 根据你代码的命名规律，自动推断出对应的抽屉 ID
        const drawerId = maskId.replace('Mask', 'Drawer');
        if (typeof closeDrawer === 'function') {
          closeDrawer(maskId, drawerId); // 调用原生函数关闭，动画完美
        } else {
          mask.style.display = 'none';
          const d = document.getElementById(drawerId);
          if (d) d.style.right = '-820px';
        }
        hasClosedSomething = true;
      }
    });

    // 4. 如果刚才确实关闭了某个弹窗，我们再次压入垫片，防止连按两次直接退出
    if (hasClosedSomething) {
      history.pushState({ page: 'home' }, '', location.href);
    } else {
      // 如果没有弹窗可关，说明是在主页侧滑，允许系统退回上一个页面
    }
  });
})();
/* ---------- 长页面一键到顶 / 到底 ----------
   滚动容器是 .main-scroll（flex 布局里自己滚），不是 window，
   所以 window.scrollY 一直是 0，必须读容器自己的 scrollTop。
   页面够长才出现；离顶/底不足 160px 时对应按钮自动隐藏，不挡内容。 */
function _scrollState() {
  const el = document.querySelector('.main-scroll');
  const useEl = !!(el && el.scrollHeight > el.clientHeight + 8);
  const target = useEl ? el : (document.scrollingElement || document.documentElement);
  const isWin = !useEl;
  const top = isWin ? (window.scrollY || target.scrollTop || 0) : target.scrollTop;
  const max = Math.max(0, target.scrollHeight - target.clientHeight);
  return { target, isWin, top, max };
}

function scrollMainTo(dir) {
  const { target, isWin } = _scrollState();
  const y = dir === 'bottom' ? target.scrollHeight : 0;
  try {
    if (isWin) window.scrollTo({ top: y, behavior: 'smooth' });
    else target.scrollTo({ top: y, behavior: 'smooth' });
  } catch (e) {
    if (isWin) window.scrollTo(0, y);
    else target.scrollTop = y;
  }
}

let _jumpBox = null, _jumpTopBtn = null, _jumpBottomBtn = null, _jumpTick = false;

function refreshScrollJumpers() {
  if (!_jumpBox) return;
  const { top, max } = _scrollState();
  const canScroll = max > 200;
  const showTop = canScroll && top > 160;
  const showBottom = canScroll && (max - top) > 160;
  _jumpTopBtn.style.display = showTop ? 'block' : 'none';
  _jumpBottomBtn.style.display = showBottom ? 'block' : 'none';
  _jumpBox.style.display = (showTop || showBottom) ? 'flex' : 'none';
}

function _onMainScroll() {
  if (_jumpTick) return;
  _jumpTick = true;
  requestAnimationFrame(() => { _jumpTick = false; refreshScrollJumpers(); });
}

/* 悬浮按钮开关：个人资料里可以开关，勾选即生效（默认电脑开、手机关）。
   手机默认关是因为屏幕上多两个圆钮挡内容，双击标题栏已经够用；
   但如果店员就喜欢按钮，勾上也能显示，不再被 CSS 一刀切隐藏。 */
function _jumperPrefOn() {
  try {
    const v = localStorage.getItem('ui_scroll_jumper');
    if (v === 'on') return true;
    if (v === 'off') return false;
  } catch (e) { /* 隐私模式读不到 localStorage，按默认走 */ }
  return !(window.matchMedia && window.matchMedia('(max-width:768px)').matches);
}

function setScrollJumperPref(on) {
  try { localStorage.setItem('ui_scroll_jumper', on ? 'on' : 'off'); }
  catch (e) { console.warn('[界面] 悬浮按钮开关没存住', e); }
  if (on) initScrollJumpers();
  else _removeScrollJumpers();
  if (typeof toast === 'function') {
    toast(on ? '已显示悬浮按钮' : '已隐藏悬浮按钮（双击标题栏仍可用）', 'success');
  }
}

function _removeScrollJumpers() {
  if (_jumpBox && _jumpBox.parentNode) _jumpBox.parentNode.removeChild(_jumpBox);
  _jumpBox = null; _jumpTopBtn = null; _jumpBottomBtn = null;
}

let _topbarDblBound = false;

/* 标题栏双击：手机端唯一的入口，所以无论按钮开没开都要绑 */
function _bindTopbarDblClick() {
  if (_topbarDblBound) return;
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  _topbarDblBound = true;
  bar.addEventListener('dblclick', () => {
    const { top } = _scrollState();
    scrollMainTo(top > 120 ? 'top' : 'bottom');
  });
}

function initScrollJumpers() {
  _bindTopbarDblClick();
  if (!_jumperPrefOn()) return;                       // 用户关了按钮：只留双击
  if (document.getElementById('scrollJumper')) { refreshScrollJumpers(); return; }
  _jumpBox = document.createElement('div');
  _jumpBox.className = 'scroll-jumper';
  _jumpBox.id = 'scrollJumper';
  _jumpBox.innerHTML = '<button type="button" data-dir="top" title="回到顶部">⬆</button>'
                     + '<button type="button" data-dir="bottom" title="直达底部">⬇</button>';
  document.body.appendChild(_jumpBox);
  _jumpTopBtn = _jumpBox.querySelector('[data-dir="top"]');
  _jumpBottomBtn = _jumpBox.querySelector('[data-dir="bottom"]');
  _jumpTopBtn.addEventListener('click', () => scrollMainTo('top'));
  _jumpBottomBtn.addEventListener('click', () => scrollMainTo('bottom'));

  // 捕获阶段监听：.main-scroll 的滚动不会冒泡到 document，但捕获能收到
  document.addEventListener('scroll', _onMainScroll, true);
  window.addEventListener('resize', _onMainScroll);

  refreshScrollJumpers();
  setTimeout(refreshScrollJumpers, 700);
  setTimeout(refreshScrollJumpers, 2000);
  document.addEventListener('click', () => setTimeout(refreshScrollJumpers, 350), true);
}

// 没手动设过开关时，横竖屏切换 / 拉窗口跨过断点要跟着默认值走
let _jumpResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(_jumpResizeTimer);
  _jumpResizeTimer = setTimeout(() => {
    let decided = false;
    try {
      const v = localStorage.getItem('ui_scroll_jumper');
      decided = (v === 'on' || v === 'off');
    } catch (e) { decided = false; }
    if (decided) return;
    if (_jumperPrefOn()) initScrollJumpers();
    else _removeScrollJumpers();
  }, 300);
});

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initScrollJumpers);
else initScrollJumpers();
