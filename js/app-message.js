// ==========================================
// app-message.js - 7. 消息与通知模块（消息通知轮询、我的待办）
// ==========================================
/* ============ 1. 时间格式化（唯一一份） ============ */
function fmtMsgTime(ts){
  if(!ts) return { abs:'', rel:'' };
  const d = new Date(ts); if(isNaN(d.getTime())) return { abs:'', rel:'' };
  const now = new Date();
  const abs = `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const sameDay = d.toDateString() === now.toDateString();
  const y = new Date(now); y.setDate(now.getDate()-1);
  const yest = d.toDateString() === y.toDateString();
  const rel = sameDay ? `今天 ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : (yest ? '昨天' : `${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`);
  return { abs, rel };
}

/* ============ 2. 通知引擎 ============ */
function notifyNow(title, body, onClick){
  toast('🔔 '+body, 'warning');
  if('Notification' in window && Notification.permission === 'granted' && document.hidden){
    try{
      const n = new Notification(title, { body, tag: title+'|'+body });
      n.onclick = () => { window.focus(); n.close(); onClick && onClick(); };
    }catch(e){ console.warn('通知扫描异常：', e); }
  }
}
async function requestNotifyPermission(){
  if(!('Notification' in window)) return;
  if(Notification.permission === 'default'){
    try{ await Notification.requestPermission(); }catch(e){ console.warn('通知扫描异常：', e); }
  }
}

async function scanDueNotifications(isFirstPass){
  if(!window._currentUser) return;
  const today = todayLocal();
  const backlog = { msgs: [], rems: [], sops: [] };
  try{
    const { data: msgs } = await db.from(S.msg).select('id,content,from_name,is_read')
      .eq('to_email', me.email).eq('is_read', false).order('created_at', { ascending: false });
    (msgs||[]).forEach(m => {
      if(!m || !m.id) return;
      const key = 'msg:'+m.id;
      if(_notifiedKeys.has(key)) return;
      _notifiedKeys.add(key);
      if(isFirstPass){ backlog.msgs.push(m); return; }
      notifyNow('新站内消息', (m.from_name?m.from_name+'：':'')+String(m.content||'').slice(0,60), () => toggleMsg());
    });
  }catch(e){ console.warn('通知扫描异常：', e); }
  try{
    let rq = db.from('reminders').select('id,title,due_date,is_done')
      .eq('is_done', false).lte('due_date', today).order('due_date', { ascending: true });
    if(isSales()) rq = rq.eq('created_by', me.id);
    const { data: rems } = await rq;
    (rems||[]).forEach(r => {
      if(!r || !r.id) return;
      const key = 'rem:'+r.id;
      if(_notifiedKeys.has(key)) return;
      _notifiedKeys.add(key);
      if(isFirstPass){ backlog.rems.push(r); return; }
      const overdue = r.due_date < today ? '已逾期' : '今天到期';
      notifyNow('待办提醒', `【${overdue}】${r.title}`, () => switchPage('remind'));
    });
  }catch(e){ console.warn('通知扫描异常：', e); }
  try{
    const { data: sops } = await db.from('sop_tasks').select('id,task_name,customer_id,customer_name,task_date,assignee_user_id,assignee_email')
      .eq('status','待完成').lte('task_date', today);
    let rows = (sops || []).filter(t => t && t.id);
    if(isSales()){
      // 只取自己名下或接待过的客户 id，避免 60 秒轮询把全表 2000+ 客户拖下来
      const meId = String(me.id);
      const { data: custs } = await db.from(S.cust)
        .select('id')
        .or(`owner_id.eq.${meId},last_visit_staff_id.eq.${meId}`);
      const myCust = new Set((custs || []).filter(Boolean).map(c => String(c.id)));
      rows = rows.filter(t => {
        if(t.assignee_user_id && String(t.assignee_user_id) === meId) return true;
        if(t.assignee_email && String(t.assignee_email).toLowerCase() === String(me.email||'').toLowerCase()) return true;
        return myCust.has(String(t.customer_id));
      });
    }
    rows.forEach(t => {
      const key = 'sop:'+t.id;
      if(_notifiedKeys.has(key)) return;
      _notifiedKeys.add(key);
      if(isFirstPass){ backlog.sops.push(t); return; }
      const overdue = t.task_date < today ? '已逾期' : '今日待办';
      notifyNow('SOP 跟进提醒', `【${overdue}】${t.customer_name||''} ${t.task_name||''}`, () => switchPage('cockpit'));
    });
  }catch(e){ console.warn('通知扫描异常：', e); }
  if(isFirstPass) showBacklogSummary(backlog, today);
}

function showBacklogSummary(backlog, today){
  let panel = document.getElementById('backlogPanel');
  if(!panel){ panel = document.createElement('div'); panel.id = 'backlogPanel'; document.body.appendChild(panel); }
  const nMsg = backlog.msgs.length, nRem = backlog.rems.length, nSop = backlog.sops.length;
  const total = nMsg + nRem + nSop;
  if(!total){ panel.style.display = 'none'; return; }
  const remOverdue = backlog.rems.filter(r => r.due_date < today).length;
  const sopOverdue = backlog.sops.filter(t => t.task_date < today).length;
  const remSub = nRem ? `${remOverdue?remOverdue+' 条已逾期 · ':''}${nRem-remOverdue} 条今日到期` : '暂无到期待办';
  const sopSub = nSop ? `${sopOverdue?sopOverdue+' 条已逾期 · ':''}${nSop-sopOverdue} 条今日待跟进` : '暂无待跟进 SOP';
  const msgSub = nMsg ? `${nMsg} 条未读站内消息` : '暂无未读消息';
  panel.innerHTML = `
    <div class="backlog-head">
      <span class="t">📋 待处理事项汇总（${total}）</span>
      <span class="x" onclick="hideBacklogPanel()">✕</span>
    </div>
    ${nMsg?`<div class="backlog-row" onclick="hideBacklogPanel();toggleMsg()"><span class="ic">💬</span><div class="info"><div class="n">未读消息</div><div class="s">${msgSub}，点击查看</div></div><span class="cnt">${nMsg}</span></div>`:''}
    ${nRem?`<div class="backlog-row" onclick="hideBacklogPanel();switchPage('remind')"><span class="ic">📌</span><div class="info"><div class="n">我的待办</div><div class="s">${remSub}</div></div><span class="cnt">${nRem}</span></div>`:''}
    ${nSop?`<div class="backlog-row" onclick="hideBacklogPanel();switchPage('cockpit')"><span class="ic">📋</span><div class="info"><div class="n">SOP 跟进</div><div class="s">${sopSub}</div></div><span class="cnt">${nSop}</span></div>`:''}
    <div class="backlog-foot">登录时为您汇总上次离线期间积累的事项；点击条目可直接前往处理。</div>`;
  panel.style.display = 'block';
}
function hideBacklogPanel(){ const p = document.getElementById('backlogPanel'); if(p) p.style.display = 'none'; }

