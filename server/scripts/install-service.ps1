# 把后端注册成开机自启的常驻服务
#
# 用法（在 server 目录下，建议以管理员身份运行 PowerShell）：
#   .\scripts\install-service.ps1                      # 默认：计划任务（登录后自启，带失败重试）
#   .\scripts\install-service.ps1 -Mode Service        # 用 NSSM 注册成 Windows 服务（需先装 nssm）
#   .\scripts\install-service.ps1 -WithBackup          # 同时注册每天 03:00 的数据库备份任务
#   .\scripts\install-service.ps1 -TaskName MyApp      # 自定义任务名
#
# 说明：Node 程序本身不是 Windows 服务，官方做法是用 nssm/winsw 包装。
# 本脚本优先用 NSSM（若已安装），否则退化为「计划任务」，两者都是开机自启 + 崩溃重试。

param(
  [ValidateSet('Task', 'Service')][string]$Mode = 'Task',
  [string]$TaskName = 'XiangzhuServer',
  [string]$BackupTaskName = 'XiangzhuDbBackup',
  [switch]$WithBackup,
  [string]$NodeExe = 'node'
)

$ErrorActionPreference = 'Stop'
$ServerDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$LogDir = Join-Path $ServerDir 'logs'
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }

function Require-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $p = New-Object Security.Principal.WindowsPrincipal($id)
  if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Warning '当前不是管理员会话：注册计划任务/服务可能失败，请右键“以管理员身份运行 PowerShell”。'
  }
}

Require-Admin

function Install-WithNssm {
  $nssm = Get-Command nssm -ErrorAction SilentlyContinue
  if (-not $nssm) {
    $local = Join-Path $PSScriptRoot 'nssm.exe'
    if (Test-Path $local) { $nssm = @{ Source = $local } }
  }
  if (-not $nssm) {
    throw '未找到 nssm。请下载 nssm.exe 放到 server/scripts/ 下，或改用默认的 -Mode Task。'
  }
  $exe = $nssm.Source
  & $exe stop $TaskName 2>$null | Out-Null
  & $exe remove $TaskName confirm 2>$null | Out-Null
  & $exe install $TaskName $NodeExe "src/app.js"
  & $exe set $TaskName AppDirectory $ServerDir
  & $exe set $TaskName AppStdout (Join-Path $LogDir 'service.out.log')
  & $exe set $TaskName AppStderr (Join-Path $LogDir 'service.err.log')
  & $exe set $TaskName AppRotateFiles 1
  & $exe set $TaskName AppRotateBytes 10485760
  & $exe set $TaskName Start SERVICE_AUTO_START
  & $exe set $TaskName AppExit Default Restart
  & $exe set $TaskName AppRestartDelay 5000
  & $exe start $TaskName
  Write-Host "[OK] 已注册 Windows 服务：$TaskName（nssm）" -ForegroundColor Green
}

function Install-WithTask {
  $action = New-ScheduledTaskAction -Execute $NodeExe -Argument 'src/app.js' -WorkingDirectory $ServerDir
  $triggers = @(
    (New-ScheduledTaskTrigger -AtLogOn),
    (New-ScheduledTaskTrigger -AtStartup)
  )
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers -Settings $settings `
    -Description '乡助优选后端服务（MySQL 直连查库）' -Force | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  Write-Host "[OK] 已注册计划任务：$TaskName（开机 + 登录自启，崩溃后自动重启）" -ForegroundColor Green
}

if ($Mode -eq 'Service') { Install-WithNssm } else { Install-WithTask }

if ($WithBackup) {
  $bakAction = New-ScheduledTaskAction -Execute $NodeExe -Argument 'tools/backup_db.js' -WorkingDirectory $ServerDir
  $bakTrigger = New-ScheduledTaskTrigger -Daily -At '03:00'
  $bakSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2)
  Register-ScheduledTask -TaskName $BackupTaskName -Action $bakAction -Trigger $bakTrigger -Settings $bakSettings `
    -Description '乡助优选数据库每日备份（保留最近 14 份）' -Force | Out-Null
  Write-Host "[OK] 已注册每日备份任务：$BackupTaskName（03:00）" -ForegroundColor Green
}

Write-Host ''
Write-Host '后续操作：' -ForegroundColor Cyan
Write-Host "  查看状态： Get-ScheduledTask -TaskName $TaskName | Get-ScheduledTaskInfo   （服务模式：nssm status $TaskName）"
Write-Host "  停止：     Stop-ScheduledTask -TaskName $TaskName                           （服务模式：nssm stop $TaskName）"
Write-Host "  卸载：     .\scripts\uninstall-service.ps1"
Write-Host "  日志：     $LogDir"
Write-Host '  健康检查：http://127.0.0.1:8080/api/health'
