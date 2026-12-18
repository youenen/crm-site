# ============================================================
# deploy-edge.ps1  —— 一次性把三个 Edge 函数部署到 Supabase
# 用法：
#   .\tools\deploy-edge.ps1                 # 部署全部三个
#   .\tools\deploy-edge.ps1 app_api         # 只部署指定函数
#   .\tools\deploy-edge.ps1 -DryRun         # 只做打包检查，不真部署
# 前置：本机执行过一次 `supabase login`（令牌存在 ~/.supabase/access-token）
# ============================================================
param(
  [string[]]$Only = @(),
  [string]$ProjectRef = 'ktdhpejnuueosmyiynzg',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

# 函数名 → 仓库里的源文件（全部集中在 edge\ 下，和线上保持同一份）
$known = [ordered]@{
  'app_api'                   = Join-Path $root 'edge\app_api.ts'
  'sop_scan_engine'           = Join-Path $root 'edge\sop_scan_engine.ts'
  'staff_manager'             = Join-Path $root 'edge\staff_manager.ts'
  'create_order_with_customer'= Join-Path $root 'edge\create_order_with_customer.ts'
}

$map = [ordered]@{}
if ($Only.Count -gt 0) {
  foreach ($n in $Only) {
    if (-not $known.Contains($n)) { throw "未知函数名: $n（可选 $($known.Keys -join ' / ')）" }
    if (-not (Test-Path -LiteralPath $known[$n])) { throw "找不到源文件: $($known[$n])" }
    $map[$n] = $known[$n]
  }
} else {
  foreach ($k in $known.Keys) {
    if (Test-Path -LiteralPath $known[$k]) { $map[$k] = $known[$k] }
    else { Write-Host "[skip] $k 缺少源文件 $($known[$k])，本次不部署（从 Dashboard 拉回源码后即可纳入）" -ForegroundColor DarkYellow }
  }
}

foreach ($k in $map.Keys) {
  if (-not (Test-Path -LiteralPath $map[$k])) { throw "找不到源文件: $($map[$k])" }
}

$stage = Join-Path $env:TEMP 'crm_fn_stage'
if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $stage 'supabase\functions') -Force | Out-Null

foreach ($k in $map.Keys) {
  $dir = Join-Path $stage "supabase\functions\$k"
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
  Copy-Item -LiteralPath $map[$k] -Destination (Join-Path $dir 'index.ts') -Force
  $sz = (Get-Item -LiteralPath (Join-Path $dir 'index.ts')).Length
  Write-Host ("[stage] {0,-16} <- {1}  ({2:N0} B)" -f $k, (Split-Path -Leaf $map[$k]), $sz)
}

@"
project_id = "$ProjectRef"
"@ | Set-Content -LiteralPath (Join-Path $stage 'supabase\config.toml') -Encoding utf8

if ($DryRun) { Write-Host "[dry-run] 打包目录已就绪: $stage（未调用 CLI）"; exit 0 }

$tokenFile = Join-Path $env:USERPROFILE '.supabase\access-token'
if (-not $env:SUPABASE_ACCESS_TOKEN -and -not (Test-Path -LiteralPath $tokenFile)) {
  Write-Host "缺少登录令牌。请在本机终端执行一次： supabase login" -ForegroundColor Yellow
  Write-Host "（浏览器里确认后令牌会自动存到 $tokenFile，之后本脚本就不再需要登录）"
  exit 1
}

$cli = (Get-Command supabase -ErrorAction SilentlyContinue).Source
if (-not $cli) { throw '找不到 supabase CLI，请先 npm i -g supabase' }

$env:SUPABASE_NO_UPDATE_CHECK = '1'
foreach ($k in $map.Keys) {
  Write-Host "`n===== 部署 $k =====" -ForegroundColor Cyan
  & $cli functions deploy $k --project-ref $ProjectRef --workdir $stage --yes
  if ($LASTEXITCODE -ne 0) { Write-Host "❌ $k 部署失败（退出码 $LASTEXITCODE）" -ForegroundColor Red; exit $LASTEXITCODE }
  Write-Host "✅ $k 部署完成" -ForegroundColor Green
}
Write-Host "`n全部完成。" -ForegroundColor Green
