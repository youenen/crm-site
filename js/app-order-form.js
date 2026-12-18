// ==========================================
// app-order-form.js - 开单表单
// 顾问选择、商品明细、商品字典、金额计算、提交、重置、转移顾问
// 2026-12-16 由 app-order.js 机械拆分：代码原样搬运，未改逻辑。
// ==========================================

// ================== 开单表单 ==================

async function fillAdvisorSelect() {
  const sel = document.getElementById('oStaffId');
  const hint = document.getElementById('oStaffHint');
  if (!sel || !hint) return;
  if (!_staffRows || !_staffRows.length) await loadStaffCache();
  
  sel.innerHTML = buildStaffOptions(null, { emptyLabel: '-- 请选择接待顾问 --', activeOnly: true });
  
  if (isAdmin()) {
    sel.disabled = false;
    hint.textContent = '管理员模式：请手动选择接待顾问';
  } else {
    sel.value = me ? me.id : '';
    sel.disabled = true;
    hint.textContent = '当前身份为销售顾问，接待人自动锁定为：' + (me ? me.name : '');
  }
}

async function openAddOrder(preselectCustId = null, orderId = null, isPreFilled = false, prefillItems = null) {
  try {
    const { data: sysCfgs } = await db.from('system_settings').select('key, value').in('key', [
      'points_deduct_rate', 'points_deduct_max_percent_piece', 'points_deduct_max_percent_weight',
      'points_deduct_max_percent_gold', 'audit_discount_piece', 'audit_discount_weight', 'order_max_round_amount'
    ]);
    (sysCfgs || []).forEach(r => {
      // 数值配置一律过范围校验：空串/脏值会让 Number() 得到 0 或 NaN，
      // NaN 参与任何比较都是 false，会让积分抵扣上限整体失效（可以无限抵扣）。
      const pct = (raw, def) => {
        const v = Number(raw);
        return (Number.isFinite(v) && v >= 0 && v <= 100) ? v : def;
      };
      if (r.key === 'points_deduct_rate') {
        const v = Number(r.value);
        if (Number.isFinite(v) && v > 0) _pointsDeductRate = v;
      }
      if (r.key === 'points_deduct_max_percent_piece') _pointsDeductMaxPercentPiece = pct(r.value, 50);
      if (r.key === 'points_deduct_max_percent_weight') _pointsDeductMaxPercentWeight = pct(r.value, 30);
      if (r.key === 'points_deduct_max_percent_gold') _pointsDeductMaxPercentGold = pct(r.value, 10);
      if (r.key === 'audit_discount_piece') { const v = Number(r.value); if (Number.isFinite(v) && v > 0 && v < 10) _auditDiscountPiece = v; }
      if (r.key === 'audit_discount_weight') { const v = Number(r.value); if (Number.isFinite(v) && v > 0) _auditDiscountWeight = v; }
      if (r.key === 'order_max_round_amount') {
        const v = parseFloat(r.value);
        _maxRoundAmount = Number.isFinite(v) && v >= 0 ? v : 50; // 0 = 不限制
      }
    });
  } catch (e) { console.warn('拉取积分配置失败', e); }

  // 店长/管理岗亲自成单时是否也拿这单的个人提成（配置在「提成点数配置」里）
  // 读不到（含列还没建）就按「不计个人业绩」处理，与业务默认口径一致
  try {
    const { data: cs, error: csErr } = await db.from('commission_settings').select('manager_take_personal').eq('id', 1).maybeSingle();
    window._managerTakesPerf = (!csErr && !!(cs && cs.manager_take_personal));
    if (csErr) console.warn('读取店长个人业绩开关失败，按「不计个人业绩」处理', csErr.message);
  } catch (e) { console.warn('读取店长个人业绩开关异常', e); window._managerTakesPerf = false; }

  let editData = null;
  if (orderId) {
    const { data: o } = await db.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (!o) { toast('订单不存在或已被删除', 'error'); return; }
    if (!['草稿', '已驳回'].includes(normStatus(o.status))) { toast('当前订单状态不可修改', 'error'); return; }
    if (isSales() && String(o.staff_user_id) !== String(me.id)) { toast('只能修改自己的订单', 'error'); return; }
    
    const { data: items } = await db.from('order_items').select('*').eq('order_id', orderId);
    editData = { ...o, items: items || [] };
    _currentEditingOrderId = orderId;
    _currentEditingOrderNo = o.order_no;
  }

  const title = editData ? (normStatus(editData.status) === '已驳回' ? '✏️ 修改被驳回订单' : '✏️ 修改草稿') : '新建订单';

  const modalHtml = `
    <div class="fg" style="position:relative;">
      <label>选择客户 *</label>
      <input type="text" id="oCustSearch" placeholder="输入姓名/手机/卡号搜索..." autocomplete="off" style="width:100%;padding:10px;border:1px solid var(--line-2);border-radius:6px;outline:none;" onfocus="handleCustSearchFocus(this)" oninput="debounceCustSearch(this.value)">
      <input type="hidden" id="oCustId">
      <div id="oCustDropPc" style="display:none;position:absolute;z-index:9999;width:100%;max-height:250px;overflow-y:auto;background:var(--white);border:1px solid var(--line-2);border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,0.15);top:100%;margin-top:4px;left:0;"></div>
      <div id="oCustPointsHint" style="font-size:11px;color:var(--brand);margin-top:4px;display:none;"></div>
    </div>
    
    <div class="fg" id="oStaffWrap">
      <label>接待顾问</label>
      <select id="oStaffId"></select>
      <div id="oStaffHint" style="font-size:11px;color:var(--brand);margin-top:4px;"></div>
      <div class="form-row" style="margin-top: 10px;">
        <label>业绩分配 <span id="commissionModeHint" style="font-size:11px;color:var(--brand);font-weight:normal;">（多人分业绩：新增后自动按人数均分，特殊情况可手动改比例）</span></label>
        <div id="commissionContainer" style="display:flex; flex-direction:column; margin-top:6px;"></div>
        <div style="display:flex; align-items:center; gap:10px; margin-top:6px; flex-wrap:wrap;">
          <button type="button" id="btnAddCommission" style="padding:4px 12px; font-size:13px; border:1px solid var(--brand); color:var(--brand); background:var(--white); border-radius:6px; cursor:pointer;">+ 添加分业绩</button>
          <button type="button" id="btnAllSales" style="display:none; padding:4px 12px; font-size:13px; border:1px solid var(--brand); color:var(--brand); background:var(--white); border-radius:6px; cursor:pointer;">+ 全部销售</button>
          <button type="button" id="btnEvenCommission" style="padding:4px 12px; border:1px solid var(--success-light); color:var(--success); background:var(--white); border-radius:6px; cursor:pointer;">一键均分</button>
          <span id="commissionSum" style="font-size:13px; font-weight:600; color:var(--success);">业绩合计：100.00%</span>
        </div>
        <div id="commissionError" style="color:var(--danger); font-size:12px; margin-top:4px; display:none;"></div>
      </div>
    </div>

    <div class="fg">
      <label>订单日期</label>
      <input id="oDate" type="date" value="${editData ? editData.order_date : todayLocal()}">
    </div>
    
    <div style="margin:16px 0 8px;font-weight:700;font-size:14px;">📦 商品明细</div>
    <div id="orderSimilarHint" style="display:none;margin-bottom:10px;padding:8px 12px;background:var(--brand-bg);border:1px solid var(--brand-bg-2);border-radius:8px;font-size:12px;color:var(--brand-dark);"></div>
    <div id="orderItemsContainer"></div>
    <button class="link-btn blue" style="margin-bottom:12px;" onclick="addOrderItemRow()">+ 添加商品</button>
    
    <div style="margin:16px 0 8px;padding:12px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <div style="font-weight:600;font-size:13px;color:#166534;">♻️ 旧料抵扣明细</div>
        <button type="button" class="link-btn green" onclick="addTradeInRow()" style="font-size:12px;">+ 添加旧料</button>
      </div>
      <div id="tradeInContainer"></div>
    </div>
    
    <div style="margin-top:16px;padding:12px;background:#fef7e0;border:1px solid #fde293;border-radius:8px;">
      <div style="font-weight:600;font-size:13px;color:var(--warn);margin-bottom:8px;display:flex;justify-content:space-between;">
        <span>🪙 积分抵现</span>
        <span style="font-size:12px;color:var(--text-6);font-weight:normal;">可用积分：<span id="oAvailablePoints" style="font-weight:600;color:var(--warn);">0</span></span>
      </div>
      <div class="fg-row">
        <div class="fg" style="margin:0;">
          <label>使用积分 (<span id="deductRateShow">${_pointsDeductRate}</span>积分=1元)</label>
          <input id="oUsePoints" type="number" min="0" step="1" value="${editData ? (editData.points_deducted || 0) : 0}" oninput="calcOrderTotal()">
        </div>
        <div class="fg" style="margin:0;">
          <label>抵扣金额(元)</label>
          <input id="oPointsDiscount" type="number" readonly value="${editData ? (editData.points_discount_amount || 0) : 0}" style="background:#f9f9f9;">
        </div>
      </div>
    </div>
    
    <div class="fg-row" style="margin-top:12px;padding-top:12px;border-top:1px dashed var(--line-3);">
      <div class="fg">
        <label>备注</label>
        <input id="oRemark" placeholder="选填" value="${editData ? esc(editData.remark || '') : ''}">
      </div>
      <div class="fg">
        <label>抹零方式</label>
        <select id="oRoundMode" onchange="onRoundModeChange()">
          <option value="none" ${!editData || !editData.rounding_strategy || editData.rounding_strategy === 'none' ? 'selected' : ''}>不抹零(保留小数)</option>
          <option value="down" ${editData && editData.rounding_strategy === 'down' ? 'selected' : ''}>向下取整·抹零(手动)</option>
          <option value="up" ${editData && editData.rounding_strategy === 'up' ? 'selected' : ''}>向上取整·进位(手动)</option>
          <option value="round" ${editData && editData.rounding_strategy === 'round' ? 'selected' : ''}>四舍五入(自动)</option>
        </select>
      </div>
    </div>

    <div class="fg-row" id="oRoundAmountWrap" style="${editData && (editData.rounding_strategy === 'down' || editData.rounding_strategy === 'up') ? '' : 'display:none;'}">
      <div class="fg">
        <label>抹零 / 进位金额(元)</label>
        <input id="oRoundAmount" type="text" min="0" value="${editData && (editData.rounding_strategy === 'down' || editData.rounding_strategy === 'up') ? Math.abs(editData.rounding_amount || 0) : 0}" oninput="formatMoneyInput(this,2);calcOrderTotal();">
      </div>
      <div class="fg"></div>
    </div>

    <div style="margin-top:12px; padding:10px 12px; background:var(--danger-bg); border:1px solid #fce4ec; border-radius:8px;">
      <label style="display:flex; align-items:center; gap:8px; margin:0; cursor:pointer;">
        <input type="checkbox" id="chkSpecialPrice" ${editData && editData.is_special_audit ? 'checked' : ''}>
        <span style="font-size:13px; color:var(--danger); font-weight:500;">🚨 特价审批订单（低折扣/大克减，需要店长审批）</span>
      </label>
    </div>

    <div style="text-align:right;margin-bottom:12px;">
      <div style="font-size:13px;color:var(--text-7);">商品原价：<span id="oOriginal" style="font-weight:600;">¥0.00</span></div>
      <div style="font-size:13px;color:var(--success);margin-top:4px;">旧金抵扣（换货）：<span id="oTradeShow" style="font-weight:600;">- ¥0.00</span></div>
      <div id="oRefundRow" style="font-size:13px;color:#f2994a;margin-top:4px;display:none;">返还客户现金：<span id="oRefundShow" style="font-weight:700;">¥0.00</span></div>
      <div style="font-size:13px;color:var(--danger);margin-top:4px;">抹零 / 进位：<span id="oRoundShow" style="font-weight:600;">- ¥0.00</span></div>
      <div style="font-size:13px;color:var(--brand);margin-top:4px;">提成业绩基数：<span id="oPerfBase" style="font-weight:700;">¥0.00</span><span style="font-size:11px;color:var(--text-6);margin-left:6px;">原价 − 换货抵扣（回收/积分/抹零不计入）</span></div>
    </div>

    <div class="fg" style="background:var(--danger-bg);padding:12px;border-radius:8px;border:1px solid #fce4ec;">
      <label style="color:var(--danger);font-weight:700;font-size:15px;margin-bottom:0;display:flex;justify-content:space-between;align-items:center;">
        <span id="oTotalLabel">订单实收：</span>
        <input id="oTotal" type="number" readonly style="width:120px;text-align:right;font-size:20px;font-weight:800;color:var(--danger);background:transparent;border:none;padding:0;">
      </label>
      <div id="oNegativeHint" style="display:none;font-size:12px;color:#b91c1c;font-weight:600;margin-top:6px;line-height:1.5;">⛔ 换货抵扣超过商品原价：多出的部分请把旧料行改成「回收」</div>
    </div>
    
    <div style="display:flex; gap:12px; margin-top:12px;">
      <button class="btn-secondary" style="flex:1; padding:12px; font-size:14px; border:1px solid var(--brand); color:var(--brand);" onclick="saveOrder('draft', this)">保存为草稿</button>
      <button class="btn-primary" style="flex:2; padding:12px; font-size:14px;" onclick="saveOrder('pending_review', this)">提交店长审核</button>
    </div>
  `;

  openSearchModal(title, modalHtml, async () => {
    if (editData) {
      _currentEditingOrderId = editData.id;
      _currentEditingOrderNo = editData.order_no;
    } else {
      _currentEditingOrderId = null;
      _currentEditingOrderNo = null;
    }
    
    await fillAdvisorSelect();

    resetOrderSimilarHint();
    const _oic = document.getElementById('orderItemsContainer');
    if (_oic && !_oic.dataset.simBound) {
      _oic.dataset.simBound = '1';
      _oic.addEventListener('input', scheduleOrderSimilarHint);
    }
    
    if (_prefillCustInfo) {
      const pc = _prefillCustInfo;
      const showText = pc.phoneVal ? `${pc.nameVal}（${pc.phoneVal}）` : pc.nameVal;
      selectCustItem(pc.id, showText, pc.pts, false);
      _prefillCustInfo = null;
    }
    
    if (editData) {
      const { data: cData } = await db.from(S.cust).select('*').eq('id', editData.customer_id).maybeSingle();
      if (cData) {
        const realPhone = cData[S.cPhone] || cData['mobile'] || cData['phone'];
        const showText = realPhone ? `${cData[S.cName] || '未命名'}（${realPhone}）` : (cData[S.cName] || '未命名');
        selectCustItem(cData.id, showText, cData.current_points || 0, false);
      }
      
      const staffSel = document.getElementById('oStaffId');
      if (staffSel) staffSel.value = editData.staff_user_id;

      if (editData.trade_in_details && Array.isArray(editData.trade_in_details)) {
        editData.trade_in_details.forEach(t => {
          addTradeInRow();
          const row = document.getElementById('tradeInContainer').lastElementChild;
          const typeEl = row.querySelector('.ti-type');
          if (typeEl) typeEl.value = t.type === 'recycle' ? 'recycle' : 'exchange';
          row.querySelector('.ti-purity').value = t.purity;
          row.querySelector('.ti-weight').value = t.weight;
          row.querySelector('.ti-discount').value = t.discount;
          row.querySelector('.ti-price').value = t.price;
          if (Number(t.roundOff) > 0) row.dataset.roundOff = String(Number(t.roundOff));
        });
      }

      bindCommissionEvents();
      document.getElementById('orderItemsContainer').innerHTML = '';
      _orderItemIdx = 0;
      
      editData.items.forEach(it => {
        addOrderItemRow();
        const row = document.getElementById(`oItem_${_orderItemIdx - 1}`);
        row.querySelector('.oi-name').value = it.product_name;
        row.querySelector('.oi-model').value = it.product_moldno || 'ZM';
        row.querySelector('.oi-mode').value = it.pricing_mode;

        if (it.pricing_mode === 'weight') {
          onPricingModeChange(row.querySelector('.oi-mode'));
          row.querySelector('.oi-gram').value = it.weight_gram || '';
          row.querySelector('.oi-gprice').value = it.unit_price || '';
          row.querySelector('.oi-gram-discount').value = it.gram_discount || 0;
          row.querySelector('.oi-labor').value = it.labor_cost || 0;
        } else {
          row.querySelector('.oi-qty').value = it.quantity || 1;
          row.querySelector('.oi-price').value = it.unit_price || '';
          row.querySelector('.oi-discount').value = it.discount_rate || 10;
        }
      });
      
      onOrderCustChange();
      await loadOrderCommissions(_currentEditingOrderId);
      calcOrderTotal();
    } else {
      addOrderItemRow();
      initCommission();
      bindCommissionEvents();

      // 同款快开：按原订单明细预填商品行
      if (Array.isArray(prefillItems) && prefillItems.length) {
        document.getElementById('orderItemsContainer').innerHTML = '';
        _orderItemIdx = 0;
        prefillItems.forEach(it => {
          addOrderItemRow();
          const row = document.getElementById(`oItem_${_orderItemIdx - 1}`);
          row.querySelector('.oi-name').value = it.product_name || '';
          row.querySelector('.oi-model').value = it.product_moldno || 'ZM';
          row.querySelector('.oi-mode').value = it.pricing_mode || 'piece';
          if (it.pricing_mode === 'weight') {
            onPricingModeChange(row.querySelector('.oi-mode'));
            row.querySelector('.oi-gram').value = it.weight_gram || '';
            row.querySelector('.oi-gprice').value = it.unit_price || '';
            row.querySelector('.oi-gram-discount').value = it.gram_discount || 0;
            row.querySelector('.oi-labor').value = it.labor_cost || 0;
          } else {
            row.querySelector('.oi-qty').value = it.quantity || 1;
            row.querySelector('.oi-price').value = it.unit_price || '';
            row.querySelector('.oi-discount').value = it.discount_rate || 10;
          }
        });
        updateRemoveButtons();
        calcOrderTotal();
      }

      if (preselectCustId && !isPreFilled) {
        const { data: cData } = await db.from(S.cust).select(S.cName, S.cPhone, 'current_points').eq('id', preselectCustId).maybeSingle();
        if (cData) {
          const showText = cData[S.cPhone] ? `${cData[S.cName] || '未命名'}（${cData[S.cPhone]}）` : (cData[S.cName] || '未命名');
          setTimeout(() => { selectCustItem(cData.id, showText, cData.current_points || 0, false); }, 350);
        }
      }
    }
  });
}

