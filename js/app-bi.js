// ==========================================
// app-bi.js - 智能驾驶舱、BI 分析、排行、提成报表
// ==========================================

// ===== 全局兜底初始化 =====
// _biTrendMode 已在 app-core.js 用 let 声明，这里不能再挂 window 备份（裸名读的是 let，改 window 不生效）
if (typeof _commStoreAmount === 'undefined') window._commStoreAmount = 0;
if (typeof window.exportingBI === 'undefined') window.exportingBI = false;
if (typeof window.exportingCommission === 'undefined') window.exportingCommission = false;

// ================== 1. 驾驶舱 ==================
async function loadCockpit() {
  const now = new Date();
  now.setHours(23, 59, 59, 999);
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const lastMonthStart = new Date();
  lastMonthStart.setMonth(lastMonthStart.getMonth() - 1);
  lastMonthStart.setDate(1);
  lastMonthStart.setHours(0, 0, 0, 0);
  const lastMonthEnd = new Date(monthStart);
  lastMonthEnd.setSeconds(-1);

  const t = new Date();
  const todayStart = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 0, 0, 0, 0).toISOString();
  const todayEnd = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1, 0, 0, 0, 0).toISOString();

  // 骨架占位
  ['k1', 'k2', 'k3', 'k4'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '<span style="color:#ccc;font-size:14px;">加载中...</span>';
  });
  const afterSaleWrap = document.getElementById('afterSaleStatWrap');
  const _dashTicketBox = document.getElementById('dashTicketRow');
  if (afterSaleWrap) afterSaleWrap.innerHTML = '';
  //if (_dashTicketBox) _dashTicketBox.innerHTML = '<div class="kpi-card" style="grid-column:1/-1;color:#ccc;font-size:13px;">售后工单数据加载中...</div>';

  const sopBox = document.getElementById('sopTaskList');
  if (sopBox) sopBox.innerHTML = '<div class="empty-state"><div class="text" style="color:var(--text-5);">加载任务中...</div></div>';
  const rankBox = document.getElementById('rankList');
  if (rankBox) rankBox.innerHTML = '<div class="empty-state"><div class="text" style="color:var(--text-5);">加载排行中...</div></div>';

  // 驾驶舱聚合：一次请求拿齐「本月业绩 / 导购排行 / 迷你趋势 / 售后工单」4 份数据，
  // 云函数冷启动只发生一次，进页面不再等 3~8 秒
  const bundleP = _callAppApi({
    module: "bi",
    action: "cockpit_bundle",
    monthStart: localDateStr(monthStart),
    monthEnd: localDateStr(now),
    lastMonthStart: localDateStr(lastMonthStart),
    lastMonthEnd: localDateStr(lastMonthEnd),
    todayStart,
    todayEnd,
    rankStart: localDateStr(monthStart),
    rankEnd: localDateStr(now)
  }).catch(e => {
    console.warn('cockpit_bundle 失败', e);
    return null;
  });

  const pSop = (!isFinance()) ? renderSOPTasks().catch(e => console.warn('SOP 失败', e)) : null;
  const pWarn = (!isFinance()) ? renderWarnings().catch(e => console.warn('预警 失败', e)) : null;

  const bundle = await bundleP;
  const bres = (bundle && bundle.success && bundle.result) ? bundle.result : null;

  let r = bres ? bres.summary : null;

  // 聚合接口还没部署 / 调用失败时，退回原来的单接口，功能不受影响
  if (!r) {
    const resBody = await _callAppApi({
      module: "bi",
      action: "cockpit_summary",
      monthStart: localDateStr(monthStart),
      monthEnd: localDateStr(now),
      lastMonthStart: localDateStr(lastMonthStart),
      lastMonthEnd: localDateStr(lastMonthEnd),
      todayStart,
      todayEnd
    }).catch(e => {
      console.warn('cockpit_summary 失败', e);
      return null;
    });
    r = (resBody && resBody.success && resBody.result) ? resBody.result : null;
  }

  if (r) {

    // 客户数据不再由驾驶舱接口携带：告警卡按需查（见 renderWarnings），
    // 客户列表页自己维护 _custRows，避免每次进驾驶舱多传几百 KB
    updateKpiUI(
      Number(r.todayNewCust) || 0,
      Number(r.curOrderCount) || 0,
      Number(r.curOrderAmount) || 0,
      Number(r.lastOrderCount) || 0,
      Number(r.lastOrderAmount) || 0
    );
    const curSum = Number(r.curOrderAmount) || 0;
    const curWeightSum = Number(r.weight_amount) || 0;
    const curPieceSum = Number(r.piece_amount) || 0;
    const staffTargetData = r.staff_target ?? {};

    await renderStoreProgress({
      total: curSum,
      weightSum: curWeightSum,
      pieceSum: curPieceSum,
      viewScope: isSales() ? 'personal' : 'store',
      staffTarget: staffTargetData
    });

    // 售后订单：全部为 0 则隐藏
    const retCount = Number(r.return_count || 0);
    const exCount = Number(r.exchange_count || 0);
    const netAmt = Number(r.aftersale_net || 0);
    if (afterSaleWrap) {
      if (retCount > 0 || exCount > 0 || netAmt !== 0) {
        afterSaleWrap.innerHTML = `
        <div class="aftersale-stat-grid">
          <div class="kpi-card" style="--bar:#2563eb;">
            <div style="font-size:15px;color:var(--text-9);margin-bottom:6px;">退货单</div>
            <div style="font-size:36px;font-weight:bold;">${retCount}</div>
            <div style="color:var(--text-7);margin-top:6px;">退款合计：${typeof formatMoney === 'function' ? formatMoney(r.return_amount || 0) : Number(r.return_amount || 0).toFixed(2)}</div>
          </div>
          <div class="kpi-card" style="--bar:#22c55e;">
            <div style="font-size:15px;color:var(--text-9);margin-bottom:6px;">换货单</div>
            <div style="font-size:36px;font-weight:bold;">${exCount}</div>
            <div style="color:var(--text-7);margin-top:6px;">加价合计：${typeof formatMoney === 'function' ? formatMoney(r.exchange_add_amount || 0) : Number(r.exchange_add_amount || 0).toFixed(2)}</div>
          </div>
          <div class="kpi-card" style="--bar:#f97316;">
            <div style="font-size:15px;color:var(--text-9);margin-bottom:6px;">售后净额</div>
            <div style="font-size:36px;font-weight:bold;">${typeof formatMoney === 'function' ? formatMoney(netAmt) : netAmt.toFixed(2)}</div>
          </div>
        </div>
        `;
      } else {
        afterSaleWrap.innerHTML = '';
      }
    }

  } else {
    ['k1', 'k2', 'k3', 'k4'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = '—';
    });
    if (afterSaleWrap) afterSaleWrap.innerHTML = '';

    const errMsg = bundle && bundle.success === false
      ? (bundle.message || bundle.error || '驾驶舱数据加载异常')
      : '驾驶舱数据加载失败（网络或权限异常）';
    toast(errMsg, 'error');
  }

  // 排行：优先用聚合结果，没有就自己发请求
  if (bres) renderRankList(bres.rank || []);
  else renderRankBoard().catch(e => console.warn('排行 失败', e));

  // 迷你趋势
  if (bres) paintMiniTrend(bres.mini14 || []);
  else drawMiniTrend(0, monthStart, now).catch(e => console.warn('趋势 失败', e));

  // 售后工单卡片
  if (bres) {
    renderDashTicketCards(bres.ticketBoard || null);
  } else {
    const tb = await _callAppApi({ module: 'after_sales', action: 'ticket_board' }).catch(() => null);
    renderDashTicketCards(tb && tb.success ? (tb.result || {}).summary : null);
  }

  await Promise.allSettled([pSop, pWarn].filter(Boolean));
}


// KPI 辅助函数
function updateKpiUI(todayCount, curCount, curSum, lastCount, lastSum) {
  todayCount = Number(todayCount) || 0;
  curCount   = Number(curCount)   || 0;
  curSum     = Number(curSum)     || 0;
  lastCount  = Number(lastCount)  || 0;
  lastSum    = Number(lastSum)    || 0;

  const calcDelta = (cur, last) => {
    if (last === 0) return cur > 0 ? '<span class="delta-up">↑ 100%</span>' : '<span class="delta-flat">-</span>';
    const p = (cur - last) / last * 100;
    if (p > 0) return `<span class="delta-up">↑ ${p.toFixed(1)}%</span>`;
    if (p < 0) return `<span class="delta-down">↓ ${Math.abs(p).toFixed(1)}%</span>`;
    return '<span class="delta-flat">持平</span>';
  };

  const setHtml = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };

  setHtml('k1', `${todayCount} <span style="font-size:14px;color:var(--text-4);font-weight:normal">人</span>`);
  setHtml('k2', `${curCount} <span style="font-size:14px;font-weight:normal">${calcDelta(curCount, lastCount)}</span>`);
  setHtml('k3', `${fmtWan(curSum)} <span style="font-size:14px;font-weight:normal">${calcDelta(curSum, lastSum)}</span>`);

  const avg = curCount ? Math.round(curSum / curCount) : 0;
  setText('k4', fmt(avg));
}

// ================== 驾驶舱 · 售后工单卡片 ==================
// 数据来源：after_sales / ticket_board 的 summary，点击卡片跳转「售后管理 → 售后工单」
function renderDashTicketCards(summary) {
  const box = document.getElementById('dashTicketRow');
  if (!box) return;

  // 1. 安全获取数值，防止 null/undefined 导致 NaN
  const totalOpen  = Number(summary?.total_open) || 0;
  const readyCount = Number(summary?.ready_count) || 0;
  const overdue    = Number(summary?.overdue_count) || 0;
  const overdueFee = Number(summary?.overdue_fee) || 0;

  // 2. 判断是否有有效数据
  const hasData = (totalOpen > 0 || readyCount > 0 || overdue > 0 || overdueFee > 0);

  if (!hasData) {
    // 【关键】无数据时：隐藏整个容器，彻底移除占位空间
    box.style.display = 'none'; 
    box.innerHTML = ''; // 可选：清空内容，保持 DOM 整洁
    return;
  }

  // 3. 有数据时：恢复容器显示（清掉内联 display，避免覆盖 CSS 布局）
  box.style.display = '';

  // 辅助函数：生成单个卡片 HTML（顶部色条交给 --bar，避免双线）
  const cell = (label, value, color, jumpable) => `
    <div class="kpi-card" style="--bar:${color}; cursor: ${jumpable ? 'pointer' : 'default'};">
      <div style="font-size:32px;font-weight:bold;color:${color};">${value}</div>
      <div style="font-size:13px;color:var(--text-7);margin-top:6px;">${label}</div>
      ${jumpable ? `<div style="font-size:12px;color:var(--text-6);margin-top:8px;">点击进维修看板</div>` : ''}
    </div>`;

  // 渲染内部结构：统一用 aftersale-stat-grid（自适应列宽，和售后订单一致）
  box.innerHTML = `
    <div class="aftersale-stat-grid">
      ${cell('在修工单', totalOpen, '#1a73e8', true)}
      ${cell('待取件', readyCount, '#8b5cf6', true)}
      ${cell('超期未取', overdue, overdue > 0 ? '#d93025' : '#9aa0a6', true)}
      ${cell('待收维修费', '¥' + overdueFee.toFixed(0), '#e37400', false)}
    </div>
  `;
}


// 业绩双轨进度条
async function renderStoreProgress(data) {
  try {
    const d = data || {};
    const total = Number(d.total) || 0;
    let weightSum = Number(d.weightSum);
    let pieceSum  = Number(d.pieceSum);
    if (!Number.isFinite(weightSum)) weightSum = 0;
    if (!Number.isFinite(pieceSum))  pieceSum  = 0;

    const isPersonal = d.viewScope === 'personal' || isSales();
    const mainTitle = isPersonal ? '🎯 我的月度总目标' : '🎯 全店月度总目标';
    
    let targetAll, targetWeight, targetPiece;
    if (isPersonal) {
      const staffTarget = d.staffTarget ?? {};
      targetAll    = Number(staffTarget?.monthly_target) || 0;
      targetWeight = Number(staffTarget?.staff_target_weight) || 0;
      targetPiece  = Number(staffTarget?.staff_target_piece) || 0;
    } else {
      const { data: cfgRows } = await db.from('system_settings')
        .select('key, value')
        .in('key', ['store_monthly_target','store_target_weight', 'store_target_piece']);
      const cfgMap = {};
      (cfgRows || []).forEach(r => { cfgMap[r.key] = r.value; });
      targetAll    = Number(cfgMap['store_monthly_target']) || 0;
      targetWeight = Number(cfgMap['store_target_weight']) || 0;
      targetPiece  = Number(cfgMap['store_target_piece']) || 0;
    }

    const sumAll = total;
    const sumWeight = weightSum;
    const sumPiece = pieceSum;

    const bar = (label, sum, target, normalGradient, overGradient, barHeight = 12, forceShow = false) => {
      if (!target || target <= 0) {
        if(!forceShow) return '';
        return `<div style="margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
            <div style="font-size:14px;font-weight:600;color:var(--text);">${label}</div>
            <div style="font-size:13px;color:var(--text-6);">暂未设置月度目标</div>
          </div>
        </div>`;
      }
      let rawPercent = sum / target * 100;
      rawPercent = Math.max(rawPercent, 0);
      const visualWidth = Math.min(rawPercent, 100);
      const barColor = rawPercent > 100 ? overGradient : normalGradient;

      return `<div style="margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
          <div style="font-size:14px;font-weight:600;color:var(--text);">${label}</div>
          <div style="font-size:13px;color:var(--text-7);">目标：<b style="color:var(--danger);">¥${fmtWan(target)}万</b><span style="margin:0 6px;color:#ccc;">|</span>已完成：<b style="color:var(--success);">¥${fmtWan(sum)}万</b></div>
        </div>
        <div style="width:100%;height:${barHeight}px;background:var(--bg-2);border-radius:6px;overflow:hidden;">
          <div style="width:${visualWidth}%;height:100%;background:${barColor};border-radius:6px;transition:width .5s;"></div>
        </div>
        <div style="text-align:right;font-size:12px;color:var(--text-6);margin-top:6px;">完成率：<span style="font-weight:600;color:var(--brand);">${Math.round(rawPercent)}%</span></div>
      </div>`;
    };

    let htmlPieces = [];
    htmlPieces.push(bar(mainTitle, sumAll, targetAll, 'linear-gradient(90deg,#1a73e8,#00bfa5)', 'linear-gradient(90deg,#ff9800,#f44336)', 16, true));
    if (Number(targetWeight) > 0) htmlPieces.push(bar('⚖️ 计价类目标（按克）', sumWeight, targetWeight, 'linear-gradient(90deg,#4285f4,#34a853)', 'linear-gradient(90deg,#f29900,#ea4335)', 12));
    if (Number(targetPiece) > 0) htmlPieces.push(bar('💎 计件类目标（按件）', sumPiece, targetPiece, 'linear-gradient(90deg,#9334e6,#e37400)', 'linear-gradient(90deg,#ea4335,#f29900)', 12));

    const progressHtml = `<div class="chart-panel" style="margin-bottom:18px; padding:16px;">${htmlPieces.join('')}</div>`;
    const kpiGrid = document.querySelector('#page-cockpit .grid-4');
    const oldBar = document.getElementById('storeProgressBar');
    if (oldBar) oldBar.remove();
    const div = document.createElement('div');
    div.id = 'storeProgressBar';
    div.innerHTML = progressHtml;
    if (kpiGrid && kpiGrid.parentNode) {
      kpiGrid.parentNode.insertBefore(div, kpiGrid.nextSibling);
    } else {
      const page = document.getElementById('page-cockpit');
      if (page) page.appendChild(div);
    }
  } catch(e) { console.error('业绩进度条渲染异常', e); }
}

/* ---------- SOP 超时口径（统一入口，卡片与告警共用） ----------
   以「计划日期 task_date」当天 23:59 为截止时间，而不是任务创建时间。
   task_date 是 date 类型（'YYYY-MM-DD'），必须按本地时区拼装，
   否则 new Date('2026-12-15') 会按 UTC 零点解析、在东八区提前 8 小时判定超时。 */
function _sopDueTs(task) {
  const raw = task && task.task_date ? String(task.task_date).slice(0, 10) : '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59).getTime();
  if (task && task.created_at) return new Date(task.created_at).getTime();
  return 0;
}
function _sopOverdueHours(task) {
  const due = _sopDueTs(task);
  if (!due) return 0;
  return Math.max(0, Math.floor((Date.now() - due) / 3600000));
}
function _sopOverdueText(h) {
  if (h < 24) return h + ' 小时';
  const d = Math.floor(h / 24), r = h % 24;
  return r ? d + ' 天 ' + r + ' 小时' : d + ' 天';
}

/* ---------- 长列表分块：先出前 10 条，剩下的点「查看更多」追加 ----------
   待办和异常监控都会到几十上百条，一次全铺出来要滚很久，
   真正紧急的那几条被埋在中间。默认 10 条，其余按需展开。 */
const _pagedState = {};

/* SOP 待办「已过期」过滤（2026-12-17）
   过期不再物理删除，而是打 expired_at 标记；前端只显示没标记的。
   迁移 SQL 还没跑时列不存在，这里自动降级为不过滤，不让驾驶舱白屏。 */
let _sopExpiredColOk = true;
const _sopActiveOnly = (q) => (_sopExpiredColOk ? q.is('expired_at', null) : q);

/* ===== 列表时间分桶（2026-12-19）=====
   「我的待办」SOP 列表、待办提醒、驾驶舱 SOP、异常监控共用这一套：
   每组最多露 3 条，剩下的折成「展开全部（N）」；组头永远写总数。
   分桶只看「什么时候该动手」，不看创建时间 —— 否则新任务会把拖了 5 天的旧任务顶下去。 */
const BK_LIMIT = 3;                 // 手机：一组露 3 条
/* 电脑单列 3 条会留个空格（两列时尤其难看），宽屏改露 4 条；断点跟两列网格一起用 1200。
   改窗口大小时 bkRepaintOnResize 会重画，不用刷新。 */
let _bkLimitNow = 0;
function bkLimit(){
  const w = (typeof window !== 'undefined' && window.innerWidth) || 1024;
  const v = w >= 1200 ? 4 : BK_LIMIT;
  _bkLimitNow = v;
  return v;
}
const _bkState = {};       // 'ns:key' -> 是否展开
const _bkCache = {};       // ns -> { host, groups, cardOf, limit }

/** 到期日 → 桶键：overdue 逾期 / today 今天 / d3 三天内 / d7 七天内 / later 更晚 / none 无日期 */
function dueBucketOf(dateStr, todayStr){
  const t = String(dateStr || '').slice(0, 10);
  if(!t) return 'none';
  const today = todayStr || todayLocal();
  if(t < today) return 'overdue';
  if(t === today) return 'today';
  const d = Math.round((Date.parse(t + 'T00:00:00') - Date.parse(today + 'T00:00:00')) / 86400000);
  if(d <= 3) return 'd3';
  if(d <= 7) return 'd7';
  return 'later';
}

const DUE_BUCKET_DEFS = [
  { key:'overdue', icon:'⏰', label:'已逾期' },
  { key:'today',   icon:'📅', label:'今天到期' },
  { key:'d3',      icon:'🗓', label:'3 天内' },
  { key:'d7',      icon:'📆', label:'7 天内' },
  { key:'later',   icon:'🕗', label:'更晚' },
  { key:'none',    icon:'📌', label:'没有日期' }
];

/** 按到期日分桶；rows 先整体排序再落桶，保证桶内顺序可控 */
function bucketByDue(rows, dateOf, opts){
  opts = opts || {};
  const today = opts.today || todayLocal();
  const sorted = (rows || []).slice().sort(opts.cmp || ((a, b) =>
    String(dateOf(a) || '9999-12-31').localeCompare(String(dateOf(b) || '9999-12-31'))));
  const map = {};
  sorted.forEach(r => { const k = dueBucketOf(dateOf(r), today); (map[k] = map[k] || []).push(r); });
  const out = [];
  DUE_BUCKET_DEFS.forEach(d => {
    const list = map[d.key];
    if(!list || !list.length) return;
    let hint = '';
    if(d.key === 'overdue'){
      const oldest = list.reduce((m, r) => {
        const ts = Date.parse(String(dateOf(r)).slice(0, 10) + 'T00:00:00');
        return Number.isFinite(ts) ? Math.min(m, ts) : m;
      }, Infinity);
      if(Number.isFinite(oldest)){
        const days = Math.max(1, Math.round((Date.parse(today + 'T00:00:00') - oldest) / 86400000));
        hint = '最久拖了 ' + days + ' 天';
      }
    }
    out.push({ key:d.key, icon:d.icon, label:d.label, rows:list, hint });
  });
  return out;
}

/** 自定义桶（异常监控按积压时长用）；保持 rows 原有顺序 */
function bucketByKey(rows, keyOf, defs){
  const map = {};
  (rows || []).forEach(r => { const k = keyOf(r); (map[k] = map[k] || []).push(r); });
  return (defs || []).filter(d => map[d.key] && map[d.key].length)
    .map(d => ({ key:d.key, icon:d.icon, label:d.label, hint:d.hint || '', rows:map[d.key] }));
}

