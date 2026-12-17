// ==========================================
// app-bi-reports.js - BI 报表与团队动态
// 待开发池分布、业绩提成报表、团队跟进动态、报表导出
// 2026-12-16 由 app-order.js 机械拆分：代码原样搬运，未改逻辑。
// ==========================================

// ===== 待开发池分布 =====
let _recCommRaw = [];        // 最近一次「回收提成」读取到的回收单原始行，供下钻复用
let _recCommRawMonth = '';   // 上面这批行对应的月份
// 2337 位客户里两千多位从没成交过，真正的瓶颈是「这批人怎么分批派出去」，不是再多画一张饼图。
// 按来源分组，并标出「其中从未跟进」的人数——这批才是最该先打的。
function renderDevPoolCard(devRows, followCustIds){
  const box = document.getElementById('biDevPoolBody');
  const hint = document.getElementById('biDevPoolHint');
  if (!box) return;
  const rows = devRows || [];
  if (!rows.length) {
    box.innerHTML = '<div class="empty-state"><div class="empty-text">当前视角下没有待开发客户</div></div>';
    if (hint) hint.textContent = '';
    return;
  }
  const map = new Map();
  rows.forEach(r => {
    const k = r.source || '未填写';
    const o = map.get(k) || { n: 0, noFollow: 0, ids: [] };
    o.n++;
    o.ids.push(r.id);
    if (!followCustIds || !followCustIds.has(String(r.id))) o.noFollow++;
    map.set(k, o);
  });
  const list = [...map.entries()].sort((a, b) => b[1].n - a[1].n);
  const total = rows.length;
  const noFollowAll = rows.reduce((s, r) => s + ((!followCustIds || !followCustIds.has(String(r.id))) ? 1 : 0), 0);
  if (hint) hint.textContent = `共 ${total} 位未成交，其中从未跟进 ${noFollowAll} 位；点「查看」按来源下钻`;

  box.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:13px;">
    <thead><tr style="background:#f7f8fa;">
      <th style="text-align:left;padding:8px 10px;">来源</th>
      <th style="text-align:right;padding:8px 10px;">待开发人数</th>
      <th style="text-align:right;padding:8px 10px;">占待开发池</th>
      <th style="text-align:right;padding:8px 10px;">其中从未跟进</th>
      <th style="text-align:right;padding:8px 10px;"></th>
    </tr></thead>
    <tbody>${list.map(([src, o]) => `<tr style="border-top:1px solid var(--line-3);">
      <td style="padding:8px 10px;">${esc(src)}</td>
      <td style="padding:8px 10px;text-align:right;font-weight:600;">${o.n}</td>
      <td style="padding:8px 10px;text-align:right;color:var(--text-6);">${(o.n / total * 100).toFixed(1)}%</td>
      <td style="padding:8px 10px;text-align:right;color:${o.noFollow ? 'var(--warn)' : 'var(--text-6)'};">${o.noFollow || '—'}</td>
      <td style="padding:8px 10px;text-align:right;"><button class="link-btn blue" style="font-size:12px;" onclick="drillDevPool('${jsAttr(src)}')">查看</button></td>
    </tr>`).join('')}</tbody></table>`;

  // 「未填写」没法用 source 条件筛（客户页把它当「不过滤」），保留 id 集合供下钻用
  window._biDevPoolIds = Object.fromEntries(list.map(([s, o]) => [s, o.ids]));
}

// 按来源下钻
function drillDevPool(src){
  if (src === '未填写') {
    const ids = (window._biDevPoolIds || {})['未填写'] || [];
    if (!ids.length) { toast('这批客户没有可下钻的记录', 'warning'); return; }
    drillToCustomers({ ids, label: '待开发 · 未填写来源' });
    return;
  }
  drillToCustomers({ group: 'dev', source: src, label: '待开发 · ' + src });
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
  const head = ['排名','员工','角色','订单数','业绩额','计价提成','计件提成','金条提成','回收提成','提成合计（含回收）',(window._commPrev?.month || '上月') + '提成','环比'];
  const lines = [head.join(',')];
  rows.sort((a, b) => (b.commission_amount + Number(b.recycle_comm || 0)) - (a.commission_amount + Number(a.recycle_comm || 0))).forEach((r, i) => {
    const rec = Number(r.recycle_comm || 0);
    const prev = Number(prevMap[String(r.staff_user_id)] || 0);
    const mom = prev > 0 ? Math.round((r.commission_amount - prev) / prev * 100) + '%' : '—';
    lines.push([
      i + 1, q(r.staff_name), q(r.staff_role), r.order_count,
      r.base_amount.toFixed(2), r.comm_weight.toFixed(2), r.comm_piece.toFixed(2), r.comm_gold.toFixed(2), rec.toFixed(2), (r.commission_amount + rec).toFixed(2),
      prev.toFixed(2), mom
    ].join(','));
  });
  const totalComm = rows.reduce((s, r) => s + r.commission_amount, 0);
  const totalRec  = rows.reduce((s, r) => s + Number(r.recycle_comm || 0), 0);
  const totalBase = rows.reduce((s, r) => s + r.base_amount, 0);
  lines.push(['合计', '', '', rows.reduce((s, r) => s + r.order_count, 0), totalBase.toFixed(2), '', '', '', totalRec.toFixed(2), (totalComm + totalRec).toFixed(2), '', ''].join(','));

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


/**
 * 旧料回收提成分摊拆解：一张单拆成「谁拿多少钱」。
 * 口径与 app-recycle.js 的 _rcSplitComm 完全一致：
 *  - 没有 commission_shares（老单 / 单人）= 全额给经办人
 *  - 有分摊则按比例拆，**零头一律归经办人**（不是给最后一行），
 *    这样「三人平分 33.34/33.33/33.33」多出来的 1 分钱落在收料的人身上
 * 返回 [{ staff_user_id, ratio, comm }]
 */
function _splitRecycleComm(r) {
  const total = Number(r.commission_amount) || 0;
  const arr = (r && Array.isArray(r.commission_shares)) ? r.commission_shares : [];
  if (!arr.length) return [{ staff_user_id: r.staff_user_id, ratio: 100, comm: total }];
  const ownerId = String(r.staff_user_id || '');
  let ownerIdx = arr.findIndex(x => String(x.staff_user_id || '') === ownerId);
  if (ownerIdx < 0) ownerIdx = 0;
  const out = arr.map(x => ({ staff_user_id: x.staff_user_id, ratio: Number(x.ratio) || 0, comm: 0 }));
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
 * 旧料回收提成：取当月独立回收单（gold_recycle_orders）并按顾问汇总。
 * 走的是基表而不是视图，这样 RLS 才会生效——销售只能看到自己经办的回收单。
 * 失败时返回 null（多半是没读到该表的权限），由界面给出提示，不影响主报表。
 */
async function _loadRecycleComm(month) {
  const [y, m] = month.split('-').map(Number);
  const start = month + '-01';
  const nextD = new Date(y, m, 1);
  const end = nextD.getFullYear() + '-' + pad2(nextD.getMonth() + 1) + '-01';
  try {
    const { data, error } = await db.from('gold_recycle_orders')
      .select('id, order_no, customer_name, staff_user_id, commission_amount, commission_shares, total_weight, total_amount, pay_method, recycle_date')
      .eq('is_deleted', false)
      .gte('recycle_date', start).lt('recycle_date', end);
    if (error) throw error;
    _recCommRaw = data || [];
    _recCommRawMonth = month;
    const map = {};
    (data || []).forEach(r => {
      // 提成按分摊比例拆给每个人；克重/金额仍只算经办人（纯收购不产生销售业绩）
      _splitRecycleComm(r).forEach(x => {
        const k = String(x.staff_user_id || '');
        if (!k) return;
        const o = map[k] || (map[k] = { comm: 0, cnt: 0, weight: 0 });
        o.comm += x.comm;
      });
      const ko = String(r.staff_user_id || '');
      if (ko) {
        const oo = map[ko] || (map[ko] = { comm: 0, cnt: 0, weight: 0 });
        oo.cnt += 1;
        oo.weight += Number(r.total_weight || 0);
      }
    });
    return map;
  } catch (e) {
    console.warn('[BI] 旧料回收提成读取失败（可能当前账号没有该表读取权限）', e.message);
    return null;
  }
}

/** 把回收提成合并进提成行；只做回收、没做销售单的顾问也会补一行（销售视角按本人过滤，管理岗按顾问筛选过滤） */
function _attachRecycleComm(rows, map, month, isManagement, selUid) {
  rows.forEach(r => { r.recycle_comm = 0; r.recycle_cnt = 0; r.recycle_weight = 0; });
  if (!map) return;
  const myId = String((typeof me !== 'undefined' && me && me.id) || '');
  let keys = isManagement ? Object.keys(map) : Object.keys(map).filter(k => k === myId);
  // 顶部锁定了某个顾问时，不能把别人的回收提成也补进来（否则每月冒出不同的人）
  if (selUid) keys = keys.filter(k => String(k) === String(selUid));
  const nameOf = k => {
    const s = (typeof _staffRows !== 'undefined' && _staffRows ? _staffRows : []).find(x => String(x.user_id) === String(k));
    return (s && (s.full_name || s.name)) || '未分配';
  };
  rows.forEach(r => {
    const v = map[String(r.staff_user_id)];
    if (!v) return;
    r.recycle_comm = v.comm; r.recycle_cnt = v.cnt; r.recycle_weight = v.weight;
  });
  const has = new Set(rows.map(r => String(r.staff_user_id)));
  keys.forEach(k => {
    if (has.has(k)) return;
    const v = map[k];
    rows.push({
      staff_user_id: k, staff_name: nameOf(k), staff_role: '销售顾问', year_month: month,
      comm_weight: 0, comm_piece: 0, comm_gold: 0,
      item_weight: 0, item_piece: 0, item_gold: 0,
      item_amount: 0, base_amount: 0, item_points_amount: 0,
      commission_amount: 0, order_count: 0,
      recycle_comm: v.comm, recycle_cnt: v.cnt, recycle_weight: v.weight
    });
  });
}

/* ================== 回收明细下钻 ================== */
/**
 * 取某人某月的独立回收单明细（含他作为分摊人参与的单）。
 * 走基表 + 客户端过滤：管理岗 RLS 放行全部，销售 RLS 放行本人经办或本人分摊的单。
 */
async function _fetchRecycleOrdersOf(staffUid, month) {
  const [y, m] = month.split('-').map(Number);
  const start = month + '-01';
  const nextD = new Date(y, m, 1);
  const end = nextD.getFullYear() + '-' + pad2(nextD.getMonth() + 1) + '-01';
  const { data, error } = await db.from('gold_recycle_orders')
    .select('id, order_no, customer_name, staff_user_id, total_weight, total_amount, commission_amount, commission_shares, pay_method, recycle_date')
    .eq('is_deleted', false)
    .gte('recycle_date', start).lt('recycle_date', end)
    .order('recycle_date', { ascending: true });
  if (error) throw error;
  return (data || []).filter(r => _isRecycleMine(r, staffUid));
}

/** 这张回收单跟某个人有没有关系：经办人 或 分摊人 */
function _isRecycleMine(r, staffUid) {
  const uid = String(staffUid);
  if (String(r.staff_user_id || '') === uid) return true;
  return Array.isArray(r.commission_shares)
    && r.commission_shares.some(x => String(x.staff_user_id || '') === uid);
}

/** 点提成报表里的「回收提成」金额 → 弹出这个月的回收单明细 */
window.showRecycleDrilldown = async function (staffUid, month) {
  if (!staffUid || !month) return;
  const s = (typeof _staffRows !== 'undefined' && _staffRows ? _staffRows : [])
    .find(x => String(x.user_id) === String(staffUid));
  const who = (s && (s.full_name || s.name)) || '未分配';
  openModal('回收明细 · ' + who + ' · ' + month,
    '<div style="padding:24px;text-align:center;color:var(--text-5);">加载中...</div>');

  let rows = [];
  try {
    // 月份没变就直接用报表刚读过的那批，省一次请求
    if (_recCommRawMonth === month && _recCommRaw.length) {
      rows = _recCommRaw.filter(r => _isRecycleMine(r, staffUid));
    } else {
      rows = await _fetchRecycleOrdersOf(staffUid, month);
    }
  } catch (e) {
    document.getElementById('modalBody').innerHTML =
      '<div style="padding:24px;color:var(--danger);">读取回收单失败：' + esc(e.message || e) + '</div>';
    return;
  }

  if (!rows.length) {
    document.getElementById('modalBody').innerHTML =
      '<div style="padding:30px;text-align:center;color:var(--text-5);">' + month + ' 该顾问没有独立回收单</div>';
    return;
  }

  // 分摊单只算这个人那一份：拆法与总表完全一致（_splitRecycleComm），零头归经办人
  const shareOf = r => {
    const arr = Array.isArray(r.commission_shares) ? r.commission_shares : [];
    const total = Number(r.commission_amount) || 0;
    if (!arr.length) return { comm: total, ratio: 100, shared: false };
    const one = _splitRecycleComm(r).find(x => String(x.staff_user_id) === String(staffUid));
    if (!one) return { comm: 0, ratio: 0, shared: true };
    return { comm: one.comm, ratio: one.ratio, shared: true };
  };

  const tot = rows.reduce((a, r) => ({
    w: a.w + (Number(r.total_weight) || 0),
    amt: a.amt + (Number(r.total_amount) || 0),
    comm: a.comm + shareOf(r).comm
  }), { w: 0, amt: 0, comm: 0 });

  const th = t => '<th style="padding:8px 10px;font-size:12px;color:var(--text-7);background:var(--bg);white-space:nowrap;">' + t + '</th>';
  const body = rows.map(r => {
    const sp = shareOf(r);
    const commCell = '¥' + fmt(sp.comm)
      + (sp.shared ? '<div style="font-size:10px;font-weight:400;color:var(--purple);">分摊 ' + sp.ratio + '%</div>' : '');
    return '<tr>'
    + '<td style="padding:8px 10px;font-size:12px;font-family:monospace;">'
    +   '<a href="javascript:void(0)" style="color:var(--primary);text-decoration:underline dotted;" title="跳到旧料回收页定位这张单" '
    +     'onclick="gotoRecycleOrder(' + Number(r.id) + ',\'' + esc(r.recycle_date || '') + '\')">' + esc(r.order_no || '-') + '</a>'
    + '</td>'
    + '<td style="padding:8px 10px;font-size:12px;color:var(--text-7);">' + esc(r.recycle_date || '-') + '</td>'
    + '<td style="padding:8px 10px;font-size:12px;">' + esc(r.customer_name || '散客') + '</td>'
    + '<td style="padding:8px 10px;font-size:12px;text-align:right;color:#b45309;font-weight:600;">' + Number(r.total_weight || 0).toFixed(2) + ' g</td>'
    + '<td style="padding:8px 10px;font-size:12px;text-align:right;color:var(--danger);font-weight:600;">¥' + fmt(r.total_amount) + '</td>'
    + '<td style="padding:8px 10px;font-size:12px;color:var(--text-7);">' + esc(r.pay_method || '-') + '</td>'
    + '<td style="padding:8px 10px;font-size:12px;text-align:right;color:var(--success);font-weight:600;">' + commCell + '</td>'
    + '</tr>';
  }).join('');

  document.getElementById('modalBody').innerHTML = `
    <div style="padding:4px 2px 10px;font-size:12px;color:var(--text-5);">
      共 ${rows.length} 笔独立回收单（不含订单里的随单回收料，那部分计 0 提成）
    </div>
    <div style="overflow-x:auto;border:1px solid var(--border);border-radius:8px;">
      <table style="width:100%;border-collapse:collapse;">
        <thead><tr>${th('回收单号')}${th('日期')}${th('客户')}${th('克重')}${th('回收金额')}${th('支付方式')}${th('提成')}</tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr style="background:var(--bg);">
          <td colspan="3" style="padding:8px 10px;font-size:12px;font-weight:700;">合计（${rows.length} 笔）</td>
          <td style="padding:8px 10px;font-size:12px;text-align:right;font-weight:700;color:#b45309;">${tot.w.toFixed(2)} g</td>
          <td style="padding:8px 10px;font-size:12px;text-align:right;font-weight:700;color:var(--danger);">¥${fmt(tot.amt)}</td>
          <td></td>
          <td style="padding:8px 10px;font-size:12px;text-align:right;font-weight:700;color:var(--success);">¥${fmt(tot.comm)}</td>
        </tr></tfoot>
      </table>
    </div>`;
};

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
  // 顶部「顾问筛选」：管理岗选中某个顾问后，提成报表要跟着只看这一个人，
  // 否则会出现「选了王赛晓、表里却是全店/混着别人回收提成」的乱象
  const selUid = (document.getElementById('biStaff')?.value || '').trim();
  const summaryBox = document.getElementById('commSummary');
  const tableBody  = document.getElementById('commTableBody');
  const chartDom   = document.getElementById('cCommRank');

  const _commSpan = isManagement ? 9 : 7;
  if (summaryBox) summaryBox.innerHTML = '<div class="empty-state"><div class="empty-text">数据计算中...</div></div>';
  if (chartDom)   chartDom.innerHTML   = '<div class="empty-state"><div class="empty-text" style="margin-top:80px;">图表绘制中...</div></div>';
  if (tableBody)  tableBody.innerHTML  = '<tr><td colspan="' + _commSpan + '" style="text-align:center;padding:30px;color:var(--text-5);">加载数据中...</td></tr>';

  try {
    const _prevMonth = (() => { const [y, m] = month.split('-').map(Number); const d = new Date(y, m - 2, 1); return d.getFullYear() + '-' + pad2(d.getMonth() + 1); })();
    // 上月数据并行取：一份给「环比」卡片和排行导出，失败也不影响主报表
    const _prevP = _callAppApi({ module: 'report', action: 'get_commission_report', year_month: _prevMonth })
      .catch(() => null);
    // 旧料回收提成并行取（独立回收单计提；订单里以旧换新的回收料不计提成，只算克重）
    const _recP = _loadRecycleComm(month);

    const resp = await _callAppApi({ module: 'report', action: 'get_commission_report', year_month: month });
    if (!resp || !Array.isArray(resp.list)) throw new Error('后端返回数据格式异常（缺少 list 字段）');
    const data = resp.list;

    const agg = aggregateCommission(data);
    // 把回收提成挂到顾问行上：只有回收单、没有销售单的顾问也要出现，否则提成会漏人
    const recRes = await _recP;
    window._commRecycleOk = (recRes !== null);
    _attachRecycleComm(agg, recRes, month, isManagement, selUid);
    _commLastRows = agg;

    const prevResp = await _prevP;
    const _prevAllRaw = (prevResp && Array.isArray(prevResp.list)) ? prevResp.list : [];
    // 环比也必须跟着筛选走，否则「本月某人」对「上月全店」，环比数字胡说八道
    const _prevAll = (isManagement && selUid)
      ? _prevAllRaw.filter(r => String(r.staff_user_id) === String(selUid))
      : _prevAllRaw;
    window._commPrev = (!isManagement && me)
      ? {
          month: _prevMonth,
          storeAmount: 0,
          comm: _prevAllRaw.filter(r => String(r.staff_user_id) === String(me.id)).reduce((s, r) => s + Number(r.commission_amount || 0), 0),
          amount: _prevAllRaw.filter(r => String(r.staff_user_id) === String(me.id)).reduce((s, r) => s + Number(r.base_amount || 0), 0)
        }
      : {
          month: _prevMonth,
          storeAmount: _prevAll.reduce((s, r) => s + Number(r.base_amount || 0), 0),
          comm: _prevAll.reduce((s, r) => s + Number(r.commission_amount || 0), 0),
          amount: _prevAll.reduce((s, r) => s + Number(r.base_amount || 0), 0)
        };
    // 每位员工的上月提成，供表格/导出算环比
    window._commPrevByStaff = {};
    _prevAllRaw.forEach(r => { const k = String(r.staff_user_id); window._commPrevByStaff[k] = (window._commPrevByStaff[k] || 0) + Number(r.commission_amount || 0); });

    const { data: cfgRow } = await db.from('commission_settings').select('*').eq('id', 1).maybeSingle();
    _commCfg = cfgRow || {};

    // 全店业绩基数只有管理岗算店长/行政提成时才用得到（那两张卡片仅管理岗显示）。
    // 非管理岗一律置 0，避免把全店 base_amount 挂到全局变量上被销售从控制台读到。
    // 注意这里用未筛选的 data：管理岗在下拉框锁定某个顾问时，店长提成仍应按全店业绩计提。
    window._commStoreAmount = isManagement
      ? (data || []).reduce((s, r) => s + (Number(r.base_amount) || 0), 0)
      : 0;

    if (!agg.length) {
      const emptyHtml = '<tr><td colspan="' + _commSpan + '" style="text-align:center;padding:30px;color:var(--text-5);">' + month + ' 暂无业绩提成数据</td></tr>';
      if (summaryBox) summaryBox.innerHTML = '';
      if (tableBody)  tableBody.innerHTML  = emptyHtml;
      if (_commChart) { try { _commChart.destroy(); } catch (e) {} _commChart = null; }
      if (chartDom)   chartDom.innerHTML   = '<div class="empty-state"><div class="empty-text" style="margin-top:80px;">暂无数据</div></div>';
      return;
    }

    renderCommSummary(agg, month, isManagement, _commCfg, selUid);
    renderCommChart(agg);
    renderCommTable(agg, month, isManagement, selUid);

  } catch (err) {
    console.error('提成报表加载失败:', err);
    if (summaryBox) summaryBox.innerHTML = '';
    if (tableBody)  tableBody.innerHTML  = '<tr><td colspan="' + _commSpan + '" style="text-align:center;padding:30px;color:red;">加载失败：' + esc(err.message) + '</td></tr>';
    if (chartDom)   chartDom.innerHTML   = '<div class="empty-state"><div class="empty-text" style="margin-top:80px;color:red;">图表加载失败</div></div>';
  }
}

function renderCommSummary(agg, month, isManagement, cfg = {}, selUid = ''){
  const box = document.getElementById('commSummary');
  if(!box) return;
  // 锁定了某个顾问时，店长/行政提成属于全店口径，不该混进这个人的合计里
  const scoped = !!selUid;
  const total = agg.reduce((a,b) => a + b.commission_amount, 0);
  const cWeight = agg.reduce((a,b) => a + b.comm_weight, 0);
  const cPiece  = agg.reduce((a,b) => a + b.comm_piece,  0);
  const cGold   = agg.reduce((a,b) => a + b.comm_gold,   0);
  const sumCount = agg.reduce((a,b) => a + b.order_count, 0);
  const recTotal  = agg.reduce((a,b) => a + (b.recycle_comm || 0), 0);
  const recCnt    = agg.reduce((a,b) => a + (b.recycle_cnt || 0), 0);
  const recWeight = agg.reduce((a,b) => a + (b.recycle_weight || 0), 0);
  const grand = total + recTotal;
  const people = isManagement ? agg.length : 1;
  const top = agg[0];

  const storeAmount = window._commStoreAmount || 0;
  const managerRate = Number(cfg.rate_store_manager || 0);
  const adminRate    = Number(cfg.rate_admin || 0);
  // 三轨费率原样展示，方便对账时一眼看出金条为什么比计价低
  const weightRate = Number(cfg.rate_by_weight || 0);
  const pieceRate  = Number(cfg.rate_by_piece || 0);
  const goldRate   = Number(cfg.rate_by_gold || 0);
  const managerComm = storeAmount * managerRate / 100;
  const adminComm   = storeAmount * adminRate / 100;

   let extraCards = '';
  // ⭐ 加上 isManagement 判断，只有店长/超管/财务能看到全店店长及行政提成
  if (isManagement && !scoped && managerRate > 0) {
    extraCards += `<div class="kpi-card">
      <div class="kpi-label">👔 店长提成（${managerRate}%）</div>
      <div class="kpi-value" style="font-size:20px;color:var(--purple);">¥${fmt(managerComm)}</div>
      <div class="kpi-sub">按全店业绩计提</div>
    </div>`;
  }
  if (isManagement && !scoped && adminRate > 0) {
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
    + '<div class="kpi-card"><div class="kpi-label">💰 ' + (scoped ? '所选顾问提成合计（含回收）' : (isManagement?'全店提成合计（含回收）':'我的提成合计（含回收）')) + '</div><div class="kpi-value" style="font-size:22px;color:var(--success);">¥' + fmt(grand) + '</div><div class="kpi-sub">' + month + ' · 销售 ¥' + fmt(total) + ' + 回收 ¥' + fmt(recTotal) + ' · ' + sumCount + ' 单 · 参与 ' + people + ' 人</div></div>'
    + '<div class="kpi-card"><div class="kpi-label">♻️ 旧料回收提成</div><div class="kpi-value" style="font-size:20px;color:#16a34a;">¥' + fmt(recTotal) + '</div><div class="kpi-sub">' + (window._commRecycleOk === false ? '⚠️ 读取失败（可能无回收单权限）' : (recCnt + ' 单 · ' + recWeight.toFixed(2) + ' g · 按克计提')) + '</div></div>'
    + '<div class="kpi-card"><div class="kpi-label">⚖️ 计价提成</div><div class="kpi-value" style="font-size:20px;">¥' + fmt(cWeight) + '</div><div class="kpi-sub">按克计价（费率 ' + weightRate + '%）</div></div>'
    + '<div class="kpi-card"><div class="kpi-label">💎 计件提成</div><div class="kpi-value" style="font-size:20px;">¥' + fmt(cPiece) + '</div><div class="kpi-sub">按件计价（费率 ' + pieceRate + '%）</div></div>'
    + '<div class="kpi-card"><div class="kpi-label">🧱 金条提成</div><div class="kpi-value" style="font-size:20px;">¥' + fmt(cGold) + '</div><div class="kpi-sub">金条按 ' + goldRate + '% 计提（与计价 ' + weightRate + '% 不同）</div><div class="kpi-sub" style="color:var(--text-5);">' + (isManagement ? ('榜首 ' + (top.staff_name||'-') + ' ¥'+fmt(top.commission_amount)) : '投资金条/金豆') + '</div></div>'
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
        { label: '金条', data: show.map(r => r.comm_gold),   backgroundColor: '#9334e6', stack: 'c' },
        { label: '回收', data: show.map(r => Number(r.recycle_comm || 0)), backgroundColor: '#16a34a', stack: 'c' }
      ]
    },
    options: {
      indexAxis: 'y',
      plugins: {
        title: { display: true, text: '提成构成（Top10，含旧料回收）' },
        legend: { display: true, position: 'bottom' },
        tooltip: { callbacks: { footer: items => {
          if(!items || !items.length) return '';
          const r = show[items[0].dataIndex];
          if(!r) return '';
          const rec = Number(r.recycle_comm || 0);
          return '合计 ¥' + fmt(r.commission_amount + rec) + ' · ' + r.order_count + ' 单' + (rec > 0 ? ' · 回收 ¥' + fmt(rec) : '');
        } } }
      },
      scales: { x: { beginAtZero: true, stacked: true }, y: { stacked: true } },
      maintainAspectRatio: false
    }
  });
}

function renderCommTable(agg, month, isManagement, selUid = ''){
  const box = document.getElementById('commTableBody');
  if(!box) return;
  const scoped = !!selUid;
  const head = isManagement
    ? '<th>排名</th><th>顾问/岗位</th><th>角色</th><th>成交单数</th><th>计价提成</th><th>计件提成</th><th>金条提成</th><th>回收提成</th><th>提成合计</th>'
    : '<th>月份</th><th>成交单数</th><th>计价提成</th><th>计件提成</th><th>金条提成</th><th>回收提成</th><th>提成合计</th>';

  const catCell = v => '<td>¥' + fmt(Number(v)||0) + '</td>';
  // 回收提成有金额就做成可点的链接：点开看这个月这个人到底是哪几张回收单
  const recCell = (uid, ym, comm, cnt) => {
    const v = Number(comm) || 0;
    if (v <= 0 && !Number(cnt || 0)) return '<td style="color:#16a34a;">¥' + fmt(0) + '</td>';
    return '<td style="color:#16a34a;"><a href="javascript:void(0)" style="color:#16a34a;text-decoration:underline dotted;" '
      + 'title="查看回收单明细" onclick="showRecycleDrilldown(\'' + esc(String(uid || '')) + '\',\'' + esc(String(ym || '')) + '\')">¥'
      + fmt(v) + '</a></td>';
  };
  const trs = agg.map((r, i) => {
    const recComm = Number(r.recycle_comm || 0);
    const ym = r.year_month || month;
    const commCell = '<td style="color:var(--success);font-weight:600;">¥' + fmt(r.commission_amount + recComm) + '</td>';
    if(isManagement){
      const rankVal = Number(r.rank_in_month);
      const rankNum = (!isNaN(rankVal) && rankVal > 0) ? rankVal : (i+1);
      return '<tr>'
        + '<td>' + rankNum + '</td>'
        + '<td style="font-weight:600;">' + esc(r.staff_name || '未分配') + '</td>'
        + '<td>' + esc(r.staff_role || '销售顾问') + '</td>'
        + '<td>' + (r.order_count||0) + '</td>'
        + catCell(r.comm_weight) + catCell(r.comm_piece) + catCell(r.comm_gold)
        + recCell(r.staff_user_id, ym, recComm, r.recycle_cnt)
        + commCell
        + '</tr>';
    } else {
      return '<tr>'
        + '<td>' + esc(ym) + '</td>'
        + '<td>' + (r.order_count||0) + '</td>'
        + catCell(r.comm_weight) + catCell(r.comm_piece) + catCell(r.comm_gold)
        + recCell(r.staff_user_id, ym, recComm, r.recycle_cnt)
        + commCell
        + '</tr>';
    }
  }).join('');

  let extraRows = '';
  if (isManagement && !scoped) {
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
        + catCell(0) + catCell(0) + catCell(0) + catCell(0)
        + '<td style="color:var(--purple);font-weight:600;">¥' + fmt(managerComm) + '</td>'
        + '</tr>';
    }
    if (adminRate > 0) {
      extraRows += '<tr style="background:#fff7ed;">'
        + '<td>—</td>'
        + '<td style="font-weight:600;color:var(--warn);">📋 行政非销售（' + adminRate + '%）</td>'
        + '<td>行政</td>'
        + '<td>—</td>'
        + catCell(0) + catCell(0) + catCell(0) + catCell(0)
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

/* ===== 团队跟进动态（店长 / 超管） =====
   销售在 360 画像里记的每条跟进都落在 followups 表，但以前只有他自己（或点开画像的人）看得到。
   店长想知道「今天谁跟了谁、聊了什么」，只能一个个客户点进去翻——等于没有管理视角。
   这里按时间把它摊成一条动态流：谁 → 谁、什么方式、说了什么、下一步。 */
function _tfStaffName(uid){
  const s = (_staffRows || []).find(x => String(x[S.sUserId]) === String(uid));
  return s ? (s[S.sName] || '未命名') : '—';
}

async function loadTeamFollowFeed(staffArg, rangeArg){
  const panel = document.getElementById('biTeamFeed');
  if (!panel) return;
  // 超管 / 店长 / 财务都能看（与 followups 的读权限策略保持一致）
  if (!((typeof isAdmin === 'function' && isAdmin()) || (typeof isFinance === 'function' && isFinance()))) { panel.style.display = 'none'; return; }
  panel.style.display = '';

  const sel = document.getElementById('tfStaff');
  if (sel && sel.options.length <= 1) {
    (_staffRows || [])
      .filter(s => ['销售顾问', '店长'].includes(s[S.sRole]))
      .forEach(s => {
        const o = document.createElement('option');
        o.value = s[S.sUserId]; o.textContent = s[S.sName];
        sel.appendChild(o);
      });
  }
  const rangeSel = document.getElementById('tfRange');
  const days = Number(rangeArg != null ? rangeArg : ((rangeSel && rangeSel.value) != null ? rangeSel.value : 7)) || 0;
  const staffId = staffArg != null ? staffArg : ((sel && sel.value) || '');

  const body = document.getElementById('tfBody');
  const sumBox = document.getElementById('tfSummary');
  if (body) body.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-5);font-size:13px;">加载中...</div>';

  const since = new Date(); since.setDate(since.getDate() - days);
  const sinceStr = localDateStr(since);

  try {
    // 用 * 而不是列枚举：这张表的列名改过（source / remind_date 曾经不存在），
    // 一列写错整块就报「column does not exist」，不如全取回来前端挑。
    let q = db.from(S.visit)
      .select('*')
      .gte('visit_date', sinceStr)
      .order('created_at', { ascending: false })
      .limit(400);
    if (staffId) q = q.eq('created_by', staffId);
    const { data, error } = await q;
    if (error) throw error;
    // 售后自动生成的流水（内容以「【售后】」开头、描述为空会落成「无备注」）不是销售主动跟进，
    // 会淹没在动态里；但只要客户当场说了问题，店长就该看到，所以「有备注的」留下来并单独标色。
    const rows = (data || []).filter(Boolean).filter(r => {
      if (String(r.type || '') !== '售后接待') return true;
      return !/无备注\s*$/.test(String(r.content || '').trim());
    });

    const ids = [...new Set(rows.map(r => Number(r.customer_id)).filter(Boolean))];
    const cmap = {};
    for (let i = 0; i < ids.length; i += 200) {
      const { data: cs, error: ce } = await db.from(S.cust).select('id,name,phone,owner_id').in('id', ids.slice(i, i + 200));
      if (ce) { console.warn('跟进动态客户名补全失败', ce.message); break; }
      (cs || []).forEach(c => { cmap[c.id] = c; });
    }

    renderTeamFollowFeed(rows, cmap, days);
  } catch (e) {
    if (sumBox) sumBox.innerHTML = '';
    if (body) body.innerHTML = `<div style="padding:16px;background:var(--warn-bg);color:var(--warn);border-radius:8px;font-size:13px;line-height:1.7;">
      读取跟进记录失败：${esc(e && e.message || e)}<br>
      如果店长只看到自己的记录，是 followups 表的读取权限没放开，执行 db/fix_followups_read_managers_20261216.sql 即可。
    </div>`;
  }
}

function renderTeamFollowFeed(rows, cmap, days){
  const body = document.getElementById('tfBody');
  const sumBox = document.getElementById('tfSummary');
  if (!body) return;
  const list = rows || [];
  if (!list.length) {
    body.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-5);font-size:13px;">${days ? `近 ${days} 天` : '今天'}还没有跟进记录</div>`;
    if (sumBox) sumBox.innerHTML = '';
    return;
  }

  const custCnt = new Set(list.map(r => String(r.customer_id))).size;
  const staffCnt = new Set(list.map(r => String(r.created_by))).size;
  const typeCnt = {};
  list.forEach(r => { const t = r.type || '跟进'; typeCnt[t] = (typeCnt[t] || 0) + 1; });
  const typeTxt = Object.entries(typeCnt).sort((a, b) => b[1] - a[1]).slice(0, 4).map(x => `${x[0]} ${x[1]}`).join(' · ');
  const card = (label, val, sub) => `<div style="flex:1;min-width:110px;background:var(--bg);border-radius:10px;padding:10px 12px;">
      <div style="font-size:11px;color:var(--text-6);">${label}</div>
      <div style="font-size:19px;font-weight:700;color:var(--text);line-height:1.5;">${val}</div>
      <div style="font-size:11px;color:var(--text-5);">${sub || ''}</div></div>`;
  if (sumBox) sumBox.innerHTML = card('跟进记录', list.length + ' 条', typeTxt) + card('涉及客户', custCnt + ' 人', '去重') + card('参与顾问', staffCnt + ' 人', '')
    + (list.some(r => String(r.type || '') === '售后接待') ? card('售后留意', list.filter(r => String(r.type || '') === '售后接待').length + ' 条', '客户当场有诉求') : '');

  const todayStr = localDateStr(new Date());
  const yStr = localDateStr(new Date(Date.now() - 86400000));
  const dayLabel = d => !d ? '日期未知' : (d === todayStr ? '今天' : (d === yStr ? '昨天' : d));
  const groups = {};
  list.forEach(r => {
    const d = String(r.visit_date || r.created_at || '').slice(0, 10);
    (groups[d] = groups[d] || []).push(r);
  });

  body.innerHTML = Object.keys(groups).sort((a, b) => (a < b ? 1 : -1)).map(d => `
    <div style="margin-bottom:14px;">
      <div style="font-size:12px;font-weight:700;color:var(--text-6);margin-bottom:6px;position:sticky;top:0;background:var(--bg);padding:4px 0;z-index:1;">${dayLabel(d)}<span style="font-weight:400;color:var(--text-5);margin-left:6px;">${groups[d].length} 条</span></div>
      ${groups[d].map(r => {
        const c = cmap[r.customer_id] || {};
        const nm = c.name || ('客户#' + r.customer_id);
        const ph = c.phone ? String(c.phone).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '';
        const hhmm = String(r.created_at || '').slice(11, 16);
        const txt = String(r.content || r.demand || '').replace(/\s+/g, ' ').trim();
        const isAs = String(r.type || '') === '售后接待';
        return `<div style="display:flex;gap:10px;align-items:flex-start;padding:9px 12px;background:var(--white);border:1px solid var(--line-3);border-left:3px solid ${isAs ? 'var(--warn)' : 'var(--line-3)'};border-radius:9px;margin-bottom:6px;">
          <div style="font-size:11px;color:var(--text-5);min-width:36px;padding-top:2px;">${hhmm || '—'}</div>
          <div style="flex:1;min-width:0;">
            <div style="font-size:13px;color:var(--text);line-height:1.5;word-break:break-all;">
              <b>${esc(_tfStaffName(r.created_by))}</b>
              <span style="color:var(--text-5);">→</span>
              <b style="color:var(--brand);cursor:pointer;" onclick="openProfile('${r.customer_id}')">${esc(nm)}</b>
              ${ph ? `<span style="font-size:11px;color:var(--text-5);">（${ph}）</span>` : ''}
              ${isAs
                ? `<span style="font-size:11px;background:var(--warn-bg);color:var(--warn);padding:0 6px;border-radius:8px;margin-left:4px;white-space:nowrap;">售后 · 有备注</span>`
                : `<span style="font-size:11px;background:var(--bg);color:var(--text-6);padding:0 6px;border-radius:8px;margin-left:4px;white-space:nowrap;">${esc(r.type || '跟进')}</span>`}
            </div>
            ${txt ? `<div style="font-size:12px;color:var(--text-7);line-height:1.6;margin-top:2px;">${esc(txt.slice(0, 90))}${txt.length > 90 ? '…' : ''}</div>` : ''}
            ${r.next_plan ? `<div style="font-size:11px;color:var(--text-5);margin-top:2px;">下一步：${esc(String(r.next_plan).slice(0, 60))}</div>` : ''}
          </div>
        </div>`;
      }).join('')}
    </div>`).join('')
    + (list.length >= 400 ? '<div style="font-size:11px;color:var(--text-5);text-align:center;padding:6px;">已显示最近 400 条，缩小时间范围可以看更细</div>' : '');
}