async function startNotifyEngine(){
  if(_notifyTimer) clearInterval(_notifyTimer);
  await scanDueNotifications(true);
  refreshTodoBadge();   // 登录后先把侧栏角标点出来，不用等用户点进待办页
  _notifyTimer = setInterval(() => {
    if(!me || !_appBooted) return;
    // 切到后台标签页就整轮跳过：原来的 60s 不管可见性照跑，店长账号一天下来是上千个请求
    if(document.hidden) return;
    scanDueNotifications(false);
    refreshTodoBadge();
    _todoSilentReload();   // 列表跟着角标一起刷，别让「数字变了、列表还是旧的」
    if(isMsgOpen()) loadMessages(); // 面板开着时顺带刷新列表与未读角标
  }, 60000);
  try{
    if(_notifyChannel) _notifyChannel.unsubscribe();
    _notifyChannel = db.channel('crm-notify-channel')
      .on('postgres_changes', { event:'INSERT', schema:'public', table:'messages' }, () => { scanDueNotifications(false); if(isMsgOpen()) loadMessages(); })

      .on('postgres_changes', { event:'INSERT', schema:'public', table:'reminders' }, () => scanDueNotifications(false))
      .on('postgres_changes', { event:'INSERT', schema:'public', table:'sop_tasks' }, () => { scanDueNotifications(false); _onTodoChangedSoon(); })
      // 任务被改派 / 被别人做完 / 被清理：以前只订 INSERT，这些变更要等下一轮 60 秒
      .on('postgres_changes', { event:'UPDATE', schema:'public', table:'sop_tasks' }, () => _onTodoChangedSoon())
      .on('postgres_changes', { event:'UPDATE', schema:'public', table:'reminders' }, () => _onTodoChangedSoon())
      .on('postgres_changes', { event:'DELETE', schema:'public', table:'sop_tasks' }, () => _onTodoChangedSoon())
      .subscribe();
  }catch(e){ console.warn('实时订阅启动失败，使用轮询兜底', e); }
}
function stopNotifyEngine(){
  if(_notifyTimer){ clearInterval(_notifyTimer); _notifyTimer = null; }
  try{ if(_notifyChannel){ _notifyChannel.unsubscribe(); _notifyChannel = null; } }catch(e){ console.warn('通知扫描异常：', e); }
  if(_visChangeListener){ document.removeEventListener('visibilitychange', _visChangeListener); _visChangeListener = null; }
  _notifiedKeys.clear();
  hideBacklogPanel();
}
_visChangeListener = () => { if(!document.hidden && me && _appBooted) scanDueNotifications(false); };
document.addEventListener('visibilitychange', _visChangeListener);

/* ============ 3. 消息 ============ */
async function loadMessages(){
  if(!me || !me.email) return;
  const { data, error } = await db.from(S.msg).select('*').eq('to_email', me.email).order('created_at', { ascending: false }).limit(50);
  if(error) console.warn('加载消息失败', error.message);
  const list = document.getElementById('msgList');
  const badge = document.getElementById('msgBadge');
  const unreadPill = document.getElementById('msgUnreadCount');
  const rows = data || [];
  const unread = rows.filter(m => !m.is_read).length;
  if(badge){ badge.textContent = unread; badge.style.display = unread ? 'flex' : 'none'; }
  if(unreadPill){ unreadPill.textContent = unread; unreadPill.classList.toggle('empty', unread === 0); }
  const hint = document.getElementById('msgRefreshHint');
  if(hint){ const n = new Date(); hint.textContent = `最近更新 ${pad2(n.getHours())}:${pad2(n.getMinutes())}:${pad2(n.getSeconds())}`; }
  if(!rows.length){ list.innerHTML = '<div class="msg-empty">暂无消息</div>'; return; }
  list.innerHTML = rows.map((m,i) => {
    const t = fmtMsgTime(m.created_at);
    const cls = m.is_read ? 'read' : 'unread';
    return `<div class="msg-item ${cls}">
      <div class="msg-dot"></div>
      <div class="msg-body" onclick="markOneMessageRead(${m.id})">
        <div class="msg-top"><span class="msg-no">#${i+1}</span><span class="msg-from">${esc(m.from_name||'系统')}</span></div>
        <div class="msg-content">${linkifyMsgContent(m.content)}</div>
        <div class="msg-time"><span class="msg-relative">${t.rel}</span><span>${t.abs}</span></div>
      </div>
      <button class="msg-del" title="删除本条" onclick="event.stopPropagation();deleteOneMessage(${m.id})">🗑</button>
    </div>`;
  }).join('');
}
function isMsgOpen(){ const d = document.getElementById('msgDropdown'); return !!(d && d.style.display === 'block'); }
function toggleMsg(){
  const d = document.getElementById('msgDropdown');
  const willOpen = d.style.display !== 'block';
  d.style.display = willOpen ? 'block' : 'none';
  // 每次打开都拉一次最新消息，避免看到的是上次打开时的旧列表
  if (willOpen) { initMsgActions(); loadMessages(); }
}
/** 手动刷新消息（🔔 面板里的「🔄 刷新」按钮） */
async function refreshMessages(btn){
  const el = btn || document.getElementById('msgRefreshBtn');
  if (el) { el.disabled = true; el.textContent = '刷新中…'; }
  try { await loadMessages(); toast('消息已刷新', 'success'); }
  catch (e) { console.warn('刷新消息失败', e); toast('刷新失败，请稍后再试', 'error'); }
  finally { if (el) { el.disabled = false; el.textContent = '🔄 刷新'; } }
}
/**
 * 消息正文里的手机号做成可点：点了直接跳到客户页按该手机号搜索。
 * 客户页对「完整手机号」搜索是不过归属过滤的，所以即使客户是别人的，销售也能搜出来走临时接待。
 */
function linkifyMsgContent(text){
  const safe = esc(text || '');
  return safe.replace(/(^|[^0-9])(1[3-9][0-9]{9})(?![0-9])/g,
    '$1<a href="javascript:;" style="color:var(--brand);text-decoration:underline;" ' +
    'onclick="event.stopPropagation();searchCustomerByPhone(\'$2\')">$2</a>');
}
function searchCustomerByPhone(phone){
  const d = document.getElementById('msgDropdown');
  if (d) d.style.display = 'none';
  try { if (typeof clearDrillFilter === 'function') clearDrillFilter(); } catch (e) { console.warn('清除下钻筛选失败', e.message); }
  if (typeof switchPage === 'function') switchPage('customers');
  const kw = document.getElementById('custSearch');
  if (kw) {
    kw.value = phone;
    const clr = document.getElementById('clearCustSearch');
    if (clr) clr.style.display = 'inline';
  }
  if (typeof loadCustomers === 'function') loadCustomers();
}
function closeMsg(e){ if(!e.target.closest('#msgDropdown') && !e.target.closest('#msgToggleBtn')) document.getElementById('msgDropdown').style.display = 'none'; }
async function markAllRead(){
  if(!me || !me.email) return;
  const { error } = await db.from(S.msg).update({ is_read: true }).eq('to_email', me.email).eq('is_read', false);
  if(error){ toast('全部已读失败：'+error.message, 'error'); return; }
  toast('已全部标记为已读', 'success'); loadMessages();
}
async function markOneMessageRead(id){
  const { error } = await db.from(S.msg).update({ is_read: true }).eq('id', id);
  if(error){ console.warn('标记已读失败', error.message); return; }
  loadMessages();
}
async function deleteOneMessage(id){
  const ok = await appConfirm('确定删除这条消息？删除后不可恢复。', { title:'删除消息', okText:'删除' });
  if(!ok) return;
  let q = db.from(S.msg).delete().eq('id', id);
  if(!isAdmin()) q = q.eq('to_email', me.email);
  const { error } = await q;
  if(error){ console.error('删除消息失败', error); toast('删除失败：'+(error.message||error), 'error'); return; }
  toast('已删除', 'success'); loadMessages();
}
async function sendRemind(){
  if(!isAdmin()){ toast('无权限操作', 'error'); return; }
  const content = document.getElementById('remindContent').value.trim();
  if(!content){ toast('请输入提醒内容', 'error'); return; }
  const type = document.getElementById('remindType').value;
  let targets = _staffRows; if(type === 'sales') targets = _staffRows.filter(s => s[S.sRole] === '销售顾问');
  if(!targets.length){ toast('没有可发送的对象', 'warning'); return; }
  const rows = targets.map(t => ({ to_email: t[S.sEmail], from_name: me.name, content, is_read: false }));
  const { error } = await db.from(S.msg).insert(rows);
  if(error){ toast('发送失败：'+error.message, 'error'); return; }
  document.getElementById('remindContent').value = ''; toast('已发送给 '+targets.length+' 人');
}
// ------------------------------
// 【单发消息】销售也能用，但只能一对一，不能群发
// ------------------------------
/** 🔔 面板里按角色显示「发消息 / 反馈问题」按钮 */
function initMsgActions(){
  const sendBtn = document.getElementById('msgSendBtn');
  const bugBtn = document.getElementById('msgBugBtn');
  const role = me && me.role ? me.role : '';
  if(sendBtn) sendBtn.style.display = (me && role && role !== '财务') ? 'inline-block' : 'none';
  if(bugBtn) bugBtn.style.display = (['店长','销售顾问','超级管理员'].includes(role)) ? 'inline-block' : 'none';
}