function _bkEnsureCss(){
  if(document.getElementById('bkStyle')) return;
  const s = document.createElement('style');
  s.id = 'bkStyle';
  s.textContent = `.bk-group{margin:0 0 10px;}
.bk-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:0 0 7px;margin:0 0 9px;border-bottom:1px solid var(--line-3);}
.bk-title{display:flex;align-items:center;gap:6px;min-width:0;font-size:12.5px;font-weight:700;color:var(--text-2);}
.bk-ico{font-size:13px;line-height:1;}
.bk-num{min-width:18px;height:18px;padding:0 6px;border-radius:9px;background:#f1f3f4;color:var(--text-2);font-size:11px;font-weight:700;line-height:18px;text-align:center;}
.bk-label{white-space:nowrap;}
.bk-hint{font-size:11px;font-weight:400;color:var(--text-4);white-space:nowrap;margin-left:4px;}
.bk-hint::before{content:"·";margin:0 3px 0 1px;color:var(--text-4);}
.bk-toggle{margin-left:auto;flex-shrink:0;border:none;background:none;color:var(--brand);font-size:12px;cursor:pointer;padding:3px 6px;border-radius:6px;transition:background .15s;}
.bk-toggle:hover{background:#eef3fe;}
.bk-body{display:flex;flex-direction:column;gap:8px;}
.bk-body .sop-card{margin-bottom:0 !important;}   /* 驾驶舱/异常监控的卡片自带 12px 底边，桶里改由 gap 负责间距 */
.bk-overdue .bk-title{color:#b91c1c;}
.bk-overdue .bk-num{background:#fee2e2;color:#b91c1c;}
.bk-today .bk-title{color:#b45309;}
.bk-today .bk-num{background:#fff7ed;color:#b45309;}
.bk-done .bk-title{color:var(--text-4);}
.bk-done .bk-num{background:var(--success-bg,#eef8f1);color:#137333;}
@media (hover:none){.bk-toggle:hover{background:none;}}
/* 急度信号（2026-12-19）：左色条 + 角标，销售不读字也知道先做哪条 */
.sop-urg{display:inline-flex;align-items:center;gap:3px;font-size:11px;font-weight:700;padding:2px 8px;border-radius:10px;white-space:nowrap;line-height:1.5;}
.sop-urg-p0{background:#dc2626;color:#fff;box-shadow:0 1px 4px rgba(220,38,38,.28);}
.sop-urg-p1{background:#fff7ed;color:#b45309;border:1px solid #fde3bd;}
/* 待办列表行：左侧 4px 色条，列表里最容易"扫"的一种信号 */
.sop-a-card.urg-p0{border-left:4px solid #dc2626;background:#fffafa;}
.sop-a-card.urg-p1{border-left:4px solid #f59e0b;}
.sop-a-card.urg-p0:hover{border-color:#dc2626;border-left-color:#dc2626;}
/* 驾驶舱卡片：内阴影当色条，不破坏原有左下角任务色条 */
.sop-card.urg-p0{box-shadow:inset 4px 0 0 #dc2626;}
.sop-card.urg-p1{box-shadow:inset 4px 0 0 #f59e0b;}
.sop-card.urg-p0 .sop-script{border-left-color:#dc2626;}
/* 店长：待派徽标 */
.sop-fu,.sop-a-fu{font-size:10px;padding:1px 6px;border-radius:9px;background:#eef8f1;color:#137333;border:1px solid #cfe9d8;white-space:nowrap;font-weight:600;}
.sop-todo-badge{display:inline-flex;align-items:center;gap:3px;font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:10px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;white-space:nowrap;}
.sop-todo-badge.mine{background:#f5f3ff;color:#6d28d9;border-color:#ddd6fe;}

/* 「今天必须先做」聚焦条 */
#sopFocusRail{margin:0 0 14px;}
#sopFocusRail:empty{display:none;margin:0;}
.focus-rail{border:1px solid #fecaca;background:#fff8f8;border-radius:12px;padding:10px 12px 11px;}
.focus-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;font-size:12.5px;font-weight:700;color:#b91c1c;margin-bottom:8px;}
.focus-head .focus-sub{font-size:11px;font-weight:400;color:var(--text-3);}
.focus-row{display:flex;align-items:center;gap:9px;padding:7px 8px;border-radius:9px;background:#fff;border:1px solid #fee2e2;cursor:pointer;transition:border-color .15s,box-shadow .15s;}
.focus-row+.focus-row{margin-top:6px;}
.focus-row:hover{border-color:#dc2626;box-shadow:0 1px 6px rgba(220,38,38,.12);}
.focus-idx{flex-shrink:0;width:18px;height:18px;border-radius:50%;background:#dc2626;color:#fff;font-size:11px;font-weight:700;line-height:18px;text-align:center;}
.focus-main{flex:1;min-width:0;font-size:13px;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.focus-main b{font-weight:700;}
.focus-why{color:#b91c1c;font-size:11.5px;font-weight:600;}
.focus-row .sop-a-btn{flex-shrink:0;}
@media (max-width:560px){
  .focus-row{flex-wrap:wrap;}
  .focus-main{white-space:normal;line-height:1.5;}
  .focus-row .sop-a-btn{width:100%;margin-top:7px;justify-content:center;text-align:center;}
}

/* 店长「待派」条 */
.sop-todo-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;margin:0 0 10px;border-radius:10px;background:#fff8f8;border:1px solid #fecaca;font-size:12.5px;}
.sop-todo-bar b{color:#b91c1c;font-size:14px;}
.sop-todo-bar .tbd-sub{font-size:11.5px;color:var(--text-3);}
.sop-todo-bar label{margin-left:auto;display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-2);cursor:pointer;}
.sop-todo-bar label:hover{color:var(--brand);}

/* 异常监控 A/B 两块 KPI */
#warnKpi{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:0 0 14px;}
@media (max-width:700px){#warnKpi{grid-template-columns:1fr;}}
.ab-card{display:flex;align-items:center;gap:10px;padding:10px 13px;border-radius:12px;border:1px solid var(--line-3);background:var(--white);cursor:pointer;text-align:left;font:inherit;transition:border-color .15s,box-shadow .15s;}
.ab-card:hover{border-color:#dc2626;box-shadow:0 2px 10px rgba(220,38,38,.10);}
.ab-card.on{border-color:#dc2626;box-shadow:0 0 0 2px rgba(220,38,38,.14);}
.ab-num{font-size:22px;font-weight:800;line-height:1;letter-spacing:-.5px;flex-shrink:0;}
.ab-card.a .ab-num{color:#b91c1c;}
.ab-card.b .ab-num{color:#c2410c;}
.ab-main{min-width:0;}
.ab-label{font-size:12.5px;font-weight:700;color:var(--text);}
.ab-label span{display:block;font-size:10.5px;font-weight:400;color:var(--text-4);margin-top:2px;}
.ab-sub{font-size:11px;color:var(--text-3);margin-top:2px;}
.ab-who{grid-column:1 / -1;display:flex;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--text-3);}
.ab-who span{background:#fff;border:1px solid var(--line-3);border-radius:9px;padding:2px 8px;}`;
  document.head.appendChild(s);
}

/** 真正落 DOM；展开/收起只是重画，不重新查库 */
function bkPaint(ns){
  const c = _bkCache[ns];
  if(!c || !c.host) return;
  const limit = c.limit || bkLimit();
  c.host.innerHTML = c.groups.map(g => {
    const open = !!_bkState[ns + ':' + g.key];
    const shown = open ? g.rows : g.rows.slice(0, limit);
    const more = g.rows.length > limit;
    return `<div class="bk-group bk-${g.key}">
      <div class="bk-head">
        <span class="bk-title"><span class="bk-ico">${g.icon}</span><span class="bk-label">${esc(g.label)}</span><span class="bk-num">${g.rows.length} 条</span>${g.hint ? `<span class="bk-hint">${esc(g.hint)}</span>` : ''}</span>
        ${more ? `<button class="bk-toggle" onclick="bkToggle('${ns}','${g.key}')">${open ? '收起 ▴' : '展开全部（' + g.rows.length + '）▾'}</button>` : ''}
      </div>
      <div class="bk-body">${shown.map(c.cardOf).join('')}</div>
    </div>`;
  }).join('');
}

function bkRender(ns, host, groups, cardOf, opts){
  if(!host) return;
  _bkEnsureCss();
  _bkCache[ns] = { host, groups, cardOf, limit:(opts && opts.limit) || bkLimit() };
  bkPaint(ns);
}

/* ===== 跟进记录 ↔ SOP 任务（2026-12-19）=====
   销售在 360 画像里记了跟进，任务却还挂在待办、到期变逾期，异常监控还把他算成「派了没人做」。
   口径（别改成"一次全划掉"）：一次跟进只销最急的 1 条，且
     · 到期日 ≤ 跟进日、只往回追 30 天（三个月后的生日任务不会被今天一通电话销掉）
     · 只动自己名下或还没派的，别人名下的不碰（避免越权 + RLS 报错）
   失败一律吞掉：跟进记录本身已经存好了，联动只是加分项。 */
async function sopCloseOneByFollowup(cid, followDate){
  try{
    if(!cid) return null;
    const day = String(followDate || todayLocal()).slice(0, 10);
    const { data, error } = await _sopActiveOnly(db.from('sop_tasks')
      .select('id,task_name,task_date,created_at,status,assignee_user_id,assignee_email')
      .eq('customer_id', Number(cid)).eq('status', '待完成'));
    if(error){ console.warn('跟进联动：读任务失败', error.message); return null; }
    const fromDay = new Date(Date.parse(day + 'T00:00:00') - 30 * 86400000).toISOString().slice(0, 10);
    const mine = String((typeof me !== 'undefined' && me && me.id) || '');
    const cand = (data || []).filter(t => {
      const d = String(t.task_date || '').slice(0, 10);
      if(!d || d > day || d < fromDay) return false;
      return !t.assignee_user_id || String(t.assignee_user_id) === mine;
    });
    if(!cand.length) return null;
    cand.sort((a, b) => sopUrgentCmp(a, b, day));
    const hit = cand[0];
    const { error: upErr } = await db.from('sop_tasks')
      .update({ status: '已完成', updated_at: new Date().toISOString() }).eq('id', hit.id);
    if(upErr){ console.warn('跟进联动：完成任务失败', upErr.message); return null; }
    try{ if(typeof refreshTodoBadge === 'function') refreshTodoBadge(); }catch(e){}
    try{
      const pg = document.getElementById('page-remind');
      if(pg && pg.classList.contains('active') && typeof loadSopAssigned === 'function') loadSopAssigned();
    }catch(e){}
    return hit;
  }catch(e){ console.warn('跟进联动完成 SOP 失败（不影响跟进保存）', e && e.message); return null; }
}

/** 给待办行挂上「最近跟进日期」：客户 7 天内有人记过跟进，卡片就挂绿标，做了的事不能被当成没做 */
async function _sopAttachFollowDates(rows){
  try{
    const ids = [...new Set((rows || []).map(r => String(r.customer_id || '')).filter(Boolean))];
    if(!ids.length) return;
    const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const { data, error } = await db.from('followups')
      .select('customer_id,visit_date,created_at')
      .in('customer_id', ids.map(v => Number(v)).filter(v => Number.isFinite(v)))
      .gte('visit_date', since);
    if(error){ console.warn('跟进标记读取失败', error.message); return; }
    const map = {};
    (data || []).forEach(f => {
      const d = String(f.visit_date || f.created_at || '').slice(0, 10);
      if(!d) return;
      const k = String(f.customer_id);
      if(!map[k] || d > map[k]) map[k] = d;
    });
    rows.forEach(r => { const d = map[String(r.customer_id || '')]; if(d) r._fuDate = d; });
  }catch(e){ console.warn('跟进标记附加失败', e && e.message); }
}

/** 从别处跳进来定位某条时用：先把该列表所有分组摊开，再去找卡片 */
function bkOpenAll(ns){
  const c = _bkCache[ns];
  if(!c) return false;
  let changed = false;
  c.groups.forEach(g => {
    const k = ns + ':' + g.key;
    if(g.rows.length > (c.limit || bkLimit()) && !_bkState[k]) { _bkState[k] = true; changed = true; }
  });
  if(changed) bkPaint(ns);
  return changed;
}

/** 窗口跨过 1200 断点时，重画所有分组（3 条 / 4 条切换），不用刷新页面 */
let _bkResizeTimer = null;
if(typeof window !== 'undefined' && !window._bkResizeHooked){
  window._bkResizeHooked = true;
  window.addEventListener('resize', () => {
    clearTimeout(_bkResizeTimer);
    _bkResizeTimer = setTimeout(() => {
      const want = (window.innerWidth >= 1200) ? 4 : BK_LIMIT;
      if(want === _bkLimitNow) return;
      bkLimit();
      Object.keys(_bkCache).forEach(ns => { if(_bkCache[ns] && _bkCache[ns].host) bkPaint(ns); });
    }, 180);
  });
}

function bkToggle(ns, key){
  _bkState[ns + ':' + key] = !_bkState[ns + ':' + key];
  bkPaint(ns);
}


/* ===== SOP 急度 / 待派判定（2026-12-19）=====
   一张卡上只留三个能"一眼"看出来的东西：左边色条、一个急度角标、一句为什么急。
   急度口径（三处共用，别各写一套）：
     p0 现在做：逾期满 24h / 今天是生日·纪念日 / 今天到期且已过提醒点（默认 18 点）
     p1 今天做：今天到期但还没到提醒点
     p2 3 天内 / p3 更晚
   待派口径（店长视角）：
     没负责人 / 负责人不是在职销售顾问（含店长自己接了、原顾问离职、公海客户） */
let _sopWarnHourCache = null;
function _sopWarnHourSync(){ return _sopWarnHourCache == null ? 18 : _sopWarnHourCache; }
async function _sopLoadWarnHour(){
  if(_sopWarnHourCache != null) return _sopWarnHourCache;
  try{
    const { data } = await db.from('system_settings').select('value').eq('key','sop_warn_hour').maybeSingle();
    const v = Number(data && data.value);
    _sopWarnHourCache = (Number.isFinite(v) && v >= 0 && v <= 23) ? v : 18;
  }catch(e){ console.warn('读取 sop_warn_hour 失败，按 18 点算', e && e.message); _sopWarnHourCache = 18; }
  return _sopWarnHourCache;
}

/** 驾驶舱「只看待派」开关（店长看惯了会一直开着，记在内存里就行） */
let _sopOnlyUnassigned = false;
function sopToggleOnlyUnassigned(v){ _sopOnlyUnassigned = !!v; renderSOPTasks(); }

const SOP_URG_RANK = { p0:0, p1:1, p2:2, p3:3 };
const _isEventTaskName = name => /生日|纪念/.test(String(name || ''));
const _isHeavyTaskName = name => /高价值|沉睡|唤醒|流失|挽留|预警/.test(String(name || ''));

function sopUrgentLevel(t, todayStr){
  if(!t) return 'p3';
  const today = todayStr || todayLocal();
  const d = String(t.task_date || '').slice(0, 10);
  const h = _sopOverdueHours(t);
  if(h >= 24) return 'p0';                                  // 已经欠了一天以上
  if(d === today){
    if(_isEventTaskName(t.task_name)) return 'p0';           // 今天生日/纪念，过了今天就废
    if(new Date().getHours() >= _sopWarnHourSync()) return 'p0';
    return 'p1';
  }
  if(!d) return 'p3';
  const diff = Math.round((Date.parse(d + 'T00:00:00') - Date.parse(today + 'T00:00:00')) / 86400000);
  return diff <= 3 ? 'p2' : 'p3';
}

/** 急度角标：只给 p0/p1，其它不显示——角标多了就等于没有 */
function sopUrgentBadge(t, todayStr){
  const today = todayStr || todayLocal();
  const lv = sopUrgentLevel(t, today);
  const d = String(t.task_date || '').slice(0, 10);
  const h = _sopOverdueHours(t);
  if(lv === 'p0'){
    let why;
    if(h >= 24) why = '已拖 ' + Math.floor(h / 24) + ' 天';   // 角标只给天，小时留给卡片上的详情
    else if(_isEventTaskName(t.task_name) && d === today) why = '今天生日/纪念';
    else why = '今天到期·该动手了';
    return { lv, html:`<span class="sop-urg sop-urg-p0">🔥 ${esc(why)}</span>` };
  }
  if(lv === 'p1') return { lv, html:'<span class="sop-urg sop-urg-p1">📅 今天到期</span>' };
  return { lv, html:'' };
}

function sopUrgentCls(t, todayStr){
  const lv = sopUrgentLevel(t, todayStr);
  return lv === 'p0' ? 'urg-p0' : (lv === 'p1' ? 'urg-p1' : '');
}

/** 在职销售顾问的 user_id 集合（判断"待派"用；取不到时退回"负责人是不是我自己"） */
function _sopActiveSalesUids(){
  const set = new Set();
  (_staffRows || []).forEach(s => {
    const role = s[S.sRole] || s.role;
    const uid = s[S.sUserId] || s.user_id;
    if(uid && role === '销售顾问' && s.is_active !== false) set.add(String(uid));
  });
  return set;
}

/** 待派 = 没负责人 / 负责人不是在职销售（店长自己接了也算待派，她不做就得派出去） */
function sopIsUnassigned(t){
  const uid = t && t.assignee_user_id ? String(t.assignee_user_id) : '';
  const sales = _sopActiveSalesUids();
  if(!uid) return true;
  if(sales.size === 0) return uid === String((me && me.id) || '');
  return !sales.has(uid);
}

/** 统一排序：急度档位 → 逾期越久越前 → 生日纪念 → 重活（高价值/沉睡/挽留）→ 日期升序 */
function sopUrgentCmp(a, b, todayStr){
  const today = todayStr || todayLocal();
  const la = sopUrgentLevel(a, today), lb = sopUrgentLevel(b, today);
  if(la !== lb) return SOP_URG_RANK[la] - SOP_URG_RANK[lb];
  const ha = _sopOverdueHours(a), hb = _sopOverdueHours(b);
  if(ha !== hb) return hb - ha;
  const ea = _isEventTaskName(a.task_name) ? 0 : 1, eb = _isEventTaskName(b.task_name) ? 0 : 1;
  if(ea !== eb) return ea - eb;
  const ta = _isHeavyTaskName(a.task_name) ? 0 : 1, tb = _isHeavyTaskName(b.task_name) ? 0 : 1;
  if(ta !== tb) return ta - tb;
  const da = String(a.task_date || '9999-12-31'), dbt = String(b.task_date || '9999-12-31');
  if(da !== dbt) return da < dbt ? -1 : 1;
  return new Date(a.created_at || 0) - new Date(b.created_at || 0);
}

/** 「今天必须先做」聚焦条：销售一天先保这几件，最多 3 条 */
function sopFocusRows(rows, todayStr, max){
  const today = todayStr || todayLocal();
  return (rows || []).filter(t => sopUrgentLevel(t, today) === 'p0')
    .sort((a, b) => sopUrgentCmp(a, b, today))
    .slice(0, max || 3);
}

function mountPaged(key, host, cards, step) {
  if (!host) return;
  _unbindPagedAuto(key);
  step = step || 10;
  _pagedState[key] = { host, cards, shown: 0, step };
  host.innerHTML = '<div class="paged-list"></div><div class="paged-more"></div>';
  renderPagedNext(key);
}

/** 解绑自动加载监听（重渲染、换容器时必须先解，否则多个监听叠加会一次跳好几批） */
function _unbindPagedAuto(key) {
  const st = _pagedState[key];
  if (!st) return;
  if (st.obs) { st.obs.disconnect(); st.obs = null; }
  if (st.onScroll) { try { st.scroller.removeEventListener('scroll', st.onScroll); } catch (e) { /* 容器已销毁 */ } st.onScroll = null; }
  if (st.onScrollWin) { window.removeEventListener('scroll', st.onScrollWin); st.onScrollWin = null; }
}

function renderPagedNext(key) {
  const st = _pagedState[key];
  if (!st) return;
  const listEl = st.host.querySelector('.paged-list');
  const moreEl = st.host.querySelector('.paged-more');
  if (!listEl || !moreEl) return;
  const end = Math.min(st.cards.length, st.shown + st.step);
  if (end > st.shown) {
    listEl.insertAdjacentHTML('beforeend', st.cards.slice(st.shown, end).join(''));
    st.shown = end;
  }
  const left = st.cards.length - st.shown;
  const canCollapse = st.shown > st.step;      // 已经多放了才给「收起」
  if (left > 0 || canCollapse) {
    // 一律手动点「查看更多」加载，不做滚动自动触发：
    // 页面滚动和卡片内部滚动是两回事，自动触发容易让人以为自己在滑整页
    moreEl.innerHTML = `<div style="text-align:center;margin:14px 0 6px;">
      <div style="font-size:11px;color:var(--text-4);margin-bottom:6px;">已显示 ${st.shown} / ${st.cards.length} 条${left > 0 ? `，还有 ${left} 条` : ''}</div>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
        ${left > 0 ? `<button class="btn-sop-ghost" data-act="more" type="button">查看更多（还有 ${left} 条）</button>` : ''}
        ${canCollapse ? `<button class="btn-sop-ghost" data-act="less" type="button">收起</button>` : ''}
      </div>
    </div>`;
    const moreBtn = moreEl.querySelector('[data-act="more"]');
    if (moreBtn) moreBtn.addEventListener('click', () => renderPagedNext(key));
    const lessBtn = moreEl.querySelector('[data-act="less"]');
    if (lessBtn) lessBtn.addEventListener('click', () => collapsePaged(key));
  } else {
    moreEl.innerHTML = '';
  }
}

// 「收起」：回到第一屏，并把视野带回列表开头，否则收起后停在页面很下方，看不出发生了什么
function collapsePaged(key) {
  const st = _pagedState[key];
  if (!st) return;
  if (st.obs) { st.obs.disconnect(); st.obs = null; }
  const before = st.shown;
  st.shown = 0;
  const listEl = st.host.querySelector('.paged-list');
  if (listEl) listEl.innerHTML = '';
  renderPagedNext(key);
  // 收起后不加任何自动加载，纯手动点按钮，收起效果才稳
  try { st.host.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* 老浏览器忽略 */ }
  toast(`已收起：${before} 条 → 只留前 ${st.step} 条`);
}

// 按 id 找卡片时，如果它还在没展开的部分里，自动一批批展开直到找到
function revealPagedItem(key, findFn) {
  const st = _pagedState[key];
  if (!st) return !!findFn();
  let guard = 0;
  while (!findFn() && st.shown < st.cards.length && guard++ < 500) renderPagedNext(key);
  return !!findFn();
}

/**
 * SOP 任务卡模板（驾驶舱「SOP 待办」和「我的待办」共用同一份）
 * 2026-12-19：原来这套卡片写死在 renderSOPTasks 里，「我的待办」用的是另一套
 * 精简版，两边按钮和复制后的行为都不一致。现在抽成工厂函数，谁要谁建一份，
 * 样式、按钮、超时角标、复制完跳微信/企微的行为天然一致。
 * @param {object} o custMap / lastVisitorMap / staffNameMap / staffPkMap / staffEmailMap / salesView
 * @returns {{cardOf:Function, assigneeNameOf:Function, isAssignedToOther:Function}}
 */
