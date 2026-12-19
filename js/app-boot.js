// ==========================================
// app-boot.js - 8. 登录鉴权与系统启动引擎(登录、忘记密码、Auth 监听、系统启动点火)
// ==========================================
const REMEMBER_ACCOUNT_KEY = 'crm_remember_account';
// 「记住账号」默认勾选；用户手动取消后要记住这个选择，否则每次刷新又勾回去
const CRM_REMEMBER_PREF_KEY = 'crm_remember_pref';

window.rememberPrefChanged = function(checked){
  try{ localStorage.setItem(CRM_REMEMBER_PREF_KEY, checked ? '1' : '0'); }
  catch(e){ console.warn('[登录页] 记住账号偏好写入失败', e); }
};

/* ================== 登录页小工具 ================== */

// 取登录按钮（优先 id，老页面没有 id 时退回原来的宽泛选择器）
function _loginBtn(){
  return document.getElementById('loginBtn') || document.querySelector('button[type="submit"]');
}

// 按钮还原：登录被踢回登录页时，必须把「正在登录...」的状态收回去，否则按钮永久不可点
function resetLoginBtn(){
  const btn = _loginBtn();
  if (!btn) return;
  btn.disabled = false;
  btn.innerHTML = btn.dataset.origText || '登 录';
}

// 常驻错误提示（#loginErr），比只弹 toast 更可靠：toast 3 秒就没了
function setLoginErr(msg){
  const el = document.getElementById('loginErr');
  if (el) el.textContent = msg || '';
}
function clearLoginErr(){
  const el = document.getElementById('loginErr');
  if (el && el.textContent) el.textContent = '';
}

// 密码明文切换
window.togglePwdVisible = function(){
  const pwd = document.getElementById('loginPwd');
  const eye = document.getElementById('pwdEye');
  if (!pwd) return;
  const toText = pwd.type === 'password';
  pwd.type = toText ? 'text' : 'password';
  if (eye) {
    // 图标是两枚 SVG，靠 class 切换，不再替换文本
    eye.classList.toggle('is-visible', toText);
    eye.title = toText ? '隐藏密码' : '显示密码';
  }
  try { pwd.focus(); } catch (e) { /* 忽略：部分浏览器不支持 focus */ }
};

// 大写锁定提示：手机上密码输错八成是 CapsLock 或看不清
window.checkCapsLock = function(e){
  const hint = document.getElementById('capsHint');
  if (!hint) return;
  let on = false;
  try { on = !!(e && typeof e.getModifierState === 'function' && e.getModifierState('CapsLock')); } catch (err) { on = false; }
  hint.style.display = on ? 'block' : 'none';
};

/* ================== 最近账号（本机最多记 3 个，只记邮箱与姓名） ================== */
const CRM_RECENT_ACCOUNTS_KEY = 'crm_recent_accounts';
const CRM_RECENT_MAX = 3;
const CRM_RECENT_TTL_MS = 30 * 864e5;   // 30 天没再登录的条目自动过期，避免离职同事一直挂在上面

function _readRecentAccounts(){
  try{
    let arr = JSON.parse(localStorage.getItem(CRM_RECENT_ACCOUNTS_KEY) || '[]');
    if(!Array.isArray(arr)) return [];
    const now = Date.now();
    arr = arr.filter(x => x && typeof x.email === 'string' && x.email
      && (!x.at || (now - new Date(x.at).getTime()) < CRM_RECENT_TTL_MS));
    arr.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
    return arr.slice(0, CRM_RECENT_MAX);
  }catch(e){ console.warn('[登录页] 最近账号读取失败', e); return []; }
}

function _writeRecentAccounts(arr){
  try{ localStorage.setItem(CRM_RECENT_ACCOUNTS_KEY, JSON.stringify((arr || []).slice(0, CRM_RECENT_MAX))); }
  catch(e){ console.warn('[登录页] 最近账号写入失败', e); }
}

// 邮箱脱敏成 w***@xxx.com：共用机器上不把同事的邮箱全亮出来
function _maskEmail(email){
  const s = String(email || '');
  const at = s.indexOf('@');
  if(at <= 0) return s;
  return s.slice(0, 1) + '***' + s.slice(at);
}

