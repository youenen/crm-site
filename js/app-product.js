// ==========================================
// app-product.js - 商品图库（懒加载模块）
//
// 1) 商品图库页：新增/编辑/删除/停用商品，上传前浏览器端压缩成两档 WebP
// 2) 客户画像「买过的商品」：按标准名称/别名匹配已完成订单明细，展示缩略图与购买记录
//
// 依赖：app-core.js（db/S/toast/esc/fmt/dateStr/log/warn）、app-shared.js（openModal/closeModal）
// 数据表/存储桶见 db/product_gallery_20261221.sql
// ==========================================

let _pgCatalogRows = [];
let _pgCatalogIndex = { mold: new Map(), uniqueNames: new Map(), nameList: [] };
let _pgCatalogLoaded = false;
let _pgCatalogAt = 0;
let _pgCatalogError = null;
let _pgKeyword = '';
let _pgCatFilter = '';
let _pgEditId = null;
let _pgEditOld = null;
let _pgEditImage = null;   // { thumbBlob, previewBlob, thumbUrl, previewUrl, ... }
let _pgRemoveImage = false;
let _pgCompressing = false;
let _profileBoughtItems = [];

const _PG_BUCKET = 'product-images';
const _PG_THUMB_EDGE = 200;
const _PG_PREVIEW_EDGE = 480;
const _PG_MAX_SOURCE_BYTES = 15 * 1024 * 1024;

/* ================== 1. 商品名称归一化与匹配 ================== */

function _pgNorm(s) {
  let v = String(s == null ? '' : s);
  try { v = v.normalize('NFKC'); } catch (e) {}
  return v.toLowerCase().replace(/[\s\u3000]+/g, '').trim();
}

/**
 * 商品模号归一化（与开单页 modelNormalize 同规则）：
 *   ① 全角转半角，去掉所有空格，统一大写（zm12345 → ZM12345）
 *   ② 重复 ZM 前缀合成一个（ZMZM12345 → ZM12345）
 *   ③ 纯数字开头补 ZM（12345 → ZM12345）；GZ-001 这类牌仔保持原样
 *   ④ 只有光秃秃的 ZM 视为空（开单时这种不会存成模号）
 */
function _pgNormMold(s) {
  let v = String(s == null ? '' : s);
  try { v = v.normalize('NFKC'); } catch (e) {}
  v = v.replace(/[\s\u3000]+/g, '').toUpperCase();
  if (!v) return '';
  v = v.replace(/^(?:ZM)+/, 'ZM');
  if (/^\d/.test(v)) v = 'ZM' + v;
  if (v === 'ZM') return '';
  return v;
}

/** 模号输入框失焦时自动整理（只整理非空值，避免把正在输入的 ZM 清掉） */
function normalizeProductMoldInput(el) {
  if (!el) return;
  const fixed = _pgNormMold(el.value);
  if (fixed) el.value = fixed;
}

function _pgAliasList(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') return raw.split(/[,，、;；\n]+/);
  return [];
}

function _pgBuildCatalogIndex() {
  const mold = new Map();          // 模号 → 商品（主关联键，一个模号一个产品）
  const nameOwners = new Map();    // 归一化标准名/别名 → Set(product.id)
  const nameFirst = new Map();     // 归一化标准名/别名 → 商品
  const nameList = [];
  (_pgCatalogRows || []).forEach(p => {
    if (!p || p.is_active === false) return;
    const m = _pgNormMold(p.mold_no);
    if (m && !mold.has(m)) mold.set(m, p);
    const names = [p.name].concat(_pgAliasList(p.aliases));
    const seen = new Set();
    names.forEach(raw => {
      const n = _pgNorm(raw);
      if (!n || seen.has(n)) return;
      seen.add(n);
      if (!nameOwners.has(n)) { nameOwners.set(n, new Set()); nameFirst.set(n, p); }
      nameOwners.get(n).add(Number(p.id));
      nameList.push({ n, p });
    });
  });
  // 只有“全店唯一”的标准名/别名才参与兜底匹配；同名但模号不同的商品不猜
  const uniqueNames = new Map();
  nameOwners.forEach((ids, n) => { if (ids.size === 1) uniqueNames.set(n, nameFirst.get(n)); });
  nameList.sort((a, b) => b.n.length - a.n.length);
  _pgCatalogIndex = { mold, uniqueNames, nameList };
}

/**
 * 订单明细 → 商品图库记录（一个模号一个产品）：
 *   1) 有模号：先按模号精确匹配（主方式）；-F 后缀属于模号本身，原样保留
 *   2) 模号没命中（没填模号 / 图库还没录这个模号）：再按标准名或别名辅助匹配，
 *      且只在该名称全店唯一对应一个商品时才命中；同名多款不猜、不串款
 */
function _pgMatchProduct(name, moldNo) {
  const mk = _pgNormMold(moldNo);
  if (mk && _pgCatalogIndex.mold.has(mk)) return _pgCatalogIndex.mold.get(mk);
  const key = _pgNorm(name);
  if (!key) return null;
  if (_pgCatalogIndex.uniqueNames.has(key)) return _pgCatalogIndex.uniqueNames.get(key);
  // 包含匹配（如订单写“周大福古法手镯女款”，图库标准名“古法手镯”）：命中的商品必须唯一
  const hitIds = new Set();
  for (let i = 0; i < _pgCatalogIndex.nameList.length; i++) {
    const it = _pgCatalogIndex.nameList[i];
    if (it.n.length >= 2 && key.includes(it.n)) hitIds.add(Number(it.p.id));
    if (hitIds.size > 1) return null; // 撞到多个商品，宁可显示占位图也不串款
  }
  return hitIds.size === 1 ? _pgCatalogIndex.nameList.find(it => Number(it.p.id) === Array.from(hitIds)[0]).p : null;
}

/* ================== 2. 图库缓存读取 ================== */

async function _pgEnsureCatalog(force) {
  if (!force && _pgCatalogLoaded && (Date.now() - _pgCatalogAt) < 30000) {
    return { rows: _pgCatalogRows, error: _pgCatalogError };
  }
  try {
    const { data, error } = await db.from('product_gallery').select('*').order('name', { ascending: true });
    if (error) {
      _pgCatalogError = error;
      _pgCatalogRows = [];
    } else {
      _pgCatalogError = null;
      _pgCatalogRows = data || [];
    }
  } catch (e) {
    _pgCatalogError = e;
    _pgCatalogRows = [];
  }
  _pgCatalogLoaded = true;
  _pgCatalogAt = Date.now();
  _pgBuildCatalogIndex();
  return { rows: _pgCatalogRows, error: _pgCatalogError };
}