/** 可收到的同事：在职、有邮箱、排除超管与财务、排除自己 */
function _dmCandidates(){
  const myEmail = String((me && me.email) || '').toLowerCase();
  return (_staffRows || []).filter(s => {
    const role = String(s[S.sRole] || '');
    const email = String(s[S.sEmail] || '');
    if(!email) return false;
    if(s.is_active === false) return false;
    if(role === '超级管理员' || role === '财务') return false;
    if(email.toLowerCase() === myEmail) return false;
    return true;
  });
}

/** ✉️ 发消息：一次只能选一个人 */
async function openSendDirectMsg(){
  if(!me){ toast('请先登录','error'); return; }
  if(!_staffRows || !_staffRows.length){
    try { await loadStaffCache(); } catch(e){ console.warn('加载员工失败', e && e.message); }
  }
  const cands = _dmCandidates();
  if(!cands.length){ toast('没有可发送的同事（超管与财务不在名单内）','warning'); return; }
  const opts = cands.map(s =>
    `<option value="${esc(s[S.sEmail])}">${esc(s[S.sName] || '无姓名')}（${esc(s[S.sRole] || '')}）</option>`
  ).join('');
  const d = document.getElementById('msgDropdown');
  if(d) d.style.display = 'none';
  openFormDrawer({
    title: '✉️ 发消息',
    submitText: '发送',
    accent: '#1a73e8',
    onConfirm: () => confirmSendDirectMsg(),
    body: `
      <div style="font-size:12px;line-height:1.7;color:var(--text-3);background:var(--brand-bg);border-radius:8px;padding:8px 10px;margin-bottom:10px;">
        一次只能发给一个人，不能群发；群发通知只有店长及以上能发。
      </div>
      <div class="fg"><label>收件人 *</label><select id="dmTo">${opts}</select></div>
      <div class="fg"><label>内容 *</label><textarea id="dmContent" rows="5" maxlength="500" placeholder="要跟同事说的话，比如：XX 客户的旧料单据麻烦补一下克重"></textarea></div>`
  });
}

async function confirmSendDirectMsg(){
  const to = (document.getElementById('dmTo') || {}).value || '';
  const content = ((document.getElementById('dmContent') || {}).value || '').trim();
  if(!to){ toast('请选择收件人','warning'); return; }
  if(!content){ toast('请输入消息内容','warning'); return; }
  const fromName = me[S.sName] || me.email || '同事';
  const { error } = await db.from(S.msg).insert({ to_email: to, from_name: fromName, content, is_read: false });
  if(error){ toast('发送失败：' + error.message, 'error'); return; }
  closeFormDrawer();
  toast('已发送','success');
}

// ------------------------------
// 【反馈系统问题】店长 / 销售顾问 / 超管可用，直接发给超管和店长
// ------------------------------
async function openBugReport(){
  const role = me && me.role ? me.role : '';
  if(!['店长','销售顾问','超级管理员'].includes(role)){ toast('当前角色没有反馈入口','error'); return; }
  if(!_staffRows || !_staffRows.length){
    try { await loadStaffCache(); } catch(e){ console.warn('加载员工失败', e && e.message); }
  }
  const d = document.getElementById('msgDropdown');
  if(d) d.style.display = 'none';
  openFormDrawer({
    title: '🐞 反馈系统问题',
    submitText: '提交反馈',
    accent: '#d97706',
    onConfirm: () => confirmBugReport(),
    body: `
      <div style="font-size:12px;line-height:1.7;color:var(--text-3);background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:8px 10px;margin-bottom:10px;">
        反馈会直接发给超级管理员和店长。请写清楚：在哪个页面、点了什么、看到什么（有报错文字就原样贴上）。
      </div>
      <div class="fg"><label>问题类型</label><select id="bugType">
        <option value="功能点不动/没反应">功能点不动/没反应</option>
        <option value="数据不对">数据不对（金额/提成/业绩/克重）</option>
        <option value="页面打不开/白屏">页面打不开/白屏</option>
        <option value="保存失败">保存失败</option>
        <option value="速度太慢">速度太慢</option>
        <option value="其他">其他</option>
      </select></div>
      <div class="fg"><label>发生页面</label><select id="bugPage">
        <option>当前页面</option><option>驾驶舱/我的待办</option><option>会员管理</option><option>开单/订单</option>
        <option>旧料回收</option><option>话术/SOP</option><option>报表</option><option>系统设置</option>
      </select></div>
      <div class="fg"><label>问题描述 *</label><textarea id="bugDesc" rows="5" maxlength="800" placeholder="例：旧料回收点『保存』没反应，控制台报 42501"></textarea></div>`
  });
}

async function confirmBugReport(){
  const type = (document.getElementById('bugType') || {}).value || '其他';
  const page = (document.getElementById('bugPage') || {}).value || '当前页面';
  const desc = ((document.getElementById('bugDesc') || {}).value || '').trim();
  if(!desc){ toast('请把问题描述写清楚','warning'); return; }
  const myEmail = String((me && me.email) || '').toLowerCase();
  const recips = (_staffRows || []).filter(s => {
    const r = String(s[S.sRole] || '');
    const email = String(s[S.sEmail] || '');
    if(!email || s.is_active === false) return false;
    if(!['超级管理员','店长'].includes(r)) return false;
    return email.toLowerCase() !== myEmail;
  }).map(s => s[S.sEmail]);
  // 没有别人可发（比如本来就只有一个超管）时，发给自己留个记录
  const targets = recips.length ? Array.from(new Set(recips)) : [me.email];
  const content =
    `【系统问题反馈】${type} · 页面：${page}\n` +
    `提交人：${me[S.sName] || me.email}（${me.role || '未知角色'}）\n` +
    `---\n${desc}`;
  const rows = targets.map(to => ({ to_email: to, from_name: me[S.sName] || me.email, content, is_read: false }));
  const { error } = await db.from(S.msg).insert(rows);
  if(error){ toast('提交失败：' + error.message, 'error'); return; }
  closeFormDrawer();
  toast('反馈已提交，超管和店长会在 🔔 里看到','success');
}

async function saveMyMsgAutoClean(){
  if(!me || !me.id) return;
  const val = document.getElementById('msgAutoCleanInput').value.trim(); const days = val ? Number(val) : null;
  if(days !== null && (isNaN(days) || days <= 0 || days > 89)){ toast('请输入1-89天', 'warning'); return; }
  const { error } = await db.from('staff_roles').update({ msg_auto_clean_days: days }).eq('user_id', me.id);
  if(error){ toast('保存失败：'+error.message, 'error'); } else { me.msg_auto_clean_days = days; toast(days ? '已开启自动清理' : '已关闭', 'success'); }
}
async function autoCleanMyMessages(){
  if(!me || !me.email) return; const days = Number(me.msg_auto_clean_days); if(!days || days <= 0) return;
  const lastCheckRaw = localStorage.getItem('msg_auto_check_time');
  const now = Date.now();
  if(lastCheckRaw){
    const lastCheck = Number(lastCheckRaw);
    if(!isNaN(lastCheck) && lastCheck > 0 && lastCheck <= now && (now-lastCheck) < 3*86400000) return;
  }
  localStorage.setItem('msg_auto_check_time', now.toString());
  const beforeDate = new Date(now - days*86400000).toISOString();
  try {
    const { error } = await db.from('messages').delete().eq('to_email', me.email).lt('created_at', beforeDate);
    if (error) console.warn('自动清理旧消息失败', error.message);
  } catch (e) { console.warn('自动清理旧消息异常', e); }
}