function makeSopCardBuilder(o){
  o = o || {};
  const custMap = o.custMap || {};
  const lastVisitorMap = o.lastVisitorMap || {};
  const staffNameMap = o.staffNameMap || {};
  const staffPkMap = o.staffPkMap || {};
  const staffEmailMap = o.staffEmailMap || {};
  const salesView = !!o.salesView;
  const pfx = o.idPrefix || '';   // 驾驶舱和待办同时存在同一批任务，id 加前缀避免重复

    // 员工姓名查询：优先 user_id，退回员工表主键
    function lookupStaffName(ownerId) {
      if (ownerId == null) return '';
      const k = String(ownerId);
      return staffNameMap[k] || staffPkMap[k] || '';
    }

    function resolveCustomer(t) { return custMap[String(t.customer_id)] || null; }

    const getTaskColor = name => {
      if (!name) return '#1a73e8';
      if (name.includes('潜客')) return '#1a73e8';
      if (name.includes('沉睡') || name.includes('唤醒')) return '#d93025';
      if (name.includes('生日')) return '#e37400';
      if (name.includes('纪念')) return '#9334e6';
      if (name.includes('新手') || name.includes('售后')) return '#1e8e3e';
      if (name.includes('高价值') || name.includes('月度')) return '#00897b';
      if (name.includes('挽留') || name.includes('流失') || name.includes('预警')) return '#c5221f';
      if (name.includes('保持') || name.includes('发展')) return '#1a73e8';
      return '#5f6368';
    };

    const getTaskBadge = name => {
      if (!name) return '';
      const color = getTaskColor(name);
      return `<span class="sop-task-badge" style="background:${color}1a;color:${color};font-size:11px;font-weight:bold;padding:3px 8px;border-radius:12px;">${esc(name)}</span>`;
    };

    const formatDate = dateString => {
      if (!dateString) return '';
      try { return new Date(dateString).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(/\//g, '-'); } 
      catch { return ''; }
    };

    // 指派顾问名（店长/超管视图用）：先按 user_id 查，再退回邮箱查
    const assigneeNameOf = t => {
      const uid = t.assignee_user_id ? String(t.assignee_user_id) : '';
      const em = t.assignee_email ? String(t.assignee_email).toLowerCase() : '';
      let n = uid ? (staffNameMap[uid] || staffPkMap[uid] || '') : '';
      if (!n && em) n = staffEmailMap[em] || '';
      return n || '';
    };
    // 「已指派给别人」= 归属人不是自己。挂在自己名下/没归属的都算待派
    const meUid = String(me.id || '');
    const meEmailLc = String(me.email || '').toLowerCase();
    const isAssignedToOther = t => {
      const uid = t.assignee_user_id ? String(t.assignee_user_id) : '';
      const em = t.assignee_email ? String(t.assignee_email).toLowerCase() : '';
      if (uid) return uid !== meUid;
      if (em) return em !== meEmailLc;
      return false;
    };

    const cardOf = t => {
      const scriptContent = t.script_snippet || '您好，好久不见，最近天气降温了注意保暖，有空来店里喝杯茶呀~';
      const custName = t.customer_name || '未知客户';
      const previewScript = `【${custName}】${scriptContent}`;
      const encodedScript = btoa(unescape(encodeURIComponent(previewScript)));
      const taskColor = getTaskColor(t.task_name);

      const rec = resolveCustomer(t);
      // 客户名点击进 360 画像：优先用档案 id，档案缺失时退回任务自带的 customer_id
      const custIdForProfile = (rec && rec.id) ? rec.id : (t.customer_id || null);
      const ownerId = rec ? rec.owner_id : null;
      const recentId = rec ? rec.last_visit_staff_id : null;
      const fallbackRecentId = rec ? lastVisitorMap[String(rec.id)] : null;
      const activeId = recentId || ownerId || fallbackRecentId;
      const activeSource = recentId ? 'recent' : (fallbackRecentId && !ownerId ? 'recent' : 'owner');
      const activeName = lookupStaffName(activeId);
      const ownerName = lookupStaffName(ownerId);

      let ownerBadge = '';
      if (!salesView) {
        let label, color, prefix, ownerExtra = '';
        const assigneeUid = t.assignee_user_id ? String(t.assignee_user_id) : '';
        const assigneeEmail = t.assignee_email ? String(t.assignee_email).toLowerCase() : '';
        let assigneeName = assigneeUid ? (staffNameMap[assigneeUid] || staffPkMap[assigneeUid] || '') : '';
        if (!assigneeName && assigneeEmail) assigneeName = staffEmailMap[assigneeEmail] || '';

        if ((assigneeUid || assigneeEmail) && assigneeName) {
          prefix = '指派顾问：'; color = 'var(--purple)'; label = assigneeName;
          if (activeName && activeName !== label) {
            const refPrefix = activeSource === 'recent' ? '接待' : '归属';
            ownerExtra = `<span style="font-size:10px;color:var(--text-4);margin-left:6px;">（原${refPrefix}：${esc(activeName)}）</span>`;
          }
        } else if (!rec) { label = '客户档案缺失'; color = 'var(--text-3)'; prefix = '负责顾问：'; }
        else if (activeId && activeName) {
          if (activeSource === 'recent') { prefix = '最近接待：'; color = 'var(--warn)'; }
          else { prefix = '归属顾问：'; color = 'var(--brand)'; }
          label = activeName;
          if (activeSource === 'recent' && ownerName && ownerName !== activeName) {
            ownerExtra = `<span style="font-size:10px;color:var(--text-4);margin-left:6px;">（归属：${esc(ownerName)}）</span>`;
          }
        } else if (activeId && !activeName) { label = '员工档案缺失'; color = 'var(--warn)'; prefix = '负责顾问：'; }
        else { label = '未分配'; color = 'var(--danger)'; prefix = '负责顾问：'; }
        ownerBadge = `<span style="font-size:10px;color:var(--text-2);white-space:nowrap;">${prefix}<span style="font-size:12px;color:${color};font-weight:600;">${esc(label)}</span>${ownerExtra}</span>`;
      }

      const profileCustId = rec ? rec.id : t.customer_id;
      const assignBtn = !salesView
        ? (sopIsUnassigned(t)
            ? `<button class="btn-sop-primary" style="background:var(--purple);" onclick="openAssignSopTask(${t.id})">🎯 指派给销售</button>`
            : `<button class="btn-sop-ghost" style="border-color:var(--purple);color:var(--purple);" onclick="openAssignSopTask(${t.id})">🔄 改派</button>`)
        : '';
      // 销售看到「别人名下客户」的任务时说明白：这是代跟进，跟进记录记你名下，归属不变
      const actingHint = (salesView && ownerId && String(ownerId) !== meUid)
        ? `<div style="font-size:10px;color:var(--text-4);margin-top:2px;line-height:1.4;">代跟进：归属 ${esc(lookupStaffName(ownerId) || '其他顾问')}，本次跟进与接待记录记在你名下，客户归属不变</div>`
        : '';

      const _overdueH = (t.status === '待完成') ? _sopOverdueHours(t) : 0;
      // 与异常监控同一口径：超 1 天（24h）标红，超 3 天（72h）升级为重点
      const _isKeyOverdue = _overdueH >= 72;
      // 急度角标取代原来的「⏰ 超时」：同一个信息只说一遍，并写清"为什么急"
      const _urg = sopUrgentBadge(t);
      const _overdueBadge = _urg.html;
      // 店长侧：这条还没落到在职销售手里（公海 / 挂在她自己名下 / 原顾问离职）
      const _unassigned = !salesView && sopIsUnassigned(t);
      const _hangDays = _overdueH >= 24 ? Math.floor(_overdueH / 24) : 0;
      const _isMine = String(t.assignee_user_id || '') === String(me.id || '');
      const _fuBadge = t._fuDate ? `<span class="sop-fu">✅ ${String(t._fuDate).slice(5)} 已跟进</span>` : '';
      const _todoBadge = _unassigned
        ? `<span class="sop-todo-badge${_isMine ? ' mine' : ''}">⚠️ 待派${_isMine ? '（在你名下）' : ''}${_hangDays ? ' · 已挂 ' + _hangDays + ' 天' : ''}</span>`
        : '';

      return `
        <div class="sop-card advanced ${sopUrgentCls(t)}" id="${pfx}sopTask-${t.id}" data-task-id="${t.id}" style="--task-color:${taskColor}">
          <div class="sop-head" style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;gap:12px;">
            <div class="sop-head-main" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:0;">
              ${getTaskBadge(t.task_name)}
              <span class="sop-meta" style="font-size:10px;color:var(--text-2);white-space:nowrap;">目标客户：<span class="sop-cust-link"${custIdForProfile ? ` onclick="event.stopPropagation();openProfile('${custIdForProfile}')" title="查看 360 画像"` : ''} style="${custIdForProfile ? '' : 'font-size:12px;color:var(--text);cursor:default;text-decoration:none;'}">${esc(custName)}</span></span>
              ${ownerBadge}
              ${_todoBadge}
              ${_fuBadge}
              ${actingHint}
            </div>
            <span class="sop-head-side" style="display:flex;align-items:center;gap:8px;white-space:nowrap;">${_overdueBadge}<span class="sop-created" style="font-size:9px;color:var(--text-4);">创建时间：${formatDate(t.created_at)}</span></span>
          </div>
          <div class="sop-script" id="${pfx}sopScript-${t.id}" data-task-id="${t.id}" style="background:var(--white);padding:14px 16px;border-radius:8px;font-size:13px;color:var(--text-8);line-height:1.7;margin-bottom:14px;border-left:4px solid ${taskColor};max-height:120px;overflow-y:auto;white-space:pre-wrap;word-break:break-all;box-shadow:0 1px 2px rgba(0,0,0,.04);">${esc(previewScript)}</div>
          <div class="sop-acts" style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
            <button class="btn-sop-ghost" onclick="${profileCustId ? "openProfile('${profileCustId}')" : "toast('这条任务没有关联客户档案','warning')"}">👤 查看画像</button>
            ${(rec && (rec.wechat_id || rec.wechat_remark || rec.phone)) ? `<a class="btn-sop-ghost" href="${wechatHref('wechat')}" onclick="return jumpWechatLink('wechat','${profileCustId}')" title="复制微信号/备注名并打开微信搜索" style="text-decoration:none;border-color:var(--wechat);color:var(--wechat);">💬 去微信找他</a>` : ''}
            <button class="btn-sop-ghost" style="border-color:var(--purple);color:var(--purple);" onclick="rewordSopScript(${t.id}, this)">✨ 换个说法</button>
            ${assignBtn}
            <button class="btn-sop-primary" data-task-id="${t.id}" data-script="${encodedScript}" onclick="markSopCompleteAndCopy(this)">📋 复制并完成</button>
          </div>
        </div>`;
    };


  return { cardOf, assigneeNameOf, isAssignedToOther };
}

async function renderSOPTasks() {
  const sopBox = document.getElementById('sopTaskList');
  if (!sopBox) return;
  sopBox.innerHTML = '<div class="empty-state"><div class="empty-text">加载任务中...</div></div>';
  await _sopLoadWarnHour();      // 急度口径（今天几点后算"该动手了"）全站统一

  try {
    let rawSopList = [];
    if (isSales()) {
      const meId = String(me.id);
      const myEmail = (me.email || '').trim();
      let q1 = _sopActiveOnly(db.from('sop_tasks').select('id, task_name, customer_id, customer_name, created_at, task_date, status, script_snippet, assignee_email, assignee_user_id').eq('status', '待完成'));
      const or1Parts = [`assignee_user_id.eq.${meId}`];
      if (myEmail) or1Parts.push(`assignee_email.eq."${myEmail}"`);
      q1 = q1.or(or1Parts.join(','));

      let q2 = _sopActiveOnly(db.from('sop_tasks').select('id, task_name, customer_id, customer_name, created_at, task_date, status, script_snippet, assignee_email, assignee_user_id').eq('status', '待完成'));

      const [res1, res2] = await Promise.all([ q1.order('task_date', { ascending: false }).limit(800), q2.order('task_date', { ascending: false }).limit(800) ]);
      if (res1.error) throw new Error(res1.error.message);
      if (res2.error) throw new Error(res2.error.message);

      const all = [...(res1.data || []), ...(res2.data || [])];
      const seen = new Set();
      rawSopList = all.filter(x => { if (seen.has(x.id)) return false; seen.add(x.id); return true; });
      rawSopList.sort((a, b) => new Date(b.task_date) - new Date(a.task_date));
    } else {
      const { data, error } = await _sopActiveOnly(db.from('sop_tasks').select('id, task_name, customer_id, customer_name, created_at, task_date, status, script_snippet, assignee_email, assignee_user_id').eq('status', '待完成')).order('task_date', { ascending: false }).limit(1500);
      if (error) throw new Error(error.message);
      rawSopList = data || [];
    }

    if (!rawSopList || rawSopList.length === 0) {
      sopBox.innerHTML = '<div class="empty-state"><div class="empty-text">暂无待办 SOP 任务</div></div>';
      return;
    }

    const custIdArr = [...new Set(rawSopList.map(i => i.customer_id).filter(Boolean))];
    let custMap = {};
    if (custIdArr.length > 0) {
      const { data: custData, error: custErr } = await db.from('customers').select('id, name, owner_id, last_visit_staff_id').in('id', custIdArr);
      if (custErr) throw new Error(custErr.message);
      custData.forEach(c => { custMap[String(c.id)] = c; });
    }

    let rawData = rawSopList;
    if (isSales()) {
      const meId = String(me.id);
      rawData = rawSopList.filter(item => {
        const c = custMap[String(item.customer_id)];
        const matchAssign = (String(item.assignee_user_id) === meId) || (item.assignee_email && item.assignee_email.toLowerCase() === me.email?.toLowerCase());
        const matchCust = c && (String(c.owner_id) === meId || String(c.last_visit_staff_id) === meId);
        return matchAssign || matchCust;
      });
    }

    const staffNameMap = {}, staffPkMap = {}, staffEmailMap = {};
    if (!isSales()) {
      if (!_staffRows || !_staffRows.length) await loadStaffCache();
      let staffAll = (_staffRows && _staffRows.length > 0) ? _staffRows : [];
      if (!staffAll.length) { const r = await db.from(S.staff).select('id, user_id, full_name, email'); staffAll = r.data || []; }
      staffAll.forEach(s => {
        const uid = s.user_id || s[S.sUserId]; const fullName = s.full_name || s[S.sName];
        const pk = s.id; const em = s.email || s[S.sEmail];
        if (uid) staffNameMap[String(uid)] = fullName;
        if (pk != null) staffPkMap[String(pk)] = fullName;
        if (em) staffEmailMap[String(em).toLowerCase()] = fullName;
      });
    }

    function lookupStaffName(ownerId) {
      if (ownerId == null) return '';
      const k = String(ownerId);
      return staffNameMap[k] || staffPkMap[k] || '';
    }

    const lastVisitorMap = {};
    const cids = [...new Set(rawData.map(t => t.customer_id).filter(Boolean))];
    if (cids.length > 0) {
      try {
        const { data: fuAll } = await db.from(S.visit).select('customer_id, created_by').in('customer_id', cids).order('created_at', { ascending: false });
        (fuAll || []).forEach(f => { const k = String(f.customer_id); if (!lastVisitorMap[k]) lastVisitorMap[k] = f.created_by; });
      } catch (e) { console.warn('获取跟进记录失败', e); }
    }

    const sopNotice = isSales()
      ? `<div style="background:var(--warn-bg);border:1px solid #ffe082;border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:12px;color:var(--warn);line-height:1.6;">
           ⓘ 待办变多是正常的：之前查询漏了客户归属条件，属于你的任务没显示出来，现已修复。这些都是你名下或你接待过的客户。
         </div>`
      : '';

    const { cardOf, assigneeNameOf, isAssignedToOther } = makeSopCardBuilder({ custMap, lastVisitorMap, staffNameMap, staffPkMap, staffEmailMap, salesView: isSales() });

    // 店长：先算「待派」规模，再挂一条常驻提示条——她进这屏第一个决定就是该派谁
    let todoBar = '';
    let viewRows = rawData;
    if (!isSales()) {
      const un = rawData.filter(sopIsUnassigned);
      const unOver = un.filter(t => _sopOverdueHours(t) >= 24);
      const oldestH = un.reduce((m, t) => Math.max(m, _sopOverdueHours(t)), 0);
      todoBar = `<div class="sop-todo-bar">
        <span>⚠️ 待派 <b>${un.length}</b> 条</span>
        <span class="tbd-sub">其中逾期 ${unOver.length} 条${oldestH >= 24 ? ' · 最久挂了 ' + Math.floor(oldestH / 24) + ' 天' : ''} · 公海客户和挂在你名下的都算</span>
        <label><input type="checkbox" id="sopOnlyUnassigned" ${_sopOnlyUnassigned ? 'checked' : ''} onchange="sopToggleOnlyUnassigned(this.checked)" style="width:15px;height:15px;"> 只看待派</label>
      </div>`;
      if (_sopOnlyUnassigned) viewRows = un;
    }

    // 分桶：先按急度排（店长视角待派永远在最前），再落到"什么时候到期"的桶里
    const groups = bucketByDue(viewRows, t => t.task_date, {
      cmp: (a, b) => {
        if (!isSales()) {
          const ua = sopIsUnassigned(a) ? 0 : 1, ub = sopIsUnassigned(b) ? 0 : 1;
          if (ua !== ub) return ua - ub;
        }
        return sopUrgentCmp(a, b);
      }
    });

    // 店长 / 超管：底部留着「积压合计」，谁手上堆得多一眼看出来（含已派出还没做的）
    let loadBar = '';
    if (!isSales()) {
      const loadMap = {};
      rawData.forEach(t => { const n = assigneeNameOf(t) || '未分配'; loadMap[n] = (loadMap[n] || 0) + 1; });
      const loadText = Object.entries(loadMap).sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([n, c]) => `${esc(n)} ${c}`).join(' · ');
      if (loadText) loadBar = `<div class="sop-loadbar" style="font-size:11px;color:var(--text-2);margin:12px 0 0 2px;padding:6px 10px;background:#f8fafc;border:1px solid #eef1f5;border-radius:8px;">👥 积压合计（共 ${rawData.length} 条）：${loadText}</div>`;
    }

    if (!viewRows.length) {
      sopBox.innerHTML = sopNotice + todoBar
        + `<div class="empty-state"><div class="empty-text">${_sopOnlyUnassigned ? '没有待派的任务，都派出去了' : '当前没有待完成的 SOP 任务'}</div></div>`;
    } else {
      sopBox.innerHTML = sopNotice + todoBar + '<div id="sopBucketHost"></div>';
      bkRender('cockpitSop', sopBox.querySelector('#sopBucketHost'), groups, cardOf, {});
      if (loadBar) sopBox.insertAdjacentHTML('beforeend', loadBar);
    }
    delete _pagedState.sopTodo;
    delete _pagedState.sopAssigned;
  } catch (err) {
    console.error('SOP 模块异常:', err);
    // 迁移还没跑（expired_at 列不存在）时，自动去掉该过滤再试一次
    if (_sopExpiredColOk && /expired_at/i.test(err.message || '')) {
      _sopExpiredColOk = false;
      return renderSOPTasks();
    }
    sopBox.innerHTML = `<div class="empty-state"><div class="empty-text">SOP 模块加载失败：${esc(err.message)}</div></div>`;
  }
}

/* ---------- 异常监控 → 驾驶舱里具体那一条 SOP 任务 ----------
   原来只有一个「去驾驶舱处理」，点了只是 switchPage('cockpit')，
   落地在一屏待办的最上面，还是得自己往下翻找。
   现在按 id 定位到卡片、滚到中间、红框闪一下。
   任务可能已经完成/被清掉（14 天自动清理），找不到就明说，别假装跳成功了。 */
function goToSopTask(taskId) {
  const id = String(taskId || '');
  if (!id || id === 'undefined' || id === 'null') return;
  window._sopFocusId = id;
  if (typeof switchPage === 'function') switchPage('cockpit');
  _focusSopCard(id, 0);
}

function _focusSopCard(taskId, tries) {
  const find = () => document.getElementById('sopTask-' + taskId);
  // 卡片可能在「已指派给销售」的折叠区里，也可能还没被「查看更多」放出来
  // 卡片可能在某个折叠着的分组里（每组只露 3 条），先把分组摊开再找
  if (!find() && typeof bkOpenAll === 'function') bkOpenAll('cockpitSop');
  // 老的分页容器已并入分桶，这里保留兜底
  if (!find()) revealPagedItem('sopTodo', find);
  if (!find()) revealPagedItem('sopAssigned', find);
  const el = find();
  if (el) {
    // 卡片可能在「已指派给销售」的折叠区里，先展开再滚，否则滚到一个收起的框上等于没跳
    const det = el.closest('details');
    if (det && !det.open) {
      det.open = true;
      setTimeout(() => _focusSopCard(taskId, tries), 80);
      return;
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const oldShadow = el.style.boxShadow;
    el.style.transition = 'box-shadow .25s';
    el.style.boxShadow = '0 0 0 3px var(--danger), 0 10px 26px rgba(220,38,38,.18)';
    setTimeout(() => { el.style.boxShadow = oldShadow; el.style.transition = ''; }, 2600);
    window._sopFocusId = null;
    return;
  }
  if (tries >= 14) {   // 约 3.5 秒还没出现
    if (typeof toast === 'function') toast('这条任务已不在待办里（可能已完成，或被超期自动清理了）', 'warn');
    window._sopFocusId = null;
    return;
  }
  setTimeout(() => _focusSopCard(taskId, tries + 1), 250);
}

/* ===== 异常监控两块 KPI（2026-12-19）=====
   A 没人管：店长忘了派，销售那边根本看不到 → 该她去派
   B 派了没人做：已经派给销售，超时不短 → 该她催人或换人 */
function _warnKpiHtml(ab){
  const A = (ab && ab.A) || [], B = (ab && ab.B) || [];
  const oldest = arr => arr.reduce((m, w) => Math.max(m, Number(w._hours || 0)), 0);
  const overCnt = arr => arr.filter(w => Number(w._hours || 0) >= 24).length;
  const byPerson = {};
  B.forEach(w => { const n = w._assigneeName || '未命名顾问'; byPerson[n] = (byPerson[n] || 0) + 1; });
  const who = Object.entries(byPerson).sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([n, c]) => `<span>${esc(n)} ${c} 条</span>`).join('');
  const f = window._warnAbFilter;
  return `<div class="ab-card a ${f === 'A' ? 'on' : ''}" onclick="warnAbFilter('A')">
    <div class="ab-num">${A.length}</div>
    <div class="ab-main">
      <div class="ab-label">🚩 没人管<span>店长没派，销售那边也看不到</span></div>
      <div class="ab-sub">逾期 ${overCnt(A)} 条${oldest(A) ? ' · 最久 ' + Math.floor(oldest(A) / 24) + ' 天' : ''}</div>
    </div>
  </div>
  <div class="ab-card b ${f === 'B' ? 'on' : ''}" onclick="warnAbFilter('B')">
    <div class="ab-num">${B.length}</div>
    <div class="ab-main">
      <div class="ab-label">🚨 派了没人做<span>已指派销售，超时还没完成</span></div>
      <div class="ab-sub">逾期 ${overCnt(B)} 条${oldest(B) ? ' · 最久 ' + Math.floor(oldest(B) / 24) + ' 天' : ''}</div>
    </div>
  </div>
  ${who ? `<div class="ab-who">👥 欠得最多：${who}</div>` : ''}`;
}

function warnAbFilter(k){
  window._warnAbFilter = (window._warnAbFilter === k) ? null : k;
  const kpi = document.getElementById('warnKpi');
  if (kpi && window._warnAb) kpi.innerHTML = _warnKpiHtml(window._warnAb);
  paintWarnBuckets();
}

/** 按当前筛选重画桶（不重新查库，点一下就看得到） */
function paintWarnBuckets(){
  const host = document.getElementById('warnBucketHost');
  const cardOf = window._warnCardOf;
  if (!host || typeof cardOf !== 'function') return;
  const all = window._warnRowsAll || [];
  const f = window._warnAbFilter;
  const rows = f ? all.filter(w => w._isSopOverdue && w._ab === f) : all;
  if (!rows.length) {
    host.innerHTML = `<div class="empty-state"><div class="empty-text">${f === 'A' ? '没有人被漏掉，都派出去了' : (f === 'B' ? '暂没有派出去还没做的' : '暂无异常提醒')}</div></div>`;
    return;
  }
  const groups = bucketByKey(rows, w => {
    if (w._isSopOverdue) { const h = Number(w._hours || 0); return h >= 72 ? 'p2' : (h >= 24 ? 'p1' : 'p0'); }
    if (w._kind === 'birthday' || w._kind === 'anniversary') return (w._diff != null && w._diff <= 7) ? 'p0' : 'p3';
    return 'p3';
  }, [
    { key:'p0', icon:'🔥', label:'今天要动手', hint:'7 天内的生日纪念 + 24 小时内刚超时' },
    { key:'p1', icon:'⏰', label:'超时 1–3 天' },
    { key:'p2', icon:'🚨', label:'超时 3 天以上', hint:'拖最久的，先处理这些' },
    { key:'p3', icon:'🕗', label:'更远 · 沉睡客户' }
  ]);
  bkRender('warn', host, groups, cardOf, {});
}

async function renderWarnings(){
  // 今日寿星先渲染：它不依赖告警容器，哪怕预警模块整个挂了，寿星卡也得在
  renderBirthdayBoard();
  const warnBox = document.getElementById('sopWarningList');
  if(!warnBox) return;
  try {
    // 客户数据改为按本页告警涉及的 id 按需查询（见下方 custWMap），不再整表拉取
    await purgeOldWarnings(30);

    let list = [];
    const { data: warns } = await db.from('sop_warnings').select('*').neq('status','已处理').order('created_at',{ascending:false}).limit(500);
    if(warns) list = warns;

    // 超时告警分两级（2026-12-16）：
    //   超 1 天未处理 → 异常（进监控，店长看）
    //   超 3 天未处理 → 重点（置顶 + 深红，建议店长/超管直接介入）
    // 口径与卡片上的「⏰ 超时」完全一致：task_date 当天 23:59 为截止（_sopDueTs）。
    // 所以 task_date 是昨天的任务，今天 23:59 才算满 1 天，别在这里另算一套时间。
    // 当天到期几点提醒：从 system_settings.sop_warn_hour 读（默认 18 点），改配置不用改代码
    let _warnHour = 18;
    try {
      const { data: _wh } = await db.from('system_settings').select('value').eq('key', 'sop_warn_hour').maybeSingle();
      const _v = Number(_wh && _wh.value);
      if (Number.isFinite(_v) && _v >= 0 && _v <= 23) _warnHour = _v;
    } catch (e) { console.warn('读取 sop_warn_hour 失败，按 18 点处理：', e && e.message); }
    _sopWarnHourCache = _warnHour;   // 急度角标跟监控用同一个提醒点，别两套时间

    const _d1 = new Date(Date.now() - 1 * 86400000);
    const oneDayAgoStr = `${_d1.getFullYear()}-${String(_d1.getMonth()+1).padStart(2,'0')}-${String(_d1.getDate()).padStart(2,'0')}`;
    const _todayStr = todayLocal();
    let _ovRes = await _sopActiveOnly(db.from('sop_tasks')
      .select('id, task_name, customer_id, customer_name, created_at, task_date, assignee_email, assignee_user_id')
      .eq('status', '待完成').lte('task_date', _todayStr))
      .order('task_date', { ascending: true }).limit(400);
    if (_ovRes.error && _sopExpiredColOk && /expired_at/i.test(_ovRes.error.message || '')) {
      _sopExpiredColOk = false;   // 迁移没跑：降级重查，不影响其它监控项
      _ovRes = await db.from('sop_tasks')
        .select('id, task_name, customer_id, customer_name, created_at, task_date, assignee_email, assignee_user_id')
        .eq('status', '待完成').lte('task_date', _todayStr)
        .order('task_date', { ascending: true }).limit(400);
    }
    const overdueSops = _ovRes.data;

    if(overdueSops && overdueSops.length) {
      overdueSops.forEach(sop => {
        const _h = _sopOverdueHours(sop);
        if (_h < 1) return;                        // 还没到期不报
        // 当天到期、已过 sop_warn_hour（默认 18 点）还没完成 → 当天就进监控
        if (_h < 24 && new Date().getHours() < _warnHour) return;
        const _lv = _h >= 72 ? 2 : 1;              // 3 天 = 重点
        const _lvText = _lv === 2 ? '🔥 任务超 3 天未处理' : (_h >= 24 ? '⚠️ 任务超 1 天未处理' : '⏰ 今天到期还没完成');
        list.push({
          id: 'sop_' + sop.id,
          title: _lvText,
          warning_desc: `SOP任务【${sop.task_name}】已超 ${_sopOverdueText(_h)}未完成。客户：${sop.customer_name}`
            + (_lv === 2 ? '　→ 已超 3 天，建议店长/超管直接接手' : ''),
          status: '待处理', customer_id: sop.customer_id ?? null, assignee_email: sop.assignee_email, created_at: sop.created_at,
          _isSopOverdue: true, _level: _lv, _hours: _h,
          _sopTaskId: sop.id, _sopTaskName: sop.task_name, _sopCustName: sop.customer_name,
          _assigneeUid: sop.assignee_user_id || '',
          _taskDate: sop.task_date || '',
          // A = 还没落到在职销售手里（公海 / 挂店长名下 / 原顾问离职），B = 已派销售但一直没做
          _ab: sopIsUnassigned(sop) ? 'A' : 'B',
          _assigneeName: String(sop.assignee_email || '').split('@')[0] || ''   // 姓名表后面才建好，见下方回填
        });
      });
    }

    // 只取本页告警涉及的客户（8 个字段），客户列表页若已加载完整数据则直接复用
    const CUST_MINI = 'id,name,phone,owner_id,last_visit_staff_id,last_visit,birthday,anniversary';
    const _hasMini = (r) => !!r && 'name' in r && 'owner_id' in r && 'birthday' in r && 'last_visit' in r;
    const _reuse = !!( _custRows && _custRows.length && _hasMini(_custRows[0]) );

    const custWMap = {};
    let lastVisitWMap = window._lastVisitMap || {};

    if (_reuse) {
      (_custRows || []).forEach(r => { custWMap[String(r.id)] = r; });
    } else {
      const needIds = [...new Set(list.map(w => Number(w.customer_id)).filter(n => Number.isFinite(n) && n > 0))];
      if (needIds.length) {
        const { data: miniRows } = await db.from(S.cust).select(CUST_MINI).in('id', needIds);
        (miniRows || []).forEach(r => { custWMap[String(r.id)] = r; });
      }
    }

    if(isSales()){
      const meId = String(me.id);
      let myIdSet;
      if (_reuse) {
        myIdSet = new Set((_custRows || []).map(r => String(r.id)));
      } else {
        const { data: mine } = await db.from(S.cust).select('id')
          .or(`${S.cOwner}.eq.${meId},last_visit_staff_id.eq.${meId}`);
        myIdSet = new Set((mine || []).map(r => String(r.id)));
      }
      list = list.filter(w => {
        if(w._isSopOverdue && String(w.assignee_email) === String(me.email)) return true;
        if(String(w.assignee_user_id) === meId) return true;
        const cid = String(w.customer_id);
        if(myIdSet.has(cid)) return true;
        const rec = custWMap[cid];
        if(!rec) return false;
        if(String(rec.owner_id) === meId || String(rec.last_visit_staff_id) === meId) return true;
        if(!rec.last_visit_staff_id && String(lastVisitWMap[cid]) === meId) return true;
        return false;
      });
    }

    const wStaffNameMap = {};
    if(!isSales()){
      if(!_staffRows || !_staffRows.length) await loadStaffCache();
      (_staffRows||[]).forEach(s => { if(s[S.sUserId]) wStaffNameMap[String(s[S.sUserId])] = s[S.sName] || s.name || '-'; });
    // 上面那条超时任务的循环比姓名表早跑，这里按 user_id 回填一次人名（A/B 的"欠得最多"要靠它聚合）
    list.forEach(w => {
      if(w._isSopOverdue && w._assigneeUid){
        const nm = wStaffNameMap[String(w._assigneeUid)];
        if(nm) w._assigneeName = nm;
      }
    });
    }
    const getDaysSince = (d) => { if(!d) return 999; return Math.floor((Date.now() - new Date(d).getTime()) / 86400000); };

    list = list.map(w => {
      if (w._isSopOverdue) return { ...w, _score: w._level === 2 ? -30 : -20 };   // 重点置顶，其次异常，再是常规提醒
      const rec = custWMap[String(w.customer_id)] || null;
      const recent = rec ? rec.last_visit_staff_id : null;
      const owner = rec ? rec.owner_id : null;
      const fallback = !recent && rec ? lastVisitWMap[String(rec.id)] : null;
      const active = recent || owner || fallback || null;
      const kind = warnKind(w.title);
      let diff = null, days = null;
      if(kind === 'birthday') diff = daysToNextOccurrence(rec?.birthday);
      else if(kind === 'anniversary') diff = daysToNextOccurrence(rec?.anniversary);
      else if(kind === 'sleep') days = rec ? getDaysSince(rec[S.cLast]) : 999;
      let score = 90;
      if(kind === 'birthday') score = diff === 0 ? 0 : 20 + (diff ?? 99);
      else if(kind === 'anniversary') score = diff === 0 ? 10 : 30 + (diff ?? 99);
      else if(kind === 'sleep') score = 40 - Math.min(days ?? 365, 365);
      return { ...w, _rec: rec, _activeId: active, _kind: kind, _diff: diff, _days: days, _score: score };
    });

    // 排序（2026-12-17）：临近的生日/纪念日 → 超时越久越前 → 还早的重要日子 → 日常沉睡
    // 原来的 _score 把生日写成 20+天数，越远的生日分越高反而排后面，
    // 也没法表达「同样重要日子，离得近的在前」，改用显式档位。
    const _warnRank = w => {
      if (w._isSopOverdue) return 1;
      if (w._kind === 'birthday' || w._kind === 'anniversary') {
        return (w._diff != null && w._diff <= 7) ? 0 : 2;
      }
      return 3;
    };
    list.sort((a, b) => {
      const ra = _warnRank(a), rb = _warnRank(b);
      if (ra !== rb) return ra - rb;
      if (ra === 1) return (b._hours || 0) - (a._hours || 0);        // 超时越久越前
      if (ra === 0 || ra === 2) return (a._diff ?? 99) - (b._diff ?? 99);
      return (a._days ?? 999) - (b._days ?? 999);
    });

    const warnCardOf = w => {
        if (w._isSopOverdue) {
          const _isKey = w._level === 2;
          const _who = w._assigneeUid ? (wStaffNameMap[String(w._assigneeUid)] || '') : '';
          const _border = _isKey ? '2px solid #dc2626' : '1px solid #fca5a5';
          const _bg = _isKey ? '#fef2f2' : 'var(--white)';
          const _titleColor = _isKey ? '#b91c1c' : 'var(--danger)';
          const _custName = w._sopCustName || '';
          const _custId = w.customer_id || '';
          return `<div class="sop-card danger" style="border:${_border};background:${_bg};border-radius:12px;padding:16px;margin-bottom:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;">
              <div style="flex:1;min-width:0;">
                <div class="sop-name" style="color:${_titleColor};font-weight:bold;font-size:13px;margin-bottom:4px;">${_isKey ? '' : '🚨 '}${esc(w.title)}</div>
                ${_custName ? `<div style="font-size:10px;color:var(--text-3);margin-bottom:4px;">客户：<span class="sop-cust-link"${_custId ? ` onclick="event.stopPropagation();openProfile('${_custId}')" title="查看 360 画像"` : ''} style="${_custId ? '' : 'font-size:12px;color:var(--text);cursor:default;text-decoration:none;'}">${esc(_custName)}</span></div>` : ''}
                ${_who ? `<div style="font-size:10px;color:var(--text-3);">指派顾问：<span style="font-size:12px;color:var(--purple);font-weight:600;">${esc(_who)}</span></div>` : ''}
              </div>
              <span style="font-size:10px;font-weight:bold;padding:2px 8px;border-radius:10px;white-space:nowrap;background:${_isKey ? '#dc2626' : 'var(--danger-bg-2)'};color:${_isKey ? '#fff' : 'var(--danger)'};">${_isKey ? '重点' : '异常'}</span>
            </div>
            <div class="sop-desc" style="color:var(--text-2);font-size:13px;margin-bottom:10px;background:${_isKey ? '#fee2e2' : '#fef2f2'};padding:10px 12px;border-radius:8px;">${esc(w.warning_desc||'')}</div>
            <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
              ${w.customer_id ? `<button class="link-btn btn-small" onclick="openProfile('${w.customer_id}')">👤 查看画像</button>` : ''}
              <button class="link-btn danger btn-small" onclick="goToSopTask(${w._sopTaskId})">📍 定位这条任务</button>
            </div>
          </div>`;
        }
        const rec = w._rec;
        let snippet = '';
        if(w._kind === 'birthday') snippet = (typeof buildBlessingScript === 'function')
          ? buildBlessingScript(rec || {}, { days: w._diff, lastItem: w._lastItem })
          : (typeof BIRTHDAY_DAY_SCRIPT !== 'undefined' ? BIRTHDAY_DAY_SCRIPT : '');
        else if(w._kind === 'anniversary') snippet = typeof ANNIV_DAY_SCRIPT !== 'undefined' ? ANNIV_DAY_SCRIPT : '';
        else if(w._kind === 'sleep') snippet = typeof SLEEP_WAKE_SCRIPT !== 'undefined' ? SLEEP_WAKE_SCRIPT : '';

        const custName = rec ? rec[S.cName] : '';
        const previewScript = snippet ? `【${custName}】${snippet}` : '';
        const scriptB64 = previewScript ? btoa(unescape(encodeURIComponent(previewScript))) : '';
        // 生日/纪念日倒计时标签：今天 / 还有 N 天
        const _dayTag = (w._diff != null && (w._kind === 'birthday' || w._kind === 'anniversary'))
          ? (w._diff === 0
              ? '<span style="background:#dc2626;color:#fff;font-size:10px;font-weight:bold;padding:1px 7px;border-radius:10px;margin-left:6px;">今天</span>'
              : `<span style="background:#fff7ed;color:#b45309;border:1px solid #fde3bd;font-size:10px;font-weight:bold;padding:1px 7px;border-radius:10px;margin-left:6px;">还有 ${w._diff} 天</span>`)
          : '';

        return `<div class="sop-card danger" style="border:1px solid var(--line-3);background:var(--white);border-radius:12px;padding:16px;margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;">
             <div style="flex:1;min-width:0;">
               <div style="font-weight:bold;font-size:13px;">⚠️ ${esc(w.title)}${_dayTag}</div>
               ${custName ? `<div style="font-size:10px;color:var(--text-3);margin-top:2px;font-weight:normal;">客户：<span class="sop-cust-link"${w.customer_id ? ` onclick="event.stopPropagation();openProfile('${w.customer_id}')" title="查看 360 画像"` : ''} style="${w.customer_id ? '' : 'font-size:12px;color:var(--text);cursor:default;text-decoration:none;'}">${esc(custName)}</span></div>` : ''}
             </div>
             ${w.customer_id && rec ? `<button class="link-btn danger btn-small" onclick="openProfile(${w.customer_id})">查看画像</button>` : ''}
          </div>
          <div class="sop-desc" style="color:var(--text-2);font-size:13px;margin-bottom:10px;background:#fdf2f1;padding:10px 12px;border-radius:8px;">${esc(w.warning_desc||'')}</div>
          <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
            ${(rec && (rec.wechat_id || rec.wechat_remark || rec.phone)) ? `<a class="link-btn btn-small" href="${wechatHref('wechat')}" onclick="return jumpWechatLink('wechat','${w.customer_id}')" title="复制微信号/备注名并打开微信" style="text-decoration:none;color:var(--wechat);">💬 去微信</a>` : ''}
            ${previewScript ? `<button class="link-btn blue btn-small" data-script="${scriptB64}" onclick="copyWarningScript(this)">📋 复制话术</button>` : ''}
            ${!isSales() ? `<button class="btn-sop-ghost" style="border-color:var(--purple);color:var(--purple);" onclick="openAssignWarningTask(${w.id})">🎯 指派跟进</button>` : ''}
            <button class="link-btn green btn-small" onclick="markWarningDone(${w.id})">✓ 标记已处理</button>
          </div>
        </div>`;
    };

    /* ---------- 今日寿星横条已独立成一块（见 renderBirthdayBoard） ---------- */
    // 店长视角：把「没人管」和「派了没人做」两个数字单独拎出来，能点、能钻
    let ab = null;
    if (!isSales()) {
      const _isAbDue = w => (Number(w._hours || 0) >= 24)
        || (String(w._taskDate || '').slice(0, 10) === _todayStr && new Date().getHours() >= _warnHour);
      ab = {
        A: list.filter(w => w._isSopOverdue && w._ab === 'A' && _isAbDue(w)),
        B: list.filter(w => w._isSopOverdue && w._ab === 'B' && _isAbDue(w))
      };
    }
    window._warnRowsAll = list;
    window._warnAb = ab;
    window._warnCardOf = warnCardOf;
    if (window._warnAbFilter && !ab) window._warnAbFilter = null;

    if (list.length) {
      warnBox.innerHTML = (ab ? '<div id="warnKpi"></div>' : '') + '<div id="warnBucketHost"></div>';
      if (ab) warnBox.querySelector('#warnKpi').innerHTML = _warnKpiHtml(ab);
      paintWarnBuckets();
    } else {
      delete _pagedState.warn;
      warnBox.innerHTML = '<div class="empty-state"><div class="empty-text">暂无异常提醒</div></div>';
    }
  } catch(err) {
    warnBox.innerHTML = '<div class="empty-state"><div class="empty-text">监控模块暂不可用：'+esc(err.message)+'</div></div>';
  }
}

/** 分页拉全量（Supabase 单次默认最多返 1000 行，不翻页会漏人、
 *  而且 window._bdTotal 会被截成 1000，看着像「总共就 1000 个」）
 *  2026-12-19：销售顾问只看「归属自己」或「最近接待是自己」的寿星；
 *  店长 / 超管看全店，不加这层过滤。 */
async function _bdFetchAll(cols){
  const pageSize = 1000;
  const out = [];
  const adminAll = typeof isAdmin === 'function' && isAdmin();
  const myId = (typeof me !== 'undefined' && me && me.id) ? me.id : null;
  // both = 归属或最近接待都算；owner = 只认归属（万一 last_visit_staff_id 这一列没建）
  let scopeMode = (!adminAll && myId) ? 'both' : 'none';
  for(let from = 0; from < 20000; from += pageSize){
    let q = db.from(S.cust).select(cols).not('birthday', 'is', null);
    if(scopeMode === 'both') q = q.or(`owner_id.eq.${myId},last_visit_staff_id.eq.${myId}`);
    else if(scopeMode === 'owner') q = q.eq('owner_id', myId);
    const res = await q.order('id', { ascending: true }).range(from, from + pageSize - 1);
    if(res.error){
      if(scopeMode === 'both' && /last_visit_staff_id/i.test(res.error.message || '')){
        console.warn('寿星名单：last_visit_staff_id 不可用，改用「归属自己」过滤');
        scopeMode = 'owner';
        from -= pageSize;   // 退一页重来（for 的更新表达式会再加回去）
        continue;
      }
      return { data: out, error: res.error };
    }
    const rows = res.data || [];
    out.push(...rows);
    if(rows.length < pageSize) return { data: out, error: null };
  }
  return { data: out, error: null };
}

/** 取「今天 / 3 天内过生日」的客户（含缓存 5 分钟，避免每次刷新都查一遍）
 *  2026-12-18 加固：原来一次 select 了 wechat_remark / wechat_channel 两个新列，
 *  只要这一列还没建（迁移没跑）或者权限被挡，整条查询就报错 → 返回空数组 →
 *  寿星卡整块消失，而且一点提示都没有。现在先查全字段，失败自动退回基础字段，
 *  并把错误原因留在 window._bdBoardErr 里，界面上会明确写出来。 */
async function loadBirthdayBoard(){
  const now = Date.now();
  // 缓存按「谁在看」分开存：同一个浏览器换账号登录，不能把上一位的寿星名单端出来
  const scopeKey = (typeof isAdmin === 'function' && isAdmin())
    ? 'admin'
    : ('u:' + ((typeof me !== 'undefined' && me && me.id) || 'anon'));
  if (window._bdBoard && window._bdBoardKey === scopeKey && now - (window._bdBoardAt || 0) < 5 * 60000) return window._bdBoard;
  const FULL = 'id,name,phone,wechat_id,wechat_remark,wechat_channel,gender,birthday,owner_id,last_visit,rfm';
  const BASE = 'id,name,phone,gender,birthday,owner_id,last_visit,rfm';
  window._bdBoardErr = '';
  window._bdTotal = 0;
  try {
    let res = await _bdFetchAll(FULL);
    if (res.error) {
      // 常见原因：wechat_remark / wechat_channel 还没建（迁移未执行）、或字段权限被挡
      console.warn('寿星名单全字段查询失败，退回基础字段：', res.error.message);
      res = await _bdFetchAll(BASE);
    }
    if (res.error) {
      window._bdBoardErr = res.error.message || '未知错误';
      console.warn('寿星名单读取失败：', window._bdBoardErr);
      return [];
    }
    const data = res.data || [];
    window._bdTotal = data.length;
    const board = data
      .map(c => ({ c, diff: daysToNextOccurrence(c.birthday) }))
      .filter(x => x.diff != null && x.diff >= 0 && x.diff <= 3)
      .sort((a, b) => a.diff - b.diff);
    window._bdBoard = board;
    window._bdBoardAt = now;
    window._bdBoardKey = scopeKey;
    return board;
  } catch (e) {
    window._bdBoardErr = (e && e.message) || String(e);
    console.warn('寿星名单读取异常：', window._bdBoardErr);
    return [];
  }
}

/** 员工姓名反查（指派按钮上显示「已指派 · 王赛晓」用） */
function bdStaffName(uid){
  if(!uid) return '待认领';
  const s = (_staffRows || []).find(r => String(r[S.sUserId]) === String(uid));
  return s ? (s[S.sName] || '') : '';
}

/** 今天已经派出去的生日待办：customer_id → assignee_user_id（避免重复指派）
 *  2026-12-19 修正：原来只认「生日祝福：%」——那是手派任务的名字，
 *  SOP 引擎生成的是「生日当天祝福：…」，两边都没命中，于是卡片上
 *  只有刚手派过的那一个人变成「已指派」，其余（引擎已经派过人的）还显示「指派」。
 *  现在统一用「生日%」，和下面去重判断同一个口径。 */
async function loadBdAssigned(){
  window._bdAssigned = window._bdAssigned || {};
  try{
    // 2026-12-19 修正（老板提问：销售做完以后店长端变回「待指派」还是「已完成」）：
    // 原来只查 status='待完成'，销售一完成（或在画像里存了跟进记录被自动销卡），
    // 这条任务就查不到了，卡片原地退回「👤 指派」——看起来像根本没人派过，店长会重复派。
    // 现在把「已完成」也读出来，卡片显示 ✅ 已完成（不可再改派）。
    // task_date 限定在这批寿星的天数范围内，去年的已完成任务不会串到今年。
    const pad = n => String(n).padStart(2, '0');
    const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    const from = ymd(new Date(Date.now() - 3 * 86400000));
    const to   = ymd(new Date(Date.now() + 10 * 86400000));

    const { data, error } = await db.from('sop_tasks')
      .select('id, customer_id, task_name, assignee_user_id, status, task_date')
      .like('task_name', '生日%')
      .in('status', ['待完成', '已完成'])
      .gte('task_date', from).lte('task_date', to)
      .limit(800);
    if(error) throw error;

    const pend = {}, done = {};
    (data || []).forEach(t => {
      const k = String(t.customer_id);
      const rec = { id: t.id, uid: t.assignee_user_id || '', name: t.task_name || '', status: t.status };
      if (t.status === '待完成') pend[k] = rec;
      else if (!done[k]) done[k] = rec;
    });
    // 同一客户既有一条已完成、又有一条待派时，以「待完成」为准（说明又派了一次）
    Object.keys(done).forEach(k => { if (!pend[k]) pend[k] = done[k]; });

    const map = {}; 
    Object.keys(pend).forEach(k => { map[k] = pend[k].uid || '待认领'; });
    window._bdAssigned = map;
    window._bdAssignedTask = pend;
  }catch(e){
    console.warn('生日指派状态读取失败（不影响其它功能）：', e && e.message);
  }
}

/** 生日卡上的「指派」按钮：只对店长/超管显示，销售自己看不到
 *  2026-12-19：已指派的卡改成可点（改派），不然引擎按归属派完人之后，
 *  店长想换人完全没入口，只能干看着「已指派」。 */
function bdAssignBtn(cid, big){
  const rec = (window._bdAssignedTask || {})[String(cid)];
  const asg = (window._bdAssigned || {})[String(cid)];

  // 已完成：销售已经发过祝福（或跟进记录把这条 SOP 销掉了）。绿色实心，不可点，避免店长再派一次。
  if (rec && rec.status === '已完成') {
    const who = bdStaffName(rec.uid);
    const label = (who && who !== '待认领') ? '· ' + who : '';
    if (big) return `<span class="bd-act bd-done" title="这条生日任务已由${esc(label || '销售')}完成"><i>✅</i><em><span class="bd-done-full">已完成${esc(label)}</span><span class="bd-done-short">完成</span></em></span>`;
    return `<b class="bd-mini bd-done" title="生日任务已完成">✅</b>`;
  }

  if(asg){
    const who = bdStaffName(asg);
    const label = (who && who !== '待认领') ? '· ' + who : '';
    if(big) return `<span class="bd-act bd-assigned bd-done-click" onclick="event.stopPropagation();reassignBirthdayTask('${cid}')" title="已指派${label}，销售还没完成，点一下改派"><i>📤</i><em><span class="bd-done-full">已指派${esc(label)}</span><span class="bd-done-short">已指派</span></em></span>`;
    return `<b class="bd-mini bd-assigned bd-done-click" onclick="event.stopPropagation();reassignBirthdayTask('${cid}')" title="已指派${label}，销售还没完成，点一下改派">📤</b>`;
  }
  if(big) return `<span class="bd-act bd-assign" onclick="event.stopPropagation();assignBirthdayTask('${cid}')" title="指派给销售去发祝福"><i>👤</i><em>指派</em></span>`;
  return `<b class="bd-mini" onclick="event.stopPropagation();assignBirthdayTask('${cid}')" title="指派给销售去发祝福">👤</b>`;
}

/** 改派：把已经派出去的那条生日待办换个人（不新建任务，避免一人两条） */
async function reassignBirthdayTask(cid){
  if(typeof isAdmin === 'function' && !isAdmin()){ toast('只有店长/超管可以改派', 'warn'); return; }
  const t = (window._bdAssignedTask || {})[String(cid)];
  const rec = (window._bdRecMap || {})[String(cid)] || {};
  const nm = _bdCleanName(rec[S.cName] || rec.name);
  const curUid = t ? String(t.uid || '') : String((window._bdAssigned || {})[String(cid)] || '');
  if(!t || !t.id){
    // 本地没有任务 id（比如页面开着放了很久）→ 重新读一遍再让用户点
    await loadBdAssigned();
    renderBirthdayBoard();
    toast('刚刷新了指派状态，请再点一次', 'warn');
    return;
  }
  const info = await _bdAssignCandidates(rec);
  window._bdAssignCands = info.cands.map(x => x.uid);
  const opts = info.cands.map(x =>
    `<option value="${esc(x.uid)}" ${x.uid === curUid ? 'selected' : ''}>${esc(x.nm)}（${esc(x.tag)}）</option>`
  ).join('');
  const curName = bdStaffName(curUid) || '（已离职/档案缺失）';
  const noCand = info.cands.length ? '' :
    `<div style="font-size:12px;color:var(--danger);line-height:1.6;margin-top:6px;">系统里没有可用的在职销售顾问，暂时改派不了。</div>`;
  openModal(`🔄 改派生日祝福 · ${nm}`, `
    <div style="margin-bottom:12px;padding:12px;background:var(--bg);border-radius:8px;border-left:4px solid var(--purple);">
      <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">目标客户</span><span style="font-weight:600;">${esc(nm)}</span></div>
      <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">当前指派人</span><span style="font-weight:600;color:var(--success);">${esc(curName)}</span></div>
      <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-7);">任务</span><span style="font-weight:600;font-size:12px;text-align:right;max-width:60%;">${esc(t.name || '生日祝福')}</span></div>
      ${noCand}
      <div style="font-size:12px;color:var(--text-4);line-height:1.5;margin-top:8px;">改派只是把这条待办转给别人，不会新建第二条；话术和到期日都不变。</div>
    </div>
    <div class="fg"><label>改派给 *</label><select id="bdReassignTo">${opts || '<option value="">（没有可改派的人）</option>'}</select></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
      <button style="padding:9px 16px;border:1px solid var(--line);border-radius:8px;background:var(--white);color:var(--text-2);font-size:13px;cursor:pointer;" onclick="closeModal()">取消</button>
      <button class="btn-primary" style="padding:9px 16px;font-size:13px;" onclick="doReassignBirthdayTask('${cid}')">保存改派</button>
    </div>`);
}

async function doReassignBirthdayTask(cid){
  const t = (window._bdAssignedTask || {})[String(cid)];
  const sel = document.getElementById('bdReassignTo');
  const uid = sel ? sel.value : '';
  if(!uid){ toast('请先选择改派给谁', 'error'); return; }
  if(!t || !t.id){ toast('任务信息过期了，请关掉面板刷新后再试', 'error'); return; }
  if(uid === String(t.uid || '')){ closeModal(); toast('还是原来的负责人，没有改动'); return; }
  const cands = window._bdAssignCands || [];
  if(cands.length && !cands.includes(uid)){ toast('只能派给归属顾问或最近接待（公海除外）', 'error'); return; }
  const staffRow = (_staffRows || []).find(r => String(r[S.sUserId]) === String(uid)) || {};
  try{
    const { error } = await db.from('sop_tasks')
      .update({ assignee_user_id: uid, assignee_email: staffRow[S.sEmail] || null, updated_at: new Date().toISOString() })
      .eq('id', t.id);
    if(error) throw error;
    // 改派也要通知：新负责人知道自己接了这条，原负责人不再白等
    const rec = (window._bdRecMap || {})[String(cid)] || {};
    const nm = _bdCleanName(rec[S.cName] || rec.name) || '客户';
    const prevName = bdStaffName(t.uid) || '原负责人';
    const notified = await notifySopAssignee(staffRow,
      `【生日任务改派】客户：${nm} · 任务：${t.name || '生日祝福'}。这条任务从 ${prevName} 改派给你，麻烦今天联系并送上祝福，话术在「我的待办」里可直接复制。`);
    window._bdAssigned = window._bdAssigned || {};
    window._bdAssigned[String(cid)] = uid;
    if(window._bdAssignedTask && window._bdAssignedTask[String(cid)]) window._bdAssignedTask[String(cid)].uid = uid;
    closeModal();
    toast('已改派给 ' + (staffRow[S.sName] || '销售') + (notified ? '，并已发站内消息通知他' : ''), 'success');
    await loadBdAssigned();
    renderBirthdayBoard();
    if(typeof renderSOPTasks === 'function') renderSOPTasks().catch(()=>{});
  }catch(e){
    console.error('生日改派失败：', e);
    toast('改派失败：' + ((e && e.message) || '未知错误'), 'error');
  }
}

/**
 * 生日指派的候选人（与 SOP 指派同一套原则，2026-12-18）
 *   可派：客户的「归属顾问」+「最近接待人」
 *   不可派：其他销售（他既不是归属也不是接待，跟进记录写不进去，派了也是死任务）
 *   例外：公海客户（没有归属）→ 放开给所有在职销售顾问抢
 */
async function _bdAssignCandidates(cust){
  if(!_staffRows || !_staffRows.length) await loadStaffCache();
  if(!cust || !cust.id) return { ownerId:'', recentId:'', isPool:true, cands:[], ownerName:'未归属（公海）', recentName:'无记录' };
  let ownerId = '', recentId = '';
  try{
    const { data } = await db.from(S.cust).select('owner_id, last_visit_staff_id').eq('id', cust.id).maybeSingle();
    if(data){ ownerId = String(data.owner_id || ''); recentId = String(data.last_visit_staff_id || ''); }
  }catch(e){
    console.warn('读取归属/最近接待失败，退回客户档案里的归属：', e && e.message);
  }
  if(!ownerId) ownerId = String(cust[S.cOwner] || cust.owner_id || '');
  const isPool = !ownerId;
  let cands = [];
  if(isPool){
    cands = (_staffRows || [])
      .filter(s => s[S.sUserId] && s.is_active !== false && String(s[S.sRole] || '') === '销售顾问')
      .map(s => ({ uid: String(s[S.sUserId]), nm: s[S.sName] || '未知', tag: '销售顾问' }));
  }else{
    const uidSet = [ownerId];
    if(recentId && recentId !== ownerId) uidSet.push(recentId);
    cands = uidSet.map(uid => ({
      uid,
      nm: bdStaffName(uid) || '员工档案缺失',
      tag: uid === ownerId ? (uid === recentId ? '归属·最近接待' : '归属顾问') : '最近接待'
    }));
  }
  return {
    ownerId, recentId, isPool, cands,
    ownerName: isPool ? '未归属（公海）' : (bdStaffName(ownerId) || '员工档案缺失'),
    recentName: bdStaffName(recentId) || '无记录'
  };
}

/**
 * 生日卡「指派」弹窗（2026-12-18）
 * 店长看到今日寿星后，最顺手的动作是「让谁去发这句话」。
 * 指派会在该销售的「我的待办」里生成一条带话术的任务，他复制就能发微信。
 */
async function assignBirthdayTask(cid){
  if(typeof isAdmin === 'function' && !isAdmin()){ toast('只有店长/超管可以指派', 'warn'); return; }
  const rec = (window._bdRecMap || {})[String(cid)] || {};
  const d = (window._bdDiffMap || {})[String(cid)];
  const nm = _bdCleanName(rec[S.cName] || rec.name);
  const txt = (typeof buildBlessingScript === 'function')
    ? buildBlessingScript(rec, { days: d == null ? 0 : d, rfm: rec.rfm })
    : '生日快乐！';

  const info = await _bdAssignCandidates(rec);
  window._bdAssignCands = info.cands.map(x => x.uid);
  const ownerId = info.ownerId;
  const opts = info.cands.map(x =>
    `<option value="${esc(x.uid)}" ${x.uid === ownerId ? 'selected' : ''}>${esc(x.nm)}（${esc(x.tag)}）</option>`
  ).join('');
  const noCand = info.cands.length ? '' :
    `<div style="font-size:12px;color:var(--danger);line-height:1.6;margin-top:6px;">这位客户没有归属、也没有接待记录，且系统里没有可用的在职销售顾问，暂时派不出去。</div>`;
  const hint = (info.isPool
      ? `<div style="font-size:12px;color:var(--brand);line-height:1.6;margin-top:6px;">公海客户：没有归属人，任何在职销售都可以跟进，派给谁就由谁认领。</div>`
      : '')
    + ((info.ownerId && info.recentId && info.ownerId !== info.recentId)
      ? `<div style="font-size:12px;color:var(--warn);line-height:1.6;margin-top:6px;">⚠️ 归属和最近接待不是同一个人，默认派给归属人，可以改成最近接待。</div>` : '');
  const whenTxt = (d == null || d === 0) ? '今天生日' : `还有 ${d} 天生日`;

  openModal(`👤 指派生日祝福 · ${nm}`, `
    <div style="margin-bottom:12px;padding:12px;background:var(--bg);border-radius:8px;border-left:4px solid var(--purple);">
      <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">目标客户</span><span style="font-weight:600;">${esc(nm)}（${esc(whenTxt)}）</span></div>
      <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">归属顾问</span><span style="font-weight:600;color:var(--primary);">${esc(info.ownerName)}</span></div>
      <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-7);">最近接待</span><span style="font-weight:600;color:var(--purple);">${esc(info.recentName)}</span></div>
      ${hint}${noCand}
      <div style="font-size:12px;color:var(--text-4);line-height:1.5;margin-top:8px;">只能派给归属或最近接待（公海除外），其他销售没有跟进权限，派了也写不进跟进记录。</div>
    </div>
    <div class="fg"><label>指派给顾问 *</label><select id="bdAssignTo">${opts || '<option value="">（没有可指派的人）</option>'}</select></div>
    <div class="fg"><label>任务标题</label><input id="bdAssignTitle" value="${esc('生日祝福：' + nm)}"></div>
    <div class="fg"><label>话术（可以改，销售直接复制这条）</label>
      <textarea id="bdAssignScript" style="width:100%;height:130px;font-size:13px;line-height:1.7;">${esc(txt)}</textarea>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
      <button class="btn-primary" onclick="doAssignBirthdayTask('${cid}')">确认指派</button>
    </div>`);
}

/** 指派落库 */
/* 派活之后给对方发一条站内消息（顶部红点、消息中心都会亮，还能实时推到对方页面）。
   不然销售只有自己点开「我的待办」才知道头上多了一条任务，生日这种当天任务就漏了。 */
async function notifySopAssignee(staffRow, content){
  const email = staffRow && staffRow[S.sEmail];
  if(!email) return false;
  try{
    const { error } = await db.from(S.msg).insert({
      to_email: email,
      from_name: (me && me.name) || '店长',
      content,
      is_read: false
    });
    if(error){ console.warn('站内消息发送失败：', error.message); return false; }
    return true;
  }catch(e){
    console.warn('站内消息发送失败：', e && e.message);
    return false;
  }
}

async function doAssignBirthdayTask(cid){
  const sel = document.getElementById('bdAssignTo');
  const uid = sel ? sel.value : '';
  if(!uid){ toast('请先选择指派给谁', 'error'); return; }
  const cands = window._bdAssignCands || [];
  if(cands.length && !cands.includes(uid)){
    toast('只能派给归属顾问或最近接待（公海除外）', 'error'); return;
  }
  const titleEl = document.getElementById('bdAssignTitle');
  const scriptEl = document.getElementById('bdAssignScript');
  const rec = (window._bdRecMap || {})[String(cid)] || {};
  const nm = _bdCleanName(rec[S.cName] || rec.name);
  const taskName = (titleEl && titleEl.value.trim()) || ('生日祝福：' + nm);
  const script = scriptEl ? scriptEl.value.trim() : '';
  const staffRow = (_staffRows || []).find(r => String(r[S.sUserId]) === String(uid)) || {};
  try{
    const { data: dup, error: dupErr } = await db.from('sop_tasks')
      .select('id').eq('customer_id', cid).eq('status', '待完成')
      // 引擎生成的生日任务名是「生日当天祝福：…」，手派的是「生日祝福：…」，
      // 所以用「生日%」一起命中，避免同一客户重复派单
      .like('task_name', '生日%').limit(1);
    if(dupErr) throw dupErr;
    if(dup && dup.length){
      // 已经有待办了（多数是 SOP 引擎按归属顾问派的）：刷新一下状态，
      // 让这张卡立刻显示「已指派 · 谁」，别让人以为没派成功又去点一次。
      closeModal();
      await loadBdAssigned();
      renderBirthdayBoard();
      toast('这位客户已经有一条生日待办了（SOP 引擎派的也在内），不用重复指派', 'warn');
      return;
    }

    const { error } = await db.from('sop_tasks').insert({
      customer_id: cid,
      customer_name: rec[S.cName] || rec.name || '',
      task_name: taskName,
      assignee_user_id: uid,
      assignee_email: staffRow[S.sEmail] || null,
      script_snippet: script,
      status: '待完成',
      task_date: localDateStr(new Date())
    });
    if(error) throw error;
    // 站内消息：对方消息中心亮红点、打开的页面会实时收到
    const notified = await notifySopAssignee(staffRow,
      `【生日任务指派】客户：${nm} · 任务：${taskName}。今天是 TA 的生日，麻烦你联系并送上祝福。话术已备好，在「我的待办」里点「📋 复制并完成」，复制后可直接打开微信 / 企业微信发送。`);
    // 先就地记一笔：万一后面 loadBdAssigned 读不到（权限/网络），这张卡也别退回「指派」
    window._bdAssigned = window._bdAssigned || {};
    window._bdAssigned[String(cid)] = uid;
    closeModal();
    toast('已指派给 ' + (staffRow[S.sName] || '销售')
      + (notified ? '，对方「我的待办」+ 站内消息都会提醒他' : '，对方「我的待办」里会出现（他没留邮箱，站内消息没发出去）'),
      'success');
    await loadBdAssigned();
    renderBirthdayBoard();
    if(typeof renderSOPTasks === 'function') renderSOPTasks().catch(()=>{});
  }catch(e){
    console.error('生日指派失败：', e);
    toast('指派失败：' + ((e && e.message) || '未知错误'), 'error');
  }
}

/** 生日板块样式（只注入一次）
 *  2026-12-18：原来全用内联 style，手机上按钮把名字挤成三行、3 天内小卡一人占一行，
 *  电脑上卡片宽度又参差不齐。改成 class + 一套媒体查询，电脑三列、手机单列紧凑。 */
function _bdEnsureCss(){
  if(document.getElementById('bdBoardStyle')) return;
  const st = document.createElement('style');
  st.id = 'bdBoardStyle';
  st.textContent = `
  #birthdayBoardBox{margin-bottom:14px;}
  .bd-panel{border:1px solid #fecaca;border-radius:14px;padding:14px 16px;background:linear-gradient(135deg,#fff1f2 0%,#fff7ed 55%,#fffdf8 100%);box-shadow:0 3px 14px rgba(220,38,38,.09);}
  .bd-panel.is-soon{border-color:#fde68a;box-shadow:none;}
  .bd-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;}
  .bd-cake{font-size:22px;line-height:1;}
  .bd-count{font-size:17px;font-weight:800;color:#b91c1c;letter-spacing:.3px;white-space:nowrap;}
  .bd-panel.is-soon .bd-count{color:#b45309;}
  .bd-tip{font-size:11px;color:#9f1239;background:#fff;border:1px solid #fecaca;border-radius:999px;padding:2px 10px;}
  .bd-today{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:10px;}
  .bd-card{display:flex;align-items:center;gap:10px;background:#fff;border:1px solid #fecaca;border-radius:12px;padding:10px 12px;cursor:pointer;min-width:0;}
  .bd-ava{flex:0 0 38px;width:38px;height:38px;border-radius:50%;background:linear-gradient(135deg,#fb7185,#dc2626);color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;}
  .bd-main{flex:1 1 auto;min-width:0;}
  .bd-name{font-size:15px;font-weight:800;color:#b91c1c;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .bd-name-row{display:flex;align-items:center;gap:5px;min-width:0;}
  .bd-name-row .bd-name{min-width:0;}
  .bd-meta{font-size:11px;color:#9f1239;opacity:.8;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .bd-meta-short{display:none;}
  .bd-contact{font-size:12px;color:var(--text-2);margin-top:3px;display:flex;gap:8px;align-items:center;overflow:hidden;}
  .bd-contact>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;}
  .bd-contact .bd-ph{flex:0 0 auto;}
  .bd-contact .bd-wx{flex:1 1 auto;min-width:0;}
  .bd-tag{font-size:10px;border-radius:6px;padding:0 5px;background:#f3f4f6;color:#4b5563;white-space:nowrap;flex:0 0 auto;font-weight:600;}
  .bd-tag.is-work{background:#e8f0fe;color:#1a73e8;}
  .bd-tag.is-both{background:#ecfdf5;color:#047857;}
  .bd-acts{display:flex;flex-direction:column;gap:6px;flex:0 0 auto;}
  .bd-act{display:inline-flex;align-items:center;justify-content:center;gap:4px;font-size:11px;font-weight:700;border-radius:999px;padding:5px 10px;white-space:nowrap;cursor:pointer;line-height:1.2;}
  .bd-act i{font-style:normal;}
  .bd-copy{background:#dc2626;color:#fff;}
  .bd-assign{background:#fff;color:#b91c1c;border:1px solid #fecaca;}
  .bd-done{background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;cursor:default;}
  .bd-done-short{display:none;}
  .bd-soon{margin-top:12px;padding-top:10px;border-top:1px dashed #fecdd3;}
  .bd-soon-label{font-size:11px;color:var(--text-3);margin-bottom:8px;display:flex;align-items:center;gap:4px;}
  .bd-chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(178px,1fr));gap:8px;}
  .bd-chip{background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:6px 9px;cursor:pointer;min-width:0;}
  .bd-chip-l1{display:flex;align-items:center;gap:5px;min-width:0;font-size:12px;font-weight:700;color:#92400e;}
  .bd-chip-nm{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .bd-chip-day{font-size:10px;font-weight:700;color:#b45309;background:#fef3c7;border-radius:5px;padding:0 4px;line-height:15px;white-space:nowrap;flex:0 0 auto;margin-left:2px;}
  .bd-chip-act{margin-left:auto;display:flex;gap:4px;align-items:center;flex:0 0 auto;}
  .bd-mini{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:20px;padding:0 5px;border-radius:999px;background:#fff;border:1px solid #fde68a;font-size:11px;color:#b45309;cursor:pointer;font-weight:600;}
  .bd-mini.bd-done{background:#ecfdf5;border-color:#a7f3d0;color:#047857;}
  .bd-chip-l2{font-size:11px;color:#a16207;margin-top:3px;display:flex;gap:8px;align-items:center;overflow:hidden;}
  .bd-chip-l2>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;}
  .bd-chip-l2 .bd-ph{flex:1 1 auto;min-width:0;}
  .bd-chip-l2 .bd-wx{flex:1 1 auto;min-width:0;}
  .bd-chip-ch{font-style:normal;opacity:.85;font-weight:500;}
  .bd-more{font-size:11px;color:var(--text-4);margin-top:8px;}
  /* ---------- 悬停反馈（2026-12-19）：卡片、头像、电话/微信、按钮都要有回应 ---------- */
  .bd-card{transition:border-color .15s ease,box-shadow .15s ease,transform .15s ease;}
  .bd-card:hover{border-color:#fca5a5;box-shadow:0 4px 14px rgba(220,38,38,.16);transform:translateY(-1px);}
  .bd-card:active{transform:translateY(0);box-shadow:0 1px 4px rgba(220,38,38,.12);}
  .bd-ava{transition:box-shadow .15s ease,filter .15s ease;}
  .bd-card:hover .bd-ava{box-shadow:0 0 0 3px rgba(220,38,38,.18);}
  .bd-ph,.bd-wx{border-radius:6px;padding:0 3px;margin:0 -3px;transition:background .15s ease,color .15s ease;}
  .bd-ph:hover{background:#fee2e2;color:#b91c1c;}
  .bd-wx:hover{background:#e8f0fe;color:#1a73e8;}
  .bd-act{transition:filter .15s ease,background .15s ease,border-color .15s ease,transform .15s ease,box-shadow .15s ease;}
  .bd-copy:hover{filter:brightness(.92);transform:translateY(-1px);box-shadow:0 3px 10px rgba(220,38,38,.28);}
  .bd-copy:active{transform:translateY(0);box-shadow:none;}
  .bd-assign:hover{background:#fef2f2;border-color:#fca5a5;transform:translateY(-1px);}
  .bd-assign:active{transform:translateY(0);}
  .bd-done:not(.bd-done-click):hover{transform:none;box-shadow:none;}
  /* 已指派 = 可点改派 */
  .bd-assigned{background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;}
  .bd-mini.bd-assigned{background:#eff6ff;border-color:#bfdbfe;color:#1d4ed8;}
  .bd-done-click{cursor:pointer;}
  .bd-done-click:hover{background:#d7f5e3;border-color:#7fcfa4;transform:translateY(-1px);box-shadow:0 3px 10px rgba(4,120,87,.16);}
  .bd-assigned.bd-done-click:hover{background:#dbeafe;border-color:#93c5fd;box-shadow:0 3px 10px rgba(29,78,216,.16);}
  .bd-done-click:active{transform:translateY(0);box-shadow:none;}
  .bd-chip{transition:border-color .15s ease,box-shadow .15s ease,transform .15s ease;}
  .bd-chip:hover{border-color:#f59e0b;box-shadow:0 3px 10px rgba(180,83,9,.16);transform:translateY(-1px);}
  .bd-chip:active{transform:translateY(0);}
  .bd-chip:hover .bd-chip-nm{color:#b45309;}
  .bd-mini{transition:background .15s ease,border-color .15s ease,color .15s ease;}
  .bd-mini:hover{background:#fef3c7;border-color:#f59e0b;color:#92400e;}
  .bd-mini.bd-done:hover{background:#ecfdf5;border-color:#a7f3d0;color:#047857;}
  @media (hover:none){
    .bd-card:hover,.bd-chip:hover,.bd-copy:hover,.bd-assign:hover{transform:none;box-shadow:none;}
  }
  @media (max-width:640px){
    .bd-panel{padding:12px;border-radius:12px;}
    .bd-head{gap:6px;margin-bottom:10px;}
    .bd-cake{font-size:19px;}
    .bd-count{font-size:16px;}
    .bd-tip{display:none;}
    .bd-today{grid-template-columns:1fr;gap:8px;}
    .bd-card{padding:9px 10px;gap:9px;}
    .bd-ava{flex:0 0 34px;width:34px;height:34px;font-size:12px;}
    .bd-name{font-size:14px;}
    .bd-meta{font-size:10.5px;}
    .bd-meta-full{display:none;}
    .bd-meta-short{display:inline;}
    .bd-contact{font-size:12px;gap:6px;}
    .bd-contact .bd-tag{display:none;}
    /* 手机一行放不下「手机号 + 微信」时，先保手机号完整，微信收到 360 画像里看 */
    .bd-contact.has-ph .bd-wx{display:none;}
    .bd-acts{flex-direction:column;gap:5px;}
    .bd-act{padding:4px 8px;font-size:10.5px;}
    .bd-done-full{display:none;}
    .bd-done-short{display:inline;}
    .bd-chips{grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;}
    .bd-chip{padding:6px 7px;}
    .bd-chip-l1{font-size:12px;}
    .bd-chip-l2{gap:3px;margin-top:2px;}
    .bd-chip-act{gap:3px;}
    .bd-mini{min-width:20px;height:19px;padding:0 4px;font-size:10px;}
  }`;
  document.head.appendChild(st);
}

/** 姓名清洗：既处理「曾丽车曾丽车」这种重复录入，也处理占位的「未填写」 */
function _bdCleanName(n){
  let s = String(n || '').trim();
  if(!s || s === '未填写' || s === '无' || s === '-') return '（未填姓名）';
  if(s.length >= 4 && s.length % 2 === 0 && s.slice(0, s.length / 2) === s.slice(s.length / 2)) {
    s = s.slice(0, s.length / 2);
  }
  return s;
}

/**
 * 今日寿星独立板块（2026-12-18）
 * 原来是塞在「异常监控」里的一行小胶囊，生日不是异常、还容易被吓人的红卡片盖过去。
 * 现在独立成驾驶舱顶部一整块：今天的寿星大卡片，3 天内的排小胶囊，点一下复制祝福。
 */
async function renderBirthdayBoard(){
  _bdEnsureCss();
  // 容器可能因为 index.html 传的是旧包而不存在 → 自己补一个，别整块消失
  let box = document.getElementById('birthdayBoardBox');
  if(!box){
    const anchor = document.getElementById('dashTicketRow');
    const host = (anchor && anchor.parentNode) || document.getElementById('pageDashboard') || document.querySelector('.main-scroll');
    if(!host) return;
    box = document.createElement('div');
    box.id = 'birthdayBoardBox';
    if(anchor && anchor.parentNode) anchor.parentNode.insertBefore(box, anchor.nextSibling);
    else host.insertBefore(box, host.firstChild);
  }
  try {
    if(!_staffRows || !_staffRows.length) await loadStaffCache();
    const board = await loadBirthdayBoard();

    // 读不出来就明说，不要让卡片无声消失
    if(window._bdBoardErr){
      box.innerHTML = `<div onclick="window._bdBoardAt=0;renderBirthdayBoard()" style="cursor:pointer;border:1px solid #fde68a;background:#fffbeb;border-radius:12px;padding:10px 14px;margin-bottom:14px;font-size:12px;color:#92400e;">
        🎂 寿星名单读取失败：${esc(window._bdBoardErr)}　<b>点这里重试</b>
      </div>`;
      return;
    }

    window._bdRecMap = {}; window._bdDiffMap = {};
    board.forEach(x => { window._bdRecMap[String(x.c.id)] = x.c; window._bdDiffMap[String(x.c.id)] = x.diff; });
    // 店长/超管要看到「这条生日祝福派给谁了」，销售不需要这条查询
    if(typeof isAdmin === 'function' && isAdmin()) await loadBdAssigned();

    const today = board.filter(x => x.diff === 0);
    const soon  = board.filter(x => x.diff > 0);
    if(!today.length && !soon.length){
      // 不再整块隐藏：留一行说明，省得以为是坏了（有生日档案的客户数一并显示）
      const total = Number(window._bdTotal) || 0;
      box.innerHTML = `<div style="font-size:11px;color:var(--text-4);padding:4px 2px 10px;display:flex;gap:8px;align-items:center;">
        <span style="font-size:14px;">🎂</span>
        <span>今天和未来 3 天没有客户过生日（共 ${total} 位客户填了生日档案）</span>
        <span onclick="window._bdBoardAt=0;renderBirthdayBoard()" style="cursor:pointer;color:var(--brand);font-weight:600;">刷新</span>
      </div>`;
      return;
    }

    const ownerName = (c) => {
      const uid = c[S.cOwner] || c.owner_id;
      if(!uid) return '未归属';
      const s = (_staffRows || []).find(r => String(r[S.sUserId]) === String(uid));
      return s ? (s[S.sName] || '其他顾问') : '其他顾问';
    };
    const phoneTail = (c) => (c.phone && String(c.phone).length >= 4) ? String(c.phone).slice(-4) : '';
    // 今天的寿星：整张卡点进 360 画像；头像和右侧按钮才复制祝福
    const bigCard = (x) => {
      const cid = x.c.id;
      const nm = _bdCleanName(x.c[S.cName] || x.c.name);
      const initial = nm.replace(/[（(].*?[)）]/g, '').slice(-2) || '🎂';
      const ph = String(x.c.phone || '').trim();
      const wx = String(x.c[S.cWechat] || x.c.wechat_id || '').trim();
      const wxr = String(x.c.wechat_remark || '').trim();
      const ch = String(x.c.wechat_channel || '').trim();
      const chTag = ch ? `<span class="bd-tag ${ch.includes('企业') ? 'is-work' : (ch === '两个都加' ? 'is-both' : '')}">${esc(ch)}</span>` : '';
      const _g = String(x.c.gender || '');
      const _gc = _g.indexOf('女') >= 0 ? 'female' : (_g.indexOf('男') >= 0 ? 'male' : 'unknown');
      return `<div class="bd-card" onclick="openProfile('${cid}')" title="点卡片看 360 画像">
        <div class="bd-ava ${_gc}" onclick="event.stopPropagation();openProfile('${cid}')" title="点头像看 360 画像">${esc(initial)}</div>
        <div class="bd-main">
          <div class="bd-name-row">
            <span class="bd-name">${esc(nm)}</span>
            ${chTag}
          </div>
          <div class="bd-meta"><span class="bd-meta-full">归属 ${esc(ownerName(x.c))} · 今天就过生日</span><span class="bd-meta-short">${esc(ownerName(x.c))} · 今天生日</span></div>
          <div class="bd-contact${ph ? ' has-ph' : ''}">
            ${ph ? `<span class="bd-ph" onclick="event.stopPropagation();phoneTap('${jsAttr(ph)}')" title="${isMobileDevice() ? '点击拨号' : '点击复制手机号'}">📞 ${esc(ph)}</span>` : ''}
            ${(wxr || wx) ? `<span class="bd-wx" onclick="event.stopPropagation();copyText('${jsAttr(wx || wxr)}')" title="点击复制微信号，去微信搜他">💬 ${esc(wxr || wx)}</span>` : ''}
            ${!ph && !wxr && !wx ? '<span class="bd-ph" style="color:var(--text-4);font-weight:500;">未留联系方式</span>' : ''}
          </div>
        </div>
        <div class="bd-acts">
          <span class="bd-act bd-copy" onclick="event.stopPropagation();copyBirthdayWish('${cid}')" title="复制生日祝福话术"><i>📋</i><em>复制祝福</em></span>
          ${isAdmin() ? bdAssignBtn(cid, true) : ''}
        </div>
      </div>`;
    };

    // 3 天内的寿星：小卡（名字 + 电话/微信一行），点卡进画像，点 📋 才复制
    const chip = (x) => {
      const cid = x.c.id;
      const nm = _bdCleanName(x.c[S.cName] || x.c.name);
      const ph = String(x.c.phone || '').trim();
      const wx = String(x.c[S.cWechat] || x.c.wechat_id || '').trim();
      const wxr = String(x.c.wechat_remark || '').trim();
      const ch = String(x.c.wechat_channel || '').trim();
      const chShort = ch ? (ch.includes('企业') ? '企微' : ch === '两个都加' ? '双微' : '个人') : '';
      return `<div class="bd-chip" onclick="openProfile('${cid}')" title="${esc(nm)}（归属 ${esc(ownerName(x.c))}）· ${x.diff} 天后生日，点一下看画像">
        <div class="bd-chip-l1">
          <span class="bd-chip-nm">${esc(nm.replace('（未填姓名）', '未填'))}</span>
          <span class="bd-chip-day">${x.diff}天后</span>
          <span class="bd-chip-act">
            <b class="bd-mini" onclick="event.stopPropagation();copyBirthdayWish('${cid}')" title="复制生日祝福">📋</b>
            ${isAdmin() ? bdAssignBtn(cid, false) : ''}
          </span>
        </div>
        <div class="bd-chip-l2">
          ${ph ? `<span class="bd-ph" onclick="event.stopPropagation();phoneTap('${jsAttr(ph)}')" title="${isMobileDevice() ? '点击拨号' : '点击复制手机号'}">📞 ${esc(ph)}</span>` : ''}
          ${(wxr || wx) ? `<span class="bd-wx" onclick="event.stopPropagation();copyText('${jsAttr(wx || wxr)}')" title="点击复制微信号">💬 ${esc(wxr || wx)}${chShort ? `<em class="bd-chip-ch"> ${chShort}</em>` : ''}</span>` : ''}
          ${!ph && !wxr && !wx ? '<span class="bd-ph" style="color:#ca8a04;font-weight:500;">未留联系方式</span>' : ''}
        </div>
      </div>`;
    };
    const soonShown = soon.slice(0, 10);
    const soonMore = soon.length - soonShown.length;

    box.innerHTML = `
      <div class="bd-panel${today.length ? '' : ' is-soon'}">
        <div class="bd-head">
          <span class="bd-cake">🎂</span>
          <span class="bd-count">${today.length ? `今日寿星 ${today.length} 人` : `3 天内生日 ${soon.length} 人`}</span>
          <span class="bd-tip">${(typeof isAdmin === 'function' && isAdmin()) ? '点卡片或头像看 360 画像 · 点「复制祝福」发话术' : '只看归属你 / 最近接待是你的客户'}</span>
        </div>
        ${today.length ? `<div class="bd-today">${today.map(bigCard).join('')}</div>` : ''}
        ${soon.length ? `
          <div class="bd-soon">
            <div class="bd-soon-label">🗓️ 3 天内生日 · ${soon.length} 人</div>
            <div class="bd-chips">${soonShown.map(chip).join('')}</div>
            ${soonMore > 0 ? `<div class="bd-more">还有 ${soonMore} 人（这里只显示最近的 10 位）</div>` : ''}
          </div>` : ''}
      </div>`;
  } catch (e) {
    console.warn('今日寿星板块渲染失败：', e && e.message);
    box.innerHTML = `<div style="border:1px solid #fde68a;background:#fffbeb;border-radius:12px;padding:10px 14px;margin-bottom:14px;font-size:12px;color:#92400e;">
      🎂 寿星卡渲染出错：${esc((e && e.message) || String(e))}
    </div>`;
  }
}

/** 控制台排查用：bdDebug() 会打印寿星卡的原料和判定过程
 *  卡片不显示时，先在浏览器控制台跑这一句，就知道是「没数据」还是「查询失败」。 */
window.bdDebug = async function(){
  window._bdBoardAt = 0;
  const board = await loadBirthdayBoard();
  console.log('[寿星卡] 错误:', window._bdBoardErr || '无');
  console.log('[寿星卡] 有生日档案的客户数:', window._bdTotal || 0);
  console.log('[寿星卡] 今天/3 天内命中:', board.length, board.map(x => ({ id: x.c.id, name: x.c.name, birthday: x.c.birthday, 还有几天: x.diff })));
  return board;
};

/** 点「今日寿星」里的名字：一键复制这个客户的生日祝福
 *  2026-12-18 修正：原来调 copyText() 是异步的，成功了也不弹提示，
 *  看着就像「点了没反应」。现在改成同步复制（同一个手势里完成）+ 明确提示，
 *  复制失败就弹窗把话术摊开，手动也能复制。 */
function copyBirthdayWish(cid){
  const rec = (window._bdRecMap || {})[String(cid)] || {};
  const d = (window._bdDiffMap || {})[String(cid)];
  const txt = (typeof buildBlessingScript === 'function')
    ? buildBlessingScript(rec, { days: d == null ? 0 : d, rfm: rec.rfm || rec['RFM'] })
    : (typeof BIRTHDAY_DAY_SCRIPT !== 'undefined' ? BIRTHDAY_DAY_SCRIPT : '生日快乐！');
  const ok = (typeof copyTextSync === 'function') ? copyTextSync(txt) : false;
  if (ok) {
    toast('祝福已复制 ✅ 去微信粘贴发给 TA', 'success');
    return;
  }
  openModal('🎂 生日祝福', `
    <div class="fg"><textarea id="bdWishText" style="width:100%;height:150px;font-size:14px;line-height:1.7;">${esc(txt)}</textarea></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
      <button class="btn-primary" onclick="copyWishFromModal()">复制</button>
    </div>`);
}

/** 弹窗里的「复制」按钮（浏览器不给剪贴板权限时的手动兜底） */
function copyWishFromModal(){
  const t = document.getElementById('bdWishText');
  if(!t) return;
  t.focus(); t.select();
  try {
    const ok = document.execCommand('copy');
    toast(ok ? '已复制' : '请手动长按/右键选择复制', ok ? 'success' : 'warning');
  } catch(e) { toast('请手动长按/右键选择复制', 'warning'); }
}

async function markWarningDone(wid){  const {error}=await updateWithAudit('sop_warnings',{status:'已处理'},
    {handled_by:(me&&me.id)||null,handled_by_name:(me&&me.name)||'',handled_at:new Date().toISOString()},
    q=>q.eq('id',wid));
  if(error){toast('操作失败：'+error.message,'error');return;}
  toast('已标记处理');renderWarnings();
}

async function openAssignWarningTask(wid){
  if(!isAdmin()){toast('无权限指派','error');return;}
  if(!_staffRows||!_staffRows.length) await loadStaffCache();
  const {data:warn,error}=await db.from('sop_warnings').select('id,title,warning_desc,customer_id,assignee_user_id,assignee_email').eq('id',wid).maybeSingle();
  if(error||!warn){toast('告警不存在或已处理','error');return;}
  let custName='';
  if(warn.customer_id){
    const {data:cu}=await db.from(S.cust).select(S.cName).eq('id',warn.customer_id).maybeSingle();
    custName=cu?.[S.cName]||'';
  }
  const salesRows=(_staffRows||[]).filter(s=>s[S.sUserId] && (s[S.sRole]||'')==='销售顾问');
  const staffOpts=salesRows.map(s=>{
    const sel=(warn.assignee_user_id && String(warn.assignee_user_id)===String(s[S.sUserId])) || (!warn.assignee_user_id && warn.assignee_email===s[S.sEmail])?'selected':'';
    return `<option value="${s[S.sUserId]}" ${sel}>${esc(s[S.sName])}（销售顾问）</option>`;
  }).join('');
  openFormDrawer({title:'🎯 指派顾问处理告警', submitText:'确认指派并通知', accent:'#9334e6', onConfirm:()=>confirmAssignWarningTask(wid), body:`
  <div style="margin-bottom:14px;padding:12px;background:var(--bg);border-radius:8px;border-left:4px solid var(--purple);">
    <div style="font-weight:600;margin-bottom:6px;color:var(--text);">${esc(warn.title)}</div>
    ${custName?`<div style="display:flex;justify-content:space-between;margin-bottom:6px;font-size:13px;"><span style="color:var(--text-7);">目标客户</span><span>${esc(custName)}</span></div>`:''}
    ${warn.warning_desc?`<div style="font-size:12px;color:var(--text-2);line-height:1.5;margin-bottom:6px;">${esc(warn.warning_desc)}</div>`:''}
    <div style="font-size:12px;color:var(--purple);line-height:1.5;">指派后将通过站内消息通知该顾问尽快处理；客户归属顾问不变。</div>
  </div>
  <div class="fg"><label>指派给顾问 *</label><select id="warnAssignStaffSel">${staffOpts||'<option value="">暂无可用员工</option>'}</select></div>
  <div class="fg"><label>催办备注（随站内消息发送，可选）</label><input id="warnAssignRemark" placeholder="例如：请今日内联系客户并反馈进展"></div>`});
}

async function confirmAssignWarningTask(wid){
  if(!isAdmin()){toast('无权限操作','error');return;}
  const sel=document.getElementById('warnAssignStaffSel');
  const staffId=sel.value;
  if(!staffId){toast('请选择要指派的顾问','warning');return;}
  const staff=(_staffRows||[]).find(s=>String(s[S.sUserId])===String(staffId));
  if(!staff||!staff[S.sEmail]){toast('所选顾问缺少邮箱，无法发送站内通知','error');return;}
  const remark=(document.getElementById('warnAssignRemark')?.value||'').trim();
  const {data:warn}=await db.from('sop_warnings').select('title,customer_id').eq('id',wid).maybeSingle();
  if(!warn){toast('告警不存在或已处理','error');return;}
  let custName='', custPhone='';
  if(warn.customer_id){
    const {data:cu}=await db.from(S.cust).select(S.cName + ',phone').eq('id',warn.customer_id).maybeSingle();
    custName=(cu&&cu[S.cName])||'';
    custPhone=(cu&&cu.phone)||'';
  }
  const {error:upErr}=await db.from('sop_warnings').update({
    assignee_user_id:staff[S.sUserId], assignee_email:staff[S.sEmail], assigned_at:new Date().toISOString()
  }).eq('id',wid);
  if(upErr){toast('指派失败：'+upErr.message,'error');return;}
  const custPart = custName + (custPhone ? ' ' + custPhone : '');
  const marker=`【告警指派】${warn.title}${custPart?' · '+custPart:''}`;
  const content=remark ?`${marker}：由 ${me.name||'店长'} 指派你处理。催办备注：${remark}`:`${marker}：由 ${me.name||'店长'} 指派你处理，请尽快跟进客户并反馈进展。`;
  await db.from(S.msg).insert({to_email:staff[S.sEmail],from_name:me.name||'店长',content,is_read:false});
  toast(`已指派给 ${staff[S.sName]} 并发送站内通知`,'success');
  closeFormDrawer();
  loadCockpit();
}

/* ===== SOP「复制话术并完成」——唯一的逻辑实现 =====
   驾驶舱那边是「详情卡」（整张卡铺开给人细看），「我的待办」那边是「列表行」（一行一条扫）。
   两边长得不一样，但点下去该发生的事一模一样：
   复制话术 → sop_tasks 标记已完成 → 把微信/企微跳板给出来。
   所以逻辑只写这一份，外壳（大卡 / 行内）交给各自页面决定。 */
async function sopCopyAndComplete(taskId, plainText){
  let copied = false;
  if(plainText){
    copied = await copyText(plainText);
    if(!copied){
      const ok = await appConfirm('❌ 剪贴板访问失败，您未能复制到话术。\n是否仍要强制标记该任务为已完成？', { title:'复制失败', okText:'强制完成' });
      if(!ok) return { ok:false, copied:false };
    }
  }
  const { error } = await updateWithAudit('sop_tasks',
    { status:'已完成', updated_at: new Date().toISOString() },
    { completed_by:(me&&me.id)||null, completed_by_name:(me&&me.name)||'', completed_at:new Date().toISOString() },
    q => q.eq('id', taskId));
  if(error){ toast('标记失败：' + (error.message || '权限不足'), 'error'); return { ok:false, copied:false }; }
  _sopCache = null;
  window._sopJumpScript = plainText || '';
  try{ if(typeof refreshTodoBadge === 'function') refreshTodoBadge(); }catch(e){}
  return { ok:true, copied };
}

/** 完成一条后，把它从「我的待办」的数据里摘掉；rerender=true 顺便重载列表（角标、条数一起更新） */
function sopPruneTodoRow(taskId, rerender){
  try{
    if(typeof _sopAssignedRows === 'undefined' || !Array.isArray(_sopAssignedRows)) return;
    _sopAssignedRows = _sopAssignedRows.filter(r => String(r.id) !== String(taskId));
    if(rerender && typeof loadSopAssigned === 'function') loadSopAssigned();
  }catch(e){ /* 待办页没渲染过，忽略 */ }
}

/** 复制完给的三颗按钮：kind='detail' 用在驾驶舱详情卡，kind='list' 用在待办列表行 */
function sopJumpButtonsHtml(kind){
  if(kind === 'list'){
    return `<a class="sop-a-jump wx" href="${wechatHref('wechat')}" onclick="event.stopPropagation();return openAppLink('wechat')">💬 打开微信</a>
      <a class="sop-a-jump wxw" href="${wechatHref('wxwork')}" onclick="event.stopPropagation();return openAppLink('wxwork')">🏢 打开企业微信</a>
      <button class="sop-a-jump re" onclick="event.stopPropagation();sopReCopy()">📋 再复制一次</button>`;
  }
  return `<a href="${wechatHref('wechat')}" onclick="return openAppLink('wechat')" style="padding:10px 22px;border:none;border-radius:8px;background:var(--wechat);color:var(--white);font-size:14px;font-weight:600;cursor:pointer;display:inline-block;text-decoration:none;">💬 打开微信</a>
      <a href="${wechatHref('wxwork')}" onclick="return openAppLink('wxwork')" style="padding:10px 22px;border:none;border-radius:8px;background:var(--wxwork);color:var(--white);font-size:14px;font-weight:600;cursor:pointer;display:inline-block;text-decoration:none;">🏢 打开企业微信</a>
      <button onclick="sopReCopy()" style="padding:10px 22px;border:1px solid var(--line);border-radius:8px;background:var(--white);color:var(--text-2);font-size:14px;cursor:pointer;">📋 再复制一次</button>`;
}

async function markSopCompleteAndCopy(btn){
  try{
    const taskId = btn.getAttribute('data-task-id');
    let plainScript = '';
    try{ plainScript = decodeURIComponent(escape(atob(btn.getAttribute('data-script') || ''))); }catch(e){ plainScript = ''; }
    const r = await sopCopyAndComplete(taskId, plainScript);
    if(!r.ok) return;

    // 驾驶舱是详情卡：整张卡原地换成「已复制 + 跳板」，保留任务名和客户让人能对得上
    const card = btn.closest('.sop-card.advanced');
    if(card){
      card.style.borderLeftColor = '#1e8e3e';
      const actions = card.querySelector('.sop-actions, div[style*="justify-content:flex-end"]');
      const bar = actions || card;
      bar.innerHTML = `<div style="width:100%;text-align:center;padding:8px 0;">
    <div style="color:var(--success);font-size:13px;font-weight:600;margin-bottom:10px;">✅ 话术已复制！去微信/企微粘贴发送给客户</div>
    <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">${sopJumpButtonsHtml('detail')}</div>
  </div>`;
    }
    // 待办列表那边同一批任务要跟着消失
    sopPruneTodoRow(taskId, true);
  }catch(err){ toast('操作失败：'+err.message, 'error'); }
}

/* ================== SOP 待办：✨ 换个说法 ==================
   SOP 引擎批量生成任务时只能按模板/句式拼，难免带点"系统味"。
   销售点这一下，才按这位客户的真实档案把那一句重写成真人话。
   调用量 = 实际点开次数，不会像批量生成那样一次烧几百条额度。 */
async function rewordSopScript(taskId, btn){
  const _btnHtml = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '✨ 生成中...'; }
  try {
    const { data: task, error } = await db.from('sop_tasks')
      .select('id,customer_id,customer_name,task_name,script_snippet,task_date')
      .eq('id', taskId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!task) throw new Error('任务不存在或已完成');

    const payload = await _buildSopRewordPayload(task);
    const data = await callEdgeFn('ai_script_generator', {
      mode: 'sop_reword',
      customer: payload,
      sop: {
        task_name: task.task_name || '',
        task_date: task.task_date || '',
        current_draft: String(task.script_snippet || '').replace(/^【[^】]*】/, '').trim()
      }
    });
    if (data && data.error) throw new Error(data.error);
    const sc = (data && data.scripts) || {};
    if (!sc.steady && !sc.friendly && !sc.playful) throw new Error('没拿到可用话术，再试一次');
    openSopRewordModal(taskId, task.customer_name || '', sc, data || {});
  } catch (e) {
    toast('生成失败：' + e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = _btnHtml; }
  }
}