/** 打开客户画像前调用：加载图库并建索引（失败不弹窗、不阻断画像） */
async function loadProductCatalogForProfile(force) {
  try {
    await _pgEnsureCatalog(!!force);
  } catch (e) { warn('[商品图库] 加载失败', e && e.message); }
}

/* ================== 3. 浏览器端压缩（WebP 两档 + JPEG 兜底） ================== */

function _pgFmtSize(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(2) + ' MB';
}

function _pgLoadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片读取失败，请换一张 JPG / PNG / WebP 图片')); };
    img.src = url;
  });
}

function _pgCanvasToBlob(canvas, type, quality) {
  return new Promise(resolve => {
    try {
      canvas.toBlob(b => resolve(b || null), type, quality);
    } catch (e) { resolve(null); }
  });
}

async function _pgMakeBlob(img, maxEdge, quality) {
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  if (!sw || !sh) throw new Error('图片尺寸异常');
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);

  let blob = await _pgCanvasToBlob(c, 'image/webp', quality);
  if (blob && blob.type !== 'image/webp') blob = null; // 浏览器不支持 WebP 编码时可能返回 PNG
  if (!blob) {
    // 不支持 WebP 编码 → 回退 JPEG：透明底先铺白，避免变黑
    const c2 = document.createElement('canvas');
    c2.width = w; c2.height = h;
    const ctx2 = c2.getContext('2d');
    ctx2.fillStyle = '#ffffff';
    ctx2.fillRect(0, 0, w, h);
    ctx2.drawImage(c, 0, 0);
    blob = await _pgCanvasToBlob(c2, 'image/jpeg', 0.8);
  }
  if (!blob) throw new Error('图片压缩失败，请换一张图片重试');
  return { blob, w, h };
}

/** 返回 { thumbBlob, previewBlob, thumbW, ... , sourceSize }；只生成两档小图，不保留原图 */
async function compressProductImage(file) {
  if (!file || !file.type || !file.type.startsWith('image/')) {
    throw new Error('请选择图片文件（JPG / PNG / WebP）');
  }
  if (file.size > _PG_MAX_SOURCE_BYTES) {
    throw new Error('原图超过 15MB，请先裁剪或换一张小一点的图片');
  }
  const img = await _pgLoadImage(file);
  const thumb = await _pgMakeBlob(img, _PG_THUMB_EDGE, 0.75);
  const preview = await _pgMakeBlob(img, _PG_PREVIEW_EDGE, 0.78);
  return {
    thumbBlob: thumb.blob,
    previewBlob: preview.blob,
    thumbW: thumb.w, thumbH: thumb.h,
    previewW: preview.w, previewH: preview.h,
    sourceSize: file.size
  };
}

/* ================== 4. 商品图库页 ================== */

function _pgStoragePathFromUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    const marker = '/' + _PG_BUCKET + '/';
    const i = u.pathname.indexOf(marker);
    if (i < 0) return null;
    return decodeURIComponent(u.pathname.slice(i + marker.length));
  } catch (e) { return null; }
}

function _pgFriendlyError(e) {
  const msg = (e && (e.message || e.error_description)) || String(e || '');
  const code = e && e.code;
  if (code === '42P01' || code === 'PGRST205' || /Could not find the table|schema cache|relation .*product_gallery.* does not exist/i.test(msg)) {
    return '商品图库表还没建，请先在 Supabase SQL Editor 执行 db/product_gallery_20261221.sql';
  }
  if (/Bucket not found/i.test(msg)) {
    return '存储桶 product-images 还没建，请先执行 db/product_gallery_20261221.sql';
  }
  if (code === '23505' || /duplicate key|unique constraint/i.test(msg)) {
    return '这个模号已经在商品图库里了，请直接编辑原商品，或换一个模号';
  }
  if (/row-level security|permission denied/i.test(msg)) {
    return '没有权限：只有店长 / 超级管理员可以维护商品图库';
  }
  return msg || '操作失败';
}