/* ============ 4. 提醒 ============ */
function fillReminderCustOptions(){
  const sel = document.getElementById('rmCustomer'); if(!sel) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="">不关联客户</option>'+(_custRows||[]).map(c => `<option value="${c.id}">${esc(c[S.cName])}（${esc(c[S.cPhone]||'')}）</option>`).join('');
  if(cur) sel.value = cur;
}
function reminderCustName(cid){
  if(cid == null || cid === '') return '';
  const c = (_custRows||[]).find(r => String(r.id) === String(cid));
  return c ? c[S.cName] : '';
}
async function loadReminders(){
  if(!_custRows || !_custRows.length){
    let cq = db.from(S.cust).select('*');
    if(isSales()) cq = cq.eq(S.cOwner, me.id);
    const { data } = await cq; _custRows = data || [];
  }
  fillReminderCustOptions();
  const tip = document.getElementById('reminderScopeTip');
  if(tip) tip.textContent = isSales() ? '（仅显示我创建的）' : '（全店待办）';
  let q = db.from('reminders').select('*').order('is_done', { ascending: true }).order('due_date', { ascending: true }).order('created_at', { ascending: false });
  if(isSales()) q = q.eq('created_by', me.id);
  const { data, error } = await q;
  if(error){ document.getElementById('reminderList').innerHTML = `<div style="color:var(--danger);font-size:13px;">加载失败：${esc(error.message)}</div>`; return; }
  _reminderRows = data || [];
  renderReminderList();
  loadSopAssigned();
}
function renderReminderList(){
  const box = document.getElementById('reminderList'); if(!box) return;
  const clearBtn = document.getElementById('clearDoneRemindersBtn');
  if(!_reminderRows.length){
    box.innerHTML = '<div class="empty-state"><div class="empty-text">暂无待办提醒</div></div>';
    if(clearBtn) clearBtn.style.display = 'none';
    return;
  }
  const today = todayLocal();
  const doneCount = _reminderRows.filter(r => r.is_done).length;
  if(clearBtn) clearBtn.style.display = doneCount ? 'inline-block' : 'none';
  const cards = _reminderRows.map(r => {
    const custName = reminderCustName(r.customer_id);
    const custPart = r.customer_id ? `<button class="link-btn blue" style="font-size:12px;padding:0;" onclick="openProfile('${r.customer_id}')">客户：${esc(custName)}</button>` : '';
    const overdue = r.due_date && !r.is_done && r.due_date < today;
    const dueClass = overdue ? '#d93025' : (r.due_date === today ? '#e37400' : '#80868b');
    const dueText = r.due_date ? dateStr(r.due_date) + (overdue ? ' · 已逾期' : (r.due_date === today ? ' · 今天到期' : '')) : '无日期';
    const doneStyle = r.is_done ? 'opacity:.55;' : '';
    const statusTag = r.is_done ? `<span class="tag" style="background:var(--success-bg);color:#137333;">已完成</span>` : `<span class="tag tag-source">${esc(r.type||'其他')}</span>`;
    return `<div class="rem-card" style="display:flex;align-items:center;gap:10px;padding:12px;border:1px solid var(--line-3);border-radius:10px;margin-bottom:10px;background:var(--white);${doneStyle}">
<label style="flex-shrink:0;display:flex;align-items:center;cursor:pointer;" title="${r.is_done?'点击恢复为未完成':'点击标记完成（留痕不删除）'}"><input type="checkbox" ${r.is_done?'checked':''} onchange="toggleReminder(${r.id},this.checked)" style="width:18px;height:18px;"></label>
<div style="flex:1;min-width:0;">
  <div style="font-weight:600;font-size:14px;color:var(--text);${r.is_done?'text-decoration:line-through;':''}">${esc(r.title)}</div>
  <div style="font-size:12px;color:var(--text-3);margin-top:3px;">
    ${statusTag}
    ${custPart?` · ${custPart}`:''} · <span style="color:${dueClass};">${dueText}</span>
  </div>
</div>
<button class="link-btn danger" style="font-size:12px;flex-shrink:0;" title="彻底删除该待办（不可恢复）" onclick="event.stopPropagation();deleteReminder(${r.id})">🗑 删除</button>
</div>`;
  }).join('');
  box.innerHTML = cards + `<div style="font-size:11px;color:var(--text-4);margin-top:4px;">勾选 = 标记完成、保留记录；🗑 删除 = 从列表彻底移除该待办。</div>`;
}
/* ============ 4.1 派给我的 SOP 任务 ============
   生日指派 / 店长派单落库在 sop_tasks（不在 reminders），
   以前销售在「我的待办」里看不到。这里把 assignee=自己 的待完成挑出来，
   能复制话术、能勾完成，勾完同步回 sop_tasks。 */
let _sopAssignedRows = [];
let _sopAExpanded = false;

