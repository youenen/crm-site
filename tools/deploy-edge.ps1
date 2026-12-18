# ============================================================
# deploy-edge.ps1  —— 把 edge\ 下的 Edge 函数部署到 Supabase
# 用法：
#   .\tools\deploy-edge.ps1                      # 部署脚本里登记的全部函数
#   .\tools\deploy-edge.ps1 -Only app_api        # 只部署指定函数
#   .\tools\deploy-edge.ps1 -DryRun              # 只做打包检查，不真部署
# 前置：本机执行过一次登录（PowerShell 会拦 npm 的 .ps1 包装脚本，用 cmd /c supabase login）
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

# CLI 的登录令牌存在 Windows 凭据管理器里，不在 ~/.supabase/access-token 文件里，
# 所以不能用 Test-Path 判断登录状态，只能拿一次真实调用去探。
$cli = Join-Path $env:APPDATA 'npm\supabase.cmd'
if (-not (Test-Path -LiteralPath $cli)) {
  $g = Get-Command supabase.cmd -ErrorAction SilentlyContinue
  if (-not $g) { throw '找不到 supabase CLI，请先 npm i -g supabase' }
  $cli = $g.Source
}

$env:SUPABASE_NO_UPDATE_CHECK = '1'
if (-not $env:SUPABASE_ACCESS_TOKEN) {
  & $cli functions list --project-ref $ProjectRef *> $null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "未登录 Supabase CLI，先在终端执行：" -ForegroundColor Yellow
    Write-Host "  cmd /c supabase login"
    exit 1
  }
}
foreach ($k in $map.Keys) {
  Write-Host "`n===== 部署 $k =====" -ForegroundColor Cyan
  & $cli functions deploy $k --project-ref $ProjectRef --workdir $stage --yes
  if ($LASTEXITCODE -ne 0) { Write-Host "❌ $k 部署失败（退出码 $LASTEXITCODE）" -ForegroundColor Red; exit $LASTEXITCODE }
  Write-Host "✅ $k 部署完成" -ForegroundColor Green
}
Write-Host "`n全部完成。" -ForegroundColor Green
