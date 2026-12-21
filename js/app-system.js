
// ==========================================
// app-system.js - 员工管理、个人资料、系统设置、数据备份回收站
// 依赖：app-core.js, app-shared.js
// ==========================================

/* ================== 1. 员工管理 ================== */
function parseIntSafe(v){ const n = Number(v); return Number.isInteger(n) ? n : null; }
function renderStaffTable(){
  const tb = document.getElementById('staffTbody'); if(!tb) return;
  tb.innerHTML = _staffRows.map(s => {
    const sid = parseIntSafe(s.id);
    const isActive = Boolean(s.is_active ?? true);
    const created = s.created_at ? new Date(s.created_at).toLocaleDateString('zh-CN') : '-';
    const roleStr = esc(s[S.sRole] || '');
    const rc = { '超级管理员':'t-admin', '店长':'t-manage', '销售顾问':'t-sales', '财务':'t-finance' }[roleStr] || 't-sales';
    const st = isActive 
  ? '<span class="tag" style="background:var(--success-bg);color:#137333;font-weight:600;padding:2px 8px;border-radius:4px;">正常</span>' 
  : '<span class="tag" style="background:var(--danger-bg-2);color:var(--danger);font-weight:600;padding:2px 8px;border-radius:4px;">已停用</span>';
    const emailAttr = jsAttr(s[S.sEmail] || '');
    const safeEmail = esc(s[S.sEmail] || '-');
    const safeName = esc(s[S.sName] || '');
    const safePhone = esc(s[S.sPhone] || '-');
    const safeUserId = s.user_id || '';
    return `
      <tr>
        <td style="text-align:center; white-space: nowrap;">
          <div style="display:flex; flex-direction:column; align-items:center; gap:4px;">
            <b style="font-size:14px; color:var(--text);">${safeName}</b>
            <div>${st}</div>
          </div>
        </td>
        <td>${safeEmail}</td>
        <td><span class="role-tag ${rc}">${roleStr}</span></td>
        <td>${safePhone}</td>
        <td style="font-size:12px;color:var(--text-6);">创建：${created}</td>
        <td style="white-space:nowrap;">
          <button class="link-btn blue" onclick="openEditStaff('${sid}')">编辑</button>
          <button class="link-btn danger" onclick="openResetStaffPassword('${safeUserId}', '${emailAttr}')">重置密码</button>
          ${s.user_id !== me.id ? `<button class="link-btn danger" onclick="deleteStaff('${sid}')">删除</button>` : ''}
          <button class="link-btn ${isActive ? 'danger' : 'green'}" onclick="toggleStaffActive('${sid}', ${isActive})">${isActive ? '停用' : '启用'}</button>
        </td>
      </tr>
    `;
  }).join('');
}

async function loadStaff(){
  if(!isAdmin()){ document.getElementById('page-staff').innerHTML = '<div class="empty-state"><div class="empty-icon">👤</div><div class="empty-text">无权限访问</div></div>'; return; }
  try{
    // 走 loadStaffCache：与启动时的员工缓存共用同一个 staff_manager 请求，
    // 进员工页不再额外多发一次约 1 秒的云函数调用。
    await loadStaffCache();
    renderStaffTable();
  }catch(e){ toast('加载员工失败：'+e.message, 'error'); }
}

// 当前登录人能分配的角色：只能授予不高于自己的角色，防止店长把别人提成超管
function assignableRoles() {
  const RANK = { '超级管理员': 100, '店长': 80, '财务': 50, '销售顾问': 50 };
  const myRank = RANK[me?.role] ?? 0;
  return ['销售顾问', '财务', '店长', '超级管理员'].filter(r => RANK[r] <= myRank);
}

// 1. 新增员工弹窗
function openAddStaff(){
  const roleOptions = assignableRoles().map(r => `<option>${r}</option>`).join('');
  openModal('新增员工', `<div class="fg-row"><div class="fg"><label>姓名 *</label><input id="stName"></div><div class="fg"><label>角色 *</label><select id="stRole">${roleOptions}</select></div></div><div class="fg"><label>工作邮箱 *</label><input id="stEmail" type="email" placeholder="用于登录"></div><div class="fg"><label>初始密码 *</label><input id="stPwd" type="password" placeholder="至少6位"></div><div class="fg"><label>确认密码 *</label><input id="stPwdConfirm" type="password"></div><div class="fg"><label>手机号</label><input id="stPhone"></div><div style="background:var(--brand-bg);color:var(--brand);padding:10px 14px;border-radius:8px;font-size:12px;margin-bottom:14px;line-height:1.6">💡 保存后系统自动创建登录账号。个人业绩目标请前往【系统设置-业绩目标设置】中统一配置。</div><button class="btn-primary" style="width:100%;padding:12px;font-size:14px" id="btnSaveStaff" onclick="saveNewStaff()">保存并创建账号</button>`);
}

// 2. 保存新增员工
async function saveNewStaff(){
  const name = document.getElementById('stName').value.trim(), email = document.getElementById('stEmail').value.trim();
  const pwd = document.getElementById('stPwd').value, pwd2 = document.getElementById('stPwdConfirm').value;
  const role = document.getElementById('stRole').value, phone = document.getElementById('stPhone').value.trim();
  
  if(!name || !email || !pwd){ toast('姓名、邮箱、密码必填', 'error'); return; }
  if(pwd !== pwd2){ toast('两次密码不一致', 'error'); return; }
  if(pwd.length < 6){ toast('密码至少6位', 'error'); return; }
  
  const btn = document.getElementById('btnSaveStaff'); btn.disabled = true; btn.textContent = '创建中...';
  try{
    await callStaffFn('create', { name, email, password:pwd, role, phone, is_active:true });
    closeModal(); toast('员工账号已创建', 'success'); loadStaff();
  }catch(e){ toast('创建失败：'+e.message, 'error'); }
  finally{ btn.disabled = false; btn.textContent = '保存并创建账号'; }
}

// 3. 编辑员工弹窗
function openEditStaff(id){
  const numId = parseIntSafe(id);
  const s = _staffRows.find(x => parseIntSafe(x.id) === numId);
  if(!s){ toast('未找到该员工', 'error'); return; }
  currentOriginalEmail = s[S.sEmail];
  const isActive = Boolean(s.is_active ?? true);
  
  openModal('编辑员工', `
<div class="fg-row"><div class="fg"><label>姓名</label><input id="stName" value="${esc(s[S.sName])}"></div><div class="fg"><label>角色</label><select id="stRole">${assignableRoles().map(r => `<option ${s[S.sRole]===r?'selected':''}>${r}</option>`).join('')}</select></div></div>

<div class="fg">
  <label>工作邮箱</label>
  <div style="display:flex; gap:8px; align-items:center;">
    <input id="stEmail" type="email" value="${esc(s[S.sEmail])}" disabled style="flex:1; background:var(--bg-2); color:var(--text-3); cursor:not-allowed;">
    <button type="button" id="btnToggleStaffEmail" class="btn-secondary" style="padding:9px 14px; font-size:13px; flex-shrink:0; white-space:nowrap;" onclick="toggleEmailInputState('stEmail', 'btnToggleStaffEmail', 'staffEmailUnlockTip', '${jsAttr(s[S.sEmail])}')">修改</button>
  </div>
  <div id="staffEmailUnlockTip" style="display:none; font-size:11px; color:var(--danger); margin-top:6px; line-height:1.4;">
    ⚠️ 修改邮箱后，该员工下次登录必须使用新邮箱！<br><span style="color:var(--text-6);">(点击“取消”可还原为原邮箱)</span>
  </div>
</div>

<div class="fg"><label>账号状态</label><select id="stIsActive"><option value="true" ${isActive?'selected':''}>正常启用</option><option value="false" ${!isActive?'selected':''}>停用</option></select></div>
<div class="fg"><label>手机号</label><input id="stPhone" value="${esc(s[S.sPhone]||'')}"></div>
<button class="btn-primary" style="width:100%;padding:12px;font-size:14px" onclick="saveEditStaff('${numId}')">保存修改</button>`);
}


// 4. 保存编辑员工
async function saveEditStaff(staffId){
  const numId = parseIntSafe(staffId);
  if(numId === null){ toast('缺少员工ID', 'error'); return; }
  
  const editName = document.getElementById('stName')?.value || '';
  const editRole = document.getElementById('stRole')?.value || '';
  const editPhone = document.getElementById('stPhone')?.value || '';
  const editIsActive = document.getElementById('stIsActive')?.value === 'true';
  const editEmail = document.getElementById('stEmail')?.value.trim() || '';
  
  const btn = document.querySelector('#modalBody .btn-primary');
  if(btn) { btn.disabled = true; btn.textContent = '保存中...'; }

  try{
    // 👇 核心逻辑：如果邮箱变了，先调接口改邮箱
    if (editEmail && editEmail !== currentOriginalEmail) {
      if (!editEmail.includes('@')) throw new Error('邮箱格式不正确');
      await callEdgeFn('staff_manager', { 
        action:'update_email', 
        id: numId, 
        new_email: editEmail 
      });
    }

    // 然后再更新其他资料
    await callStaffFn('update', { 
      id:numId, 
      name:editName, 
      role:editRole, 
      phone:editPhone, 
      is_active:editIsActive 
    });
    
    toast('保存成功', 'success'); 
    closeModal(); 
    loadStaff();
  }catch(e){ 
    toast('保存失败：'+e.message, 'error'); 
  } finally {
    if(btn) { btn.disabled = false; btn.textContent = '保存修改'; }
  }
}

async function toggleStaffActive(id, oldActive){
  const numId = parseIntSafe(id); const newVal = !oldActive;
  const ok = await appConfirm(newVal ? '确定启用该账号？' : '确定停用？停用后无法登录。', { title:'账号状态', okText:'确认' });
  if(!ok) return;
  try{
    await callStaffFn('update', { id:numId, is_active:newVal });
    toast(newVal ? '账号已启用' : '账号已停用', 'success'); loadStaff();
  }catch(e){ toast('状态切换失败：'+e.message, 'error'); }
}

async function deleteStaff(id){
  const numId = parseIntSafe(id);
  const idx = _staffRows.findIndex(x => parseIntSafe(x.id) === numId);
  if(idx === -1){ toast('未找到该员工', 'error'); return; }
  const ok = await appConfirm('确认删除员工「'+_staffRows[idx][S.sName]+'」？', { title:'删除员工', okText:'删除' });
  if(!ok) return;
  try{
    await callStaffFn('delete', { id:numId });
    _staffRows.splice(idx, 1); renderStaffTable(); toast('已删除');
  }catch(e){ toast('删除失败：'+e.message, 'error'); loadStaff(); }
}

function openResetStaffPassword(userId, email){
  if(!isAdmin()){ toast('无权操作', 'error'); return; }
  openFormDrawer({
    title:'🔑 强制重置密码', submitText:'确认重置', accent:'#d93025',
    onConfirm: async () => {
      const newPwd = document.getElementById('resetStaffPwd').value;
      if(!newPwd || newPwd.length < 6){ toast('密码至少 6 位', 'error'); return; }
      try {
        await callEdgeFn('staff_manager', { action:'reset_password', user_id: userId, new_password: newPwd });
        closeFormDrawer(); toast('✅ 密码已重置，请告知员工。', 'success');
      } catch(e) { toast('重置失败：'+e.message, 'error'); }
    },
    body: `
      <div style="background:var(--danger-bg);color:var(--danger);padding:12px;border-radius:8px;margin-bottom:16px;font-size:13px;">⚠️ 为员工 <b>${esc(email)}</b> 强制设置新密码。</div>
      <div class="fg"><label>新密码 *</label>
        <div style="display:flex;gap:8px;align-items:center;">
          <input id="resetStaffPwd" type="password" autocomplete="new-password" placeholder="输入至少 6 位的新密码" style="flex:1;">
          <label style="font-size:12px;color:var(--text-6);white-space:nowrap;cursor:pointer;display:flex;align-items:center;gap:4px;">
            <input type="checkbox" onchange="const i=document.getElementById('resetStaffPwd');if(i)i.type=this.checked?'text':'password';"> 显示
          </label>
        </div>
      </div>
    `
  });
}

// 通用：切换邮箱输入框的解锁/锁定状态
function toggleEmailInputState(inputId, btnId, tipId, originalEmail) {
  const input = document.getElementById(inputId);
  const btn = document.getElementById(btnId);
  const tip = document.getElementById(tipId);
  
  if (input.disabled) {
    // 解锁编辑
    input.disabled = false; 
    input.style.background = '#fff'; 
    input.style.color = '#333'; 
    input.style.cursor = 'text'; 
    input.focus();
    
    btn.textContent = '取消'; 
    btn.style.color = '#d93025'; 
    btn.style.borderColor = '#fce4ec'; 
    btn.style.background = '#fff5f5'; 
    tip.style.display = 'block';
  } else {
    // 锁定并还原
    input.disabled = true; 
    input.value = originalEmail; // 👈 一键还原原始邮箱
    input.style.background = '#f1f3f4'; 
    input.style.color = '#80868b'; 
    input.style.cursor = 'not-allowed';
    
    btn.textContent = '修改'; 
    btn.style.color = ''; 
    btn.style.borderColor = ''; 
    btn.style.background = ''; 
    tip.style.display = 'none';
  }
}

/* ================== 2. 个人资料 ================== */
let _prefTouchedInDrawer = false;

// 悬浮按钮开关：勾选即生效（不跟「保存资料」一起提交，免得弹「信息未变化」）
function onPrefScrollJumperChange(on){
  _prefTouchedInDrawer = true;
  if (typeof setScrollJumperPref === 'function') setScrollJumperPref(on);
}

function openProfileDrawer(){
  document.getElementById('editNameInput').value = me.name;
  document.getElementById('editPhoneInput').value = me.phone;
  const emailWrap = document.getElementById('editEmailWrap');
  if (emailWrap) {
    emailWrap.innerHTML = `
      <label>工作邮箱</label>
      <div style="display:flex; gap:8px; align-items:center;">
        <input id="editEmailInput" value="${esc(me.email)}" disabled style="flex:1; background:var(--bg-2); color:var(--text-3); cursor:not-allowed;">
        <button type="button" id="btnToggleEmail" class="btn-secondary" style="padding:9px 14px; font-size:13px; flex-shrink:0; white-space:nowrap;" onclick="toggleEmailInputState('editEmailInput', 'btnToggleEmail', 'emailUnlockTip', '${jsAttr(me.email)}')">修改</button>
      </div>
      <div id="emailUnlockTip" style="display:none; font-size:11px; color:var(--danger); margin-top:6px; line-height:1.4;">
        ⚠️ 修改邮箱后，下次登录必须使用新邮箱，请确保输入正确！<br><span style="color:var(--text-6);">(点击“取消”可还原)</span>
      </div>
    `;
  }
  const cdi = document.getElementById('msgAutoCleanInput');
  if(cdi && me.msg_auto_clean_days) cdi.value = me.msg_auto_clean_days;
  const pj = document.getElementById('prefScrollJumper');
  if(pj && typeof _jumperPrefOn === 'function') pj.checked = _jumperPrefOn();
  _prefTouchedInDrawer = false;
  document.getElementById('editPwOld').value = '';
  document.getElementById('editPwNew').value = '';
  document.getElementById('editPwConfirm').value = '';
  const btn = document.getElementById('drawerAvatarBtn');
  const delBtn = document.getElementById('avatarDeleteBtn');
  if(me.avatar){ btn.style.backgroundImage = 'url('+me.avatar+')'; document.getElementById('drawerAvatarText').textContent = ''; if(delBtn) delBtn.style.display = 'inline-block'; }
  else { btn.style.backgroundImage = ''; document.getElementById('drawerAvatarText').textContent = '上传头像'; if(delBtn) delBtn.style.display = 'none'; }
  openDrawer('editProfileMask','editProfileDrawer');
}