function _sopAEnsureCss(){
  if(document.getElementById('sopAStyle')) return;
  const s = document.createElement('style');
  s.id = 'sopAStyle';
  s.textContent = `#sopAssignedPanel{max-width:100%;margin:0 0 20px;}
/* 列表行：第一行客户 / 归属 / 到期，第二行任务名 + 按钮靠右。
   这样在宽屏两列（每列约 340px）里也不会把「复制并完成」挤到第三行去。 */
.sop-a-card{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:2px 10px;padding:9px 12px;border:1px solid var(--line-3);border-radius:10px;background:var(--white);margin-bottom:8px;cursor:pointer;transition:border-color .15s,box-shadow .15s;}
.sop-a-card:hover{border-color:var(--brand);box-shadow:0 1px 6px rgba(26,115,232,.10);}
.sop-a-main{grid-column:1;grid-row:1;min-width:0;}
.sop-a-title{display:flex;align-items:baseline;gap:8px;min-width:0;flex-wrap:wrap;}
.sop-a-cust{font-size:14px;font-weight:600;color:var(--text);cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}
.sop-a-cust:hover{color:var(--brand);}
.sop-a-due{font-size:12px;font-weight:500;white-space:nowrap;flex-shrink:0;}
.sop-a-owner{font-size:12px;color:var(--brand);background:var(--brand-bg,#e8f0fe);border-radius:6px;padding:1px 6px;white-space:nowrap;flex-shrink:0;}
.sop-a-sub{grid-column:1;grid-row:2;font-size:12px;color:var(--text-3);margin-top:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.sop-a-acts{grid-column:2;grid-row:1 / span 2;align-self:center;display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap;margin-top:0;}
.sop-a-btn{padding:6px 11px;font-size:12px;line-height:1.25;border-radius:8px;border:1px solid var(--line);background:var(--white);color:var(--text-2);cursor:pointer;white-space:nowrap;
  transition:background .15s,border-color .15s,color .15s,filter .15s,transform .12s ease,box-shadow .15s ease;}
.sop-a-btn.primary{background:var(--brand);border-color:var(--brand);color:#fff;}
.sop-a-btn.done{color:#137333;border-color:#c6e5cf;background:#eef8f1;}
/* 悬停：抬 3px + 投影，按下立刻回位。
   选择器写成「卡片里的按钮」——全局 button:hover 的权重更高，
   只写 .sop-a-btn:hover 会被它压回去，抬 1px 等于没有。 */
.sop-a-card .sop-a-btn:hover,.focus-row .sop-a-btn:hover,.sop-a-card.copied .sop-a-btn:hover{border-color:var(--brand);color:var(--brand);transform:translateY(-3px);box-shadow:0 6px 16px rgba(26,115,232,.22);}
.sop-a-card .sop-a-btn.primary:hover,.focus-row .sop-a-btn.primary:hover{border-color:var(--brand);filter:brightness(.96);color:#fff;transform:translateY(-3px);box-shadow:0 7px 18px rgba(26,115,232,.36);}
.sop-a-card .sop-a-btn.done:hover,.sop-a-card.copied .sop-a-btn.done:hover{background:#dcf3e4;border-color:#9fd9b4;color:#0f6b32;transform:translateY(-3px);box-shadow:0 6px 14px rgba(19,115,51,.24);}
.sop-a-card .sop-a-btn:active,.focus-row .sop-a-btn:active{transform:translateY(0) scale(.98);box-shadow:none;}
.sop-a-card .sop-a-btn.primary:active,.focus-row .sop-a-btn.primary:active{filter:brightness(.9);}
.sop-a-go{grid-column:3;grid-row:1 / span 2;align-self:center;color:var(--text-4);font-size:18px;line-height:1;flex-shrink:0;transition:color .15s,transform .15s;}
.sop-a-card:hover .sop-a-go{color:var(--brand);transform:translateX(2px);}
.sop-a-more{text-align:center;font-size:12px;color:var(--brand);cursor:pointer;padding:8px 0;user-select:none;border-radius:8px;transition:background .15s,color .15s;}
.sop-a-more:hover{background:#eef3fe;color:var(--brand-dark,#1557b0);}
/* 复制完：整行变绿，下面长出「打开微信 / 打开企业微信 / 再复制一次」 */
.sop-a-card.copied{display:block;background:#f4fbf6;border-color:#c6e5cf;cursor:default;}
.sop-a-card.copied:hover{border-color:#c6e5cf;box-shadow:none;}
.sop-a-copied-note{font-size:12.5px;color:#137333;font-weight:600;line-height:1.55;}
.sop-a-card.copied .sop-a-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:9px;justify-content:flex-start;grid-row:auto;}
.sop-a-jump{padding:7px 13px;font-size:12.5px;border-radius:8px;text-decoration:none;font-weight:600;white-space:nowrap;line-height:1.4;text-align:center;box-sizing:border-box;}
.sop-a-jump.wx{background:var(--wechat);color:#fff;}
.sop-a-card .sop-a-jump.wx:hover{filter:brightness(.96);transform:translateY(-3px);box-shadow:0 6px 16px rgba(7,193,96,.32);}
.sop-a-jump.wxw{background:var(--wxwork);color:#fff;}
.sop-a-card .sop-a-jump.wxw:hover{filter:brightness(.96);transform:translateY(-3px);box-shadow:0 6px 16px rgba(0,130,239,.32);}
.sop-a-jump.re{border:1px solid var(--line);background:#fff;color:var(--text-2);cursor:pointer;}
.sop-a-card .sop-a-jump.re:hover{border-color:var(--brand);color:var(--brand);transform:translateY(-3px);box-shadow:0 6px 14px rgba(26,115,232,.18);}
#sopAFilterBar input,#sopAFilterBar select{transition:border-color .15s,box-shadow .15s;}
#sopAFilterBar input:focus,#sopAFilterBar select:focus{outline:none;border-color:var(--brand);box-shadow:0 0 0 3px rgba(26,115,232,.12);}
#sopAFilterBar label:hover input,#sopAFilterBar label:hover span{color:var(--brand);}
@media (max-width:560px){
  .sop-a-card.copied .sop-a-jump{flex:1 1 calc(50% - 4px);}
  .sop-a-card.copied .sop-a-jump.re{flex:1 1 100%;}
  .sop-a-btn{padding:8px 12px;font-size:12.5px;}
  .sop-a-acts{grid-column:1;grid-row:3;justify-content:flex-start;margin-top:6px;max-width:100%;}
  .sop-a-go{grid-column:2;grid-row:1 / span 3;}
  .sop-a-foot{display:grid!important;grid-template-columns:1fr 1fr;gap:8px;}
  .sop-a-foot>*{width:100%;text-align:center;box-sizing:border-box;}
  .sop-a-foot>.wide{grid-column:1/-1;}
}
@media (hover:none){
  .sop-a-card:hover{box-shadow:none;}
  .sop-a-card:hover .sop-a-go{transform:none;}
  .sop-a-btn:hover{transform:none;box-shadow:none;}
  .sop-a-btn:active{transform:none;}
}
/* 分桶后：分组竖排，只有每组的卡片区在够宽时走两列。
   1820 起才两列：待办页右栏常驻，1440 时每张卡只剩 330px，
   客户名会被压成一个字、按钮也挤。单列时卡片能拿到 700+，读起来更顺。 */
@media (min-width:1820px){
  #sopAssignedList .bk-body{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;}
  .sop-a-card{margin-bottom:0;}
}
}
`;
  document.head.appendChild(s);
}

async function loadSopAssigned(){
  const panel = document.getElementById('sopAssignedPanel');
  const box = document.getElementById('sopAssignedList');
  if(!panel || !box) return;
  if(!me || !me.id){ panel.style.display = 'none'; return; }
  const adminAll = typeof isAdmin === 'function' && isAdmin();
  if(!adminAll && !isSales()){ panel.style.display = 'none'; return; }   // 财务没有 sop_tasks 权限，直接不显示
  _sopAEnsureCss();
  await _sopLoadWarnHour();
  // 口径 = 驾驶舱 SOP 看板：RLS 已经限定了「客户归属我 / 最近接待是我 / 指派给我」，
  // 这里不再自己加 assignee 过滤，否则会漏掉引擎按客户归属派给销售的任务。
  let q = db.from('sop_tasks')
    .select('id,task_name,customer_id,customer_name,task_date,status,script_snippet,assignee_user_id,assignee_email,created_at')
    .eq('status', '待完成')
    .order('task_date', { ascending: true })
    .limit(500);
  const { data, error } = await q;
  if(error){
    console.warn('[sopAssigned] 读取失败', error.message);
    panel.style.display = 'none';
    return;
  }
  _sopAssignedRows = data || [];
  if(!_sopAssignedRows.length){ panel.style.display = 'none'; box.innerHTML = ''; refreshTodoBadge(); return; }
  panel.style.display = '';
  const today = todayLocal();
  const past = _sopAssignedRows.filter(t => t.task_date && t.task_date < today).length;
  const titleEl = document.getElementById('sopAssignedTitle');
  if(titleEl) titleEl.textContent = adminAll ? '📋 全店 SOP 待办' : '📋 我的 SOP 待办';
  const tip = document.getElementById('sopAssignedTip');
  if(tip) tip.textContent = `（${adminAll ? '全店 ' : ''}${_sopAssignedRows.length} 条待完成${past ? '，' + past + ' 条已逾期' : ''}）`;
  renderSopAssigned();
  refreshTodoBadge();
}

function _sopAssignedGet(id){
  const hit = _sopAssignedRows.find(r => String(r.id) === String(id));
  if(hit) return hit;
  // 画像里的任务不在待办缓存里，按 id 从临时登记表兜回来
  return (window._sopTaskMap && window._sopTaskMap[String(id)]) || null;
}

/* ---- 侧栏「我的待办」未完成数角标 ---- */
function _setNavBadge(ids, n){
  const txt = n > 99 ? '99+' : String(n);
  ids.forEach(id => {
    const el = document.getElementById(id);
    if(!el) return;
    el.textContent = txt;
    const inBottom = el.parentElement && el.parentElement.classList && el.parentElement.classList.contains('bottom-nav-item');
    el.style.display = n > 0 ? (inBottom ? 'inline-block' : 'inline-flex') : 'none';
  });
}

function setTodoBadge(n){
  _setNavBadge(['todoBadgeNav', 'todoBadgeSheet', 'todoBadgeMore'], n);
}

function setCockpitBadge(n){
  _setNavBadge(['cockpitBadgeNav', 'cockpitBadgeBottom'], n);
}

/* 公海池还有多少没人认领 / 订单还有多少张等审核（2026-12-19）
   两个都是"没处理完的量"，和角标一起刷，免得点进去发现和数字对不上。 */
function setPoolBadge(n){ _setNavBadge(['poolBadgeNav', 'poolBadgeSheet'], n); }
function setOrderBadge(n){ _setNavBadge(['orderBadgeNav', 'orderBadgeBottom'], n); }

/** 当前停在哪个页面（用来决定要不要刷列表） */
function _pageActive(id){
  const el = document.getElementById(id);
  return !!(el && el.classList.contains('active'));
}

/** 静默重载当前页的列表：不闪加载态、不跳滚动位置、不动搜索框里的字 */
let _todoReloading = false;

/** 生日板要不要重画：指针正停在卡片上就跳过，别把人正在看的卡片刷没；
 *  Realtime/手动刷新（force）立即重查；普通轮询兜底 3 分钟一次就够。 */
function _bdShouldRefresh(force){
  const box = document.getElementById('birthdayBoardBox');
  if(box && box.matches && box.matches(':hover')) return false;
  if(force){ window._bdBoardAt = 0; return true; }
  if(Date.now() - (window._bdReloadAt || 0) < 180000) return false;
  window._bdBoardAt = 0;
  return true;
}