async function loadProductGallery(force) {
  const grid = document.getElementById('productGalleryGrid');
  if (!grid) return;
  const addBtn = document.getElementById('btnAddProduct');
  if (addBtn) addBtn.style.display = isAdmin() ? '' : 'none';
  grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;"><div class="empty-text">加载中...</div></div>';
  const res = await _pgEnsureCatalog(!!force);
  if (res.error) {
    const fbErr = document.getElementById('productCategoryFilter');
    if (fbErr) fbErr.innerHTML = '';
    const count = document.getElementById('productCount');
    if (count) count.textContent = '共 0 款';
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">
      <div class="empty-icon">🖼️</div>
      <div class="empty-text">商品图库尚未初始化</div>
      <div style="font-size:12px;color:var(--text-5);margin-top:8px;line-height:1.7;">${esc(_pgFriendlyError(res.error))}</div>
    </div>`;
    return;
  }
  renderProductGallery();
}

/** 图库顶部的类别筛选按钮（全部 + 各分类款数）；分类口径与下方分组一致：空类别归「未分类」 */
function renderProductCategoryFilter() {
  const box = document.getElementById('productCategoryFilter');
  if (!box) return;
  const all = _pgCatalogRows || [];
  if (!all.length) { box.innerHTML = ''; return; }
  const cnt = new Map();
  all.forEach(p => {
    const c = String(p.category || '').trim() || '未分类';
    cnt.set(c, (cnt.get(c) || 0) + 1);
  });
  const cats = Array.from(cnt.entries()).sort((a, b) => {
    if (a[0] === '未分类') return 1;
    if (b[0] === '未分类') return -1;
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0], 'zh-CN');
  });
  if (_pgCatFilter && !cnt.has(_pgCatFilter)) _pgCatFilter = '';
  const chip = (cat, label, n) => `<button type="button" class="product-filter-chip${_pgCatFilter === cat ? ' active' : ''}" data-cat="${esc(cat)}" onclick="setProductGalleryCategory(this)">${label} <span class="product-filter-num">${n}</span></button>`;
  box.innerHTML = chip('', '全部', all.length) + cats.map(([c, n]) => chip(c, c === '未分类' ? '📁 未分类' : '🏷️ ' + esc(c), n)).join('');
}

/** 点类别筛选按钮：空字符串代表「全部」 */
function setProductGalleryCategory(el) {
  _pgCatFilter = el ? String(el.getAttribute('data-cat') || '') : '';
  renderProductGallery();
}

function renderProductGallery() {
  const grid = document.getElementById('productGalleryGrid');
  if (!grid) return;
  const addBtn = document.getElementById('btnAddProduct');
  if (addBtn) addBtn.style.display = isAdmin() ? '' : 'none';
  const clearBtn = document.getElementById('clearProductSearch');
  if (clearBtn) clearBtn.style.display = _pgKeyword ? '' : 'none';
  renderProductCategoryFilter();
  const kw = _pgNorm(_pgKeyword);
  const allRows = _pgCatalogRows || [];
  const rows = allRows.filter(p => {
    if (_pgCatFilter && ((String(p.category || '').trim() || '未分类') !== _pgCatFilter)) return false;
    if (!kw) return true;
    const hay = _pgNorm([p.mold_no || '', p.name, _pgAliasList(p.aliases).join(' '), p.category || '', p.material || ''].join(' '));
    return hay.includes(kw);
  }).slice().sort((a, b) => {
    const aa = a.is_active === false ? 1 : 0;
    const bb = b.is_active === false ? 1 : 0;
    if (aa !== bb) return aa - bb;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
  });
  const count = document.getElementById('productCount');
  // 按类别分组展示：类别去首尾空格，空类别归到「未分类」并排在最后
  const groups = new Map();
  rows.forEach(p => {
    const c = String(p.category || '').trim() || '未分类';
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(p);
  });
  const groupList = Array.from(groups.entries()).sort((a, b) => {
    if (a[0] === '未分类') return 1;
    if (b[0] === '未分类') return -1;
    if (b[1].length !== a[1].length) return b[1].length - a[1].length;
    return a[0].localeCompare(b[0], 'zh-CN');
  });
  if (count) count.textContent = kw
    ? `匹配 ${rows.length} / 共 ${allRows.length} 款${_pgCatFilter ? ' · 分类：' + _pgCatFilter : ''} · ${groupList.length} 个分类`
    : (_pgCatFilter ? `${_pgCatFilter}：${rows.length} 款 / 全店 ${allRows.length} 款` : `共 ${rows.length} 款 · ${groupList.length} 个分类`);
  if (!rows.length) {
    const emptyText = kw
      ? (_pgCatFilter ? `「${_pgCatFilter}」分类下没有匹配的商品` : '没有匹配的商品')
      : (_pgCatFilter ? `「${_pgCatFilter}」分类下暂无商品` : (isAdmin() ? '还没有商品图片，点右上角「+ 新增商品图」上传第一张' : '店长还没有上传商品图片'));
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">
      <div class="empty-icon">💎</div>
      <div class="empty-text">${esc(emptyText)}</div>
    </div>`;
    return;
  }
  const admin = isAdmin();
  const cardHtml = p => {
    const id = Number(p.id);
    const aliases = _pgAliasList(p.aliases).filter(Boolean).join('、');
    const chips = [];
    if (p.mold_no) chips.push(`<span class="product-gchip">模号 ${esc(p.mold_no)}</span>`);
    else chips.push('<span class="product-gchip off">缺模号</span>');
    if (p.material) chips.push(`<span class="product-gchip">${esc(p.material)}</span>`);
    if (p.is_active === false) chips.push('<span class="product-gchip off">已停用</span>');
    const thumb = p.thumb_url
      ? `<img src="${esc(p.thumb_url)}" loading="lazy" alt="${esc(p.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"><div class="product-gph" style="display:none;">💎</div>`
      : '<div class="product-gph">💎</div>';
    return `<div class="product-gcard">
      <div class="product-gthumb" onclick="previewProductImage(${id})" title="点击看大图">${thumb}</div>
      <div class="product-gname" title="${esc(p.name)}">${esc(p.name)}</div>
      <div class="product-gsub" title="${esc(aliases)}">${aliases ? '别名：' + esc(aliases) : '未设别名'}</div>
      <div class="product-gchips">${chips.join('')}</div>
      ${admin ? `<div class="product-gacts">
        <button class="link-btn blue" onclick="event.stopPropagation();openProductEditModal(${id})">编辑</button>
        <button class="link-btn danger" onclick="event.stopPropagation();deleteProductGallery(${id})">删除</button>
      </div>` : ''}
    </div>`;
  };
  grid.innerHTML = groupList.map(([cat, list]) => `<section class="product-cat-section" data-category="${esc(cat)}">
    <div class="product-cat-head">
      <span class="product-cat-title">${cat === '未分类' ? '📁 未分类' : '🏷️ ' + esc(cat)}</span>
      <span class="product-cat-count">${list.length} 款</span>
      <span class="product-cat-line"></span>
    </div>
    <div class="product-gallery-grid">${list.map(cardHtml).join('')}</div>
  </section>`).join('');
}

function filterProductGallery(v) {
  _pgKeyword = String(v || '').trim();
  renderProductGallery();
}

function clearProductGallerySearch() {
  _pgKeyword = '';
  const inp = document.getElementById('productSearch');
  if (inp) inp.value = '';
  renderProductGallery();
}

function previewProductImage(id) {
  const p = (_pgCatalogRows || []).find(r => Number(r.id) === Number(id));
  if (!p) { toast('商品不存在，请刷新图库', 'warning'); return; }
  const aliases = _pgAliasList(p.aliases).filter(Boolean).join('、');
  const chips = [];
  if (p.mold_no) chips.push(`<span class="product-gchip">模号 ${esc(p.mold_no)}</span>`);
  if (p.category) chips.push(`<span class="product-gchip">${esc(p.category)}</span>`);
  if (p.material) chips.push(`<span class="product-gchip">${esc(p.material)}</span>`);
  if (p.is_active === false) chips.push('<span class="product-gchip off">已停用</span>');
  const img = p.preview_url
    ? `<img src="${esc(p.preview_url)}" alt="${esc(p.name)}" style="width:100%;max-height:360px;object-fit:contain;background:#fff;border-radius:10px;border:1px solid var(--line-3);">`
    : '<div style="width:100%;height:220px;border-radius:10px;border:1px dashed var(--line);background:var(--bg-2);display:flex;align-items:center;justify-content:center;color:var(--text-4);font-size:13px;">暂无预览图</div>';
  openModal('💎 ' + p.name, `<div style="display:flex;flex-direction:column;gap:12px;">
    ${img}
    <div style="font-size:12px;color:var(--text-5);line-height:1.7;">
      ${p.mold_no ? `商品模号：${esc(p.mold_no)}（一个模号对应一个产品）<br>` : ''}
      ${aliases ? `标准名/别名：${esc(p.name)}${aliases ? ' / ' + esc(aliases) : ''}<br>` : ''}
      ${p.thumb_url ? '已上传缩略图 + 预览图两档（浏览器端压缩）' : '尚未上传图片'}
    </div>
    <div class="product-gchips">${chips.join('')}</div>
    ${isAdmin() ? `<div style="display:flex;justify-content:flex-end;gap:8px;"><button class="btn-secondary" onclick="closeModal();openProductEditModal(${Number(p.id)})">✏️ 编辑</button></div>` : ''}
  </div>`);
}

function _pgClearEditImage() {
  if (_pgEditImage) {
    if (_pgEditImage.thumbUrl) URL.revokeObjectURL(_pgEditImage.thumbUrl);
    if (_pgEditImage.previewUrl) URL.revokeObjectURL(_pgEditImage.previewUrl);
  }
  _pgEditImage = null;
}

