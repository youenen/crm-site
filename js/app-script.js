// ==========================================
// app-script.js - 话术库
// 分类/收藏/增删改、导入导出、AI 批量生成
// 2026-12-16 由 app-order.js 机械拆分：代码原样搬运，未改逻辑。
// ==========================================

/* ================== 2. 话术库 ================== */
const SCRIPT_TAGS_FIELD = 'tags';
const SCRIPT_CATS = ['到店接待·初访', '首购转化·逼单跟进', '品类专项', '售后维护·复购跟进', '转介绍专项', '沉睡召回·流失激活', '节日营销', '生日祝福', '纪念日关怀', '客诉处理'];
let _scriptFavs = JSON.parse(localStorage.getItem('scriptFavs') || '[]');
let _scriptCurCat = '';

/* SOP 话术变量（2026-12-16）：SOP 引擎会把 {{变量}} 按每位客户填好再推给销售。
   不带变量的整段死文案会被引擎判为群发稿跳过，改用系统内置句式。 */
const SOP_VARS = [
  ['{{称谓}}', '熟人称呼，如「李姐」'],
  ['{{姓名}}', '客户姓名'],
  ['{{上次购买}}', '上次买的主商品，如「古法手链」'],
  ['{{days}}', '距上次成交天数'],
  ['{{积分}}', '当前积分'],
  ['{{节日}}', '节日名（只在节日类任务里有）'],
];

function sopVarHintHtml() {
  return `<div style="background:var(--brand-bg);border-radius:8px;padding:10px 12px;margin-top:8px;font-size:11px;color:var(--text-6);line-height:1.7;">
    <b style="color:var(--brand);">⚡ 插变量，SOP 才会按客户改人称</b><br>
    含变量的模板会由 SOP 引擎按每位客户填好后推给销售；<b>整段不带变量的话术会被当成群发稿跳过</b>，改用系统内置句式。<br>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
      ${SOP_VARS.map(([v, d]) => `<button type="button" title="${d}" onclick="insertScriptVar('${v}')" style="padding:2px 8px;border:1px solid var(--line-3);border-radius:10px;background:var(--white);color:var(--brand);font-size:11px;cursor:pointer;">${v}</button>`).join('')}
    </div>
    <div style="margin-top:6px;color:var(--text-5);">例：{{称谓}}，您上次挑的那{{上次购买}}戴着还顺手吗？新到一批同风格的，我先给您留一眼。</div>
  </div>`;
}

// 点变量按钮 → 插到光标处（不覆盖已输入内容）
function insertScriptVar(v) {
  const el = document.getElementById('esContent');
  if (!el) return;
  const s = el.selectionStart == null ? el.value.length : el.selectionStart;
  const e = el.selectionEnd == null ? el.value.length : el.selectionEnd;
  el.value = el.value.slice(0, s) + v + el.value.slice(e);
  el.focus();
  el.selectionStart = el.selectionEnd = s + v.length;
}

async function loadScripts() {
  const kw = (document.getElementById('scriptSearch')?.value || '').trim();
  const curCat = _scriptCurCat;
  const { data, error } = await db.from(S.script).select('*').order(S.kCreated, { ascending: false });
  
  if (error) { toast('加载失败：' + error.message, 'error'); return; }
  
  _scriptAllRows = data || [];
  renderScriptCatNav(curCat);
  
  _scriptRows = _scriptAllRows.filter(r => {
    if (curCat === '__fav__') {
      if (!_scriptFavs.includes(String(r.id))) return false;
    } else if (curCat === '__other__') {
      if (SCRIPT_CATS.includes(r[S.kCat] || '')) return false;
    } else if (curCat && (r[S.kCat] || '') !== curCat) return false;
    
    if (kw && !((r[S.kTitle] || '').includes(kw) || (r[S.kContent] || '').includes(kw))) return false;
    return true;
  });
  renderScripts();
}

