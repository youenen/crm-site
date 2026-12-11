// ==========================================
// app-boot.js - 8. 登录鉴权与系统启动引擎(登录、忘记密码、Auth 监听、系统启动点火)
// ==========================================
const REMEMBER_ACCOUNT_KEY = 'crm_remember_account';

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
  const btn = document.querySelector('button[type="submit"]');

  const email = emailEl ? emailEl.value.trim() : '';
  const pwd = pwdEl ? pwdEl.value.trim() : '';

  if (!email || !pwd) {
    toast('请输入邮箱和密码', 'warning');
    return;
  }

  if (!btn) return;
  const origText = btn.innerHTML;
  
  // UI 反馈
  btn.disabled = true;
  btn.innerHTML = '正在登录...';

  // 10 秒超时保护
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => reject(new Error('登录请求超时，请检查网络或切换 WiFi/4G 重试')), 10000);
  });

  try {
    // 发起 Supabase 登录请求
    const loginPromise = db.auth.signInWithPassword({ email, password: pwd });
    const { data, error } = await Promise.race([loginPromise, timeoutPromise]);

    if (error) {
      let msg = error.message;
      if (msg.includes('Invalid login credentials')) msg = '账号或密码错误';
      if (msg.includes('Email not confirmed')) msg = '邮箱未验证，请联系管理员';
      throw new Error(msg);
    }

        // 登录成功
    // 记住账号：勾了就存邮箱，没勾就清掉（只存邮箱，密码永远不落地）
    try {
      const box = document.getElementById('rememberMe');
      if (box && box.checked) localStorage.setItem(REMEMBER_ACCOUNT_KEY, email);
      else localStorage.removeItem(REMEMBER_ACCOUNT_KEY);
    } catch (e) { console.warn('[登录页] 记住账号写入失败', e); }

    toast('登录成功，正在进入系统...', 'success');
    
    document.getElementById('loginPage').style.display = 'none';
    const mainAppEl = document.getElementById('mainApp');
    if (mainAppEl) mainAppEl.style.display = 'block';
    
    setTimeout(() => {
      if (typeof bootApp === 'function') {
        bootApp();
      } else {
        window.location.reload(); // 兜底方案，万一找不到 bootApp
      }
    }, 100);

  } catch (err) {
    toast(err.message || '登录失败，请重试', 'error');
    btn.disabled = false;
    btn.innerHTML = origText;
  }
}

function restoreRememberedAccount(){
  try{
    const saved = localStorage.getItem(REMEMBER_ACCOUNT_KEY);
    if(saved){
      const acc = document.getElementById('loginEmail');
      if(acc && !acc.value) acc.value = saved;
      const box = document.getElementById('rememberMe');
      if(box) box.checked = true;
    }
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

async function doLogout(){
  await db.auth.signOut();
  stopNotifyEngine();
  me = null; _appBooted = false; _booting = false;
  document.getElementById('loginEmail').value = '';
  document.getElementById('loginPwd').value = '';
  document.getElementById('loginErr').textContent = '';
  switchDisplayMode('login');
  window.location.reload();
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
    mask.remove(); _isRecovering = false; await db.auth.signOut(); window.location.replace(window.location.pathname);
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
    await db.auth.signOut(); setTimeout(() => { window.location.replace(window.location.pathname); }, 500);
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
    if (event === 'PASSWORD_RECOVERY' || isRecoveryUrl) {
      if (!isRecoveryUrl) return;
      _isRecovering = true;
      window.history.replaceState(null, null, window.location.pathname);
      setTimeout(() => showForceResetPasswordModal(), 300);
      return;
    }
    if (session && !_appBooted && !_booting) bootApp();
  });

  db.auth.getSession().then(({data}) => { if (data.session && !_appBooted) bootApp(); });
});