async function _todoSilentReload(force){
  if(_todoReloading || !me || !_appBooted) return;
  const sc = document.querySelector('.main-scroll');
  const top = sc ? sc.scrollTop : 0;
  _todoReloading = true;
  try{
    if(_pageActive('page-remind')) await loadReminders();          // 内部会带着 loadSopAssigned()
    else if(_pageActive('page-cockpit')){
      if(typeof renderSOPTasks === 'function') await renderSOPTasks();
      // 生日看板的「已指派 / 已完成」也跟着刷，否则销售做完了店长看到的还是旧状态
      if(typeof renderBirthdayBoard === 'function' && _bdShouldRefresh(force)){
        try{ await renderBirthdayBoard(); window._bdReloadAt = Date.now(); }catch(e){}
      }
    }
  }catch(e){ console.warn('[待办] 静默刷新失败', e && e.message); }
  finally{
    _todoReloading = false;
    if(sc) sc.scrollTop = top;
  }
}

/** 实时变更合并成一次刷新，避免批量改派时刷几十遍 */
let _todoChangedTimer = null;
function _onTodoChangedSoon(){
  clearTimeout(_todoChangedTimer);
  _todoChangedTimer = setTimeout(() => { refreshTodoBadge(); _todoSilentReload(true); }, 800);
}

/** 「🔄 刷新」按钮：立即重拉当前页列表 + 角标 */
async function refreshTodoNow(btn){
  if(btn){ btn.disabled = true; btn.textContent = '刷新中…'; }
  try{
    await Promise.all([refreshTodoBadge(), _todoSilentReload(true)]);
    if(_pageActive('page-pool') && typeof loadPool === 'function') await loadPool();
    toast('已刷新', 'success');
  }catch(e){
    toast('刷新失败：' + (e && e.message || e), 'error');
  }finally{
    if(btn){ btn.disabled = false; btn.textContent = '🔄 刷新'; }
  }
}

/** 只数行数：head:true 不返回数据体，比拉 1000 行 id 轻很多。
 *  走 /api/proxy 万一拿不到 Content-Range，count 会是 null —— 此时保留旧数字，不清零。 */
function _cntOf(res){ return (res && !res.error && typeof res.count === 'number') ? res.count : null; }

/** 待办页头「最近更新 HH:MM」 */
function _stampTodoUpdatedAt(){
  const up = document.getElementById('todoUpdatedAt');
  if(!up) return;
  const n = new Date();
  up.textContent = '最近更新 ' + pad2(n.getHours()) + ':' + pad2(n.getMinutes());
}

async function refreshTodoBadge(){
  if(!me || !me.id) return;
  const adminAll = typeof isAdmin === 'function' && isAdmin();
  const mine = typeof isSales === 'function' && isSales();
  const fin = typeof isFinance === 'function' && isFinance();
  if(!adminAll && !mine && !fin){ setTodoBadge(0); setCockpitBadge(0); setPoolBadge(0); setOrderBadge(0); return; }
  const today = todayLocal();
  try{
    // 财务不做 SOP / 提醒，但订单审核要看得见（原来所有角标一律归 0，等于对财务是瞎的）
    if(fin && !adminAll && !mine){
      const of = await db.from('orders').select('id', { count: 'exact', head: true }).in('status', ['待审核', 'pending_review']);
      const nf = _cntOf(of);
      if(nf !== null) setOrderBadge(nf);
      setTodoBadge(0); setCockpitBadge(0); setPoolBadge(0);
      _stampTodoUpdatedAt();
      return;
    }

    // SOP / 提醒的范围交给 RLS 决定，与「我的待办」页列表、驾驶舱看板保持同一口径。
    let rq = db.from('reminders').select('id', { count: 'exact', head: true }).eq('is_done', false);
    if(!adminAll) rq = rq.eq('created_by', me.id);
    // 待审核订单：店长/超管看全店；销售只看自己名下的（他只能审自己的单，全店数字对他没意义）
    let oq = db.from('orders').select('id', { count: 'exact', head: true }).in('status', ['待审核', 'pending_review']);
    if(!adminAll) oq = oq.eq('staff_user_id', me.id);
    const [r, s, c, p, o] = await Promise.all([
      rq,
      db.from('sop_tasks').select('id', { count: 'exact', head: true }).eq('status', '待完成'),
      db.from('sop_tasks').select('id', { count: 'exact', head: true }).eq('status', '待完成').lte('task_date', today),
      db.from('customers').select('id', { count: 'exact', head: true }).is('owner_id', null).eq('is_deleted', false),
      oq
    ]);
    const bad = r.error || s.error || c.error;
    if(bad){ console.warn('[角标] 读取失败：', bad.message, bad.details || ''); return; }
    const nRem = _cntOf(r), nSop = _cntOf(s), nCockpit = _cntOf(c);
    const nPool = _cntOf(p), nAudit = _cntOf(o);
    if(nRem !== null && nSop !== null) setTodoBadge(nRem + nSop);
    if(nCockpit !== null) setCockpitBadge(nCockpit);
    if(nPool !== null) setPoolBadge(nPool);
    if(nAudit !== null) setOrderBadge(nAudit);
    _stampTodoUpdatedAt();
  }catch(e){ console.warn('[角标] 异常', e && e.message); }
}

function sopAToggle(){
  _sopAExpanded = !_sopAExpanded;
  renderSopAssigned();
}

