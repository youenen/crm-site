# ============================================================
# sync-deploy.ps1 —— 把主工作区的站点文件同步到 Cloudflare Pages 发布目录
# 用法：
#   .\tools\sync-deploy.ps1            # 同步并列出改了哪些文件
#   .\tools\sync-deploy.ps1 -Check     # 只比对，不复制
#   .\tools\sync-deploy.ps1 -Force     # 发布目录手改过也照样覆盖
# 规则：
#   1) 只同步「发布目录里已有」的站点文件，不往发布目录塞 db/、edge/、tools/ 之类
#   2) 发布目录里某个文件比主工作区还新（说明是直接手改的），默认跳过并警告，
#      避免把人手改的内容（例如商品字典）在同步时覆盖掉
# ============================================================
param(
  [string]$Src = 'F:\备份\crm-site - 副本',
  [string]$Dst = 'F:\备份\crm-site',
  [switch]$Check,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Src)) { throw "源目录不存在: $Src" }
if (-not (Test-Path -LiteralPath $Dst)) { throw "发布目录不存在: $Dst" }

# 站点文件白名单（发布目录里实际存在的这些东西才同步）
$siteFiles = @('index.html', 'style.css', 'sw.js', 'manifest.json', 'h5.html', 'wecom.html', '_worker.js')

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

$changed = @(); $same = 0; $blocked = @(); $missing = @()
foreach ($p in $pairs) {
  $sHash = (Get-FileHash -Algorithm MD5 -LiteralPath $p[0]).Hash
  $dHash = (Get-FileHash -Algorithm MD5 -LiteralPath $p[1]).Hash
  if ($sHash -eq $dHash) { $same++; continue }
  $rel = $p[1].Substring($Dst.Length).TrimStart('\')
  # 发布目录这个文件比主工作区新 = 有人直接改过发布目录，默认不覆盖（避免吃掉手改内容）
  $dTime = (Get-Item -LiteralPath $p[1]).LastWriteTime
  $sTime = (Get-Item -LiteralPath $p[0]).LastWriteTime
  if (-not $Force -and $dTime -gt $sTime.AddSeconds(2)) {
    $blocked += [pscustomobject]@{ 文件 = $rel; 发布目录改于 = $dTime.ToString('MM-dd HH:mm'); 主副本改于 = $sTime.ToString('MM-dd HH:mm') }
    continue
  }
  $changed += [pscustomobject]@{ 文件 = $rel; 源 = $sHash.Substring(0,8); 发布 = $dHash.Substring(0,8) }
  if (-not $Check) { Copy-Item -LiteralPath $p[0] -Destination $p[1] -Force }
}

Write-Host ("比对 {0} 个文件：一致 {1}，需要更新 {2}，跳过 {3}" -f $pairs.Count, $same, $changed.Count, $blocked.Count)
if ($blocked.Count) {
  Write-Host "⚠️ 以下文件是直接在发布目录里改的，比主副本新，已跳过同步（避免覆盖手改内容）：" -ForegroundColor Yellow
  $blocked | Format-Table -AutoSize | Out-String | Write-Host
  Write-Host "   要保留这些改动：把内容搬进主副本对应文件再同步；确实要用主副本覆盖：加 -Force 重跑。" -ForegroundColor Yellow
}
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
