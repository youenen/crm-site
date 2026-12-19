// ==========================================
// app-order-detail.js - 订单详情
// 详情、旧料抵扣、业绩分配、改商品、客户搜索、快速新建客户、订单导出
// 2026-12-16 由 app-order.js 机械拆分：代码原样搬运，未改逻辑。
// ==========================================

/* ================== 订单详情 ================== */
async function openOrderDetailFromProfile(orderId) {
  closeDrawer('profileMask', 'profileDrawer');
  if (!_orderRows.find(r => String(r.id) === String(orderId))) {
    const { data: o } = await db.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (o) _orderRows.push(o);
  }
  openOrderDetail(orderId);
}

async function openOrderDetail(orderId) {
  let order = _orderRows.find(r => String(r.id) === String(orderId));
  if (!order) {
    const { data: od, error } = await db.from('orders').select('*, customers:customer_id ( id, name, phone )').eq('id', orderId).maybeSingle();
    if (error || !od) { toast('订单不存在或已删除', 'error'); return; }
    order = od;
    _orderRows.push(order);
  }
  
  // 特价单：列表缓存里没有审批字段，补一次（字段不存在时静默跳过，不影响详情）
  if (order && Boolean(order.is_special_audit) && order.special_approved_at === undefined) {
    const { data: sp } = await db.from('orders').select('special_approve_remark, special_approved_at, special_approved_by').eq('id', orderId).maybeSingle();
    if (sp) Object.assign(order, sp);
  }
  // 审批人姓名：新字段没有建外键，单独查一次员工表
  // 注意 special_approved_by 存的是 auth 用户 id（= staff_roles.user_id），
  // 不是 staff_roles.id 主键——原来按 id 查，永远查不到，界面就一直显示「未记录」。
  if (order && order.special_approved_by && !order._approverName) {
    const { data: ap } = await db.from(S.staff).select('full_name').eq(S.sUserId, order.special_approved_by).maybeSingle();
    order._approverName = (ap && ap.full_name) || '';
  }
  
  const cur = normStatus(order.status);
  const { data: items } = await db.from('order_items').select('*').eq('order_id', orderId).order('id', { ascending: true });
  
  const itemsHtml = (items || []).map(it => {
    const isW = it.pricing_mode === 'weight';
    let discountText = '';
    if (isW && Number(it.gram_discount) > 0) discountText = `<span style="color:var(--danger);margin-left:6px;">(每克减 ¥${it.gram_discount})</span>`;
    else if (!isW && Number(it.discount_rate) < 10) discountText = `<span style="color:var(--danger);margin-left:6px;">(享 ${it.discount_rate} 折)</span>`;
    
    const laborText = (isW && Number(it.labor_cost) > 0) ? `<span style="color:var(--brand);margin-left:6px;">+ 工费 ¥${fmt(it.labor_cost)}</span>` : '';
    const dl = isW ? `原价 ¥${fmt(it.unit_price)}/克 ${discountText} ${laborText}` : `原价 ¥${fmt(it.unit_price)} ${discountText}`;
    const mi = it.product_moldno ? `<span style="color:var(--warn);">[牌仔/模号:${esc(it.product_moldno)}]</span> ` : '';
    const bgCol = isW ? '#fff3e0' : '#e8f0fe';
    const txtCol = isW ? '#e37400' : '#1a73e8';
    const modeLabel = isW ? '按克' : '计件';
    
    return `
      <div style="display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--bg-3);">
        <div>
          <div style="font-weight:500;">${esc(it.product_name)}</div>
          <div style="font-size:12px;color:var(--text-5);">
            ${mi}<span style="background:${bgCol};color:${txtCol};padding:1px 6px;border-radius:4px;">${modeLabel}</span>
            ${isW ? `克重 ${Number(it.weight_gram || 0)}g × ${dl}` : `${it.quantity}件 × ${dl}`}
          </div>
        </div>
        <div style="font-weight:700;">¥${fmt(it.subtotal)}</div>
      </div>`;
  }).join('') || '<div style="text-align:center;color:#bbb;padding:20px;">无商品明细</div>';

  const customerBtn = order.customer_id ? `<button class="btn-profile" style="padding:3px 10px;font-size:12px;" onclick="closeModal();openProfile(${order.customer_id})">👤 画像</button>` : '';
  const remarkHtml = order.remark ? `<div style="margin-top:8px;padding:8px;background:var(--warn-bg);border-radius:6px;font-size:12px;color:#795548;">${esc(order.remark)}</div>` : '';

  let tradeInHtml = '';
  const _tiDetails = Array.isArray(order.trade_in_details) ? order.trade_in_details : [];
  // 换货金额按明细里的 type 求和；历史单没有 type 时全部算换货，与 trade_in_amount 一致
  const _tiExchange = _tiDetails.length
    ? Math.round(_tiDetails.filter(t => t && t.type !== 'recycle').reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100
    : Number(order.trade_in_amount || 0);
  const _tiRecycle = Math.round(_tiDetails.filter(t => t && t.type === 'recycle').reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100;
  const _tiRefund = _tiRecycle > 0 ? Math.max(0, Math.round((_tiRecycle - Number(order.total_amount || 0)) * 100) / 100) : 0;
  if (_tiExchange > 0 || _tiRecycle > 0 || Number(order.trade_in_amount) > 0) {
    const hasDetails = _tiDetails.length > 0;
    const titleText = hasDetails ? `♻️ 旧料明细 (${_tiDetails.length} 件)` : `♻️ 旧料换款记录`;
    const detailsHtml = hasDetails ? order.trade_in_details.map((t, index) => `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:10px 0; border-bottom:1px dashed #d1fae5;">
        <div>
          <div style="font-weight:600; font-size:13px; color:#166534;">${esc(t.purity)}
            <span style="font-weight:normal; font-size:11px; color:var(--text-7); margin-left:6px;">(旧料 ${index + 1})</span>
            <span style="font-size:10px; font-weight:700; margin-left:6px; padding:1px 6px; border-radius:8px; ${t.type === 'recycle' ? 'color:#b45309;background:#fef3c7;' : 'color:#166534;background:#dcfce7;'}">${t.type === 'recycle' ? '回收' : '换货'}</span>
          </div>
          <div style="font-size:12px; color:var(--text-6); margin-top:4px;">克重 ${t.weight}g × ${t.price}元/克 ${t.discount > 0 ? `<span style="color:var(--danger); margin-left:6px;">(折损 ${t.discount}%)</span>` : ''}${_tiRoundOffTag(t)}</div>
        </div>
        <div style="font-weight:700; color:#166534; font-size:14px;">- ¥${fmt(t.amount)}</div>
      </div>`).join('') : `<div style="font-size:12px; color:#166534; padding:10px 0;">总抵扣金额：- ¥${fmt(order.trade_in_amount)}</div>`;
      
    tradeInHtml = `
      <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:12px 16px; margin-bottom:16px;">
        <div style="display:flex; justify-content:space-between; align-items:center; font-weight:600; color:#166534; margin-bottom:8px; border-bottom:1px solid #d1fae5; padding-bottom:8px;">
          <span>${titleText}</span><span>总计：${order.trade_in_weight || 0} g</span>
        </div>
        <div style="max-height: 180px; overflow-y: auto; padding-right: 4px;">${detailsHtml}</div>
        <div style="display:flex; justify-content:space-between; font-size:14px; color:#166534; margin-top:12px; font-weight:700;">
          <span>换货抵扣：</span><span>- ¥${fmt(_tiExchange)}</span>
        </div>
        ${_tiRecycle > 0 ? `
        <div style="display:flex; justify-content:space-between; font-size:13px; color:#b45309; margin-top:6px;">
          <span>旧料回收：</span><span>¥${fmt(_tiRecycle)}</span>
        </div>
        <div style="display:flex; justify-content:space-between; font-size:13px; color:#f2994a; margin-top:4px;">
          <span>其中返还客户：</span><span>¥${fmt(_tiRefund)}</span>
        </div>` : ''}
      </div>`;
  }

  // ===== 本单提成 =====
  // commission_items 是「审核通过」时由触发器写下的快照（每个人 × 每个商品行），
  // 用它展示比拿当前费率重算可信：以后调了提成系数，历史单的数字不会跟着变。
  // 注意：这里以前读的是 order.commissions，但那个字段前端从来没赋过值，
  // 所以「业绩分配明细」这块实际上从上线起就没显示过。
  let _ciRows = [];
  try {
    const { data: ci, error: ciErr } = await db.from('commission_items')
      .select('product_name,item_amount,commission_rate,commission_amount,category,staff_user_id')
      .eq('order_id', orderId);
    if (ciErr) console.warn('本单提成读取失败（多半是 commission_items 没放开读取权限）', ciErr.message, ciErr.code);
    else _ciRows = ci || [];
  } catch (e) { console.warn('本单提成读取异常', e && e.message); }

  const _ciCatName = c => ({ weight: '计价', piece: '计件', gold: '金条', other: '其他' }[c] || '其他');
  const _ciStaffName = uid => {
    const p = (_staffRows || []).find(s => String(s[S.sUserId]) === String(uid));
    return p ? p[S.sName] : '未知顾问';
  };
  const _ciTotal = Math.round(_ciRows.reduce((s, r) => s + (Number(r.commission_amount) || 0), 0) * 100) / 100;
  // 提成业绩基数 = 原价 − 换货抵扣（和触发器 fn_commission_base 的口径一致）；
  // 实收里扣掉的旧料回收款、积分抵现、抹零/进位都不进业绩，所以这里单独写出来，
  // 免得看到「实收 × 费率 ≠ 提成」以为算错了
  const _ciBase = (Number(order.original_amount) || 0) > 0
    ? Math.max(0, Math.round(((Number(order.original_amount) || 0) - _tiExchange) * 100) / 100)
    : null;

  let performanceHtml = '';
  const perfList = Array.isArray(order.commissions) ? order.commissions : [];
  if (_ciRows.length) {
    const byStaff = {};
    _ciRows.forEach(r => {
      const k = String(r.staff_user_id || '');
      byStaff[k] = byStaff[k] || { sum: 0, items: [] };
      byStaff[k].sum += Number(r.commission_amount) || 0;
      byStaff[k].items.push(r);
    });
    performanceHtml = `
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 16px;margin-bottom:16px;">
        <div style="display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid #e2e8f0;padding-bottom:8px;margin-bottom:8px;">
          <div style="font-weight:600;color:#334155;">📊 本单提成明细</div>
          <div style="font-weight:700;color:var(--brand);">合计 ¥${fmt(_ciTotal)}</div>
        </div>
        ${Object.keys(byStaff).map(k => {
          const g = byStaff[k];
          return `<div style="padding:8px 0;border-bottom:1px dashed #f1f5f9;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <div style="font-size:13px;font-weight:600;color:var(--text-2);">${esc(_ciStaffName(k))}</div>
              <div style="font-weight:700;color:var(--brand);">¥${fmt(Math.round(g.sum * 100) / 100)}</div>
            </div>
            <div style="margin-top:3px;">
              ${g.items.map(r => `<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-7);line-height:1.9;gap:8px;">
                <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.product_name || '—')} <span style="color:var(--text-5);">${_ciCatName(r.category)} ${(Number(r.commission_rate) || 0).toFixed(2)}%</span></span>
                <span style="white-space:nowrap;">¥${fmt(r.commission_amount)}</span>
              </div>`).join('')}
            </div>
          </div>`;
        }).join('')}
        <div style="font-size:11px;color:#8a8f98;margin-top:6px;line-height:1.6;">${_ciBase !== null ? `业绩基数 ¥${fmt(_ciBase)} = 原价 ¥${fmt(order.original_amount)} − 换货抵扣 ¥${fmt(_tiExchange)}；旧料回收、积分抵现、抹零进位都不计入。<br>` : ''}审核通过时生成的提成快照，之后调整费率不会改变本单数字。</div>
      </div>`;
  } else if (perfList.length) {
    const _noMain = !perfList.some(p => p.role === 'main');
    performanceHtml = `
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 16px;margin-bottom:16px;">
        <div style="font-weight:600;color:#334155;margin-bottom:8px;border-bottom:1px solid #e2e8f0;padding-bottom:8px;">📊 业绩分配明细</div>
        ${_noMain ? `<div style="font-size:11px;color:var(--text-7);margin:-4px 0 8px;">店长/超管开单 · 不计个人业绩，本单提成已全部分给销售顾问</div>` : ''}
        <div style="max-height:160px;overflow-y:auto;padding-right:4px;">
          ${perfList.map(p=>{
            const roleLabel = p.role === 'main' ? '【主谈】' : '【协助】';
            return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px dashed #f1f5f9;">
              <div>
                <div style="font-size:13px;font-weight:500;">${esc(p.staff_name || ((_staffRows||[]).find(s=>String(s[S.sUserId])===String(p.staff_user_id))||{})[S.sName] || '未知顾问')}</div>
                <div style="font-size:12px;color:var(--text-7);">${roleLabel} · ${Number(p.commission_rate||0).toFixed(2)}%</div>
              </div>
              <div style="font-weight:700;color:var(--brand);">¥${fmt(Number(p.commission_amount||0))}</div>
            </div>`;
          }).join('')}
        </div>
      </div>`;
  } else if (cur === '已完成') {
    // 已审核却读不到快照，只有两种可能：① 这张单没有业绩分配（临时接待开单、老接口建的单），
    // 触发器没有分配对象就一条都不写；② commission_items 的 RLS 没给当前账号放开。
    const _noComm = !Array.isArray(order.commissions) || order.commissions.length === 0;
    performanceHtml = `
      <div style="background:var(--warn-bg);color:var(--warn);padding:10px 12px;border-radius:8px;font-size:12px;margin-bottom:16px;line-height:1.6;">
        ${_noComm
          ? '这张已完成订单<b>没有业绩分配</b>（建单时没写入顾问占比，常见于临时接待开单和老接口建的单），所以审核通过时没有生成提成快照。需要店长/超管补一次业绩归属后重算。'
          : '这张已完成订单读不到提成快照。若列表里其他单也读不到，执行 db/fix_commission_items_read_20261215.sql 放开读取权限后重开本页即可。'}
      </div>`;
  }

  const _spPending = Boolean(order.is_special_audit) && cur === '待审核';
  const specialWarningHtml = Boolean(order.is_special_audit) ? `
    <div style="background:${_spPending ? 'var(--danger-bg)' : 'var(--bg-3)'}; border:1px solid ${_spPending ? '#fca5a5' : '#d9d9d9'}; border-left:4px solid ${_spPending ? 'var(--danger)' : '#9e9e9e'}; padding:12px; border-radius:6px; margin-bottom:16px;">
      <div style="font-weight:700; color:${_spPending ? 'var(--danger)' : 'var(--text-2)'}; font-size:14px; margin-bottom:4px;">${_spPending ? '🚨 特价订单 · 待审批' : '🔥 特价订单 · 已审批'}</div>
      <div style="font-size:12px; color:var(--text-2); line-height:1.5;">该订单包含了低折扣或大克减商品，请重点核对下方“商品清单”中的折扣/克减数据。</div>
      ${String(order.remark || '').trim() ? `<div style="margin-top:8px;font-size:12px;color:var(--text-8);line-height:1.6;white-space:pre-wrap;"><b>销售原因：</b>${esc(String(order.remark).trim())}</div>` : (order.is_special_audit && _spPending ? `<div style="margin-top:8px;font-size:12px;color:var(--danger);">⚠️ 销售没填特价原因</div>` : '')}
      ${!_spPending && order.special_approve_remark ? `<div style="margin-top:8px;padding-top:8px;border-top:1px dashed #d9d9d9;font-size:12px;color:var(--text-8);"><b>审批意见：</b>${esc(order.special_approve_remark)}</div>` : ''}
      ${!_spPending && (order.special_approved_at || order.special_approve_remark) ? `<div style="font-size:11px;color:#9e9e9e;margin-top:4px;">审批人：${esc(order._approverName || '未记录')} · 审批时间：${order.special_approved_at ? new Date(order.special_approved_at).toLocaleString('zh-CN', { hour12: false }) : '未记录（历史数据）'}</div>` : ''}
    </div>
  ` : '';

  // 店长/超管：待审核订单在详情页直接给一套审核动作，不用退回列表右键再找
  const _canAuditHere = cur === '待审核' && (typeof isAdmin === 'function' && isAdmin());
  const auditBarHtml = _canAuditHere ? `
    <div style="margin-top:20px;padding:12px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <div style="font-size:12px;color:var(--text-7);margin-bottom:10px;">⏳ 该订单尚未审核 · 店长 / 超管可直接处理</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn-primary" style="background:var(--success);padding:8px 14px;border-radius:6px;" onclick="closeModal();updateOrderStatus('${order.id}','已完成')">✅ 审核通过</button>
        <button class="btn-secondary" style="padding:8px 14px;border-color:var(--warn);color:var(--warn);" onclick="closeModal();openRejectOrder('${order.id}')">↩️ 退回</button>
        <button class="btn-secondary" style="padding:8px 14px;" onclick="closeModal();openEditOrderItems('${order.id}')">🛒 改商品</button>
        <button class="btn-secondary" style="padding:8px 14px;border-color:var(--danger);color:var(--danger);" onclick="closeModal();updateOrderStatus('${order.id}','已取消')">🚫 取消订单</button>
      </div>
    </div>` : '';

  // 被退回 / 草稿单：详情页也要给编辑入口。
  // 原来详情页只有「同款快开」，销售被退回后从详情页根本找不到改的地方，只能自己回到列表里试。
  const _mine = !isSales() || String(order.staff_user_id) === String(me && me.id);
  const _canEditHere = ['已驳回', '草稿'].includes(cur) && _mine;
  // 退回原因写在 remark 里的 [店长退回：xxx]，多条时取最后一条
  const _rejectHits = String(order.remark || '').match(/\[店长退回[：:]\s*([^\]]*)\]/g) || [];
  const _rejectReason = _rejectHits.length ? _rejectHits[_rejectHits.length - 1].replace(/^\[店长退回[：:]\s*/, '').replace(/\]$/, '') : '';
  const rejectBannerHtml = (cur === '已驳回') ? `
    <div style="background:var(--danger-bg);border:1px solid #fca5a5;border-left:4px solid var(--danger);padding:12px;border-radius:6px;margin-bottom:16px;">
      <div style="font-weight:700;color:var(--danger);font-size:14px;margin-bottom:4px;">↩️ 本单已被退回，改完再提交</div>
      <div style="font-size:13px;color:var(--text-2);line-height:1.6;"><b>退回原因：</b>${_rejectReason ? esc(_rejectReason) : '（未填写）'}</div>
    </div>` : '';
  const editBarHtml = _canEditHere ? `
    <div style="margin-top:20px;padding:12px 14px;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;">
      <div style="font-size:12px;color:#b45309;margin-bottom:10px;">${cur === '已驳回' ? '按退回原因改好商品/金额后重新提交；确认没问题也可以直接提交审核' : '草稿单：可继续修改，改完提交审核'}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn-primary" style="padding:8px 14px;border-radius:6px;" onclick="closeModal();openAddOrder(${order.customer_id == null ? 'null' : order.customer_id}, ${order.id})">✏️ 修改订单</button>
        ${isSales() ? `<button class="btn-secondary" style="padding:8px 14px;border-color:var(--success);color:var(--success);" onclick="closeModal();submitDraftOrder('${order.id}')">📤 直接提交审核</button>` : ''}
        <button class="btn-secondary" style="padding:8px 14px;border-color:var(--danger);color:var(--danger);" onclick="deleteOrder('${order.id}')">🗑 删除</button>
      </div>
    </div>` : '';

  openModal('订单明细 · ' + (order.order_no || ''), `
    <div style="margin-bottom:16px;">
      ${specialWarningHtml}
      ${rejectBannerHtml}
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;align-items:center;">
        <span style="color:var(--text-7);">客户</span><span style="font-weight:500;display:flex;align-items:center;gap:8px;">${esc(order.customers?.name || '-')}${customerBtn}</span>
      </div>
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">状态</span><span style="font-weight:600;color:var(--danger);">${statusLabel(cur)}</span></div>
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;"><span style="color:var(--text-7);">下单日期</span><span>${order.order_date ? dateStr(order.order_date) : dateStr(order.created_at)}</span></div>
      ${remarkHtml}
    </div>
    ${tradeInHtml}
    ${performanceHtml}
    <div style="font-weight:700;margin-bottom:8px;">商品清单</div>
    <div style="max-height:300px;overflow-y:auto;">${itemsHtml}</div>
    <div style="margin-top:16px;padding-top:12px;border-top:2px solid var(--text-8);">
      ${Number(order.original_amount) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--text-7);margin-bottom:4px;"><span>商品原价：</span><span>¥${fmt(order.original_amount)}</span></div>` : ''}
      ${_tiExchange > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--success);margin-bottom:4px;"><span>旧金抵扣（换货）：</span><span>- ¥${fmt(_tiExchange)}</span></div>` : ''}
      ${_tiRecycle > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:#b45309;margin-bottom:4px;"><span>旧料回收：</span><span>¥${fmt(_tiRecycle)}</span></div>` : ''}
      ${Number(order.rounding_amount) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--warn);margin-bottom:4px;"><span>抹零减免：</span><span>- ¥${fmt(order.rounding_amount)}</span></div>` : Number(order.rounding_amount) < 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--brand);margin-bottom:4px;"><span>向上进位：</span><span>+ ¥${fmt(Math.abs(order.rounding_amount))}</span></div>` : ''}
      ${Number(order.points_discount_amount) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--warn);margin-bottom:4px;"><span>积分抵扣 (${order.points_deducted}积分)：</span><span>- ¥${fmt(order.points_discount_amount)}</span></div>` : ''}
      <div style="display:flex;justify-content:flex-end;font-size:18px;font-weight:700;color:var(--danger);margin-top:8px;">实收合计：¥${fmt(order.total_amount)}</div>
    </div>
    
    <!-- 新增操作区 -->
    ${auditBarHtml}
    ${editBarHtml}
    <div style="margin-top:20px; display:flex; justify-content:flex-end; gap:10px;">
      ${cur === '已完成' ? `
        <button class="btn-primary" style="background:var(--danger); padding:8px 16px; border-radius:6px;" 
          onclick="closeModal(); openCreateAftersaleModal('${order.id}', '${jsAttr(order.order_no)}')">
          🔁 申请退换货
        </button>
        <button class="btn-primary" style="background:#f97316; padding:8px 16px; border-radius:6px;" 
          onclick="closeModal(); openAddTicket('${order.customer_id}', '${order.id}', '${jsAttr(order.order_no)}')">
          🛠️ 新建售后工单
        </button>
      ` : ''}
      <button class="btn-secondary" style="padding:8px 16px; border-color:var(--success); color:var(--success);" onclick="quickReorder(${order.id})">🔁 同款快开</button>
      <button class="btn-secondary" style="padding:8px 16px;" onclick="closeModal()">关闭</button>
    </div>
  `);
}

/* ================== 旧料抵扣 ================== */
function addTradeInRow(onchangeExpr, hideType, fixedType) {
  const container = document.getElementById('tradeInContainer');
  if (!container) return;
  const oc = onchangeExpr || 'calcOrderTotal()';
  const div = document.createElement('div');
  div.className = 'trade-in-row';
  div.style.cssText = 'display:flex; flex-wrap:wrap; gap:8px; margin-bottom:8px; padding:8px; background:#fff; border-radius:6px; border:1px solid #eee; align-items:center;';
  // 回收单表单隐藏了类型下拉，这里把类型钉死在 data 上，
  // 否则 getTradeInTotal 读不到 select 会按 exchange 记账
  if (fixedType) div.dataset.fixedType = fixedType;
  // 记下这个表单该用哪个函数重算合计，金额框提交后自己触发，不再依赖内联表达式
  div.dataset.recalc = oc;
  
  div.innerHTML = `
    ${hideType ? '' : `<select class="ti-type" onchange="${oc}" style="width:60px; padding:6px 2px 6px 6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px; font-weight:600; color:#166534;">
      <option value="exchange">换货</option><option value="recycle">回收</option>
    </select>`}
    <select class="ti-purity" onchange="${oc}" style="flex:1; min-width:100px; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px;">
      <option value="足金">足金 (99.9%)</option><option value="22K金">22K金 (91.6%)</option><option value="18K金">18K金 (75.0%)</option><option value="铂金">铂金 (Pt950)</option><option value="钯金">钯金 (Pd990)</option>
    </select>
    <input type="number" class="ti-weight" placeholder="克重(g)" oninput="${oc}" style="width:70px; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px;">
    <div style="position:relative; display:flex; align-items:center;">
      <input type="number" class="ti-discount" placeholder="扣损" oninput="${oc}" value="0" style="width:70px; padding:6px; padding-right:18px; border-radius:6px; border:1px solid var(--line-2); font-size:12px;">
      <span style="position:absolute; right:6px; font-size:12px; color:var(--text-5); pointer-events:none;">%</span>
    </div>
    <input type="number" class="ti-price" placeholder="克价" oninput="${oc}" style="width:70px; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px;">
    <input type="number" class="ti-amount" placeholder="抵扣额" title="可改大或改小做凑整" onchange="commitTradeInAmount(this)" style="width:84px; padding:6px; border-radius:6px; border:1px solid var(--line-2); font-size:12px; background:#fff; color:var(--danger); font-weight:600; text-align:right;">
    <button type="button" class="link-btn danger" onclick="this.parentElement.remove(); ${oc}" style="padding:6px; font-size:16px;">×</button>
  `;
  container.appendChild(div);
}

// 凑整硬限度：单笔一行最多 1 元，整单最多 30 元，超过就拦掉不让记
const TI_ADJUST_MAX_LINE = 1;
const TI_ADJUST_MAX_TOTAL = 30;

// 这行实际凑整了多少：正数 = 抹零（比原价少给），负数 = 进位（比原价多给）
function _tiRoundOffOf(t) {
  const w = Number(t.weight) || 0, p = Number(t.price) || 0, d = Number(t.discount) || 0;
  const computed = Math.round(w * p * (1 - d / 100) * 100) / 100;
  const stored = Number(t.roundOff) || 0;
  const ro = (t.roundOff !== undefined && t.roundOff !== null && t.roundOff !== '')
    ? stored
    : Math.round((computed - (Number(t.amount) || 0)) * 100) / 100;
  return Math.abs(ro) > 0.004 ? ro : 0;
}

function _tiRoundOffTag(t) {
  const ro = _tiRoundOffOf(t);
  if (!ro) return '';
  return ro > 0
    ? `<span style="color:#c2410c; margin-left:6px;">(抹零 -${fmt(ro)})</span>`
    : `<span style="color:#1d4ed8; margin-left:6px;">(进位 +${fmt(-ro)})</span>`;
}

/**
 * 行内凑整：销售实际是一笔一笔凑整的 —— 10727.18 可能抹成 10727，也可能进位到 10728。
 * 金额框两边都能改，差额（正=抹零、负=进位）记在这行的 dataset.roundOff 上。
 * 后续改克重/克价时这个差额保留，按新原值重算净额（净额不会低于 0）。
 */
function _tiPaintAmount(row, computed, ro) {
  const el = row.querySelector('.ti-amount');
  if (!el) return;
  if (ro > 0.004) {                                   // 抹零：橙色
    el.style.borderColor = '#fdba74';
    el.style.background = '#fff7ed';
    el.style.color = '#c2410c';
    el.title = `原价 ¥${computed.toFixed(2)}，抹零 -¥${ro.toFixed(2)}`;
  } else if (ro < -0.004) {                           // 进位：蓝色
    el.style.borderColor = '#bfdbfe';
    el.style.background = '#eff6ff';
    el.style.color = '#1d4ed8';
    el.title = `原价 ¥${computed.toFixed(2)}，进位 +¥${Math.abs(ro).toFixed(2)}`;
  } else {
    el.style.borderColor = 'var(--line-2)';
    el.style.background = '#fff';
    el.style.color = 'var(--danger)';
    el.title = '可改大或改小做凑整';
  }
}

// 金额框提交后自己触发合计重算，用的是建行时记下的表达式
function _tiRecalc(row) {
  const expr = (row && row.dataset.recalc) || 'calcOrderTotal()';
  try { new Function(expr)(); } catch (e) { console.warn('[旧料] 合计重算失败', e); }
}

function commitTradeInAmount(el) {
  const row = el && el.closest ? el.closest('.trade-in-row') : null;
  if (!row) return;
  const weight = parseFloat(row.querySelector('.ti-weight').value) || 0;
  let discount = parseFloat(row.querySelector('.ti-discount').value) || 0;
  if (!isFinite(discount)) discount = 0;
  discount = Math.min(Math.max(discount, 0), 100);
  const price = parseFloat(row.querySelector('.ti-price').value) || 0;
  const computed = Math.round(weight * price * (1 - discount / 100) * 100) / 100;

  // 清空 = 恢复按克价算出的原值
  if (String(el.value).trim() === '') {
    row.dataset.roundOff = '0';
    el.value = computed > 0 ? computed.toFixed(2) : '';
    _tiPaintAmount(row, computed, 0);
    _tiRecalc(row);
    return;
  }

  let typed = Number(el.value);
  if (!isFinite(typed) || typed < 0) typed = computed;
  const ro = Math.round((computed - typed) * 100) / 100;
  const abs = Math.abs(ro);

  // 超过限度就提醒并退回，不记这一笔
  if (abs > TI_ADJUST_MAX_LINE + 0.004) {
    const prev = Number(row.dataset.roundOff) || 0;
    el.value = (Math.round((computed - prev) * 100) / 100).toFixed(2);
    _tiPaintAmount(row, computed, prev);
    _tiRecalc(row);
    toast(`单笔凑整最多 ¥${TI_ADJUST_MAX_LINE}，这行${ro > 0 ? '抹零' : '进位'} ¥${abs.toFixed(2)}，已退回原价`, 'error');
    return;
  }

  row.dataset.roundOff = String(ro);
  el.value = typed.toFixed(2);
  _tiPaintAmount(row, computed, ro);
  _tiRecalc(row);
}

function getTradeInTotal() {
  const rows = document.querySelectorAll('.trade-in-row');
  let totalAmount = 0, totalWeight = 0, details = [];
  let exchangeAmount = 0, recycleAmount = 0, exchangeWeight = 0, recycleWeight = 0;

  rows.forEach(r => {
    const type = r.dataset.fixedType || (r.querySelector('.ti-type')?.value === 'recycle' ? 'recycle' : 'exchange');
    const purity = r.querySelector('.ti-purity').value;
    const weight = parseFloat(r.querySelector('.ti-weight').value) || 0;
    let discount = parseFloat(r.querySelector('.ti-discount').value) || 0;
    const price = parseFloat(r.querySelector('.ti-price').value) || 0;

    if (discount < 0) discount = 0;
    if (discount > 100) { discount = 100; toast('旧料扣损百分比最大为100%，已自动修正', 'warning'); r.querySelector('.ti-discount').value = 100; }

    const computed = Math.round((weight * price * (1 - discount / 100)) * 100) / 100;
    // 行内凑整：正数抹零、负数进位；改基数后按新原值重算，但净额不低于 0
    const ro = Math.min(Number(r.dataset.roundOff) || 0, computed);
    const amount = Math.round((computed - ro) * 100) / 100;
    const amountInput = r.querySelector('.ti-amount');
    if (amountInput) {
      if (document.activeElement !== amountInput) amountInput.value = amount.toFixed(2);
      _tiPaintAmount(r, computed, ro);
    }

    if (weight > 0 && price > 0) {
      totalAmount += amount; totalWeight += weight;
      details.push({ type, purity, weight, discount, price, amount, gross: computed, roundOff: ro });
      if (type === 'recycle') { recycleAmount += amount; recycleWeight += weight; }
      else { exchangeAmount += amount; exchangeWeight += weight; }
    }
  });

  window._currentTradeInDetails = details;
  window._currentTradeInWeight = totalWeight;
  // 换货/回收分开记账：换货是货款抵扣，回收是公司收购、只用来抵现或返还现金
  window._currentTradeInSplit = {
    exchangeAmount: Math.round(exchangeAmount * 100) / 100,
    recycleAmount: Math.round(recycleAmount * 100) / 100,
    exchangeWeight: Math.round(exchangeWeight * 1000) / 1000,
    recycleWeight: Math.round(recycleWeight * 1000) / 1000
  };
  // 只有换货算抵扣：回收不冲减销售额，否则积分和提成基数会被这笔收购款压掉
  return Math.round(exchangeAmount * 100) / 100;
}

/* ================== 业绩分配 ================== */
// 注意：去掉了原有的 let _commissionList = []; 因为全局顶部已经声明过了，防止冲突报错
function distributeEvenly() {
  const n = _commissionList.length; if (!n) return;
  const nonPerf = mainIsNonPerfManager();
  // 店长不计个人业绩时，主谈那行不占份额，100% 全在销售之间分
  const total = nonPerf ? n : (1 + n);
  const base = Math.floor(10000 / total) / 100;
  for (let i = 0; i < n; i++) _commissionList[i].commission_rate = base;
  if (nonPerf && n > 1) {
    // 尾差补给最后一位，否则 3 人各 33.33 只有 99.99%，保存会被总额校验拦住
    const used = Math.round(base * (n - 1) * 100) / 100;
    _commissionList[n - 1].commission_rate = Math.round((100 - used) * 100) / 100;
  }
}

function getMainStaffId() { return document.getElementById('oStaffId')?.value || me.id || ''; }
function getMainStaffName() {
  const sid = String(getMainStaffId());
  const main = (_staffRows || []).find(s => String(s[S.sUserId]) === sid);
  return main ? (main[S.sName] || main.full_name || main.name || '未知') : '未知';
}

/* ---- 管理岗（店长/超管）个人业绩开关 ----
 * window._managerTakesPerf = true   → 店长亲自成单照样拿这单的个人提成（老规则）
 *                          = false  → 店长不计个人业绩，本单 100% 必须分给销售顾问（默认）
 * 开关存在 commission_settings.manager_take_personal，规则变了改配置即可，不动代码。
 */
function getStaffRoleById(uid) {
  const s = (_staffRows || []).find(x => String(x[S.sUserId]) === String(uid));
  return s ? String(s[S.sRole] || '') : '';
}
function isManageRole(role) { return ['店长', '超级管理员'].includes(String(role || '')); }
function mainIsNonPerfManager() { return !window._managerTakesPerf && isManageRole(getStaffRoleById(getMainStaffId())); }

// 把全部在职销售顾问一次性加进业绩分配（当班的那几位保留，其余的由店长手动删掉）
function seedAllSalesToCommission() {
  const mainId = String(getMainStaffId());
  let added = 0;
  (_staffRows || []).forEach(st => {
    const sid = String(st[S.sUserId]);
    if (!sid || st.is_active === false) return;
    if (String(st[S.sRole] || '') !== '销售顾问') return;
    if (sid === mainId) return;
    if (_commissionList.some(it => String(it.staff_user_id) === sid)) return;
    _commissionList.push({ staff_user_id: sid, commission_rate: 0 });
    added++;
  });
  return added;
}

function initCommission() { _commissionList = []; renderCommissionRows(); }

async function loadOrderCommissions(orderId) {
  try {
    const { data } = await db.from('order_staff_commissions').select('staff_user_id, commission_rate, role').eq('order_id', orderId).order('id', { ascending: true });
    if (data && data.length) {
      _commissionList = data.filter(c => c.role !== 'main').map(c => ({ staff_user_id: c.staff_user_id, commission_rate: parseFloat(c.commission_rate) || 0 }));
      renderCommissionRows(); return;
    }
  } catch (e) { console.warn('加载业绩分配失败', e); }
  initCommission();
}

function renderCommissionRows() {
  const container = document.getElementById('commissionContainer'); if (!container) return;
  container.innerHTML = '';
  const nonPerfMain = mainIsNonPerfManager();
  const mainStaffName = getMainStaffName();

  // 模式提示 + 按钮显隐
  const hintEl = document.getElementById('commissionModeHint');
  if (hintEl) hintEl.textContent = nonPerfMain
    ? '（接待顾问是店长/超管：不计本单个人业绩，100% 分给当班销售，可删掉不在班的）'
    : '（多人分业绩：新增后自动按人数均分，特殊情况可手动改比例）';
  const btnAll = document.getElementById('btnAllSales');
  if (btnAll) btnAll.style.display = nonPerfMain ? 'inline-block' : 'none';
  
  const mainRow = document.createElement('div');
  mainRow.className = 'commission-row commission-row-main';
  mainRow.style.cssText = 'display:flex; gap:6px; align-items:center; margin-bottom:6px;';
  mainRow.innerHTML = nonPerfMain ? `
    <div style="flex:2; padding:5px; border:1px solid var(--line-2); border-radius:6px; font-size:13px; background:var(--bg-3); color:var(--text-2);">${esc(mainStaffName)}</div>
    <div style="flex:1; padding:5px; border:1px solid var(--line-2); border-radius:6px; font-size:13px; background:var(--bg-3); color:var(--text-5); text-align:center;">不计</div>
    <div style="flex:1; padding:5px; font-size:12px; color:var(--text-5);">管理岗·只算全店业绩</div>
    <div style="flex:0 0 28px;"></div>
  ` : `
    <div style="flex:2; padding:5px; border:1px solid var(--line-2); border-radius:6px; font-size:13px; background:var(--bg-3); color:var(--text-2);">${esc(mainStaffName)}</div>
    <div style="position:relative; flex:1;">
      <input type="number" class="cm-rate-main" value="${(_commissionList.length === 0) ? 100 : ''}" readonly style="width:100%; padding:5px; padding-right:18px; border:1px solid var(--line-2); border-radius:6px; font-size:13px; background:var(--bg-3); color:var(--text-2);">
      <span style="position:absolute; right:6px; top:50%; transform:translateY(-50%); color:var(--text-5); font-size:12px; pointer-events:none;">%</span>
    </div>
    <div style="flex:1; padding:5px; font-size:13px; color:var(--brand); font-weight:600;">主谈</div>
    <div style="flex:0 0 28px;"></div>
  `;
  container.appendChild(mainRow);

  _commissionList.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'commission-row';
    row.style.cssText = 'display:flex; gap:6px; align-items:center; margin-bottom:6px;';
    row.innerHTML = `
      <select class="cm-staff" data-index="${index}" style="flex:2; padding:5px; border:1px solid var(--line-2); border-radius:6px; font-size:13px;">
        ${getAssistStaffOptions(item.staff_user_id, index)}
      </select>
      <div style="position:relative; flex:1;">
        <input type="number" class="cm-rate" data-index="${index}" value="${item.commission_rate}" min="0" max="100" step="0.01" style="width:100%; padding:5px; padding-right:18px; border:1px solid var(--line-2); border-radius:6px; font-size:13px;" placeholder="比例">
        <span style="position:absolute; right:6px; top:50%; transform:translateY(-50%); color:var(--text-5); font-size:12px; pointer-events:none;">%</span>
      </div>
      <div style="flex:1; padding:5px; font-size:13px; color:var(--text-2);">${nonPerfMain ? '分业绩' : '协助'}</div>
      <button type="button" class="cm-remove" data-index="${index}" title="删除该行" style="padding:4px 10px; color:var(--danger); border:1px solid #fca5a5; background:var(--white); border-radius:6px; cursor:pointer;">×</button>
    `;
    container.appendChild(row);
  });

  const assistTotal = _commissionList.reduce((s, it) => s + (parseFloat(it.commission_rate) || 0), 0);
  const mainRate = nonPerfMain ? 0 : Math.round((100 - assistTotal) * 100) / 100;
  const mainRateInput = mainRow.querySelector('.cm-rate-main'); if (mainRateInput) mainRateInput.value = mainRate;

  const sumEl = document.getElementById('commissionSum');
  if (sumEl) {
    const totalPct = nonPerfMain ? assistTotal : mainRate + assistTotal;
    const ok = Math.abs(totalPct - 100) <= 0.01;
    sumEl.textContent = `业绩合计：${totalPct.toFixed(2)}%`;
    sumEl.style.color = ok ? '#1e8e3e' : '#d93025';
  }
  const errorEl = document.getElementById('commissionError');
  if (errorEl) {
    const totalPct = nonPerfMain ? assistTotal : mainRate + assistTotal;
    if (Math.abs(totalPct - 100) > 0.01) {
      errorEl.textContent = nonPerfMain
        ? `销售分配合计 ${assistTotal.toFixed(2)}%，必须等于 100%（店长不计个人业绩）`
        : `业绩比例总和为 ${totalPct.toFixed(2)}%，必须等于 100%`;
      errorEl.style.display = 'block';
    } else if (nonPerfMain && _commissionList.length === 0) {
      errorEl.textContent = '店长不计个人业绩，请点「+ 全部销售」把业绩分给销售顾问';
      errorEl.style.display = 'block';
    } else { errorEl.style.display = 'none'; }
  }
}

function getAssistStaffOptions(selectedId, currentIndex) {
  const mainStaffId = String(getMainStaffId());
  const blockManage = !window._managerTakesPerf; // 店长不计个人业绩时，管理岗不参与分配
  let html = `<option value="">--选择顾问--</option>`;
  (_staffRows || []).forEach(staff => {
    const sid = String(staff[S.sUserId]); if (!sid || staff.is_active === false || sid === mainStaffId) return;
    if (blockManage && isManageRole(staff[S.sRole])) return;
    if (_commissionList.some((it, j) => j !== currentIndex && String(it.staff_user_id) === sid)) return;
    html += `<option value="${sid}" ${sid === String(selectedId) ? 'selected' : ''}>${esc(staff[S.sName] || staff.full_name || '未知')}</option>`;
  });
  return html;
}

function bindCommissionEvents() {
  const container = document.getElementById('commissionContainer'); if (!container) return;
  
  document.getElementById('btnAddCommission')?.addEventListener('click', () => { _commissionList.push({ staff_user_id: '', commission_rate: 0 }); distributeEvenly(); renderCommissionRows(); });
  document.getElementById('btnAllSales')?.addEventListener('click', () => {
    const added = seedAllSalesToCommission();
    if (!added) { toast('所有在职销售顾问都已在分配列表里了', 'warning'); return; }
    distributeEvenly(); renderCommissionRows();
    toast(`已加入 ${added} 位销售，按人数均分（不在班的点 × 删掉即可）`, 'success');
  });
  document.getElementById('btnEvenCommission')?.addEventListener('click', () => { distributeEvenly(); renderCommissionRows(); });
  
  container.addEventListener('change', (e) => {
    const idx = e.target.dataset.index; if (idx === undefined) return;
    if (e.target.classList.contains('cm-staff')) _commissionList[idx].staff_user_id = e.target.value;
    else if (e.target.classList.contains('cm-rate')) _commissionList[idx].commission_rate = parseFloat(e.target.value) || 0;
    renderCommissionRows();
  });

  container.addEventListener('click', (e) => {
    if (e.target.classList.contains('cm-remove')) {
      _commissionList.splice(parseInt(e.target.dataset.index), 1);
      distributeEvenly(); renderCommissionRows();
    }
  });
  
  document.getElementById('oStaffId')?.addEventListener('change', () => {
    // 换成店长/超管接待时，自动把全部销售挂上并均分，省得每次手点
    if (mainIsNonPerfManager() && _commissionList.length === 0) {
      const added = seedAllSalesToCommission();
      distributeEvenly();
      if (added) toast(`店长不计个人业绩，已把本单业绩默认分给 ${added} 位销售，请按当班情况删减`, 'warning');
    }
    renderCommissionRows();
  });
}

const staffSel = document.getElementById('oStaffId');
if (staffSel) staffSel.onchange = () => { renderCommissionRows(); };

function getCommissionData(orderTotalAmount) {
  const total = parseFloat(orderTotalAmount) || 0;
  const mainStaffId = getMainStaffId();
  if (!mainStaffId) { toast('请先选择接待顾问', 'error'); return null; }

  const nonPerfMain = mainIsNonPerfManager();
  if (nonPerfMain && _commissionList.length === 0) {
    toast('店长/超管不计个人业绩，请把本单业绩分配给销售顾问（可点「+ 全部销售」）', 'error');
    return null;
  }

  const seen = new Set([String(mainStaffId)]);
  for (const it of _commissionList) {
    if (!it.staff_user_id) { toast('请为每位协助者选择顾问', 'error'); return null; }
    if ((parseFloat(it.commission_rate) || 0) <= 0) { toast('每位协助者比例必须大于 0', 'error'); return null; }
    if (seen.has(String(it.staff_user_id))) { toast('同一位顾问不能重复分配业绩', 'error'); return null; }
    if (nonPerfMain && isManageRole(getStaffRoleById(it.staff_user_id))) { toast('店长/超管不计个人业绩，不能出现在分配列表里', 'error'); return null; }
    seen.add(String(it.staff_user_id));
  }

  const assistTotal = _commissionList.reduce((s, it) => s + (parseFloat(it.commission_rate) || 0), 0);
  const mainRate = nonPerfMain ? 0 : Math.round((100 - assistTotal) * 100) / 100;
  if (!nonPerfMain && mainRate <= 0) { toast('主谈比例必须大于 0，请调整协助者比例', 'error'); return null; }
  const totalPct = nonPerfMain ? assistTotal : mainRate + assistTotal;
  if (Math.abs(totalPct - 100) > 0.01) { toast(`业绩比例总和必须等于 100%（当前 ${totalPct.toFixed(2)}%）`, 'error'); return null; }

  let assistAllocated = 0;
  const _nameOf = (uid) => {
    const m = (_staffRows || []).find(s => String(s[S.sUserId]) === String(uid));
    return m ? (m[S.sName] || m.full_name || m.name || '') : '';
  };
  const assistResult = _commissionList.map((it, i) => {
    const rate = parseFloat(it.commission_rate) || 0;
    let amount = Math.round(total * rate / 100 * 100) / 100;
    // 店长不计业绩时总额必须全部分完：尾差（分币）落到最后一行，避免凭空少几毛
    if (nonPerfMain && i === _commissionList.length - 1) amount = Math.round((total - assistAllocated) * 100) / 100;
    assistAllocated = Math.round((assistAllocated + amount) * 100) / 100;
    return { staff_user_id: it.staff_user_id, staff_name: _nameOf(it.staff_user_id), commission_rate: rate, role: 'assist', commission_amount: amount };
  });

  // 店长不计个人业绩：不写 main 行，这张单在业绩表里就不归店长个人
  if (nonPerfMain) return assistResult;

  return [{ staff_user_id: mainStaffId, staff_name: _nameOf(mainStaffId), commission_rate: mainRate, role: 'main', commission_amount: Math.round((total - assistAllocated) * 100) / 100 }, ...assistResult];
}

/* ================== 修改商品明细 ================== */
async function openEditOrderItems(orderId) {
  if (!isAdmin()) { toast('仅限店长/超管修改', 'error'); return; }
  
  const { data: orderInfo, error: orderErr } = await db.from('orders').select('id, status').eq('id', orderId).maybeSingle();
  if (orderErr || !orderInfo) { toast('读取订单信息失败', 'error'); return; }
  if (['已完成', '已取消'].includes(normStatus(orderInfo.status))) { toast(`订单【${normStatus(orderInfo.status)}】，禁止修改商品明细`, 'error'); return; }

  const { data: items, error } = await db.from('order_items').select('*').eq('order_id', orderId).order('id');
  if (error || !items || items.length === 0) { toast('未找到商品明细', 'error'); return; }
  
  const html = items.map((it, index) => `
    <div style="background:#fafafa; padding:12px; border-radius:8px; margin-bottom:12px; border:1px solid var(--line-3);">
      <div style="font-weight:600; font-size:13px; margin-bottom:8px; color:var(--brand);">商品 ${index + 1}</div>
      <div class="fg oi-name-wrap" style="margin-bottom:8px; position:relative;">
        <label>商品名称</label>
        <div style="display:flex;">
          <input type="text" class="edit-oi-name oi-name" data-id="${it.id}" value="${esc(it.product_name)}" placeholder="可直接输入，或点右侧▼从商品字典选" style="padding:8px; border:1px solid var(--line-2); border-radius:6px 0 0 6px; border-right:none; width:100%;" ondblclick="renderProductPicker(this)">
          <button type="button" onclick="renderProductPicker(this)" style="padding:0 12px; background:var(--bg-2); border:1px solid var(--line-2); border-radius:0 6px 6px 0; cursor:pointer; color:var(--text-2); font-size:12px; white-space:nowrap;">▼ 选</button>
        </div>
        <div class="product-picker-panel" style="display:none; position:absolute; z-index:9999; top:100%; left:0; background:var(--white); border:1px solid var(--line-2); border-radius:8px; box-shadow:0 4px 12px rgba(0,0,0,0.15); width:max(240px,100%); padding:10px; margin-top:4px;"></div>
      </div>
      <div class="fg" style="margin-bottom:8px;"><label>商品牌仔/模号</label><input type="text" class="edit-oi-model" data-id="${it.id}" value="${esc(it.product_moldno || '')}" style="padding:8px; border:1px solid var(--line-2); border-radius:6px; width:100%;"></div>
      <div style="font-size:12px; color:var(--text-6); display:flex; gap:12px; background:var(--white); padding:6px 10px; border-radius:4px; border:1px dashed var(--line-3);">
        <span>数量: <b>${it.quantity}</b></span><span>单价: <b>¥${it.unit_price}</b></span><span>小计: <b style="color:var(--danger);">¥${it.subtotal}</b></span>${it.pricing_mode === 'weight' ? `<span>克重: <b>${it.weight_gram}g</b></span>` : ''}
      </div>
    </div>
  `).join('');

  openFormDrawer({
    title: '✏️ 修改商品资料 (仅限名称/模号)', submitText: '保存修改', accent: '#1a73e8',
    onConfirm: async () => {
      const inputsName = document.querySelectorAll('.edit-oi-name');
      const inputsModel = document.querySelectorAll('.edit-oi-model');
      const updates = [];
      for (let i = 0; i < inputsName.length; i++) {
        updates.push({ id: inputsName[i].getAttribute('data-id'), product_name: inputsName[i].value.trim(), product_moldno: inputsModel[i].value.trim() || null });
      }
      if (updates.some(u => !u.product_name)) { toast('商品名称不能为空', 'error'); return; }

      const fails = [];
      for (const item of updates) {
        const { error } = await db.from('order_items').update({ product_name: item.product_name, product_moldno: item.product_moldno }).eq('id', item.id);
        if (error) fails.push(error.message);
      }
      closeFormDrawer();
      if (fails.length) toast(`有 ${fails.length} 条商品保存失败：${fails[0]}`, 'error');
      else toast('商品信息修改成功', 'success');
      loadOrders();
    },
    body: `<div style="background:var(--warn-bg); color:var(--warn); padding:10px 12px; border-radius:8px; margin-bottom:16px; font-size:12px; line-height:1.5;">💡 为保证财务准确，此处<b>仅允许修改商品名称和模号</b>。如需修改金额、数量或抵扣，请先取消该订单后重新开单。</div><div>${html}</div>`
  });
}

/* ================== 双端自适应客户搜索 ================== */
// 注意：使用 window._custSearchTimer 避免与其他文件的 let 产生语法冲突
window.handleCustSearchFocus = function(input) {
  const isMobile = window.innerWidth <= 900 || 'ontouchstart' in window;
  if (isMobile) { input.blur(); openCustSearchPanel(); } 
  else {
    const drop = document.getElementById('oCustDropPc');
    if (drop) {
      drop.style.display = 'block';
      if (!drop.innerHTML.trim()) searchCustData('', 'pc');
    }
  }
};

window.debounceCustSearch = function(kw) {
  clearTimeout(window._custSearchTimer);
  window._custSearchTimer = setTimeout(() => {
    // 浮层开着就一律按 mobile 渲染，否则宽屏下会把结果渲染到浮层背后被遮住的 PC 下拉里
    const inOverlay = !!document.getElementById('custPickOverlay');
    const isMobile = inOverlay || window.innerWidth <= 900 || 'ontouchstart' in window;
    searchCustData(kw, isMobile ? 'mobile' : 'pc');
  }, 300);
};

// 上一次的搜索结果留在内存里，补完称谓要就地重绘，不必再查一次接口
let _lastCustKw = '', _lastCustData = null;

async function searchCustData(kw, mode) {
  // PostgREST 的 or 表达式用 , . ( ) 等字符做语法分隔，用户输入里带这些会破坏过滤条件，
  // 必须先剥掉再拼接（与 app-customer.js、公海搜索保持一致的处理方式）。
  const safe = String(kw || '').trim().replace(/[(),.!*%]/g, '');
  let q = db.from(S.cust).select('id, name, phone, member_card_no, current_points, gender').eq('is_deleted', false).limit(50);
  if (safe) q = q.or(`${S.cName}.ilike.%${safe}%,${S.cPhone}.ilike.%${safe}%,member_card_no.ilike.%${safe}%`);
  if (isSales()) q = q.eq(S.cOwner, me.id);
  
  const { data } = await q;
  _lastCustKw = safe; _lastCustData = data || [];
  if (mode === 'pc') renderPcDrop(data, safe);
  else renderMobilePanel(data, safe);
}

/** 客户名后面的称谓徽标：已有称谓显示品牌色标签，缺失显示「补称谓」可点标签
 *  统计过客户表里 gender 空着一大把，销售开单时就地补最快，不用再跑客户页。
 */
function _custSfxBadge(c, mode) {
  const sfx = custPickSuffix(c);
  if (sfx) {
    return `<span style="font-weight:normal;font-size:12px;color:var(--brand);background:var(--brand-bg);border-radius:4px;padding:1px 6px;margin-left:6px;">${sfx}</span>`;
  }
  if (/(先生|女士|小姐|太太|老板)$/.test(c[S.cName] || '')) return '';
  return `<span onclick="event.stopPropagation();quickSetGender('${c.id}','${mode}')" style="font-weight:normal;font-size:12px;color:#b25000;background:#fff3e0;border:1px dashed #f0b37e;border-radius:4px;padding:1px 6px;margin-left:6px;cursor:pointer;">补称谓</span>`;
}

/** 就地补称谓：把下拉替换成「先生 / 女士」两个按钮，选完直接存库并重绘列表 */
window.quickSetGender = function (custId, mode) {
  const host = mode === 'pc' ? document.getElementById('oCustDropPc') : document.getElementById('custSearchList');
  if (!host) return;
  const row = (_lastCustData || []).find(x => String(x.id) === String(custId));
  const nm = row ? (row[S.cName] || '') : '';
  host.innerHTML = `
    <div style="padding:14px;">
      <div style="font-size:13px;color:var(--text-7);margin-bottom:10px;">给「${esc(nm || '该客户')}」补一个称谓</div>
      <div style="display:flex;gap:8px;">
        <button class="btn-primary" style="flex:1;padding:10px;font-size:14px;" onclick="saveCustGender('${custId}','男','${mode}')">先生</button>
        <button class="btn-primary" style="flex:1;padding:10px;font-size:14px;background:#d6336c;border-color:#d6336c;" onclick="saveCustGender('${custId}','女','${mode}')">女士</button>
        <button class="btn-secondary" style="padding:10px 14px;font-size:14px;" onclick="closeCustGenderPanel('${mode}')">返回</button>
      </div>
    </div>`;
};

/** 关闭补称谓面板，回到刚才那份搜索结果 */
window.closeCustGenderPanel = function (mode) {
  if (mode === 'pc') renderPcDrop(_lastCustData, _lastCustKw);
  else renderMobilePanel(_lastCustData, _lastCustKw);
};

window.saveCustGender = async function (custId, gender, mode) {
  try {
    const { error } = await db.from(S.cust).update({ gender }).eq('id', custId);
    if (error) throw error;
    const row = (_lastCustData || []).find(x => String(x.id) === String(custId));
    if (row) row.gender = gender;
    toast(`已补上称谓：${gender === '男' ? '先生' : '女士'}`, 'success');
  } catch (e) {
    toast('补称谓失败：' + (e && e.message ? e.message : e), 'error');
  }
  closeCustGenderPanel(mode);
};

function renderPcDrop(data, kw = '') {
  const drop = document.getElementById('oCustDropPc'); if (!drop) return;
  if (!data || !data.length) {
    drop.innerHTML = `<div style="padding:15px; text-align:center; font-size:13px;"><div style="color:var(--text-5); margin-bottom:10px;">未找到匹配客户</div><button class="btn-primary" style="padding:6px 16px; font-size:13px;" onclick="event.stopPropagation(); quickAddCustInDrop('${jsAttr(kw)}', event)">+ 立即新建客户</button></div>`;
    return;
  }
  drop.innerHTML = data.map(c => {
    // 回填输入框保持原样「姓名 (手机)」，称谓只做下拉里的可读提示 + 缺失提醒
    const text = `${c[S.cName] || '未命名'} (${c[S.cPhone] || '无手机'})`;
    return `<div onclick="selectCustItem('${c.id}', '${jsAttr(text)}', ${c.current_points || 0})" style="padding:10px;border-bottom:1px solid var(--line-3);cursor:pointer;" onmouseover="this.style.background='#f5f5f5'" onmouseout="this.style.background='#fff'">
      <div style="font-weight:600;font-size:14px;color:var(--text-8);">${esc(c[S.cName] || '未命名')}${_custSfxBadge(c, 'pc')}<span style="font-weight:normal;color:var(--text-7);font-size:13px;margin-left:6px;">${esc(c[S.cPhone] || '')}</span></div>
      <div style="font-size:12px;color:var(--text-6);margin-top:2px;">${c.member_card_no ? '卡号：'+esc(c.member_card_no) : ''}<span style="color:var(--warn);float:right;font-weight:600;">🪙 ${c.current_points || 0} 分</span></div>
    </div>`;
  }).join('');
}

window.openCustSearchPanel = function() {
  // 不能复用全局侧滑抽屉 #searchModal：新建订单表单本身就住在那儿（openOrderModal 用的同一个抽屉），
  // 借用它会把订单表单的 innerHTML 整个换掉，客户一选完调用 closeSearchModal 就把订单也关了。
  // 这里单独挂一层全屏浮层，订单表单原样留在下面，互不影响。
  const old = document.getElementById('custPickOverlay');
  if (old) old.remove();

  const ov = document.createElement('div');
  ov.id = 'custPickOverlay';
  ov.style.cssText = 'position:fixed;inset:0;z-index:1300;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;';
  ov.innerHTML = `
    <div style="background:var(--white,#fff);width:100%;max-height:88vh;border-radius:16px 16px 0 0;display:flex;flex-direction:column;overflow:hidden;">
      <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--line-3,#eee);">
        <div style="font-weight:600;font-size:15px;">🔍 选择客户</div>
        <div onclick="closeCustSearchPanel()" style="font-size:24px;line-height:1;color:var(--text-6,#888);cursor:pointer;padding:0 6px;">×</div>
      </div>
      <div style="padding:12px 16px 0;">
        <input type="text" id="custSearchKw" placeholder="输入姓名 / 手机号 / 会员卡号" autocomplete="off" oninput="debounceCustSearch(this.value)" style="width:100%;box-sizing:border-box;padding:12px;border:1px solid var(--brand,#1a73e8);border-radius:8px;font-size:15px;background:#f4f8fe;outline:none;">
      </div>
      <div id="custSearchList" style="flex:1;overflow-y:auto;padding:8px 16px 20px;"><div class="empty-state" style="padding:24px;text-align:center;color:var(--text-5,#999);font-size:13px;">加载客户中...</div></div>
    </div>`;
  document.body.appendChild(ov);
  setTimeout(() => document.getElementById('custSearchKw')?.focus(), 60);
  searchCustData('', 'mobile');
};

window.closeCustSearchPanel = function() {
  const ov = document.getElementById('custPickOverlay');
  if (ov) ov.remove();
};

function renderMobilePanel(data, kw = '') {
  const listEl = document.getElementById('custSearchList'); if (!listEl) return;
  if (!data || !data.length) {
    listEl.innerHTML = `<div class="empty-state" style="padding:30px 10px;"><div class="empty-text" style="color:var(--text-5); margin-bottom:15px;">未找到匹配客户</div><button class="btn-primary" style="padding:10px 20px; font-size:14px;" onclick="event.stopPropagation(); quickAddCustInMobile('${jsAttr(kw)}', event)">+ 立即新建客户</button></div>`;
    return;
  }
  listEl.innerHTML = data.map(c => {
    const text = `${c[S.cName] || '未命名'} (${c[S.cPhone] || '无手机'})`;
    return `<div onclick="selectCustItem('${c.id}', '${jsAttr(text)}', ${c.current_points || 0}, true)" style="padding:14px; border-bottom:1px solid var(--line-3); cursor:pointer;">
      <div style="font-weight:600; font-size:15px; color:var(--text-8);">${esc(c[S.cName] || '未命名')}${_custSfxBadge(c, 'mobile')}<span style="font-weight:normal; color:var(--text-7); font-size:13px; margin-left:6px;">${esc(c[S.cPhone] || '')}</span></div>
      <div style="font-size:12px; color:var(--text-6); margin-top:4px;">${c.member_card_no ? '卡号：'+esc(c.member_card_no) : ''}<span style="color:var(--warn); float:right; font-weight:600;">🪙 ${c.current_points || 0} 分</span></div>
    </div>`;
  }).join('');
}

window.selectCustItem = function(id, text, points, isMobile = false) {
  const idEl = document.getElementById('oCustId'); if (idEl) idEl.value = id;
  
  const input = document.getElementById('oCustSearch');
  if (input) { input.value = text; input.style.color = '#333'; }
  
  const drop = document.getElementById('oCustDropPc');
  if (drop) drop.style.display = 'none';
  if (isMobile) {
    // 只关选中客户用的浮层，绝不能 closeSearchModal —— 那会把订单表单一起关掉
    const overlay = document.getElementById('custPickOverlay');
    if (overlay) overlay.remove();
    else closeSearchModal();
  }

  const hint = document.getElementById('oCustPointsHint');
  const availEl = document.getElementById('oAvailablePoints');
  if (hint && availEl) {
    hint.textContent = `该客户当前可用积分：${points}`;
    hint.style.display = 'block';
    availEl.textContent = points;
  }
  calcOrderTotal();
};

document.addEventListener('click', function(e) {
  const drop = document.getElementById('oCustDropPc');
  const input = document.getElementById('oCustSearch');
  if (drop && drop.style.display === 'block' && !e.target.closest('#oCustSearch') && !e.target.closest('#oCustDropPc')) {
    drop.style.display = 'none';
    if (!document.getElementById('oCustId')?.value && input && input.value.trim() !== '') input.value = '';
  }
});

/* ================== 原地快速新建客户 ================== */
window.quickAddCustInDrop = function(phoneKw) {
  const drop = document.getElementById('oCustDropPc');
  if (!drop) return;
  drop.style.display = 'block';
  
  const numStr = String(phoneKw || '').replace(/\D/g, '');
  const phoneVal = /^1\d{10}$/.test(numStr) ? numStr : '';
  
  drop.innerHTML = `
    <div style="padding:15px;">
      <div style="font-weight:600; margin-bottom:10px; font-size:13px; color:var(--brand);">快速新建客户</div>
      <input id="quickNewNamePc" placeholder="输入客户姓名 *" style="width:100%; padding:8px; margin-bottom:8px; border:1px solid var(--line-2); border-radius:4px; font-size:13px; outline:none;">
      <input id="quickNewPhonePc" placeholder="输入手机号" value="${phoneVal}" style="width:100%; padding:8px; margin-bottom:12px; border:1px solid var(--line-2); border-radius:4px; font-size:13px; outline:none;">
      <div style="display:flex; gap:8px;">
        <button class="btn-primary" style="flex:1; padding:8px; font-size:13px;" onclick="submitQuickNewCust('pc', event)">保存并选中</button>
        <button class="btn-secondary" style="padding:8px; font-size:13px;" onclick="document.getElementById('oCustDropPc').style.display='none'">取消</button>
      </div>
      <div style="margin-top:8px;font-size:11px;color:var(--text-6);line-height:1.6;">
        搜不到不代表库里没有：客户可能归属其他同事，或已在回收站。
        <span onclick="openSearchCustomerModal('search', document.getElementById('quickNewPhonePc')?.value)" style="color:var(--brand);cursor:pointer;text-decoration:underline;">📞 先查一下是否已有</span>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('quickNewNamePc')?.focus(), 50);
};

