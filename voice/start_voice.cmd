@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem 用法：start_voice.cmd [--quiet]
rem   --quiet  供主程序自动拉起时使用：不回显 banner、出错不 pause，退出码透传
rem 日志同时写入 ..\data\logs\voice-YYYY-MM-DD.log；设置 VOICE_LOG_TO_FILE=0 可关闭文件日志

set "QUIET="
for %%A in (%*) do (
  if /I "%%~A"=="--quiet" set "QUIET=1"
)

if not exist ".venv\Scripts\python.exe" (
  echo [LingoPal Voice] 未找到 voice\.venv，请先运行 voice\install_voice.cmd 1>&2
  if not defined QUIET (
    pause
  )
  exit /b 1
)

set PYTHONUTF8=1
if not defined QUIET (
  echo [LingoPal Voice] 启动本地语音服务（Qwen3-ASR + Kokoro/Edge/XTTS）: http://127.0.0.1:8178
  echo [LingoPal Voice] 日志文件: data\logs\voice-YYYY-MM-DD.log（VOICE_LOG_TO_FILE=0 可关闭）
)

".venv\Scripts\python.exe" voice_server.py %*
set "EXITCODE=%ERRORLEVEL%"

if not "%EXITCODE%"=="0" (
  if not defined QUIET (
    echo.
    echo [LingoPal Voice] 语音服务异常退出，退出码 %EXITCODE%。
    echo [LingoPal Voice] 请检查上方错误信息，或重新运行 voice\install_voice.cmd 修复依赖。
    pause
  )
)
exit /b %EXITCODE%