function renderScriptCatNav(curCat) {
  const nav = document.getElementById('scriptCatNav'); if (!nav) return;
  const counts = {};
  _scriptAllRows.forEach(r => {
    const c = r[S.kCat] || '其他';
    counts[c] = (counts[c] || 0) + 1;
  });
  const favCount = _scriptAllRows.filter(r => _scriptFavs.includes(String(r.id))).length;
  
  let h = `<div class="script-cat-item ${!curCat?'active':''}" onclick="selectScriptCat('')"><span>全部</span><span class="cnt">${_scriptAllRows.length}</span></div>`;
  h += `<div class="script-cat-item ${curCat==='__fav__'?'active':''}" onclick="selectScriptCat('__fav__')"><span>⭐ 我的收藏</span><span class="cnt">${favCount}</span></div>`;
  SCRIPT_CATS.forEach(c => {
    const n = counts[c] || 0;
    h += `<div class="script-cat-item ${curCat===c?'active':''}" onclick="selectScriptCat('${c}')"><span>${c}</span><span class="cnt">${n}</span></div>`;
  });
  const otherCats = Object.keys(counts).filter(c => !SCRIPT_CATS.includes(c));
  const otherN = otherCats.reduce((a, c) => a + counts[c], 0);
  h += `<div class="script-cat-item ${curCat==='__other__'?'active':''}" onclick="selectScriptCat('__other__')"><span>📁 其他</span><span class="cnt">${otherN}</span></div>`;
  nav.innerHTML = h;
}

function selectScriptCat(cat) { _scriptCurCat = cat; loadScripts(); }

function toggleFav(id) {
  id = String(id);
  const i = _scriptFavs.indexOf(id);
  if (i >= 0) _scriptFavs.splice(i, 1);
  else _scriptFavs.push(id);
  localStorage.setItem('scriptFavs', JSON.stringify(_scriptFavs));
  loadScripts();
}

function renderScripts() {
  const box = document.getElementById('scriptList'); if (!box) return;
  if (!_scriptRows.length) {
    box.innerHTML = '<div class="empty-state"><div class="empty-icon">📝</div><div class="empty-text">暂无话术</div></div>';
    return;
  }
  
  box.innerHTML = _scriptRows.map(r => {
    const canEdit = isSuperAdmin() || isManager() || (me?.id === r[S.kCreator] && daysSince(r[S.kCreated]) <= 2);
    const canDelete = isSuperAdmin();
    const cat = esc(r[S.kCat] || '其他');
    const faved = _scriptFavs.includes(String(r.id));
    const tags = (r[SCRIPT_TAGS_FIELD] || '').split(/[,，]/).filter(Boolean).map(t => `<span class="tag tag-source">${esc(t)}</span>`).join('');
    
    return `
      <div class="script-card cat-${cat}" style="position:relative;">
        <button class="script-fav-btn ${faved?'faved':''}" onclick="toggleFav('${r.id}')" title="收藏/取消收藏">${faved?'★':'☆'}</button>
        <div class="script-card-head">
          <span class="script-card-title">${esc(r[S.kTitle])}</span>
          <span class="script-card-cat">${cat}</span>
        </div>
        <div class="script-card-content">${esc(r[S.kContent]||'')}</div>
        ${tags ? `<div class="script-card-tags">${tags}</div>` : ''}
        <div class="script-card-actions">
          <button class="link-btn blue" onclick="copyScript('${r.id}')">复制</button>
          <button class="link-btn blue" ${canEdit?'':'disabled'} onclick="openEditScript('${r.id}')">编辑</button>
          <button class="link-btn danger" ${canDelete?'':'disabled'} onclick="deleteScript('${r.id}')">删除</button>
        </div>
      </div>`;
  }).join('');
}

async function copyScript(id) {
  const s = _scriptRows.find(r => String(r.id) === String(id)); if (!s) return;
  const ok = await copyText(s[S.kContent] || '');
  if (ok) toast('已复制'); else toast('复制失败，请手动复制', 'error');
}

function openAddScript() {
  openModal('新增话术', `
    <div class="fg"><label>话术标题 *</label><input id="esTitle"></div>
    <div class="fg-row">
      <div class="fg">
        <label>业务分类 *</label>
        <select id="esCategory">${SCRIPT_CATS.map(c => `<option>${c}</option>`).join('')}</select>
      </div>
      <div class="fg">
        <label>适用生命周期（选填）</label>
        <select id="esLifecycleTarget">${lifecycleOptionsHtml()}</select>
      </div>
    </div>
    <div class="fg"><label>话术内容 *</label><textarea id="esContent" rows="6"></textarea>${sopVarHintHtml()}</div>
    <div class="fg"><label>适用标签</label><input id="esTags"></div>
    <button class="btn-primary" style="width:100%;padding:12px;font-size:14px" onclick="saveNewScript()">保存话术</button>
  `);
}