function _pushRecentAccount(email, name){
  if(!email) return;
  const low = String(email).toLowerCase();
  const arr = _readRecentAccounts().filter(x => String(x.email).toLowerCase() !== low);
  arr.unshift({ email: email, name: name || '', at: new Date().toISOString() });
  _writeRecentAccounts(arr);
  try{ localStorage.setItem(REMEMBER_ACCOUNT_KEY, email); }
  catch(e){ console.warn('[登录页] 记住账号写入失败', e); }
}

function _dropRecentAccount(email){
  const low = String(email || '').toLowerCase();
  _writeRecentAccounts(_readRecentAccounts().filter(x => String(x.email).toLowerCase() !== low));
  try{
    if(String(localStorage.getItem(REMEMBER_ACCOUNT_KEY) || '').toLowerCase() === low) localStorage.removeItem(REMEMBER_ACCOUNT_KEY);
  }catch(e){ console.warn('[登录页] 清除记住账号失败', e); }
}

// 登录成功后才拿得到真实姓名，回填 chips 上的名字
function _touchRecentName(email, name){
  if(!email || !name) return;
  const low = String(email).toLowerCase();
  const arr = _readRecentAccounts();
  const hit = arr.find(x => String(x.email).toLowerCase() === low);
  if(!hit || hit.name === name) return;
  hit.name = name;
  _writeRecentAccounts(arr);
}

