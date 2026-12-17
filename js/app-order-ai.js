// ==========================================
// app-order-ai.js - 单客 AI 话术
// 目的选择、情报组装、三版话术、战术板与复制
// 2026-12-16 由 app-order.js 机械拆分：代码原样搬运，未改逻辑。
// ==========================================

/* ================== 4. AI 单个话术生成 ================== */
// 生成前先问一句「这次想达成什么」：同样是问候，邀约到店、售后保养、生日祝福、沉睡唤醒的分寸完全不同，
// 不问清楚，AI 只能写一篇哪儿都能用、哪儿都不痛不痒的群发文案。
const AI_SCRIPT_PURPOSES = [
  { key: 'auto',     label: '🤖 自动判断', desc: '让 AI 按客户情况自己挑由头（没想法就选这个）' },
  { key: '到店邀约', label: '🏬 邀约到店', desc: '有新品/活动，请她来店里试试看看' },
  { key: '售后保养', label: '🧽 售后保养', desc: '清洗、编绳、改圈、翻新，最容易开口的由头' },
  { key: '生日问候', label: '🎂 生日节点', desc: '生日、纪念日、节日问候' },
  { key: '新品试探', label: '💎 新品试探', desc: '按她的偏好推一款，顺便探预算' },
  { key: '沉睡唤醒', label: '💤 沉睡唤醒', desc: '很久没动静，低压力破冰' }
];

function openAIScriptPurpose(custId, inputId){
  window._aiPurposeCtx = { custId, inputId };
  const last = (() => { try { return localStorage.getItem('ai_script_purpose') || 'auto'; } catch(e){ return 'auto'; } })();
  openModal('✨ AI 生成话术：这次想达成什么？', `
    <div style="font-size:13px;color:var(--text-6);line-height:1.6;margin-bottom:12px;">选一个目的，话术的分寸会更贴客户；没特别目的就选「自动判断」。</div>
    <div style="display:flex;flex-direction:column;gap:8px;">
      ${AI_SCRIPT_PURPOSES.map(p => `
        <button type="button" onclick="chooseAIScriptPurpose('${p.key}')" style="text-align:left;padding:12px 14px;border:1px solid ${last === p.key ? 'var(--brand)' : 'var(--line-3)'};border-radius:10px;background:${last === p.key ? 'var(--brand-bg)' : 'var(--white)'};cursor:pointer;">
          <div style="font-size:14px;font-weight:600;color:var(--text);">${p.label}</div>
          <div style="font-size:12px;color:var(--text-6);margin-top:2px;">${p.desc}</div>
        </button>`).join('')}
    </div>
    <div style="font-size:11px;color:#8a8f98;margin-top:10px;line-height:1.5;">会记住这次的选择，下次默认沿用。</div>
  `);
}

function chooseAIScriptPurpose(purpose){
  const ctx = window._aiPurposeCtx || {};
  try { localStorage.setItem('ai_script_purpose', purpose); } catch(e){}
  closeModal();
  generateAIScript(ctx.custId, ctx.inputId, purpose);
}

// 称呼：让代码先算好，别让模型猜「少清哥」还是「李先生」
function _aiSalutation(name, gender){
  const nm = String(name || '').replace(/\s+/g, '');
  if (!nm) return { friendly: '您', formal: '您' };
  const g = String(gender || '');
  const isF = g.includes('女'), isM = g.includes('男');
  const suffix = isF ? '姐' : (isM ? '哥' : '');
  // 三字名取后两字（李少清→少清哥），两字名取姓（张伟→张哥），更接近门店里真人的叫法
  const base = nm.length >= 3 ? nm.slice(1) : nm.slice(0, 1);
  const friendly = suffix ? base + suffix : nm;
  const formal = isF ? nm.slice(0, 1) + '女士' : (isM ? nm.slice(0, 1) + '先生' : nm);
  return { friendly, formal };
}