async function saveNewScript() {
  const titleEl = document.getElementById('esTitle');
  const contentEl = document.getElementById('esContent');
  if (!titleEl || !contentEl) return;
  
  const title = titleEl.value.trim();
  const content = contentEl.value.trim();
  const catValue = document.getElementById('esCategory')?.value;
  const lifecycleVal = document.getElementById('esLifecycleTarget')?.value;
  
  if (!title || !content) { toast('标题和内容不能为空', 'error'); return; }
  
  const { error } = await db.from(S.script).insert([{
    [S.kTitle]: title,
    [S.kCat]: catValue,
    [S.kTags]: lifecycleVal || null,
    [S.kContent]: content,
    [SCRIPT_TAGS_FIELD]: document.getElementById('esTags')?.value.trim() || '',
    [S.kCreator]: me.id
  }]);
  
  if (error) { toast('保存失败：' + error.message, 'error'); return; }
  closeModal(); toast('话术已保存'); loadScripts();
}

function openEditScript(id) {
  const s = _scriptRows.find(r => String(r.id) === String(id)); if (!s) return;
  const canEdit = isSuperAdmin() || isManager() || (me?.id === s[S.kCreator] && daysSince(s[S.kCreated]) <= 2);
  if (!canEdit) { toast('无权限修改该话术', 'error'); return; }
  
  const curLc = s[S.kTags] || '';
  const lcOpts = [
    { v: '', t: '通用（所有生命周期可用）' },
    { v: '潜客期,新客期', t: '潜客/新客期' },
    { v: '成长期', t: '成长期' },
    { v: '成熟期', t: '成熟期' },
    { v: '衰退期,流失期', t: '衰退/流失期' }
  ].map(o => `<option value="${o.v}" ${curLc === o.v ? 'selected' : ''}>${o.t}</option>`).join('');
  
  openModal('编辑话术', `
    <div class="fg"><label>话术标题 *</label><input id="esTitle" value="${esc(s[S.kTitle])}"></div>
    <div class="fg-row">
      <div class="fg"><label>业务分类 *</label><select id="esCategory">${SCRIPT_CATS.map(c => `<option ${s[S.kCat]===c?'selected':''}>${c}</option>`).join('')}</select></div>
      <div class="fg"><label>适用生命周期（选填）</label><select id="esLifecycleTarget">${lcOpts}</select></div>
    </div>
    <div class="fg"><label>话术内容 *</label><textarea id="esContent" rows="6">${esc(s[S.kContent])}</textarea>${sopVarHintHtml()}</div>
    <div class="fg"><label>适用标签</label><input id="esTags" value="${esc(s[SCRIPT_TAGS_FIELD]||'')}"></div>
    <button class="btn-primary" style="width:100%;padding:12px;font-size:14px" onclick="saveEditScript('${id}')">保存修改</button>
  `);
}

async function saveEditScript(id) {
  const s = _scriptRows.find(r => String(r.id) === String(id)); if (!s) return;
  const canEdit = isSuperAdmin() || isManager() || (me?.id === s[S.kCreator] && daysSince(s[S.kCreated]) <= 2);
  if (!canEdit) { toast('无权限修改该话术', 'error'); return; }
  
  const catValue = document.getElementById('esCategory')?.value;
  const lifecycleVal = document.getElementById('esLifecycleTarget')?.value;
  const title = document.getElementById('esTitle')?.value.trim();
  const content = document.getElementById('esContent')?.value.trim();
  if (!title || !content) { toast('标题和内容不能为空', 'error'); return; }
  
  const { error } = await db.from(S.script).update({
    [S.kTitle]: title,
    [S.kCat]: catValue,
    [S.kTags]: lifecycleVal || null,
    [S.kContent]: content,
    [SCRIPT_TAGS_FIELD]: document.getElementById('esTags')?.value.trim() || ''
  }).eq('id', id);
  
  if (error) { toast('修改失败：' + error.message, 'error'); return; }
  closeModal(); toast('已保存'); loadScripts();
}

async function deleteScript(id) {
  const s = _scriptRows.find(r => String(r.id) === String(id)); if (!s) return;
  if (!isSuperAdmin()) { toast('无权限删除该话术', 'error'); return; }
  const ok = await appConfirm('确认删除话术「' + s[S.kTitle] + '」？', { title: '删除话术', okText: '删除' });
  if (!ok) return;
  const { error } = await db.from(S.script).delete().eq('id', id);
  if (error) { toast('删除失败：' + error.message, 'error'); return; }
  toast('已删除'); loadScripts();
}

