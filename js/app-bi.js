// ==========================================
// app-bi.js - 智能驾驶舱、BI 分析、排行、提成报表
// ==========================================

// ===== 全局兜底初始化 =====
if (typeof _biTrendMode === 'undefined') window._biTrendMode = 'month';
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

async function renderSOPTasks() {
  const sopBox = document.getElementById('sopTaskList');
  if (!sopBox) return;
  sopBox.innerHTML = '<div class="empty-state"><div class="empty-text">加载任务中...</div></div>';

  try {
    let rawSopList = [];
    if (isSales()) {
      const meId = String(me.id);
      const myEmail = (me.email || '').trim();
      let q1 = db.from('sop_tasks').select('id, task_name, customer_id, customer_name, created_at, task_date, status, script_snippet, assignee_email, assignee_user_id').eq('status', '待完成');
      const or1Parts = [`assignee_user_id.eq.${meId}`];
      if (myEmail) or1Parts.push(`assignee_email.eq."${myEmail}"`);
      q1 = q1.or(or1Parts.join(','));

      let q2 = db.from('sop_tasks').select('id, task_name, customer_id, customer_name, created_at, task_date, status, script_snippet, assignee_email, assignee_user_id').eq('status', '待完成');

      const [res1, res2] = await Promise.all([ q1.order('task_date', { ascending: false }).limit(800), q2.order('task_date', { ascending: false }).limit(800) ]);
      if (res1.error) throw new Error(res1.error.message);
      if (res2.error) throw new Error(res2.error.message);

      const all = [...(res1.data || []), ...(res2.data || [])];
      const seen = new Set();
      rawSopList = all.filter(x => { if (seen.has(x.id)) return false; seen.add(x.id); return true; });
      rawSopList.sort((a, b) => new Date(b.task_date) - new Date(a.task_date));
    } else {
      const { data, error } = await db.from('sop_tasks').select('id, task_name, customer_id, customer_name, created_at, task_date, status, script_snippet, assignee_email, assignee_user_id').eq('status', '待完成').order('task_date', { ascending: false }).limit(1500);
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
      return `<span style="background:${color}1a;color:${color};font-size:11px;font-weight:bold;padding:3px 8px;border-radius:12px;">${esc(name)}</span>`;
    };

    const formatDate = dateString => {
      if (!dateString) return '';
      try { return new Date(dateString).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(/\//g, '-'); } 
      catch { return ''; }
    };

    // 查询条件修好后，属于销售的任务会补回来，数量会明显变多，先说一句免得以为系统出错
    const sopNotice = isSales()
      ? `<div style="background:var(--warn-bg);border:1px solid #ffe082;border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:12px;color:var(--warn);line-height:1.6;">
           ⓘ 待办变多是正常的：之前查询漏了客户归属条件，属于你的任务没显示出来，现已修复。这些都是你名下或你接待过的客户。
         </div>`
      : '';

    sopBox.innerHTML = sopNotice + rawData.map(t => {
      const scriptContent = t.script_snippet || '您好，好久不见，最近天气降温了注意保暖，有空来店里喝杯茶呀~';
      const custName = t.customer_name || '未知客户';
      const previewScript = `【${custName}】${scriptContent}`;
      const encodedScript = btoa(unescape(encodeURIComponent(previewScript)));
      const taskColor = getTaskColor(t.task_name);

      const rec = resolveCustomer(t);
      const ownerId = rec ? rec.owner_id : null;
      const recentId = rec ? rec.last_visit_staff_id : null;
      const fallbackRecentId = rec ? lastVisitorMap[String(rec.id)] : null;
      const activeId = recentId || ownerId || fallbackRecentId;
      const activeSource = recentId ? 'recent' : (fallbackRecentId && !ownerId ? 'recent' : 'owner');
      const activeName = lookupStaffName(activeId);
      const ownerName = lookupStaffName(ownerId);

      let ownerBadge = '';
      if (!isSales()) {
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
      const assignBtn = !isSales() ? `<button class="btn-sop-ghost" style="border-color:var(--purple);color:var(--purple);" onclick="openAssignSopTask(${t.id})">🎯 指派跟进</button>` : '';

      const _overdueH = (t.status === '待完成') ? _sopOverdueHours(t) : 0;
      const _overdueBadge = _overdueH >= 48
        ? `<span style="background:var(--danger-bg-2);color:var(--danger);font-size:10px;font-weight:bold;padding:2px 8px;border-radius:10px;white-space:nowrap;">⏰ 超时 ${_sopOverdueText(_overdueH)}</span>`
        : '';

      return `
        <div class="sop-card advanced" style="--task-color:${taskColor}${_overdueH >= 48 ? ';box-shadow:0 0 0 1px var(--danger-line) inset;' : ''}">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;gap:12px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:0;">
              ${getTaskBadge(t.task_name)}
              <span style="font-size:10px;color:var(--text-2);white-space:nowrap;">目标客户：<span style="font-size:12px;color:var(--text);">${esc(custName)}</span></span>
              ${ownerBadge}
            </div>
            <span style="display:flex;align-items:center;gap:8px;white-space:nowrap;">${_overdueBadge}<span style="font-size:9px;color:var(--text-4);">创建时间：${formatDate(t.created_at)}</span></span>
          </div>
          <div style="background:var(--white);padding:14px 16px;border-radius:8px;font-size:13px;color:var(--text-8);line-height:1.7;margin-bottom:14px;border-left:4px solid ${taskColor};max-height:120px;overflow-y:auto;white-space:pre-wrap;word-break:break-all;box-shadow:0 1px 2px rgba(0,0,0,.04);">${esc(previewScript)}</div>
          <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
            <button class="btn-sop-ghost" onclick="openProfile('${profileCustId}')">👤 查看画像</button>
            ${assignBtn}
            <button class="btn-sop-primary" data-task-id="${t.id}" data-script="${encodedScript}" onclick="markSopCompleteAndCopy(this)">📋 复制并完成</button>
          </div>
        </div>`;
    }).join('');

  } catch (err) {
    console.error('SOP 模块异常:', err);
    sopBox.innerHTML = `<div class="empty-state"><div class="empty-text">SOP 模块加载失败：${esc(err.message)}</div></div>`;
  }
}

async function renderWarnings(){
  const warnBox = document.getElementById('sopWarningList');
  if(!warnBox) return;
  try {
    // 客户数据改为按本页告警涉及的 id 按需查询（见下方 custWMap），不再整表拉取
    await purgeOldWarnings(30);

    let list = [];
    const { data: warns } = await db.from('sop_warnings').select('*').neq('status','已处理').order('created_at',{ascending:false}).limit(500);
    if(warns) list = warns;

    // 超时判定与卡片同一口径：以 task_date（计划日期）为基准，超期满 2 天才进告警
    const _d2 = new Date(Date.now() - 2*86400000);
    const twoDaysAgoStr = `${_d2.getFullYear()}-${String(_d2.getMonth()+1).padStart(2,'0')}-${String(_d2.getDate()).padStart(2,'0')}`;
    const { data: overdueSops } = await db.from('sop_tasks')
      .select('id, task_name, customer_name, created_at, task_date, assignee_email')
      .eq('status', '待完成').lte('task_date', twoDaysAgoStr)
      .order('task_date', { ascending: true }).limit(200);

    if(overdueSops && overdueSops.length) {
      overdueSops.forEach(sop => {
        const _h = _sopOverdueHours(sop);
        if (_h < 48) return;
        list.push({
          id: 'sop_' + sop.id, title: `⚠️ 任务超时未跟进`, warning_desc: `SOP任务【${sop.task_name}】已超 ${_sopOverdueText(_h)}未完成。客户：${sop.customer_name}`,
          status: '待处理', customer_id: null, assignee_email: sop.assignee_email, created_at: sop.created_at, _isSopOverdue: true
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
    }
    const getDaysSince = (d) => { if(!d) return 999; return Math.floor((Date.now() - new Date(d).getTime()) / 86400000); };

    list = list.map(w => {
      if (w._isSopOverdue) return { ...w, _score: -10 };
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

    list.sort((a,b) => (a._score - b._score) || (new Date(b.created_at||0) - new Date(a.created_at||0)));

    if(list.length){
      warnBox.innerHTML = list.map(w => {
        if (w._isSopOverdue) {
          return `<div class="sop-card danger" style="border:1px solid #fca5a5;background:var(--white);border-radius:12px;padding:16px;margin-bottom:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;">
              <div style="flex:1;min-width:0;"><div class="sop-name" style="color:var(--danger);font-weight:bold;font-size:13px;margin-bottom:4px;">🚨 ${esc(w.title)}</div></div>
            </div>
            <div class="sop-desc" style="color:var(--text-2);font-size:13px;margin-bottom:10px;background:#fef2f2;padding:10px 12px;border-radius:8px;">${esc(w.warning_desc||'')}</div>
            <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
              <button class="link-btn danger btn-small" onclick="switchPage('cockpit')">去驾驶舱处理</button>
            </div>
          </div>`;
        }
        const rec = w._rec;
        let snippet = '';
        if(w._kind === 'birthday') snippet = typeof BIRTHDAY_DAY_SCRIPT !== 'undefined' ? BIRTHDAY_DAY_SCRIPT : '';
        else if(w._kind === 'anniversary') snippet = typeof ANNIV_DAY_SCRIPT !== 'undefined' ? ANNIV_DAY_SCRIPT : '';
        else if(w._kind === 'sleep') snippet = typeof SLEEP_WAKE_SCRIPT !== 'undefined' ? SLEEP_WAKE_SCRIPT : '';

        const custName = rec ? rec[S.cName] : '';
        const previewScript = snippet ? `【${custName}】${snippet}` : '';
        const scriptB64 = previewScript ? btoa(unescape(encodeURIComponent(previewScript))) : '';

        return `<div class="sop-card danger" style="border:1px solid var(--line-3);background:var(--white);border-radius:12px;padding:16px;margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;">
             <div style="flex:1;min-width:0;font-weight:bold;font-size:13px;">⚠️ ${esc(w.title)}</div>
             ${w.customer_id && rec ? `<button class="link-btn danger btn-small" onclick="openProfile(${w.customer_id})">查看画像</button>` : ''}
          </div>
          <div class="sop-desc" style="color:var(--text-2);font-size:13px;margin-bottom:10px;background:#fdf2f1;padding:10px 12px;border-radius:8px;">${esc(w.warning_desc||'')}</div>
          <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
            ${previewScript ? `<button class="link-btn blue btn-small" data-script="${scriptB64}" onclick="copyWarningScript(this)">📋 复制话术</button>` : ''}
            ${!isSales() ? `<button class="btn-sop-ghost" style="border-color:var(--purple);color:var(--purple);" onclick="openAssignWarningTask(${w.id})">🎯 指派跟进</button>` : ''}
            <button class="link-btn green btn-small" onclick="markWarningDone(${w.id})">✓ 标记已处理</button>
          </div>
        </div>`;
      }).join('');
    } else {
      warnBox.innerHTML = '<div class="empty-state"><div class="empty-text">暂无异常提醒</div></div>';
    }
  } catch(err) {
    warnBox.innerHTML = '<div class="empty-state"><div class="empty-text">监控模块暂不可用：'+esc(err.message)+'</div></div>';
  }
}

async function markWarningDone(wid){
  const {error}=await updateWithAudit('sop_warnings',{status:'已处理'},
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
  let custName='';
  if(warn.customer_id){
    const {data:cu}=await db.from(S.cust).select(S.cName).eq('id',warn.customer_id).maybeSingle();
    custName=cu?.[S.cName]||'';
  }
  const {error:upErr}=await db.from('sop_warnings').update({
    assignee_user_id:staff[S.sUserId], assignee_email:staff[S.sEmail], assigned_at:new Date().toISOString()
  }).eq('id',wid);
  if(upErr){toast('指派失败：'+upErr.message,'error');return;}
  const marker=`【告警指派】${warn.title}${custName?' · '+custName:''}`;
  const content=remark ?`${marker}：由 ${me.name||'店长'} 指派你处理。催办备注：${remark}`:`${marker}：由 ${me.name||'店长'} 指派你处理，请尽快跟进客户并反馈进展。`;
  await db.from(S.msg).insert({to_email:staff[S.sEmail],from_name:me.name||'店长',content,is_read:false});
  toast(`已指派给 ${staff[S.sName]} 并发送站内通知`,'success');
  closeFormDrawer();
  loadCockpit();
}

async function markSopCompleteAndCopy(btn){
  try{
    const taskId = btn.getAttribute('data-task-id');
    const scriptText = btn.getAttribute('data-script');
    const plainScript = decodeURIComponent(escape(atob(scriptText)));

    const copied = await copyText(plainScript);
    if(!copied){
      const ok = await appConfirm('❌ 剪贴板访问失败，您未能复制到话术。\n是否仍要强制标记该任务为已完成？', { title: '复制失败', okText: '强制完成' });
      if(!ok) return;
    }

    await updateWithAudit('sop_tasks', { status:'已完成', updated_at: new Date().toISOString() },
      { completed_by: (me&&me.id)||null, completed_by_name: (me&&me.name)||'', completed_at: new Date().toISOString() },
      q => q.eq('id', taskId));

    _sopCache = null;
    const card = btn.closest('.sop-card.advanced');
    if(card){
      card.style.borderLeftColor = '#1e8e3e';
      const actions = card.querySelector('.sop-actions, div[style*="justify-content:flex-end"]');
      const bar = actions || card;
      bar.innerHTML = `<div style="width:100%;text-align:center;padding:8px 0;">
    <div style="color:var(--success);font-size:13px;font-weight:600;margin-bottom:10px;">✅ 话术已复制！去微信/企微粘贴发送给客户</div>
    <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
      <a href="${wechatHref('wechat')}" onclick="return openAppLink('wechat')" style="padding:10px 22px;border:none;border-radius:8px;background:var(--wechat);color:var(--white);font-size:14px;font-weight:600;cursor:pointer;display:inline-block;text-decoration:none;">💬 打开微信</a>
      <a href="${wechatHref('wxwork')}" onclick="return openAppLink('wxwork')" style="padding:10px 22px;border:none;border-radius:8px;background:var(--wxwork);color:var(--white);font-size:14px;font-weight:600;cursor:pointer;display:inline-block;text-decoration:none;">🏢 打开企业微信</a>
      <button onclick="toast('话术已在剪贴板，直接粘贴即可')" style="padding:10px 22px;border:1px solid var(--line);border-radius:8px;background:var(--white);color:var(--text-2);font-size:14px;cursor:pointer;">📋 再复制一次</button>
    </div>
  </div>`;
    }
  }catch(err){ toast('操作失败：'+err.message, 'error'); }
}

async function openAssignSopTask(taskId){
  if(!isAdmin()){ toast('无权限指派', 'error'); return; }
  if(!_staffRows || !_staffRows.length) await loadStaffCache();
  const { data: task, error } = await db.from('sop_tasks').select('id,customer_name,task_name,assignee_email,assignee_user_id').eq('id', taskId).maybeSingle();
  if(error || !task){ toast('任务不存在或已完成', 'error'); return; }
  const salesRows = (_staffRows||[]).filter(s => s[S.sUserId] && (s[S.sRole]||'') === '销售顾问');
  const staffOpts = salesRows.map(s => {
    const sel = (task.assignee_user_id && String(task.assignee_user_id) === String(s[S.sUserId])) || (!task.assignee_user_id && task.assignee_email === s[S.sEmail]) ? 'selected' : '';
    return `<option value="${s[S.sUserId]}" ${sel}>${esc(s[S.sName])}（销售顾问）</option>`;
  }).join('');
  openFormDrawer({ title:'🎯 指派顾问跟进', submitText:'确认指派并通知', accent:'#9334e6', onConfirm: () => confirmAssignSopTask(taskId), body: `
  <div style="margin-bottom:14px;padding:12px;background:var(--bg);border-radius:8px;border-left:4px solid var(--purple);">
    <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">SOP 任务</span><span style="font-weight:600;">${esc(task.task_name||'')}</span></div>
    <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">目标客户</span><span style="font-weight:600;">${esc(task.customer_name||'')}</span></div>
    <div style="font-size:12px;color:var(--purple);line-height:1.5;">指派后将通过站内消息通知该顾问尽快跟进；客户归属顾问不变。</div>
  </div>
  <div class="fg"><label>指派给顾问 *</label><select id="assignStaffSel">${staffOpts||'<option value="">暂无可用员工</option>'}</select></div>
  <div class="fg"><label>催办备注（随站内消息发送，可选）</label><input id="assignRemark" placeholder="例如：请今日内联系客户并反馈进展"></div>` });
}

async function confirmAssignSopTask(taskId){
  if(!isAdmin()){ toast('无权限操作', 'error'); return; }
  const sel = document.getElementById('assignStaffSel');
  const staffId = sel.value;
  if(!staffId){ toast('请选择要指派的顾问', 'warning'); return; }
  const staff = (_staffRows||[]).find(s => String(s[S.sUserId]) === String(staffId));
  if(!staff || !staff[S.sEmail]){ toast('所选顾问缺少邮箱，无法发送站内通知', 'error'); return; }
  const remark = (document.getElementById('assignRemark')?.value||'').trim();
  const { data: task } = await db.from('sop_tasks').select('customer_name,task_name').eq('id', taskId).maybeSingle();
  if(!task){ toast('任务不存在或已完成', 'error'); return; }
  await db.from('sop_tasks').update({
    assignee_user_id: staff[S.sUserId], assignee_email: staff[S.sEmail], updated_at: new Date().toISOString()
  }).eq('id', taskId);
  const marker = `【指派跟进】${task.task_name||'SOP任务'} · ${task.customer_name||''}`;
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
    const active = _rankPeriod === item.key ? 'background:#1a73e8;color:#fff;border-color:#1a73e8;' : 'background:#fff;color:#333;';
    html += `<button onclick="setRankPeriod('${item.key}')" style="${active} border:1px solid var(--line-2);padding:4px 10px;border-radius:6px;margin-right:6px;cursor:pointer;font-size:13px;">${item.label}</button>`;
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
    try {
      const { data, error } = await db.rpc('bi_customer_facts', {
        p_staff: staffSel || null,
        p_active_days: ACTIVE_DAYS,
        p_follow_days: FOLLOW_DAYS,
        p_lost_days: LOST_DAYS
      });
      if (error) { console.warn('bi_customer_facts 不可用，回退整表拉取：', error.message); return null; }
      return data && Array.isArray(data.ids) ? data : null;
    } catch (e) { console.warn('bi_customer_facts 异常，回退整表拉取：', e && e.message); return null; }
  })();

  const facts = await _factsP;
  let rows, _actCodes = null, _rpcFollowFlags = null, _rpcRef = null;
  // 旧版函数没有 nm / ts 两列（BCG 散点图要用），缺了就当作不可用，回退整表拉取，图不会空着
  const _factsOk = !!(facts && facts.ids.length && Array.isArray(facts.nm) && Array.isArray(facts.ts));
  if (facts && facts.ids.length && !_factsOk) console.warn('bi_customer_facts 版本过旧（缺 nm/ts 列），请重新执行 db/bi_customer_facts_20261215.sql');
  if (_factsOk) {
    // 列式数组还原成轻量行对象（只保留图表/下钻真正用到的字段）
    rows = facts.ids.map((id, i) => ({
      id,
      [S.cName]: (facts.nm || [])[i] || '',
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

  const kpiBind = (valId, fn) => { const el = document.getElementById(valId); if(!el) return; const card = el.closest('.kpi-card'); if(!card) return; card.style.cursor = 'pointer'; card.title = '点击查看明细'; card.onclick = fn; };
  const dealIds = deals.map(r => r.id);
  kpiBind('biK1', () => drillToCustomers({ ids: dealIds, label: '周期成交客户' }));
  kpiBind('biK2', () => drillToCustomers({ ids: dealIds, label: '周期成交客户' }));
  kpiBind('biK3', () => drillToCustomers({ ids: dealIds, label: '周期成交客户' }));
  kpiBind('biK4', () => drillToCustomers({ ids: null, label: '全部客户' }));
  kpiBind('biK5', () => drillToCustomers({ ids: repeatDeals.map(r => r.id), label: '复购客户' }));
  kpiBind('biK6', () => drillToCustomers({ ids: dealIds, label: '周期成交客户' }));
  kpiBind('biK8', () => drillToCustomers({ group: 'dev', label: '待开发客户' }));

  const panel = document.getElementById('staffComparePanel'); if(panel) panel.style.display = isManagement ? '' : 'none';
  const noPanel = document.getElementById('newOldPanel'); if(noPanel) noPanel.style.gridColumn = isManagement ? '' : '1 / -1';

  drawBICharts(rows, deals, newOld, staffCompare, biz);
  _biDailyTrend = null;       // 每次进页面重新取一次，切「近12月/近8周」再用缓存
  await ensureBiDailyTrend(); // 趋势图按天聚合（RPC 不可用时静默回退，不阻塞页面）
  renderBiTrendTabs();
  drawBiTrend();

  try { if(typeof loadCommissionReport === 'function') loadCommissionReport(); } catch(e){ console.warn('提成报表加载失败', e.message); }
}

function drawBICharts(rows, deals, newOld, staffCompare, biz){
  if (!window.Chart) {
    if (typeof ensureChartLib !== 'function') { console.warn('图表库未加载：app-shared.js 与 app-bi.js 版本不一致，请强制刷新（Ctrl+F5）'); return; }
    ensureChartLib().then(() => drawBICharts(rows, deals, newOld, staffCompare, biz)).catch(e => console.warn('图表库加载失败', e));
    return;
  }
  if (typeof _charts !== 'undefined' && _charts) {
    Object.values(_charts).forEach(c => { try { c && c.destroy(); } catch(e){} });
  }
  _charts = {};

  const bz = biz || { followCustIds: new Set(), sourceMap: {}, referralRows: [], referralSum: 0 };
  const rfmMap = { '重要价值客户':0, '重要发展客户':0, '重要保持客户':0, '重要挽留客户':0, '一般价值客户':0, '一般发展客户':0, '一般保持客户':0, '一般挽留客户':0, '未标注':0 };
  rows.forEach(r => {
    const val = r[S.cRFM] || '未标注';
    if (rfmMap[val] !== undefined) rfmMap[val]++;
    else rfmMap['未标注']++;
  });

  _charts.rfm = new Chart(document.getElementById('cRFM'), { type:'doughnut',
    data: { labels: Object.keys(rfmMap), datasets: [{ data: Object.values(rfmMap), backgroundColor: ['#137333','#1a73e8','#00897b','#d93025','#3c4043','#5f6368','#80868b','#e37400','#9aa0a6'] }] },
    options: { plugins: { title: { display: true, text: 'RFM 客户分层（点击下钻）' }, legend: { position: 'bottom' } }, maintainAspectRatio: false,
      onClick: (e,el) => {
        if(!el.length) return;
        const label = Object.keys(rfmMap)[el[0].index];
        const ids = rows.filter(r => (r[S.cRFM]||'未标注') === label).map(r => r.id);
        drillToCustomers({ rfm: label === '未标注' ? '' : label, ids, label: 'RFM · '+label });
      },
      onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });

  // ---------- 客户人群：存量结构 + 严格漏斗 ----------
  // 结构图：五个标签各自独立统计（互有重叠），回答"每类人有多少、占全店多少"
  // 漏斗图：逐级取交集（一定单调递减），回答"卡在哪一步"
  const IS_HIGH = r => ['重要价值客户', '重要发展客户'].includes(r[S.cRFM]);
  const idsAll    = rows.map(r => r.id);
  const idsFollow = rows.filter(r => bz.followCustIds.has(String(r.id))).map(r => r.id);
  const idsDeal   = rows.filter(r => (Number(r.order_count) || 0) >= 1).map(r => r.id);
  const idsRepeat = rows.filter(r => (Number(r.order_count) || 0) >= 2).map(r => r.id);
  const idsHigh   = rows.filter(IS_HIGH).map(r => r.id);

  const structLabels = ['全量客户', '已跟进', '成交客户(≥1单)', '复购客户(≥2单)', '高价值(RFM)'];
  const structSets   = [idsAll, idsFollow, idsDeal, idsRepeat, idsHigh];
  const structVals   = structSets.map(a => a.length);
  const structTotal  = structVals[0] || 0;
  const structColors = ['#80868b', '#1a73e8', '#34a853', '#f9ab00', '#e37400'];

  // 严格漏斗：每段 = 上一段 ∩ 本段条件，保证天然单调
  const funnelLabels = ['全量客户', '已跟进', '跟进后成交', '跟进后复购', '复购且高价值'];
  const funnelChain  = [idsAll];
  for (const nextIds of [idsFollow, idsDeal, idsRepeat, idsHigh]) {
    const prevSet = new Set(funnelChain[funnelChain.length - 1].map(String));
    funnelChain.push(nextIds.filter(id => prevSet.has(String(id))));
  }
  const funnelVals = funnelChain.map(a => a.length);

  if (document.getElementById('cStruct')) {
    _charts.struct = new Chart(document.getElementById('cStruct'), { type:'bar',
      data: { labels: structLabels, datasets: [{ label:'人数', data: structVals, backgroundColor: structColors, borderRadius: 6, barThickness: 34 }] },
      options: { indexAxis:'y', plugins: { title: { display: true, text: '客户存量结构（各自独立统计，可重叠）' }, legend: { display: false },
        tooltip: { callbacks: { label: ctx => {
          const v = structVals[ctx.dataIndex];
          const pct = structTotal ? (v / structTotal * 100).toFixed(1) + '%' : '—';
          return `${v} 人 · 占全量 ${pct}`;
        } } } },
        scales: { x: { beginAtZero: true } }, maintainAspectRatio: false,
        onClick: (e,el) => { if(!el.length) return; const i = el[0].index; drillToCustomers({ ids: structSets[i], label: '结构 · '+structLabels[i] }); },
        onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });
  }

  _charts.funnel = new Chart(document.getElementById('cFunnel'), { type:'bar',
    data: { labels: funnelLabels, datasets: [{ label:'人数', data: funnelVals, backgroundColor: structColors, borderRadius: 6, barThickness: 34 }] },
    options: { indexAxis:'y', plugins: { title: { display: true, text: '客户转化漏斗（逐级收窄，点击下钻）' }, legend: { display: false },
      tooltip: { callbacks: { label: ctx => {
        const i = ctx.dataIndex, v = funnelVals[i], prev = i > 0 ? funnelVals[i-1] : null;
        const rate = prev ? Math.round(v / prev * 100) + '%' : '—';
        return `${v} 人 · 阶段转化 ${rate}`;
      } } } },
      scales: { x: { beginAtZero: true } }, maintainAspectRatio: false,
      onClick: (e,el) => { if(!el.length) return; const i = el[0].index; drillToCustomers({ ids: funnelChain[i], label: '漏斗 · '+funnelLabels[i] }); },
      onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });

  const lifeMap = { '潜客期':0, '新客期':0, '成长期':0, '成熟期':0, '衰退期':0, '流失期':0, '未标注':0 };
  rows.forEach(r => { const k = r[S.cLC]||'未标注'; if(lifeMap[k] !== undefined) lifeMap[k]++; else lifeMap['未标注']++; });

  _charts.life = new Chart(document.getElementById('cLife'), { type:'pie',
    data: { labels: Object.keys(lifeMap), datasets: [{ data: Object.values(lifeMap), backgroundColor: ['#4285f4','#34a853','#d93025','#9aa0a6','#f9ab00','#e8eaed'] }] },
    options: { plugins: { title: { display: true, text: '生命周期分布（点击下钻）' }, legend: { position: 'bottom' } }, maintainAspectRatio: false,
      onClick: (e,el) => {
        if(!el.length) return;
        const label = Object.keys(lifeMap)[el[0].index];
        const ids = rows.filter(r => (r[S.cLC]||'未标注') === label).map(r => r.id);
        drillToCustomers({ lc: label === '未标注' ? '' : label, ids, label: '生命周期 · '+label });
      },
      onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });

  // BCG 四象限：只画「有成交」的客户。
  // 存量导入的 2000+ 客户里绝大多数是没成交过的线索（累计消费=0、成交=0），
  // 全画上去会全部糊在原点，看着像一张空图。省略的人数写在标题里，不算丢数。
  const _bcgPts = rows.filter(r => (Number(r[S.cTotal]) || 0) > 0 || (Number(r.order_count) || 0) > 0);
  const _bcgSkip = Math.max(rows.length - _bcgPts.length, 0);
  _charts.bcg = new Chart(document.getElementById('cBCG'), { type:'bubble',
    data: { datasets: [{ label:'客户分布', data: _bcgPts.map(r => { const spend = Number(r[S.cTotal])||0; const freq = Number(r.order_count)||0; return { x: spend/1000, y: freq, r: Math.max(Math.sqrt(spend)/50, 3), id: r.id, name: r[S.cName], spend, freq }; }), backgroundColor: 'rgba(26,115,232,.5)', borderColor: '#1a73e8' }] },
    options: { plugins: { title: { display: true, text: ['BCG 客户价值四象限（点击查看画像）', `画点 ${_bcgPts.length} 位有成交客户；另有 ${_bcgSkip} 位暂无成交（¥0 / 0 次）未画点`] },
      tooltip: { callbacks: { label: ctx => ctx.raw.name+': 累计¥'+fmt(ctx.raw.spend)+' · 成交'+ctx.raw.freq+'次' } } },
      scales: { x: { beginAtZero: true, title: { display: true, text: '累计消费 (千元)' } }, y: { beginAtZero: true, title: { display: true, text: '成交频次 (次)' } } }, maintainAspectRatio: false,
      onClick: (e,el) => { if(!el.length) return; const d = _charts.bcg.data.datasets[0].data[el[0].index]; if(d && d.id) openProfile(d.id); },
      onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });

  const no = newOld || { new: { sum:0, count:0, people:0, ids:[] }, old: { sum:0, count:0, people:0, ids:[] } };
  _charts.newold = new Chart(document.getElementById('cNewOld'), { type:'doughnut',
    data: { labels: ['新客成交','老客成交'], datasets: [{ data: [no.new.sum, no.old.sum], backgroundColor: ['#1a73e8','#34a853'] }] },
    options: { plugins: { title: { display: true, text: '新老客成交金额占比（'+(no.caliber||'周期前已有成交=老客')+'，点击下钻）' }, legend: { position: 'bottom' },
      tooltip: { callbacks: { label: ctx => { const d = [no.new,no.old][ctx.dataIndex]; return `${ctx.label}：¥${fmt(d.sum)} · ${d.count}单 · ${d.people}人`; } } } }, maintainAspectRatio: false,
      onClick: (e,el) => { if(!el.length) return; const d = [no.new,no.old][el[0].index]; drillToCustomers({ ids: d.ids, label: el[0].index === 0 ? '新客成交客户' : '老客成交客户' }); },
      onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });

  if(isAdmin() || isFinance()){
    const sc = staffCompare || [];
    _charts.staff = new Chart(document.getElementById('cStaffCompare'), { type:'bar',
      data: { labels: sc.map(x => x.name), datasets: [{ label:'成交额(元)', data: sc.map(x => x.sum), backgroundColor: '#1a73e8', borderRadius: 6 }] },
      options: { indexAxis:'y', plugins: { title: { display: true, text: '顾问成交对比（Top10，点击下钻）' }, legend: { display: false },
        tooltip: { callbacks: { label: ctx => { const x = sc[ctx.dataIndex]; return `¥${fmt(x.sum)} · ${x.count}单 · 客单价¥${fmt(x.avg)}`; } } } },
        scales: { x: { beginAtZero: true } }, maintainAspectRatio: false,
        onClick: (e,el) => { if(!el.length) return; const x = sc[el[0].index]; const ids = rows.filter(r => String(r[S.cOwner]) === String(x.sid)).map(r => r.id); drillToCustomers({ ids, label: '顾问 · '+x.name+' 名下客户' }); },
        onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });
  }

  const srcEntries = Object.entries(bz.sourceMap).sort((a,b) => b[1]-a[1]);
  _charts.source = new Chart(document.getElementById('cSource'), { type:'pie',
    data: { labels: srcEntries.map(x => x[0]), datasets: [{ data: srcEntries.map(x => x[1]), backgroundColor: ['#1a73e8','#34a853','#f9ab00','#9334e6','#9aa0a6'] }] },
    options: { plugins: { title: { display: true, text: '客户渠道来源分布（点击下钻）' }, legend: { position: 'bottom' },
      tooltip: { callbacks: { label: ctx => `${ctx.label}：${ctx.parsed} 人` } } }, maintainAspectRatio: false,
      onClick: (e,el) => { if(!el.length) return; const label = srcEntries[el[0].index][0]; const ids = rows.filter(r => (r.source||'未填写') === label).map(r => r.id); drillToCustomers({ source: label, ids, label: '渠道 · '+label }); },
      onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });

  const refCount = bz.referralRows.length, otherCount = Math.max(rows.length - refCount, 0);
  _charts.referral = new Chart(document.getElementById('cReferral'), { type:'doughnut',
    data: { labels: ['转介绍客户','其他客户'], datasets: [{ data: [refCount, otherCount], backgroundColor: ['#9334e6','#e8eaed'] }] },
    options: { plugins: { title: { display: true, text: '转介绍获客占比（点击下钻）' }, legend: { position: 'bottom' },
      tooltip: { callbacks: { label: ctx => ctx.dataIndex === 0 ? `转介绍：${refCount} 人 · 累计¥${fmt(bz.referralSum)}` : `其他：${otherCount} 人` } } }, maintainAspectRatio: false,
      onClick: (e,el) => { if(!el.length) return; const refSet = new Set(bz.referralRows.map(r => String(r.id))); const ids = el[0].index === 0 ? bz.referralRows.map(r => r.id) : rows.filter(r => !refSet.has(String(r.id))).map(r => r.id); drillToCustomers({ ids, label: el[0].index === 0 ? '转介绍客户' : '其他客户' }); },
      onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });
}

// ===== BI 趋势图 =====
const BI_TREND_MODES = [{ key:'month', label:'近12月' }, { key:'week', label:'近8周' }];
// 按天聚合缓存：RPC 一次拿回近 12 个月每天的钱和单数，切「近12月/近8周」不用再算订单行
let _biDailyTrend = null;   // { key, map: { 'YYYY-MM-DD': {s,c} } }
async function ensureBiDailyTrend(){
  const staffSel = (document.getElementById('biStaff') || {}).value || '';
  const key = (isSales() ? ('sales:' + (me && me.id)) : ('staff:' + (staffSel || 'all')));
  if (_biDailyTrend && _biDailyTrend.key === key) return _biDailyTrend.map;
  const now = new Date();
  const from = localDateStr(new Date(now.getFullYear(), now.getMonth() - 11, 1));
  const to = localDateStr(now);
  try {
    const { data, error } = await db.rpc('bi_order_daily', { p_from: from, p_to: to, p_staff: staffSel || null });
    if (error) { console.warn('bi_order_daily 不可用，趋势图继续前端聚合：', error.message); return null; }
    const map = {};
    const ds = (data && data.d) || [], ss = (data && data.s) || [], cs = (data && data.c) || [];
    for (let i = 0; i < ds.length; i++) map[ds[i]] = { s: Number(ss[i]) || 0, c: Number(cs[i]) || 0 };
    _biDailyTrend = { key, map };
    return map;
  } catch (e) { console.warn('bi_order_daily 异常，趋势图继续前端聚合：', e && e.message); return null; }
}
function renderBiTrendTabs(){
  const box = document.getElementById('biTrendTabs'); if(!box) return;
  box.innerHTML = BI_TREND_MODES.map(m => `<button class="rank-tab ${m.key === _biTrendMode ? 'active' : ''}" onclick="setBiTrendMode('${m.key}')">${m.label}</button>`).join('');
}
function setBiTrendMode(k){ _biTrendMode = k; renderBiTrendTabs(); drawBiTrend(); }
let _biTrendRetry = 0;
function drawBiTrend(){
  if (!window.Chart) {
    if (typeof ensureChartLib !== 'function') { console.warn('图表库未加载：app-shared.js 与 app-bi.js 版本不一致，请强制刷新（Ctrl+F5）'); return; }
    ensureChartLib().then(() => drawBiTrend()).catch(e => console.warn('图表库加载失败', e));
    return;
  }
  if(_charts && _charts.trend){ try { _charts.trend.destroy(); } catch(e){} _charts.trend = null; }
  if(typeof Chart === 'undefined'){
    if(_biTrendRetry++ >= 8) return;
    requestAnimationFrame(()=>drawBiTrend());
    return;
  }
  _biTrendRetry = 0;
  const labels = [], sums = [], counts = [], ranges = [];
  const now = new Date();

  // 有 RPC 的按天缓存就查表，没有就退回按订单行累加
  const dailyMap = _biDailyTrend ? _biDailyTrend.map : null;
  const aggRange = (start, end) => {
    let s = 0, c = 0;
    if (dailyMap) {
      const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate());
      const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
      while (cur <= last) {
        const v = dailyMap[localDateStr(cur)];
        if (v) { s += v.s; c += v.c; }
        cur.setDate(cur.getDate() + 1);
      }
    } else {
      (_biOrders||[]).forEach(o => { const t = orderTime(o); if(t && t >= start && t <= end){ s += Number(o.total_amount)||0; c++; } });
    }
    return { s, c };
  };

  if(_biTrendMode === 'month'){
    for(let i = 11; i >= 0; i--){
      const d = new Date(now.getFullYear(), now.getMonth()-i, 1);
      const start = new Date(d.getFullYear(), d.getMonth(), 1);
      const end = new Date(d.getFullYear(), d.getMonth()+1, 0, 23,59,59,999);
      labels.push((d.getMonth()+1)+'月');
      ranges.push({ start: localDateStr(start), end: localDateStr(end), label: (d.getMonth()+1)+'月' });
      const agg = aggRange(start, end);
      sums.push(Number(agg.s.toFixed(2))); counts.push(agg.c);
    }
  }else{
    const day = (now.getDay()+6)%7;
    const thisMon = new Date(now); thisMon.setDate(now.getDate()-day); thisMon.setHours(0,0,0,0);
    for(let i = 7; i >= 0; i--){
      const start = new Date(thisMon.getTime() - i*7*86400000);
      const end = new Date(start.getTime() + 6*86400000 + 86399999);
      labels.push((start.getMonth()+1)+'/'+start.getDate());
      ranges.push({ start: localDateStr(start), end: localDateStr(end), label: (start.getMonth()+1)+'/'+start.getDate() });
      const agg = aggRange(start, end);
      sums.push(Number(agg.s.toFixed(2))); counts.push(agg.c);
    }
  }
  _charts.trend = new Chart(document.getElementById('cTrendBI'), { type:'line',
    data: { labels, datasets: [
      { label:'成交额(元)', data: sums, borderColor: '#1a73e8', backgroundColor: 'rgba(26,115,232,.08)', fill: true, tension: .4, yAxisID: 'y' },
      { label:'成交单数', data: counts, borderColor: '#f9ab00', backgroundColor: 'rgba(249,171,0,.06)', fill: false, tension: .4, yAxisID: 'y1' }
    ] },
    options: { maintainAspectRatio: false, interaction: { mode:'index', intersect: false },
      scales: { y: { beginAtZero: true, position: 'left', title: { display: true, text: '成交额(元)' } }, y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: '单数' } } },
      plugins: { legend: { position: 'bottom' } },
      onClick: (e,el) => { if(!el.length) return; const r = ranges[el[0].index]; if(r) drillToOrders(r.start, r.end, r.label); },
      onHover: (e,el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } } });
}

// ===== BI 客户导出 =====
async function exportBI(){
  if (window.exportingBI) { toast("导出任务正在处理中", "warning"); return; }
  if (typeof checkPermission === 'function' && !checkPermission('bi_export_customer_bi')) {
    toast('权限不足：只有超级管理员/店长/财务可导出', 'error');
    return;
  }

  toast('正在请求后端生成报表，请稍候...', 'warning');
  window.exportingBI = true;
  try {
    const data = await _callAppApi({ module: "bi", action: "export_customer_bi" });
    if (!data?.success || !data.csvContent) { toast(data?.error || "导出失败", "error"); return; }
    const blob = new Blob([data.csvContent], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = data.filename || ('BI客户报表_' + localDateStr(new Date()) + '.csv');
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast("BI客户报表导出成功", "success");
  } catch (e) {
    console.error("[BI客户导出] 异常：", e);
    toast("导出失败：" + e.message, "error");
  } finally { window.exportingBI = false; }
}

function renderExportBIBtn(){ renderSuperAdminBtn('exportBIBtn', '📥 导出客户报表', 'exportBI()'); }

// 员工业绩排行导出（复用当前已加载的提成数据，不再打后端）
function exportStaffRank(){
  const rows = (_commLastRows || []).slice();
  if (!rows.length) { toast('当前月份没有可导出的业绩数据', 'warning'); return; }
  const month = _commReportMonth || _commCurMonth();
  const prevMap = window._commPrevByStaff || {};
  const q = v => { const s = (v == null ? '' : String(v)); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const head = ['排名','员工','角色','订单数','业绩额','计价提成','计件提成','金条提成','提成合计',(window._commPrev?.month || '上月') + '提成','环比'];
  const lines = [head.join(',')];
  rows.sort((a, b) => b.commission_amount - a.commission_amount).forEach((r, i) => {
    const prev = Number(prevMap[String(r.staff_user_id)] || 0);
    const mom = prev > 0 ? Math.round((r.commission_amount - prev) / prev * 100) + '%' : '—';
    lines.push([
      i + 1, q(r.staff_name), q(r.staff_role), r.order_count,
      r.base_amount.toFixed(2), r.comm_weight.toFixed(2), r.comm_piece.toFixed(2), r.comm_gold.toFixed(2), r.commission_amount.toFixed(2),
      prev.toFixed(2), mom
    ].join(','));
  });
  const totalComm = rows.reduce((s, r) => s + r.commission_amount, 0);
  const totalBase = rows.reduce((s, r) => s + r.base_amount, 0);
  lines.push(['合计', '', '', rows.reduce((s, r) => s + r.order_count, 0), totalBase.toFixed(2), '', '', '', totalComm.toFixed(2), '', ''].join(','));

  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `员工业绩排行_${month}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  toast(`已导出 ${month} 员工业绩排行（${rows.length} 人）`, 'success');
}


// ================== 3. 业绩提成报表 ==================
let _commReportMonth = null;
let _commLastRows = [];
let _commChart = null;
let _commCfg = null;

const COMM_CAT_LABEL = { weight: '计价', piece: '计件', gold: '金条' };

function _commCurMonth(){ const n = new Date(); return n.getFullYear() + '-' + pad2(n.getMonth()+1); }
function _commMonthOptions(){
  const out = [], n = new Date();
  for(let i=0;i<12;i++){ const d = new Date(n.getFullYear(), n.getMonth()-i, 1); out.push(d.getFullYear() + '-' + pad2(d.getMonth()+1)); }
  return out;
}

function aggregateCommission(rows){
  const out = [];
  rows.forEach(r=>{
    out.push({
      staff_user_id: r.staff_user_id, staff_name: r.staff_name || '未分配', staff_role: r.staff_role || '销售顾问', year_month: r.year_month,
      comm_weight: Number(r.comm_weight || 0), comm_piece: Number(r.comm_piece || 0), comm_gold: Number(r.comm_gold || 0),
      item_weight: Number(r.item_weight || 0), item_piece: Number(r.item_piece || 0), item_gold: Number(r.item_gold || 0),
      item_amount: Number(r.item_amount || 0), base_amount: Number(r.base_amount || 0), item_points_amount: Number(r.item_points_amount || 0),
      commission_amount: Number(r.commission_amount || 0), order_count: Number(r.order_count || 0), rank_in_month: r.rank_in_month
    });
  });
  const selUid = document.getElementById('biStaff')?.value;
  const isManagement = isAdmin() || isFinance();
  if(isManagement && selUid){ return out.filter(x=> String(x.staff_user_id) === String(selUid)); }
  // 非管理岗只看自己：后端已按身份过滤过，这里再兜一道，
  // 免得哪天接口放开或角色名变动，销售就看到全店提成明细
  if(!isManagement){
    const myId = String(me?.id || '');
    return out.filter(x => String(x.staff_user_id) === myId);
  }
  return out;
}


async function loadCommissionReport() {
  const box = document.getElementById('commReportBody');
  if (!box) return;
  try { renderExportCommBtn(); } catch(e){ console.warn('[BI] 导出提成按钮渲染失败', e); }

  const monthSel = document.getElementById('commMonthSel');
  if (monthSel && monthSel.options.length <= 0) {
    monthSel.innerHTML = _commMonthOptions().map(m => '<option value="' + m + '">' + m + '</option>').join('');
  }

  const currentMonth = _commCurMonth();
  const month = (monthSel && monthSel.value) || _commReportMonth || currentMonth;
  _commReportMonth = month;
  if (monthSel) monthSel.value = month;

  const isManagement = isAdmin() || isFinance();
  const summaryBox = document.getElementById('commSummary');
  const tableBody  = document.getElementById('commTableBody');
  const chartDom   = document.getElementById('cCommRank');

  if (summaryBox) summaryBox.innerHTML = '<div class="empty-state"><div class="empty-text">数据计算中...</div></div>';
  if (chartDom)   chartDom.innerHTML   = '<div class="empty-state"><div class="empty-text" style="margin-top:80px;">图表绘制中...</div></div>';
  if (tableBody)  tableBody.innerHTML  = '<tr><td colspan="8" style="text-align:center;padding:30px;color:var(--text-5);">加载数据中...</td></tr>';

  try {
    const _prevMonth = (() => { const [y, m] = month.split('-').map(Number); const d = new Date(y, m - 2, 1); return d.getFullYear() + '-' + pad2(d.getMonth() + 1); })();
    // 上月数据并行取：一份给「环比」卡片和排行导出，失败也不影响主报表
    const _prevP = _callAppApi({ module: 'report', action: 'get_commission_report', year_month: _prevMonth })
      .catch(() => null);

    const resp = await _callAppApi({ module: 'report', action: 'get_commission_report', year_month: month });
    if (!resp || !Array.isArray(resp.list)) throw new Error('后端返回数据格式异常（缺少 list 字段）');
    const data = resp.list;

    const agg = aggregateCommission(data);
    _commLastRows = agg;

    const prevResp = await _prevP;
    const _prevAll = (prevResp && Array.isArray(prevResp.list)) ? prevResp.list : [];
    window._commPrev = (!isManagement && me)
      ? {
          month: _prevMonth,
          storeAmount: 0,
          comm: _prevAll.filter(r => String(r.staff_user_id) === String(me.id)).reduce((s, r) => s + Number(r.commission_amount || 0), 0),
          amount: _prevAll.filter(r => String(r.staff_user_id) === String(me.id)).reduce((s, r) => s + Number(r.base_amount || 0), 0)
        }
      : {
          month: _prevMonth,
          storeAmount: _prevAll.reduce((s, r) => s + Number(r.base_amount || 0), 0),
          comm: _prevAll.reduce((s, r) => s + Number(r.commission_amount || 0), 0),
          amount: _prevAll.reduce((s, r) => s + Number(r.base_amount || 0), 0)
        };
    // 每位员工的上月提成，供表格/导出算环比
    window._commPrevByStaff = {};
    _prevAll.forEach(r => { const k = String(r.staff_user_id); window._commPrevByStaff[k] = (window._commPrevByStaff[k] || 0) + Number(r.commission_amount || 0); });

    const { data: cfgRow } = await db.from('commission_settings').select('*').eq('id', 1).maybeSingle();
    _commCfg = cfgRow || {};

    // 全店业绩基数只有管理岗算店长/行政提成时才用得到（那两张卡片仅管理岗显示）。
    // 非管理岗一律置 0，避免把全店 base_amount 挂到全局变量上被销售从控制台读到。
    // 注意这里用未筛选的 data：管理岗在下拉框锁定某个顾问时，店长提成仍应按全店业绩计提。
    window._commStoreAmount = isManagement
      ? (data || []).reduce((s, r) => s + (Number(r.base_amount) || 0), 0)
      : 0;

    if (!agg.length) {
      const emptyHtml = '<tr><td colspan="8" style="text-align:center;padding:30px;color:var(--text-5);">' + month + ' 暂无业绩提成数据</td></tr>';
      if (summaryBox) summaryBox.innerHTML = '';
      if (tableBody)  tableBody.innerHTML  = emptyHtml;
      if (_commChart) { try { _commChart.destroy(); } catch (e) {} _commChart = null; }
      if (chartDom)   chartDom.innerHTML   = '<div class="empty-state"><div class="empty-text" style="margin-top:80px;">暂无数据</div></div>';
      return;
    }

    renderCommSummary(agg, month, isManagement, _commCfg);
    renderCommChart(agg);
    renderCommTable(agg, month, isManagement);

  } catch (err) {
    console.error('提成报表加载失败:', err);
    if (summaryBox) summaryBox.innerHTML = '';
    if (tableBody)  tableBody.innerHTML  = '<tr><td colspan="8" style="text-align:center;padding:30px;color:red;">加载失败：' + esc(err.message) + '</td></tr>';
    if (chartDom)   chartDom.innerHTML   = '<div class="empty-state"><div class="empty-text" style="margin-top:80px;color:red;">图表加载失败</div></div>';
  }
}

function renderCommSummary(agg, month, isManagement, cfg = {}){
  const box = document.getElementById('commSummary');
  if(!box) return;
  const total = agg.reduce((a,b) => a + b.commission_amount, 0);
  const cWeight = agg.reduce((a,b) => a + b.comm_weight, 0);
  const cPiece  = agg.reduce((a,b) => a + b.comm_piece,  0);
  const cGold   = agg.reduce((a,b) => a + b.comm_gold,   0);
  const sumCount = agg.reduce((a,b) => a + b.order_count, 0);
  const people = isManagement ? agg.length : 1;
  const top = agg[0];

  const storeAmount = window._commStoreAmount || 0;
  const managerRate = Number(cfg.rate_store_manager || 0);
  const adminRate    = Number(cfg.rate_admin || 0);
  const managerComm = storeAmount * managerRate / 100;
  const adminComm   = storeAmount * adminRate / 100;

   let extraCards = '';
  // ⭐ 加上 isManagement 判断，只有店长/超管/财务能看到全店店长及行政提成
  if (isManagement && managerRate > 0) {
    extraCards += `<div class="kpi-card">
      <div class="kpi-label">👔 店长提成（${managerRate}%）</div>
      <div class="kpi-value" style="font-size:20px;color:var(--purple);">¥${fmt(managerComm)}</div>
      <div class="kpi-sub">按全店业绩计提</div>
    </div>`;
  }
  if (isManagement && adminRate > 0) {
    extraCards += `<div class="kpi-card">
      <div class="kpi-label">📋 行政非销售提成（${adminRate}%）</div>
      <div class="kpi-value" style="font-size:20px;color:var(--warn);">¥${fmt(adminComm)}</div>
      <div class="kpi-sub">财务/文员等非销售岗</div>
    </div>`;
  }

  // 环比上月：提成 + 业绩两条线，缺上月数据时显示「—」
  const _prev = window._commPrev || null;
  const prevCommAmt = Number(_prev?.comm || 0);
  const prevBaseAmt = Number(_prev?.amount || 0);
  const curBaseAmt  = isManagement ? storeAmount : agg.reduce((a,b) => a + b.base_amount, 0);
  const _mom = (cur, prev) => {
    if (!prev) return { txt: '—', color: 'var(--text-5)' };
    const p = Math.round((cur - prev) / prev * 100);
    return { txt: (p >= 0 ? '↑ ' : '↓ ') + Math.abs(p) + '%', color: p >= 0 ? 'var(--success)' : '#d93025' };
  };
  const momC = _mom(total, prevCommAmt), momB = _mom(curBaseAmt, prevBaseAmt);
  const momCard = `<div class="kpi-card">
      <div class="kpi-label">📈 环比 ${_prev ? _prev.month : '上月'}</div>
      <div class="kpi-value" style="font-size:20px;color:${momC.color};">${momC.txt}</div>
      <div class="kpi-sub">业绩 ${momB.txt} · 上月提成 ¥${fmt(prevCommAmt)}</div>
    </div>`;

  box.innerHTML = ''
    + '<div class="kpi-card"><div class="kpi-label">💰 ' + (isManagement?'全店导购提成合计':'我的提成合计') + '</div><div class="kpi-value" style="font-size:22px;color:var(--success);">¥' + fmt(total) + '</div><div class="kpi-sub">' + month + ' · ' + sumCount + ' 单 · 参与 ' + people + ' 人</div></div>'
    + '<div class="kpi-card"><div class="kpi-label">⚖️ 计价提成</div><div class="kpi-value" style="font-size:20px;">¥' + fmt(cWeight) + '</div><div class="kpi-sub">按克计价（金饰）</div></div>'
    + '<div class="kpi-card"><div class="kpi-label">💎 计件提成</div><div class="kpi-value" style="font-size:20px;">¥' + fmt(cPiece) + '</div><div class="kpi-sub">按件计价（镶嵌）</div></div>'
    + '<div class="kpi-card"><div class="kpi-label">🧱 金条提成</div><div class="kpi-value" style="font-size:20px;">¥' + fmt(cGold) + '</div><div class="kpi-sub">' + (isManagement ? ('榜首 ' + (top.staff_name||'-') + ' ¥'+fmt(top.commission_amount)) : '投资金条/金豆') + '</div></div>'
    + momCard
    + extraCards;
}

function renderCommChart(agg){
  const el = document.getElementById('cCommRank');
  if(!el) return;
  if(!window.Chart){
    if (typeof ensureChartLib !== 'function') { console.warn('图表库未加载：app-shared.js 与 app-bi.js 版本不一致，请强制刷新（Ctrl+F5）'); return; }
    ensureChartLib().then(() => renderCommChart(agg)).catch(e => console.warn('图表库加载失败', e));
    return;
  }
  if(typeof Chart === 'undefined') return;
  if(typeof Chart.getChart === 'function'){
    const inst = Chart.getChart(el);
    if(inst){ try{ inst.destroy(); }catch(e){} }
  }
  if(_commChart){ try{ _commChart.destroy(); }catch(e){} _commChart = null; }

  const show = agg.slice(0, 10);
  _commChart = new Chart(el, {
    type: 'bar',
    data: {
      labels: show.map(r => r.staff_name),
      datasets: [
        { label: '计价', data: show.map(r => r.comm_weight), backgroundColor: '#1a73e8', stack: 'c' },
        { label: '计件', data: show.map(r => r.comm_piece),  backgroundColor: '#f9ab00', stack: 'c' },
        { label: '金条', data: show.map(r => r.comm_gold),   backgroundColor: '#9334e6', stack: 'c' }
      ]
    },
    options: {
      indexAxis: 'y',
      plugins: {
        title: { display: true, text: '业绩提成三轨构成（Top10）' },
        legend: { display: true, position: 'bottom' },
        tooltip: { callbacks: { footer: items => {
          if(!items || !items.length) return '';
          const r = show[items[0].dataIndex];
          if(!r) return '';
          return '合计 ¥' + fmt(r.commission_amount) + ' · ' + r.order_count + ' 单';
        } } }
      },
      scales: { x: { beginAtZero: true, stacked: true }, y: { stacked: true } },
      maintainAspectRatio: false
    }
  });
}

function renderCommTable(agg, month, isManagement){
  const box = document.getElementById('commTableBody');
  if(!box) return;
  const head = isManagement
    ? '<th>排名</th><th>顾问/岗位</th><th>角色</th><th>成交单数</th><th>计价提成</th><th>计件提成</th><th>金条提成</th><th>提成合计</th>'
    : '<th>月份</th><th>成交单数</th><th>计价提成</th><th>计件提成</th><th>金条提成</th><th>提成合计</th>';

  const catCell = v => '<td>¥' + fmt(Number(v)||0) + '</td>';
  const trs = agg.map((r, i) => {
    const commCell = '<td style="color:var(--success);font-weight:600;">¥' + fmt(r.commission_amount) + '</td>';
    if(isManagement){
      const rankVal = Number(r.rank_in_month);
      const rankNum = (!isNaN(rankVal) && rankVal > 0) ? rankVal : (i+1);
      return '<tr>'
        + '<td>' + rankNum + '</td>'
        + '<td style="font-weight:600;">' + esc(r.staff_name || '未分配') + '</td>'
        + '<td>' + esc(r.staff_role || '销售顾问') + '</td>'
        + '<td>' + (r.order_count||0) + '</td>'
        + catCell(r.comm_weight) + catCell(r.comm_piece) + catCell(r.comm_gold)
        + commCell
        + '</tr>';
    } else {
      return '<tr>'
        + '<td>' + esc(month) + '</td>'
        + '<td>' + (r.order_count||0) + '</td>'
        + catCell(r.comm_weight) + catCell(r.comm_piece) + catCell(r.comm_gold)
        + commCell
        + '</tr>';
    }
  }).join('');

  let extraRows = '';
  if (isManagement) {
    const cfg = _commCfg || {};
    const storeAmount = window._commStoreAmount || 0;
    const managerRate = Number(cfg.rate_store_manager || 0);
    const adminRate    = Number(cfg.rate_admin || 0);
    const managerComm = storeAmount * managerRate / 100;
    const adminComm   = storeAmount * adminRate / 100;

    if (managerRate > 0) {
      extraRows += '<tr style="background:#f6f3ff;">'
        + '<td>—</td>'
        + '<td style="font-weight:600;color:var(--purple);">👔 店长（' + managerRate + '%）</td>'
        + '<td>店长</td>'
        + '<td>—</td>'
        + catCell(0) + catCell(0) + catCell(0)
        + '<td style="color:var(--purple);font-weight:600;">¥' + fmt(managerComm) + '</td>'
        + '</tr>';
    }
    if (adminRate > 0) {
      extraRows += '<tr style="background:#fff7ed;">'
        + '<td>—</td>'
        + '<td style="font-weight:600;color:var(--warn);">📋 行政非销售（' + adminRate + '%）</td>'
        + '<td>行政</td>'
        + '<td>—</td>'
        + catCell(0) + catCell(0) + catCell(0)
        + '<td style="color:var(--warn);font-weight:600;">¥' + fmt(adminComm) + '</td>'
        + '</tr>';
    }
  }

  box.innerHTML = '<table class="data-table" style="width:100%;border-collapse:collapse;font-size:13px;">'
    + '<thead><tr style="background:var(--bg);color:var(--text-2);">' + head + '</tr></thead>'
    + '<tbody>' + trs + extraRows + '</tbody></table>';
}

async function exportCommissionReport(){
  if (window.exportingCommission) { toast("导出任务正在处理中，请不要重复点击", "warning"); return; }
  if (typeof checkPermission === 'function' && !checkPermission('report_export_commission_report')) {
    toast('权限不足，禁止导出提成报表', 'error'); return;
  }

  const sel = document.getElementById('commMonthSel');
  const ym = sel?.value;
  if(!ym){ toast('请先选择要导出的报表月份','warning'); return; }

  toast('正在生成数据，请稍候...', 'warning');
  window.exportingCommission = true;
  try {
    const data = await _callAppApi({ module: 'report', action: 'export_commission_report', year_month: ym });
    if (!data || !data.success || !data.csvContent) {
      toast(data?.error || '导出请求失败', 'error'); return;
    }
    const blob = new Blob([data.csvContent], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = data.filename || ('提成报表_' + ym + '.csv');
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast("提成报表导出成功", "success");
  } catch(err) {
    console.error("[提成导出] 异常：", err);
    toast('导出异常：' + err.message, 'error');
  } finally { window.exportingCommission = false; }
}

function renderExportCommBtn(){ renderSuperAdminBtn('exportCommBtn', '📥 导出提成报表', 'exportCommissionReport()'); }