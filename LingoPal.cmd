@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if exist "voice\.venv\Scripts\python.exe" (
  start "LingoPal Voice" cmd /c "voice\start_voice.cmd"
)
start "LingoPal Server" cmd /c "npm start"
timeout /t 3 >nul
start "" "http://127.0.0.1:8787"
