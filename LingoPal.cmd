@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "VOICE_RUNNING=0"
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8178 " ^| findstr "LISTENING"') do set "VOICE_RUNNING=1"

set "SERVER_RUNNING=0"
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8787 " ^| findstr "LISTENING"') do set "SERVER_RUNNING=1"

if exist "voice\.venv\Scripts\python.exe" (
  if "%VOICE_RUNNING%"=="0" (
    start "LingoPal Voice" cmd /c "voice\start_voice.cmd"
  )
)
if "%SERVER_RUNNING%"=="0" (
  start "LingoPal Server" cmd /c "npm start"
)
timeout /t 3 >nul
start "" "http://127.0.0.1:8787"