/* ================== 商品明细与计算 ================== */
function addOrderItemRow() {
  const c = document.getElementById('orderItemsContainer');
  if (!c) return;
  const idx = _orderItemIdx++;
  const div = document.createElement('div');
  div.id = `oItem_${idx}`;
  div.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-bottom:10px;padding:10px;background:#fafafa;border:1px solid #eee;border-radius:8px;';
  
  div.innerHTML = `
    <div class="fg oi-name-wrap" style="flex:2; min-width:140px; margin:0; position:relative;">
      <label>商品名称 *</label>
      <div style="display:flex;">
        <input class="oi-name" placeholder="单击编辑｜双击打开选择" style="border-radius:6px 0 0 6px; border-right:none; flex:1;" onclick="this.focus()" ondblclick="renderProductPicker(this)">
        <button type="button" onclick="renderProductPicker(this)" style="padding:0 12px; background:var(--bg-2); border:1px solid var(--line-2); border-radius:0 6px 6px 0; cursor:pointer; color:var(--text-2); font-size:12px;">▼ 选</button>
      </div>
      <div class="product-picker-panel" style="display:none; position:absolute; z-index:9999; top:100%; left:0; background:var(--white); border:1px solid var(--line-2); border-radius:8px; box-shadow:0 4px 12px rgba(0,0,0,0.15); width:max(200px, 100%); padding:10px; margin-top:4px;"></div>
    </div>

    <div class="fg" style="flex:1.5;min-width:120px;margin:0;">
      <label>商品牌仔/模号</label>
      <input class="oi-model" value="ZM" placeholder="中央模号 ZM…" onfocus="modelCaretEnd(this)" oninput="autoModeFromModel(this)">
    </div>
    <div class="fg" style="flex:1;min-width:110px;margin:0;">
      <label>计价方式</label>
      <select class="oi-mode" onchange="onPricingModeChange(this)">
        <option value="piece">计件</option>
        <option value="weight">计价(按克)</option>
      </select>
    </div>
    
    <div class="oi-piece-area" style="display:flex;gap:8px;">
      <div class="fg" style="margin:0;"><label>数量</label><input class="oi-qty" type="text" min="1" value="1" style="width:60px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>单价(元)</label><input class="oi-price" type="text" min="0" style="width:80px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>折扣(如8.5折填8.5)</label><input class="oi-discount" type="text" min="1" max="10" step="0.1" value="10" style="width:130px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
    </div>
    
    <div class="oi-weight-area" style="display:none;gap:8px;flex-wrap:wrap;">
      <div class="fg" style="margin:0;"><label>克重(g) *</label><input class="oi-gram" type="text" min="0" step="0.01" style="width:70px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>克单价(元/克) *</label><input class="oi-gprice" type="text" min="0" step="0.01" style="width:100px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>每克减(元)</label><input class="oi-gram-discount" type="text" min="0" step="0.01" value="0" style="width:80px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
      <div class="fg" style="margin:0;"><label>工费(元/件)</label><input class="oi-labor" type="text" min="0" step="0.01" value="0" style="width:90px;" oninput="formatMoneyInput(this);calcOrderTotal()"></div>
    </div>
    <button class="link-btn danger btn-remove-row" onclick="removeOrderItemRow(${idx})" style="display:none;">×</button>
  `;
  
  c.appendChild(div);
  updateRemoveButtons();
}

