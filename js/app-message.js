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
  _notifyTimer = setInterval(() => {
    if(me && _appBooted) scanDueNotifications(false);
    if(isMsgOpen()) loadMessages(); // 面板开着时顺带刷新列表与未读角标
  }, 60000);
  try{
    if(_notifyChannel) _notifyChannel.unsubscribe();
    _notifyChannel = db.channel('crm-notify-channel')
      .on('postgres_changes', { event:'INSERT', schema:'public', table:'messages' }, () => { scanDueNotifications(false); if(isMsgOpen()) loadMessages(); })

      .on('postgres_changes', { event:'INSERT', schema:'public', table:'reminders' }, () => scanDueNotifications(false))
      .on('postgres_changes', { event:'INSERT', schema:'public', table:'sop_tasks' }, () => scanDueNotifications(false))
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
  if (willOpen) loadMessages();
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
    return `<div style="display:flex;align-items:center;gap:10px;padding:12px;border:1px solid var(--line-3);border-radius:10px;margin-bottom:10px;background:var(--white);${doneStyle}">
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