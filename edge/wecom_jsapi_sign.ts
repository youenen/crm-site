// ============================================================
// 企业微信 JS-SDK 签名接口（预留骨架） 2026-12-18
//
// 现状：还没有 CorpID / Secret，所以这个函数部署后一律返回 configured:false，
//       前端侧边栏会显示「等待接入」，不会报错。
// 以后：在 Supabase → Edge Functions → Secrets 里配上
//       WECOM_CORP_ID / WECOM_AGENT_ID / WECOM_SECRET，
//       不改一行代码，同一个地址就开始返回真实签名。
//
// 请求：POST { "url": "https://my-crm-cy6.pages.dev/wecom.html?..." }
// 返回：{ configured:true, corpId, agentId, timestamp, nonceStr, signature }
//       或 { configured:false, hint:"..." }
// ============================================================

import { serve } from "https://deno.land/std@0.192.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function nonce(len = 16) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

// SHA-1（Web Crypto 不提供 sha1，这里用标准实现，避免额外依赖）
function sha1(str: string): string {
  function rotl(n: number, s: number) { return (n << s) | (n >>> (32 - s)); }
  const utf8 = new TextEncoder().encode(str);
  const words: number[] = [];
  for (let i = 0; i < utf8.length; i++) {
    words[i >> 2] = (words[i >> 2] || 0) | (utf8[i] << (24 - (i % 4) * 8));
  }
  words[utf8.length >> 2] = (words[utf8.length >> 2] || 0) | (0x80 << (24 - (utf8.length % 4) * 8));
  const len = utf8.length * 8;
  const nWords = (((utf8.length + 8) >> 6) + 1) * 16;
  while (words.length < nWords) words.push(0);
  words[nWords - 2] = Math.floor(len / 0x100000000);
  words[nWords - 1] = len & 0xffffffff;

  let H0 = 0x67452301, H1 = 0xEFCDAB89, H2 = 0x98BADCFE, H3 = 0x10325476, H4 = 0xC3D2E1F0;
  const w = new Array(80);
  for (let i = 0; i < nWords; i += 16) {
    let a = H0, b = H1, c = H2, d = H3, e = H4;
    for (let j = 0; j < 80; j++) {
      if (j < 16) w[j] = words[i + j] | 0;
      else w[j] = rotl(w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16], 1);
      let f: number, k: number;
      if (j < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
      else if (j < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
      else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
      else { f = b ^ c ^ d; k = 0xCA62C1D6; }
      const t = (rotl(a, 5) + f + e + k + w[j]) | 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = t;
    }
    H0 = (H0 + a) | 0; H1 = (H1 + b) | 0; H2 = (H2 + c) | 0; H3 = (H3 + d) | 0; H4 = (H4 + e) | 0;
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return hex(H0) + hex(H1) + hex(H2) + hex(H3) + hex(H4);
}

// access_token 缓存（7200 秒有效，这里保守存 6000 秒）
let _tokenCache: { token: string; exp: number } | null = null;

async function getAccessToken(corpId: string, secret: string): Promise<string | null> {
  const now = Date.now();
  if (_tokenCache && _tokenCache.exp > now) return _tokenCache.token;
  const r = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${corpId}&corpsecret=${secret}`);
  const j = await r.json();
  if (!j.access_token) {
    console.error('❌ 取 access_token 失败：', JSON.stringify(j));
    return null;
  }
  _tokenCache = { token: j.access_token, exp: now + 6000 * 1000 };
  return j.access_token;
}

let _ticketCache: { ticket: string; exp: number } | null = null;

async function getJsapiTicket(token: string): Promise<string | null> {
  const now = Date.now();
  if (_ticketCache && _ticketCache.exp > now) return _ticketCache.ticket;
  const r = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/get_jsapi_ticket?access_token=${token}`);
  const j = await r.json();
  if (!j.ticket) {
    console.error('❌ 取 jsapi_ticket 失败：', JSON.stringify(j));
    return null;
  }
  _ticketCache = { ticket: j.ticket, exp: now + 6000 * 1000 };
  return j.ticket;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const corpId = Deno.env.get('WECOM_CORP_ID') || '';
  const secret = Deno.env.get('WECOM_SECRET') || '';
  const agentId = Deno.env.get('WECOM_AGENT_ID') || '';

  // 未配置：返回明确状态，前端据此显示「等待接入」，不当作错误
  if (!corpId || !secret) {
    return new Response(JSON.stringify({
      configured: false,
      hint: '尚未配置企业微信：请在 Edge Functions → Secrets 添加 WECOM_CORP_ID / WECOM_SECRET / WECOM_AGENT_ID'
    }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const url = String(body.url || '').split('#')[0];
    if (!url) {
      return new Response(JSON.stringify({ configured: true, error: '缺少 url 参数' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const token = await getAccessToken(corpId, secret);
    if (!token) throw new Error('access_token 获取失败，检查 CorpID / Secret');
    const ticket = await getJsapiTicket(token);
    if (!ticket) throw new Error('jsapi_ticket 获取失败');

    const timestamp = Math.floor(Date.now() / 1000);
    const nc = nonce();
    const raw = `jsapi_ticket=${ticket}&noncestr=${nc}&timestamp=${timestamp}&url=${url}`;
    const signature = sha1(raw);

    return new Response(JSON.stringify({
      configured: true, corpId, agentId, timestamp, nonceStr: nc, signature
    }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (e) {
    console.error('❌ 签名失败：', e);
    return new Response(JSON.stringify({ configured: true, error: String(e && e.message || e) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