async function previewAndUploadAvatar(input){
  const f = input.files[0]; if(!f) return;
  if(!f.type.startsWith('image/')){ toast('请选择图片文件（jpg/png/gif/webp）', 'error'); input.value = ''; return; }
  if(f.size > 5*1024*1024){ toast('图片大小不能超过 5MB', 'error'); input.value = ''; return; }
  const btn = document.getElementById('drawerAvatarBtn');
  const prevBg = btn ? btn.style.backgroundImage : '';
  const prevText = document.getElementById('drawerAvatarText')?.textContent || '';
  const url = URL.createObjectURL(f);
  if(btn) btn.style.backgroundImage = 'url('+url+')';
  const ta = document.getElementById('drawerAvatarText'); if(ta) ta.textContent = '';
  const prog = document.getElementById('avatarProgress'); prog.style.display = 'block'; prog.textContent = '上传中...';
  const revert = () => { if(btn) btn.style.backgroundImage = prevBg; if(ta) ta.textContent = prevText; URL.revokeObjectURL(url); input.value = ''; };
  const path = 'avatars/'+me.id+'_'+Date.now()+'.png';
  const { error } = await db.storage.from(S.bucket).upload(path, f, { upsert: true, contentType: f.type });
  if(error){ prog.textContent = '上传失败：'+error.message; revert(); toast('头像上传失败，已还原预览', 'error'); return; }
  const { data } = db.storage.from(S.bucket).getPublicUrl(path);
  const { error: upErr } = await db.from(S.staff).update({ [S.sAvatar]: data.publicUrl }).eq(S.sUserId, me.id);
  if(upErr){ prog.textContent = '头像地址保存失败：'+upErr.message; revert(); toast('头像保存失败，已还原预览', 'error'); return; }
  me.avatar = data.publicUrl; prog.textContent = '头像已更新'; renderMe();
  document.getElementById('avatarDeleteBtn').style.display = 'inline-block';
  URL.revokeObjectURL(url);
}

async function deleteMyAvatar(){
  if(!me || !me.avatar){ toast('当前没有头像', 'warning'); return; }
  const ok = await appConfirm('确定删除头像？', { title:'删除头像', okText:'删除' });
  if(!ok) return;
  try{ const url = new URL(me.avatar); const parts = url.pathname.split('/avatars/'); if(parts.length > 1) await db.storage.from(S.bucket).remove(['avatars/'+parts[1]]); }catch(e){ console.warn('[头像] 删除旧头像文件失败', e); }
  const { error } = await db.from(S.staff).update({ [S.sAvatar]: null }).eq(S.sUserId, me.id);
  if(error){ toast('删除失败：'+error.message, 'error'); return; }
  me.avatar = ''; document.getElementById('drawerAvatarBtn').style.backgroundImage = ''; document.getElementById('drawerAvatarText').textContent = '上传头像'; document.getElementById('avatarDeleteBtn').style.display = 'none';
  renderMe(); toast('头像已删除', 'success');
}

async function saveProfile(){
  if(!me || !me.id){ toast('无法获取当前用户', 'error'); return; }
  const name = document.getElementById('editNameInput').value.trim();
  const email = document.getElementById('editEmailInput').value.trim();
  const phone = document.getElementById('editPhoneInput').value.trim();
  const pwOld = document.getElementById('editPwOld').value;
  const pwNew = document.getElementById('editPwNew').value;
  const pwConfirm = document.getElementById('editPwConfirm').value;
  if(!name){ toast('姓名不能为空', 'error'); return; }
  if(phone && !/^1\d{10}$/.test(phone)){ toast('手机号格式不正确', 'error'); return; }
  if(email !== me.email && !email.includes('@')){ toast('请输入有效的邮箱', 'error'); return; }
  let isUpdatingPassword = false;
  if(pwOld || pwNew || pwConfirm){
    if(!pwOld || !pwNew || !pwConfirm){ toast('修改密码时旧密码与新密码均不能留空', 'error'); return; }
    if(pwNew !== pwConfirm){ toast('两次新密码不一致', 'error'); return; }
    if(pwNew.length < 6){ toast('新密码至少6位', 'error'); return; }
    if(pwOld === pwNew){ toast('新密码不能与旧密码相同', 'error'); return; }
    isUpdatingPassword = true;
  }
  if(!isUpdatingPassword && email === me.email && name === me.name && phone === (me.phone||'')){
    // 界面开关是勾选即生效的，别让它带出「信息未变化」这种误导提示
    if (_prefTouchedInDrawer) toast('界面设置已生效，其他资料没有改动', 'success');
    else toast('信息未变化', 'warning');
    closeDrawer('editProfileMask','editProfileDrawer'); return;
  }
  const ok = await appConfirm('确认保存修改？', { title:'保存资料', okText:'保存' });
  if(!ok) return;
  if (isUpdatingPassword) {
    const { error: signInErr } = await db.auth.signInWithPassword({ email: me.email, password: pwOld });
    if (signInErr) { toast('旧密码不正确', 'error'); return; }
  }
  const authUpdates = {};
  if (email !== me.email) authUpdates.email = email;
  if (isUpdatingPassword) authUpdates.password = pwNew;
  if (Object.keys(authUpdates).length > 0) {
    const { error: authErr } = await db.auth.updateUser(authUpdates);
    if (authErr) { toast('账号更新失败：' + authErr.message, 'error'); return; }
  }
  const { error: dbErr } = await db.from('staff_roles').update({ full_name: name, phone: phone || '', email: email }).eq('user_id', me.id);
  if (dbErr) { toast('数据库同步失败：' + dbErr.message, 'error'); return; }
  me.name = name; me.phone = phone; me.email = email; renderMe(); closeDrawer('editProfileMask','editProfileDrawer');
  toast(isUpdatingPassword ? '资料与密码已更新' : '个人资料已保存', 'success');
}


/* ================== 3. 系统设置 ================== */
function openSystemSettings(){
  if(!isAdmin()){ toast('无权限', 'error'); return; }
  const isSuper = isSuperAdmin();
  openModal('⚙️ 系统设置', `<div style="display:flex;flex-direction:column;gap:14px;">
  <div style="border:1px solid var(--brand);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--brand-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--brand);">🎯 业绩目标设置</div><div style="font-size:12px;color:var(--text-6);">设置全店月度总目标，以及各销售顾问的个人目标</div></div>
  <button class="btn-primary" style="background:var(--brand);flex-shrink:0;" onclick="openTargetSettings()">去设置</button></div>
  
  <div style="border:1px solid var(--wxwork);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--brand-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--wxwork);">🌊 公海池规则设置</div><div style="font-size:12px;color:var(--text-6);">设置客户掉落天数、单人领取上限</div></div>
  <button class="btn-primary" style="background:var(--wxwork);flex-shrink:0;" onclick="openPoolSettings()">打开设置</button></div>

  <div style="border:1px solid var(--warn-light);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--warn-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--warn);">⚖️ 折扣与克减审批线</div><div style="font-size:12px;color:var(--text-6);">设置低于多少折，或克减多少元，需要店长审核</div></div>
  <button class="btn-primary" style="background:var(--warn);flex-shrink:0;" onclick="openAuditSettings()">去设置</button></div>

  <div style="border:1px solid #0f766e;border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:#f0fdfa;flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:#0f766e;">👤 客户资料与归属规则</div><div style="font-size:12px;color:var(--text-6);">补充资料窗口天数、连续接待转归属（店长确认）</div></div>
  <button class="btn-primary" style="background:#0f766e;flex-shrink:0;" onclick="openSupplementSettings()">去设置</button></div>

  <div style="border:1px solid var(--purple);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:#f8f0ff;flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--purple);">🛡️ 敏感操作审计日志</div><div style="font-size:12px;color:var(--text-6);">谁删了客户？谁转了订单？一目了然</div></div>
  <button class="btn-primary" style="background:var(--purple);flex-shrink:0;" onclick="openAuditLogs()">查看日志</button></div>

  <div style="border:1px solid var(--warn);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:#fffaf2;flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--warn);">🗑️ 数据回收站</div><div style="font-size:12px;color:var(--text-6);">找回手滑删掉的客户和订单，支持一键恢复</div></div>
  <button class="btn-primary" style="background:var(--warn);flex-shrink:0;" onclick="openRecycleBin()">打开回收站</button></div>

  <div style="border:1px solid #00897b;border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:#e0f2f1;flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:#00897b;">⚙️ 系统健康度与自动巡检</div><div style="font-size:12px;color:var(--text-6);">每天凌晨 2:00 自动盘客派单。可手动强制触发。</div></div>
  <button class="btn-primary" style="background:#00897b;flex-shrink:0;" onclick="manualRunSopScan()">立即触发盘客</button></div>

  <div style="border:1px solid #0f766e;border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:#f0fdfa;flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:#0f766e;">⚙️ SOP 规则与阈值</div><div style="font-size:12px;color:var(--text-6);">开关哪条规则生效，调每天派几条、几天算过期、几点报警</div></div>
  <button class="btn-primary" style="background:#0f766e;flex-shrink:0;" onclick="openSopSettings()">去设置</button></div>

  ${isSuper ? `
  <div style="border:1px solid #1a73e8;border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:#e8f0fe;flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:#1a73e8;">📈 BI 数据窗口</div><div style="font-size:12px;color:var(--text-6);">报表统计的时间范围（默认 400 天），影响同环比与沉睡分析</div></div>
  <button class="btn-primary" style="background:#1a73e8;flex-shrink:0;" onclick="openBiWindowSettings()">去设置</button></div>

  <div style="border:1px solid var(--warn-light);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--warn-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--warn);">🪙 积分规则配置</div><div style="font-size:12px;color:var(--text-6);">消费积分换算、抵扣比例、转介绍奖励</div></div>
  <button class="btn-primary" style="background:var(--warn);flex-shrink:0;" onclick="openPointsSettings()">打开设置</button></div>

  <div style="border:1px solid var(--success);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--success-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--success);">💠 提成点数配置（三轨制+管理岗）</div><div style="font-size:12px;color:var(--text-6);">销售按计价/计件/金条三轨计提；店长及其他行政非销售岗按全店业绩百分点计提</div></div>
  <button class="btn-primary" style="background:var(--success);flex-shrink:0;" onclick="openCommissionSettings()">去设置</button></div>

  <div style="border:1px solid var(--brand);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--brand-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--brand);">✏️ 手动调整客户积分</div><div style="font-size:12px;color:var(--text-6);">加/减积分并填写原因，自动写入流水</div></div>
  <button class="btn-primary" style="background:var(--brand);flex-shrink:0;" onclick="openPointAdjustDialog()">打开</button></div>

  <div style="border:1px solid var(--success);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--success-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--success);">💾 一键备份全部数据</div><div style="font-size:12px;color:var(--text-6);">导出全部业务表为 JSON 文件下载到本地</div></div>
  <button class="btn-primary" style="background:var(--success);flex-shrink:0;" onclick="backupDatabase()">开始备份</button></div>

  <div style="border:1px solid var(--brand);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--brand-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--brand);">📦 按表选择性导出</div><div style="font-size:12px;color:var(--text-6);">勾选需要的业务表，单独导出为 JSON</div></div>
  <button class="btn-primary" style="background:var(--brand);flex-shrink:0;" onclick="openBackupSelectDialog()">选择表导出</button></div>

  <div style="border:1px solid var(--success);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--success-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--success);">📤 一键导出客户 + 订单 CSV</div><div style="font-size:12px;color:var(--text-6);">两份 Excel 可直接打开的表，月底发老板、留档备份都方便</div></div>
  <button class="btn-primary" style="background:var(--success);flex-shrink:0;" onclick="exportCustOrdersCSV()">导出 CSV</button></div>

  <div style="border:1px solid #00897b;border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:#e0f2f1;flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:#00897b;">🩺 一键数据体检</div><div style="font-size:12px;color:var(--text-6);">重复客户 / 无归属 / 重复待办 / 缺提成明细，一页看完并可勾选清理</div></div>
  <button class="btn-primary" style="background:#00897b;flex-shrink:0;" onclick="openDataCheckup()">开始体检</button></div>

  <div style="border:1px solid var(--warn);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:#fffaf2;flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--warn);">📥 一键恢复数据</div><div style="font-size:12px;color:var(--text-6);">上传本地备份 JSON，可勾选部分表回灌</div></div>
  <button class="btn-primary" style="background:var(--warn);flex-shrink:0;" onclick="openRestoreDialog()">上传恢复</button></div>

  <div style="border:1px solid var(--danger);border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:var(--danger-bg);flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:var(--danger);">🗑️ 一键清空业务数据</div><div style="font-size:12px;color:var(--text-6);">删除全部数据，不可恢复！请先备份</div></div>
  <button class="btn-primary" style="background:var(--danger);flex-shrink:0;" onclick="clearAllData()">清空</button></div>

  <div style="border:1px solid #1a73e8;border-radius:10px;padding:16px;display:flex;justify-content:space-between;align-items:center;background:#eef4ff;flex-wrap:wrap;gap:10px;">
  <div style="flex:1;min-width:200px;"><div style="font-weight:600;margin-bottom:4px;color:#1a73e8;">💬 企业微信侧边栏（待接入）</div><div style="font-size:12px;color:var(--text-6);">接口已预留：绑定 external_userid 后，在企微聊天窗口直接看客户档案</div></div>
  <button class="btn-primary" style="background:#1a73e8;flex-shrink:0;" onclick="openWecomSettings()">查看状态</button></div>
  ` : ''}</div>`);
}