function _aiAgeBand(birthday){
  const y = parseInt(String(birthday || '').slice(0, 4), 10);
  if (!y || y < 1900) return '';
  const age = new Date().getFullYear() - y;
  if (age < 0 || age > 100) return '';
  if (age < 26) return '25岁以下';
  if (age < 35) return '26-34岁';
  if (age < 45) return '35-44岁';
  if (age < 56) return '45-55岁';
  return '56岁以上';
}

async function generateAIScript(custId, inputId, purpose = 'auto') {
  if (!custId) return;
  // 跨归属客户不会进 _customers（画像走 preset 渲染），原来这里直接 return，
  // 表现是点了「AI 生成话术」毫无反应。补一条 _profileCust 回落。
  let c = (window._customers || []).find(x => String(x.id) === String(custId));
  if (!c) {
    try { if (_profileCust && String(_profileCust.id) === String(custId)) c = _profileCust; } catch (e) {}
  }
  if (!c) { toast('未找到客户资料，无法生成话术', 'warning'); return; }
  
  const btn = document.getElementById('btnAIScript');
  const origText = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '✨ 思考中...'; }
  
  try {
    const tags = (_custTagMap[c.id] || []).map(t => t.name).join('、');
    // 画像缓存必须是「这个客户」的，否则会把上一个客户的跟进记录算进来
    const _sameProfile = (_profileCust && String(_profileCust.id) === String(custId));
    const _pv = _sameProfile ? (_profileVisits || []) : [];
    const _poi = _sameProfile ? (_profileOrderItems || []) : [];
    const _po = _sameProfile ? (_profileOrders || []) : [];
    const customRemark = c.remark || '无特殊备注';
    
    const todayObj = new Date();
    const todayStr = `${todayObj.getFullYear()}-${String(todayObj.getMonth() + 1).padStart(2, '0')}-${String(todayObj.getDate()).padStart(2, '0')}`;
    let birthdayContext = '无';
    let isBirthdaySoon = false;
    
    if (c.birthday) {
      const bMonth = parseInt(String(c.birthday).slice(5, 7), 10);
      const bDay = parseInt(String(c.birthday).slice(8, 10), 10);
      let bDateThisYear = new Date(todayObj.getFullYear(), bMonth - 1, bDay);
      if (bDateThisYear < todayObj && (todayObj - bDateThisYear) > 180 * 86400000) {
          bDateThisYear.setFullYear(todayObj.getFullYear() + 1);
      }
      const diffDays = Math.ceil((bDateThisYear - todayObj) / 86400000);
      
      if (diffDays >= 0 && diffDays <= 15) {
          isBirthdaySoon = true;
          birthdayContext = `客户生日是 ${bMonth}月${bDay}日，距今还有 ${diffDays} 天！请务必送上生日祝福！`;
      } else if (diffDays < 0 && diffDays >= -5) {
          isBirthdaySoon = true;
          birthdayContext = `客户生日是 ${bMonth}月${bDay}日，刚刚过去 ${Math.abs(diffDays)} 天，可以做个迟到的生日问候。`;
      } else {
          birthdayContext = `客户生日是 ${bMonth}月${bDay}日（目前不临近）。`;
      }
    }

    // ===== 最近互动：必须区分「到店」和「跟进」 =====
    // 以前只传 customers.last_visit（最后一次到店），客户明明是 12-15 微信跟进过，
    // 但没来店里，last_visit 还是几个月前 → AI 诊断就写「很久没联系」，销售看着当然不准。
    // 现在取「跟进记录」和「到店日期」里更晚的那个作为最近一次接触，并如实带上距今天数。
    const _dayStr = (v) => String(v || '').slice(0, 10);
    const _diffDays = (ds) => {
      if (!ds) return null;
      const t = new Date(ds + 'T00:00:00');
      if (isNaN(t.getTime())) return null;
      return Math.max(0, Math.round((Date.now() - t.getTime()) / 86400000));
    };

    let followDate = '', followType = '', followNote = '', followCount = 0;
    const _followList = [];
    _pv.forEach(x => {
      if (!x) return;
      followCount++;
      const dt = _dayStr(x.visit_date || x.created_at);
      if (!dt) return;
      if (!followDate || dt > followDate) {
        followDate = dt;
        followType = x.type || '跟进';
        followNote = String(x.content || x.demand || '').replace(/\s+/g, ' ').slice(0, 60);
      }
      _followList.push({
        date: dt,
        type: x.type || '跟进',
        days: _diffDays(dt),
        note: String(x.content || x.demand || x.next_plan || '').replace(/\s+/g, ' ').slice(0, 40)
      });
    });
    // 只留最近 3 条，新→旧
    const recentFollowUps = _followList
      .sort((a, b) => (a.date < b.date ? 1 : -1))
      .slice(0, 3);

    const visitDate = _dayStr(c[S.cLast]);
    const followDays = _diffDays(followDate);
    const visitDays = _diffDays(visitDate);

    let touchDate = followDate, touchKind = followType ? followType + '跟进' : '';
    if (visitDate && (!touchDate || visitDate > touchDate)) { touchDate = visitDate; touchKind = '到店'; }
    const touchDays = _diffDays(touchDate);
    const touchText = touchDate
      ? `${touchDate}（${touchKind || '互动'}，${touchDays === 0 ? '今天' : touchDays + ' 天前'}）`
      : '无任何互动记录';

    // ===== 成交历史：决定话术像不像"认识的人" =====
    const _orders = (_po || []).filter(o => o && o.status !== '已取消' && o.status !== 'cancelled');
    const _sortedOrders = _orders.slice().sort((a, b) => {
      const da = _dayStr(a.order_date || a.created_at), db2 = _dayStr(b.order_date || b.created_at);
      return da < db2 ? 1 : (da > db2 ? -1 : 0);
    });
    const lastOrder = _sortedOrders[0] || null;
    const lastOrderItems = lastOrder
      ? _poi.filter(x => String(x.order_id) === String(lastOrder.id)).map(x => x.product_name).filter(Boolean)
      : [];
    // 常买商品（最多 2 个），用于"按你之前喜欢的款"这种具体说法
    const _itemCount = {};
    _poi.forEach(x => { if (x && x.product_name) _itemCount[x.product_name] = (_itemCount[x.product_name] || 0) + 1; });
    const topItems = Object.entries(_itemCount).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0]);
    const purchaseTotal = Number(c[S.cTotal] || 0) || _orders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
    const purchaseCount = Number(c.order_count || _orders.length || 0);
    const firstOrderDate = (() => {
      const ds = _orders.map(o => _dayStr(o.order_date || o.created_at)).filter(Boolean).sort();
      return ds[0] || '';
    })();
    const vipLevel = purchaseTotal >= 50000 ? '黑金VIP' : (purchaseTotal >= 20000 ? '白金VIP' : (purchaseTotal > 0 ? '黄金VIP' : '未成交'));

    const storeVisitCount = _pv.filter(x => x && /到店/.test(String(x.type || ''))).length;
    const nextSop = (() => {
      const t = (_profileSops || [])[0];
      if (!t) return '';
      return `${_dayStr(t.task_date)} ${t.task_name || ''}`.trim();
    })();
    const salu = _aiSalutation(c[S.cName], c.gender);

    const payload = { 
        name: c[S.cName], 
        gender: c.gender || '',
        age_band: _aiAgeBand(c.birthday),
        salutation: salu.friendly,
        formal_salutation: salu.formal,
        lifecycle: c[S.cLC] || '潜客', 
        rfm: c[S.cRFM] || '普通', 
        budget: c.budget || '', 
        // 老字段沿用「最近互动」语义。注意：旧版 edge 提示词是直接把它拼进「最近互动：xxx」，
        // 只给一个裸日期、又没告诉模型今天是几号，模型只能瞎猜「距今已较久」。
        // 所以这里直接给一句人话（含类型和距今天数），旧提示词拼出来也是准确的。
        last_visit: touchText, 
        last_visit_days: touchDays,
        // 细分字段，配合新版 edge 提示词做精确判断
        last_touch: touchText,
        last_touch_days: touchDays,
        last_follow_up: followDate,
        last_follow_up_type: followType,
        last_follow_up_days: followDays,
        last_follow_up_note: followNote,
        follow_up_count: followCount,
        recent_follow_ups: recentFollowUps,
        store_visit_date: visitDate,
        store_visit_days: visitDays,
        store_visit_count: storeVisitCount,
        // 成交事实：96% 的客户从没成交过，必须让模型知道，否则它只会反复写"售后保养"
        has_purchase: purchaseCount > 0,
        purchase_count: purchaseCount,
        purchase_total: Math.round(purchaseTotal),
        vip_level: vipLevel,
        first_purchase_date: firstOrderDate,
        last_purchase_date: lastOrder ? _dayStr(lastOrder.order_date || lastOrder.created_at) : '',
        last_purchase_amount: lastOrder ? Math.round(Number(lastOrder.total_amount) || 0) : 0,
        last_purchase_items: lastOrderItems.slice(0, 2),
        top_items: topItems,
        next_sop: nextSop,
        purpose: purpose || 'auto',
        tags, 
        remark: customRemark, 
        recent_buy: lastOrderItems.length ? lastOrderItems.join('、') : '无',
        today: todayStr,
        birthday_hint: birthdayContext,
        is_birthday_soon: isBirthdaySoon,
        native_place: c.native_place || '',
        address: c.address || '',
        store_city: (window._storeInfo && window._storeInfo.city) || '温州' 
    };
    
    const data = await callEdgeFn('ai_script_generator', { 
        customer: payload, 
        mode: 'tactics' 
    });
    
    if (data.diagnosis || data.strategy) {
      window._aiScriptCtx = {
        name: c[S.cName],
        custId: String(c.id),
        touchText,
        touchDays,
        followCount,
        visitDate,
        purchaseCount,
        purpose
      };
      openAIScriptBoard(data);
      // 把默认（熟络版）话术回填到跟进输入框，顺手就能改
      const _def = (data.scripts && (data.scripts.friendly || data.scripts.steady)) || data.script || data.text || '';
      window._lastAIScript = _def;
      const targetInput = document.getElementById(inputId);
      if (targetInput && _def && !targetInput.value.trim()) targetInput.value = _def;
    } else {
      const targetInput = document.getElementById(inputId);
      if (targetInput) { targetInput.value = data.text || ''; toast('话术已生成并填入', 'success'); }
      else openSearchModal('✨ AI 生成结果', `<div style="font-size:14px;line-height:1.8;padding:10px;background:var(--bg);border-radius:8px;">${esc(data.text || '')}</div>`);
    }
  } catch (e) { 
    toast('生成失败：' + e.message, 'error'); 
  } finally { 
    if (btn) { btn.disabled = false; btn.innerHTML = origText; } 
  }
}

