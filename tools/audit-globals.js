// 上传前体检：全局命名冲突 / 内联处理器缺函数 / 重复 id
// 用法：node .\tools\audit-globals.js
// 背景：这套前端十几个 js 全在同一个全局作用域，顶层 const/let 会遮蔽别处 window.xxx 的函数，
//       而且不报错、只是静默失效（2026-12-15 就因此让开单页客户搜索不过滤）。
//       每次改完 js 跑一遍，输出为空即安全。
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const order = (() => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  let list;
  if (/js\/min\/app-bundle\.min\.js/.test(html)) {
    // 首屏已合并成 app-bundle.min.js：顺序从拼接稿里的分段注释读，
    // 保证体检仍在「按源文件」进行，能精确指出是哪个文件出的问题。
    // 拼接稿放在 tools/.cache（中间产物，不进站点目录）。
    const rawPath = path.join(root, 'tools', '.cache', 'bundle.raw.js');
    if (!fs.existsSync(rawPath)) { console.error('找不到 tools/.cache/bundle.raw.js，先跑 .\\tools\\build-min.ps1'); process.exit(2); }
    list = [...fs.readFileSync(rawPath, 'utf8').matchAll(/\/\* =+ (app-[\w.-]+?) =+ \*\//g)].map(m => m[1] + '.js');
  } else {
    // 兼容引用压缩产物（js/min/app-core.min.js）的情况：映射回源码文件名，检查的永远是源文件
    list = [...html.matchAll(/<script\s+src="\.?\/?js\/(?:min\/)?(app-[\w.-]+?|config)(?:\.min)?\.js(?:\?[^"]*)?"/g)]
      .map(m => m[1] + '.js');
  }
  // 懒加载模块不在 index.html 的 <script> 里，但仍共用全局作用域，必须一起体检
  // （否则它们导出的函数会被判成「内联处理器调用了不存在的函数」）
  const insertAfter = {
    'app-bi-reports.js': 'app-bi.js',
    'app-recycle.js': 'app-calendar.js',
    'app-order-detail.js': 'app-order-form.js',
    'app-aftersales.js': 'app-message.js',
    'app-product.js': 'app-system.js'
  };
  Object.entries(insertAfter).forEach(([lazy, after]) => {
    if (list.includes(lazy)) return;
    const i = list.indexOf(after);
    list.splice(i >= 0 ? i + 1 : list.length, 0, lazy);
  });
  return [...new Set(list)];
})();
if (!order.length) { console.error('没能从 index.html 里读出脚本顺序'); process.exit(2); }
const src = {};
order.forEach(f => { src[f] = fs.readFileSync(path.join(root, 'js', f), 'utf8'); });
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const topDecl = {};
function declScan(file, text) {
  const re = /^(?:async\s+)?(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/gm;
  let m;
  while ((m = re.exec(text))) (topDecl[m[1]] = topDecl[m[1]] || []).push(file);
}
order.forEach(f => declScan(f, src[f]));
const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
inlineScripts.forEach((s, i) => declScan('index.html#inline' + i, s));

// 已确认属「有意为之」的撞名，不再报警（写清原因，避免下次又当成 bug 查一遍）
const ALLOW = {
  switchPage: 'app-aftersales.js 有意包装 window.switchPage（内部已保存原函数再调用）'
};

// 只统计「赋的是函数」的情况：= function / = (...) => / = async
const winFn = {};
const winVal = {};
order.forEach(f => {
  const re = /(?:window|self|globalThis)\.([A-Za-z_$][\w$]*)\s*=(?!=)\s*([^\n;]{0,40})/g;
  let m;
  while ((m = re.exec(src[f]))) {
    const rhs = m[2].trim();
    if (rhs === m[1] || rhs === m[1] + ',') continue; // window.X = X 这种同文件再导出，函数声明本身就已在 window 上，无害
    const isFn = /^(async\s*)?function\b|^\(|^[A-Za-z_$][\w$]*\s*=>/.test(rhs);
    (isFn ? winFn : winVal)[m[1]] = (isFn ? winFn : winVal)[m[1]] || [];
    (isFn ? winFn : winVal)[m[1]].push(f);
  }
});

// 内联事件处理器里调用的裸函数名
const skip = new Set(['if', 'for', 'while', 'switch', 'return', 'typeof', 'new', 'function', 'catch',
  'Number', 'String', 'parseInt', 'parseFloat', 'JSON', 'Math', 'Date', 'confirm', 'alert', 'prompt',
  'Boolean', 'Array', 'Object', 'void', 'await', 'setTimeout', 'this', 'go']);
const calls = {};
const scanCalls = t => {
  for (const c of t.matchAll(/(?:^|[^.\w$'"`])([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (!skip.has(c[1])) calls[c[1]] = (calls[c[1]] || 0) + 1;
  }
};
for (const m of html.matchAll(/\bon(?:click|change|input|keyup|keydown|focus|blur|submit|mouseover)\s*=\s*"([^"]*)"/g)) scanCalls(m[1]);
order.forEach(f => {
  for (const m of src[f].matchAll(/\bon(?:click|change|input|keyup|keydown|focus|blur|mouseover)\s*=\\?["']([^"']{0,160})/g)) scanCalls(m[1]);
});

const known = new Set([...Object.keys(topDecl), ...Object.keys(winFn), ...Object.keys(winVal)]);
let bad = 0;
const say = (t, lines) => { if (lines.length) { bad += lines.length; console.log('\n■ ' + t); lines.forEach(l => console.log('  ' + l)); } };

say('内联处理器调用了不存在的函数（点了会报错）',
  Object.keys(calls).filter(n => !known.has(n)).sort());

say('同一个 window.xxx 被多个文件赋成函数（后加载的覆盖前一个，静默失效）',
  Object.entries(winFn).filter(([, v]) => new Set(v).size > 1).map(([n, v]) => n + ' <- ' + [...new Set(v)].join(', ')));

say('顶层 const/let 与 window.xxx 撞名（裸名读到的是 const，改 window.xxx 不生效）',
  Object.keys(topDecl)
    .filter(n => (winFn[n] || winVal[n]) && !ALLOW[n])
    .sort()
    .map(n => n + '  (声明于 ' + [...new Set(topDecl[n])].join(', ') + '；另有 window.' + n + ' <- ' + [...new Set([...(winFn[n] || []), ...(winVal[n] || [])])].join(', ') + ')'));

const ids = {};
for (const m of html.matchAll(/\sid\s*=\s*"([^"]+)"/g)) ids[m[1]] = (ids[m[1]] || 0) + 1;
say('index.html 里重复的 id（getElementById 只会拿到第一个）',
  Object.entries(ids).filter(([, v]) => v > 1).map(([n, v]) => n + ' x' + v));

// ===== 死代码扫描：只定义、没有调用点的顶层函数（只出清单，不自动删） =====
// A 档「零引用」：全项目（含 index.html 的内联脚本与 onclick）除定义处外一次都没出现，基本可以删。
// B 档「有引用无调用」：名字出现过但从不带括号调用，可能是回调（addEventListener 第二个参数）、
//       也可能是 typeof xxx === 'function' 这种存在性判断，删之前必须人工确认。
const fnMap = new Map();
order.forEach(f => {
  src[f].split('\n').forEach((l, i) => {
    const m = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(l);
    if (!m) return;
    const at = f + ':' + (i + 1);
    fnMap.set(m[1], (fnMap.get(m[1]) || []).concat(at));
  });
});
const corpus = order.map(f => src[f]).join('\n') + '\n' + html;
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const deadA = [];
const deadB = [];
fnMap.forEach((at, name) => {
  const e = reEsc(name);
  const seen = (corpus.match(new RegExp('(?<![\\w$.])' + e + '(?![\\w$])', 'g')) || []).length;
  const withParen = (corpus.match(new RegExp('(?<![\\w$.])' + e + '\\s*\\(', 'g')) || []).length;
  const defs = (corpus.match(new RegExp('function\\s+' + e + '\\s*\\(', 'g')) || []).length;
  const where = at.join(' , ');
  if (seen <= 1) deadA.push(where + '  ' + name);
  else if (withParen - defs <= 0) deadB.push(where + '  ' + name + '（出现 ' + seen + ' 次，无调用点）');
});

console.log('\n■ 死代码 A 档：全项目零引用，可删（' + deadA.length + ' 个）');
deadA.forEach(l => console.log('  ' + l));
console.log('\n■ 死代码 B 档：有引用但无调用点，需人工确认（' + deadB.length + ' 个）');
deadB.forEach(l => console.log('  ' + l));

if (!bad) console.log('\n✅ 未发现全局命名冲突 / 缺失函数 / 重复 id');
else console.log('\n⚠️  共 ' + bad + ' 处可疑，逐条确认后再上传');
console.log('（检查范围：' + order.join(' → ') + '）');