async function openTargetSettings(){
  closeModal();
  await loadStaffCache();

  // 一次性读取全部系统设置
  const { data: cfgRows } = await db.from('system_settings').select('key, value');
  const cfgMap = {};
  (cfgRows || []).forEach(r => { cfgMap[r.key] = r.value; });

  // 门店目标：从 system_settings 读取
  const storeTotal = cfgMap['store_monthly_target'] ?? '';
  const storeWeight = cfgMap['store_target_weight'] ?? '';
  const storePiece  = cfgMap['store_target_piece'] ?? '';

  const salesStaffs = (_staffRows || []).filter(s => s[S.sRole] === '销售顾问');
  const storeManager = (_staffRows || []).find(s => s[S.sRole] === '店长');

  openFormDrawer({
    title:'🎯 业绩目标设置',
    submitText:'保存全部目标',
    accent:'#1a73e8',
    onConfirm: async () => {
      const storeTotalVal = document.getElementById('storeMonthlyTotal').value.trim();
      const storeWeightVal = document.getElementById('targetWeight').value.trim();
      const storePieceVal  = document.getElementById('targetPiece').value.trim();

      // 转数字校验，空存null
      const numTotal = storeTotalVal === '' ? null : Number(storeTotalVal);
      const numW = storeWeightVal === '' ? null : Number(storeWeightVal);
      const numP = storePieceVal === '' ? null : Number(storePieceVal);
      if((numTotal !== null && numTotal < 0) || (numW !== null && numW < 0) || (numP !== null && numP < 0)){
        toast('目标金额不能为负数', 'error');
        return;
      }

      try {
        // 1、保存【全店目标】到 system_settings
        const upsertRows = [
          { key: 'store_monthly_target', value: storeTotalVal, description: '全店月度汇总总目标' },
          { key: 'store_target_weight', value: storeWeightVal, description: '全店月度计价目标（按克金饰）' },
          { key: 'store_target_piece',   value: storePieceVal,  description: '全店月度计件目标（镶嵌按件）' }
        ];
        const { error: sysErr } = await db.from('system_settings').upsert(upsertRows);
        if (sysErr) throw new Error('门店目标保存失败：' + sysErr.message);

        // 2、遍历所有销售顾问输入框，更新 staff_roles 三个字段
        const totalInputs = document.querySelectorAll('.staff-total-input');
        for (const inp of totalInputs) {
          const uid = inp.getAttribute('data-uid');
          const wInp = document.querySelector(`.staff-w-input[data-uid="${uid}"]`);
          const pInp = document.querySelector(`.staff-p-input[data-uid="${uid}"]`);

          const sTotalVal = inp.value.trim();
          const sWVal = wInp?.value.trim() ?? '';
          const sPVal = pInp?.value.trim() ?? '';

          const sTotal = sTotalVal === '' ? null : Number(sTotalVal);
          const sW = sWVal === '' ? null : Number(sWVal);
          const sP = sPVal === '' ? null : Number(sPVal);

          await db.from('staff_roles').update({
            monthly_target: sTotal,
            staff_target_weight: sW,
            staff_target_piece: sP,
            updated_at: new Date()
          }).eq('user_id', uid);
        }

        // 门店保存后，店长三套目标同步和门店完全一致
        if (storeManager && storeManager[S.sUserId]) {
          await db.from('staff_roles').update({
            monthly_target: numTotal,
            staff_target_weight: numW,
            staff_target_piece: numP,
            updated_at: new Date()
          }).eq('user_id', storeManager[S.sUserId]);
        }

        closeFormDrawer();
        toast('✅ 全店目标、导购目标保存成功；店长目标已同步门店整套目标', 'success');
        await loadStaffCache();
        loadCockpit();
      } catch(e) {
        console.error(e);
        toast('保存失败：' + e.message, 'error');
      }
    },
    body: `
  <div style="background:var(--bg); padding:14px; border-radius:8px; margin-bottom:16px; border-left:4px solid var(--brand);">
    <div style="color:var(--brand); font-weight:600; margin-bottom:10px;">🏪 全店本月目标 (元)</div>

    <div class="fg-row" style="gap:12px; align-items:stretch;">
      <!-- 左半：全店汇总总目标 -->
      <div class="fg" style="margin:0; flex:1;">
        <label style="font-size:11px;color:var(--text-6);">📊 全店汇总总目标</label>
        <input id="storeMonthlyTotal" type="number" min="0" value="${storeTotal}" style="width:100%; padding:10px; border-radius:6px; border:1px solid var(--brand); font-size:18px; font-weight:bold; color:var(--brand);">
      </div>

      <!-- 右半：计价、计件上下堆叠 -->
      <div style="flex:1; display:flex; flex-direction:column; gap:6px;">
        <div class="fg" style="margin:0;">
          <label style="font-size:10px;color:var(--text-6);">⚖️ 计价目标（金饰按克）</label>
          <input id="targetWeight" type="number" min="0" value="${storeWeight}" style="width:100%; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:13px;">
        </div>
        <div class="fg" style="margin:0;">
          <label style="font-size:10px;color:var(--text-6);">💎 计件目标（镶嵌按件）</label>
          <input id="targetPiece" type="number" min="0" value="${storePiece}" style="width:100%; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:13px;">
        </div>
      </div>
    </div>

    <!-- ✅ 提示放回原来位置：全店目标区底部，与右侧细分目标底部对齐 -->
    <div style="font-size:12px; color:var(--text-7); margin-top:10px; padding-top:8px; border-top:1px dashed #e5e7eb;">
      💡 保存门店目标后，店长【总目标、计价、计件】自动和门店保持一致
    </div>
  </div>

  <div style="font-weight:600; margin-bottom:12px; color:var(--text-8);">👤 销售顾问个人目标 (元)</div>

  <div style="max-height:300px; overflow-y:auto; padding-right:4px;">
    ${salesStaffs.map(s => {
      const uid = s[S.sUserId];
      const totalVal = s.monthly_target ?? '';
      const wVal = s.staff_target_weight ?? '';
      const pVal = s.staff_target_piece ?? '';
      return `
        <div style="background:#fbfbfb; border:1px solid var(--line-3); border-radius:8px; padding:10px; margin-bottom:10px;">
          <div style="display:flex; align-items:center; gap:10px;">
            <div style="font-weight:700; font-size:14px; color:#222; flex:0 0 80px;">${esc(s[S.sName])}</div>

            <div class="fg" style="margin:0; flex:1;">
              <label style="font-size:11px;color:var(--text-6);">📊 个人总目标</label>
              <input type="number" min="0" class="staff-total-input" data-uid="${uid}" value="${totalVal}" style="width:100%; padding:8px; border-radius:6px; border:1px solid var(--line-2); font-size:15px; font-weight:bold;">
            </div>
          </div>

          <div class="fg-row" style="gap:12px; margin-top:8px; padding-left:90px;">
            <div class="fg" style="margin:0; flex:1;">
              <label style="font-size:10px;color:var(--text-6);">⚖️ 计价目标</label>
              <input type="number" min="0" class="staff-w-input" data-uid="${uid}" value="${wVal}" style="width:100%; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:13px;">
            </div>
            <div class="fg" style="margin:0; flex:1;">
              <label style="font-size:10px;color:var(--text-6);">💎 计件目标</label>
              <input type="number" min="0" class="staff-p-input" data-uid="${uid}" value="${pVal}" style="width:100%; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:13px;">
            </div>
          </div>
        </div>
      `;
    }).join('') || '<div style="color:var(--text-5); font-size:13px; text-align:center;">暂无销售顾问</div>'}
  </div>
`

  });
}

async function openPointsSettings(){
  closeModal(); const { data, error } = await db.from('system_settings').select('*'); if(error){ toast('读取配置失败：'+error.message, 'error'); openSystemSettings(); return; }
  const cfg = {}; (data||[]).forEach(r => cfg[r.key] = r.value);
  openModal('🪙 积分规则设置', `<div style="display:flex;flex-direction:column;gap:14px;">
    
    <div style="background:var(--bg);padding:12px;border-radius:8px;border-left:4px solid var(--brand);">
      <div style="font-weight:600;color:var(--text);margin-bottom:8px;">💰 消费获积分规则</div>
      <div class="fg-row">
        <div class="fg"><label>计件类 (1元得多少分)</label><input type="number" id="ratePiece" value="${cfg.points_rate_piece??1}" min="0" step="0.1" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
        <div class="fg"><label>计价类 (1元得多少分)</label><input type="number" id="rateWeight" value="${cfg.points_rate_weight??0.5}" min="0" step="0.1" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
      </div>
      <div class="fg-row" style="margin-top:12px;">
        <div class="fg"><label>转介绍首单奖励积分</label><input type="number" id="referralBonus" value="${cfg.referral_bonus_points??5000}" min="0" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
      </div>
    </div>

    <div style="background:var(--bg);padding:12px;border-radius:8px;border-left:4px solid var(--warn);">
      <div style="font-weight:600;color:var(--text);margin-bottom:8px;">🛒 积分消耗及限制规则</div>
      <div class="fg-row" style="margin-top:12px;">
        <!-- 👇 补上了这个输入框 👇 -->
        <div class="fg"><label>多少积分抵扣 1 元</label><input type="number" id="pointsDeductRate" value="${cfg.points_deduct_rate??200}" min="1" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
      </div>
      <div class="fg-row" style="margin-top:12px;">
        <div class="fg"><label>计件类最多抵扣 (%)</label><input type="number" id="maxPercentPiece" value="${cfg.points_deduct_max_percent_piece??50}" min="1" max="100" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
        <div class="fg"><label>计价类最多抵扣 (%)</label><input type="number" id="maxPercentWeight" value="${cfg.points_deduct_max_percent_weight??30}" min="1" max="100" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
      </div>
      <div class="fg-row" style="margin-top:12px;">
        <div class="fg"><label>投资金条/金豆最多抵扣 (%)</label><input type="number" id="maxPercentGold" value="${cfg.points_deduct_max_percent_gold??10}" min="1" max="100" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
      </div>
    </div>

    <div style="background:var(--bg);padding:12px;border-radius:8px;border-left:4px solid var(--danger);">
      <div style="font-weight:600;color:var(--text);margin-bottom:8px;">⏰ 积分有效期规则</div>
      <div class="fg-row">
        <div class="fg"><label>有效天数 (例如365天)</label><input type="number" id="expireDays" value="${cfg.points_expire_days??365}" min="1" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
        <div class="fg"><label>过期前提醒天数</label><input type="number" id="noticeDays" value="${cfg.points_expire_notice_days??30}" min="1" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
      </div>
    </div>

    <div style="font-size:12px;color:var(--text-5);background:var(--warn-bg);padding:10px;border-radius:6px;">⚠️ 修改后，新完成的订单才按新规则生效</div>
    <button class="btn-primary" style="width:100%;padding:12px;" onclick="savePointsSettings()">💾 保存设置</button>
    <button class="btn-secondary" style="width:100%;padding:12px;" onclick="openSystemSettings()">← 返回</button>
  </div>`);
}

async function savePointsSettings(){
  if(!isSuperAdmin()){ toast('无权限操作', 'error'); return; }

  // 九个数值全部过范围校验再落库。
  // 以前直接 upsert 原始字符串，填个空或填个字母就会存成 "" / "abc"，
  // 前端 Number() 得到 0 或 NaN，积分抵扣上限随之失效（可以无限抵扣）。
  const readNum = (id, label, min, max) => {
    const el = document.getElementById(id);
    const raw = (el ? el.value : '').trim();
    const v = Number(raw);
    if (raw === '' || !Number.isFinite(v)) return { err: `${label}必须填写数字` };
    if (v < min || v > max) return { err: `${label}必须在 ${min} ~ ${max} 之间` };
    return { v };
  };

  const fields = [
    ['ratePiece',          '计件积分比例',           0,     1000],
    ['rateWeight',         '计价积分比例',           0,     1000],
    ['pointsDeductRate',   '积分抵扣比例',           1,    100000],
    ['maxPercentPiece',    '计件类最高抵扣比例',     0,      100],
    ['maxPercentWeight',   '计价类最高抵扣比例',     0,      100],
    ['maxPercentGold',     '金条最高抵扣比例',       0,      100],
    ['referralBonus',      '转介绍奖励积分',         0,  1000000],
    ['expireDays',         '积分有效天数',           1,     3650],
    ['noticeDays',         '过期前提醒天数',         0,      365]
  ];

  const val = {};
  for (const [id, label, min, max] of fields) {
    const r = readNum(id, label, min, max);
    if (r.err) { toast(r.err, 'error'); return; }
    val[id] = r.v;
  }

  const { error } = await db.from('system_settings').upsert([
    { key:'points_rate_piece', value:String(val.ratePiece), description:'计件积分比例' },
    { key:'points_rate_weight', value:String(val.rateWeight), description:'计价积分比例' },
    { key:'points_deduct_rate', value:String(val.pointsDeductRate), description:'积分抵扣比例' },
    // 👇 替换为这三个独立配置
    { key:'points_deduct_max_percent_piece', value:String(val.maxPercentPiece), description:'计件类最多抵扣百分比' },
    { key:'points_deduct_max_percent_weight', value:String(val.maxPercentWeight), description:'计价类最多抵扣百分比' },
    { key:'points_deduct_max_percent_gold', value:String(val.maxPercentGold), description:'金条最多抵扣百分比' },
    { key:'referral_bonus_points', value:String(val.referralBonus), description:'转介绍奖励' },
    { key:'points_expire_days', value:String(val.expireDays), description:'积分有效天数' },
    { key:'points_expire_notice_days', value:String(val.noticeDays), description:'过期前提醒天数' }
  ]);
  
  if(error){ toast('保存失败：'+error.message, 'error'); }
  else { 
    // 更新内存（此时一定是合法数值）
    _pointsDeductRate = val.pointsDeductRate;
    _pointsDeductMaxPercentPiece = val.maxPercentPiece;
    _pointsDeductMaxPercentWeight = val.maxPercentWeight;
    _pointsDeductMaxPercentGold = val.maxPercentGold;
    toast('积分规则已保存', 'success'); openSystemSettings(); 
  }
}
/* ================== SOP 规则与阈值（2026-12-18） ==================
   以前这些参数只能改 SQL / 改 Edge 代码，店长自己调不了。
   现在集中到一个面板：规则开关 + 六个阈值，保存即写 system_settings，
   下一轮扫描（每天凌晨 2 点或手动「立即触发盘客」）就按新值跑。 */