function renderRecentAccounts(){
  const box = document.getElementById('recentAccounts');
  const clearEl = document.getElementById('clearRecords');
  const list = _readRecentAccounts();
  let saved = '';
  try{ saved = localStorage.getItem(REMEMBER_ACCOUNT_KEY) || ''; }catch(e){ saved = ''; }
  // 这个入口常驻：本机没记过账号时也显示，不然用户会以为功能没了（点了会提示没有可清的）
  if(clearEl){
    clearEl.style.display = 'inline';
    clearEl.style.opacity = (list.length || saved) ? '1' : '.55';
  }
  if(!box) return;
  // 只有一个账号、而且已经预填进输入框了，就不要再摆一排按钮
  if(!list.length || (list.length === 1 && saved)){
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.style.display = 'flex';
  // 登录框上方最多只摆 2 个账号按钮，多了挤成一排反而不好看（本机记录本身仍保留）
  const shown = list.slice(0, 2);
  // 正好 2 个时各占一半宽度，左右对齐比居中挤一小撮更整齐
  const chipStyle = shown.length === 2 ? ' style="flex:1 1 0;min-width:0;"' : '';
  box.innerHTML = shown.map(a => {
    const nm = a.name || String(a.email).split('@')[0];
    return `<div class="acc-chip"${chipStyle} onclick="pickRecentAccount('${jsAttr(a.email)}')" title="${esc(a.email)}">
      <div class="acc-avatar">${esc(String(nm).slice(0, 1))}</div>
      <div class="acc-meta"><div class="acc-name">${esc(nm)}</div><div class="acc-mail">${esc(_maskEmail(a.email))}</div></div>
    </div>`;
  }).join('');
}

window.pickRecentAccount = function(email){
  const acc = document.getElementById('loginEmail');
  if(acc) acc.value = email || '';
  const box = document.getElementById('rememberMe');
  if(box) box.checked = true;
  clearLoginErr();
  try{ document.getElementById('loginPwd')?.focus(); }catch(e){ /* 忽略 */ }
};

window.clearLocalRecords = async function(){
  // 本机什么都没记：直接说清楚，不弹确认框
  let has = false;
  try{
    has = _readRecentAccounts().length > 0 || !!localStorage.getItem(REMEMBER_ACCOUNT_KEY);
  }catch(e){ has = false; }
  if(!has){ toast('这台设备上没有记住的账号，无需清除', 'warning'); return; }
  const ok = await appConfirm('只清除这台设备上记住的账号，云端的客户、订单数据不受影响。', { title: '清除本机记录', okText: '清除', cancelText: '取消' });
  if(!ok) return;
  try{
    localStorage.removeItem(CRM_RECENT_ACCOUNTS_KEY);
    localStorage.removeItem(REMEMBER_ACCOUNT_KEY);
  }catch(e){ console.warn('[登录页] 清除本机记录失败', e); }
  const acc = document.getElementById('loginEmail'); if(acc) acc.value = '';
  const box = document.getElementById('rememberMe');
  if(box){ box.checked = false; rememberPrefChanged(false); }   // 连偏好一起关掉，否则刷新又勾回去
  renderRecentAccounts();
  toast('已清除本机记住的账号', 'success');
};

/* ================== 闲置自动锁屏（只盖界面，会话与后台定时任务照常跑） ================== */
const CRM_LOCK_IDLE_MS = 30 * 60 * 1000;
let _lockActive = false;
let _lastActiveAt = Date.now();
let _lockWatcherInstalled = false;

// 锁屏状态必须落盘：只靠内存变量时，刷新一下就回到主界面，等于没锁。
// 注意这是「界面锁」——挡住顺手看屏幕的人；真要防技术攻击，得靠 Supabase 会话与 RLS。
const CRM_LOCK_KEY = 'crm_locked_at';
function _persistLock(){
  try{ localStorage.setItem(CRM_LOCK_KEY, String(Date.now())); }catch(e){ console.warn('[锁屏] 写入锁屏标记失败，刷新后可能需要重新锁屏', e); }
}
function _clearPersistLock(){
  try{ localStorage.removeItem(CRM_LOCK_KEY); }catch(e){ /* 忽略 */ }
}
function _hasPersistLock(){
  try{ return !!localStorage.getItem(CRM_LOCK_KEY); }catch(e){ return false; }
}

function _markActive(){ _lastActiveAt = Date.now(); }

function _installLockWatcher(){
  if(_lockWatcherInstalled) return;
  _lockWatcherInstalled = true;
  ['click', 'keydown', 'mousemove', 'touchstart', 'scroll', 'wheel', 'input'].forEach(function(t){
    document.addEventListener(t, _markActive, { passive: true, capture: true });
  });
  // 15 秒探一次，比 1 秒一次省电，锁屏延迟最多 15 秒也无感
  setInterval(function(){
    if(!_appBooted || _lockActive || _isRecovering) return;
    if(Date.now() - _lastActiveAt >= CRM_LOCK_IDLE_MS) showLockScreen();
  }, 15000);
}

function showLockScreen(){
  if(_lockActive || !_appBooted || !me) return;
  _lockActive = true;
  _persistLock();      // 落盘：刷新、误关标签页后回来仍然是锁着的
  const old = document.getElementById('lockMask');
  if(old) old.remove();

  const mask = document.createElement('div');
  mask.id = 'lockMask';
  mask.className = 'lock-mask';
  mask.innerHTML = `
    <div class="lock-box">
      <div class="lock-avatar">${esc(String(me.name || 'A').slice(0, 1))}</div>
      <div class="lock-title">${esc(me.name || '')}，已锁屏</div>
      <div class="lock-sub">超过 30 分钟未操作，输入密码继续使用</div>
      <input type="password" id="lockPwd" autocomplete="current-password" placeholder="登录密码">
      <div class="lock-err" id="lockErr"></div>
      <button type="button" id="lockBtn">解 锁</button>
      <span class="lock-quit" id="lockQuit">退出登录</span>
    </div>`;
  document.body.appendChild(mask);

  const pwdEl = document.getElementById('lockPwd');
  document.getElementById('lockBtn').onclick = _doUnlock;
  document.getElementById('lockQuit').onclick = function(){ hideLockScreen(); doLogout(true); };
  if(pwdEl){
    pwdEl.onkeydown = function(e){ if(e.key === 'Enter'){ e.preventDefault(); _doUnlock(); } };
    setTimeout(function(){ try{ pwdEl.focus(); }catch(e){ /* 忽略 */ } }, 120);
  }
}

function hideLockScreen(){
  const mask = document.getElementById('lockMask');
  if(mask) mask.remove();
  _lockActive = false;
  _clearPersistLock();
  _lastActiveAt = Date.now();
}

// 手动触发锁屏，方便不用等 30 分钟就验证效果：控制台执行 crmLockNow()
window.crmLockNow = function(){ showLockScreen(); };

async function _doUnlock(){
  const pwdEl = document.getElementById('lockPwd');
  const btn = document.getElementById('lockBtn');
  const errEl = document.getElementById('lockErr');
  const pwd = pwdEl ? pwdEl.value : '';
  if(!pwd){ if(errEl) errEl.textContent = '请输入密码'; return; }

  if(btn){ btn.disabled = true; btn.textContent = '验证中...'; }
  // 优先用当前会话的真实登录邮箱：员工档案里的 email 未必等于 Auth 账号的 email
  let email = (me && me.email) || '';
  try{
    const { data } = await db.auth.getUser();
    if(data && data.user && data.user.email) email = data.user.email;
  }catch(e){ console.warn('[锁屏] 读取当前登录邮箱失败，改用员工档案邮箱', e); }

  let error = null;
  try{
    const res = await db.auth.signInWithPassword({ email: email, password: pwd });
    error = res.error;
  }catch(e){ error = e; }

  if(btn){ btn.disabled = false; btn.textContent = '解 锁'; }
  if(error){
    const msg = /invalid login credentials/i.test(error.message || '') ? '密码不正确' : ('解锁失败：' + (error.message || '请重试'));
    if(errEl) errEl.textContent = msg;
    if(pwdEl){ pwdEl.value = ''; try{ pwdEl.focus(); }catch(e){ /* 忽略 */ } }
    return;
  }
  hideLockScreen();
  toast('已解锁', 'success');
}

/* ================== 关闭系统前的确认 ================== */
window._allowUnload = false;

// 主动刷新/跳转前把开关打开，避免自己的 reload 也被拦下来
function _hardReload(url){
  window._allowUnload = true;
  if(url) window.location.replace(url);
  else window.location.reload();
}

window.addEventListener('beforeunload', function(e){
  if(window._allowUnload) return;
  if(!_appBooted) return;      // 还没进系统，不用问
  if(_lockActive) return;      // 已经锁屏，界面上没有敏感数据，关掉无需再确认
  e.preventDefault();
  e.returnValue = '系统将关闭，未提交的内容会丢失。确定离开？';
  return e.returnValue;
});

// 1. 拦截表单提交（支持回车键和点击按钮）
document.addEventListener('DOMContentLoaded', () => {
  const loginForm = document.querySelector('form'); // 找到登录表单
  if (loginForm) {
    loginForm.onsubmit = function(e) {
      e.preventDefault(); // 阻止页面刷新
      doLogin();          // 执行登录逻辑
    };
  }
});

// 2. 真正的登录逻辑
async function doLogin() {
  // 精准获取你提供的 ID
  const emailEl = document.getElementById('loginEmail');
  const pwdEl = document.getElementById('loginPwd');
  const btn = _loginBtn();

  const email = emailEl ? emailEl.value.trim() : '';
  // 密码原样提交，不能 trim：若密码首尾带空格，trim 后会永远登不上；邮箱则可以放心去空格
  const pwd = pwdEl ? pwdEl.value : '';

  if (!email || !pwd.trim()) {
    toast('请输入邮箱和密码', 'warning');
    setLoginErr('请输入邮箱和密码');
    return;
  }

  if (!btn) return;
  clearLoginErr();
  
  // UI 反馈
  btn.disabled = true;
  btn.innerHTML = '正在登录...';

  // 10 秒超时保护
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => reject(new Error('登录请求超时，请检查网络或切换 WiFi/4G 重试')), 10000);
  });

  try {
    // 发起 Supabase 登录请求（密码原样提交）
    let { data, error } = await Promise.race([db.auth.signInWithPassword({ email, password: pwd }), timeoutPromise]);

    // 兜底重试：密码首尾带空白时先按原样试，还不行再按去掉空白试一次。
    // 手机 / 密码管理器粘贴常带尾随空格，这样两种习惯都能登进来。
    if (error && pwd !== pwd.trim() && /invalid login credentials/i.test(error.message || '')) {
      ({ data, error } = await Promise.race([db.auth.signInWithPassword({ email, password: pwd.trim() }), timeoutPromise]));
    }

    if (error) {
      let msg = error.message;
      if (msg.includes('Invalid login credentials')) msg = '账号或密码错误';
      if (msg.includes('Email not confirmed')) msg = '邮箱未验证，请联系管理员';
      throw new Error(msg);
    }

        // 登录成功
    clearLoginErr();
    // 刚刚是重新输入密码登进来的，上一次的锁屏标记就没意义了，清掉免得进系统又弹锁屏
    _clearPersistLock();
    // 记住账号：勾了就存邮箱，没勾就清掉（只存邮箱，密码永远不落地）
    try {
      const box = document.getElementById('rememberMe');
      if (box && box.checked) _pushRecentAccount(email, '');
      else _dropRecentAccount(email);
    } catch (e) { console.warn('[登录页] 记住账号写入失败', e); }

    toast('登录成功，正在进入系统...', 'success');
    
    document.getElementById('loginPage').style.display = 'none';
    const mainAppEl = document.getElementById('mainApp');
    if (mainAppEl) mainAppEl.style.display = 'block';
    
    setTimeout(() => {
      if (typeof bootApp === 'function') {
        bootApp();
      } else {
        _hardReload(); // 兜底方案，万一找不到 bootApp
      }
    }, 100);

  } catch (err) {
    const msg = err.message || '登录失败，请重试';
    toast(msg, 'error');
    setLoginErr(msg);   // 常驻红字，别让用户只靠 3 秒 toast 判断
    resetLoginBtn();
  }
}

