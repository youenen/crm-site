const CACHE_NAME = 'crm-cache-v4'; 

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.json'
];

// 1. 安装：缓存基础静态文件
self.addEventListener('install', (event) => {
  self.skipWaiting(); 
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
});

// 2. 激活：清理旧版本的缓存
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// 3. 拦截请求：核心策略修复
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // 排除 API 请求和 Supabase 数据库请求，防止干扰业务数据
  if (
    !url.protocol.startsWith('http') || 
    url.pathname.startsWith('/api/') || 
    url.hostname.includes('supabase')
  ) {
    return; 
  }

  // 【核心修改】针对 JS、CSS、HTML 采用“网络优先”策略
  if (url.pathname.endsWith('.js') || url.pathname.endsWith('.css') || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          // 如果网络请求成功，第一时间克隆一份存入缓存
          if (networkResponse && networkResponse.status === 200) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseToCache);
            });
          }
          // 返回网络上的最新文件给页面
          return networkResponse;
        })
        .catch(() => {
          // 如果断网了，网络请求失败，才降级去读取缓存
          return caches.match(event.request);
        })
    );
    return;
  }

  // 其它静态资源（图片等）保持：网络优先，失败走缓存
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});