const SOP_NUM_FIELDS = [
  { key: 'sop_daily_cap',       label: '每人每天最多派几条',       def: 8,   min: 1,   max: 100, tip: '同一个顾问一天最多接多少条新任务，防止一个客户挂 5 条' },
  { key: 'sop_cooldown_days',   label: '同一客户多少天内不重派',   def: 30,  min: 1,   max: 365, tip: '同一条规则对同一个客户生效一次后，多少天内不再生成' },
  { key: 'sop_touch_gap_days',  label: '两次触达最小间隔（天）',   def: 7,   min: 0,   max: 60,  tip: '同一客户两次任务之间至少隔几天；生日/节日这类重要日子不受限制' },
  { key: 'sop_stale_days',      label: '待办超几天算过期',         def: 14,  min: 1,   max: 180, tip: '超过这个天数没完成的待办会被标记过期，驾驶舱不再显示' },
  { key: 'sop_stale_keep_days', label: '过期后再保留几天删除',     def: 180, min: 0,   max: 730, tip: '过期任务先打标记留着，满这么多天才真正物理删除' },
  { key: 'sop_warn_hour',       label: '当天几点后未完成就报警',   def: 18,  min: 0,   max: 23,  tip: '当天到期的任务，过了这个整点还没做就进异常监控' }
];

const SOP_GENDER_LABELS = { ALL: '全部客户', F: '仅女客户', M: '仅男客户' };

function _sopRuleName(r) {
  return r.rule_name || r.task_name || r.name || ('规则 #' + r.id);
}
function _sopRuleDesc(r) {
  const t = r.trigger_type || '';
  const typeMap = {
    lifecycle: '生命周期', anniversary: '纪念日', rfm: 'RFM 分层', rfm_upgrade: 'RFM 升级',
    points_expire: '积分临期', days_since_last_order: '多久没开单', holiday: '节日关怀'
  };
  const parts = [];
  if (r.target_value) parts.push(String(r.target_value));
  if (Number(r.delay_days)) parts.push(`延迟 ${Number(r.delay_days)} 天`);
  return (typeMap[t] || t || '未知触发') + (parts.length ? '：' + parts.join(' · ') : '');
}

async function openSopSettings() {
  if (!isAdmin()) { toast('无权限', 'error'); return; }
  closeModal();
  const [{ data: rules, error: rErr }, { data: cfgs }] = await Promise.all([
    db.from('sop_rules').select('*').order('id'),
    db.from('system_settings').select('key, value').in('key', SOP_NUM_FIELDS.map(f => f.key))
  ]);
  if (rErr) { toast('读取 SOP 规则失败：' + rErr.message, 'error'); return; }
  const cfg = {}; (cfgs || []).forEach(r => cfg[r.key] = r.value);

  const ruleHtml = (rules || []).length ? (rules || []).map(r => {
    const on = r.is_active === true || String(r.is_active) === 'true' || String(r.is_active) === '1';
    const isHoliday = r.trigger_type === 'holiday';
    const gScope = String(r.gender_scope || 'ALL').toUpperCase();
    const gBadge = (isHoliday && gScope !== 'ALL')
      ? `<span style="display:inline-block;font-size:10px;padding:1px 6px;border-radius:999px;background:${gScope === 'F' ? '#fde8f3' : '#e6f0ff'};color:${gScope === 'F' ? '#be185d' : '#1d4ed8'};margin-left:6px;">${SOP_GENDER_LABELS[gScope]}</span>`
      : '';
    return `<details style="border:1px solid var(--line-3);border-radius:10px;margin-bottom:8px;background:${on ? '#fff' : '#fafafa'};">
      <summary style="cursor:pointer;display:flex;align-items:flex-start;gap:10px;padding:10px 12px;list-style:none;">
        <input type="checkbox" id="sopRuleActive_${r.id}" ${on ? 'checked' : ''} style="margin-top:3px;width:18px;height:18px;flex:0 0 18px;">
        <span style="flex:1;min-width:0;">
          <span style="display:block;font-size:13px;font-weight:600;color:${on ? 'var(--text)' : 'var(--text-4)'};">${esc(_sopRuleName(r))}${gBadge}</span>
          <span style="display:block;font-size:11px;color:var(--text-4);margin-top:2px;">${esc(_sopRuleDesc(r))}${r.rule_code ? ' · ' + esc(r.rule_code) : ''}</span>
        </span>
        <span style="font-size:10px;color:var(--text-4);white-space:nowrap;">改参数 ▾</span>
      </summary>
      <div style="padding:0 12px 12px 40px;">
        <div class="fg" style="margin-bottom:8px;"><label style="font-size:12px;">规则名</label><input id="sopRuleName_${r.id}" value="${esc(r.rule_name || '')}"></div>
        <div class="fg" style="margin-bottom:8px;"><label style="font-size:12px;">任务标题（生成待办时显示的名字）</label><input id="sopRuleTask_${r.id}" value="${esc(r.task_name || '')}"></div>
        <div class="fg-row" style="display:flex;gap:10px;">
          <div class="fg" style="flex:1;margin-bottom:8px;"><label style="font-size:12px;">目标值 / 条件</label><input id="sopRuleTarget_${r.id}" value="${esc(r.target_value || '')}" placeholder="如：潜客期 / 重要挽留客户 / 端午节"></div>
          <div class="fg" style="flex:0 0 110px;margin-bottom:8px;"><label style="font-size:12px;">延迟天数</label><input id="sopRuleDelay_${r.id}" type="number" min="0" max="3650" value="${Number(r.delay_days) || 0}"></div>
        </div>
        ${isHoliday ? `<div class="fg" style="margin-bottom:8px;"><label style="font-size:12px;">发给谁（节日差异化）</label>
          <select id="sopRuleGender_${r.id}">
            ${['ALL', 'F', 'M'].map(k => `<option value="${k}" ${gScope === k ? 'selected' : ''}>${SOP_GENDER_LABELS[k]}</option>`).join('')}
          </select>
          <div style="font-size:11px;color:var(--text-4);margin-top:4px;line-height:1.5;">同一个节日可挂两条规则：女客户走「节日问好」，男客户走「该给太太/妈妈备礼了」。性别为空的客户只收「全部客户」那条。</div>
        </div>` : ''}
        <div style="font-size:11px;color:var(--text-4);line-height:1.5;">触发类型「${esc(_sopRuleDesc(r).split('：')[0])}」由系统逻辑决定，不可改；改目标值＝改这条规则筛谁。</div>
      </div>
    </details>`;
  }).join('') : '<div style="font-size:12px;color:var(--text-4);padding:8px 2px;">还没有任何 SOP 规则</div>';

  const numHtml = SOP_NUM_FIELDS.map(f => `
    <div class="fg">
      <label>${f.label}</label>
      <input id="sop_${f.key}" type="number" min="${f.min}" max="${f.max}" value="${Number(cfg[f.key]) || f.def}" style="font-size:15px;font-weight:600;">
      <div style="font-size:11px;color:var(--text-4);margin-top:4px;line-height:1.5;">${f.tip}</div>
    </div>`).join('');

  openFormDrawer({
    title: '⚙️ SOP 规则与阈值', submitText: '保存设置', accent: '#00897b',
    onConfirm: async () => {
      // 1) 阈值校验
      const rows = [];
      for (const f of SOP_NUM_FIELDS) {
        const el = document.getElementById('sop_' + f.key);
        const v = Number(el.value === '' ? NaN : el.value);
        if (!Number.isFinite(v) || v < f.min || v > f.max) {
          toast(`「${f.label}」需在 ${f.min} ~ ${f.max} 之间`, 'error'); return;
        }
        rows.push({ key: f.key, value: String(Math.round(v)), description: f.label });
      }
      const { error: cErr } = await db.from('system_settings').upsert(rows);
      if (cErr) { toast('阈值保存失败：' + cErr.message, 'error'); return; }

      // 2) 规则开关与参数（只写改过的）
      let ruleSaved = 0;
      for (const r of (rules || [])) {
        const actEl = document.getElementById('sopRuleActive_' + r.id);
        if (!actEl) continue;
        const wasOn = r.is_active === true || String(r.is_active) === 'true' || String(r.is_active) === '1';
        const patch = {};
        if (wasOn !== actEl.checked) patch.is_active = actEl.checked;

        const nameEl = document.getElementById('sopRuleName_' + r.id);
        const taskEl = document.getElementById('sopRuleTask_' + r.id);
        const tgtEl  = document.getElementById('sopRuleTarget_' + r.id);
        const dlyEl  = document.getElementById('sopRuleDelay_' + r.id);

        const nm = nameEl ? nameEl.value.trim() : '';
        if (nm && nm !== (r.rule_name || '')) patch.rule_name = nm;
        const tk = taskEl ? taskEl.value.trim() : '';
        if (tk && tk !== (r.task_name || '')) patch.task_name = tk;
        const tg = tgtEl ? tgtEl.value.trim() : null;
        if (tg !== (r.target_value == null ? '' : String(r.target_value))) patch.target_value = tg || null;

        if (dlyEl) {
          const dv = Number(dlyEl.value === '' ? NaN : dlyEl.value);
          if (!Number.isFinite(dv) || dv < 0 || dv > 3650) {
            toast(`规则「${_sopRuleName(r)}」的延迟天数需在 0 ~ 3650 之间`, 'error'); return;
          }
          if (Math.round(dv) !== Number(r.delay_days || 0)) patch.delay_days = Math.round(dv);
        }

        const gEl = document.getElementById('sopRuleGender_' + r.id);
        if (gEl) {
          const gv = String(gEl.value || 'ALL').toUpperCase();
          const wasG = String(r.gender_scope || 'ALL').toUpperCase();
          if (gv !== wasG) patch.gender_scope = gv;
        }

        if (!Object.keys(patch).length) continue;
        const { error } = await db.from('sop_rules').update(patch).eq('id', r.id);
        if (error) { toast(`规则「${_sopRuleName(r)}」保存失败：${error.message}`, 'error'); return; }
        ruleSaved++;
      }

      closeFormDrawer();
      toast(`已保存：阈值 ${rows.length} 项${ruleSaved ? '，规则 ' + ruleSaved + ' 条' : ''}`, 'success');
    },
    body: `
      <div style="font-size:12px;color:var(--text-4);line-height:1.6;background:#f8fafc;border:1px solid #eef1f5;border-radius:10px;padding:10px 12px;margin-bottom:14px;">
        保存后立即生效，但任务要等下一轮扫描（每天凌晨 2 点，或手动点「立即触发盘客」）才按新规则重算。
        关掉的规则不会再生成新任务，已经派出去的不受影响。
      </div>
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;">📋 规则开关（${(rules || []).length} 条）</div>
      ${ruleHtml}
      <div style="font-size:13px;font-weight:700;margin:16px 0 8px;">⏱️ 派单阈值</div>
      ${numHtml}
    `
  });
}

/* ================== 企业微信侧边栏（预留） ================== */
async function openWecomSettings() {
  if (!isSuperAdmin()) { toast('仅超管可配置', 'error'); return; }
  closeModal();
  const [{ data: cfgs }, { count }] = await Promise.all([
    db.from('system_settings').select('key, value').in('key', ['wecom_corp_id', 'wecom_agent_id', 'wecom_sidebar_enabled']),
    db.from('wecom_contacts').select('external_userid', { count: 'exact', head: true })
  ]).catch(() => [{ data: [] }, { count: 0 }]);
  const cfg = {}; (cfgs || []).forEach(r => cfg[r.key] = r.value);
  const ready = !!(cfg.wecom_corp_id && cfg.wecom_agent_id);
  const sidebarUrl = location.origin + location.pathname.replace(/index\.html$/, '') + 'wecom.html';
  const bound = (count == null) ? '（映射表还没建）' : count + ' 条';

  openModal('💬 企业微信侧边栏', `
    <div style="font-size:13px;line-height:1.8;color:var(--text-2);">
      <div style="border:1px solid ${ready ? '#a7f3d0' : '#fde3bd'};background:${ready ? '#ecfdf5' : '#fff7ed'};border-radius:10px;padding:10px 12px;margin-bottom:14px;">
        ${ready ? '✅ 已填写 CorpID / AgentId。' : '⏳ 接口已就绪，等企业微信认证后填下面两项即可接入。'}
      </div>
      <div class="kv" style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--line-3);"><span>CorpID</span><b>${cfg.wecom_corp_id ? '已填' : '未填'}</b></div>
      <div class="kv" style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--line-3);"><span>AgentId</span><b>${cfg.wecom_agent_id ? '已填' : '未填'}</b></div>
      <div class="kv" style="display:flex;justify-content:space-between;padding:6px 0;"><span>已绑定客户</span><b>${bound}</b></div>
      <div style="margin:14px 0 6px;font-weight:700;color:var(--text);">侧边栏地址（企微后台登记用）</div>
      <div style="font-family:monospace;font-size:12px;background:#f8fafc;border:1px solid var(--line-3);border-radius:8px;padding:8px 10px;word-break:break-all;">${esc(sidebarUrl)}</div>
      <div style="margin-top:14px;font-weight:700;color:var(--text);">接入要做的三件事</div>
      <ol style="margin:6px 0 0 18px;padding:0;font-size:12px;">
        <li>企业微信后台建「自建应用」，可信域名填 ${esc(location.host)}</li>
        <li>Supabase → Edge Functions → Secrets 加 <code>WECOM_CORP_ID</code> / <code>WECOM_SECRET</code> / <code>WECOM_AGENT_ID</code>，部署 <code>wecom_jsapi_sign</code></li>
        <li>把 <code>wecom_contacts</code> 里的 external_userid 跟客户绑上（聊天侧边栏首次打开会显示未绑定提示）</li>
      </ol>
      <div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap;">
        <a class="btn-primary" href="wecom.html" target="_blank" style="text-decoration:none;padding:10px 14px;border-radius:8px;">预览侧边栏</a>
        <button class="btn-primary" style="background:#fff;color:var(--brand);border:1px solid var(--brand);" onclick="copyText('${esc(sidebarUrl)}')">复制地址</button>
      </div>
    </div>`);
}

async function openPoolSettings(){
  closeModal();
  const { data } = await db.from('system_settings').select('key, value').in('key', ['pool_drop_days', 'pool_max_claim']);
  const cfg = {}; (data||[]).forEach(r => cfg[r.key] = r.value);
  openFormDrawer({
    title:'🌊 公海池规则设置', submitText:'保存规则', accent:'#0082ef',
    onConfirm: async () => {
      const days = parseInt(document.getElementById('poolDays').value, 10);
      const maxClaim = parseInt(document.getElementById('poolMax').value, 10);
      if(!Number.isFinite(days) || days <= 0 || days > 3650) { toast('掉落天数必须是 1 ~ 3650 之间的整数', 'error'); return; }
      if(!Number.isFinite(maxClaim) || maxClaim <= 0 || maxClaim > 999) { toast('每日最多领取数量必须是 1 ~ 999 之间的整数', 'error'); return; }
      const { error } = await db.from('system_settings').upsert([
        { key:'pool_drop_days', value: String(days), description:'多少天未跟进掉落公海' },
        { key:'pool_max_claim', value: String(maxClaim), description:'每人每天最多领取数量' }
      ]);
      if(error) { toast('保存失败：' + error.message, 'error'); return; }
      closeFormDrawer(); toast('规则已保存', 'success'); loadPool();
    },
    body: `
      <div class="fg"><label>多少天未跟进掉落公海？</label><input id="poolDays" type="number" value="${cfg.pool_drop_days || 30}" min="1" style="font-size:16px; font-weight:bold;"></div>
      <div class="fg"><label>每人每天最多可抢多少客户？</label><input id="poolMax" type="number" value="${cfg.pool_max_claim || 10}" min="1" style="font-size:16px; font-weight:bold;"></div>
    `
  });
}

