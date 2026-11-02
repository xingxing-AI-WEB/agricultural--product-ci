@echo off
chcp 65001 >nul
title 乡善集-本地开发启动器

rem ============================================================
rem  乡善集 本地开发一键启动
rem  后端(JSON 驱动, 8080) + 运营端(vite, 5173)
rem  各开一个独立命令行窗口常驻，关掉对应窗口即停止该服务
rem
rem  依赖：已安装 Node.js(npm)，且 server/ 与 admin/ 下已 npm install
rem  用法：双击本文件即可；脚本自动以自身所在目录为项目根目录
rem ============================================================

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

echo 正在启动乡善集本地开发环境...
echo   项目根目录: %ROOT%
echo   后端    -> http://127.0.0.1:8080   (server, DB_DRIVER=json)
echo   运营端  -> http://localhost:5173/  (admin, vite)
echo.

start "乡善集-后端" /D "%ROOT%\server" cmd /k "set DB_DRIVER=json && node src/app.js"
start "乡善集-运营端" /D "%ROOT%\admin" cmd /k "npm run dev"

echo 已打开两个窗口：
echo   [乡善集-后端]   健康检查 http://127.0.0.1:8080/api/health
echo   [乡善集-运营端] 预览地址 http://localhost:5173/
echo.
echo 小程序模拟器连 127.0.0.1:8080；真机调试把 wx-app/config/index.js 的 dev 改成电脑局域网 IP。
echo 关闭上面两个窗口即可停止服务。
timeout /t 6 >nul