function restoreRememberedAccount(){
  try{
    let saved = '';
    try{ saved = localStorage.getItem(REMEMBER_ACCOUNT_KEY) || ''; }catch(e){ saved = ''; }
    // 默认勾选；用户手动取消过就尊重他的选择，不再自动勾回去
    let pref = '1';
    try{ pref = localStorage.getItem(CRM_REMEMBER_PREF_KEY) || '1'; }catch(e){ pref = '1'; }
    const wantRemember = pref !== '0';
    // 老版本只存了单个 crm_remember_account，第一次打开时把它迁进最近账号列表
    if(saved && !_readRecentAccounts().length) _pushRecentAccount(saved, '');
    if(saved){
      const acc = document.getElementById('loginEmail');
      if(acc && !acc.value) acc.value = saved;
    }
    const box = document.getElementById('rememberMe');
    if(box) box.checked = wantRemember;
    renderRecentAccounts();
    // 账号已经替用户填好了，焦点直接落到密码框：手机上一进来就能打字
    setTimeout(() => {
      try { (saved ? document.getElementById('loginPwd') : document.getElementById('loginEmail'))?.focus(); } catch(e){ /* 忽略 */ }
    }, 80);
  }catch(e){ console.warn('[登录页] 读取记住的账号失败', e); }
}