let exportingScript = false;
async function exportScripts() {
  if (exportingScript) { toast("导出任务正在处理中，请不要重复点击", "warning"); return; }
  if (!isSuperAdmin()) { toast('权限不足', 'error'); return; }

  toast('正在生成数据，请稍候...', 'warning');
  exportingScript = true;
  try {
    const session = await db.auth.getSession(); const token = session.data.session?.access_token;
    const res = await fetch(`${window.__app.SUPABASE_URL}/functions/v1/app_api`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token, 'apikey': window.__app.SUPABASE_ANON_KEY },
      body: JSON.stringify({ module: "scripts", action: "export" })
    });
    const data = await res.json();
    if (!res.ok || !data?.success) { toast(data?.error || data?.message || "话术导出失败", "error"); return; }
    
    const blob = new Blob([data.csvContent], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = data.filename;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast("话术导出成功", "success");
  } catch (e) { toast("导出调用异常：" + e.message, "error"); } finally { exportingScript = false; }
}

function renderExportScriptsBtn() { renderSuperAdminBtn('exportScriptBtn', '导出话术', 'exportScripts()'); }

function importScripts(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async (ev) => {
    const text = ev.target?.result; if (!text) return;
    const lines = String(text).split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) { toast('CSV内容为空', 'error'); return; }
    
    const _h = (parseCsvLine(lines[0]) || []).map(x => String(x || '').replace(/^\uFEFF/, '').trim());
    const _idx = {};
    const _ALIAS = { title: ['标题', '话术标题'], cat: ['分类', '类别'], content: ['内容', '话术内容'], tags: ['标签'] };
    Object.keys(_ALIAS).forEach(k => _ALIAS[k].forEach(a => { const p = _h.indexOf(a); if (p >= 0 && _idx[k] === undefined) _idx[k] = p; }));
    if (_idx.title === undefined || _idx.content === undefined) { _idx.title = 0; _idx.cat = 1; _idx.content = 2; _idx.tags = 3; }
    
    const cell = (cols, k, d) => { const i = _idx[k]; return (i === undefined || cols[i] === undefined || String(cols[i]).trim() === '') ? (d === undefined ? '' : d) : String(cols[i]).trim(); };
    const items = [];
    
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]); if (!cols || cols.length < 2) continue;
      const content = cell(cols, 'content', ''); if (!content) continue;
      items.push({
        [S.kTitle]: cell(cols, 'title', '未命名'), [S.kCat]: cell(cols, 'cat', ''),
        [S.kContent]: content, [SCRIPT_TAGS_FIELD]: cell(cols, 'tags', ''), [S.kCreator]: me.id
      });
    }
    
    if (!items.length) { toast('未解析到有效话术', 'error'); return; }
    const ok = await appConfirm(`确认导入 ${items.length} 条话术？`, { title: '导入话术', okText: '导入' });
    if (!ok) return;
    
    let done = 0;
    for (let i = 0; i < items.length; i += 200) {
      const batch = items.slice(i, i + 200);
      const { error } = await db.from(S.script).insert(batch);
      if (error) { toast('导入中断：已成功 ' + done + ' 条，异常：' + error.message, 'error'); break; }
      done += batch.length;
    }
    if (done) toast(done === items.length ? '导入成功' : ('已导入 ' + done + '/' + items.length + ' 条'), 'success');
    loadScripts();
  };
  reader.readAsText(file, 'UTF-8');
}

