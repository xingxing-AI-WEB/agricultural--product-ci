# 卸载后端服务 / 计划任务
param(
  [string]$TaskName = 'XiangzhuServer',
  [string]$BackupTaskName = 'XiangzhuDbBackup'
)

$ErrorActionPreference = 'Continue'

foreach ($name in @($TaskName, $BackupTaskName)) {
  $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if ($task) {
    Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    Write-Host "[OK] 已删除计划任务：$name" -ForegroundColor Green
  }
}

$nssm = Get-Command nssm -ErrorAction SilentlyContinue
if (-not $nssm -and (Test-Path (Join-Path $PSScriptRoot 'nssm.exe'))) { $nssm = @{ Source = (Join-Path $PSScriptRoot 'nssm.exe') } }
if ($nssm) {
  & $nssm.Source stop $TaskName 2>$null | Out-Null
  & $nssm.Source remove $TaskName confirm 2>$null | Out-Null
  Write-Host "[OK] 已删除 Windows 服务：$TaskName（如存在）" -ForegroundColor Green
}

Write-Host '如需彻底停止当前正在运行的后端进程：Get-Process node | Where-Object { $_.Path -like "*nodejs*" } | Stop-Process'