window.forgotPassword = function() {
  const loginEl = document.getElementById('loginEmail');
  if (!loginEl) { toast('页面元素缺失，请刷新页面后重试', 'error'); return; }
  const currentEmail = (loginEl.value || '').trim();
  let mask = document.getElementById('customForgotMask');
  if (!mask) {
    mask = document.createElement('div');
    mask.id = 'customForgotMask';
    mask.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;';
    mask.innerHTML = `
      <div style="background:var(--white);border-radius:14px;width:100%;max-width:380px;box-shadow:0 12px 36px rgba(0,0,0,.22);padding:24px;">
        <h3 style="margin:0 0 16px;font-size:16px;color:var(--text);">🔐 重置登录密码</h3>
        <div class="fg">
          <label>你的工作邮箱</label>
          <input id="resetEmailInput" type="email" value="${esc(currentEmail)}" placeholder="请输入注册时的邮箱" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font-size:13px;outline:none;">
        </div>
        <div style="font-size:12px;color:var(--text-6);margin-bottom:16px;line-height:1.5;">点击发送后，去邮箱点击重置链接，系统会自动弹出设置新密码的窗口。</div>
        <div style="display:flex;gap:10px;">
          <button id="btnCancelForgot" style="flex:1;padding:10px;border-radius:8px;border:1px solid var(--line);background:var(--white);color:var(--text-2);font-size:14px;cursor:pointer;">取消</button>
          <button id="btnSubmitForgot" style="flex:1;padding:10px;border-radius:8px;border:none;background:var(--brand);color:var(--white);font-size:14px;font-weight:600;cursor:pointer;">发送邮件</button>
        </div>
      </div>
    `;
    document.body.appendChild(mask);
    document.getElementById('btnCancelForgot').onclick = () => { mask.style.display = 'none'; };
    document.getElementById('btnSubmitForgot').onclick = async () => {
      const emailInput = document.getElementById('resetEmailInput').value.trim();
      if(!emailInput || !emailInput.includes('@')) { toast('请输入有效的工作邮箱', 'error'); return; }
      const btn = document.getElementById('btnSubmitForgot');
      btn.disabled = true; btn.textContent = '发送中...';
      const redirectUrl = window.location.origin + window.location.pathname;
      const { error } = await db.auth.resetPasswordForEmail(emailInput, { redirectTo: redirectUrl });
      btn.disabled = false; btn.textContent = '发送邮件';
      if(error) { toast('发送失败：' + error.message, 'error'); return; }
      mask.style.display = 'none';
      toast('✅ 重置链接已发送至你的邮箱，请查收', 'success');
    };
  } else {
    document.getElementById('resetEmailInput').value = currentEmail;
    mask.style.display = 'flex';
  }
};

