# ============================================================
# sync-deploy.ps1 —— 把主工作区的站点文件同步到 Cloudflare Pages 发布目录
# 用法：
#   .\tools\sync-deploy.ps1            # 同步并列出改了哪些文件
#   .\tools\sync-deploy.ps1 -Check     # 只比对，不复制
# 规则：只同步「发布目录里已有」的站点文件，不往发布目录塞 db/、edge/、tools/ 之类
# ============================================================
param(
  [string]$Src = 'F:\备份\crm-site - 副本',
  [string]$Dst = 'F:\备份\crm-site',
  [switch]$Check
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Src)) { throw "源目录不存在: $Src" }
if (-not (Test-Path -LiteralPath $Dst)) { throw "发布目录不存在: $Dst" }

# 站点文件白名单（发布目录里实际存在的这些东西才同步）
$siteFiles = @('index.html', 'style.css', 'sw.js', 'manifest.json', 'h5.html', '_worker.js')

$pairs = @()
foreach ($f in $siteFiles) {
  $s = Join-Path $Src $f
  $d = Join-Path $Dst $f
  if ((Test-Path -LiteralPath $d) -and (Test-Path -LiteralPath $s)) { $pairs += ,@($s, $d) }
}
foreach ($dir in @('js', 'images')) {
  $sd = Join-Path $Src $dir
  $dd = Join-Path $Dst $dir
  if (-not ((Test-Path -LiteralPath $sd) -and (Test-Path -LiteralPath $dd))) { continue }
  Get-ChildItem -LiteralPath $dd -File -Recurse | ForEach-Object {
    $rel = $_.FullName.Substring($Dst.Length).TrimStart('\')
    $s = Join-Path $Src $rel
    if (Test-Path -LiteralPath $s) { $pairs += ,@($s, $_.FullName) }
  }
}

$changed = @(); $same = 0; $missing = @()
foreach ($p in $pairs) {
  $sHash = (Get-FileHash -Algorithm MD5 -LiteralPath $p[0]).Hash
  $dHash = (Get-FileHash -Algorithm MD5 -LiteralPath $p[1]).Hash
  if ($sHash -eq $dHash) { $same++; continue }
  $changed += [pscustomobject]@{ 文件 = $p[1].Substring($Dst.Length).TrimStart('\'); 源 = $sHash.Substring(0,8); 发布 = $dHash.Substring(0,8) }
  if (-not $Check) { Copy-Item -LiteralPath $p[0] -Destination $p[1] -Force }
}

Write-Host ("比对 {0} 个文件：一致 {1}，需要更新 {2}" -f $pairs.Count, $same, $changed.Count)
if ($changed.Count) {
  $changed | Format-Table -AutoSize | Out-String | Write-Host
  if (-not $Check) {
    $again = 0
    foreach ($p in $pairs) {
      if ((Get-FileHash -Algorithm MD5 -LiteralPath $p[0]).Hash -ne (Get-FileHash -Algorithm MD5 -LiteralPath $p[1]).Hash) { $again++ }
    }
    if ($again -gt 0) { Write-Host "❌ 仍有 $again 个文件不一致，请检查是否被占用" -ForegroundColor Red; exit 1 }
    Write-Host "✅ 已同步，全部哈希一致，可以把 $Dst 上传到 Cloudflare Pages 了" -ForegroundColor Green
  }
} else {
  Write-Host "✅ 发布目录已经是最新的，直接把 $Dst 上传即可" -ForegroundColor Green
}
