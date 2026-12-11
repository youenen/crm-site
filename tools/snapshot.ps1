<#
  项目快照 —— 给 CRM 打一个可以回滚的时间点

  用法：
    pwsh -File .\tools\snapshot.ps1 -Msg "改售后分页前"
    pwsh -File .\tools\snapshot.ps1                 # 不带备注也能打

  特点：
    - 不依赖任何第三方工具，只用系统自带的 robocopy
    - 每份快照约 2~3 MB，全量拷贝，不用担心增量链断掉
    - 快照不会自己删，攒多了手动清理旧目录即可
#>
param(
  [string]$Msg    = "",
  [string]$Source = "F:\备份\crm-site - 副本",
  [string]$Store  = "F:\备份\_snapshots\crm-site"
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Source)) { throw "项目目录不存在：$Source" }
New-Item -ItemType Directory -Path $Store -Force | Out-Null

$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$dest  = Join-Path $Store $stamp
New-Item -ItemType Directory -Path $dest -Force | Out-Null

# /E 含空目录；排除快照自身的旧目录和 _note.txt
robocopy $Source $dest /E /XD ".snapshots" ".git" /XF "_note.txt" /NFL /NDL /NJH /NJS /R:1 /W:1 | Out-Null
if ($LASTEXITCODE -ge 8) { throw "复制失败，robocopy 退出码 $LASTEXITCODE" }

$files = Get-ChildItem -LiteralPath $dest -Recurse -File
$sizeMb = [math]::Round(($files | Measure-Object Length -Sum).Sum / 1MB, 2)

@"
时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
备注：$(if ($Msg) { $Msg } else { '(无)' })
来源：$Source
文件：$($files.Count) 个，$sizeMb MB
"@ | Set-Content -LiteralPath (Join-Path $dest '_note.txt') -Encoding UTF8

"已创建快照：$stamp"
if ($Msg) { "备注：$Msg" }
"位置：$dest（$($files.Count) 个文件，$sizeMb MB）"