function updateRemoveButtons() {
  const rows = document.querySelectorAll('#orderItemsContainer > div[id^="oItem_"]');
  const btns = document.querySelectorAll('.btn-remove-row');
  const show = rows.length > 1;
  btns.forEach(b => b.style.display = show ? 'inline-block' : 'none');
}

function removeOrderItemRow(idx) {
  const r = document.getElementById(`oItem_${idx}`);
  if (r) { r.remove(); updateRemoveButtons(); calcOrderTotal(); }
}

/**
 * 牌仔/模号（编码）里带 F 的，这一行强制按克计价。
 * 门店实际口径：牌仔带 F 或 IF 的都是按克卖的（IF 里本身就含 F），
 * 所以只判断有没有字母 F，不区分大小写、忽略空格与全角。
 * 只做单向切换（切到按克），不反向把人家手动改的按克切回计件。
 */
function autoModeFromModel(input) {
  if (!input) return;
  const row = input.closest('[id^="oItem_"], [id^="asItem_"]');
  if (!row) return;
  const sel = row.querySelector('.oi-mode');
  if (!sel) return;
  const code = String(input.value || '').replace(/[Ｆｆ]/g, 'F').toUpperCase().replace(/[\s\-_/]/g, '');
  if (code.indexOf('F') < 0) return;
  if (sel.value === 'weight') return;
  sel.value = 'weight';
  sel.dispatchEvent(new Event('change'));   // 走各自原有的切换逻辑（清空数量/单价、展开克重区）
  toast('模号/编码含 F，已自动改为「计价(按克)」');
}

