// ==========================================
// app-calendar.js - 营销日历
// 月历渲染、事件增删改、客户节点提醒
// 2026-12-16 由 app-order.js 机械拆分：代码原样搬运，未改逻辑。
// ==========================================

/* ================== 5. 营销日历模块 ================== */
let _calYear = new Date().getFullYear();
let _calMonth = new Date().getMonth();
let _calEvents = [];

function changeMonth(offset) {
  _calMonth += offset;
  if (_calMonth < 0) { _calMonth = 11; _calYear--; }
  else if (_calMonth > 11) { _calMonth = 0; _calYear++; }
  loadCalendar();
}

/**
 * 拉日历要用的客户。
 * 可见范围与 RLS 一致：
 *   店长 / 超管 → 全店
 *   销售顾问   → 自己名下的 + 最后一次接待是自己的
 * 公海客户（owner_id 为空）不进个人日历。
 * 另外 customers 有 2000+ 行，PostgREST 单次默认最多回 1000 条，必须分页。
 */
async function fetchCalendarCustomers() {
  const PAGE = 1000;
  const out = [];
  const myId = me && me.id;
  if (!myId) return out;
  const seeAll = typeof isAdmin === 'function' && isAdmin();   // 超管 + 店长

  for (let from = 0; from < 50000; from += PAGE) {
    let q = db.from('customers')
      .select('id, name, phone, birthday, anniversary, owner_id, last_visit_staff_id')
      .order('id');
    if (!seeAll) q = q.or(`owner_id.eq.${myId},last_visit_staff_id.eq.${myId}`);
    const res = await safeCall(q.range(from, from + PAGE - 1));
    const rows = res.data || [];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

async function loadCalendar() {
  const addBtn = document.querySelector('button[onclick*="openAddCalendarEvent"]');
  if (addBtn) addBtn.style.display = isAdmin() ? 'inline-block' : 'none';
  const titleEl = document.getElementById('calendarTitle'); if (titleEl) titleEl.textContent = `${_calYear}年 ${_calMonth + 1}月`;
  
  const startDate = localDateStr(new Date(_calYear, _calMonth, 1));
  const endDate = localDateStr(new Date(_calYear, _calMonth + 1, 0));
  const [evRes, remRes, allCusts] = await Promise.all([
    safeCall(db.from('marketing_events').select('*').gte('event_date', startDate).lte('event_date', endDate)),
    safeCall(db.from('reminders').select('id, title, due_date, customer_id').eq('is_done', false).gte('due_date', startDate).lte('due_date', endDate)),
    fetchCalendarCustomers()
  ]);

  _calEvents = evRes.data || [];
  const allRems = remRes.data || [];
  const dayData = {};
  
  const pushData = (dateStr, type, title, id, color) => {
    if (!dateStr) return;
    const dStr = String(dateStr).slice(0, 10);
    if (!dayData[dStr]) dayData[dStr] = [];
    dayData[dStr].push({ type, title, id, color });
  };
  
  _calEvents.forEach(e => {
    const start = new Date(e.event_date);
    const end = e.end_date ? new Date(e.end_date) : start;
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      if (d.getMonth() === _calMonth) pushData(localDateStr(d), 'event', e.title, e.id, '#d93025');
    }
  });
  allRems.forEach(r => pushData(r.due_date, 'reminder', r.title, r.id, '#e37400'));
  allCusts.forEach(c => {
    const cName = c.name ? c.name : (c.phone ? `尾号${c.phone.slice(-4)}` : '未命名');
    if (c.birthday) { const m = new Date(c.birthday).getMonth(); if (m === _calMonth) pushData(`${_calYear}-${pad2(_calMonth + 1)}-${pad2(new Date(c.birthday).getDate())}`, 'birthday', `${cName} 生日`, c.id, '#9334e6'); }
    if (c.anniversary) { const m = new Date(c.anniversary).getMonth(); if (m === _calMonth) pushData(`${_calYear}-${pad2(_calMonth + 1)}-${pad2(new Date(c.anniversary).getDate())}`, 'anniversary', `${cName} 纪念日`, c.id, '#1e8e3e'); }
  });
  
  const grid = document.getElementById('calendarGrid'); if (!grid) return;
  grid.style.gridTemplateColumns = 'repeat(7, minmax(0, 1fr))'; grid.style.gap = '4px';
  
  const firstDay = new Date(_calYear, _calMonth, 1).getDay();
  const offset = firstDay === 0 ? 6 : firstDay - 1;
  const daysInMonth = new Date(_calYear, _calMonth + 1, 0).getDate();
  const daysInPrevMonth = new Date(_calYear, _calMonth, 0).getDate();
  const todayStr = todayLocal();
  
  let html = '';
  for (let i = 0; i < offset; i++) html += `<div style="min-width:0; overflow:hidden; min-height:100px;background:#fafafa;border:1px solid var(--line-4);border-radius:8px;padding:8px;opacity:0.5;"><div style="text-align:right;font-size:12px;">${daysInPrevMonth - offset + i + 1}</div></div>`;
  for (let i = 1; i <= daysInMonth; i++) {
    const isToday = localDateStr(new Date(_calYear, _calMonth, i)) === todayStr;
    const dateStr = localDateStr(new Date(_calYear, _calMonth, i));
    const events = dayData[dateStr] || [];
    
    let eventHtml = '';
    if (events.length > 0) {
      eventHtml = events.slice(0, 2).map(ev => `<div style="font-size:11px;color:var(--white);background:${ev.color};border-radius:4px;padding:2px 4px;margin-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;" onclick="event.stopPropagation();handleCalEventClick('${ev.type}','${ev.id}')">${esc(ev.title)}</div>`).join('');
      if (events.length > 2) eventHtml += `<div style="font-size:10px; color:var(--brand); font-weight:600; text-align:center; cursor:pointer; padding:2px 0; background:var(--brand-bg); border-radius:4px; margin-bottom:4px;" onclick="event.stopPropagation();handleDayClick('${dateStr}')">还有 ${events.length - 2} 项...</div>`;
    }
    html += `
      <div style="min-width:0; overflow:hidden; min-height:100px;background:var(--white);border:1px solid ${isToday ? 'var(--brand)' : 'var(--line-4)'};border-radius:8px;padding:8px;cursor:pointer;transition:all .2s;" onclick="handleDayClick('${dateStr}')" onmouseover="this.style.boxShadow='0 4px 12px rgba(0,0,0,0.05)'" onmouseout="this.style.boxShadow='none'">
        <div style="text-align:right;font-size:14px;font-weight:${isToday ? '700' : '400'};color:${isToday ? 'var(--brand)' : 'var(--text-8)'};margin-bottom:4px;">${i}</div>
        <div style="overflow-y:auto;max-height:70px;">${eventHtml}</div>
      </div>`;
  }
  const totalCells = offset + daysInMonth, nextMonthDays = 42 - totalCells;
  for (let i = 1; i <= nextMonthDays; i++) html += `<div style="min-width:0; overflow:hidden; min-height:100px;background:#fafafa;border:1px solid var(--line-4);border-radius:8px;padding:8px;opacity:0.5;"><div style="text-align:right;font-size:12px;">${i}</div></div>`;
  
  window._calendarDayData = dayData;
  grid.innerHTML = html;
}

function handleCalEventClick(type, id) {
  if (type === 'birthday' || type === 'anniversary' || type === 'reminder') { openProfile(id); return; }
  if (type === 'event') {
    const ev = _calEvents.find(e => String(e.id) === String(id)); if (!ev) return;
    openSearchModal('📅 活动详情', `
      <div style="padding: 10px 4px;">
        <div style="font-size: 20px; font-weight: bold; color: var(--text); margin-bottom: 12px;">${esc(ev.title)}</div>
        <div style="display: flex; gap: 16px; font-size: 13px; color: var(--text-2); margin-bottom: 16px; border-bottom: 1px solid var(--line-3); padding-bottom: 12px;">
          <div>📅 开始：<b>${dateStr(ev.event_date)}</b></div>
          <div>📅 结束：<b>${dateStr(ev.end_date || ev.event_date)}</b></div>
        </div>
        <div style="font-size: 13px; font-weight: 600; margin-bottom: 8px;">📝 活动内容 / 规则</div>
        <div style="background: var(--bg); padding: 12px; border-radius: 8px; font-size: 13px; color: var(--text-8); line-height: 1.6; white-space: pre-wrap; margin-bottom: 24px;">${ev.content ? esc(ev.content) : '<span style="color:var(--text-5);">管理员未填写详细内容</span>'}</div>
        <div style="display: flex; gap: 12px; justify-content: flex-end;">
          <button class="btn-secondary" onclick="closeSearchModal()" style="padding: 10px 24px;">关闭</button>
          ${isAdmin() ? `<button class="btn-secondary" onclick="openEditCalendarEvent('${ev.id}')" style="padding: 10px 24px;">✏️ 编辑此活动</button>` : ''}
          ${isAdmin() ? `<button class="btn-primary" onclick="deleteCalendarEvent('${ev.id}')" style="padding: 10px 24px; background: var(--danger);">🗑 删除此活动</button>` : ''}
        </div>
      </div>
    `);
  }
}

async function deleteCalendarEvent(id) {
  if (!isAdmin()) return;
  const ok = await appConfirm('确定删除该营销活动？删除后不可恢复。', { title: '删除活动', okText: '删除' });
  if (!ok) return;
  const { error } = await db.from('marketing_events').delete().eq('id', id);
  if (error) toast('删除失败：' + error.message, 'error');
  else { toast('已删除'); closeSearchModal(); loadCalendar(); }
}

function openCalendarEventForm(ev, defaultDate) {
  if (!isAdmin()) { toast('仅店长/超管可编辑活动', 'warning'); return; }
  const isEdit = !!ev;
  const dateVal = isEdit ? String(ev.event_date).slice(0, 10) : (defaultDate || todayLocal());
  const endVal = isEdit ? String(ev.end_date || ev.event_date).slice(0, 10) : dateVal;
  const advanceVal = (isEdit && ev.advance_days != null) ? ev.advance_days : 7;
  openFormDrawer({
    title: isEdit ? '✏️ 编辑营销活动' : '📅 添加营销活动',
    submitText: isEdit ? '保存修改' : '保存活动',
    accent: '#1a73e8',
    onConfirm: async () => {
      const title = document.getElementById('evTitle')?.value.trim();
      const date = document.getElementById('evDate')?.value;
      const endDate = document.getElementById('evEndDate')?.value || date;
      const content = document.getElementById('evContent')?.value.trim() || null;
      const autoSop = !!document.getElementById('evAutoSop')?.checked;
      const advanceDays = Math.max(0, parseInt(document.getElementById('evAdvanceDays')?.value) || 7);
      if (!title || !date) { toast('请填写完整信息', 'error'); return; }
      if (endDate < date) { toast('结束日期不能早于开始日期', 'error'); return; }
      
      const payload = { title, event_date: date, end_date: endDate, content, auto_sop: autoSop, advance_days: advanceDays };
      const { error } = isEdit
        ? await db.from('marketing_events').update(payload).eq('id', ev.id)
        : await db.from('marketing_events').insert([{ ...payload, created_by: me.id }]);
      if (error) { toast((isEdit ? '修改' : '保存') + '失败：' + error.message, 'error'); return; }
      closeFormDrawer(); toast(isEdit ? '活动已更新' : '营销活动已添加'); loadCalendar();
    },
    body: `
      <div class="fg"><label>活动名称 *</label><input id="evTitle" value="${isEdit ? esc(ev.title) : ''}" placeholder="如：五一黄金克减 / 店庆抽奖"></div>
      <div class="fg-row">
        <div class="fg"><label>开始日期 *</label><input id="evDate" type="date" value="${dateVal}"></div>
        <div class="fg"><label>结束日期（如果是多天）</label><input id="evEndDate" type="date" value="${endVal}"></div>
      </div>
      <div class="fg"><label>活动内容/规则详情（选填）</label><textarea id="evContent" rows="3" placeholder="如：全场足金克减30，珠宝类满5000减200，进店送伴手礼...">${isEdit && ev.content ? esc(ev.content) : ''}</textarea></div>
      <div class="fg-row">
        <div class="fg"><label>自动推送 SOP 关怀</label>
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-6);">
            <input id="evAutoSop" type="checkbox" style="width:auto;" ${isEdit && ev.auto_sop ? 'checked' : ''}> 到点自动生成员工回访任务
          </label>
        </div>
        <div class="fg"><label>提前天数</label><input id="evAdvanceDays" type="number" min="0" max="60" value="${advanceVal}"></div>
      </div>
      ${isEdit ? `<div style="font-size:12px;color:var(--text-5);margin-top:4px;">提示：自动生成的节日活动若修改「活动名称」，SOP 规则里对应的 target_value 需同步改成新名称，否则不会自动推送。</div>` : ''}
    `
  });
}

function openAddCalendarEvent(defaultDate) {
  openCalendarEventForm(null, defaultDate);
}

function openEditCalendarEvent(id) {
  const ev = _calEvents.find(e => String(e.id) === String(id));
  if (!ev) { toast('未找到活动', 'error'); return; }
  closeSearchModal();
  openCalendarEventForm(ev);
}

window.handleDayClick = function(dateStr) {
  const dayData = window._calendarDayData || {};
  const events = dayData[dateStr] || [];
  if (events.length === 0) { if (isAdmin()) openAddCalendarEvent(dateStr); return; }
  
  const listHtml = events.map(ev => `<div style="display: flex; justify-content: space-between; align-items: center; padding: 12px; border-radius: 8px; background: ${ev.color}15; border-left: 4px solid ${ev.color}; margin-bottom: 8px;"><div style="font-size: 13px; color: var(--text-8); font-weight: 500;">${esc(ev.title)}</div><button class="link-btn blue" onclick="closeSearchModal(); handleCalEventClick('${ev.type}', '${ev.id}')">查看</button></div>`).join('');
  const addBtnHtml = isAdmin() ? `<button class="btn-primary" style="width: 100%; margin-top: 20px; padding: 12px;" onclick="closeSearchModal(); openAddCalendarEvent('${dateStr}')">+ 添加新事件</button>` : '';
  const html = `<div style="padding: 4px;"><div style="font-size: 15px; font-weight: 600; margin-bottom: 16px; color: var(--text);">📅 ${dateStr} 的事件</div><div style="display: flex; flex-direction: column; max-height: 50vh; overflow-y: auto;">${listHtml}</div>${addBtnHtml}</div>`;
  openSearchModal('日历详情', html);
};