/* 组装这位客户的事实包：客户档案 + 最近成交 + 商品 + 最近跟进 */
async function _buildSopRewordPayload(task){
  const cid = task.customer_id;
  const _pad = n => String(n).padStart(2, '0');
  const now = new Date();
  const today = `${now.getFullYear()}-${_pad(now.getMonth() + 1)}-${_pad(now.getDate())}`;
  const _dd = v => {
    if (!v) return null;
    const t = new Date(String(v).slice(0, 10) + 'T00:00:00');
    if (isNaN(t.getTime())) return null;
    return Math.max(0, Math.round((new Date(today + 'T00:00:00').getTime() - t.getTime()) / 86400000));
  };
  const _sal = (name, gender) => {
    if (typeof _aiSalutation === 'function') return _aiSalutation(name, gender);
    const nm = String(name || '').replace(/\s+/g, '');
    if (!nm) return { friendly: '您', formal: '您' };
    const g = String(gender || '');
    const sfx = g.includes('女') ? '姐' : (g.includes('男') ? '哥' : '');
    const base = nm.length >= 3 ? nm.slice(1) : nm.slice(0, 1);
    return { friendly: sfx ? base + sfx : nm, formal: g.includes('女') ? nm.slice(0, 1) + '女士' : (g.includes('男') ? nm.slice(0, 1) + '先生' : nm) };
  };

  let c = null;
  if (cid) {
    const { data } = await db.from(S.cust).select('*').eq('id', cid).maybeSingle();
    c = data || null;
  }
  const cname = (c && c[S.cName]) || task.customer_name || '客户';
  const salu = _sal(cname, c && c.gender);

  // 最近 20 张已完成单
  let orders = [];
  if (cid) {
    const { data } = await db.from('orders')
      .select('id,order_date,total_amount')
      .eq('customer_id', cid).eq('status', '已完成')
      .or('is_deleted.is.null,is_deleted.eq.false')
      .order('order_date', { ascending: false }).limit(20);
    orders = data || [];
  }
  let items = [];
  if (orders.length) {
    const { data } = await db.from('order_items')
      .select('order_id,product_name,subtotal')
      .in('order_id', orders.map(o => o.id));
    items = data || [];
  }

  const lastOrder = orders[0] || null;
  const lastItems = lastOrder
    ? items.filter(x => String(x.order_id) === String(lastOrder.id))
        .sort((a, b) => (Number(b.subtotal) || 0) - (Number(a.subtotal) || 0))
        .map(x => x.product_name).filter(Boolean)
    : [];
  const cnt = {};
  items.forEach(x => { if (x && x.product_name) cnt[x.product_name] = (cnt[x.product_name] || 0) + 1; });
  const topItems = Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0]);
  const purchaseTotal = Number((c && c[S.cTotal]) || 0) || orders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
  const purchaseCount = Number((c && c.order_count) || orders.length || 0);

  // 最近 3 条跟进
  let fu = [];
  if (cid) {
    const { data } = await db.from(S.visit).select('*')
      .eq('customer_id', cid).order('created_at', { ascending: false }).limit(3);
    fu = data || [];
  }
  const recentFollowUps = fu.map(x => {
    const dt = String(x.visit_date || x.created_at || '').slice(0, 10);
    return { date: dt, type: x.type || '跟进', days: _dd(dt), note: String(x.content || x.demand || '').replace(/\s+/g, ' ').slice(0, 40) };
  });
  const lastFu = recentFollowUps[0] || null;

  const visitDate = String((c && c[S.cLast]) || '').slice(0, 10);
  let touchDate = lastFu ? lastFu.date : '', touchKind = lastFu ? (lastFu.type + '跟进') : '';
  if (visitDate && (!touchDate || visitDate > touchDate)) { touchDate = visitDate; touchKind = '到店'; }
  const touchDays = _dd(touchDate);

  const tags = (() => {
    try { return ((_custTagMap && _custTagMap[cid]) || []).map(t => t.name).join('、'); } catch (e) { return ''; }
  })();

  return {
    name: cname,
    gender: (c && c.gender) || '',
    age_band: (typeof _aiAgeBand === 'function') ? _aiAgeBand(c && c.birthday) : '',
    salutation: salu.friendly,
    formal_salutation: salu.formal,
    lifecycle: (c && c[S.cLC]) || '潜客',
    rfm: (c && c[S.cRFM]) || '普通',
    vip_level: purchaseTotal >= 50000 ? '黑金VIP' : (purchaseTotal >= 20000 ? '白金VIP' : (purchaseTotal > 0 ? '黄金VIP' : '未成交')),
    points: Number((c && c.current_points) || 0),
    has_purchase: purchaseCount > 0,
    purchase_count: purchaseCount,
    purchase_total: Math.round(purchaseTotal),
    last_purchase_date: lastOrder ? String(lastOrder.order_date || '').slice(0, 10) : '',
    last_purchase_amount: lastOrder ? Math.round(Number(lastOrder.total_amount) || 0) : 0,
    last_purchase_items: lastItems.slice(0, 2),
    top_items: topItems,
    recent_buy: lastItems.length ? lastItems.join('、') : '无',
    days_since_order: lastOrder ? _dd(String(lastOrder.order_date || '')) : null,
    last_touch: touchDate ? `${touchDate}（${touchKind}，${touchDays === 0 ? '今天' : touchDays + ' 天前'}）` : '无任何互动记录',
    last_follow_up: lastFu ? lastFu.date : '',
    last_follow_up_type: lastFu ? lastFu.type : '',
    last_follow_up_days: lastFu ? lastFu.days : null,
    follow_up_count: (fu || []).length,
    recent_follow_ups: recentFollowUps,
    tags,
    remark: (c && c.remark) || '',
    store_city: (window._storeInfo && window._storeInfo.city) || '温州',
    today
  };
}