function onPricingModeChange(sel) {
  const row = sel.closest('[id^="oItem_"]');
  if (!row) return;
  const isW = sel.value === 'weight';
  
  row.querySelector('.oi-piece-area').style.display = isW ? 'none' : 'flex';
  row.querySelector('.oi-weight-area').style.display = isW ? 'flex' : 'none';
  
  if (isW) { 
    row.querySelector('.oi-qty').value = ''; 
    row.querySelector('.oi-price').value = ''; 
  } else { 
    row.querySelector('.oi-gram').value = ''; 
    row.querySelector('.oi-gprice').value = ''; 
    row.querySelector('.oi-qty').value = '1'; 
  }
  calcOrderTotal();
}

/* ================== 商品字典选择器 ================== */
function renderProductPicker(btn) {
  const wrap = btn.closest('.oi-name-wrap');
  const panel = wrap.querySelector('.product-picker-panel');

  document.querySelectorAll('.product-picker-panel').forEach(p => { if (p !== panel) p.style.display = 'none'; });
  if (panel.style.display === 'block') { panel.style.display = 'none'; return; }

  const recentList = getRecentGoods();
  let recentHtml = '';
  if (recentList.length > 0) {
    recentHtml += `<div style="padding-bottom:8px; border-bottom:1px solid var(--line-3); margin-bottom:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;color:var(--text-7);font-size:12px;padding:2px 0 4px;">
        <span>📌 最近常用</span>
        <span onclick="clearRecentGoods();renderProductPicker(this);" style="color:var(--danger);cursor:pointer;">清空最近</span>
      </div>`;
    recentList.forEach(item => {
      recentHtml += `<div onclick="selectProductName(this, '${jsAttr(item.name)}')" style="padding:6px 8px; border-radius:4px; cursor:pointer; font-size:13px;" onmouseenter="this.style.background='#f1f3f4'" onmouseleave="this.style.background='transparent'">${esc(item.name)}</div>`;
    });
    recentHtml += `</div>`;
  }

  const cats = Object.keys(PRODUCT_DICT).map(c => `<div class="pp-cat" onclick="showSubCat(this, '${c}')" style="padding:8px; cursor:pointer; border-radius:4px; margin-bottom:2px; font-size:13px; color:var(--text-8);">${c}</div>`).join('');
  
  panel.innerHTML = `
    ${recentHtml}
    <div style="display:flex; gap:10px; height:220px;">
      <div style="width:70px; border-right:1px solid var(--line-3); padding-right:10px; overflow-y:auto; flex-shrink:0;">${cats}</div>
      <div id="ppSubWrap" style="flex:1; overflow-y:auto; display:flex; flex-direction:column; gap:4px;">
        <div style="color:var(--text-5); font-size:12px; text-align:center; margin-top:60px;">← 请先选材质</div>
      </div>
    </div>`;
  panel.style.display = 'block';
  // 往下展开会超出可视区域时改为向上弹，避免在详情抽屉底部被裁掉
  const _pr = panel.getBoundingClientRect();
  if (_pr.bottom > window.innerHeight - 8) {
    panel.style.top = 'auto'; panel.style.bottom = '100%';
    panel.style.marginTop = '0'; panel.style.marginBottom = '4px';
  } else {
    panel.style.top = '100%'; panel.style.bottom = 'auto';
    panel.style.marginTop = '4px'; panel.style.marginBottom = '0';
  }
}

