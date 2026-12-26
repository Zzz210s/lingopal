"""Windows native DLL preload helpers for the local voice sidecar.

Two things break otherwise:
- Some Windows installs ship a very old msvcp140.dll in System32 (14.0.x from
  VS2017) which makes torch / onnxruntime fail with WinError 1114. We bundle a
  recent MSVC runtime under voice/msvcrt and pin it in the process first.
- torchaudio (2.9+) / torchcodec need FFmpeg shared DLLs to decode audio; we
  ship them under voice/ffmpeg/bin and add that directory to the DLL search
  path (used by Coqui XTTS voice cloning / training and ASR file decode).
"""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def preload_windows_dlls() -> None:
    if os.name != "nt":
        return
    import ctypes

    msvcrt_dir = ROOT / "msvcrt"
    if msvcrt_dir.is_dir():
        for name in ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "concrt140.dll"):
            p = msvcrt_dir / name
            if p.is_file():
                try:
                    ctypes.WinDLL(str(p))
                except OSError:
                    pass

    ff_dir = ROOT / "ffmpeg" / "bin"
    if ff_dir.is_dir():
        try:
            os.add_dll_directory(str(ff_dir))
        except (AttributeError, OSError):
            pass
        path = os.environ.get("PATH", "")
        if str(ff_dir) not in path.split(os.pathsep):
            os.environ["PATH"] = str(ff_dir) + (os.pathsep + path if path else "")
