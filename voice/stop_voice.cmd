@echo off
chcp 65001 >nul
setlocal
set FOUND=0
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8178 " ^| findstr "LISTENING"') do (
  taskkill /F /PID %%a >nul 2>&1
  set FOUND=1
)
if "%FOUND%"=="1" (echo [LingoPal Voice] 已停止本地语音服务) else (echo [LingoPal Voice] 没有正在运行的本地语音服务)
timeout /t 2 >nul