window.showSubCat = function(catEl, catName) {
  const panel = catEl.closest('.product-picker-panel');
  panel.querySelectorAll('.pp-cat').forEach(el => { el.style.background = 'transparent'; el.style.color = '#333'; });
  catEl.style.background = '#e8f0fe';
  catEl.style.color = '#1a73e8';
  
  const subs = PRODUCT_DICT[catName] || [];
  panel.querySelector('#ppSubWrap').innerHTML = subs.map(sub => `<div onclick="selectProductName(this, '${sub}')" style="padding:6px 8px; border-radius:4px; cursor:pointer; font-size:13px;" onmouseenter="this.style.background='#f1f3f4'" onmouseleave="this.style.background='transparent'">${sub}</div>`).join('');
};

window.selectProductName = function(el, name) {
  const wrap = el.closest('.oi-name-wrap');
  wrap.querySelector('.oi-name').value = name;
  wrap.querySelector('.product-picker-panel').style.display = 'none';
  addRecentGoods({ name: name, id: name });
};

// 全局点击收起商品选择面板
document.addEventListener('click', (e) => {
  if (!e.target.closest('.oi-name-wrap')) {
    document.querySelectorAll('.product-picker-panel').forEach(p => p.style.display = 'none');
  }
});

/* ================== 金额联动计算 ================== */
function _rowSubtotal(row) {
  const mode = row.querySelector('.oi-mode')?.value || 'piece';
  if (mode === 'weight') {
    const g = parseFloat(row.querySelector('.oi-gram')?.value) || 0;
    const gp = parseFloat(row.querySelector('.oi-gprice')?.value) || 0;
    const gDiscount = parseFloat(row.querySelector('.oi-gram-discount')?.value) || 0;
    const labor = parseFloat(row.querySelector('.oi-labor')?.value) || 0;
    return (g * Math.max(0, gp - gDiscount)) + labor;
  }
  const q = parseFloat(row.querySelector('.oi-qty')?.value) || 0;
  const p = parseFloat(row.querySelector('.oi-price')?.value) || 0;
  const discount = parseFloat(row.querySelector('.oi-discount')?.value) || 10;
  return q * p * (discount / 10);
}

function onRoundModeChange() {
  const m = document.getElementById('oRoundMode')?.value || 'none';
  const wrap = document.getElementById('oRoundAmountWrap');
  if (wrap) wrap.style.display = (m === 'down' || m === 'up') ? '' : 'none';
  calcOrderTotal();
}

function calcOrderTotal() {
  const rows = document.querySelectorAll('#orderItemsContainer > div[id^="oItem_"]');
  let originalAmount = 0, maxAllowedDiscount = 0;

  rows.forEach(r => {
    const rowTotal = _rowSubtotal(r);
    originalAmount += rowTotal;
    const mode = r.querySelector('.oi-mode')?.value || 'piece';
    const name = (r.querySelector('.oi-name')?.value || '').trim();
    let rate = Number(_pointsDeductMaxPercentPiece);
    if (mode === 'weight') {
      rate = Number((name.includes('金条') || name.includes('金豆')) ? _pointsDeductMaxPercentGold : _pointsDeductMaxPercentWeight);
    }
    // 任何脏值都按 0 处理：宁可这一行不许抵扣，也不能让上限失效
    if (!Number.isFinite(rate) || rate < 0) rate = 0;
    if (rate > 100) rate = 100;
    maxAllowedDiscount += rowTotal * (rate / 100);
  });

  if (!Number.isFinite(maxAllowedDiscount) || maxAllowedDiscount < 0) maxAllowedDiscount = 0;

  const tradeAmount = getTradeInTotal();
  const _tSplit = window._currentTradeInSplit || {};
  const recycleAmount = Number(_tSplit.recycleAmount || 0);
  const usePoints = parseFloat(document.getElementById('oUsePoints')?.value) || 0;
  const maxPoints = parseInt(document.getElementById('oAvailablePoints')?.textContent) || 0;
  const rate = _pointsDeductRate || 100;

  let pointsDiscountAmount = usePoints / rate;
  let actualUsePoints = usePoints;

  // 积分抵扣兜底与上限校验
  if (maxAllowedDiscount <= 0.001) {
    pointsDiscountAmount = 0; actualUsePoints = 0;
    if (usePoints > 0) toast('当前选购商品不允许使用积分抵扣，已自动清零', 'warning');
    // 临时接待开单表单没有积分输入框，这里必须判空，否则空单会抛错中断金额计算
    const _upEl = document.getElementById('oUsePoints'); if (_upEl) _upEl.value = 0;
  } else if (pointsDiscountAmount > maxAllowedDiscount) {
    pointsDiscountAmount = maxAllowedDiscount;
    actualUsePoints = Math.floor(maxAllowedDiscount * rate);
    document.getElementById('oUsePoints').value = actualUsePoints;
    toast(`根据商品类别规则，本单最多只能抵扣 ${maxAllowedDiscount.toFixed(2)} 元`, 'warning');
  }
  if (actualUsePoints > maxPoints) {
    actualUsePoints = maxPoints;
    pointsDiscountAmount = actualUsePoints / rate;
    document.getElementById('oUsePoints').value = actualUsePoints;
  }

  const discountInput = document.getElementById('oPointsDiscount');
  if (discountInput) discountInput.value = pointsDiscountAmount.toFixed(2);

  // 旧料价值超过货款时允许为负（负数 = 公司应退客户）
  // 以前这里钳到 0，导致多出来的旧料价值直接蒸发；现在保留真实差额
  let baseAmount = originalAmount - tradeAmount - pointsDiscountAmount;
  const isNegativeOrder = baseAmount < -0.005;
  const roundMode = document.getElementById('oRoundMode')?.value || 'none';
  const roundManual = parseFloat(document.getElementById('oRoundAmount')?.value) || 0;
  const limit = Number(_maxRoundAmount);
  const hasLimit = Number.isFinite(limit) && limit > 0; // 0 = 不限制
  
  if ((roundMode === 'down' || roundMode === 'up') && hasLimit && roundManual > limit) {
    toast(`⚠️ 抹零/进位最大允许 ${limit} 元，已自动截断上限`, 'warning');
  }
  
  const finalAmount = computeRoundedAmount(baseAmount, isNegativeOrder ? 'none' : roundMode, roundManual, true);
  const roundDiff = Math.round((baseAmount - finalAmount) * 100) / 100;

  if (document.getElementById('oOriginal')) document.getElementById('oOriginal').textContent = '¥' + originalAmount.toFixed(2);
  if (document.getElementById('oTradeShow')) {
    document.getElementById('oTradeShow').textContent = '- ¥' + tradeAmount.toFixed(2) +
      (recycleAmount > 0 ? `　（另有回收 ¥${recycleAmount.toFixed(2)}）` : '');
  }
  // 回收款先抵现，抵完还有剩余就是返还给客户的现金
  const refundRow = document.getElementById('oRefundRow');
  if (refundRow) {
    const refund = Math.round((recycleAmount - finalAmount) * 100) / 100;
    if (refund > 0.005) {
      refundRow.style.display = 'block';
      const rs = document.getElementById('oRefundShow');
      if (rs) rs.textContent = '¥' + refund.toFixed(2) + '（本单不收现）';
    } else {
      refundRow.style.display = 'none';
    }
  }
  
  const elRound = document.getElementById('oRoundShow');
  if (elRound) {
    if (roundDiff > 0) elRound.textContent = '- ¥' + roundDiff.toFixed(2);
    else if (roundDiff < 0) elRound.textContent = '+ ¥' + Math.abs(roundDiff).toFixed(2) + '（向上进位）';
    else elRound.textContent = '- ¥0.00';
  }
  const elTotal = document.getElementById('oTotal');
  if (elTotal) elTotal.value = finalAmount.toFixed(2);
  // 提成业绩基数与实收不同：回收款、积分抵现、抹零/进位都不进业绩，只有「原价 − 换货抵扣」才算
  const perfBaseEl = document.getElementById('oPerfBase');
  if (perfBaseEl) perfBaseEl.textContent = '¥' + Math.max(0, originalAmount - tradeAmount).toFixed(2);
  // 负单一律把抹零/进位置灰，避免把应退金额再抹掉
  const roundModeEl = document.getElementById('oRoundMode');
  if (roundModeEl && isNegativeOrder) roundModeEl.value = 'none';
  const totalLabel = document.getElementById('oTotalLabel');
  if (totalLabel) totalLabel.textContent = finalAmount < -0.005 ? '差额（需改回收）：' : '订单实收：';
  const negHint = document.getElementById('oNegativeHint');
  if (negHint) {
    const show = finalAmount < -0.005;
    negHint.style.display = show ? 'block' : 'none';
    if (show) {
      const overTrade = originalAmount > 0 && tradeAmount > originalAmount + 0.01;
      negHint.style.color = '#b91c1c';
      negHint.innerHTML = overTrade
        ? `⛔ 换货抵扣 ¥${tradeAmount.toFixed(2)} 超过商品原价 ¥${originalAmount.toFixed(2)}：多出的 ¥${(tradeAmount - originalAmount).toFixed(2)} 请把对应旧料行改成「回收」，换货不能抵成负数`
        : '⛔ 抵扣合计超过货款，请检查旧料类型（换货 / 回收）与积分是否填错';
    }
  }
}

