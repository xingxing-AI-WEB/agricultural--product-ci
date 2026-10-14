# 启动后端（后台静默运行，日志写入 server\logs）
# 已在运行则跳过；用于手动启动 / 开机自启（启动文件夹）/ 计划任务

$ServerDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$LogDir = Join-Path $ServerDir 'logs'
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }

$running = Test-NetConnection -ComputerName 127.0.0.1 -Port 8080 -InformationLevel Quiet -WarningAction SilentlyContinue
if ($running) {
  Write-Host '[skip] 后端已在运行：http://127.0.0.1:8080'
  exit 0
}

Start-Process -FilePath 'node' -ArgumentList 'src/app.js' -WorkingDirectory $ServerDir -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $LogDir 'server.out.log') `
  -RedirectStandardError (Join-Path $LogDir 'server.err.log')

Start-Sleep -Seconds 5
try {
  $res = Invoke-WebRequest 'http://127.0.0.1:8080/api/health' -UseBasicParsing -TimeoutSec 5
  Write-Host '[ok] 后端已启动：' $res.Content
} catch {
  Write-Host '[fail] 启动失败，请查看' (Join-Path $LogDir 'server.err.log') -ForegroundColor Red
  Get-Content (Join-Path $LogDir 'server.err.log') -Tail 15 -ErrorAction SilentlyContinue
  exit 1
}