async function manualRunSopScan(){
  const ok = await appConfirm('确认立即触发全店自动盘客？这会重新计算客户生命周期并派发最新 SOP。', { title:'系统巡检', okText:'执行' });
  if(!ok) return;
  toast('正在下发指令，请稍候...', 'warning');
  try {
    await callEdgeFn('sop_scan_engine', { source:'manual' });
    toast('✅ 全店自动盘客指令已执行完毕！', 'success'); loadCockpit();
  } catch(e) { toast('执行失败：'+e.message, 'error'); }
}

async function openAuditSettings() {
  closeModal();
  const { data } = await db.from('system_settings').select('key, value')
    .in('key', ['audit_discount_piece', 'audit_discount_weight', 'order_max_round_amount']);
  const cfg = {}; (data||[]).forEach(r => cfg[r.key] = r.value);

  openFormDrawer({
    title: '⚖️ 折扣与克减审批设置', submitText: '保存设置', accent: '#e37400',
    onConfirm: async () => {
      const vPiece = document.getElementById('auditPiece').value;
      const vWeight = document.getElementById('auditWeight').value;
      const vRound = document.getElementById('auditRoundMax').value;
      // isNaN('') 是 false，空串会蒙混过关；空串先转成 NaN 再校验，保持原有"只要是数字就行"的口径
      const nPiece = Number(vPiece === '' ? NaN : vPiece);
      const nWeight = Number(vWeight === '' ? NaN : vWeight);
      if (!Number.isFinite(nPiece) || !Number.isFinite(nWeight)) { toast('请输入有效数字', 'error'); return; }
      const roundMax = Number(vRound === '' ? 50 : vRound);
      if (!Number.isFinite(roundMax) || roundMax < 0 || roundMax > 100000) {
        toast('抹零/进位上限需为 0 ~ 100000 的数字（0 代表不限制）', 'error'); return;
      }
      
      const { error } = await db.from('system_settings').upsert([
        { key:'audit_discount_piece', value: vPiece, description:'计件低于几折需审批' },
        { key:'audit_discount_weight', value: vWeight, description:'计价克减达到多少元需审批' },
        { key:'order_max_round_amount', value: String(roundMax), description:'订单抹零/进位最大金额，0 代表不限制' }
      ]);
      if(error) { toast('保存失败：' + error.message, 'error'); return; }
      if (typeof _maxRoundAmount !== 'undefined') _maxRoundAmount = roundMax; // 立即生效，不用刷新
      closeFormDrawer(); toast('规则已保存', 'success');
    },
    body: `
      <div style="font-size:13px;color:var(--text-2);line-height:1.6;margin-bottom:16px;">
        当前规则：<br>
        - 计件类商品：收银员打出的折扣 <b>低于</b> 设定值，订单转为“待审核”。<br>
        - 计价类商品：每克减价金额 <b>达到或超过</b> 设定值，订单转为“待审核”。
      </div>
      <div class="fg-row">
        <div class="fg"><label>计件类最低折扣审批线 (折)</label><input id="auditPiece" type="number" step="0.1" value="${cfg.audit_discount_piece || 6}" placeholder="如填 6，代表低于6折拦截"></div>
        <div class="fg"><label>计价类克减审批线 (元/克)</label><input id="auditWeight" type="number" step="1" value="${cfg.audit_discount_weight || 50}" placeholder="如填 50，代表克减50元拦截"></div>
      </div>
<div class="fg">
  <label>订单抹零/进位最大金额(元)</label>
  <input id="auditRoundMax" type="number" step="0.01" min="0" value="${cfg.order_max_round_amount ?? 50}" placeholder="默认50">
  <div class="tip-text">手动抹零、向上进位不能超过该金额，0代表不限制</div>
</div>

    `
  });
}

async function openSupplementSettings() {
  closeModal();
  const { data } = await db.from('system_settings').select('key, value')
    .in('key', ['cust_supplement_days', 'auto_transfer_visit_times', 'auto_transfer_window_days']);
  const cfg = {}; (data || []).forEach(r => cfg[r.key] = r.value);
  const pick = (v, def) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))) ? String(v) : String(def);
  openFormDrawer({
    title: '👤 客户资料与归属规则', submitText: '保存设置', accent: '#0f766e',
    onConfirm: async () => {
      const rawDays = document.getElementById('suppDays').value;
      const rawN = document.getElementById('atTimes').value;
      const rawW = document.getElementById('atWindow').value;
      const nDays = Number(rawDays === '' ? NaN : rawDays);
      const nTimes = Number(rawN === '' ? NaN : rawN);
      const nWindow = Number(rawW === '' ? NaN : rawW);
      if (!Number.isFinite(nDays) || nDays < 0 || nDays > 365 || Math.floor(nDays) !== nDays) { toast('补充资料窗口需为 0 ~ 365 的整数天数', 'error'); return; }
      if (!Number.isFinite(nTimes) || nTimes < 0 || nTimes > 50 || Math.floor(nTimes) !== nTimes) { toast('连续接待次数需为 0 ~ 50 的整数（0=关闭自动转归属）', 'error'); return; }
      if (!Number.isFinite(nWindow) || nWindow < 1 || nWindow > 3650 || Math.floor(nWindow) !== nWindow) { toast('统计时间窗需为 1 ~ 3650 的整数天数', 'error'); return; }
      const { error } = await db.from('system_settings').upsert([
        { key: 'cust_supplement_days', value: String(nDays), description: '非归属销售成单后多少天内可补充客户资料（0=关闭）' },
        { key: 'auto_transfer_visit_times', value: String(nTimes), description: '非归属销售连续接待多少次后提交店长确认转归属（0=关闭）' },
        { key: 'auto_transfer_window_days', value: String(nWindow), description: '连续接待计次的时间窗口（天）' }
      ]);
      if (error) { toast('保存失败：' + error.message, 'error'); return; }
      closeFormDrawer(); toast('规则已保存', 'success');
    },
    body: `
      <div style="font-size:13px;color:var(--text-2);line-height:1.7;margin-bottom:14px;">
        <b>① 补充资料</b>：客户的归属不变。销售在<b>近 N 天内给该客户成过单</b>（或本身就是最近接待人）时，客户画像顶部会出现「✏️ 补充资料」按钮，只能补空白字段，已有内容不覆盖；填 0 关闭。<br>
        <b>② 连续接待转归属（店长确认）</b>：某销售<b>连续 N 次</b>接待不归属自己的客户（最近 N 条接待记录全是 TA），且这 N 次发生在<b>近 W 天内</b>、其名下有该客户<b>已完成订单</b>时，系统不直接转移，而是生成一条待确认申请并通知店长/原归属/接待人；店长在「客户管理」页顶部点「同意转移」后才真正改归属（写审计日志 + 时间轴提示 + 待办 SOP 改派）。次数填 0 关闭。
      </div>
      <div class="fg-row">
        <div class="fg"><label>补充资料窗口（天）</label><input id="suppDays" type="number" step="1" min="0" max="365" value="${esc(pick(cfg.cust_supplement_days, 30))}"><div class="tip-text">0 ~ 365，默认 30；0 = 关闭</div></div>
        <div class="fg"><label>连续接待次数 N（0=关闭）</label><input id="atTimes" type="number" step="1" min="0" max="50" value="${esc(pick(cfg.auto_transfer_visit_times, 3))}"><div class="tip-text">默认 3；0 = 不发起转归属申请</div></div>
      </div>
      <div class="fg"><label>连续接待统计时间窗 W（天）</label>
        <input id="atWindow" type="number" step="1" min="1" max="3650" value="${esc(pick(cfg.auto_transfer_window_days, 90))}" placeholder="默认 90">
        <div class="tip-text">这 N 次接待必须在近 W 天内完成，默认 90 天</div>
      </div>`
  });
}

/* ================== 4. 数据运维与回收站 ================== */
async function openBiWindowSettings() {
  if(!isSuperAdmin()){ toast('仅超级管理员可调整', 'error'); return; }
  closeModal();
  const cur = typeof getBiLookbackDays === 'function' ? await getBiLookbackDays() : 400;
  openFormDrawer({
    title: '📈 BI 数据窗口', submitText: '保存设置', accent: '#1a73e8',
    onConfirm: async () => {
      const n = Number(document.getElementById('biWindowDays').value);
      if (!Number.isFinite(n) || n < BI_LOOKBACK_MIN || n > BI_LOOKBACK_MAX) {
        toast(`窗口需为 ${BI_LOOKBACK_MIN} ~ ${BI_LOOKBACK_MAX} 天`, 'error'); return;
      }
      const days = Math.round(n);
      const { error } = await db.from('system_settings').upsert([
        { key: 'bi_lookback_days', value: String(days), description: 'BI 取数窗口（天），影响图表、同环比与沉睡分析' }
      ]);
      if (error) { toast('保存失败：' + error.message, 'error'); return; }
      if (typeof setBiLookbackDaysCached === 'function') setBiLookbackDaysCached(days);
      closeFormDrawer(); toast('已保存，重新进入 BI 页面生效', 'success');
    },
    body: `
      <div style="font-size:13px;color:var(--text-2);line-height:1.7;margin-bottom:14px;">
        BI 的图表、同环比、沉睡/流失分析，都只统计<b>窗口内</b>的订单。<br>
        - 调小：加载更快，但历史同比会缺数据；<br>
        - 调大：能看更长历史，查询变慢。<br>
        「近 N 天」视图会自动往下扩窗口以覆盖同比区间（例如近 90 天实际取 457 天）。
      </div>
      <div class="fg"><label>取数窗口（天）</label>
        <input id="biWindowDays" type="number" step="1" min="${BI_LOOKBACK_MIN}" max="${BI_LOOKBACK_MAX}" value="${cur}" placeholder="默认 400">
        <div class="tip-text">范围 ${BI_LOOKBACK_MIN} ~ ${BI_LOOKBACK_MAX} 天，默认 400</div>
      </div>`
  });
}

async function openAuditLogs() {
  const { data, error } = await db.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(100);
  if (error) { toast('获取日志失败', 'error'); return; }

  // 动作与字段的中文映射，避免店长看到一串英文枚举和裸 JSON
  const ACTION_CN = {
    DELETE_CUSTOMER: '删除客户', TRANSFER_CUSTOMER: '转移客户', BATCH_EDIT_CUSTOMERS: '批量修改客户',
    DELETE_ORDER: '删除订单', ORDER_STATUS: '订单状态变更',
    FORCE_DELETE_CUSTOMER: '彻底删除客户', FORCE_DELETE_ORDER: '彻底删除订单', CLEAR_RECYCLE_BIN: '清空回收站',
    SUPPLEMENT_CUSTOMER: '补充客户资料'
  };
  const KEY_CN = {
    phone: '手机号', old_owner: '原归属', new_owner: '新归属', updateData: '修改内容',
    msg: '说明', customers: '客户数', orders: '订单数',
    from: '原状态', to: '新状态', special: '类型', approve: '审批意见', reason: '取消原因',
    customer: '客户', tagId: '标签',
    gender: '性别', birthday: '生日', anniversary: '纪念日',
    wechat_id: '微信号', wechat_remark: '微信备注', wechat_channel: '微信渠道',
    native_place: '籍贯', address: '住址', budget: '预算', remark: '备注', skipped: '已有未覆盖',
    visit_count: '连续接待次数', window_days: '统计天数', request_id: '申请编号'
  };
  const rows = (data || []).map(log => {
    const d = log.detail;
    const detailText = d && typeof d === 'object'
      ? Object.entries(d)
          .filter(([, v]) => v !== null && v !== undefined && v !== '')
          .map(([k, v]) => `${KEY_CN[k] || k}：${typeof v === 'object' ? JSON.stringify(v) : v}`)
          .join(' · ')
      : '';
    return `
    <div style="padding:12px;border-bottom:1px solid var(--line-3);font-size:13px;display:flex;justify-content:space-between;">
      <div>
        <span style="font-weight:600;color:var(--brand);">${esc(log.operator_name)}</span>
        <span style="background:var(--bg-2);padding:2px 6px;border-radius:4px;margin:0 6px;">${esc(ACTION_CN[log.action] || log.action)}</span>
        <span style="color:var(--text-8);">${esc(log.target_name)}</span>
        ${detailText ? `<div style="color:var(--text-5);font-size:11px;margin-top:4px;">${esc(detailText)}</div>` : ''}
      </div>
      <div style="color:var(--text-5);font-size:11px;flex-shrink:0;">${fmtMsgTime(log.created_at).abs}</div>
    </div>`;
  }).join('');
  openModal('🛡️ 敏感操作审计日志', `<div style="max-height:500px;overflow-y:auto;background:var(--white);border-radius:8px;">${rows || '<div style="text-align:center;padding:30px;color:var(--text-5);">暂无审计记录</div>'}</div>`);
}

async function openRecycleBin() {
  if(!isAdmin()) { toast('仅店长或超级管理员可操作回收站', 'error'); return; }
  openModal('🗑️ 数据回收站', '<div style="text-align:center;padding:20px;">加载中...</div>');
  const [custRes, orderRes] = await Promise.all([
    db.from('customers').select('id,name,phone,created_at').eq('is_deleted', true).order('created_at', {ascending: false}),
    db.from('orders').select('id,order_no,total_amount,created_at').eq('is_deleted', true).order('created_at', {ascending: false})
  ]);
  const custs = custRes.data || [];
  const orders = orderRes.data || [];
  if(!custs.length && !orders.length) {
    document.getElementById('modalBody').innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-5);">回收站空空如也~</div>'; return;
  }
  const custHtml = custs.map(c => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:10px;border-bottom:1px solid var(--line-3);">
      <div><span style="font-weight:600;">${esc(c.name)}</span> <span style="color:var(--text-5);font-size:12px;">${esc(c.phone)}</span></div>
      <div style="display:flex;gap:8px;">
        ${isSuperAdmin() ? `<button class="link-btn green" onclick="restoreCustomer(${c.id})">♻️ 恢复</button>
        <button class="link-btn danger" onclick="forceDeleteCustomer(${c.id}, '${jsAttr(c.name)}')">🗑 彻底删除</button>` : '<span style="color:#ccc;font-size:12px;">(仅超管可操作)</span>'}
      </div>
    </div>
  `).join('');
  const orderHtml = orders.map(o => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:10px;border-bottom:1px solid var(--line-3);">
      <div><span style="font-weight:600;">${esc(o.order_no)}</span> <span style="color:var(--danger);font-size:12px;">¥${fmt(o.total_amount)}</span></div>
      <div style="display:flex;gap:8px;">
        <button class="link-btn green" onclick="restoreOrder(${o.id})">♻️ 恢复</button>
        <button class="link-btn danger" onclick="forceDeleteOrder(${o.id}, '${jsAttr(o.order_no)}')">🗑 彻底删除</button>
      </div>
    </div>
  `).join('');
  document.getElementById('modalBody').innerHTML = `
    <div style="display:flex;justify-content:flex-end;margin-bottom:10px;">
      ${isSuperAdmin() ? `<button class="btn-primary" style="background:var(--danger);padding:6px 12px;font-size:12px;" onclick="clearRecycleBin()">⚠️ 一键清空全站回收站</button>` : ''}
    </div>
    <div style="margin-bottom:20px;">
      <div style="font-weight:600;color:var(--brand);margin-bottom:10px;border-bottom:2px solid var(--brand);padding-bottom:4px;">客户档案 (${custs.length})</div>
      ${custHtml || '<div style="color:var(--text-5);font-size:12px;">无已删除客户</div>'}
    </div>
    <div>
      <div style="font-weight:600;color:var(--warn);margin-bottom:10px;border-bottom:2px solid var(--warn);padding-bottom:4px;">历史订单 (${orders.length})</div>
      ${orderHtml || '<div style="color:var(--text-5);font-size:12px;">无已删除订单</div>'}
    </div>
  `;
}

