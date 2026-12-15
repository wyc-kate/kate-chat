@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 凯特 - 在线聊天

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [!] 没有检测到 Node.js
  echo      请先安装 Node.js 18 或更高版本: https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo 首次运行，正在安装依赖，请稍候...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)

echo.
echo  正在启动聊天服务，浏览器稍后会自动打开 http://localhost:3000
echo  关闭这个窗口即可停止服务。
echo.
start "" http://localhost:3000
node server.js
pause