function openSopRewordModal(taskId, custName, scripts, meta){
  const V = {
    steady: String(scripts.steady || '').trim(),
    friendly: String(scripts.friendly || '').trim(),
    playful: String(scripts.playful || '').trim()
  };
  // 三版写成一模一样就别摆三张卡骗人
  const seen = new Set();
  ['steady', 'friendly', 'playful'].forEach(k => {
    const n = V[k].replace(/\s+/g, '');
    if (!n || seen.has(n)) { V[k] = ''; return; }
    seen.add(n);
  });
  window._sopReword = { taskId, custName, variants: V };

  const LABEL = {
    steady: ['🧑‍💼 稳妥版', '正式有礼'],
    friendly: ['😊 熟络版', '像朋友'],
    playful: ['😄 轻俏版', '短、轻']
  };
  const keys = ['steady', 'friendly', 'playful'].filter(k => V[k]);
  const cards = keys.map(k => `
    <div style="border:1px solid var(--line-3);border-radius:10px;padding:12px;margin-bottom:10px;background:var(--white);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;">
        <span style="font-size:12px;font-weight:700;color:var(--brand);">${LABEL[k][0]}<span style="font-weight:400;color:var(--text-5);margin-left:6px;">${LABEL[k][1]}</span></span>
        <span style="font-size:10px;color:var(--text-4);white-space:nowrap;">${V[k].length} 字</span>
      </div>
      <div style="font-size:13px;line-height:1.75;color:var(--text-8);white-space:pre-wrap;">${esc(V[k])}</div>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;">
        <button class="btn-sop-primary" onclick="adoptSopScript(${taskId},'${k}')">✅ 用这版</button>
        <button class="btn-sop-ghost" onclick="copySopVariant('${k}')">📋 只复制</button>
      </div>
    </div>`).join('');

  const hook = meta && meta.main_hook ? `<div style="font-size:11px;color:var(--text-5);margin-bottom:8px;">由头：${esc(meta.main_hook)}</div>` : '';
  const avoid = (meta && meta.avoid && meta.avoid.length)
    ? `<div style="font-size:11px;color:#b45309;margin-bottom:10px;line-height:1.5;">🚫 别踩：${meta.avoid.map(a => esc(a)).join('；')}</div>` : '';

  openSearchModal('✨ 换个说法', `
    <div style="font-size:12px;color:var(--text-6);margin-bottom:10px;line-height:1.6;">按 ${esc(custName || '这位客户')} 的真实情况重写。<b>选一版用掉</b>，卡片上那句模板话术会被替换。</div>
    ${hook}${avoid}
    ${cards}
    <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap;">
      <button class="btn-sop-ghost" style="flex:1;" onclick="rewordSopScript(${taskId})">🔄 再来一版</button>
      <button class="btn-sop-ghost" style="flex:1;" onclick="closeSearchModal()">先不用</button>
    </div>
    <div style="font-size:11px;color:#8a8f98;margin-top:10px;line-height:1.6;text-align:center;background:var(--bg);padding:7px 10px;border-radius:6px;">
      发之前把称呼换成你平时叫的，提到的细节确认一遍。
    </div>
  `);
}