/* 战术板：诊断 + 一个动作 + 三版话术（稳妥/熟络/轻俏），销售按关系挑一版 */
function openAIScriptBoard(data){
  const ctx = window._aiScriptCtx || {};
  const sc = data.scripts || {};
  const variants = {
    steady: String(sc.steady || '').trim(),
    friendly: String(sc.friendly || '').trim(),
    playful: String(sc.playful || '').trim()
  };
  const _fb = String(data.script || data.text || '').trim();
  if (!variants.friendly && _fb) variants.friendly = _fb;
  if (!variants.steady && !variants.friendly && _fb) variants.steady = _fb;
  // 同一段话只留一次：模型偶尔三版写得一模一样，那就别摆三个 tab 骗人
  const _seen = new Set();
  ['steady', 'friendly', 'playful'].forEach(k => {
    const n = variants[k].replace(/\s+/g, '');
    if (!n || _seen.has(n)) { variants[k] = ''; return; }
    _seen.add(n);
  });
  window._aiVariants = variants;
  window._aiVariantKey = variants.friendly ? 'friendly' : (variants.steady ? 'steady' : 'playful');

  const has = (k) => !!variants[k];
  const tabs = [
    { k: 'steady', t: '🧑‍💼 稳妥版', d: '正式有礼' },
    { k: 'friendly', t: '😊 熟络版', d: '像朋友' },
    { k: 'playful', t: '😄 轻俏版', d: '年轻/很久没联系' }
  ].filter(x => has(x.k));

  // AI 偶尔还是无视事实写「很久没联系」：7 天内接触过就明确标出来（不改 AI 原文，只摆事实）
  const _staleClaim = (ctx.touchDays != null && ctx.touchDays <= 7) &&
    /(较久|很久|好久|久未|许久|长期未|一段时间没|很久没)/.test(String(data.diagnosis || ''));

  const hooks = [];
  if (data.days_since_touch != null && data.days_since_touch !== '') hooks.push(`距今 ${data.days_since_touch} 天`);
  if (data.relation_stage) hooks.push(`关系：${esc(data.relation_stage)}`);
  if (data.main_hook) hooks.push(`由头：${esc(data.main_hook)}`);

  openSearchModal('🎯 AI 销售战术板', `
    <div style="background:var(--bg);padding:12px;border-radius:8px;margin-bottom:12px;border-left:4px solid var(--danger);">
      <div style="font-weight:bold;color:var(--danger);margin-bottom:4px;">🩺 客户诊断</div>
      ${hooks.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">${hooks.map(h => `<span style="font-size:11px;background:var(--white);border:1px solid var(--line-3);color:var(--text-6);padding:1px 8px;border-radius:10px;">${h}</span>`).join('')}</div>` : ''}
      ${_staleClaim ? `<div style="background:#fef3c7;color:#b45309;font-size:12px;padding:6px 8px;border-radius:6px;margin-bottom:6px;line-height:1.5;">⚠️ 系统核算：最近一次接触就是 ${esc(ctx.touchText || '')}，属于近期刚联系，诊断里「很久没联系」的说法不成立，以系统核算为准。</div>` : ''}
      <div style="font-size:13px;color:var(--text-8);line-height:1.5;">${esc(data.diagnosis || '')}</div>
      ${(data.avoid && data.avoid.length) ? `<div style="font-size:11px;color:#b45309;margin-top:6px;line-height:1.5;">🚫 别踩：${data.avoid.map(a => esc(a)).join('；')}</div>` : ''}
      <div style="font-size:11px;color:#8a8f98;margin-top:6px;line-height:1.5;">系统核算：最近一次接触 ${esc(ctx.touchText || '')}${ctx.followCount ? `；累计跟进 ${ctx.followCount} 次` : ''}${ctx.visitDate ? `；最近到店 ${esc(ctx.visitDate)}` : '；无到店记录'}${ctx.purchaseCount ? `；成交 ${ctx.purchaseCount} 单` : '；未成交'}</div>
    </div>
    <div style="background:var(--bg);padding:12px;border-radius:8px;margin-bottom:12px;border-left:4px solid var(--brand);">
      <div style="font-weight:bold;color:var(--brand);margin-bottom:4px;">🎯 下一步</div>
      <div style="font-size:13px;color:var(--text-8);line-height:1.5;">${esc(data.strategy || '')}</div>
    </div>
    <div style="background:var(--brand-bg);padding:12px;border-radius:8px;border-left:4px solid var(--success-light);">
      <div style="font-weight:bold;color:var(--success);margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <span>💬 沟通话术${tabs.length > 1 ? `<span style="font-weight:400;font-size:11px;color:var(--text-6);margin-left:6px;">挑一版最像你的</span>` : ''}</span>
        <button class="link-btn blue" onclick="copyAICurrentScript()">📋 复制</button>
      </div>
      ${tabs.length > 1 ? `<div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;">${tabs.map(t => `<button type="button" onclick="switchAIScriptVariant('${t.k}', this)" data-vk="${t.k}" style="padding:5px 10px;border-radius:8px;border:1px solid ${t.k === window._aiVariantKey ? 'var(--brand)' : 'var(--line-3)'};background:${t.k === window._aiVariantKey ? 'var(--white)' : 'transparent'};color:${t.k === window._aiVariantKey ? 'var(--brand)' : 'var(--text-6)'};font-size:12px;cursor:pointer;">${t.t}</button>`).join('')}</div>` : ''}
      <div id="aiScriptText" style="font-size:13px;color:var(--text-8);line-height:1.7;white-space:pre-wrap;">${esc(variants[window._aiVariantKey] || '')}</div>
    </div>
    <div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap;">
      <a href="${wechatHref('wechat')}" onclick="return copyScriptAndJump('wechat','${ctx.custId || ''}')" style="flex:1;min-width:150px;padding:12px;border:none;border-radius:8px;background:var(--wechat);color:var(--white);font-size:14px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;box-sizing:border-box;">💬 复制话术去微信</a>
      <a href="${wechatHref('wxwork')}" onclick="return copyScriptAndJump('wxwork','${ctx.custId || ''}')" style="flex:1;min-width:150px;padding:12px;border:none;border-radius:8px;background:var(--wxwork);color:var(--white);font-size:14px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;box-sizing:border-box;">🏢 复制话术去企微</a>
    </div>
    <div style="font-size:11px;color:#8a8f98;margin-top:8px;line-height:1.6;text-align:center;background:var(--bg);padding:7px 10px;border-radius:6px;">
      发之前改两个字：把称呼换成你平时叫的，把提到的细节确认一遍。真人感就来自这一改。
    </div>
    <button class="btn-primary" style="width:100%;margin-top:8px;padding:12px;" onclick="closeSearchModal()">关闭并去跟进</button>
  `);
}

function switchAIScriptVariant(key, btn){
  const v = (window._aiVariants || {})[key];
  if (!v) return;
  window._aiVariantKey = key;
  window._lastAIScript = v;
  const box = document.getElementById('aiScriptText');
  if (box) box.textContent = v;
  document.querySelectorAll('[data-vk]').forEach(b => {
    const on = b.getAttribute('data-vk') === key;
    b.style.border = `1px solid ${on ? 'var(--brand)' : 'var(--line-3)'}`;
    b.style.background = on ? 'var(--white)' : 'transparent';
    b.style.color = on ? 'var(--brand)' : 'var(--text-6)';
  });
}

function copyAICurrentScript(){
  const t = (window._aiVariants || {})[window._aiVariantKey] || window._lastAIScript || '';
  if (!t) { toast('话术为空', 'warning'); return; }
  window._lastAIScript = t;
  copyText(t);
}

/**
 * 复制 AI 话术，唤起微信 / 企业微信
 * 客户端没有「按号码搜索」的 URL Scheme，这里只负责把话术送进剪贴板并拉起 App，
 * 找到客户的动作交给用户在搜索框完成（提示语见弹窗底部说明）
 * @param {'wechat'|'wxwork'} kind
 * @param {string} custId
 */
window.copyScriptAndJump = function (kind, custId) {
  const text = window._lastAIScript || '';
  if (!text) { toast('话术为空，请重新生成', 'warning'); return false; }
  const isWork = kind === 'wxwork';
  const appName = isWork ? '企业微信' : '微信';

  // 顺带取出可搜索的关键词，让提示更具体
  const sid = String(custId);
  let c = (window._customers || []).find(x => String(x.id) === sid) || null;
  if (!c) { try { if (_profileCust && String(_profileCust.id) === sid) c = _profileCust; } catch (e) {} }
  const key = wechatSearchKey(c);

  // 已经在该 App 的内置浏览器里，跳转必然被拦，只复制并改提示
  if (currentWebView() === kind) {
    const copiedHere = copyTextSync(text);
    toast(copiedHere
      ? `话术已复制，你现在就在${appName}里，直接粘贴发送即可`
      : `你现在就在${appName}里，直接粘贴话术发送`, 'warning');
    return false;
  }

  // 同步复制，让浏览器在同一手势里跟随 href 跳转
  const copied = copyTextSync(text);
  if (!copied) copyText(text).catch(() => {});
  toast(copied
    ? (key ? `话术已复制，在${appName}搜索「${key}」找到客户后粘贴` : `话术已复制，在${appName}搜索客户后粘贴发送`)
    : `去${appName}搜索客户后粘贴话术`, copied ? 'success' : 'warning');
  warnIfStillHere(appName, key);
  return true;
};