function _pgRenderPickedPreview() {
  const box = document.getElementById('pgImgPreview');
  if (!box) return;
  if (_pgEditImage) {
    box.innerHTML = `<div style="display:flex;gap:12px;align-items:flex-end;margin-top:8px;flex-wrap:wrap;">
      <div style="text-align:center;"><img src="${_pgEditImage.thumbUrl}" style="width:88px;height:88px;object-fit:cover;border-radius:8px;border:1px solid var(--line);display:block;"><div style="font-size:11px;color:var(--text-5);margin-top:3px;">缩略图 ${_pgFmtSize(_pgEditImage.thumbBlob.size)}</div></div>
      <div style="text-align:center;"><img src="${_pgEditImage.previewUrl}" style="width:128px;height:128px;object-fit:contain;border-radius:8px;border:1px solid var(--line);background:#fff;display:block;"><div style="font-size:11px;color:var(--text-5);margin-top:3px;">预览图 ${_pgFmtSize(_pgEditImage.previewBlob.size)}</div></div>
    </div>`;
    return;
  }
  if (_pgEditOld && !_pgRemoveImage && (_pgEditOld.thumb_url || _pgEditOld.preview_url)) {
    box.innerHTML = `<div style="display:flex;gap:12px;align-items:flex-end;margin-top:8px;flex-wrap:wrap;">
      ${_pgEditOld.thumb_url ? `<div style="text-align:center;"><img src="${esc(_pgEditOld.thumb_url)}" style="width:88px;height:88px;object-fit:cover;border-radius:8px;border:1px solid var(--line);display:block;"><div style="font-size:11px;color:var(--text-5);margin-top:3px;">当前缩略图</div></div>` : ''}
      ${_pgEditOld.preview_url ? `<div style="text-align:center;"><img src="${esc(_pgEditOld.preview_url)}" style="width:128px;height:128px;object-fit:contain;border-radius:8px;border:1px solid var(--line);background:#fff;display:block;"><div style="font-size:11px;color:var(--text-5);margin-top:3px;">当前预览图</div></div>` : ''}
    </div>`;
    return;
  }
  box.innerHTML = '<div style="font-size:12px;color:var(--text-5);margin-top:6px;">尚未选择图片</div>';
}

/* ================== 录入弹窗的下拉选项 ================== */
const _PG_CATEGORY_BASE = ['手镯', '手链', '项链', '挂坠', '套链', '戒指', '耳饰', '手串', '脚链', '项圈', '金条', '金豆', '摆件'];
const _PG_MATERIAL_BASE = ['足金', '22K', '18K', '铂金', '钯金', '钻石', '翡翠', '珍珠', '和田玉'];
const _PG_NAME_CAT_RULES = [
  ['手镯', '手镯'], ['手链', '手链'], ['项链', '项链'], ['挂坠', '挂坠'], ['套链', '套链'],
  ['戒指', '戒指'], ['钻戒', '戒指'], ['耳饰', '耳饰'], ['手串', '手串'], ['脚链', '脚链'],
  ['项圈', '项圈'], ['金条', '金条'], ['金豆', '金豆'], ['摆件', '摆件']
];

/** 从订单商品名称（如 足金手链(串)）推断二级类别（手链）；推断不了归「其他」 */
function _pgInferNameCategory(name) {
  const n = String(name || '');
  for (let i = 0; i < _PG_NAME_CAT_RULES.length; i++) {
    if (n.includes(_PG_NAME_CAT_RULES[i][0])) return _PG_NAME_CAT_RULES[i][1];
  }
  return '其他';
}

/** 订单商品名称对应的材质（足金/22K/18K/铂金按字典分组；珠宝类按名称回填珍珠/和田玉/翡翠） */
function _pgDictMaterialForName(name) {
  try {
    if (typeof PRODUCT_DICT !== 'undefined' && PRODUCT_DICT) {
      const keys = Object.keys(PRODUCT_DICT);
      for (let i = 0; i < keys.length; i++) {
        if ((PRODUCT_DICT[keys[i]] || []).indexOf(name) >= 0) {
          if (['足金', '22K', '18K', '铂金'].indexOf(keys[i]) >= 0) return keys[i];
          break;
        }
      }
    }
  } catch (e) {}
  const n = String(name || '');
  if (n.includes('和田玉')) return '和田玉';
  if (n.includes('珍珠')) return '珍珠';
  if (n.includes('翡翠')) return '翡翠';
  return '';
}

/** 固选项 + 图库已有值（兼容旧数据）+ 当前值 + 「其他」，去重保序 */
function _pgSelectOptions(base, existing, current) {
  const out = base.slice();
  (existing || []).forEach(v => {
    const t = String(v || '').trim();
    if (t && out.indexOf(t) < 0) out.push(t);
  });
  const cur = String(current || '').trim();
  if (cur && out.indexOf(cur) < 0) out.push(cur);
  if (out.indexOf('其他') < 0) out.push('其他');
  return out;
}

/**
 * 标准名称弹层的一级/二级数据：完全复用开单页的商品字典 PRODUCT_DICT。
 * 一级 = 材质组（足金 / 22K / 18K / 铂金 / 珠宝 / 其他），二级 = 该组下的订单商品名称。
 * 另附「图库已有」分组，兼容图库里已经录入过的自定义名称。
 */