function switchDisplayMode(mode) {
  const loginPage = document.getElementById('loginPage');
  const mainApp = document.getElementById('mainApp');
  if (mode === 'login') {
    if (mainApp) mainApp.style.display = 'none';
    if (loginPage) {
      loginPage.style.display = 'flex';
      // 不管从哪条路径被踢回登录页（档案缺失、账号停用、查询报错），按钮都要能再点
      resetLoginBtn();
      document.querySelectorAll('.drawer-mask, .app-confirm-mask, #appConfirmMask').forEach(el => el.style.display = 'none');
      document.querySelectorAll('.drawer').forEach(el => el.style.right = '-820px');
    }
  } else if (mode === 'app') {
    if (loginPage) loginPage.style.display = 'none';
    if (mainApp) mainApp.style.display = 'flex';
  }
}

async function bootApp(){
  if(_isRecovering || _booting || _appBooted) return;
  _booting = true;
  switchDisplayMode('login');
  try {
    const { data: { user } } = await db.auth.getUser();
    if(!user){ _booting = false; return; }
    let { data: staff, error } = await db.from(S.staff).select('*').eq('user_id', user.id).maybeSingle();
    if (error || !staff) {
      // 第一次失败，尝试用邮箱查询，并独立捕获第二次的错误
      const fallbackRes = await db.from(S.staff).select('*').eq('email', user.email).maybeSingle();
      staff = fallbackRes.data;
      error = fallbackRes.error || error; // 优先第二次的错误，没有则保留第一次
    }
    if (error || !staff) {
      _booting = false;
      try{ await db.auth.signOut(); }catch(e){ console.warn('[退出登录] signOut 未成功，本地会话可能仍存在', e); }
      switchDisplayMode('login');
      const loginErrEl = document.getElementById('loginErr');
      if (loginErrEl) loginErrEl.textContent = error ? '员工档案校验异常：'+error.message : '未找到员工档案，请联系管理员';
      return;
    }

    // 账号被停用：直接踢回登录页并退出会话，不要放进系统里
    if (staff.is_active === false) {
      _booting = false;
      try { await db.auth.signOut(); } catch(e) { console.warn('[停用拦截] signOut 失败', e); }
      switchDisplayMode('login');
      const loginErrEl2 = document.getElementById('loginErr');
      if (loginErrEl2) loginErrEl2.textContent = '账号已停用，请联系管理员';
      return;
    }
    me = {
      id: staff.user_id, name: staff[S.sName], role: staff[S.sRole],
      email: staff[S.sEmail], phone: staff[S.sPhone] || '',
      avatar: staff[S.sAvatar] || '', msg_auto_clean_days: staff.msg_auto_clean_days || null
    };
       window._currentUser = me;
    switchDisplayMode('app');
    document.body.classList.remove('app-booting');
    _appBooted = true;
    _booting = false;
    // 上次是锁屏状态（刷新 / 关掉标签页又打开）：在渲染任何数据之前先把遮罩盖上，
    // 否则刷新一次就绕过锁屏直接看到全部客户和订单。
    if(_hasPersistLock()) showLockScreen();
    // 进来就装闲置锁屏监听，并把 chips 上的姓名补成真实姓名
    _installLockWatcher();
    _lastActiveAt = Date.now();
    _touchRecentName(me.email, me.name);
    updateBottomNavByRole();
    renderMe();
    switchPage('cockpit', document.querySelector('.nav-item.active'));
    toast(`欢迎回来，${me.name}！`, 'success');
    setTimeout(() => {
      Promise.all([
        loadMessages(), 
        loadStaffCache(), 
        loadCustTagMap()
      ]).catch(e => console.error("后台数据加载异常:", e));
      
      setTimeout(() => {
        autoCleanMyMessages();
        requestNotifyPermission();
        startNotifyEngine();
      }, 1000);

    }, 100);

  } catch(e) {
    console.error("启动异常:", e);
    _booting = false;
    switchDisplayMode('login');
  }
}

