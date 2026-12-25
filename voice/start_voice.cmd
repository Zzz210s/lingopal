@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo [LingoPal Voice] 未找到 voice\.venv，请先运行 voice\install_voice.cmd
  pause
  exit /b 1
)
set PYTHONUTF8=1
echo [LingoPal Voice] 启动本地语音服务（Qwen3-ASR + Kokoro/Edge/XTTS）: http://127.0.0.1:8178
".venv\Scripts\python.exe" voice_server.py