function _pgNameGroupsAll(category) {
  const cat = String(category || '').trim();
  const fixedCat = _PG_CATEGORY_BASE.indexOf(cat) >= 0 || cat === '其他';
  const groups = [];
  const seen = new Set();
  // 选了固定类别（手镯/手链/…/其他）时，只保留该类别下的订单商品名称；未分类或旧类别（如黄金）展示全部
  const belongs = n => !fixedCat || _pgInferNameCategory(n) === cat;
  try {
    if (typeof PRODUCT_DICT !== 'undefined' && PRODUCT_DICT) {
      Object.keys(PRODUCT_DICT).forEach(label => {
        const opts = (PRODUCT_DICT[label] || []).filter(n => {
          if (!belongs(n)) return false;
          const key = _pgNorm(n);
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        if (opts.length) groups.push({ label, opts });
      });
    }
  } catch (e) { warn('[商品图库] 读取商品字典失败', e && e.message); }
  const extras = [];
  (_pgCatalogRows || []).forEach(r => {
    const n = String(r.name || '').trim();
    if (!n || seen.has(_pgNorm(n))) return;
    if (_pgNormMold(n) === _pgNormMold(r.mold_no || '')) return; // 当时没填标准名、用模号占位的，不进下拉
    if (!belongs(n)) return;
    seen.add(_pgNorm(n));
    extras.push(n);
  });
  if (extras.length) groups.push({ label: '图库已有', opts: extras });
  return groups;
}

let _pgNameActiveCat = '';

/** 在弹层里渲染某类别下的一级材质组与二级商品名称（如类别=手镯 → 足金/足金手镯、22K/22K手镯…） */
function _pgShowNameCat(cat) {
  const box = document.getElementById('pgNameCats');
  const wrap = document.getElementById('pgNameSubWrap');
  if (!wrap) return;
  const catSel = document.getElementById('pgCategory');
  const curCategory = catSel ? String(catSel.value || '').trim() : '';
  const groups = _pgNameGroupsAll(curCategory);
  if (!groups.length) {
    _pgNameActiveCat = '';
    if (box) box.innerHTML = '';
    wrap.innerHTML = '<div style="color:var(--text-5);font-size:12px;text-align:center;margin-top:60px;line-height:1.7;">该类别下暂无订单商品名称<br>可直接用别名或模号显示</div>';
    return;
  }
  let g = null;
  for (let i = 0; i < groups.length; i++) { if (groups[i].label === cat) { g = groups[i]; break; } }
  if (!g) g = groups[0];
  _pgNameActiveCat = g.label;
  if (box) {
    box.innerHTML = groups.map(x => `<div class="pg-name-cat${x.label === g.label ? ' active' : ''}" data-cat="${esc(x.label)}" onclick="showProductNameCat(this, '${jsAttr(x.label)}')">${esc(x.label)}</div>`).join('');
  }
  const cur = String(document.getElementById('pgName')?.value || '').trim();
  wrap.innerHTML = `<div class="pg-name-opt${cur ? '' : ' active'}" onclick="pickProductName('')">（不选，按别名或模号显示）</div>` +
    g.opts.map(n => `<div class="pg-name-opt${n === cur ? ' active' : ''}" data-name="${esc(n)}" onclick="pickProductName(this.getAttribute('data-name'))">${esc(n)}</div>`).join('');
}

/** 点标准名称输入框 / ▼ 按钮：展开或收起二级选择面板 */
function toggleProductNamePicker() {
  const panel = document.getElementById('pgNamePicker');
  if (!panel) return;
  const isOpen = panel.style.display === 'block';
  if (isOpen) { panel.style.display = 'none'; return; }
  panel.style.display = 'block';
  const curCategory = String(document.getElementById('pgCategory')?.value || '').trim();
  const groups = _pgNameGroupsAll(curCategory);
  if (!groups.length) { _pgShowNameCat(''); return; }
  const mat = String(document.getElementById('pgMaterial')?.value || '').trim();
  let cat = '';
  for (let i = 0; i < groups.length; i++) { if (groups[i].label === mat) { cat = mat; break; } }
  if (!cat) {
    for (let i = 0; i < groups.length; i++) { if (groups[i].label === _pgNameActiveCat) { cat = _pgNameActiveCat; break; } }
  }
  _pgShowNameCat(cat || groups[0].label);
}

/** 类别变化：按新类别重新过滤标准名称面板；已选标准名不属于新类别时清空 */
function onProductCategoryChanged(el) {
  const cat = el ? String(el.value || '').trim() : '';
  const fixedCat = _PG_CATEGORY_BASE.indexOf(cat) >= 0 || cat === '其他';
  const inp = document.getElementById('pgName');
  const cur = inp ? String(inp.value || '').trim() : '';
  if (cur && fixedCat && _pgInferNameCategory(cur) !== cat) {
    if (inp) inp.value = '';
  }
  const panel = document.getElementById('pgNamePicker');
  if (panel && panel.style.display === 'block') _pgShowNameCat('');
}

/** 内联 onclick：点左侧一级材质组，右侧切到该组商品名称 */
function showProductNameCat(el, cat) {
  _pgShowNameCat(String(cat || ''));
}

/** 点选二级商品名称：回填输入框，并自动带出类别和材质；传空字符串则清空标准名称 */
function pickProductName(name) {
  const v = String(name || '').trim();
  const inp = document.getElementById('pgName');
  if (inp) inp.value = v;
  const panel = document.getElementById('pgNamePicker');
  if (panel) panel.style.display = 'none';
  if (!v) return;
  const catSel = document.getElementById('pgCategory');
  if (catSel) catSel.value = _pgInferNameCategory(v);
  const mat = _pgDictMaterialForName(v);
  const matSel = document.getElementById('pgMaterial');
  if (matSel && mat) {
    matSel.value = mat;
    if (matSel.value !== mat) matSel.value = ''; // 材质下拉里没有该选项时清空，避免错值
  }
}

function openProductEditModal(id) {
  if (!isAdmin()) { toast('只有店长 / 超级管理员可以维护商品图库', 'warning'); return; }
  _pgClearEditImage();
  _pgRemoveImage = false;
  _pgCompressing = false;
  _pgEditId = id ? Number(id) : null;
  _pgEditOld = _pgEditId ? ((_pgCatalogRows || []).find(r => Number(r.id) === _pgEditId) || null) : null;
  if (_pgEditId && !_pgEditOld) { toast('商品不存在，请刷新图库', 'warning'); _pgEditId = null; return; }
  const p = _pgEditOld || {};
  const aliases = _pgAliasList(p.aliases).filter(Boolean).join('，');
  const hasOldImg = !!(p.thumb_url || p.preview_url);
  const existingCats = (_pgCatalogRows || []).map(r => r.category);
  const existingMats = (_pgCatalogRows || []).map(r => r.material);
  const catOptions = _pgSelectOptions(_PG_CATEGORY_BASE, existingCats, p.category);
  const matOptions = _pgSelectOptions(_PG_MATERIAL_BASE, existingMats, p.material);
  const curCat = String(p.category || '').trim();
  const curMat = String(p.material || '').trim();
  const curName = (p.name && _pgNormMold(p.name) !== _pgNormMold(p.mold_no || '')) ? String(p.name).trim() : '';
  _pgNameActiveCat = '';
  const nameGroups = _pgNameGroupsAll(curCat);
  const nameCatsHtml = nameGroups.map(g => `<div class="pg-name-cat" data-cat="${esc(g.label)}" onclick="showProductNameCat(this, '${jsAttr(g.label)}')">${esc(g.label)}</div>`).join('');
  openModal(_pgEditId ? '编辑商品图' : '新增商品图', `<div>
    <div class="fg"><label>商品模号（牌仔/模号）*</label><input id="pgMoldNo" value="${esc(p.mold_no || '')}" placeholder="如：ZM12345（数字开头会自动补 ZM）" onblur="normalizeProductMoldInput(this)"></div>
    <div class="fg-row">
      <div class="fg"><label>类别（用于分类展示，并过滤标准名称）</label><select id="pgCategory" onchange="onProductCategoryChanged(this)"><option value="">（未分类）</option>${catOptions.map(c => `<option value="${esc(c)}"${c === curCat ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      <div class="fg"><label>材质</label><select id="pgMaterial"><option value="">（不填）</option>${matOptions.map(m => `<option value="${esc(m)}"${m === curMat ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></div>
    </div>
    <div class="fg">
      <label>标准名称（二级展示 · 选了类别会自动过滤为对应订单商品名称；不选时用第一个别名或模号显示）</label>
      <div style="display:flex;">
        <input id="pgName" value="${esc(curName)}" placeholder="点右侧 ▼ 选择：先选材质，再选商品名称" readonly onclick="toggleProductNamePicker()" style="border-radius:8px 0 0 8px;border-right:none;cursor:pointer;background:var(--white);">
        <button type="button" class="btn-secondary" style="padding:0 12px;border-radius:0 8px 8px 0;white-space:nowrap;flex-shrink:0;" onclick="toggleProductNamePicker()">▼ 选择</button>
      </div>
      <div id="pgNamePicker" style="display:none;margin-top:6px;border:1px solid var(--line-3);border-radius:8px;background:var(--white);padding:8px;">
        <div style="display:flex;gap:8px;height:200px;">
          <div id="pgNameCats" style="width:74px;border-right:1px solid var(--line-3);padding-right:6px;overflow-y:auto;flex-shrink:0;">${nameCatsHtml}</div>
          <div id="pgNameSubWrap" style="flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:2px;"><div style="color:var(--text-5);font-size:12px;text-align:center;margin-top:60px;">← 请先选材质</div></div>
        </div>
      </div>
    </div>
    <div class="fg"><label>别名（可选，多个用逗号 / 顿号分隔；可填内部系统系列名称、常用名、习惯叫法，按标准名或别名辅助匹配）</label><input id="pgAliases" value="${esc(aliases)}" placeholder="如：足金手链，手链，古法系列，客户常说的叫法"></div>
    <div class="fg">
      <label>商品图片（选一张手机照片，自动压缩成两档 WebP）</label>
      <div style="background:#fff7e6;border:1px solid #ffe0a3;color:#ad6800;border-radius:8px;padding:7px 10px;font-size:12px;line-height:1.6;margin-bottom:8px;">📷 拍摄提示：尽量把产品拍大、拍清楚，让首饰占满画面（不要拍太远）；成品缩略图只有 200px，拍得太小会看不清。</div>
      <input id="pgFile" type="file" accept="image/*" onchange="onProductImagePicked(this)">
      <div id="pgImgInfo" style="font-size:12px;color:var(--text-5);margin-top:6px;line-height:1.6;">${hasOldImg ? '已有图片；不重新选择则保留原图' : '只上传压缩后的缩略图（长边 200px）和预览图（长边 480px），不保存手机原图；原图请尽量把产品拍大'}</div>
      <div id="pgImgPreview"></div>
      ${hasOldImg ? '<button type="button" class="link-btn danger" style="margin-top:8px;font-size:12px;" onclick="clearProductEditImage()">🗑 清除已有图片</button>' : ''}
    </div>
    <div class="fg"><label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input id="pgActive" type="checkbox" ${p.is_active === false ? '' : 'checked'} style="width:auto;margin:0;"> 启用（在客户画像「买过的商品」中匹配展示）</label></div>
    <button class="btn-primary" style="width:100%;padding:12px;font-size:14px;" id="pgSaveBtn" onclick="saveProductGallery()">保存</button>
  </div>`);
  _pgRenderPickedPreview();
}

function clearProductEditImage() {
  _pgClearEditImage();
  _pgRemoveImage = true;
  const box = document.getElementById('pgImgPreview');
  if (box) box.innerHTML = '<div style="font-size:12px;color:var(--danger);margin-top:6px;">保存后将清除已有图片</div>';
  const info = document.getElementById('pgImgInfo');
  if (info) info.textContent = '已标记清除图片；也可以重新选择一张新图片覆盖';
}

async function onProductImagePicked(input) {
  const f = input && input.files && input.files[0];
  if (!f) return;
  const info = document.getElementById('pgImgInfo');
  if (info) { info.textContent = '正在压缩图片...'; info.style.color = 'var(--brand)'; }
  _pgCompressing = true;
  const btn = document.getElementById('pgSaveBtn');
  if (btn) { btn.disabled = true; btn.textContent = '图片压缩中...'; }
  try {
    const r = await compressProductImage(f);
    _pgClearEditImage();
    _pgRemoveImage = false;
    _pgEditImage = Object.assign({}, r, {
      thumbUrl: URL.createObjectURL(r.thumbBlob),
      previewUrl: URL.createObjectURL(r.previewBlob)
    });
    const total = r.thumbBlob.size + r.previewBlob.size;
    const pct = r.sourceSize > 0 ? Math.max(0, Math.round((1 - total / r.sourceSize) * 100)) : 0;
    const typeLabel = r.thumbBlob.type === 'image/webp' ? 'WebP' : 'JPEG（浏览器不支持 WebP，已自动回退）';
    if (info) {
      info.style.color = 'var(--text-5)';
      info.textContent = `原图 ${_pgFmtSize(r.sourceSize)} → 缩略图 ${r.thumbW}×${r.thumbH} ${_pgFmtSize(r.thumbBlob.size)} + 预览图 ${r.previewW}×${r.previewH} ${_pgFmtSize(r.previewBlob.size)}（${typeLabel}，省 ${pct}%）`;
    }
    _pgRenderPickedPreview();
  } catch (e) {
    _pgClearEditImage();
    _pgRemoveImage = !!( _pgEditOld && (_pgEditOld.thumb_url || _pgEditOld.preview_url) ) ? _pgRemoveImage : false;
    if (info) { info.style.color = 'var(--danger)'; info.textContent = (e && e.message) || '图片压缩失败'; }
    if (input) input.value = '';
    toast((e && e.message) || '图片压缩失败', 'error');
    _pgRenderPickedPreview();
  } finally {
    _pgCompressing = false;
    if (btn) { btn.disabled = false; btn.textContent = '保存'; }
  }
}

async function _pgUploadBlob(path, blob) {
  const { error } = await db.storage.from(_PG_BUCKET).upload(path, blob, {
    upsert: true,
    contentType: blob.type || 'image/webp',
    cacheControl: '31536000'
  });
  if (error) throw error;
  const { data } = db.storage.from(_PG_BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

async function _pgRemoveStorageUrls(urls) {
  const paths = [];
  (urls || []).forEach(u => {
    const p = _pgStoragePathFromUrl(u);
    if (p && paths.indexOf(p) < 0) paths.push(p);
  });
  if (!paths.length) return;
  try {
    const { error } = await db.storage.from(_PG_BUCKET).remove(paths);
    if (error) warn('[商品图库] 清理旧图片失败', error.message || error);
  } catch (e) { warn('[商品图库] 清理旧图片失败', e && e.message); }
}

async function saveProductGallery() {
  if (!isAdmin()) { toast('只有店长 / 超级管理员可以维护商品图库', 'warning'); return; }
  if (_pgCompressing) { toast('图片还在压缩，请稍等', 'warning'); return; }
  const moldEl = document.getElementById('pgMoldNo');
  const moldNo = _pgNormMold(moldEl?.value || '');
  if (!moldNo) { toast('请填写商品模号（如 ZM12345）', 'error'); if (moldEl) moldEl.focus(); return; }
  if (moldEl) moldEl.value = moldNo;
  const dup = (_pgCatalogRows || []).find(r => Number(r.id) !== _pgEditId && _pgNormMold(r.mold_no) === moldNo);
  if (dup) { toast(`模号 ${moldNo} 已在图库中（${dup.name}），请直接编辑原商品，或换一个模号`, 'error'); return; }
  const nameInput = (document.getElementById('pgName')?.value || '').trim();
  const aliasesRaw = (document.getElementById('pgAliases')?.value || '').trim();
  const aliases = [];
  aliasesRaw.split(/[,，、;；\n]+/).forEach(a => {
    const v = a.trim();
    if (v && aliases.indexOf(v) < 0 && _pgNorm(v) !== _pgNorm(nameInput)) aliases.push(v);
  });
  const name = nameInput || aliases[0] || moldNo;
  const category = (document.getElementById('pgCategory')?.value || '').trim() || null;
  const material = (document.getElementById('pgMaterial')?.value || '').trim() || null;
  const isActive = !!document.getElementById('pgActive')?.checked;

  const btn = document.getElementById('pgSaveBtn');
  if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }
  const uploadedPaths = [];
  try {
    const payload = {
      mold_no: moldNo,
      name,
      aliases,
      category,
      material,
      is_active: isActive,
      updated_at: new Date().toISOString()
    };
    const oldUrls = _pgEditOld ? [_pgEditOld.thumb_url, _pgEditOld.preview_url] : [];

    if (_pgEditImage) {
      const tag = Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      const extOf = b => b.type === 'image/webp' ? 'webp' : (b.type === 'image/jpeg' ? 'jpg' : 'png');
      const thumbPath = `${tag}/thumb.${extOf(_pgEditImage.thumbBlob)}`;
      const previewPath = `${tag}/preview.${extOf(_pgEditImage.previewBlob)}`;
      const thumbUrl = await _pgUploadBlob(thumbPath, _pgEditImage.thumbBlob);
      uploadedPaths.push(thumbPath);
      const previewUrl = await _pgUploadBlob(previewPath, _pgEditImage.previewBlob);
      uploadedPaths.push(previewPath);
      payload.thumb_url = thumbUrl;
      payload.preview_url = previewUrl;
    } else if (_pgRemoveImage) {
      payload.thumb_url = null;
      payload.preview_url = null;
    }

    if (_pgEditId) {
      const { error } = await db.from('product_gallery').update(payload).eq('id', _pgEditId);
      if (error) throw error;
    } else {
      payload.created_by = (me && me.id) || null;
      payload.created_at = new Date().toISOString();
      const { error } = await db.from('product_gallery').insert(payload);
      if (error) throw error;
    }

    // 图片换了或清除了，旧文件从 Storage 删掉（失败只记日志，不影响保存结果）
    if (oldUrls.some(Boolean) && (_pgEditImage || _pgRemoveImage)) {
      await _pgRemoveStorageUrls(oldUrls);
    }

    const wasEdit = !!_pgEditId;
    _pgClearEditImage();
    _pgEditId = null; _pgEditOld = null; _pgRemoveImage = false;
    closeModal();
    toast(wasEdit ? '✅ 商品已更新' : '✅ 商品图已新增', 'success');
    _pgCatalogLoaded = false; _pgCatalogAt = 0;
    await loadProductGallery(true);
  } catch (e) {
    if (uploadedPaths.length) {
      try { await db.storage.from(_PG_BUCKET).remove(uploadedPaths); } catch (_) {}
    }
    toast('保存失败：' + _pgFriendlyError(e), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '保存'; }
  }
}

async function deleteProductGallery(id) {
  if (!isAdmin()) { toast('只有店长 / 超级管理员可以维护商品图库', 'warning'); return; }
  const p = (_pgCatalogRows || []).find(r => Number(r.id) === Number(id));
  if (!p) { toast('商品不存在，请刷新图库', 'warning'); return; }
  const ok = await appConfirm(`确定删除商品【${p.name}】？图片也会一并删除，客户画像里将不再显示这张图。`, { title: '删除商品图', okText: '删除' });
  if (!ok) return;
  try {
    const { error } = await db.from('product_gallery').delete().eq('id', Number(id));
    if (error) throw error;
    await _pgRemoveStorageUrls([p.thumb_url, p.preview_url]);
    toast('已删除商品图', 'success');
    _pgCatalogLoaded = false; _pgCatalogAt = 0;
    await loadProductGallery(true);
  } catch (e) {
    toast('删除失败：' + _pgFriendlyError(e), 'error');
  }
}

/* ================== 5. 客户画像「买过的商品」 ================== */

/** 口径与「品类偏好」一致：只统计已完成、未删除订单的明细；按最近购买时间倒序 */
function buildPurchasedProductsHtml(orders, items) {
  const completed = (orders || []).filter(o => o && ['已完成', 'completed'].includes(o.status) && !o.is_deleted);
  if (!completed.length) return '<span style="color:var(--text-5);font-size:12px;font-weight:400;">暂无成交商品</span>';
  const orderMap = {};
  completed.forEach(o => { orderMap[String(o.id)] = o; });

  const agg = new Map();
  (items || []).forEach(oi => {
    const o = orderMap[String(oi.order_id)];
    if (!o) return;
    const rawName = String(oi.product_name || '').trim();
    const rawMold = String(oi.product_moldno || '').trim();
    const moldKey = _pgNormMold(rawMold);
    if (!rawName && !moldKey) return;
    // 一个模号一个产品：先按模号精确匹配；没命中时按标准名/别名辅助（同名多款不猜）
    const prod = _pgMatchProduct(rawName, rawMold);
    const key = prod ? ('p:' + prod.id) : (moldKey ? ('m:' + moldKey) : ('n:' + _pgNorm(rawName)));
    let g = agg.get(key);
    if (!g) {
      g = {
        name: prod ? prod.name : (rawName || moldKey),
        product: prod,
        mold_no: prod ? (prod.mold_no || rawMold) : rawMold,
        qty: 0, count: 0, lastTs: 0, lastDate: '', purchases: []
      };
      agg.set(key, g);
    }
    const q = Number(oi.quantity);
    g.qty += (Number.isFinite(q) && q > 0) ? q : 1;
    g.count += 1;
    const d = o.order_date || o.created_at || '';
    const ts = d ? new Date(d).getTime() : 0;
    if (ts > g.lastTs) { g.lastTs = ts; g.lastDate = d; }
    g.purchases.push({ order: o, item: oi, date: d, ts });
  });

  const list = Array.from(agg.values()).sort((a, b) =>
    (b.lastTs - a.lastTs) || (b.count - a.count) || String(a.name).localeCompare(String(b.name), 'zh-CN')
  );
  list.forEach(g => g.purchases.sort((a, b) => b.ts - a.ts));
  _profileBoughtItems = list;

  if (!list.length) return '<span style="color:var(--text-5);font-size:12px;font-weight:400;">暂无成交商品</span>';

  // 默认只展示一行：电脑端 4 列、手机端 3 列；多出的收进「展开全部」
  const maxShow = 4;
  const cards = list.map((g, i) => {
    const prod = g.product || {};
    const thumbHtml = prod.thumb_url
      ? `<img class="bought-thumb" src="${esc(prod.thumb_url)}" loading="lazy" alt="${esc(g.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"><div class="bought-ph" style="display:none;">💎</div>`
      : `<div class="bought-ph">${prod.id ? '💎' : '🖼️'}</div>`;
    const metaParts = [];
    if (g.mold_no) metaParts.push(g.mold_no);
    if (g.count > 1) metaParts.push(`买过 ${g.count} 次`);
    else if (g.lastDate) metaParts.push(dateStr(g.lastDate));
    const meta = metaParts.join(' · ') || '已购买';
    return `<div class="bought-item${i >= maxShow ? ' bought-extra' : ''}" onclick="openProfileBoughtDetail(${i})" title="点击查看图片和购买记录${g.mold_no ? '（模号 ' + esc(g.mold_no) + '）' : ''}">
      <div class="bought-thumb-box">${thumbHtml}</div>
      <div class="bought-name">${esc(g.name)}</div>
      <div class="bought-meta" title="${esc(meta)}">${esc(meta)}</div>
    </div>`;
  }).join('');

  let more = '';
  if (list.length > maxShow) {
    more = `<div class="bought-all-btn" data-expanded="0" onclick="toggleProfileBoughtAll(this)">展开全部 ${list.length} 款 ▾</div>`;
  } else if (list.length === 4) {
    // 正好 4 款：电脑端一行放得下不显示按钮，手机端一行只放 3 个，需要「更多」才能看到第 4 个
    more = `<div class="bought-all-btn bought-more-mobile" data-expanded="0" onclick="toggleProfileBoughtAll(this)">展开全部 ${list.length} 款 ▾</div>`;
  }
  const missingHint = _pgCatalogError
    ? '<span style="color:var(--warn);margin-left:6px;">商品图库未初始化，暂显示占位图</span>'
    : '';
  return `<div class="bought-summary">共 ${list.length} 款 · 模号优先，标准名/别名辅助，最近购买优先${missingHint}</div>
    <div class="bought-grid">${cards}</div>${more}`;
}

function toggleProfileBoughtAll(btn) {
  const wrap = btn.parentElement;
  const grid = wrap ? wrap.querySelector('.bought-grid') : null;
  if (!grid) return;
  const expanded = btn.getAttribute('data-expanded') === '1';
  grid.classList.toggle('expanded', !expanded);
  btn.setAttribute('data-expanded', expanded ? '0' : '1');
  btn.textContent = expanded ? `展开全部 ${_profileBoughtItems.length} 款 ▾` : '收起 ▴';
}

function openProfileBoughtDetail(i) {
  const g = _profileBoughtItems[Number(i)];
  if (!g) { toast('商品信息已刷新，请重新打开画像', 'warning'); return; }
  const p = g.product || {};
  const imgHtml = p.preview_url
    ? `<img src="${esc(p.preview_url)}" alt="${esc(g.name)}" style="width:100%;max-height:340px;object-fit:contain;background:#fff;border-radius:10px;border:1px solid var(--line-3);">`
    : `<div style="width:100%;height:200px;border-radius:10px;border:1px dashed var(--line);background:var(--bg-2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--text-4);font-size:13px;">
        <div style="font-size:34px;">💎</div>
        <div>${p.id ? '这款商品还没有上传图片' : (g.mold_no ? '商品图库里还没有模号 ' + esc(g.mold_no) + ' 的图片，也没匹配到同名商品' : '商品图库里没有匹配到这款商品（可让店长按标准名/别名+模号录入）')}</div>
      </div>`;
  const chips = [];
  if (p.mold_no || g.mold_no) chips.push(`<span class="product-gchip">模号 ${esc(p.mold_no || g.mold_no)}</span>`);
  if (p.category) chips.push(`<span class="product-gchip">${esc(p.category)}</span>`);
  if (p.material) chips.push(`<span class="product-gchip">${esc(p.material)}</span>`);
  const rows = g.purchases.map(pu => {
    const q = Number(pu.item.quantity);
    const qty = (Number.isFinite(q) && q > 0) ? q : 1;
    const sub = (pu.item.subtotal !== null && pu.item.subtotal !== undefined && pu.item.subtotal !== '')
      ? `¥${fmt(pu.item.subtotal)}` : '';
    return `<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px dashed var(--line-3);font-size:12px;">
      <div style="flex:1;min-width:0;">
        <div style="font-weight:600;color:var(--text);">${esc(pu.order.order_no || ('订单#' + pu.order.id))}</div>
        <div style="color:var(--text-5);margin-top:2px;">${dateStr(pu.date)} · ×${qty}</div>
      </div>
      <div style="color:var(--danger);font-weight:600;flex-shrink:0;">${sub}</div>
      <button class="link-btn blue" style="flex-shrink:0;" onclick="closeModal();openOrderDetailFromProfileLazy('${jsAttr(String(pu.order.id))}')">看订单</button>
    </div>`;
  }).join('');
  openModal('🛍️ ' + g.name, `<div style="display:flex;flex-direction:column;gap:14px;">
    ${imgHtml}
    ${chips.length ? `<div class="product-gchips">${chips.join('')}</div>` : ''}
    <div style="background:var(--white);border:1px solid var(--line-3);border-radius:10px;padding:10px 12px;">
      <div style="font-size:13px;font-weight:600;color:var(--text);margin-bottom:4px;">购买记录（${g.purchases.length} 笔 · 共 ${g.qty} 件）</div>
      ${rows}
    </div>
  </div>`);
}

// 供懒加载后的页面/画像经全局访问（函数声明本身已在 window，无需额外赋值）