window.quickAddCustInMobile = function(phoneKw) {
  const listEl = document.getElementById('custSearchList');
  if (!listEl) return;
  
  const numStr = String(phoneKw || '').replace(/\D/g, '');
  const phoneVal = /^1\d{10}$/.test(numStr) ? numStr : '';
  
  listEl.innerHTML = `
    <div style="padding:15px;">
      <div style="font-weight:600; margin-bottom:12px; font-size:15px; color:var(--brand);">快速新建客户</div>
      <div class="fg"><label>姓名 *</label><input id="quickNewNameMobile" placeholder="输入姓名" style="padding:12px; font-size:15px;"></div>
      <div class="fg"><label>手机号</label><input id="quickNewPhoneMobile" placeholder="输入手机号" value="${phoneVal}" style="padding:12px; font-size:15px;"></div>
      <div style="display:flex; gap:10px; margin-top:20px;">
        <button class="btn-primary" style="flex:1; padding:12px; font-size:15px;" onclick="submitQuickNewCust('mobile', event)">保存并选中</button>
        <button class="btn-secondary" style="flex:1; padding:12px; font-size:15px;" onclick="openCustSearchPanel()">返回搜索</button>
      </div>
      <div style="margin-top:12px;font-size:12px;color:var(--text-6);line-height:1.6;">
        搜不到不代表库里没有：客户可能归属其他同事，或已在回收站。
        <span onclick="openSearchCustomerModal('search', document.getElementById('quickNewPhoneMobile')?.value)" style="color:var(--brand);cursor:pointer;text-decoration:underline;">📞 先查一下是否已有</span>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('quickNewNameMobile')?.focus(), 100);
};

window.submitQuickNewCust = async function(mode) {
  const nameInput = document.getElementById(mode === 'pc' ? 'quickNewNamePc' : 'quickNewNameMobile');
  const phoneInput = document.getElementById(mode === 'pc' ? 'quickNewPhonePc' : 'quickNewPhoneMobile');
  if (!nameInput || !phoneInput) return;
  
  const name = nameInput.value.trim();
  const phone = phoneInput.value.trim();
  
  if (!name) return toast('请填写客户姓名', 'error');
  if (phone && !/^1[3-9]\d{9}$/.test(phone)) return toast('手机号格式不正确', 'error');
  
  const btn = document.querySelector(mode === 'pc' ? '#oCustDropPc .btn-primary' : '#custSearchList .btn-primary');
  if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }
  const restoreBtn = () => { if (btn) { btn.disabled = false; btn.textContent = '保存并选中'; } };

  // customers.phone 上有唯一约束 uniq_customers_phone，软删除的客户也继续占着这个号；
  // 而销售受 RLS 限制看不到别人名下的客户，所以"搜不到"不等于"库里没有"，直接 insert 必撞。
  // 先用云函数按手机号查一次（service_role，能跨归属），把三种情况分开处理。
  if (phone) {
    try {
      const chk = await callEdgeFn('search_customer_by_phone', { phone });
      const hit = chk && chk.data;
      if (hit) {
        restoreBtn();
        if (hit.is_deleted) {
          // 回收站入口和恢复按钮都是管理员权限，销售只能找店长
          const canRestore = typeof isAdmin === 'function' && isAdmin();
          return toast(canRestore
            ? `手机号 ${phone} 是已删除客户「${hit.name || ''}」，请到「系统设置 - 数据回收站」恢复后再开单`
            : `手机号 ${phone} 曾在「${hit.name || ''}」名下建过档并已删除，请联系店长在回收站恢复`, 'error');
        }
        if (String(hit.owner_id) === String(me && me.id)) {
          toast(`该手机号已有你的客户「${hit.name || ''}」，已直接选中`, 'warning');
          selectCustItem(hit.id, `${hit.name || ''} (${hit.phone || ''})`, Number(hit.current_points || 0), mode === 'mobile');
          return;
        }
        return toast(`手机号 ${phone} 已存在，归属「${hit.owner_name || '其他同事'}」，请用「📞 手机号查客户」走临时接待`, 'error');
      }
    } catch (e) {
      // 查重失败不阻断建档，交给下面的唯一约束提示兜底
      console.warn('[submitQuickNewCust] 手机号查重失败', e);
    }
  }

  const payload = {
    name, phone: phone || null, owner_id: me.id,
    lifecycle: '潜客期', rfm: '未标注', is_deleted: false, created_at: new Date().toISOString()
  };
  
  const { data, error } = await db.from(S.cust).insert([payload]).select();
  
  if (error) {
    restoreBtn();
    const dup = /duplicate key|uniq_customers_phone/i.test(error.message || '');
    return toast('新建失败：' + (dup ? `手机号 ${phone} 已被占用（可能是已删除的客户），请联系店长到回收站确认` : error.message), 'error');
  }
  
  if (!data || !data[0]) {
    restoreBtn();
    return toast('新建失败：未返回客户数据', 'error');
  }

  const newCust = data[0];
  toast('客户创建成功', 'success');
  
  const text = `${newCust.name} (${newCust.phone || ''})`;
  selectCustItem(newCust.id, text, 0, mode === 'mobile');
};

/* ================== 订单导出 ================== */
let exportingOrder = false;

function openExportOrderModal() {
  openModal('导出订单', `
    <div style="margin-bottom:16px;">
      <label style="display:block; margin-bottom:6px; font-size:13px; font-weight:500; color:var(--text-8);">开始日期</label>
      <input type="date" id="expOrderDateFrom" style="width:100%; padding:10px; border:1px solid var(--line-2); border-radius:6px; outline:none;">
    </div>
    <div style="margin-bottom:16px;">
      <label style="display:block; margin-bottom:6px; font-size:13px; font-weight:500; color:var(--text-8);">结束日期</label>
      <input type="date" id="expOrderDateTo" style="width:100%; padding:10px; border:1px solid var(--line-2); border-radius:6px; outline:none;">
    </div>
    <div style="margin-bottom:20px; display:flex; align-items:center; gap:8px;">
      <input type="checkbox" id="expOnlyAuditPass" value="1" style="width:16px; height:16px; cursor:pointer;">
      <label for="expOnlyAuditPass" style="font-size:14px; color:var(--text-8); cursor:pointer;">只导出已审核通过订单</label>
    </div>
    <div style="color:var(--text-5); font-size:12px; margin-bottom:24px;">提示：日期留空则不限制日期范围，导出为 CSV 格式文件。</div>
    <div style="display:flex; gap:12px;">
      <button class="btn-secondary" style="flex:1; padding:12px;" onclick="closeModal()">取消</button>
      <button class="btn-primary" style="flex:2; padding:12px;" onclick="doExportOrder()">开始导出</button>
    </div>
  `);
}

async function doExportOrder() {
  if (exportingOrder) { toast("导出任务正在处理中，请不要重复点击", "warning"); return; }
  
  const dateFrom = document.getElementById('expOrderDateFrom')?.value || null;
  const dateTo = document.getElementById('expOrderDateTo')?.value || null;
  const onlyAuditPass = document.getElementById('expOnlyAuditPass')?.checked || false;

  toast('正在生成数据，请稍候...', 'warning');
  closeModal();
  exportingOrder = true;
  
  try {
    const session = await db.auth.getSession();
    const token = session?.data?.session?.access_token;
    if (!token) throw new Error('登录凭证失效');

    const res = await fetch(`${window.__app.SUPABASE_URL}/functions/v1/app_api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token, 'apikey': window.__app.SUPABASE_ANON_KEY },
      body: JSON.stringify({
        module: "orders", action: "export",
        dateFrom, dateTo, onlyAuditPass
      })
    });
    
    const data = await res.json();
    if (!res.ok || !data?.success) {
      toast("导出失败：" + (data?.error || data?.message || "请求异常"), "error");
      return;
    }
    
    const blob = new Blob([data.csvContent], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = data.filename;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast("订单导出成功", "success");
  } catch (e) {
    toast("导出调用异常：" + e.message, "error");
  } finally {
    exportingOrder = false;
  }
}

function checkOrderExportBtn() {
  const btn = document.getElementById("btnExportOrder");
  if (!btn) return;
  const r = window._currentUser?.role;
  btn.style.display = (r === "超级管理员" || r === "财务") ? "inline-block" : "none";
}