function onOrderCustChange() {
  const id = document.getElementById('oCustId')?.value;
  const hint = document.getElementById('oCustPointsHint');
  const availEl = document.getElementById('oAvailablePoints');
  if (!hint) return;
  
  if (!id) {
    hint.style.display = 'none';
    if (availEl) availEl.textContent = '0';
  }
  calcOrderTotal();
}

/* ================== 提交订单 ================== */
/**
 * 模号输入框预置了 ZM（中央模号都是以 ZM 开头），
 * 点进来时光标直接落到 ZM 后面，免得销售在 ZM 前面敲成 "Z9M123"。
 */
function modelCaretEnd(el) {
  try {
    const v = String(el.value || '');
    if (/^ZM$/i.test(v)) el.setSelectionRange(v.length, v.length);
  } catch (e) { /* 某些输入类型不支持 setSelectionRange，忽略 */ }
}

function collectOrderItemsFromDOM(containerSelector = '#orderItemsContainer > div[id^="oItem_"]') {
  const rows = document.querySelectorAll(containerSelector);
  const items = [];
  let totalAmount = 0;

  for (const row of rows) {
    const name = (row.querySelector('.oi-name')?.value || '').trim();
    const modelRaw = (row.querySelector('.oi-model')?.value || '').trim();
    // 模号框预置了 ZM，销售没敲字就提交时不能把光秃秃的 ZM 存成模号
    const model = /^ZM$/i.test(modelRaw) ? null : (modelRaw || null);
    const mode = row.querySelector('.oi-mode')?.value || 'piece';

    if (!name) { toast('请填写所有商品名称，不能全部为空格', 'error'); return null; }

    let qty, unitPrice, gram, subtotal, discountRate = 10, gramDiscount = 0, laborCost = 0;

    if (mode === 'weight') {
      gram = parseFloat(row.querySelector('.oi-gram')?.value) || 0;
      unitPrice = parseFloat(row.querySelector('.oi-gprice')?.value) || 0;
      gramDiscount = parseFloat(row.querySelector('.oi-gram-discount')?.value) || 0;
      laborCost = parseFloat(row.querySelector('.oi-labor')?.value) || 0;
      
      const realPrice = Math.max(0, unitPrice - gramDiscount);
      qty = 1;
      subtotal = Math.round(((gram * realPrice) + laborCost) * 100) / 100;

      if (gram <= 0 || unitPrice <= 0) { toast('计价商品的克重和克单价必须大于0', 'error'); return null; }
      if (realPrice <= 0) { toast('克减金额不能大于等于克单价', 'error'); return null; }
    } else {
      qty = parseFloat(row.querySelector('.oi-qty')?.value) || 0;
      unitPrice = parseFloat(row.querySelector('.oi-price')?.value) || 0;
      discountRate = parseFloat(row.querySelector('.oi-discount')?.value) || 10;
      gram = 0;
      subtotal = Math.round((qty * unitPrice * (discountRate / 10)) * 100) / 100;

      if (qty <= 0 || unitPrice <= 0) { toast('计件商品数量和单价必须大于0', 'error'); return null; }
      if (discountRate <= 0 || discountRate > 10) { toast('折扣必须在 0.1 - 10 之间', 'error'); return null; }
    }

    items.push({ product_name: name, product_moldno: model, pricing_mode: mode, quantity: qty, unit_price: unitPrice, weight_gram: gram, subtotal, discount_rate: discountRate, gram_discount: gramDiscount, labor_cost: laborCost });
    // 按「分」累加：JS 浮点相加会带出 .229999999996 这种尾巴，直接存进 numeric 列会原样保留
    totalAmount = Math.round((totalAmount + subtotal) * 100) / 100;
  }

  if (!items.length) { toast('请至少添加一件商品', 'error'); return null; }
  return { items, totalAmount };
}