async function forceDeleteCustomer(id, name) {
  if (!isSuperAdmin()) { toast('无权操作：只有超级管理员可以彻底销毁客户', 'error'); return; }
  const ok = await appConfirm(`⚠️ 警告：确定要【彻底销毁】客户「${name}」吗？\n此操作将同时销毁关联的订单及所有记录，绝对不可恢复！`, { title: '高危操作', okText: '确认销毁' });
  if(!ok) return;
  try {
    const { data: ords } = await db.from('orders').select('id').eq('customer_id', id);
    const oids = (ords || []).map(o => o.id);
    if (oids.length) {
      await db.from('order_items').delete().in('order_id', oids);
      await db.from('orders').delete().in('id', oids);
    }
    await db.from('followups').delete().eq('customer_id', id);
    await db.from('points_history').delete().eq('customer_id', id);
    await db.from('customer_tags').delete().eq('customer_id', id);
    await db.from('sop_tasks').delete().eq('customer_id', id);
    await db.from('sop_warnings').delete().eq('customer_id', id);
    await db.from('reminders').delete().eq('customer_id', id);
    await db.from('after_sales_tickets').delete().eq('customer_id', id); // 👈 新增：售后工单
    const { data: delData, error } = await db.from('customers').delete().eq('id', id).select('id');
    if (error) throw error;
    if (!delData || delData.length === 0) throw new Error('数据库拦截了删除，可能仍有关联数据未清理干净');
    await logAudit('FORCE_DELETE_CUSTOMER', id, name, { msg: '彻底删除客户及其所有关联数据' });
    toast('已彻底销毁客户数据', 'success'); openRecycleBin(); loadCustomers();
  } catch(e) { toast('销毁失败：' + e.message, 'error'); }
}

async function forceDeleteOrder(id, orderNo) {
  if (!isAdmin()) { toast('无权操作：只有店长或超级管理员可以彻底销毁订单', 'error'); return; }
  const ok = await appConfirm(`⚠️ 警告：确定要【彻底销毁】订单「${orderNo}」吗？\n\n此操作将同时销毁其商品明细，绝对不可恢复！`, { title: '高危操作', okText: '确认销毁' });
  if(!ok) return;
  try {
    await db.from('order_items').delete().eq('order_id', id);
    const { data: deletedRows, error } = await db.from('orders').delete().eq('id', id).select('id');
    if(error) throw error;
    if (!deletedRows || deletedRows.length === 0) throw new Error('可能由于权限限制或外键卡住，未能彻底删除');
    await logAudit('FORCE_DELETE_ORDER', id, orderNo, { msg: '彻底删除订单及明细' });
    toast('已彻底销毁订单', 'success'); openRecycleBin();
  } catch(e) { toast('销毁失败：' + e.message, 'error'); }
}

async function clearRecycleBin() {
  const p1 = prompt('🚨 极度危险：这将永久清空全站回收站里的所有客户和订单！\n输入 YES 继续：');
  if(p1 !== 'YES') return;
  const p2 = prompt('最后确认：再输入一次 YES 执行毁灭操作：');
  if(p2 !== 'YES') return;
  toast('正在清空回收站，请稍候...', 'warning');
  try {
    const { data: dCusts } = await db.from('customers').select('id').eq('is_deleted', true);
    const { data: dOrds } = await db.from('orders').select('id').eq('is_deleted', true);
    const cids = (dCusts||[]).map(c=>c.id); const softOids = (dOrds||[]).map(o=>o.id);
    let allOids = [...softOids];
    if (cids.length) {
      const { data: extraOrds } = await db.from('orders').select('id').in('customer_id', cids);
      if (extraOrds) allOids = [...new Set([...allOids, ...extraOrds.map(o => o.id)])];
    }
    if (allOids.length) {
      await db.from('order_items').delete().in('order_id', allOids);
      await db.from('orders').delete().in('id', allOids);
    }
    if (cids.length) {
      await db.from('followups').delete().in('customer_id', cids);
      await db.from('points_history').delete().in('customer_id', cids);
      await db.from('customer_tags').delete().in('customer_id', cids);
      await db.from('sop_tasks').delete().in('customer_id', cids);
      await db.from('sop_warnings').delete().in('customer_id', cids);
      await db.from('reminders').delete().in('customer_id', cids);
      await db.from('after_sales_tickets').delete().in('customer_id', cids); // 👈 新增：售后工单
      const { error: cErr } = await db.from('customers').delete().in('id', cids);
      if(cErr) throw cErr;
    }
    await logAudit('CLEAR_RECYCLE_BIN', 'all', '清空回收站', { customers: cids.length, orders: allOids.length });
    toast('✅ 回收站已彻底清空', 'success'); openRecycleBin(); invalidateAllCaches();
  } catch(e) { toast('清空失败：' + e.message, 'error'); }
}

async function restoreCustomer(id) {
  const { error } = await db.from('customers').update({ is_deleted: false }).eq('id', id);
  if(error) { toast('恢复失败', 'error'); return; }
  toast('客户已恢复至列表'); openRecycleBin(); loadCustomers();
}
async function restoreOrder(id) {
  const { error } = await db.from('orders').update({ is_deleted: false }).eq('id', id);
  if(error) { toast('恢复失败', 'error'); return; }
  toast('订单已恢复至列表'); openRecycleBin(); invalidateOrderCache(); loadOrders();
}

// 👇 补全了所有表
const BACKUP_TABLES = [
  { name:'staff_roles', label:'员工与角色' },
  { name:'customers', label:'客户档案' }, 
  { name:'orders', label:'订单主表' }, 
  { name:'order_items', label:'订单明细' },
  { name:'followups', label:'跟进记录' }, 
  { name:'after_sales_tickets', label:'售后工单' },
  { name:'points_history', label:'积分流水' }, 
  { name:'tags', label:'标签字典' },
  { name:'customer_tags', label:'客户-标签关联' }, 
  { name:'sop_tasks', label:'SOP 任务' }, 
  { name:'sop_warnings', label:'SOP 告警' },
  { name:'reminders', label:'个人待办' }, 
  { name:'messages', label:'站内消息' }, 
  { name:'scripts', label:'话术库' }, 
  { name:'marketing_events', label:'营销日历' },
  { name:'daily_stats', label:'每日业绩汇总' },
  { name:'system_settings', label:'系统配置' }
];

// 👇 补全了清空顺序（先删子表，再删父表，避免外键报错）
const BACKUP_CLEAR_ORDER = [
  'customer_tags', 'order_items', 'points_history', 'followups', 'after_sales_tickets',
  'reminders', 'sop_warnings', 'sop_tasks', 'messages', 'orders', 'daily_stats', 
  'marketing_events', 'tags', 'scripts', 'customers', 'staff_roles', 'system_settings'
];

const TABLE_PK = { system_settings: 'key' };

function _clearTable(t){
  if (t === 'customer_tags') return db.from(t).delete().not('customer_id', 'is', null);
  const pk = TABLE_PK[t] || 'id';
  return pk === 'key' ? db.from(t).delete().neq('key','') : db.from(t).delete().neq('id', 0);
}

function downloadBackupJson(obj, filename){ 
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type:'application/json' }); 
  const url = URL.createObjectURL(blob); 
  const a = document.createElement('a'); 
  a.href = url; 
  a.download = filename + '.json'; 
  a.click(); 
  URL.revokeObjectURL(url); 
}

// 突破 1000 条限制，全量抓取表数据
async function fetchAllData(tableName) {
  // 使用id游标分页，规避offset偏移并发漏数据
  let allData = [];
  let lastId = 0;
  const pageSize = 1000;
  while(true){
    const { data, error } = await db.from(tableName)
      .select('*')
      .gt('id', lastId)
      .order('id', {ascending:true})
      .limit(pageSize);
    if(error) throw error;
    if(!data || data.length === 0) break;
    allData = allData.concat(data);
    lastId = Number(data[data.length - 1].id);
    if(data.length < pageSize) break;
  }
  return allData;
}

/**
 * 逐表全量抓取，单表失败不影响其他表
 * @param {{name:string,label:string}[]} tables
 * @returns {Promise<Object>} { 表名: 数据[] | {error} }
 */
async function collectTables(tables){
  const result = {};
  for(const t of tables){
    try{
      result[t.name] = (await fetchAllData(t.name)) || [];
    }catch(e){
      result[t.name] = { error: e.message };
    }
  }
  return result;
}

async function backupDatabase(){
  if(!isSuperAdmin()){ toast('无权限操作', 'error'); return; } 
  const ok = await appConfirm('将导出全部业务表为 JSON 文件，继续？', { title:'备份数据', okText:'开始' }); 
  if(!ok) return;
  
  toast('正在提取数据，数据较多请稍候...', 'warning');
  const result = await collectTables(BACKUP_TABLES);
  downloadBackupJson(result, 'crm_backup_'+todayLocal()); 
  toast('备份已下载', 'success');
}

function openBackupSelectDialog(){
  const rows = BACKUP_TABLES.map(t => `
  <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--line-3);border-radius:8px;margin-bottom:6px;cursor:pointer;">
    <input type="checkbox" class="bk-check" value="${t.name}" checked><span style="font-weight:500;">${esc(t.label)}</span><span style="font-size:11px;color:var(--text-4);margin-left:auto;">${t.name}</span>
  </label>`).join('');
  openModal('📦 按表选择性导出', `<div style="display:flex;flex-direction:column;gap:12px;">
  <div style="display:flex;gap:12px;font-size:13px;"><a href="javascript:void(0)" onclick="bkCheckAll(true)" style="color:var(--brand);">全选</a><a href="javascript:void(0)" onclick="bkCheckAll(false)" style="color:var(--brand);">全不选</a></div>
  <div>${rows}</div>
  <button class="btn-primary" style="width:100%;padding:12px;" onclick="exportSelectedTables()">导出所选表 JSON</button>
  <button class="btn-secondary" style="width:100%;padding:12px;" onclick="openSystemSettings()">← 返回</button></div>`);
}
function bkCheckAll(flag){ document.querySelectorAll('.bk-check').forEach(c => c.checked = flag); }

async function exportSelectedTables(){
  const chosen = [...document.querySelectorAll('.bk-check:checked')].map(c => c.value); 
  if(!chosen.length){ toast('请至少勾选一张表', 'error'); return; }
  
  toast('正在提取数据，请稍候...', 'warning');
  const result = await collectTables(BACKUP_TABLES.filter(t => chosen.includes(t.name)));
  downloadBackupJson(result, 'crm_tables_'+todayLocal()); 
  toast('所选表已导出', 'success');
}

