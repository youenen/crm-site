# ============================================================
# pull-edge.ps1 —— 把 Supabase 上已部署、但仓库 edge\ 里还没有的 Edge 函数拉回本地
#
# 用法：
#   supabase login                                  # 只需一次
#   .\tools\pull-edge.ps1                           # 只列清单，不下载
#   .\tools\pull-edge.ps1 -Pull                     # 缺什么拉什么到 edge\ 下
#   .\tools\pull-edge.ps1 -Pull -All                # 全部覆盖下载（会用线上覆盖本地，慎用）
#
# 拉回来的是「线上正在跑的那份」，不是历史备份，可以直接接进 deploy-edge.ps1 部署。
# ============================================================
param(
  [string]$ProjectRef = 'ktdhpejnuueosmyiynzg',
  [switch]$Pull,
  [switch]$All
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$edgeDir = Join-Path $root 'edge'

$tokenFile = Join-Path $env:USERPROFILE '.supabase\access-token'
if (-not $env:SUPABASE_ACCESS_TOKEN -and -not (Test-Path -LiteralPath $tokenFile)) {
  Write-Host "缺少登录令牌，先在本机终端执行一次：" -ForegroundColor Yellow
  Write-Host "  supabase login"
  Write-Host "（浏览器点确认后令牌自动存到 $tokenFile）"
  exit 1
}

$cli = (Get-Command supabase -ErrorAction SilentlyContinue).Source
if (-not $cli) { throw '找不到 supabase CLI，请先 npm i -g supabase' }
$env:SUPABASE_NO_UPDATE_CHECK = '1'

Write-Host "读取线上函数列表（project=$ProjectRef）..." -ForegroundColor Cyan
$raw = & $cli functions list --project-ref $ProjectRef --output-format json 2>$null
if ($LASTEXITCODE -ne 0 -or -not $raw) { throw '拉取函数列表失败，检查登录状态或 project-ref' }
$list = $raw | ConvertFrom-Json
$names = @($list | ForEach-Object { $_.name ?? $_.slug ?? $_.Name })
if (-not $names.Count) { throw '线上没有函数或返回格式不认识' }

$stage = Join-Path $env:TEMP 'crm_edge_pull'
if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }

$missing = @()
Write-Host "`n线上函数 / 仓库状态" -ForegroundColor Cyan
foreach ($n in $names) {
  $local = Join-Path $edgeDir "$n.ts"
  if (Test-Path -LiteralPath $local) {
    $sz = (Get-Item -LiteralPath $local).Length
    Write-Host ("  ✅ {0,-28} 已有（{1:N0} B）" -f $n, $sz) -ForegroundColor Green
  } else {
    Write-Host ("  ❌ {0,-28} 仓库里没有" -f $n) -ForegroundColor Yellow
    $missing += $n
  }
}

if (-not $Pull) {
  if ($missing.Count) {
    Write-Host "`n缺 $($missing.Count) 个：$($missing -join ', ')" -ForegroundColor Yellow
    Write-Host "加 -Pull 参数即可拉回 edge\（先 supabase login）"
  } else { Write-Host "`n仓库不缺函数。" -ForegroundColor Green }
  exit 0
}

$targets = if ($All) { $names } else { $missing }
if (-not $targets.Count) { Write-Host "`n没有需要下载的函数（要强制覆盖加 -All）" -ForegroundColor Green; exit 0 }

New-Item -ItemType Directory -Path (Join-Path $stage 'supabase\functions') -Force | Out-Null
foreach ($n in $targets) {
  Write-Host "`n===== 下载 $n =====" -ForegroundColor Cyan
  & $cli functions download $n --project-ref $ProjectRef --workdir $stage --yes
  if ($LASTEXITCODE -ne 0) { Write-Host "❌ $n 下载失败" -ForegroundColor Red; continue }
  $src = Join-Path $stage "supabase\functions\$n\index.ts"
  if (-not (Test-Path -LiteralPath $src)) { Write-Host "❌ $n 下载后找不到 index.ts" -ForegroundColor Red; continue }
  Copy-Item -LiteralPath $src -Destination (Join-Path $edgeDir "$n.ts") -Force
  $sz = (Get-Item -LiteralPath (Join-Path $edgeDir "$n.ts")).Length
  Write-Host ("✅ {0} → edge\{0}.ts（{1:N0} B）" -f $n, $sz) -ForegroundColor Green
}

Write-Host "`n下一步：.\tools\deploy-edge.ps1 -DryRun 确认都能打包；新函数如需部署，我已写在脚本的 `$known 里就够，没写的加一行即可。" -ForegroundColor Cyan