function copySopVariant(key){
  const ctx = window._sopReword || {};
  const t = (ctx.variants || {})[key] || '';
  if (!t) { toast('话术为空', 'warning'); return; }
  copyText(t);
}

async function adoptSopScript(taskId, key){
  const ctx = window._sopReword || {};
  const text = (ctx.variants || {})[key] || '';
  if (!text) { toast('话术为空', 'warning'); return; }
  const full = ctx.custName ? `【${ctx.custName}】${text}` : text;
  const { error } = await updateWithAudit('sop_tasks',
    { script_snippet: text, updated_at: new Date().toISOString() },
    null,
    q => q.eq('id', taskId));
  if (error) { toast('保存失败：' + error.message, 'error'); return; }

  // 卡片上的预览和「复制并完成」用的都是这份，两处一起换掉
  const box = document.getElementById('sopScript-' + taskId);
  if (box) box.textContent = full;
  const copyBtn = document.querySelector(`button[data-task-id="${taskId}"]`);
  if (copyBtn) copyBtn.setAttribute('data-script', btoa(unescape(encodeURIComponent(full))));

  closeSearchModal();
  toast('已换成这一版，卡片话术同步更新', 'success');
}

/* 按 user_id 取员工姓名 —— 给顶层函数用。
   注意：renderSOPTasks 内部也有个同名的 lookupStaffName 局部函数，作用域出不来，
   之前 openAssignSopTask 误用了它，点「指派」直接 ReferenceError、页面毫无反应。 */
