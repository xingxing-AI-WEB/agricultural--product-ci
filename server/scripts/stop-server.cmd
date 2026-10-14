@echo off
rem Stop Xiangzhu backend (details in stop-server.ps1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-server.ps1"
