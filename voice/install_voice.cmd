@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo [LingoPal Voice] 创建虚拟环境 voice\.venv ...
python -m venv .venv || goto :err
set PYTHONUTF8=1
echo [LingoPal Voice] 安装 PyTorch (CUDA 12.8) + Qwen3-ASR + Kokoro + Edge TTS ...
".venv\Scripts\python.exe" -m pip install --upgrade pip || goto :err
".venv\Scripts\python.exe" -m pip install torch --index-url https://download.pytorch.org/whl/cu128 || goto :err
".venv\Scripts\python.exe" -m pip install qwen-asr kokoro-onnx edge-tts soundfile || goto :err
echo [LingoPal Voice] 下载模型（Qwen3-ASR-0.6B / Kokoro）...
".venv\Scripts\python.exe" download_models.py --asr --kokoro || goto :err
echo.
echo [LingoPal Voice] 检查 MSVC 运行库（旧版 msvcp140 会导致 torch/onnxruntime 加载失败）...
if not exist "msvcrt\msvcp140.dll" (
  for /d %%d in ("C:\Program Files (x86)\Microsoft\Edge\Application\*") do (
    if exist "%%d\msvcp140.dll" (
      if not exist "msvcrt\msvcp140.dll" (
        mkdir "msvcrt" >nul 2>&1
        copy /Y "%%d\msvcp140.dll" "msvcrt\" >nul 2>&1
        copy /Y "%%d\vcruntime140.dll" "msvcrt\" >nul 2>&1
        copy /Y "%%d\vcruntime140_1.dll" "msvcrt\" >nul 2>&1
        copy /Y "%%d\concrt140.dll" "msvcrt\" >nul 2>&1
      )
    )
  )
)
echo [LingoPal Voice] 安装完成。双击 voice\start_voice.cmd 启动语音服务。
pause
exit /b 0
:err
echo [LingoPal Voice] 安装失败，请检查网络或上方错误信息。
pause
exit /b 1