// ================== 3.4b 一键导出客户 + 订单 CSV / 数据体检 ==================
function _csvCell(v){
  const s = (v == null ? '' : String(v));
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function _downloadCSV(lines, filename){
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}
// 分页拉全表（PostgREST 默认单次 1000 条上限，必须自己翻页）
// filter 可选：给查询追加 where 条件，例如 q => q.eq('status', '待完成')
async function _fetchAllPages(table, cols, cap, filter){
  const out = []; const size = 1000; const max = cap || 30000;
  for (let p = 0; p * size < max; p++){
    let q = db.from(table).select(cols);
    if (filter) q = filter(q);
    const { data, error } = await q.order('id', { ascending: true }).range(p * size, p * size + size - 1);
    if (error) throw error;
    const rows = data || []; out.push(...rows);
    if (rows.length < size) break;
  }
  return out;
}
async function exportCustOrdersCSV(){
  if (!isSuperAdmin() && !isAdmin() && !isFinance()) { toast('权限不足：仅超管/店长/财务可导出', 'error'); return; }
  const ok = await appConfirm('将导出「客户」和「订单」两张 CSV 到本地，客户量大时需要十几秒。\n继续？', { title: '导出客户 + 订单 CSV', okText: '开始导出' });
  if (!ok) return;
  toast('正在拉取客户与订单…', 'warning');
  try {
    const [custs, orders] = await Promise.all([
      _fetchAllPages('customers', '*'),
      _fetchAllPages('orders', '*')
    ]);
    const day = todayLocal();
    if (!_staffRows || !_staffRows.length) await loadStaffCache();
    const staffNameMap = new Map((_staffRows || []).map(s => [String(s[S.sUserId]), s[S.sName] || '']));

    const custCols = ['id','name','phone','lifecycle','rfm','owner_id','owner_name','source','birthday','last_visit','created_at','total_spend','current_points','order_count','is_deleted'];
    const cLines = [custCols.join(',')];
    custs.forEach(r => {
      r.owner_name = staffNameMap.get(String(r.owner_id)) || '';
      cLines.push(custCols.map(c => _csvCell(r[c])).join(','));
    });
    _downloadCSV(cLines, `客户导出_${day}_${custs.length}条.csv`);

    // orders 表实际存的是 customer_id / staff_user_id，没有 customer_name、sales_id、created_by
    const orderCols = ['id','order_no','status','order_date','total_amount','customer_id','customer_name','staff_user_id','staff_name','created_at','is_special_audit'];
    const custNameMap = new Map(custs.map(c => [String(c.id), c.name || '']));
    const oLines = [orderCols.join(',')];
    orders.forEach(r => {
      r.customer_name = custNameMap.get(String(r.customer_id)) || '';
      r.staff_name = staffNameMap.get(String(r.staff_user_id)) || '';
      oLines.push(orderCols.map(c => _csvCell(r[c])).join(','));
    });
    _downloadCSV(oLines, `订单导出_${day}_${orders.length}条.csv`);

    toast(`✅ 已导出客户 ${custs.length} 条、订单 ${orders.length} 条`, 'success');
  } catch (e) {
    toast('导出失败：' + e.message, 'error');
  }
}

let _checkupState = null;
async function openDataCheckup(){
  if (!isSuperAdmin() && !isAdmin()) { toast('权限不足：仅超管/店长可体检', 'error'); return; }
  openModal('🩺 一键数据体检', '<div id="checkupBody"><div class="empty-state"><div class="empty-text">正在体检，约 5-15 秒…</div></div></div>');
  const box = document.getElementById('checkupBody');
  try {
    const [custHead, orderHead] = await Promise.all([
      db.from('customers').select('id', { count: 'exact', head: true }).eq('is_deleted', false),
      db.from('orders').select('id', { count: 'exact', head: true })
    ]);
    // head count 偶尔拿不到数（PostgREST 不回 Content-Range 或请求被拦），
    // 原来会直接显示成「—」，看着像订单库是空的。这里兜底数一次 id 行数（订单量小，代价极低）。
    let orderTotal = (orderHead && orderHead.count != null) ? orderHead.count : null;
    if (orderTotal == null) {
      console.warn('订单总数 head count 未取到', orderHead && orderHead.error && orderHead.error.message);
      const idRes = await db.from('orders').select('id').limit(5000);
      if (!idRes.error && Array.isArray(idRes.data)) orderTotal = idRes.data.length;
    }
    const custs = await _fetchAllPages('customers', 'id, name, phone, owner_id, birthday, is_deleted, total_spend, order_count');
    const live = custs.filter(c => c.is_deleted !== true);

    // ① 重复手机号
    const phoneMap = {};
    live.forEach(c => { const p = (c.phone || '').trim(); if (p) (phoneMap[p] = phoneMap[p] || []).push(c); });
    const dupPhones = Object.values(phoneMap).filter(g => g.length > 1);

    // ② 无归属客户
    const noOwner = live.filter(c => c.owner_id == null);

    // ③ 生日占位（1900-01-01 基本是导入占位）
    const fakeBirth = live.filter(c => (c.birthday || '').slice(0, 10) === '1900-01-01');

    // ④ 重复待办（同客户 + 同任务名，多条待完成）
    // 用分页拉取：.limit() 会被 PostgREST 的 1000 行上限截断，任务多时会漏扫
    const sops = await _fetchAllPages('sop_tasks', 'id, customer_id, task_name, task_date, status', 20000, q => q.eq('status', '待完成'));
    const sopMap = {};
    sops.forEach(t => { const k = t.customer_id + '|' + t.task_name; (sopMap[k] = sopMap[k] || []).push(t); });
    const dupSopGroups = Object.values(sopMap).filter(g => g.length > 1);
    const dupSopExtraIds = [];
    dupSopGroups.forEach(g => {
      g.sort((a, b) => String(a.task_date).localeCompare(String(b.task_date)));
      g.slice(1).forEach(t => dupSopExtraIds.push(t.id)); // 保留最早的一条，其余收起
    });

    // ⑤ 已完成订单缺提成明细
    // 订单状态全库统一为中文「已完成」（不是英文 completed，写错会导致这条检查恒为 0）
    const doneOrders = await _fetchAllPages('orders', 'id', 20000, q => q.eq('status', '已完成'));
    const doneIds = doneOrders.map(o => o.id).filter(v => v != null);
    const ciSet = new Set();
    let ciReadError = '';
    for (let i = 0; i < doneIds.length; i += 100) {
      const { data: ciRows, error: ciErr } = await db.from('commission_items').select('order_id').in('order_id', doneIds.slice(i, i + 100));
      if (ciErr && !ciReadError) ciReadError = ciErr.message;
      (ciRows || []).forEach(r => { if (r.order_id != null) ciSet.add(String(r.order_id)); });
    }
    const missComm = doneOrders.filter(o => !ciSet.has(String(o.id)));
    // 「一单都读不到」几乎必然是 RLS 挡了 SELECT（不是真的缺）：
    // 空表和有权限但没数据在前端看起来一样，所以只在 100% 缺失时提示去查权限，避免每次都误报。
    const ciAllMissing = doneOrders.length > 0 && missComm.length === doneOrders.length && !ciReadError;

    // ⑥ 30 天前已处理告警（用处理时间 handled_at，避免把刚处理完的旧告警删掉）
    const cutoff = new Date(Date.now() - 30 * 86400000).toISOString();
    const { data: oldWarns } = await db.from('sop_warnings').select('id, handled_at').eq('status', '已处理').lt('handled_at', cutoff).limit(2000);

    // ⑦⑧ 客户累计消费 / 成交次数 与订单表对账
    // 口径必须和订单页一致：status='已完成' 且 is_deleted=false（待审核、已驳回都不算业绩）。
    // 这两项一旦对不上，说明触发器漏跑了——BI 的客单价、复购、BCG 全都会跟着错。
    let spendMismatch = [], countMismatch = [], reconcileErr = '';
    try {
      const okOrders = await _fetchAllPages('orders', 'customer_id, total_amount', 20000,
        q => q.eq('status', '已完成').eq('is_deleted', false));
      const agg = new Map();
      okOrders.forEach(o => {
        if (o.customer_id == null) return;
        const k = String(o.customer_id);
        const a = agg.get(k) || { sum: 0, n: 0 };
        a.sum += Number(o.total_amount) || 0; a.n++;
        agg.set(k, a);
      });
      live.forEach(c => {
        const a = agg.get(String(c.id)) || { sum: 0, n: 0 };
        const nowSum = Number(c.total_spend) || 0, nowCnt = Number(c.order_count) || 0;
        if (Math.abs(nowSum - a.sum) > 0.009) spendMismatch.push({ name: c.name, now: nowSum, should: a.sum });
        if (nowCnt !== a.n) countMismatch.push({ name: c.name, now: nowCnt, should: a.n });
      });
    } catch (e) { reconcileErr = e.message || String(e); console.warn('客户消费对账失败', reconcileErr); }

    _checkupState = { dupSopExtraIds, oldWarnIds: (oldWarns || []).map(w => w.id), dupPhones };

    const row = (label, count, okText, extra) => `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border:1px solid ${count > 0 ? 'var(--warn-light)' : 'var(--line-3)'};background:${count > 0 ? 'var(--warn-bg)' : '#fff'};border-radius:8px;margin-bottom:8px;">
        <div style="font-size:13px;color:var(--text-2);">${label}${extra ? `<div style="font-size:11px;color:var(--text-5);margin-top:3px;">${extra}</div>` : ''}</div>
        <div style="font-weight:700;font-size:15px;color:${count > 0 ? 'var(--warn)' : 'var(--success)'};white-space:nowrap;">${count > 0 ? count : okText}</div>
      </div>`;

    const usable = dupSopExtraIds.length > 0 || (oldWarns || []).length > 0;
    box.innerHTML = `
      <div style="font-size:12px;color:var(--text-5);margin-bottom:10px;">体检时间：${new Date().toLocaleString('zh-CN')}</div>
      ${row('客户总数（未删除）', custHead.count || live.length, '—', '')}
      ${row('订单总数', orderTotal == null ? 0 : orderTotal, '⚠️ 未取到', orderTotal == null ? '读取订单总数失败，看控制台警告' : '')}
      ${row('① 重复手机号', dupPhones.length, '✅ 正常', dupPhones.length ? dupPhones.slice(0, 3).map(g => `${esc(g[0].name || '')} ${esc(g[0].phone)}×${g.length}`).join('；') : '')}
      ${row('② 无归属客户', noOwner.length, '✅ 正常', noOwner.length ? '未分配归属顾问，BI 会算作待开发' : '')}
      ${row('③ 生日占位（1900-01-01）', fakeBirth.length, '✅ 正常', fakeBirth.length ? '导入遗留占位，可让店长按需清空' : '')}
      ${row('④ 重复待办（同客户同任务多条）', dupSopGroups.length, '✅ 正常', dupSopGroups.length ? `多出 ${dupSopExtraIds.length} 条可收起` : '')}
      ${row('⑤ 已完成单缺提成明细', ciAllMissing ? 0 : missComm.length, ciReadError ? '⚠️ 读取失败' : '✅ 正常',
        ciReadError ? ('读 commission_items 报错：' + esc(ciReadError))
          : (ciAllMissing
              ? `${doneOrders.length} 单全部读不到明细 —— 基本可判定为当前账号没有 commission_items 的读取权限（RLS），不是在缺。执行 db\\fix_commission_items_read_20261215.sql 后复检`
              : (missComm.length ? `缺 ${missComm.length} 单，建议单独核对触发器` : '')))}
      ${row('⑥ 30 天前已处理告警', (oldWarns || []).length, '✅ 正常', (oldWarns || []).length ? '可安全清理' : '')}
      ${row('⑦ 累计消费与订单对不上', spendMismatch.length, reconcileErr ? '⚠️ 未完成' : '✅ 正常',
        reconcileErr ? ('对账查询失败：' + esc(reconcileErr))
          : (spendMismatch.length ? spendMismatch.slice(0, 3).map(c => `${esc(c.name || '')} 表内¥${fmt(c.now)} / 订单¥${fmt(c.should)}`).join('；') + `<div style="margin-top:4px;">可执行 <b>db\\recalc_customer_stats_20261215.sql</b> 一键重算</div>` : ''))}
      ${row('⑧ 成交次数与订单对不上', countMismatch.length, reconcileErr ? '⚠️ 未完成' : '✅ 正常',
        reconcileErr ? '' : (countMismatch.length ? countMismatch.slice(0, 3).map(c => `${esc(c.name || '')} 表内${c.now}次 / 订单${c.should}次`).join('；') : ''))}
      ${usable ? `
      <div style="margin-top:14px;padding:12px;border:1px dashed var(--brand);border-radius:10px;background:var(--brand-bg);">
        <div style="font-weight:600;font-size:13px;color:var(--brand);margin-bottom:8px;">🧹 可勾选清理</div>
        ${dupSopExtraIds.length ? `<label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;margin-bottom:8px;cursor:pointer;"><input type="checkbox" class="ck-clean" value="sop" checked style="margin-top:2px;"><span>收起重复待办 <b>${dupSopExtraIds.length}</b> 条（每组保留最早一条，其余标为「已完成」，不删数据）</span></label>` : ''}
        ${(oldWarns || []).length ? `<label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;margin-bottom:8px;cursor:pointer;"><input type="checkbox" class="ck-clean" value="warn" checked style="margin-top:2px;"><span>删除 30 天前已处理告警 <b>${(oldWarns || []).length}</b> 条</span></label>` : ''}
        <button class="btn-primary" style="width:100%;padding:11px;background:var(--warn);" onclick="runCheckupCleanup()">执行勾选清理</button>
      </div>` : ''}
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button class="btn-secondary" style="flex:1;padding:10px;" onclick="openDataCheckup()">重新体检</button>
        <button class="btn-secondary" style="flex:1;padding:10px;" onclick="openSystemSettings()">← 返回设置</button>
      </div>`;
  } catch (e) {
    box.innerHTML = `<div class="empty-state"><div class="empty-text">体检失败：${esc(e.message)}</div></div>`;
  }
}
async function runCheckupCleanup(){
  if (!_checkupState) { toast('请先重新体检', 'warning'); return; }
  const picks = [...document.querySelectorAll('.ck-clean:checked')].map(c => c.value);
  if (!picks.length) { toast('没有勾选清理项', 'warning'); return; }
  const ok = await appConfirm('确认执行以下清理？\n' + picks.map(p => p === 'sop' ? '· 收起重复待办' : '· 删除 30 天前已处理告警').join('\n'), { title: '数据清理', okText: '执行' });
  if (!ok) return;
  try {
    if (picks.includes('sop') && _checkupState.dupSopExtraIds.length) {
      const ids = _checkupState.dupSopExtraIds;
      for (let i = 0; i < ids.length; i += 100) {
        const { error } = await db.from('sop_tasks').update({ status: '已完成', updated_at: new Date().toISOString() }).in('id', ids.slice(i, i + 100));
        if (error) throw error;
      }
      await logAudit('CHECKUP_CLEAN_SOP', 'multiple', `收起重复待办 ${ids.length} 条`);
    }
    if (picks.includes('warn') && _checkupState.oldWarnIds.length) {
      const ids = _checkupState.oldWarnIds;
      for (let i = 0; i < ids.length; i += 100) {
        const { error } = await db.from('sop_warnings').delete().in('id', ids.slice(i, i + 100));
        if (error) throw error;
      }
      await logAudit('CHECKUP_CLEAN_WARN', 'multiple', `删除 30 天前已处理告警 ${ids.length} 条`);
    }
    toast('✅ 清理完成', 'success');
    _checkupState = null;
    openDataCheckup();
  } catch (e) { toast('清理失败：' + e.message, 'error'); }
}

async function clearAllData(){

  if(!isSuperAdmin()){ toast('无权限操作', 'error'); return; }
  if(prompt('⚠️ 将删除所有业务数据，不可恢复！\n输入 YES 继续：') !== 'YES'){ toast('已取消'); return; }
  if(prompt('最后确认：再输入一次 YES 执行清空：') !== 'YES'){ toast('已取消'); return; }
  for(const t of BACKUP_CLEAR_ORDER){
    try{ const { error } = await _clearTable(t); if(error) console.warn('清空 '+t+' 失败', error.message); }catch(e){ console.warn(t, e); }
  }
  invalidateAllCaches(); toast('已清空全部业务数据'); closeModal(); loadCustomers();
}

let _restoreParsed = null;
function openRestoreDialog(){
  _restoreParsed = null;
  openModal('📥 一键恢复数据', `<div style="display:flex;flex-direction:column;gap:12px;">
  <input type="file" id="restoreFile" accept=".json" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;">
  <div id="restoreTableList" style="max-height:260px;overflow-y:auto;display:none;"></div>
  <div id="restoreWarn" style="font-size:12px;color:var(--danger);display:none;"></div>
  <button class="btn-primary" style="width:100%;padding:12px;background:var(--warn);" onclick="startRestore()">开始恢复</button>
  <button class="btn-secondary" style="width:100%;padding:12px;" onclick="openSystemSettings()">← 返回</button></div>`);
  setTimeout(() => { const fi = document.getElementById('restoreFile'); fi?.addEventListener('change', onRestoreFilePicked); }, 50);
}

function onRestoreFilePicked(){
  const fi = document.getElementById('restoreFile'); if(!fi || !fi.files.length) return;
  const file = fi.files[0];
  if(file.size > 50*1024*1024){ document.getElementById('restoreWarn').style.display = 'block'; document.getElementById('restoreWarn').textContent = '备份文件过大（超过 50MB）'; return; }
  const reader = new FileReader();
  reader.onload = () => {
    try{
      const data = JSON.parse(reader.result);
      const parsed = data.tables && typeof data.tables === 'object' ? data.tables : data;
      const knownNames = new Set(BACKUP_TABLES.map(t => t.name));
      const matched = Object.keys(parsed).filter(k => knownNames.has(k) && Array.isArray(parsed[k]));
      if(!matched.length) throw new Error('备份文件中未包含已知业务表数据');
      _restoreParsed = parsed; renderRestoreChecks();
    }catch(err){ _restoreParsed = null; document.getElementById('restoreTableList').style.display = 'none'; document.getElementById('restoreWarn').style.display = 'block'; document.getElementById('restoreWarn').textContent = '备份文件校验失败：'+err.message; }
  };
  reader.readAsText(file);
}

function renderRestoreChecks(){
  const list = document.getElementById('restoreTableList'); const warn = document.getElementById('restoreWarn');
  if(!_restoreParsed){ list.style.display = 'none'; return; }
  const present = BACKUP_TABLES.filter(t => Array.isArray(_restoreParsed[t.name]));
  list.innerHTML = present.map(t => `
  <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--line-3);border-radius:8px;margin-bottom:6px;cursor:pointer;">
    <input type="checkbox" class="rs-check" value="${t.name}" checked><span style="font-weight:500;">${esc(t.label)}</span><span style="font-size:11px;color:var(--text-4);margin-left:auto;">${(_restoreParsed[t.name]||[]).length} 条</span>
  </label>`).join('');
  list.style.display = 'block'; warn.style.display = 'none';
}

async function startRestore(){
  if(!isSuperAdmin()){ toast('仅超级管理员可执行数据恢复', 'error'); return; }
  if(!_restoreParsed){ toast('请先选择有效的备份 JSON 文件', 'error'); return; }
  const chosen = [...document.querySelectorAll('.rs-check:checked')].map(c => c.value);
  if(!chosen.length){ toast('请至少勾选一张表', 'error'); return; }
  if(prompt('⚠️ 恢复将先清空数据，主键重复会被覆盖！\n输入 YES 继续：') !== 'YES'){ toast('已取消'); return; }
  if(prompt('最后确认：再输入一次 YES 执行恢复：') !== 'YES'){ toast('已取消'); return; }
  const okTables = [], failTables = []; const clearSet = new Set(chosen);
  for(const t of BACKUP_CLEAR_ORDER){
    if(!clearSet.has(t)) continue;
    try{ const { error } = await _clearTable(t); if(error) throw error; }
    catch(e){ toast('清空阶段失败：'+t+' '+e.message, 'error'); invalidateAllCaches(); loadCustomers(); return; }
  }
  for(const t of BACKUP_TABLES){
    if(!chosen.includes(t.name)) continue;
    const rows = _restoreParsed[t.name] || []; if(!rows.length) continue;
    try{
      for(let i = 0; i < rows.length; i += 50){ const { error: upErr } = await db.from(t.name).upsert(rows.slice(i, i+50)); if(upErr) throw upErr; }
      okTables.push(t.label);
    }catch(e){ failTables.push(t.label+'：'+e.message); break; }
  }
  if(failTables.length){ toast('恢复中断：'+failTables.join('；'), 'error'); } else { toast('数据恢复完成：'+okTables.join('、'), 'success'); }
  invalidateAllCaches(); closeModal(); loadCustomers();
}
async function openPointAdjustDialog(presetCustId){
  const { data: rows } = await db.from(S.cust).select('id,name,phone,current_points').order('name');
  const opts = (rows||[]).map(c => `<option value="${c.id}" ${presetCustId && Number(presetCustId) === Number(c.id) ? 'selected' : ''}>${esc(c.name)}（${esc(c.phone||'')}）🪙${c.current_points||0}</option>`).join('');
  openModal('✏️ 手动调整积分', `<div style="display:flex;flex-direction:column;gap:12px;">
<div><label style="display:block;margin-bottom:6px;font-weight:500;">选择客户</label><select id="paCustomer" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;">${opts}</select></div>
<div><label style="display:block;margin-bottom:6px;font-weight:500;">变动积分（正数加/负数减）</label><input type="number" id="paAmount" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></div>
<div><label style="display:block;margin-bottom:6px;font-weight:500;">原因（必填）</label><textarea id="paReason" rows="2" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"></textarea></div>
<button class="btn-primary" style="width:100%;padding:12px;" onclick="submitPointAdjust()">提交</button>
<button class="btn-secondary" style="width:100%;padding:12px;" onclick="openSystemSettings()">← 返回</button></div>`);
}

async function submitPointAdjust(){
  if(!isAdmin()){ toast('无权限操作', 'error'); return; }
  const cid = document.getElementById('paCustomer').value;
  const amt = Number(document.getElementById('paAmount').value);
  const reason = document.getElementById('paReason').value.trim();
  if(!cid || !amt || !reason){ toast('请填写完整信息', 'error'); return; }
  const { data: c } = await db.from(S.cust).select('current_points').eq('id', Number(cid)).maybeSingle();
  if(!c){ toast('客户不存在', 'error'); return; }
  const newBal = (Number(c.current_points) || 0) + amt;
  if(newBal < 0){ toast('扣减后积分不能为负', 'error'); return; }
  if(!lockEnter('pointsAdjust')) return;
  let historyId = null;
  try{
    const { data: hist, error } = await db.from('points_history').insert([{ customer_id: Number(cid), change_amount: amt, balance_after: newBal, reason, created_at: new Date().toISOString() }]).select('id');
    if(error){ toast('写入失败：'+error.message, 'error'); return; }
    historyId = hist && hist[0] ? hist[0].id : null;
    const { error: custErr } = await db.from(S.cust).update({ current_points: newBal }).eq('id', Number(cid));
    if(custErr){
      if(historyId){ try{ await db.from('points_history').delete().eq('id', historyId); }catch(rb){ console.warn('[积分] 回滚积分流水失败，可能产生重复记录', rb); } }
      toast('积分余额更新失败，已回滚', 'error'); return;
    }
  }finally{ lockExit('pointsAdjust'); }
  const _cc = (window._customers||[]).find(x => String(x.id) === String(cid)); if(_cc) _cc.current_points = newBal;
  if(_profileCust && String(_profileCust.id) === String(cid)) _profileCust.current_points = newBal;
  toast('积分已调整，当前余额 '+newBal); closeModal();
  if(_profileCust && Number(_profileCust.id) === Number(cid)){ openProfile(cid); }
  loadCustomers();
}


/* ================== 3.5 提成点数配置（三轨制 + 管理岗） ================== */
// 销售三轨：计价 / 计件 / 金条（按各明细行金额计提，逻辑在 v_monthly_commissions 视图）
// 管理岗：店长 / 其他行政非销售（按全店当月净业绩百分点计提，逻辑在 v_monthly_manage_commissions 视图）
function _pct(v, def){ var n = Number((v === undefined || v === null) ? def : v); return n; }
async function openCommissionSettings(){
  if(!isSuperAdmin()){ toast('无权限操作', 'error'); return; }
  closeModal();
  const { data, error } = await db.from('commission_settings').select('*').eq('id', 1).maybeSingle();
  if(error){ toast('读取提成配置失败：' + error.message, 'error'); openSystemSettings(); return; }
  const c = data || {};

  var secSales =
    '<div style="background:var(--bg);padding:12px;border-radius:8px;border-left:4px solid var(--success);margin-bottom:14px;">' +
      '<div style="font-weight:600;color:var(--text);margin-bottom:8px;">\uD83D\uDC64 销售岗三轨提成（按各明细行实付金额计提）</div>' +
      '<div class="fg-row">' +
        '<div class="fg"><label>计价类提成 (%)</label><input id="cfgRateWeight" type="number" step="0.01" value="' + _pct(c.rate_by_weight, 1) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 1%</small></div>' +
        '<div class="fg"><label>计件类提成 (%)</label><input id="cfgRatePiece" type="number" step="0.01" value="' + _pct(c.rate_by_piece, 5) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 5%</small></div>' +
      '</div>' +
      '<div class="fg-row" style="margin-top:8px;">' +
        '<div class="fg"><label>金条/金豆提成 (%)</label><input id="cfgRateGold" type="number" step="0.001" value="' + _pct(c.rate_by_gold, 0.1) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 0.1%</small></div>' +
        '<div class="fg"><label>足金回收提成 (元/克)</label><input id="cfgRcGold" type="number" step="0.01" value="' + _pct(c.recycle_per_gram_gold, 1) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 1 元/克</small></div>' +
      '</div>' +
      '<div class="fg-row" style="margin-top:8px;">' +
        '<div class="fg"><label>非足金回收提成 (元/克)</label><input id="cfgRcOther" type="number" step="0.01" value="' + _pct(c.recycle_per_gram_other, 2) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 2 元/克（22K/18K/铂金/钯金）</small></div>' +
        '<div class="fg"></div>' +
      '</div>' +
      '<div style="font-size:12px;color:var(--text-6);margin-top:8px;line-height:1.6;">旧料回收提成按克计提 = 足金克重 × 足金单价 + 非足金克重 × 非足金单价。只对独立回收单计提；订单里"以旧换新"的回收料只并入克重统计，不重复计提成。</div>' +
    '</div>';

  var secDeduct =
    '<div style="background:var(--bg);padding:12px;border-radius:8px;border-left:4px solid var(--warn);margin-bottom:14px;">' +
      '<div style="font-weight:600;color:var(--text);margin-bottom:8px;">\uD83D\uDEE1\uFE0F 各品类积分抵扣上限（与下单熔断、提成口径一致）</div>' +
      '<div class="fg-row">' +
        '<div class="fg"><label>计价类抵扣上限 (%)</label><input id="cfgMaxDWeight" type="number" step="1" value="' + _pct(c.max_deduct_rate_weight, 50) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 50%</small></div>' +
        '<div class="fg"><label>计件类抵扣上限 (%)</label><input id="cfgMaxDPiece" type="number" step="1" value="' + _pct(c.max_deduct_rate_piece, 30) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 30%</small></div>' +
        '<div class="fg"><label>金条抵扣上限 (%)</label><input id="cfgMaxDGold" type="number" step="1" value="' + _pct(c.max_deduct_rate_gold, 10) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 10%</small></div>' +
      '</div>' +
    '</div>';

  var secManager =
    '<div style="background:var(--bg);padding:12px;border-radius:8px;border-left:4px solid var(--brand);margin-bottom:14px;">' +
      '<div style="font-weight:600;color:var(--text);margin-bottom:8px;">\uD83C\uDFEA 管理 / 行政非销售岗提成（按全店当月净业绩百分点计提）</div>' +
      '<div class="fg-row">' +
        '<div class="fg"><label>店长提成 (%)</label><input id="cfgRateManager" type="number" step="0.01" value="' + _pct(c.rate_store_manager, 0.5) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 0.5%（按全店当月业绩）</small></div>' +
        '<div class="fg"><label>其他行政非销售提成 (%)</label><input id="cfgRateAdmin" type="number" step="0.01" value="' + _pct(c.rate_admin, 0.2) + '" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:8px;"><small style="color:var(--text-5);">默认 0.2%（财务/文员等非销售岗）</small></div>' +
      '</div>' +
      '<div style="font-size:12px;color:var(--text-6);margin-top:6px;line-height:1.6;">管理岗提成 = 全店当月净业绩（订单总额扣掉积分抵扣后）× 对应百分点，与下面这张单分给谁无关。</div>' +
      '<div style="margin-top:12px;padding:10px 12px;background:var(--warn-bg);border:1px solid var(--warn-light);border-radius:8px;">' +
        '<label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;">' +
          '<input type="checkbox" id="cfgManagerTakePersonal" ' + (c.manager_take_personal ? 'checked' : '') + ' style="margin-top:3px;width:16px;height:16px;cursor:pointer;">' +
          '<span style="font-size:13px;color:var(--text);line-height:1.6;"><b>店长/超管亲自成单时，照样拿这单的个人提成</b><br>' +
          '<span style="font-size:12px;color:var(--text-6);">不勾选（默认）：这单不计店长个人业绩，下单时必须把 100% 分给当班销售顾问，店长只拿全店业绩提成。规则以后要变，改这里即可。</span></span>' +
        '</label>' +
      '</div>' +
    '</div>';

  var tip = '<div style="font-size:12px;color:var(--text-5);background:var(--warn-bg);padding:10px;border-radius:6px;">\u26A0\uFE0F 界面按百分比填写，存库自动转小数。保存后业绩报表实时生效。</div>';

  openFormDrawer({
    title: '\uD83D\uDCA0 提成点数配置', submitText: '保存提成设置', accent: '#1e8e3e',
    onConfirm: async () => {
      const g = (id) => document.getElementById(id).value;
      const rw = g('cfgRateWeight'), rp = g('cfgRatePiece'), rg = g('cfgRateGold');
      const dw = g('cfgMaxDWeight'), dp = g('cfgMaxDPiece'), dg = g('cfgMaxDGold');
      const rsm = g('cfgRateManager'), ra = g('cfgRateAdmin'), rgold = g('cfgRcGold'), rother = g('cfgRcOther');
      const all = [rw,rp,rg,dw,dp,dg,rsm,ra,rgold,rother];
      if (all.some(v => v === '' || isNaN(Number(v)))) { toast('请完整填写所有比例', 'error'); return; }
      const chk = document.getElementById('cfgManagerTakePersonal');
      const payload = {
        id: 1,
        rate_by_weight:        Number(rw),
        rate_by_piece:         Number(rp),
        rate_by_gold:          Number(rg),
        recycle_per_gram_gold:  Number(rgold),
        recycle_per_gram_other: Number(rother),
        max_deduct_rate_weight: Number(dw),
        max_deduct_rate_piece:  Number(dp),
        max_deduct_rate_gold:   Number(dg),
        rate_store_manager:    Number(rsm),
        rate_admin:            Number(ra),
        manager_take_personal: chk ? !!chk.checked : false,
        updated_at: new Date().toISOString()
      };
      const { error: upErr } = await db.from('commission_settings').upsert(payload, { onConflict: 'id' });
      if (upErr) {
        // 列还没建时给出明确指引，别只丢一句 PGRST 报错
        if (String(upErr.message || '').includes('manager_take_personal')) {
          toast('缺少 manager_take_personal 字段，请先在 SQL 编辑器执行 db/commission_manager_flag_20261214.sql', 'error');
          return;
        }
        toast('保存失败：' + upErr.message, 'error'); return;
      }
      if (typeof window !== 'undefined') window._managerTakesPerf = payload.manager_take_personal;
      closeFormDrawer(); toast('\u2705 提成设置已保存，业绩报表将自动按新点数计算', 'success');
    },
    body: secSales + secDeduct + secManager + tip
  });
}