function _biStaffNameOf(uid) {
  const k = String(uid || '');
  if (!k) return '';
  const row = (_staffRows || []).find(s => String(s[S.sUserId] || s.user_id || '') === k);
  if (!row) return '';
  return row[S.sName] || row.full_name || row.name || '';
}

async function openAssignSopTask(taskId){
  try {
  if(!isAdmin()){ toast('无权限指派', 'error'); return; }
  if(!_staffRows || !_staffRows.length) await loadStaffCache();
  const { data: task, error } = await db.from('sop_tasks').select('id,customer_id,customer_name,task_name,assignee_email,assignee_user_id').eq('id', taskId).maybeSingle();
  if(error || !task){ toast('任务不存在或已完成', 'error'); return; }
  // 归属 vs 最近接待：这条单该给谁，由店长/超管拍板，弹窗里把两个人都标出来
  let ownerId = '', recentId = '';
  if (task.customer_id) {
    const { data: cu } = await db.from(S.cust).select('owner_id, last_visit_staff_id').eq('id', task.customer_id).maybeSingle();
    if (cu) { ownerId = String(cu.owner_id || ''); recentId = String(cu.last_visit_staff_id || ''); }
  }
  // 可选人只有两位（公海除外）：客户归属人 + 最近接待人。
  // 为什么不再列全部销售：其他人既不是归属也不是接待，跟进记录写不进去（RLS 会挡），
  // 派给他等于派了个死任务。公海客户没有归属，才放开给所有在职销售抢。
  const uidSet = []
  if (ownerId) uidSet.push(ownerId);
  if (recentId && recentId !== ownerId) uidSet.push(recentId);
  const isPool = !ownerId && !!task.customer_id;
  let cands = []
  if (isPool) {
    cands = (_staffRows || [])
      .filter(s => s[S.sUserId] && s.is_active !== false && (s[S.sRole] || '') === '销售顾问')
      .map(s => ({ uid: String(s[S.sUserId]), nm: s[S.sName] || s.full_name || '未知', tag: '销售顾问' }));
  } else {
    cands = uidSet.map(uid => ({
      uid,
      nm: _biStaffNameOf(uid) || '员工档案缺失',
      tag: uid === ownerId
        ? (uid === recentId ? '归属·最近接待' : '归属顾问')
        : '最近接待'
    }));
  }
  const candUids = cands.map(x => x.uid);
  const curAssignee = task.assignee_user_id ? String(task.assignee_user_id) : '';
  // 默认选中：原指派如果本来就在候选里就保留，否则归到归属人（公海则第一个）
  const defUid = candUids.includes(curAssignee) ? curAssignee : (candUids[0] || '');
  const staffOpts = cands.map(x =>
    `<option value="${x.uid}" ${x.uid === defUid ? 'selected' : ''}>${esc(x.nm)}（${esc(x.tag)}）</option>`
  ).join('');
  const ownerName = _biStaffNameOf(ownerId) || (ownerId ? '员工档案缺失' : '未归属（公海）');
  const recentName = _biStaffNameOf(recentId) || '无记录';
  const staleHint = (!isPool && curAssignee && !candUids.includes(curAssignee))
    ? `<div style="font-size:12px;color:var(--danger);line-height:1.6;margin-top:6px;">⚠️ 这张单原来派给 ${esc(_biStaffNameOf(curAssignee) || '他人')}，但他既不是归属也不是最近接待，没有跟进权限。请改派给下面两位之一。</div>` : '';
  const diffHint = (isPool
    ? `<div style="font-size:12px;color:var(--brand);line-height:1.6;margin-top:6px;">公海客户：没有归属人，任何在职销售都可以跟进，派给谁就由谁认领。</div>`
    : '')
    + ((ownerId && recentId && ownerId !== recentId)
      ? `<div style="font-size:12px;color:var(--warn);line-height:1.6;margin-top:6px;">⚠️ 归属和最近接待不是同一个人，系统默认派给了归属人。请确认这张单由谁跟进。</div>` : '')
    + staleHint;
  openFormDrawer({ title:'🎯 指派顾问跟进', submitText:'确认指派并通知', accent:'#9334e6', onConfirm: () => confirmAssignSopTask(taskId), body: `
  <div style="margin-bottom:14px;padding:12px;background:var(--bg);border-radius:8px;border-left:4px solid var(--purple);">
    <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">SOP 任务</span><span style="font-weight:600;">${esc(task.task_name||'')}</span></div>
    <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">目标客户</span><span style="font-weight:600;">${esc(task.customer_name||'')}</span></div>
    <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">归属顾问</span><span style="font-weight:600;color:var(--primary);">${esc(ownerName)}</span></div>
    <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-7);">最近接待</span><span style="font-weight:600;color:var(--purple);">${esc(recentName)}</span></div>
    ${diffHint}
    <div style="font-size:12px;color:var(--purple);line-height:1.5;margin-top:8px;">指派后站内消息通知该顾问尽快跟进；客户归属顾问不变。</div>
  </div>
  <div class="fg"><label>指派给顾问 *</label><select id="assignStaffSel">${staffOpts||'<option value="">暂无可用员工</option>'}</select></div>
  <div class="fg"><label>催办备注（随站内消息发送，可选）</label><input id="assignRemark" placeholder="例如：请今日内联系客户并反馈进展"></div>` });
  } catch (e) {
    // 以前这里抛错会静默失败，看着就是「点了没反应」；现在至少把原因说出来
    console.error('[指派] 打开指派弹窗失败', e);
    toast('打开指派弹窗失败：' + (e && e.message ? e.message : e), 'error');
  }
}

async function confirmAssignSopTask(taskId){
  if(!isAdmin()){ toast('无权限操作', 'error'); return; }
  const sel = document.getElementById('assignStaffSel');
  const staffId = sel.value;
  if(!staffId){ toast('请选择要指派的顾问', 'warning'); return; }
  const staff = (_staffRows||[]).find(s => String(s[S.sUserId]) === String(staffId));
  if(!staff || !staff[S.sEmail]){ toast('所选顾问缺少邮箱，无法发送站内通知', 'error'); return; }
  const remark = (document.getElementById('assignRemark')?.value||'').trim();
  const { data: task } = await db.from('sop_tasks').select('customer_id,customer_name,task_name').eq('id', taskId).maybeSingle();
  if(!task){ toast('任务不存在或已完成', 'error'); return; }
  await db.from('sop_tasks').update({
    assignee_user_id: staff[S.sUserId], assignee_email: staff[S.sEmail], updated_at: new Date().toISOString()
  }).eq('id', taskId);
  // 站内消息里带上客户手机号：销售点开消息就能直接搜客户（否则只有姓名，重名/同姓很难找）
  let custPhone = '';
  if (task.customer_id) {
    const { data: cu } = await db.from(S.cust).select('phone').eq('id', task.customer_id).maybeSingle();
    custPhone = (cu && cu.phone) || '';
  }
  const custPart = (task.customer_name || '') + (custPhone ? ' ' + custPhone : '');
  const marker = `【指派跟进】${task.task_name||'SOP任务'}${custPart ? ' · ' + custPart : ''}`;
  const content = remark ? `${marker}：由 ${me.name||'店长'} 指派你负责跟进。催办备注：${remark}`:`${marker}：由 ${me.name||'店长'} 指派你负责跟进，请尽快联系客户并反馈进展。`;
  await db.from(S.msg).insert({ to_email: staff[S.sEmail], from_name: me.name||'店长', content, is_read: false });
  toast(`已指派给 ${staff[S.sName]} 并发送站内通知`, 'success');
  closeFormDrawer();
  loadCockpit();
}

// ================== 导购人效排行 ==================
const RANK_PERIODS=[ {key:'month',label:'本月'},{key:'last30',label:'近30天'},{key:'lastWeek',label:'上周'},{key:'thisWeek',label:'本周'},{key:'lastMonth',label:'上月'},{key:'all',label:'全部'} ];
let _rankPeriod='month';

function rankPeriodRange(key){
  const now=new Date();
  if(key==='all') return {start:null,end:null};
  const start=new Date(now),end=new Date(now);
  start.setHours(0,0,0,0);end.setHours(23,59,59,999);
  switch(key){
    case 'month': start.setDate(1);break;
    case 'last30': start.setTime(now.getTime()-30*86400000);start.setHours(0,0,0,0);break;
    case 'thisWeek':{ const day=(now.getDay()+6)%7; start.setTime(now.getTime()-day*86400000);start.setHours(0,0,0,0);break; }
    case 'lastWeek':{ const day=(now.getDay()+6)%7; const thisMon=new Date(now.getTime()-day*86400000);thisMon.setHours(0,0,0,0); start.setTime(thisMon.getTime()-7*86400000);start.setHours(0,0,0,0); end.setTime(start.getTime()+6*86400000);end.setHours(23,59,59,999);break; }
    case 'lastMonth': start.setFullYear(now.getFullYear(),now.getMonth()-1,1);start.setHours(0,0,0,0); end.setFullYear(now.getFullYear(),now.getMonth(),0);end.setHours(23,59,59,999);break;
    default: return {start:null,end:null};
  }
  return {start,end};
}

function renderRankPeriodTabs(){
  const tabsWrap = document.getElementById('rankPeriodTabs');
  if(!tabsWrap) return;
  let html = '';
  RANK_PERIODS.forEach(item=>{
    html += `<button class="rank-tab ${_rankPeriod === item.key ? 'active' : ''}" onclick="setRankPeriod('${item.key}')">${item.label}</button>`;
  })
  tabsWrap.innerHTML = html;
}

// 只负责渲染，不负责取数（数据可能来自驾驶舱聚合接口，也可能来自 rank_board）
function renderRankList(list){
  const box=document.getElementById('rankList');
  const tabs=document.getElementById('rankPeriodTabs');
  if(!box || !tabs) return;
  renderRankPeriodTabs();

  const isSuper = isAdmin() || isFinance();
  const panelTitle = isSuper ? '🏆 导购人效排行' : '📊 我的业绩概览';

  let titleEl = document.getElementById('rankTitle');
  if (!titleEl) {
    const div = document.createElement('div');
    div.id = 'rankTitle';
    div.style.cssText = 'font-size:15px;font-weight:600;color:#202124;margin-bottom:10px;';
    div.textContent = panelTitle;
    tabs.parentElement.insertBefore(div, tabs);
  } else {
    titleEl.textContent = panelTitle;
  }

  const arr = Array.isArray(list) ? list : [];
  if(!arr.length){
    box.innerHTML='<div style="padding:20px;text-align:center;color:var(--text-7);">所选周期暂无已完成订单<div style="font-size:12px;color:var(--text-4);margin-top:6px;">可切换到「近30天」或「全部」查看历史业绩</div></div>';
    return;
  }
  let html='';
  arr.forEach((item,i)=>{
    const pct = item.target ? Math.min(100, Math.round((item.sum/item.target)*100)) : 0;
    html+=`
      <div class="rank-item" style="display:flex;align-items:center;padding:10px 12px;border-bottom:1px solid var(--line-3);gap:10px;">
        <div class="rank-no ${i<3?'top':''}" style="width:24px;text-align:center;font-weight:bold;">${i+1}</div>
        <div style="flex:1;">
          <div>${esc(item.name)}</div>
          <div style="font-size:12px;color:var(--text-6);">成交${item.count}单${item.target?'｜目标达成'+pct+'%':''}</div>
        </div>
        <div style="font-weight:bold;">${fmtWan(item.sum)}</div>
      </div>`;
  })
  box.innerHTML=html;
}

async function renderRankBoard(){
  const box=document.getElementById('rankList');
  if(!box) return;
  box.innerHTML='<div style="padding:20px;text-align:center;color:var(--text-7);">加载排行...</div>';

  const {start,end}=rankPeriodRange(_rankPeriod);
  const paramStart = start ? localDateStr(start) : null;
  const paramEnd = end ? localDateStr(end) : null;
  try{
    let list = [];
    let ok = false;
    try{
      const res = await _callAppApi({ module:"bi", action:"rank_board", periodKey:_rankPeriod, start: paramStart, end: paramEnd });
      if(res && res.success){ list = res.list || []; ok = true; }
      else console.warn('rank_board 未返回成功：', res && res.msg);
    }catch(err){
      console.warn('rank_board 调用异常：', err && err.message);
    }

    // 接口没回数据时用本地订单按 staff_user_id 聚合兜底，口径与订单列表保持一致
    if(!ok || !list.length) list = await buildRankFromOrders(start, end);
    renderRankList(list);
  }catch(e){
    console.error('rank err',e);
    box.innerHTML='<div style="padding:20px;text-align:center;color:#c00;">加载失败：'+esc(e.message)+'</div>';
  }
}

// 本地订单兜底排行：只统计「已完成」且未删除的订单，按导购聚合
async function buildRankFromOrders(start, end){
  if(!_staffRows || !_staffRows.length){ try{ await loadStaffCache(); }catch(e){ console.warn('[BI] 员工缓存加载失败，顾问姓名会显示成 ID', e); } }
  const nameMap = {};
  (_staffRows || []).forEach(s=>{
    const uid = s[S.sUserId] || s.user_id || s.id;
    if(uid) nameMap[String(uid)] = s[S.sName] || s.full_name || s.name || '';
  });

  const orders = await fetchValidOrders(null);
  const agg = new Map();
  (orders || []).forEach(o=>{
    const st = String(o.status || '').trim();
    if(st !== '已完成' && st !== 'completed') return;
    const t = orderTime(o);
    if(!t) return;
    if(start && t < start) return;
    if(end && t > end) return;
    const sid = String(o.staff_user_id || '');
    if(!sid) return;
    const cur = agg.get(sid) || { staff_user_id: sid, name: '', sum: 0, count: 0, target: 0 };
    cur.sum += Number(o.total_amount) || 0;
    cur.count += 1;
    agg.set(sid, cur);
  });

  return [...agg.values()]
    .map(x=>({ ...x, name: nameMap[x.staff_user_id] || '未命名导购' }))
    .sort((a,b)=>b.sum-a.sum);
}

function setRankPeriod(k){
  _rankPeriod=k;
  renderRankBoard();
  reloadMiniTrendByPeriod(_rankPeriod).then(()=>{ syncTrendHeightToRank(); });
}

async function reloadMiniTrendByPeriod(periodKey){
  const range = rankPeriodRange(periodKey);
  if(periodKey === 'all'){ await drawMiniTrend(0, null, null); }
  else{ const {start,end}=range; await drawMiniTrend(0, start, end); }
}

// 迷你趋势：空数据时隐藏 canvas，改显示一句说明（否则会留下一条贴底的粗蓝线）
function setTrendEmpty(msg){
  applyTrendScope();
  const el = document.getElementById('cTrendMini');
  if (el) el.style.display = 'none';
  const wrap = document.getElementById('cTrendWrap');
  if (!wrap) return;
  let tip = document.getElementById('cTrendEmpty');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'cTrendEmpty';
    tip.style.cssText = 'height:100%;display:flex;align-items:center;justify-content:center;color:#9aa0a6;font-size:13px;';
    wrap.appendChild(tip);
  }
  tip.textContent = msg;
  tip.style.display = 'flex';
}

// ===== 迷你趋势 =====
// 趋势图口径角标：销售顾问只看自己，管理岗看全店，避免误读
function applyTrendScope(){
  const el = document.getElementById('cTrendScope');
  if (!el) return;
  const personal = isSales();
  el.textContent = personal ? '仅本人' : '全店';
  el.style.background = personal ? '#fef7e0' : '#e8f0fe';
  el.style.color = personal ? '#e37400' : '#1a73e8';
}