async function doLogout(force){
  // 从锁屏里点“退出登录”时传 force=true，不再二次确认
  if(!force){
    const ok = await appConfirm('退出后需要重新输入密码才能进入系统；这台设备上记住的账号会保留。', { title: '退出登录', okText: '退出', cancelText: '取消' });
    if(!ok) return;
  }
  await db.auth.signOut();
  stopNotifyEngine();
  me = null; _appBooted = false; _booting = false;
  const accEl = document.getElementById('loginEmail'); if(accEl) accEl.value = '';
  const pwdEl = document.getElementById('loginPwd'); if(pwdEl) pwdEl.value = '';
  setLoginErr('');
  switchDisplayMode('login');
  _hardReload();
}

function renderMe(){
  if (!me) return;
  const av = document.getElementById('avatarJ');
  if(av){
    if(me.avatar){ av.style.backgroundImage = 'url('+me.avatar+')'; av.textContent = ''; }
    else av.textContent = (me.name||'A').slice(0,1);
  }
  const userNameEl = document.getElementById('userName');
  if(userNameEl) userNameEl.textContent = me.name || '';
  const userPhoneEl = document.getElementById('userPhone');
  if(userPhoneEl) userPhoneEl.textContent = me.phone || '-';
  const tag = document.getElementById('roleTag');
  if(tag){
    tag.textContent = me.role;
    tag.className = 'role-tag ' + ({'超级管理员':'t-admin','店长':'t-manage','销售顾问':'t-sales','财务':'t-finance'}[me.role]||'t-sales');
  }
  const custPermTip = document.getElementById('custPermTip');
  const scriptPermTip = document.getElementById('scriptPermTip');
  if(isSales()){
    custPermTip?.classList.add('show');
    scriptPermTip?.classList.add('show');
  }else{
    custPermTip?.classList.remove('show');
    scriptPermTip?.classList.remove('show');
  }
  const todayEl = document.getElementById('todayDate');
  if(todayEl) todayEl.textContent = new Date().toLocaleDateString('zh-CN', { month:'long', day:'numeric', weekday:'long' });
}

/* ================== 提交防抖守卫 ================== */
(function installSubmitGuard(){
  const GUARD = [
    'saveCustomer','saveEditCustomer','deleteCustomer','doTransferCustOwner','saveVisitRecord','saveTempVisitRecord',
    'submitPointAdjust','saveNewScript','saveEditScript','deleteScript','toggleFav',
    'saveNewStaff','saveEditStaff','deleteStaff','saveReminder','submitProfileReminder','deleteReminder',
    'confirmTransferOrderStaff','updateOrderStatus','toggleReminder','startRestore','clearAllData',
    'confirmAssignSopTask','markSopCompleteAndCopy','markWarningDone','saveProfile','savePointsSettings',
    'saveMyMsgAutoClean','deleteOneMessage','clearMyMessages'
  ];
  GUARD.forEach(function(name){
    const orig = window[name];
    if(typeof orig !== 'function' || orig.__lockWrapped) return;
    const wrapped = function(){
      const args = arguments;
      if(!lockEnter(name)){ toast('操作处理中，请勿重复提交', 'warning'); return; }
      try{
        const r = orig.apply(this, args);
        if(r && typeof r.then === 'function'){ return r.finally(() => lockExit(name)); }
        lockExit(name); return r;
      }catch(e){ lockExit(name); throw e; }
    };
    wrapped.__lockWrapped = 1; window[name] = wrapped;
  });
})();