/* 任务详情弹窗：从列表点一行进来，看完整信息 + 话术全文 + 操作 */
function openSopTaskDetail(idOrTask){
  // 既接受任务 id（待办列表），也接受任务对象（360 画像直接点卡片）
  const t = (idOrTask && typeof idOrTask === 'object') ? idOrTask : _sopAssignedGet(idOrTask);
  if(!t) return;
  if(t.id){ (window._sopTaskMap || (window._sopTaskMap = {}))[String(t.id)] = t; }
  const today = todayLocal();
  const overdue = t.task_date && t.task_date < today;
  const isToday = t.task_date === today;
  const dueColor = overdue ? 'var(--danger)' : (isToday ? '#e37400' : 'var(--text-2)');
  const dueText = t.task_date ? (overdue ? dateStr(t.task_date) + '（已逾期）' : (isToday ? '今天到期' : dateStr(t.task_date))) : '无日期';
  const raw = String(t.script_snippet || '').replace(/^【[^】]*】\s*/, '').trim();
  let ownerName = '';
  try{ ownerName = (typeof _biStaffNameOf === 'function' && _biStaffNameOf(t.assignee_user_id)) || ''; }catch(e){}
  if(!ownerName && t.assignee_email) ownerName = String(t.assignee_email).split('@')[0];
  const row = (k, v, color) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px dashed var(--line-3);">
    <span style="color:var(--text-5);font-size:13px;flex-shrink:0;">${k}</span>
    <span style="font-weight:600;font-size:13px;text-align:right;${color ? 'color:' + color + ';' : ''}">${v}</span></div>`;
  const taH = Math.min(320, Math.max(96, Math.ceil(raw.length / 24) * 25 + 30));
  const ttl = '📋 ' + (t.customer_name ? esc(t.customer_name) + ' · ' : '') + '任务详情';
  openModal(ttl, `
    <div style="margin-bottom:14px;">
      ${row('任务', esc(t.task_name || 'SOP 任务'))}
      ${row('客户', t.customer_name ? `<button class="link-btn blue" style="padding:0;font-size:13px;" onclick="closeModal();openProfile('${t.customer_id}')">${esc(t.customer_name)}</button>` : '未填')}
      ${row('到期', dueText, dueColor)}
      ${row('状态', '待完成', '#e37400')}
      ${ownerName ? row('负责人', esc(ownerName)) : ''}
    </div>
    ${raw
      ? `<div class="fg"><label>话术（可直接复制发微信）</label>
           <textarea readonly style="width:100%;height:${taH}px;font-size:13px;line-height:1.8;resize:vertical;">${esc(raw)}</textarea></div>`
      : `<div style="padding:14px;background:var(--bg-2,#f6f7f9);border-radius:8px;font-size:13px;color:var(--text-4);text-align:center;margin-bottom:14px;">这条任务没有附带话术，直接去跟进客户即可</div>`}
    <div class="sop-a-foot" style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:6px;">
      <button style="padding:9px 16px;border:1px solid var(--line);border-radius:8px;background:var(--white);color:var(--text-2);font-size:13px;cursor:pointer;" onclick="closeModal()">关闭</button>
      ${t.customer_id ? `<button style="padding:9px 16px;border:1px solid var(--line);border-radius:8px;background:var(--white);color:var(--text-2);font-size:13px;cursor:pointer;" onclick="closeModal();openProfile('${t.customer_id}')">👤 客户档案</button>` : ''}
      <button style="padding:9px 16px;border:1px solid #c6e5cf;border-radius:8px;background:#eef8f1;color:#137333;font-size:13px;cursor:pointer;" onclick="sopAssignedDone('${t.id}')">✅ 直接标记完成</button>
    </div>
    <div id="sopDrawerActs" style="margin-top:10px;">
      ${raw ? `<button class="btn-primary" style="width:100%;padding:11px 16px;font-size:13.5px;font-weight:700;border-radius:8px;cursor:pointer;" onclick="sopAssignedCopy('${t.id}','drawer')">📋 复制话术并完成</button>
      <div style="font-size:11.5px;color:var(--text-5);margin-top:6px;text-align:center;">复制后这里会出现「打开微信 / 打开企业微信」</div>` : ''}
    </div>
    </div>`);
}

function sopAFilterChanged(){
  _sopAExpanded = false;
  renderSopAssigned();
}

async function renderSopAssigned(){
  const box = document.getElementById('sopAssignedList'); if(!box) return;
  const railBox = document.getElementById('sopFocusRail');
  const today = todayLocal();
  const adminAll = typeof isAdmin === 'function' && isAdmin();
  const kwEl = document.getElementById('sopASearch');
  const kw = ((kwEl && kwEl.value) || '').trim().toLowerCase();
  const ovEl = document.getElementById('sopAOverdueOnly');
  const onlyOverdue = !!(ovEl && ovEl.checked);
  const rows = _sopAssignedRows.filter(t => {
    if(onlyOverdue && !(t.task_date && t.task_date < today)) return false;
    if(!kw) return true;
    return String(t.customer_name || '').toLowerCase().includes(kw)
        || String(t.task_name || '').toLowerCase().includes(kw);
  });
  const tip = document.getElementById('sopAssignedTip');
  if(tip && (kw || onlyOverdue)){
    tip.textContent = `（筛出 ${rows.length} 条 / 共 ${_sopAssignedRows.length} 条）`;
  }else if(tip){
    const past = _sopAssignedRows.filter(t => t.task_date && t.task_date < today).length;
    tip.textContent = `（${adminAll ? '全店 ' : ''}${_sopAssignedRows.length} 条待完成${past ? '，' + past + ' 条已逾期' : ''}）`;
  }
  if(!rows.length){
    box.innerHTML = '<div class="empty-state"><div class="empty-text">没有匹配的 SOP 任务</div></div>';
    return;
  }
  // 客户 7 天内有跟进记录 → 卡片挂「✅ 已跟进」，一眼能看出动过了（不改任务状态）
  await _sopAttachFollowDates(rows);

  const cardOf = t => {
    const overdue = t.task_date && t.task_date < today;
    const isToday = t.task_date === today;
    const _urg = sopUrgentBadge(t, today);
    const dueColor = overdue ? '#d93025' : (isToday ? '#e37400' : '#80868b');
    const dueText = t.task_date ? (overdue ? dateStr(t.task_date) + ' 逾期' : (isToday ? '今天到期' : dateStr(t.task_date))) : '无日期';
    let ownerName = '';
    if(adminAll){
      try{ ownerName = (typeof _biStaffNameOf === 'function' && _biStaffNameOf(t.assignee_user_id)) || ''; }catch(e){}
      if(!ownerName && t.assignee_email) ownerName = String(t.assignee_email).split('@')[0];
    }
    const rawScript = String(t.script_snippet || '').replace(/^【[^】]*】\s*/, '').trim();
    const copyBtn = rawScript
      ? `<button class="sop-a-btn primary" title="复制话术并标记完成" onclick="event.stopPropagation();sopAssignedCopy('${t.id}','list')">📋 复制并完成</button>`
      : '';
    return `<div class="sop-a-card ${sopUrgentCls(t, today)}" data-task-id="${t.id}" onclick="if(event.target.closest('button')) return; openSopTaskDetail('${t.id}')" title="点开看任务详情">
  <div class="sop-a-main">
    <div class="sop-a-title">
      <span class="sop-a-cust" title="打开客户档案" onclick="event.stopPropagation();openProfile('${t.customer_id}')">${esc(t.customer_name || '未填客户')}</span>
      ${ownerName ? `<span class="sop-a-owner">👤 ${esc(ownerName)}</span>` : ''}
      ${_urg.html || `<span class="sop-a-due" style="color:${dueColor};">${dueText}</span>`}
      ${t._fuDate ? `<span class="sop-a-fu">✅ ${String(t._fuDate).slice(5)} 已跟进</span>` : ''}
    </div>
    <div class="sop-a-sub" title="${esc(t.task_name || '')}">${esc(t.task_name || 'SOP 任务')}</div>
  </div>
  <div class="sop-a-acts">
    ${copyBtn}
    <button class="sop-a-btn done" onclick="event.stopPropagation();sopAssignedDone('${t.id}')">✅ 完成</button>
  </div>
  <span class="sop-a-go" title="点开看任务详情">›</span>
</div>`;
  };

  // 「今天必须先做」：只放 p0，最多 3 条——销售一天先保这几件，做完再看下面
  if(railBox){
    const focus = sopFocusRows(rows, today, 3);
    railBox.innerHTML = focus.length ? `<div class="focus-rail">
      <div class="focus-head">🔥 今天必须先做 <b>${focus.length}</b> 件<span class="focus-sub">按紧急性排的，做完这段再看下面</span></div>
      ${focus.map((t, i) => {
        const raw = String(t.script_snippet || '').replace(/^【[^】]*】\s*/, '').trim();
        const why = _sopOverdueHours(t) >= 24 ? '已拖 ' + _sopOverdueText(_sopOverdueHours(t)) : (_isEventTaskName(t.task_name) ? '今天生日/纪念' : '今天到期');
        return `<div class="focus-row" onclick="openSopTaskDetail('${t.id}')" title="点开看任务详情">
          <span class="focus-idx">${i + 1}</span>
          <div class="focus-main"><b>${esc(t.customer_name || '未填客户')}</b> · ${esc(t.task_name || 'SOP 任务')} · <span class="focus-why">${esc(why)}</span></div>
          ${raw ? `<button class="sop-a-btn primary" onclick="event.stopPropagation();sopAssignedCopy('${t.id}','list')">📋 复制并完成</button>` : ''}
        </div>`;
      }).join('')}
    </div>` : '';
  }

  // 搜索 / 只看逾期时回到平铺：这时候是「找那一条」，不再按日子分组
  if(kw || onlyOverdue){
    bkRender('todoSop', box, [{ key:'flat', icon:'🔎', label:'筛选结果', rows:rows.slice(), hint:'' }], cardOf, { limit: rows.length });
    return;
  }

  // 平时分桶（2026-12-19）：逾期 → 今天 → 3 天内 → 7 天内 → 更晚 / 无日期，每组最多 3 条
  const groups = bucketByDue(rows, t => t.task_date, {
    today,
    cmp: (a, b) => sopUrgentCmp(a, b, today)
  });
  bkRender('todoSop', box, groups, cardOf, {});
}

async function sopAssignedCopy(id, from){
  const t = _sopAssignedGet(id); if(!t) return;
  const raw = String(t.script_snippet || '').replace(/^【[^】]*】\s*/, '').trim();
  if(!raw){ toast('这条任务没有话术，用「直接完成」即可'); return; }
  // 复制的内容和驾驶舱一致：带【客户名】前缀
  const r = await sopCopyAndComplete(t.id, `【${t.customer_name || ''}】${raw}`);
  if(!r.ok) return;

  const cardEl = (from === 'list')
    ? document.querySelector('#sopAssignedList .sop-a-card[data-task-id="' + t.id + '"]')
    : null;

  // 列表行式：这一行就地变绿，右边长出「打开微信 / 打开企业微信 / 再复制一次」，行高不变、不铺开
  if(r.copied && cardEl){
    cardEl.classList.add('copied');
    cardEl.setAttribute('title', '话术已复制，去微信/企微粘贴发送');
    cardEl.innerHTML = `
  <div class="sop-a-main">
    <div class="sop-a-copied-note">✅ 已复制！去微信/企微粘贴发送给 ${esc(t.customer_name || '客户')}</div>
    <div class="sop-a-sub">任务已完成 · ${esc(t.task_name || 'SOP 任务')}</div>
  </div>
  <div class="sop-a-acts">${sopJumpButtonsHtml('list')}</div>`;
    toast('✅ 话术已复制，任务已完成', 'success');
    sopPruneTodoRow(t.id, false);
    if(typeof renderSOPTasks === 'function'){ try{ renderSOPTasks(); }catch(e){} }
    return;
  }

  toast('✅ 话术已复制，任务已完成', 'success');
  sopPruneTodoRow(t.id, true);
  if(typeof renderSOPTasks === 'function'){ try{ renderSOPTasks(); }catch(e){} }

  // 详情弹窗里复制的：就在「复制话术并完成」原来的位置换成「已复制 + 打开微信 / 打开企业微信 / 再复制一次」，
  // 微信、企微是这一下的下一级动作，不再和它并列
  if(from === 'drawer' && r.copied){
    const host = document.getElementById('sopDrawerActs');
    if(host){
      host.innerHTML = `<div class="sop-a-copied-note" style="margin-bottom:9px;">✅ 话术已复制！去微信/企微粘贴发送给 ${esc(t.customer_name || '客户')}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">${sopJumpButtonsHtml('list')}</div>`;
      return;
    }
  }
  try{ if(typeof closeModal === 'function') closeModal(); }catch(e){}
}