// 只负责画，不负责取数（数据可能来自驾驶舱聚合接口）
function paintMiniTrend(list){
  // 图表库按需加载：还没就绪就先拉库，加载完再画一次
  if (!window.Chart) {
    ensureChartLib().then(() => paintMiniTrend(list)).catch(e => console.warn('图表库加载失败', e));
    return;
  }
  applyTrendScope();
  const el = document.getElementById('cTrendMini');
  if (!el) return;

  // 先销毁旧实例，避免叠影
  if (typeof _charts !== 'undefined' && _charts.mini) {
    try { _charts.mini.destroy(); } catch (e) {}
    _charts.mini = null;
  }
  if (typeof Chart !== 'undefined' && typeof Chart.getChart === 'function') {
    const inst = Chart.getChart(el);
    if (inst) { try { inst.destroy(); } catch (e) {} }
  }

  const arr = Array.isArray(list) ? list : [];
  const vals = arr.map(x => Number(x.total_amount) || 0);

  // 全 0 时画出来只是一条贴底的粗蓝线，看着像页面出了故障，改成一句说明
  if (!arr.length || !vals.some(v => v > 0)) {
    setTrendEmpty('所选时段暂无成交数据');
    return;
  }

  el.style.display = 'block';
  const emptyTip = document.getElementById('cTrendEmpty');
  if (emptyTip) emptyTip.style.display = 'none';

  requestAnimationFrame(() => {
    try {
      const labels = arr.map(x => { const d = new Date(x.stat_date); return (d.getMonth() + 1) + '/' + d.getDate(); });
      _charts.mini = new Chart(el, {
        type: 'line',
        data: {
          labels,
          datasets: [{
            label: '每日成交额(元)',
            data: vals,
            borderColor: '#1a73e8',
            backgroundColor: 'rgba(26,115,232,.08)',
            fill: true,
            tension: .4,
            spanGaps: true
          }]
        },
        options: {
          plugins: { legend: { display: false } },
          scales: { y: { beginAtZero: true } },
          maintainAspectRatio: false
        }
      });
    } catch (e) {
      console.warn('迷你趋势绘制失败', e?.message);
    }
  });
}

async function drawMiniTrend(retry = 0, filterStart=null, filterEnd=null) {
  const el = document.getElementById('cTrendMini');
  if (!el) return;

  // 图表库按需加载：等库就绪再画，避免 rAF 重试 8 次就先放弃了
  if (!window.Chart) {
    try { await ensureChartLib(); } catch (e) { console.warn('图表库加载失败', e); return; }
  }

  if (typeof Chart === 'undefined') {
    if (retry >= 8 || !el.offsetParent) return;
    await new Promise(resolve => requestAnimationFrame(resolve));
    return drawMiniTrend(retry + 1, filterStart, filterEnd);
  }

  try {
    const resp = await _callAppApi({
      module: "bi", action: "summary",
      start: filterStart ? localDateStr(filterStart) : null,
      end: filterEnd ? localDateStr(filterEnd) : null,
      owner_staff_id: null
    });
    if (!resp || !resp.success || !resp.data?.mini14) { setTrendEmpty('所选时段暂无成交数据'); return; }
    paintMiniTrend(resp.data.mini14);
  } catch (e) {
    console.warn('迷你趋势图请求失败', e?.message);
  }
}

const RANK_BASE_H = 200;
const TREND_RATIO = 1; 
const TREND_MIN_H = 172; 
function syncTrendHeightToRank(){
  requestAnimationFrame(()=>{
    const rankBox = document.getElementById('rankList');
    const trendWrap = document.getElementById('cTrendWrap');
    if(!rankBox || !trendWrap) return;
    const currentH = rankBox.clientHeight;
    let targetH = currentH > RANK_BASE_H ? Math.round(currentH * TREND_RATIO) : RANK_BASE_H;
    targetH = Math.max(TREND_MIN_H, targetH);
    trendWrap.style.height = targetH + 'px';
    const c = Chart.getChart('cTrendMini');
    if(c) c.resize();
  })
}

// ================== 2. BI ==================
async function loadBI(){
  if(!_staffRows || !_staffRows.length) await loadStaffCache();
  const staffSelect = document.getElementById('biStaff');
  if(!staffSelect) return;

  const isManagement = isAdmin() || isFinance();
  if(isManagement){
    staffSelect.style.display = 'inline-block';
    if(staffSelect.options.length <= 1) {
      staffSelect.innerHTML = '<option value="">全部顾问 (全店业绩)</option>';
      _staffRows.filter(s => s[S.sRole] === '销售顾问').forEach(s => {
        const opt = document.createElement('option'); opt.value = s.user_id; opt.textContent = s[S.sName]; staffSelect.appendChild(opt);
      });
    }
  } else { staffSelect.style.display = 'none'; }

  document.getElementById('biHint').textContent = isManagement ? '当前为管理/财务视角，可查看全店数据。' : '当前为个人视角，仅统计本人名下客户。';

  const range = +document.getElementById('biRange').value;
  const staffSel = staffSelect.value;

  const BI_CUST_FIELDS = 'id,name,phone,lifecycle,rfm,total_spend,last_visit,last_visit_staff_id,owner_id,source,referrer_customer_id,order_count,current_points,created_at';
  // Supabase 单次查询默认最多返回 1000 行。直接 select 会被悄悄截断，
  // 导致「客户总数」以及沉睡数、RFM/生命周期/渠道分布全部算在错误基数上，
  // 下钻时 ids 也只覆盖被截断的这一部分。这里按 id 升序分批拉全量。
  const _fetchAllCust = async () => {
    const PAGE = 1000;
    let all = [];
    for (let i = 0; i < 20; i++) {
      let q = db.from(S.cust).select(BI_CUST_FIELDS).eq('is_deleted', false);
      if(isSales()) q = q.eq(S.cOwner, me.id);
      else if(staffSel) q = q.eq(S.cOwner, staffSel);
      const { data, error } = await q.order('id', { ascending: true }).range(all.length, all.length + PAGE - 1);
      if (error) { console.warn('BI 客户分批拉取中断', error.message); break; }
      const batch = data || [];
      all = all.concat(batch);
      if (batch.length < PAGE) break;
    }
    return all;
  };
  const _RULES = (window.CONFIG && window.CONFIG.RULES) || {};
  const ACTIVE_DAYS = _RULES.ACTIVE_DAYS || 90;
  const FOLLOW_DAYS = _RULES.FOLLOW_DAYS || 180;
  const LOST_DAYS   = _RULES.LOST_DAYS   || 365;

  // 订单与客户画像两路并发：客户画像优先走聚合 RPC（一次往返、体积约 1/4），
  // RPC 还没部署时自动回退老的整表拉取，功能不受影响。
  const _ordersP = fetchValidOrders(staffSel || null, range > 0 ? range + 367 : 0);
  const _factsP = (async () => {
    // 5 分钟内、同一视角的画像结果直接复用：从订单页/客户页切回 BI 不必再算一遍两千多人。
    // 任何写操作都会走 invalidateOrderCache() 把这份缓存清掉，所以不会看到过期数字。
    const _fkey = [staffSel || 'all', ACTIVE_DAYS, FOLLOW_DAYS, LOST_DAYS].join('|');
    const _fc = window._biFactsCache;
    if (_fc && _fc.key === _fkey && (Date.now() - _fc.at) < 5 * 60 * 1000) return _fc.data;
    try {
      const { data, error } = await db.rpc('bi_customer_facts', {
        p_staff: staffSel || null,
        p_active_days: ACTIVE_DAYS,
        p_follow_days: FOLLOW_DAYS,
        p_lost_days: LOST_DAYS
      });
      if (error) { console.warn('bi_customer_facts 不可用，回退整表拉取：', error.message); return null; }
      if (data && Array.isArray(data.ids)) {
        window._biFactsCache = { key: _fkey, at: Date.now(), data };
        return data;
      }
      return null;
    } catch (e) { console.warn('bi_customer_facts 异常，回退整表拉取：', e && e.message); return null; }
  })();

  const facts = await _factsP;
  let rows, _actCodes = null, _rpcFollowFlags = null, _rpcRef = null;
  // 旧版函数没有 nm / ts / ow 列（BCG 散点、顾问对比下钻要用），缺了就当作不可用，回退整表拉取
  const _factsOk = !!(facts && facts.ids.length && Array.isArray(facts.nm) && Array.isArray(facts.ts) && Array.isArray(facts.ow));
  if (facts && facts.ids.length && !_factsOk) console.warn('bi_customer_facts 版本过旧（缺 nm/ts/ow 列），请重新执行 db/bi_customer_facts_20261215.sql');
  if (_factsOk) {
    // 列式数组还原成轻量行对象（只保留图表/下钻真正用到的字段）
    rows = facts.ids.map((id, i) => ({
      id,
      [S.cName]: (facts.nm || [])[i] || '',
      [S.cOwner]: (facts.ow || [])[i] || '',
      [S.cRFM]: (facts.rfm || [])[i] || '',
      [S.cLC]:  (facts.lc  || [])[i] || '',
      source:   (facts.src || [])[i] || '',
      order_count: Number((facts.oc || [])[i] || 0),
      [S.cTotal]:  Number((facts.ts || [])[i] || 0)
    }));
    _actCodes = facts.act || [];
    _rpcFollowFlags = facts.flw || [];
    _rpcRef = { ids: facts.ref_ids || [], cnt: Number(facts.ref_cnt || 0), sum: Number(facts.ref_sum || 0) };
    _biCustRows = rows;
  } else {
    rows = await _fetchAllCust(); _biCustRows = rows;
  }

  // 拉取本地订单数据作为图表和明细的兜底
  // 同比要往前 365 天，所以窗口至少得覆盖「本区间 + 365」，否则同比区间是空的
  _biOrders = await _ordersP;

  const now = new Date();
  const since = range ? new Date(Date.now() - range*86400000) : null;
  const periodOrders = _biOrders.filter(o => orderInRange(o, since, null));
  let sum = periodOrders.reduce((a,b) => a + (Number(b.total_amount)||0), 0);
  let count = periodOrders.length;
  let avg = count ? Math.round(sum/count) : 0;
  let prevOrders = [], yoyOrders = [];
  let prevStart = null, yStart = null, yEnd = null;
  if(range > 0){
    prevStart = new Date(since.getTime() - range*86400000);
    prevOrders = _biOrders.filter(o => orderInRange(o, prevStart, since));
    yStart = new Date(since.getTime() - 365*86400000);
    yEnd = new Date(now.getTime() - 365*86400000);
    yoyOrders = _biOrders.filter(o => orderInRange(o, yStart, yEnd));
  }
  let prevSum = prevOrders.reduce((a,b) => a + (Number(b.total_amount)||0), 0);
  let prevCount = prevOrders.length;
  let yoySum = yoyOrders.reduce((a,b) => a + (Number(b.total_amount)||0), 0);
  let yoyCount = yoyOrders.length;

  // RPC 接口口径
  const rpcCur = await fetchBiSummary(since, null, staffSel || null);
  if(rpcCur){ sum = Number(rpcCur.sum)||0; count = Number(rpcCur.count)||0; avg = count ? Math.round(Number(rpcCur.avg)||0) : 0; }
  if(range > 0){
    const rpcPrev = await fetchBiSummary(prevStart, since, staffSel || null);
    if(rpcPrev){ prevSum = Number(rpcPrev.sum)||0; prevCount = Number(rpcPrev.count)||0; }
    const rpcYoy = await fetchBiSummary(yStart, yEnd, staffSel || null);
    if(rpcYoy){ yoySum = Number(rpcYoy.sum)||0; yoyCount = Number(rpcYoy.count)||0; }
  }

  const prevAvg = prevCount ? prevSum/prevCount : null;
  document.getElementById('biK1').textContent = fmtWan(sum)+'万';
  document.getElementById('biK2').textContent = count;
  document.getElementById('biK3').textContent = avg ? fmt(avg) : '0';
  document.getElementById('biK4').textContent = rows.length;
  document.getElementById('biK1s').innerHTML = `环比 ${deltaHtml(sum,prevSum)}　同比 ${deltaHtml(sum,yoySum)}`;
  document.getElementById('biK2s').innerHTML = `环比 ${deltaHtml(count,prevCount)}　同比 ${deltaHtml(count,yoyCount)}`;
  document.getElementById('biK3s').innerHTML = `环比 ${deltaHtml(avg,prevAvg)}`;
  document.getElementById('biK4s').textContent = range ? '按归属统计客户' : '全部归属客户';

  const priorCustIds = new Set();
  const custOrderCount = {};
  _biOrders.forEach(o => {
    if(o.customer_id == null) return;
    const cid = String(o.customer_id);
    custOrderCount[cid] = (custOrderCount[cid]||0) + 1;
    if(since){ const t = orderTime(o); if(t && t < since) priorCustIds.add(cid); }
  });

  const newCust = new Set(), oldCust = new Set();
  let newSum = 0, newCount = 0, oldSum = 0, oldCount = 0;
  periodOrders.forEach(o => {
    const cid = String(o.customer_id); const amt = Number(o.total_amount)||0;
    const isOld = since ? priorCustIds.has(cid) : (custOrderCount[cid] >= 2);
    if(isOld){ oldSum += amt; oldCount++; oldCust.add(cid); }
    else { newSum += amt; newCount++; newCust.add(cid); }
  });

  const newOld = { caliber: since ? '周期前已有成交=老客' : '周期内≥2单=老客',
    new: { sum: newSum, count: newCount, people: newCust.size, ids: [...newCust] },
    old: { sum: oldSum, count: oldCount, people: oldCust.size, ids: [...oldCust] } };
  if(rpcCur){
    newOld.new.sum = Number(rpcCur.new_sum)||0; newOld.new.count = Number(rpcCur.new_count)||0; newOld.new.people = Number(rpcCur.new_people)||0;
    newOld.old.sum = Number(rpcCur.old_sum)||0; newOld.old.count = Number(rpcCur.old_count)||0; newOld.old.people = Number(rpcCur.old_people)||0;
  }

  const staffAgg = {};
  periodOrders.forEach(o => {
    const sid = o.staff_user_id || '未分配';
    staffAgg[sid] = staffAgg[sid] || { sum: 0, count: 0 };
    staffAgg[sid].sum += Number(o.total_amount)||0; staffAgg[sid].count++;
  });

  const staffNameMap = new Map(); (_staffRows||[]).forEach(s => { if(s.user_id) staffNameMap.set(String(s.user_id), s.full_name || s.name || '-'); });
  let staffCompare = Object.entries(staffAgg)
    .map(([sid,v]) => ({ sid, name: staffNameMap.get(String(sid))||'未分配', sum: v.sum, count: v.count, avg: v.count ? Math.round(v.sum/v.count) : 0 }))
    .sort((a,b) => b.sum - a.sum).slice(0,10);

  if(rpcCur && Array.isArray(rpcCur.staff) && rpcCur.staff.length){
    staffCompare = rpcCur.staff.map(x => ({ sid: x.staff_user_id, name: staffNameMap.get(String(x.staff_user_id))||'未分配', sum: Number(x.sum)||0, count: Number(x.count)||0, avg: Number(x.avg)||0 }))
      .sort((a,b) => b.sum - a.sum).slice(0,10);
  }

  const dealCustIds = new Set(periodOrders.map(o => String(o.customer_id)).filter(Boolean));
  const deals = rows.filter(r => dealCustIds.has(String(r.id)));

  let followCustIds = _followCache;
  if(_actCodes){
    // 聚合 RPC 已经带回每人「是否跟进过」的标记，不用再整表拉 followups
    followCustIds = new Set();
    rows.forEach((r, i) => { if (_rpcFollowFlags[i]) followCustIds.add(String(r.id)); });
    _followCache = followCustIds;
  } else if(!followCustIds){
    followCustIds = new Set();
    // 分页拉全量：原来单次 select 会被 1000 行上限截断，「已跟进」漏斗会凭空少人
    try{
      for(let p = 0; p < 20; p++){
        const { data: fu, error } = await db.from(S.visit).select('customer_id').order('customer_id', { ascending: true }).range(p*1000, p*1000+999);
        if(error){ console.warn('跟进记录加载失败', error.message); break; }
        (fu||[]).forEach(f => { if(f.customer_id != null) followCustIds.add(String(f.customer_id)); });
        if((fu||[]).length < 1000) break;
      }
    }catch(e){ console.warn('跟进记录加载失败', e.message); }
    _followCache = followCustIds;
  }

  let itemQty = 0;
  if(rpcCur) itemQty = Number(rpcCur.item_qty)||0;
  else{
    const periodOrderIds = periodOrders.map(o => o.id).filter(Boolean);
    if(periodOrderIds.length){
      try{ const { data: oi } = await db.from('order_items').select('order_id,quantity').in('order_id', periodOrderIds); (oi||[]).forEach(x => { itemQty += Number(x.quantity)||0; }); }catch(e){ console.warn('订单明细加载失败', e.message); }
    }
  }
  const attachRate = count ? +(itemQty/count).toFixed(2) : 0;

  let sopDone = 0, sopTotal = 0;
  if(_sopCache){ sopDone = _sopCache.done; sopTotal = _sopCache.total; }
  else{
    // 用两次 head count 算完成率，别再整表拉 status（任务多了会把首屏拖住）
    try{
      const [doneRes, allRes] = await Promise.all([
        db.from('sop_tasks').select('id', { count: 'exact', head: true }).eq('status', '已完成'),
        db.from('sop_tasks').select('id', { count: 'exact', head: true })
      ]);
      sopDone = doneRes.count || 0;
      sopTotal = allRes.count || 0;
    }catch(e){ console.warn('SOP 任务加载失败', e.message); }
    _sopCache = { done: sopDone, total: sopTotal };
  }
  const sopRate = sopTotal ? Math.round(sopDone/sopTotal*100) : 0;

  const periodOrderCount = {};
  periodOrders.forEach(o => { if(o.customer_id == null) return; const cid = String(o.customer_id); periodOrderCount[cid] = (periodOrderCount[cid]||0)+1; });
  const repeatDeals = deals.filter(r => (periodOrderCount[String(r.id)]||0) >= 2);
  const repeatRate = deals.length ? Math.round(repeatDeals.length/deals.length*100) : 0;

  // ===== 活跃度五档 =====
  // 待开发 / 活跃 / 待跟进 / 沉睡 / 流失
  // 判定基准 = 最后成交、最后到店、最后跟进，三者取最晚。
  // 「最后到店」只认 last_visit_staff_id 非空的记录：存量客户导入进来的
  // last_visit 是旧系统迁移值（2306 人集中在导入当天），不代表本店真实到店。
  // followups 目前无日期字段，暂只用于判断「是否互动过」，不参与天数计算。
  // 走聚合 RPC 时这些判定已在 SQL 里算好（act: 0待开发 1活跃 2待跟进 3沉睡 4流失），这里只做分桶。
  const actBuckets = { '待开发': [], '活跃': [], '待跟进': [], '沉睡': [], '流失': [] };
  const _ACT_NAMES = ['待开发', '活跃', '待跟进', '沉睡', '流失'];
  if (_actCodes && _actCodes.length) {
    rows.forEach((r, i) => {
      const code = Number(_actCodes[i]);
      actBuckets[_ACT_NAMES[code] || '待开发'].push(r);
    });
  } else {
    const _lastOrderAt = Object.create(null);
    (_biOrders || []).forEach(o => {
      const cid = String(o.customer_id || ''); if(!cid) return;
      const t = orderTime(o); if(!t) return;
      const ts = t.getTime();
      if(!_lastOrderAt[cid] || ts > _lastOrderAt[cid]) _lastOrderAt[cid] = ts;
    });

    rows.forEach(r => {
      const ts = [];
      if(r.last_visit_staff_id && r.last_visit){
        const t = new Date(r.last_visit); if(!isNaN(t.getTime())) ts.push(t.getTime());
      }
      const lo = _lastOrderAt[String(r.id)]; if(lo) ts.push(lo);
      if(!ts.length){
        // 有成交但拿不到订单日期（如订单被状态过滤），保守归入活跃，避免误判成待开发
        if(Number(r.order_count) > 0) actBuckets['活跃'].push(r);
        else actBuckets['待开发'].push(r);
        return;
      }
      const gap = Math.floor((Date.now() - Math.max(...ts)) / 86400000);
      if(gap <= ACTIVE_DAYS)       actBuckets['活跃'].push(r);
      else if(gap <= FOLLOW_DAYS)  actBuckets['待跟进'].push(r);
      else if(gap <= LOST_DAYS)    actBuckets['沉睡'].push(r);
      else                         actBuckets['流失'].push(r);
    });
  }

  const potentialRows = actBuckets['待开发'];
  const sourceMap = {};
  rows.forEach(r => { const k = r.source || '未填写'; sourceMap[k] = (sourceMap[k]||0)+1; });
  const referralRows = _rpcRef
    ? _rpcRef.ids.map(id => ({ id }))
    : rows.filter(r => r[S.cReferrer]);
  const referralSum = _rpcRef
    ? _rpcRef.sum
    : referralRows.reduce((a,b) => a + (Number(b[S.cTotal])||0), 0);

  document.getElementById('biK5').textContent = deals.length ? repeatRate+'%' : '0%';
  document.getElementById('biK5s').textContent = `周期内≥2单：${repeatDeals.length}/${deals.length} 位成交客户复购`;
  document.getElementById('biK6').textContent = attachRate || '0';
  document.getElementById('biK6s').textContent = `明细 ${itemQty} 件 · 件/单`;
  document.getElementById('biK7').textContent = sopTotal ? sopRate+'%' : '—';
  document.getElementById('biK7s').textContent = `已完成 ${sopDone} / 共 ${sopTotal} 条`;
  document.getElementById('biK8').textContent = potentialRows.length;
  document.getElementById('biK8s').textContent =
    `活跃 ${actBuckets['活跃'].length} · 待跟进 ${actBuckets['待跟进'].length} · 沉睡 ${actBuckets['沉睡'].length} · 流失 ${actBuckets['流失'].length}`;

  const biz = { followCustIds, repeatDeals, sourceMap, referralRows, referralSum,
                sleepRows: actBuckets['沉睡'], lostRows: actBuckets['流失'], actBuckets };

  // 注意：card.onclick = fn 只在 DOM 属性上挂函数，不会生成 onclick="..." 特性，
  // 所以 CSS 的 [onclick] 属性选择器匹配不到 —— 必须同时加 kpi-click 类，悬停效果才生效。
  const kpiBind = (valId, fn) => {
    const el = document.getElementById(valId); if(!el) return;
    const card = el.closest('.kpi-card'); if(!card) return;
    card.style.cursor = 'pointer';
    card.title = '点击查看明细';
    card.classList.add('kpi-click');
    card.onclick = fn;
  };
  const dealIds = deals.map(r => r.id);
  kpiBind('biK1', () => drillToCustomers({ ids: dealIds, label: '周期成交客户' }));
  kpiBind('biK2', () => drillToCustomers({ ids: dealIds, label: '周期成交客户' }));
  kpiBind('biK3', () => drillToCustomers({ ids: dealIds, label: '周期成交客户' }));
  kpiBind('biK4', () => drillToCustomers({ ids: null, label: '全部客户' }));
  kpiBind('biK5', () => drillToCustomers({ ids: repeatDeals.map(r => r.id), label: '复购客户' }));
  kpiBind('biK6', () => drillToCustomers({ ids: dealIds, label: '周期成交客户' }));
  kpiBind('biK8', () => drillToCustomers({ group: 'dev', label: '待开发客户' }));

  renderDevPoolCard(potentialRows, followCustIds);

  const panel = document.getElementById('staffComparePanel'); if(panel) panel.style.display = isManagement ? '' : 'none';
  const noPanel = document.getElementById('newOldPanel'); if(noPanel) noPanel.style.gridColumn = isManagement ? '' : '1 / -1';

  drawBICharts(rows, deals, newOld, staffCompare, biz);
  _biDailyTrend = null;       // 每次进页面重新取一次，切「近12月/近8周」再用缓存
  await ensureBiDailyTrend(); // 趋势图按天聚合（RPC 不可用时静默回退，不阻塞页面）
  renderBiTrendTabs();
  drawBiTrend();

  try { if(typeof loadCommissionReport === 'function') loadCommissionReport(); } catch(e){ console.warn('提成报表加载失败', e.message); }
  try { if(typeof loadTeamFollowFeed === 'function') loadTeamFollowFeed(); } catch(e){ console.warn('团队跟进动态加载失败', e && e.message); }
}
