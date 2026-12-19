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

# 源目录 js\ 下有、发布目录里还没有的文件（典型：js\min\*.min.js 压缩产物）也要一起带上去，
# 否则 index.html 引用了它们、Pages 却是 404，整站白屏。
$sdJs = Join-Path $Src 'js'
if (Test-Path -LiteralPath $sdJs) {
  Get-ChildItem -LiteralPath $sdJs -File -Recurse -Filter *.js | Where-Object { $_.Name -notmatch '\.bak' -and $_.Name -notmatch '^_' } | ForEach-Object {
    $rel = $_.FullName.Substring($Src.Length).TrimStart('\')
    $d = Join-Path $Dst $rel
    $dup = $false
    foreach ($x in $pairs) { if ($x[1] -eq $d) { $dup = $true; break } }
    if (-not $dup) { $pairs += ,@($_.FullName, $d) }
  }
}

# 压缩产物过期检查：源码改了却没重跑 build-min → 传上去线上还是旧代码。宁可不传。
$minDir = Join-Path $Src 'js\min'
if ((Test-Path -LiteralPath $minDir) -and -not $Check) {
  $stale = @()
  Get-ChildItem -LiteralPath $minDir -Filter *.min.js -File | ForEach-Object {
    $base = $_.Name -replace '\.min\.js$', '.js'
    $srcFile = Join-Path $Src ('js\' + $base)
    if ((Test-Path -LiteralPath $srcFile) -and ((Get-Item -LiteralPath $srcFile).LastWriteTime -gt $_.LastWriteTime.AddSeconds(2))) { $stale += $base }
  }
  if ($stale.Count) {
    Write-Host "❌ 这些源文件比压缩产物新，先跑 .\tools\build-min.ps1 再同步：" -ForegroundColor Red
    $stale | ForEach-Object { Write-Host "   js\$_" -ForegroundColor Red }
    exit 1
  }

  # 合并产物 app-bundle.min.js 的过期检查：逐文件检查覆盖不到它（没有对应的 app-bundle.js 源）
  $bundle = Join-Path $minDir 'app-bundle.min.js'
  if (Test-Path -LiteralPath $bundle) {
    $bTime = (Get-Item -LiteralPath $bundle).LastWriteTime
    $newer = Get-ChildItem -LiteralPath (Join-Path $Src 'js') -Filter 'app-*.js' -File |
      Where-Object { $_.Name -notmatch '\.bak' -and $_.LastWriteTime -gt $bTime.AddSeconds(2) }
    if ($newer.Count) {
      Write-Host "❌ 首屏合并产物 app-bundle.min.js 比这些源文件旧，先跑 .\tools\build-min.ps1：" -ForegroundColor Red
      $newer | ForEach-Object { Write-Host ("   js\" + $_.Name) -ForegroundColor Red }
      exit 1
    }
  }
}

$changed = @(); $same = 0; $blocked = @(); $missing = @()
foreach ($p in $pairs) {
  $rel0 = $p[1].Substring($Dst.Length).TrimStart('\')
  if (-not (Test-Path -LiteralPath $p[1])) {
    # 源目录里新增的文件（典型：js\min 下的压缩产物）：发布目录还没有，建目录直接复制
    $changed += [pscustomobject]@{ 文件 = $rel0 + '（新增）'; 源 = (Get-FileHash -Algorithm MD5 -LiteralPath $p[0]).Hash.Substring(0,8); 发布 = '—' }
    if (-not $Check) {
      $parent = Split-Path -Parent $p[1]
      if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
      Copy-Item -LiteralPath $p[0] -Destination $p[1] -Force
    }
    continue
  }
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
