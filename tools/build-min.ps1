# ============================================================
# build-min.ps1 —— 逐文件压缩前端 JS（第 3 批性能优化）
# 用法：.\tools\build-min.ps1
# 说明：
#   * 只压缩、不打包（不 bundle）。这套前端靠 index.html 的 inline onclick 调全局函数，
#     一旦 bundle 成 iife，顶层函数会被关进闭包，所有按钮都会失灵。
#   * 源码文件不动，产物放 js\min\<name>.min.js；index.html 引用的是 min 版。
#   * 改了源码要重跑本脚本，否则发布目录里跑的还是旧压缩文件（sync-deploy.ps1 会拦你）。
# ============================================================
param(
  [string]$Root = 'F:\备份\crm-site - 副本'
)

$ErrorActionPreference = 'Stop'
$files = @(
  'config', 'app-core', 'app-shared', 'app-order-list', 'app-order-form', 'app-order-detail',
  'app-order-ai', 'app-script', 'app-calendar', 'app-recycle', 'app-customer', 'app-bi',
  'app-bi-reports', 'app-aftersales', 'app-system', 'app-message', 'app-boot'
)

$outDir = Join-Path $Root 'js\min'
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

$before = 0; $after = 0
foreach ($f in $files) {
  $src = Join-Path $Root "js\$f.js"
  $out = Join-Path $outDir "$f.min.js"
  if (-not (Test-Path -LiteralPath $src)) { throw "源文件不存在: $src" }
  # --charset=utf8：不加的话中文会被转成 \uXXXX，体积反而变大
  & npx --yes esbuild $src --minify --target=es2020 --charset=utf8 --outfile=$out --log-level=error
  if ($LASTEXITCODE -ne 0) { throw "esbuild 失败: $f" }
  $b = (Get-Item -LiteralPath $src).Length
  $a = (Get-Item -LiteralPath $out).Length
  $before += $b; $after += $a
  "{0,-22} {1,9:N0} → {2,8:N0}   {3,5:P0}" -f $f, $b, $a, ($a / $b)
}
""
"合计 {0:N0} → {1:N0} 字节，省 {2:P0}" -f $before, $after, (1 - $after / $before)
"产物目录：$outDir"
"下一步：.\tools\sync-deploy.ps1"