async function saveOrder(targetStatus = 'pending_review', btnEl = null) {
  if (_orderSubmitting) { toast('订单提交中，请勿重复点击', 'warning'); return false; }
  
  const custId = document.getElementById('oCustId')?.value;
  if (!custId) { toast('请选择客户', 'error'); return false; }
  
  const orderDate = document.getElementById('oDate')?.value;
  if (!orderDate || isNaN(new Date(orderDate).getTime())) { toast('请选择有效订单日期', 'error'); return false; }
  
  if (_currentEditingOrderId) {
    const { data: curOrder, error: curErr } = await db.from('orders').select('status, staff_user_id, is_special_audit').eq('id', _currentEditingOrderId).maybeSingle();
    if (curErr) { toast('校验订单状态失败：' + curErr.message, 'error'); return false; }
    if (!curOrder) { toast('待修改的订单不存在或已被删除', 'error'); return false; }
    if (!['草稿', '已驳回'].includes(normStatus(curOrder.status))) { toast('当前订单状态不可修改：' + statusLabel(curOrder.status), 'error'); return false; }
    if (isSales() && String(curOrder.staff_user_id) !== String(me.id)) { toast('只能修改自己的订单', 'error'); return false; }
  }
  
  const collected = collectOrderItemsFromDOM();
  if (!collected) return false;
  const { items, totalAmount } = collected;

  // 特价单自动规则判定
  let autoIsSpecialAudit = false;
  if (targetStatus === 'pending_review' || targetStatus === 'draft') {
    items.forEach(it => {
      if (it.pricing_mode === 'piece' && it.discount_rate < _auditDiscountPiece) autoIsSpecialAudit = true;
      else if (it.pricing_mode === 'weight' && it.gram_discount >= _auditDiscountWeight) autoIsSpecialAudit = true;
    });
  }
  const manualCheck = document.getElementById('chkSpecialPrice')?.checked ?? false;
  const isSpecialAudit = autoIsSpecialAudit || manualCheck;

  let finalRemark = (document.getElementById('oRemark')?.value || '').trim();
  if (isSpecialAudit) {
    if (targetStatus === 'pending_review') {
      if (!finalRemark) {
        toast('⚠️ 此单触发了特价审批，必须在【备注】中填写特价原因！', 'warning');
        const remarkEl = document.getElementById('oRemark');
        if (remarkEl) { remarkEl.style.border = '2px solid #d93025'; remarkEl.style.backgroundColor = '#fff5f5'; remarkEl.focus(); remarkEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
        return false;
      }
      toast('⚠️ 该订单包含低折扣/大克减，标记为特价单提交，请等待店长重点审批。', 'warning');
    } else {
      toast('⚠️ 当前草稿包含特价商品，已标记为特价审批单', 'warning');
    }
  }

  // 金额与业绩基数：只算一次，后面直接复用，避免两套口径逐渐漂移
  const tradeWeight = window._currentTradeInWeight || 0;
  const tradeAmount = getTradeInTotal();

  // 2026-12-19 业务口径（老板确认）：换货只能抵扣货款，永远抵不出负数。
  // 旧料本身已经分「换货 / 回收」两类，价值超过货款的那部分必须记成「回收」（现金收购），
  // 所以订单实收一定 ≥ 0；一旦换货 > 原价就是录错了，提交前就拦住并告诉怎么改。
  if (tradeAmount > totalAmount + 0.01) {
    const over = (tradeAmount - totalAmount).toFixed(2);
    const msg = `换货抵扣 ¥${tradeAmount.toFixed(2)} 超过商品原价 ¥${totalAmount.toFixed(2)}：多出的 ¥${over} 请把对应旧料行的类型改成「回收」（回收款先抵现，剩余显示为返还客户现金），换货不能抵成负数`;
    if (targetStatus === 'pending_review') {
      toast(msg, 'error');
      const tc = document.getElementById('tradeInContainer');
      if (tc) tc.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return false;
    }
    toast(`⚠️ 草稿已保存，但换货抵扣超出原价 ¥${over}，正式提交前需要把那部分改成「回收」`, 'warning');
  }
  const pointsDiscountAmount = parseFloat(document.getElementById('oPointsDiscount')?.value) || 0;
  const usePoints = parseInt(document.getElementById('oUsePoints')?.value) || 0;
  // 旧料价值超过货款时允许为负（负数 = 公司应退客户现金），负数不抹零
  const baseAmount = totalAmount - tradeAmount - pointsDiscountAmount;
  const isNegativeOrder = baseAmount < -0.005;
  const roundingStrategy = document.getElementById('oRoundMode')?.value || 'none';
  const roundManual = parseFloat(document.getElementById('oRoundAmount')?.value) || 0;
  const actualAmount = computeRoundedAmount(baseAmount, isNegativeOrder ? 'none' : roundingStrategy, roundManual, true);
  const roundingAmount = Math.round((baseAmount - actualAmount) * 100) / 100;

  // 提成基数与实收分开：tradeAmount 是「换货抵扣」（getTradeInTotal 只返回换货部分），
  // 旧料回收款、积分抵现、抹零/进位都不进业绩——回收是公司收购，不是商品打折
  const commissionBase = Math.max(0, Math.round((totalAmount - tradeAmount) * 100) / 100);
  const commissionData = getCommissionData(commissionBase);
  if (!commissionData) return false;

  _orderSubmitting = true;
  const btn = btnEl || document.querySelector('.btn-primary');
  const btnOrigHtml = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.textContent = '提交中...'; }

  try {
    const staffId = document.getElementById('oStaffId')?.value || me.id;

    let finalOrderNo = _currentEditingOrderNo;
    if (!_currentEditingOrderId) finalOrderNo = genOrderNo();
    
    const orderFields = {
      order_no: finalOrderNo, order_date: orderDate, total_amount: actualAmount, original_amount: totalAmount,
      rounding_amount: roundingAmount, rounding_strategy: roundingStrategy, trade_in_weight: tradeWeight,
      trade_in_amount: tradeAmount, trade_in_details: window._currentTradeInDetails || [],
      points_deducted: usePoints, points_discount_amount: pointsDiscountAmount, status: targetStatus,
      remark: finalRemark, staff_user_id: staffId, commissions: commissionData, is_special_audit: isSpecialAudit
    };
    
    const body = { order_id: _currentEditingOrderId || null, order_no: finalOrderNo, customer_id: Number(custId), order_data: orderFields, items: items };
    const ret = await callEdgeFn("create_order_with_customer", body);
    if (!ret?.order?.id) throw new Error('订单创建返回异常：缺少订单ID');
    
    const isEditingMsg = !!_currentEditingOrderId;
    const resOrderNo = ret.order.order_no || '';
    
    // 安全关闭弹窗并清理状态
    resetOrderForm();
    _currentEditingOrderId = null; _currentEditingOrderNo = null;
    
    if (typeof closeSearchModal === 'function') closeSearchModal();
    else if (typeof closeModal === 'function') closeModal();
    else { const modal = document.querySelector('.modal-overlay') || document.querySelector('.modal'); if (modal) modal.style.display = 'none'; }

    toast(`✅ ${isEditingMsg ? '订单已修改' : '订单创建成功'}${targetStatus === 'draft' ? '（草稿）' : '，已提交审核'}，单号：${resOrderNo}`, 'success');

    // 特价标记自校正（2026-12-19）：create_order_with_items 老版本不写 is_special_audit，
    // 前端算对了也会在落库时丢掉，店长就看不到特价标。这里回读一次，缺了就补上。
    if (isSpecialAudit && ret?.order?.id) {
      try {
        const { data: chk } = await db.from('orders').select('is_special_audit').eq('id', ret.order.id).maybeSingle();
        if (chk && chk.is_special_audit !== true) {
          const { error: upErr } = await db.from('orders').update({ is_special_audit: true }).eq('id', ret.order.id);
          if (upErr) console.warn('[特价标记] 回写失败：', upErr.message);
          else {
            console.info('[特价标记] RPC 没写 is_special_audit，已回写补齐 order_id=', ret.order.id);
            toast('已自动补记「特价审批」标记（建议顺便执行 db\\fix_create_order_special_audit_20261215.sql 彻底修复）', 'warning');
          }
        }
      } catch (e) { console.warn('[特价标记] 回读失败', e && e.message); }
    }

    invalidateOrderCache();
    loadOrders();
    return true;
  } catch (e) {
    console.error(e);
    toast('保存失败：' + (e?.message || ''), 'error');
    return false;
  } finally {
    _orderSubmitting = false;
    if (btn) { btn.disabled = false; btn.innerHTML = btnOrigHtml; }
  }
}

