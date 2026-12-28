@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"

set "URL=http://127.0.0.1:8787"

rem ---- 已在运行：直接打开浏览器 ----
curl.exe -s --noproxy "*" -o nul --max-time 2 "%URL%/api/health"
if not errorlevel 1 goto :open

rem ---- 检查 Node.js ----
where node >nul 2>nul
if errorlevel 1 goto :no_node

if not exist node_modules (
  echo 首次启动：正在安装依赖 ...
  call npm install
  if errorlevel 1 goto :install_failed
)

rem ---- 启动本地语音 sidecar（Qwen3-ASR + Kokoro/Edge/XTTS）----
set "VOICE_UP=0"
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8178 " ^| findstr "LISTENING"') do set "VOICE_UP=1"
if "%VOICE_UP%"=="0" (
  if exist "voice\.venv\Scripts\python.exe" (
    echo 正在启动本地语音服务 Qwen3-ASR + TTS（首次加载模型约 1-2 分钟）...
    start "LingoPal Voice" /min cmd /c "voice\start_voice.cmd --quiet"
  ) else (
    echo [提示] 未找到 voice\.venv，本地语音不可用（将回退文字模式）。可运行 voice\install_voice.cmd 安装。
  )
)

rem ---- 启动后端 ----
echo 正在启动 LingoPal 服务端 ...
start "LingoPal Server" /min cmd /c "npm start"

rem ---- 等待后端就绪（最多约 40 秒）----
set /a tries=0
:wait
set /a tries+=1
curl.exe -s --noproxy "*" -o nul --max-time 1 "%URL%/api/health"
if not errorlevel 1 goto :open
if %tries% GEQ 40 goto :timeout
ping -n 2 127.0.0.1 >nul
goto :wait

:open
start "" "%URL%"
exit /b 0

:timeout
echo [错误] 服务在 40 秒内没有就绪，正在尝试打开页面；若页面无法加载请手动运行 npm start 查看报错。
start "" "%URL%"
pause
exit /b 1

:no_node
echo [错误] 未找到 Node.js，请先安装 Node.js。
pause
exit /b 1

:install_failed
echo [错误] 依赖安装失败，请检查网络后重试。
pause
exit /b 1
