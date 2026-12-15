// ==========================================
// app-ui.js - 2、界面控制与路由（抽屉、弹窗、左侧导航路由切换）
// ==========================================
// ==== 1. 通用抽屉打开/关闭 ====
function openDrawer(mask, drawer){
  const m = document.getElementById(mask);
  const el = document.getElementById(drawer);
  if(!m || !el) return;
  m.style.display = 'block';
  el.style.display = 'flex'; void el.offsetWidth; el.style.right = '0';
}
function closeDrawer(mask, drawer){
  const m = document.getElementById(mask);
  const el = document.getElementById(drawer);
  if(!m || !el) return;
  m.style.display = 'none';
  el.style.right = '-820px';
  setTimeout(() => { if(el.style.right === '-820px') el.style.display = 'none'; }, 360);
}
// ==== 2. 中间弹窗（Modal）打开/关闭 ====
function openModal(title, html){
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = html;
  document.getElementById('modalMask').style.display = 'block';
  const el = document.getElementById('modalDrawer');
  el.style.display = 'flex'; void el.offsetWidth; el.style.right = '0';
}
function closeModal(){
  document.getElementById('modalMask').style.display = 'none';
  const el = document.getElementById('modalDrawer');
  el.style.right = '-820px';
  setTimeout(() => { if(el.style.right === '-820px') el.style.display = 'none'; }, 360);
}
// ==== 3. 侧边栏及更多面板 ====
function toggleSidebar(){
  const sidebar = document.getElementById('sidebar');
  if(!sidebar) return;
  sidebar.classList.toggle('collapsed');
  const btn = document.getElementById('toggleSidebarBtn');
  if(btn) btn.title = sidebar.classList.contains('collapsed') ? '展开侧边栏' : '折叠侧边栏';
}

function openMoreSheet(){
  const mask = document.getElementById('moreSheetMask');
  const sheet = document.getElementById('moreSheet');
  if(mask) mask.style.display = 'block';
  if(sheet) sheet.classList.add('open');
}

function closeMoreSheet(){
  const mask = document.getElementById('moreSheetMask');
  const sheet = document.getElementById('moreSheet');
  if(mask) mask.style.display = 'none';
  if(sheet) sheet.classList.remove('open');
}

// ==== 4. 页面路由切换 ====
function switchPage(key, el){
  if (isFinance() && !['cockpit', 'bi', 'remind'].includes(key)) {
    toast('财务身份仅可查看报表与个人资料', 'warning');
    return;
  }
  closeDrawer('profileMask','profileDrawer');
  closeDrawer('editProfileMask','editProfileDrawer');
  closeModal();
  closeMoreSheet(); // 新增：关闭手机端的“更多”菜单

  // 图表库（205KB）不再随首屏加载，切到驾驶舱/BI 时提前开始下载，等数据回来时基本已就绪
  if ((key === 'cockpit' || key === 'bi') && typeof ensureChartLib === 'function') ensureChartLib();
  
  // 高亮侧边栏 & 底部导航
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const sidebarItem = document.querySelector('.nav-item[onclick*="\''+key+'\'"]');
  if(sidebarItem) sidebarItem.classList.add('active');
  
  document.querySelectorAll('.bottom-nav-item').forEach(n => n.classList.remove('active'));
  const bottomItem = document.querySelector('.bottom-nav-item[onclick*="\''+key+'\'"]');
  if(bottomItem) bottomItem.classList.add('active');
  
  document.querySelectorAll('.page-content').forEach(p => p.classList.remove('active'));
  const page = document.getElementById('page-'+key);
  if(page) page.classList.add('active');
  
  destroyChartsOutside(key);
  
  const titleMap = { cockpit:'智能驾驶舱', bi:'BI 智能分析', customers:'会员深度运营', orders:'订单管理', recycle:'旧料回收', aftersales:'售后管理', scripts:'话术库', staff:'员工管理', remind:'我的待办', calendar:'营销日历', pool:'客户公海池' };
  const titleEl = document.getElementById('pageTitle');
  if(titleEl) titleEl.textContent = titleMap[key] || '';
  
  if(key === 'cockpit') loadCockpit();
  if(key === 'bi') loadBI();
  if(key === 'customers') loadCustomers();
  if(key === 'orders'){ loadStaffCache(); loadOrders(); getReferredByOptions(); }
  if(key === 'recycle'){ loadStaffCache(); loadRecycleOrders(); }
  if(key === 'scripts') loadScripts();
  if(key === 'staff' && isAdmin()) loadStaff();
  if(key === 'remind') loadReminders();
  if(key === 'calendar') loadCalendar(); 
  if(key === 'pool') { _poolPage = 1; loadPool(); }
}
function updateBottomNavByRole(){
  if(!me) return;
  
  const isAdminUser = isAdmin();
  const isFinanceUser = isFinance();

  // 1. 最精准的按 ID 隐藏（彻底消灭销售看得到的可能）
  const staffTop = document.getElementById('staffNav');
  if (staffTop) staffTop.style.display = isAdminUser ? 'flex' : 'none';
  
  const staffSheet = document.getElementById('sheetStaff');
  if (staffSheet) staffSheet.style.display = isAdminUser ? 'flex' : 'none';
  
  const sysTop = document.getElementById('navSystemSettings'); // 如果你有系统设置的ID
  if (sysTop) sysTop.style.display = isAdminUser ? 'flex' : 'none';
  
  const sysSheet = document.getElementById('sheetSettings'); // 如果你有系统设置的ID
  if (sysSheet) sysSheet.style.display = isAdminUser ? 'flex' : 'none';

  const broadcastPanel = document.getElementById('broadcastPanel');
  if (broadcastPanel) broadcastPanel.style.display = isAdminUser ? 'block' : 'none';

  // 2. 财务角色拦截（兼容带 this 参数的写法）
  if (isFinanceUser) {
    const financeAllowed = ['cockpit', 'bi', 'remind'];
    document.querySelectorAll('.nav-item, .bottom-nav-item, .sheet-item').forEach(item => {
      const onclickStr = item.getAttribute('onclick') || '';
      if (onclickStr.includes('switchPage')) {
        // 只要包含允许的页面之一，就显示，否则隐藏
        const isAllowed = financeAllowed.some(k => onclickStr.includes(`'${k}'`) || onclickStr.includes(`"${k}"`));
        if (!isAllowed) {
          item.style.display = 'none';
        }
      }
    });
  } else {
    // 3. 如果不是财务（销售、店长），恢复所有普通菜单的显示
    document.querySelectorAll('.nav-item, .bottom-nav-item, .sheet-item').forEach(item => {
      const onclickStr = item.getAttribute('onclick') || '';
      if (onclickStr.includes('switchPage')) {
        // 如果是销售，员工和设置依然不显示
        if (!isAdminUser && (onclickStr.includes('staff') || onclickStr.includes('settings'))) {
          item.style.display = 'none';
        } else {
          item.style.display = ''; // 恢复默认
        }
      }
    });
  }

  // 渲染导出按钮
  renderExportCustBtn(); renderExportScriptsBtn(); 
  if (typeof renderImportCustBtn === 'function') {renderImportCustBtn();}
  if (typeof renderExportBIBtn === 'function') {renderExportBIBtn();}
}