/* ================== 订单重置与转移 ================== */
function resetOrderForm() {
  const oic = document.getElementById('orderItemsContainer'); if (oic) oic.innerHTML = '';
  const oc = document.getElementById('oCustId'); if (oc) oc.value = '';
  const ocs = document.getElementById('oCustSearch'); if (ocs) { ocs.value = ''; ocs.style.color = '#333'; }
  const od = document.getElementById('oDate'); if (od) od.value = todayLocal();
  const or = document.getElementById('oRemark'); if (or) or.value = '';
  const ot = document.getElementById('oTotal'); if (ot) ot.value = '0.00';
  const oh = document.getElementById('oCustPointsHint'); if (oh) oh.style.display = 'none';
  const availEl = document.getElementById('oAvailablePoints'); if (availEl) availEl.textContent = '0';
  
  const ss = document.getElementById('oStaffId'); if (ss) { ss.disabled = false; ss.value = ''; }
  const sh = document.getElementById('oStaffHint'); if (sh) sh.textContent = '';
  
  const roundModeEl = document.getElementById('oRoundMode'); if (roundModeEl) roundModeEl.value = 'none';
  const roundAmtEl = document.getElementById('oRoundAmount'); if (roundAmtEl) roundAmtEl.value = '';
  const usePointsEl = document.getElementById('oUsePoints'); if (usePointsEl) usePointsEl.value = '0';
  const pointDiscountEl = document.getElementById('oPointsDiscount'); if (pointDiscountEl) pointDiscountEl.value = '0.00';
  const auditChk = document.getElementById('chkSpecialPrice'); if (auditChk) auditChk.checked = false;

  window._currentTradeInDetails = [];
  window._currentTradeInWeight = 0;
  window._currentTradeInSplit = null;
  window._currentCashRefund = 0;
  const tradeContainer = document.getElementById('tradeInContainer'); if (tradeContainer) tradeContainer.innerHTML = '';
  const oTradeShow = document.getElementById('oTradeShow'); if (oTradeShow) oTradeShow.textContent = '¥0.00';
  const oRefundRow = document.getElementById('oRefundRow'); if (oRefundRow) oRefundRow.style.display = 'none';
  const oOriginal = document.getElementById('oOriginal'); if (oOriginal) oOriginal.textContent = '¥0.00';
  const oRoundShow = document.getElementById('oRoundShow'); if (oRoundShow) oRoundShow.textContent = '¥0.00';

  _orderItemIdx = 0;
  _currentEditingOrderId = null;
  _currentEditingOrderNo = null;
  _commissionList = [];

  try { calcOrderTotal(); } catch (e) { console.warn('重置表单异常：', e); }
}

async function openTransferOrderStaff(orderId) {
  const r = _orderRows.find(x => String(x.id) === String(orderId));
  const custName = r ? (r.customers?.name || '未知客户') : '';
  const orderNo = r ? (r.order_no || '') : '';
  
  openModal('转移订单接待顾问', `
    <div style="margin-bottom:16px;padding:12px;background:var(--bg);border-radius:8px;border-left:4px solid var(--brand);">
      <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">订单号</span><span style="font-weight:600;">${esc(orderNo)}</span></div>
      <div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="color:var(--text-7);">客户</span><span style="font-weight:600;">${esc(custName)}</span></div>
      <div style="font-size:12px;color:var(--danger);">⚠️ 转移后订单归属接待顾问变更</div>
    </div>
    <div class="fg"><label>选择新接待顾问 *</label><select id="transferStaffSel">${buildStaffOptions(null, { emptyLabel: '-- 请选择接待顾问 --' })}</select></div>
    <div class="fg"><label>备注</label><input id="transferStaffRemark" placeholder="可选"></div>
    <button class="btn-primary" style="width:100%;padding:12px;font-size:14px;margin-top:8px;" onclick="confirmTransferOrderStaff('${orderId}')">确认转移</button>
  `);
}

async function confirmTransferOrderStaff(orderId) {
  const newStaffId = document.getElementById('transferStaffSel')?.value;
  const _remark = document.getElementById('transferStaffRemark')?.value?.trim() || '';
  if (!newStaffId) { toast('请选择新的接待顾问', 'warning'); return; }

  const ok = await appConfirm(`确认转移订单接待顾问？备注：${_remark || '无'}`, { title: '转移接待', okText: '确认' });
  if (!ok) return;

  try {
    const { data, error } = await db.auth.getSession();
    if (error || !data?.session) { toast('登录会话失效，请刷新页面重新登录', 'error'); return; }
    const token = data.session.access_token;

    const res = await fetch(`${window.__app.SUPABASE_URL}/functions/v1/app_api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token, 'apikey': window.__app.SUPABASE_ANON_KEY },
      body: JSON.stringify({ module: 'orders', action: 'transfer_staff', order_id: orderId, new_staff_user_id: newStaffId, remark: _remark })
    });
    const ret = await res.json();
    if (!res.ok) throw new Error(ret.error || '转移失败');

    toast('订单接待顾问转移成功，提成明细已同步更新', 'success');
    closeModal(); invalidateOrderCache(); loadOrders();
  } catch (e) { toast('转移失败：' + e.message, 'error'); }
}
