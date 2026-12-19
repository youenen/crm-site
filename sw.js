/* Service Worker —— 静态资源缓存策略（2026-12-19 重写）
 *
 * 为什么重写：
 *   上一版对 js/css 走「网络优先 + no-cache」，等于每次刷新都把 15 个脚本重新问一遍服务器，
 *   Service Worker 本来能省的时间全被这一条吃掉了。
 *
 * 现在的前提（很重要）：
 *   index.html 里每个静态资源都带 ?v=<发布版本号>，版本号由 tools\build-min.ps1 每次自动更新。
 *   版本号一变 URL 就变 → 「同 URL 直接用缓存」永远不会拿到旧代码。
 *
 * 策略：
 *   · 页面（.html、/）  → 网络优先：入口必须最新，才知道这一版的新版本号
 *   · .js / .css / 图片 → 先用缓存立即出结果，同时后台拉新版更新缓存（stale-while-revalidate）
 *   · 断网              → 回退缓存，实在没有才报 504
 *   · 同路径的旧版本条目在写入新版本时顺手删掉，不会每发一版多囤一套
 */
const CACHE_NAME = 'crm-cache-v7';
const OFFLINE_ENTRY = './index.html';

function pruneOldVersions(cache, reqUrl) {
  return cache.keys().then((keys) => {
    const u = new URL(reqUrl);
    return Promise.all(keys.map((k) => {
      const ku = new URL(k.url);
      if (ku.pathname === u.pathname && ku.search !== u.search) return cache.delete(k);
      return null;
    }));
  }).catch(() => {});
}

function putAndPrune(req, res) {
  caches.open(CACHE_NAME).then((cache) =>
    cache.put(req, res.clone()).then(() => pruneOldVersions(cache, req.url))
  ).catch(() => {});
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(['./', OFFLINE_ENTRY])).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // API / Supabase 一律不碰，业务数据必须直连
  if (!url.protocol.startsWith('http') || url.pathname.startsWith('/api/') || url.hostname.includes('supabase')) return;

  const isPage = url.pathname === '/' || url.pathname.endsWith('.html');

  if (isPage) {
    event.respondWith(
      fetch(req)
        .then((res) => { if (res && res.status === 200) putAndPrune(req, res); return res; })
        .catch(() => caches.match(req).then((hit) => hit || caches.match(OFFLINE_ENTRY) || caches.match('./')))
    );
    return;
  }

  // 静态资源：缓存优先 + 后台更新
  const hitPromise = caches.open(CACHE_NAME).then((cache) => cache.match(req));
  const netPromise = fetch(req)
    .then((res) => { if (res && res.status === 200) putAndPrune(req, res); return res; })
    .catch(() => null);

  // 后台更新也要挂进事件生命周期，否则 SW 可能在响应返回前被回收，缓存写不进去
  event.waitUntil(netPromise.then(() => {}).catch(() => {}));

  event.respondWith((async () => {
    const hit = await hitPromise;
    if (hit) return hit;
    const res = await netPromise;
    return res || new Response('离线且无缓存', { status: 504, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  })());
});
