<#
  回滚到某个快照

  用法：
    pwsh -File .\tools\rollback.ps1                  # 列出所有快照
    pwsh -File .\tools\rollback.ps1 -Name 20261211_160000

  注意：
    - 回滚是镜像覆盖：快照里没有的文件，项目里会被删掉
    - 所以回滚前会自动再打一份「回滚前」的快照，误操作还能退回去
#>
param(
  [string]$Name   = "",
  [string]$Source = "F:\备份\crm-site - 副本",
  [string]$Store  = "F:\备份\_snapshots\crm-site"
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Store)) { throw "还没有任何快照：$Store" }
$snaps = Get-ChildItem -LiteralPath $Store -Directory | Sort-Object Name -Descending

if (-not $Name) {
  "可用快照（新 → 旧）："
  foreach ($s in $snaps) {
    $note = Join-Path $s.FullName '_note.txt'
    $msg = if (Test-Path $note) {
      ((Get-Content -LiteralPath $note | Where-Object { $_ -like '备注：*' }) -replace '^备注：', '')
    } else { '' }
    "  {0}   {1}" -f $s.Name, $msg
  }
  return
}

$target = Join-Path $Store $Name
if (-not (Test-Path -LiteralPath $target)) { throw "没有这个快照：$Name" }

& "$PSScriptRoot\snapshot.ps1" -Msg "回滚到 $Name 之前" -Source $Source -Store $Store | Out-Null

robocopy $target $Source /MIR /XD ".snapshots" ".git" /XF "_note.txt" /NFL /NDL /NJH /NJS /R:1 /W:1 | Out-Null
if ($LASTEXITCODE -ge 8) { throw "回滚复制失败，robocopy 退出码 $LASTEXITCODE" }

"已回滚到 $Name"
"提示：浏览器端按 Ctrl+F5 强制刷新；如果这次回滚涉及后端，记得重新部署 app_api。"