/* ================== 强制重置密码弹窗 ================== */
function showForceResetPasswordModal() {
  let mask = document.getElementById('forceResetPwdMask');
  if (mask) mask.remove();
  mask = document.createElement('div');
  mask.id = 'forceResetPwdMask';
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;';
  mask.innerHTML = `
    <div style="background:var(--white);border-radius:14px;width:100%;max-width:380px;box-shadow:0 12px 36px rgba(0,0,0,.22);padding:24px;">
      <h3 style="margin:0 0 16px;font-size:16px;color:var(--text);text-align:center;">🔐 设置新密码</h3>
      <div style="background:var(--warn-bg);color:var(--warn);padding:12px;border-radius:8px;margin-bottom:16px;font-size:12px;line-height:1.5;">您正在通过邮件重置密码，请设置一个至少 6 位的新密码。</div>
      <div class="fg"><label>输入新密码</label><input id="forceNewPwd" type="password" placeholder="至少 6 位" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font-size:13px;outline:none;margin-bottom:12px;"></div>
      <div class="fg"><label>确认新密码</label><input id="forceNewPwd2" type="password" placeholder="再次输入" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font-size:13px;outline:none;margin-bottom:16px;"></div>
      <div style="display:flex;gap:10px;">
        <button id="btnCancelForceReset" style="flex:1;padding:12px;border-radius:8px;border:1px solid var(--line);background:var(--white);color:var(--text-2);font-size:14px;cursor:pointer;">返回登录</button>
        <button id="btnForceResetPwd" style="flex:2;padding:12px;border-radius:8px;border:none;background:var(--warn);color:var(--white);font-size:14px;font-weight:600;cursor:pointer;">确认修改</button>
      </div>
    </div>
  `;
  document.body.appendChild(mask);
  document.getElementById('btnCancelForceReset').onclick = async () => {
    mask.remove(); _isRecovering = false; await db.auth.signOut(); _hardReload(window.location.pathname);
  };
  document.getElementById('btnForceResetPwd').onclick = async () => {
    const pwd = document.getElementById('forceNewPwd').value;
    const pwd2 = document.getElementById('forceNewPwd2').value;
    const btn = document.getElementById('btnForceResetPwd');
    if (!pwd || pwd.length < 6) { toast('新密码至少6位', 'error'); return; }
    if (pwd !== pwd2) { toast('两次密码不一致', 'error'); return; }
    btn.disabled = true; btn.textContent = '提交中...';
    const { error } = await db.auth.updateUser({ password: pwd });
    if (error) {
      btn.disabled = false; btn.textContent = '确认修改';
      toast(error.message.includes('different from the old password') ? '修改失败：新密码不能与你之前的旧密码相同' : '修改失败：' + error.message, 'error');
      return;
    }
    mask.remove(); _isRecovering = false; toast('✅ 密码修改成功，请重新登录', 'success');
    await db.auth.signOut(); setTimeout(() => { _hardReload(window.location.pathname); }, 500);
  };
}

/* ================== 引擎点火（唯一一份） ================== */
document.addEventListener('DOMContentLoaded', () => {
  restoreRememberedAccount();
  document.body.classList.remove('app-booting');
  document.querySelectorAll('.drawer').forEach(el => el.style.display = 'none');
  document.querySelectorAll('.drawer-mask').forEach(el => el.style.display = 'none');

  let _authUnsub = null;
  _authUnsub = db.auth.onAuthStateChange((event, session) => {
    const hash = window.location.hash;
    const isRecoveryUrl = hash.includes('type=recovery') && hash.includes('access_token');
    // 以 PASSWORD_RECOVERY 事件为准：detectSessionInUrl=true 时，Supabase 会在回调前
    // 先消费并清空 URL hash，此时 isRecoveryUrl 已是 false。旧代码 `if(!isRecoveryUrl) return;`
    // 会把真正的重置事件挡掉，用户点开重置链接直接进了系统、没有强制改密。
    // 只有事件确实发生（或 hash 仍带 recovery 标记的兜底）才弹改密框。
    if (event === 'PASSWORD_RECOVERY' || isRecoveryUrl) {
      _isRecovering = true;
      window.history.replaceState(null, null, window.location.pathname);
      setTimeout(() => showForceResetPasswordModal(), 300);
      return;
    }
    if (session && !_appBooted && !_booting && !_isRecovering) bootApp();
  });

  db.auth.getSession().then(({data}) => {
    if (data.session && !_appBooted && !_isRecovering) {
      // 兜底：hash 已被清理但 PASSWORD_RECOVERY 事件可能晚于 getSession 到达，
      // 延迟一拍再判断，避免重置流程中先把系统整个启动起来。
      setTimeout(() => { if (!_appBooted && !_isRecovering) bootApp(); }, 400);
    }
  });
});