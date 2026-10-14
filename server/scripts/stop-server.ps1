# 停止后端：优先按 logs\server.pid 精确停止，找不到则按 8080 端口占用结束

$ServerDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$PidFile = Join-Path $ServerDir 'logs\server-8080.pid'
if (-not (Test-Path $PidFile)) { $PidFile = Join-Path $ServerDir 'logs\server.pid' }

if (Test-Path $PidFile) {
  $serverPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($serverPid -and (Get-Process -Id $serverPid -ErrorAction SilentlyContinue)) {
    Stop-Process -Id $serverPid -Force
    Remove-Item $PidFile -ErrorAction SilentlyContinue
    Write-Host "[ok] 已停止后端进程 PID=$serverPid"
    exit 0
  }
}

$conn = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue
if ($conn) {
  $conn | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
  Write-Host '[ok] 已按端口结束占用 8080 的进程'
} else {
  Write-Host '[skip] 未发现运行中的后端'
}