async function sopAssignedDone(id){
  const t = _sopAssignedGet(id); if(!t) return;
  if(!await appConfirm('确认这条任务已经做完了？', { title:'标记完成', okText:'已完成' })) return;
  const r = await sopCopyAndComplete(t.id, '');
  if(!r.ok) return;
  toast('✅ 任务已完成', 'success');
  try{ if(typeof closeModal === 'function') closeModal(); }catch(e){}
  sopPruneTodoRow(t.id, true);
  if(typeof renderSOPTasks === 'function'){ try{ renderSOPTasks(); }catch(e){} }
}

async function sopReCopy(){
  const s = window._sopJumpScript || '';
  if(!s){ toast('没有可复制的内容', 'warning'); return; }
  const ok = await copyText(s);
  toast(ok ? '已重新复制到剪贴板' : '复制失败，请手动选中复制', ok ? 'success' : 'error');
}

function openReminderDialog(custId){
  const cust = (_custRows||[]).find(r => String(r.id) === String(custId)) || _profileCust;
  const custName = cust ? cust[S.cName] : '';
  const typeOpts = ['回访跟进','到店邀约','生日祝福','纪念日关怀','售后保养','节日问候','其他'].map(t => `<option>${t}</option>`).join('');
  openFormDrawer({
    title:'📌 给客户加提醒', submitText:'保存提醒', onConfirm: () => submitProfileReminder(custId),
    body: `
<div class="fg"><label>关联客户</label><input value="${esc(custName)}（已锁定）" disabled></div>
<div class="fg"><label>提醒标题 *</label><input id="pdTitle" placeholder="如：婚戒保养回访"></div>
<div class="fg-row">
<div class="fg"><label>类型</label><select id="pdType">${typeOpts}</select></div>
<div class="fg"><label>到期日期</label><input id="pdDue" type="date"></div>
</div>`
  });
}
async function submitProfileReminder(custId){
  const title = document.getElementById('pdTitle').value.trim();
  const type = document.getElementById('pdType').value;
  const due = document.getElementById('pdDue').value || null;
  if(!title){ toast('请填写提醒标题', 'error'); return; }
  const { data: ins, error } = await db.from('reminders').insert({ title, type, customer_id: Number(custId), due_date: due, is_done: false, created_by: me.id }).select('id');
  if(error){ toast('添加失败：'+error.message, 'error'); return; }
  if(ins && ins[0]) _notifiedKeys.add('rem:'+ins[0].id);
  closeFormDrawer(); toast('提醒已添加');
}
async function saveReminder(){
  const title = document.getElementById('rmTitle').value.trim();
  const customer_id = document.getElementById('rmCustomer').value || null;
  const type = document.getElementById('rmType').value;
  const due = document.getElementById('rmDue').value || null;
  if(!title){ toast('请填写提醒标题', 'error'); return; }
  const { data: ins, error } = await db.from('reminders').insert({ title, type, customer_id: customer_id ? Number(customer_id) : null, due_date: due, is_done: false, created_by: me.id }).select('id');
  if(error){ toast('添加失败：'+error.message, 'error'); return; }
  if(ins && ins[0]) _notifiedKeys.add('rem:'+ins[0].id);
  document.getElementById('rmTitle').value = ''; document.getElementById('rmDue').value = '';
  toast('提醒已添加'); loadReminders();
}
function _reminderOwnershipFilter(q){
  if(isSales()) return q.eq('created_by', me.id);
  if(isStoreOwner() && !isSuperAdmin()){
    const managedIds = _staffRows.filter(s => STORE_MANAGED_ROLES.includes(s[S.sRole])).map(s => s[S.sUserId]);
    return q.in('created_by', managedIds.length ? managedIds : [me.id]);
  }
  return q;
}
async function toggleReminder(id, done){
  const { error } = await updateWithAudit('reminders', { is_done: done },
    done ? { done_at: new Date().toISOString(), done_by: (me&&me.id)||null, done_by_name: (me&&me.name)||'' } : null,
    q => _reminderOwnershipFilter(q.eq('id', id)));
  if(error){ toast('更新失败：'+error.message, 'error'); return; }
  loadReminders();
}
async function deleteReminder(id){
  const ok = await appConfirm('确认彻底删除该待办？删除后不可恢复。\n（如需保留记录，取消勾选完成即可，不要点删除。）', { title:'删除待办', okText:'删除' });
  if(!ok) return;
  let q = db.from('reminders').delete().eq('id', id);
  q = _reminderOwnershipFilter(q);
  const { error } = await q;
  if(error){ console.error('删除待办失败', error); toast('删除失败：'+(error.message||error), 'error'); return; }
  toast('已删除'); loadReminders();
}
async function clearDoneReminders(){
  const doneRows = _reminderRows.filter(r => r.is_done);
  if(!doneRows.length){ toast('当前没有已完成的待办', 'warning'); return; }
  const ok = await appConfirm(`确定彻底移除 ${doneRows.length} 条已完成待办？删除后不可恢复。`, { title:'清除已完成待办', okText:'清除' });
  if(!ok) return;
  let q = db.from('reminders').delete().eq('is_done', true);
  q = _reminderOwnershipFilter(q);
  const { error } = await q;
  if(error){ console.error('清除已完成待办失败', error); toast('清除失败：'+(error.message||error), 'error'); return; }
  toast('已清除已完成待办', 'success'); loadReminders();
}
async function clearMyMessages(){
  if(!me || !me.email) return;
  const ok = await appConfirm('确定清空收件箱？全部消息将被删除且不可恢复。', { title:'清空收件箱', okText:'清空' });
  if(!ok) return;
  const { error } = await db.from('messages').delete().eq('to_email', me.email);
  if(error){ console.error('清空收件箱失败', error); toast('清除失败：'+(error.message||error), 'error'); }
  else { toast('已清除'); await loadMessages(); }
}