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

      const newResponse = new Response(response.body, response);
      newResponse.headers.set('Access-Control-Allow-Origin', '*');
      return newResponse;
    }

    // 2. 其他请求（如网页、JS、CSS）正常读取静态文件
    return env.ASSETS.fetch(request);
  }
};