export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. 拦截 /api/proxy 路径的请求，转发给 Supabase
    if (url.pathname.startsWith('/api/proxy/')) {
      const supabaseUrl = 'https://ktdhpejnuueosmyiynzg.supabase.co';
      // 替换掉 /api/proxy 前缀
      const targetPath = url.pathname.replace('/api/proxy', '');
      const targetUrl = supabaseUrl + targetPath + url.search;

      // 复制请求头，处理跨域
      const newHeaders = new Headers(request.headers);
      // Host 由 fetch 根据 targetUrl 自动设置，手动指定会导致与目标域名不一致（曾写死成另一个项目域名，导致请求必失败）
      newHeaders.delete('Host');
      newHeaders.delete('Origin');
      newHeaders.delete('Referer');

      if (request.method === 'OPTIONS') {
        return new Response(null, {
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': '*',
          },
        });
      }

      const response = await fetch(targetUrl, {
        method: request.method,
        headers: newHeaders,
        body: request.body,
        redirect: 'manual',
      });

      // 注意：原来写的是 new Response(response.body, response)，把 Response 当 init 传。
      // ResponseInit 只认 status / statusText / headers 三项，其它会被忽略，
      // 线上实测结果就是 Content-Range 丢失 → supabase-js 的 count:'exact' 永远是 null
      // → 导航角标只能退回「拉全表 id 数行数」，每个角标两个请求、还带一堆数据。
      // 这里显式复制 headers，并声明 CORS 可读头，count 才能正常回来。
      const outHeaders = new Headers(response.headers);
      outHeaders.set('Access-Control-Allow-Origin', '*');
      outHeaders.set('Access-Control-Expose-Headers',
        'Content-Range, Range-Unit, Content-Location, X-Total-Count, Preference-Applied, Location');

      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: outHeaders,
      });
    }

    // 2. 其他请求（如网页、JS、CSS）正常读取静态文件
    return env.ASSETS.fetch(request);
  }
};