/* ================== 3. AI 批量生成话术 ================== */
function openAIBatchGenerate() {
  openFormDrawer({
    title: '✨ AI 批量生成话术', submitText: '开始生成并入库', accent: '#9334e6',
    onConfirm: async () => {
      const category = document.getElementById('aiBatchCat')?.value;
      const count = parseInt(document.getElementById('aiBatchCount')?.value) || 3;
      const lifecycleTarget = document.getElementById('aiBatchLifecycle')?.value;
      const activeTags = Array.from(document.querySelectorAll('#aiTagContainer .active')).map(el => el.textContent);
      const manualReq = document.getElementById('aiBatchReq')?.value.trim();
      const finalReq = [...activeTags, manualReq, lifecycleTarget ? `针对${lifecycleTarget}客户` : ''].filter(Boolean).join('、');
      
      if (!finalReq) { toast('请至少选择一个场景标签或输入要求', 'warning'); return; }
      
      const btn = document.querySelector('.btn-primary');
      if (btn) { btn.disabled = true; btn.textContent = 'AI 正在奋笔疾书...'; }
      
      try {
        const data = await callEdgeFn('ai_script_generator', { mode: 'batch_generate', category, count, requirement: finalReq });
        const scripts = data.scripts;
        if (!scripts || !scripts.length) throw new Error('未生成有效话术');
        
        const insertData = scripts.map(s => ({
          [S.kTitle]: s.title,
          [S.kCat]: category,
          [S.kContent]: s.content,
          [SCRIPT_TAGS_FIELD]: 'AI生成',
          [S.kTags]: lifecycleTarget || null,
          [S.kCreator]: me.id
        }));
        
        const { error } = await db.from(S.script).insert(insertData);
        if (error) throw error;
        
        closeFormDrawer(); toast(`✅ 成功生成并入库 ${scripts.length} 条话术！`, 'success'); loadScripts();
      } catch (e) { toast('生成失败：' + e.message, 'error'); } 
      finally { if (btn) { btn.disabled = false; btn.textContent = '开始生成并入库'; } }
    },
    body: `
      <div style="background:#f3e8fd;color:var(--purple);padding:12px;border-radius:8px;margin-bottom:16px;font-size:13px;">💡 选好分类和场景，AI 将自动创作针对性话术并直接入库。</div>
      <div class="fg-row">
        <div class="fg"><label>话术分类</label><select id="aiBatchCat" onchange="updateAiTags(this.value)">${SCRIPT_CATS.map(c => `<option value="${c}">${c}</option>`).join('')}</select></div>
        <div class="fg"><label>适用生命周期（选填）</label>
          <select id="aiBatchLifecycle">${lifecycleOptionsHtml()}</select>
        </div>
      </div>
      <div class="fg"><label>生成数量</label><input id="aiBatchCount" type="number" min="1" max="5" value="3"></div>
      <div class="fg"><label>核心场景 / 客户痛点（点选）</label><div id="aiTagContainer" style="background:#f9fafb;border:1px dashed #d1d5db;border-radius:8px;padding:8px;min-height:40px;"></div></div>
      <div class="fg"><label>补充个性要求（选填）</label><textarea id="aiBatchReq" rows="2" placeholder="如：字数控制在50字以内 / 必须包含店铺地址..."></textarea></div>
    `
  });
  setTimeout(() => { const el = document.getElementById('aiBatchCat'); if (el) updateAiTags(el.value); }, 50);
}

function updateAiTags(category) {
  const TAG_DICT = {
    '到店接待·初访': ['随意看看', '寻找特定款式', '想了解预算', '给伴侣惊喜', '只试戴不买'],
    '首购转化·逼单跟进': ['犹豫不决', '嫌贵嫌打折少', '想对比别家', '需要家人同意', '想要赠品'],
    '售后维护·复购跟进': ['售后保养提醒', '换款咨询', '询问佩戴反馈', '周年纪念', '推荐新款'],
    '沉睡召回·流失激活': ['很久没来', '节日问候', '会员权益提醒', '大促活动邀约', '专属VIP礼遇'],
    '转介绍专项': ['感谢推荐', '老带新奖励', '朋友圈转发', '闺蜜同行礼', '亲友特惠'],
    '生日祝福': ['提前3天预热', '当天发送', '生日礼遇', '到店惊喜', 'VIP生日宴'],
    '纪念日关怀': ['求婚纪念', '结婚纪念', '相识纪念', '到店领取礼物', '定制刻字'],
    '节日营销': ['情人节', '七夕', '国庆', '元旦', '春节', '母亲节'],
    '品类专项': ['古法金', '钻戒定制', '翡翠玉石', '婚嫁五金', '彩宝'],
    '客诉处理': ['质量问题', '尺寸不合适', '退货换货', '安抚情绪', '解释售后政策'],
    '其他': ['日常问候', '天气关怀', '闲聊寒暄']
  };
  const tags = TAG_DICT[category] || TAG_DICT['其他'];
  const container = document.getElementById('aiTagContainer'); if (!container) return;
  container.innerHTML = tags.map(t => `<span onclick="this.classList.toggle('active'); this.style.background=this.classList.contains('active')?'#e8f0fe':'#fff'; this.style.color=this.classList.contains('active')?'#1a73e8':'#555'; this.style.borderColor=this.classList.contains('active')?'#1a73e8':'#e0e0e0';" style="display:inline-block;padding:4px 10px;margin:4px;border:1px solid var(--line);border-radius:14px;font-size:12px;cursor:pointer;transition:all .2s;background:var(--white);color:var(--text-9);">${t}</span>`).join('');
}
