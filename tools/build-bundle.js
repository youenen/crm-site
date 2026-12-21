// ============================================================
// build-bundle.js —— 把首屏 14 个脚本按 index.html 的顺序拼成一个文件
//
// 为什么：线上实测每个 js 请求 400-760ms（往返延迟），14 个请求串成 6 秒多，
//         而脚本总量只有 640KB。合并成 1 个文件，请求数 14 → 1，不依赖任何缓存也快。
// 为什么不用 esbuild --bundle --format=iife：
//         本项目大量使用 inline onclick="xxx()"，iife 会把顶层函数关进闭包，按钮全部失灵。
//         这里只做「按顺序拼接」，所有函数依然是全局的，行为与分开加载完全一致。
// 前提：拼接后仍是同一个全局作用域，所以顶层 const/let 不能重名（audit-globals 会查）。
// ============================================================
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
// 拼接稿是中间产物，放 tools\.cache（不进站点目录）；上线只带 app-bundle.min.js
const cacheDir = path.join(root, 'tools', '.cache');
const rawPath = path.join(cacheDir, 'bundle.raw.js');
// 这两个是懒加载模块，不进 bundle（否则首次就把它们下载了，懒加载白做）
const LAZY = ['app-bi-reports', 'app-recycle', 'app-order-detail', 'app-aftersales', 'app-product'];

function orderFromIndex() {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '');           // 去掉注释块里的调试备份引用
  return [...new Set([...html.matchAll(/js\/min\/(app-[\w-]+)\.min\.js/g)].map((m) => m[1]))];
}

function orderFromRaw() {
  if (!fs.existsSync(rawPath)) return [];
  const raw = fs.readFileSync(rawPath, 'utf8');
  return [...raw.matchAll(/\/\* =+ (app-[\w-]+?) =+ \*\//g)].map((m) => m[1]);
}

// 兜底顺序 = 合并前 index.html 的真实加载顺序，不能靠注释块推断（注释块的先后不代表执行顺序，
// app-shared 里用到 app-core 定义的 db/S，顺序一swap 就会因 TDZ 直接白屏）。
const DEFAULT_ORDER = [
  'app-core', 'app-shared', 'app-order-list', 'app-order-form', 'app-order-ai',
  'app-script', 'app-calendar', 'app-customer', 'app-bi', 'app-system',
  'app-message', 'app-boot'
];

let names = orderFromIndex().filter((n) => n !== 'app-bundle');   // index.html 还是分行引用时以它为准
if (!names.length) names = orderFromRaw();                        // 已切到 bundle：沿用上一次的顺序
if (!names.length) names = DEFAULT_ORDER.slice();                 // 拼接稿被清掉（如清缓存）
names = names.filter((n) => !LAZY.includes(n));
if (names.length !== DEFAULT_ORDER.length) {
  const miss = DEFAULT_ORDER.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !DEFAULT_ORDER.includes(n));
  if (miss.length || extra.length) {
    console.error('⚠️ 脚本顺序与基准不一致，请确认后再上传。');
    console.error('   缺少：' + (miss.join(', ') || '无') + '；多出：' + (extra.join(', ') || '无'));
    console.error('   基准顺序：' + DEFAULT_ORDER.join(' → '));
    process.exit(1);
  }
}
names = names.filter((n) => !LAZY.includes(n));
if (!names.length) { console.error('❌ 拿不到脚本顺序（index.html 里没有 js/min 引用，_bundle.raw.js 也不存在）'); process.exit(1); }

// 新增了源文件却漏进 bundle 会静默少功能，这里直接拦住
const all = fs.readdirSync(path.join(root, 'js'))
  .filter((f) => /^app-[\w-]+\.js$/.test(f))
  .map((f) => f.replace(/\.js$/, ''))
  .filter((n) => !LAZY.includes(n));
const missing = all.filter((n) => !names.includes(n));
if (missing.length) {
  console.error('❌ 这些脚本不在 bundle 顺序里，请先把它们插进 index.html 的 script 顺序：' + missing.join(', '));
  process.exit(1);
}

// 顶层 const/let/class 跨文件重名会让拼接后的文件直接语法错误，提前给可读报错
const decl = {};
const dup = [];
names.forEach((n) => {
  const src = fs.readFileSync(path.join(root, 'js', n + '.js'), 'utf8');
  for (const m of src.matchAll(/^(?:const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    if (decl[m[1]]) dup.push(m[1] + '（' + decl[m[1]] + ' / ' + n + '）');
    else decl[m[1]] = n;
  }
});
if (dup.length) { console.error('❌ 顶层声明重名，拼接后会语法错误：\n   ' + dup.join('\n   ')); process.exit(1); }

const body = names.map((n) =>
  '/* ================= ' + n + ' ================= */\n' + fs.readFileSync(path.join(root, 'js', n + '.js'), 'utf8')
).join('\n;\n');   // 用 ; 分隔，防上一个文件末尾漏分号与下一个粘连

fs.mkdirSync(cacheDir, { recursive: true });
fs.writeFileSync(rawPath, body, 'utf8');
console.log('拼接 ' + names.length + ' 个脚本 → tools/.cache/bundle.raw.js（' + Buffer.byteLength(body) + ' 字节）');
console.log('顺序：' + names.join(' → '));
