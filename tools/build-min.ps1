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

# ---- 自动发布版本号 ----
# Service Worker 用「完整 URL」做缓存 key，?v= 是它判断「文件换没换」的唯一依据。
# 所以每次压缩都顺手把 index.html 的 ?v= 和 config.js 的 ASSET_VER 改成当前时间，
# 免得人忘了改、发版后用户还在用旧缓存里的脚本。
$stamp = (Get-Date).ToString('yyyyMMddHHmm')
$utf8 = New-Object System.Text.UTF8Encoding($false)

$idxPath = Join-Path $Root 'index.html'
$idx = [System.IO.File]::ReadAllText($idxPath)
$idxNew = [regex]::Replace($idx, '\?v=[0-9A-Za-z\-\.]+', ('?v=' + $stamp))
if ($idxNew -ne $idx) { [System.IO.File]::WriteAllText($idxPath, $idxNew, $utf8) }

$cfgPath = Join-Path $Root 'js\config.js'
$cfg = [System.IO.File]::ReadAllText($cfgPath)
$cfgNew = [regex]::Replace($cfg, "const ASSET_VER = '[^']*';", ("const ASSET_VER = '" + $stamp + "';"))
if ($cfgNew -ne $cfg) { [System.IO.File]::WriteAllText($cfgPath, $cfgNew, $utf8) }

Write-Host ("发布版本号 → {0}" -f $stamp) -ForegroundColor Cyan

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

# ---- 合并首屏脚本 ----
# 每个 js 请求线上要 400-760ms（往返延迟），14 个请求就是 6 秒多；
# 合并成 1 个文件，请求数 14 → 1，不靠缓存也快。
# 只按顺序拼接、不用 --bundle --format=iife（那会把顶层函数关进闭包，inline onclick 全部失灵）。
Write-Host ''
Write-Host '--- 合并首屏脚本 ---' -ForegroundColor Cyan
& node (Join-Path $Root 'tools\build-bundle.js')
if ($LASTEXITCODE -ne 0) { throw 'build-bundle.js 失败' }
$rawBundle = Join-Path $outDir '_bundle.raw.js'
$minBundle = Join-Path $outDir 'app-bundle.min.js'
& npx --yes esbuild $rawBundle --minify --target=es2020 --charset=utf8 --outfile=$minBundle --log-level=error
if ($LASTEXITCODE -ne 0) { throw 'esbuild 合并失败' }
"首屏合并 {0:N0} → {1:N0} 字节（{2} 个请求变 1 个）" -f (Get-Item -LiteralPath $rawBundle).Length, (Get-Item -LiteralPath $minBundle).Length, $files.Count

"产物目录：$outDir"
"下一步：.\tools\sync-deploy.ps1"
