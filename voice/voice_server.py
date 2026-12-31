#!/usr/bin/env python
"""LingoPal local voice sidecar.

HTTP service (127.0.0.1:8178 by default) providing:
  GET  /health              -> engine + model status
  GET  /voices              -> available TTS voices per engine/language
  POST /asr?lang=es         -> body: WAV (16k mono s16le)  => { text, language }
  POST /asr_pcm?lang=es&sr=24000 -> body: raw PCM s16le mono => { text, language } (no WAV wrapper)
  POST /tts                 -> JSON { text, engine, voice, lang, speed, ref_wav? }
                               => raw PCM s16le 24 kHz mono
  POST /train               -> JSON { profile_id, corpus_dir, out_dir, epochs?, steps? }
  GET  /train/status?id=... -> training job status

Engines:
  asr   : Qwen3-ASR (transformers backend, CUDA if available)
  kokoro: Kokoro-82M onnx (local, CPU)
  edge  : Microsoft Edge neural voices (online, free)
  xtts  : Coqui XTTS-v2 (voice cloning from reference audio; optional)
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
LOG_DIR = Path(__file__).resolve().parent.parent / "data" / "logs"


def _preload_msvcrt() -> None:
    """Windows: pin a recent MSVC runtime + FFmpeg shared DLLs (see native_dlls.py)."""
    try:
        from native_dlls import preload_windows_dlls

        preload_windows_dlls()
    except Exception:
        pass


_preload_msvcrt()

import numpy as np

MODELS = Path(os.environ.get("LINGOPAL_VOICE_MODELS", ROOT / "models"))
DATA_DIR = Path(os.environ.get("LINGOPAL_DATA", ROOT.parent / "data"))
PORT = int(os.environ.get("VOICE_PORT", "8178"))
HOST = os.environ.get("VOICE_HOST", "127.0.0.1")
OUT_SR = 24000
ASR_DIR = Path(os.environ.get("QWEN_ASR_DIR", MODELS / "Qwen3-ASR-0.6B"))
KOKORO_DIR = Path(os.environ.get("KOKORO_DIR", MODELS / "kokoro"))
XTTS_DIR = Path(os.environ.get("XTTS_DIR", MODELS / "xtts_v2"))
PIPER_DIR = Path(os.environ.get("PIPER_DIR", ROOT / "piper"))
PIPER_VOICES_DIR = Path(os.environ.get("PIPER_VOICES_DIR", MODELS / "piper"))
PIPER_DEFAULTS = {"en": "en_US-lessac-medium", "es": "es_MX-claude-high", "zh": ""}
TTS_TMP_DIR = DATA_DIR / "voices" / "_tts_tmp"
JOBS_DIR = MODELS / "train_jobs"
VOICES_STORE = DATA_DIR / "voices"

# Request size limits
MAX_JSON_BODY = 256 * 1024          # JSON endpoints
MAX_ASR_BODY = 16 * 1024 * 1024     # ~5 min of 16 kHz s16le WAV
MAX_ASR_FILE_BODY = 25 * 1024 * 1024  # /asr_file uploads (raw audio bytes)
MAX_TTS_TEXT = 5000                 # characters per TTS request
MAX_ASR_SECONDS = 60.0
MIN_ASR_SECONDS = 0.25
PROFILE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
LANG_RE = re.compile(r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$")
VOICE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
ALLOWED_ENGINES = ("piper", "kokoro", "edge", "xtts")
# model_dir may live in the base XTTS drop, the jobs dir, or the server voice store
_XTTS_MODEL_ROOTS = [
    XTTS_DIR.resolve(),
    (MODELS / "train_jobs").resolve(),
    VOICES_STORE.resolve(),
    DATA_DIR.resolve(),
]
_ALLOWED_ROOTS = [MODELS.resolve(), DATA_DIR.resolve()]
# Training corpora must live strictly under voice/corpora or data/corpora
CORPORA_DIR = ROOT / "corpora"
CORPUS_ROOTS = [CORPORA_DIR.resolve(), (DATA_DIR / "corpora").resolve()]
# XTTS reference clips may also come from a corpus dir (trained profile fallback).
XTTS_REF_ROOTS = _ALLOWED_ROOTS + [VOICES_STORE.resolve()] + CORPUS_ROOTS


def _resolve_under_roots(raw: str, roots: list[Path], what: str) -> Path:
    """Resolve a client-supplied path and require it to stay inside known roots."""
    if not raw:
        raise ValueError(f"{what} required")
    p = Path(raw)
    if not p.is_absolute():
        raise ValueError(f"{what} must be an absolute path")
    try:
        rp = p.resolve()
    except OSError as e:
        raise ValueError(f"{what} cannot be resolved: {e}")
    if not any(rp == r or r in rp.parents for r in roots):
        raise ValueError(f"{what} is outside the allowed directories")
    return rp


def _require_corpus_dir(raw: str) -> Path:
    """Validate a corpus dir: absolute, existing dir, strictly under a corpus root."""
    hint = "corpus_dir 必须位于 voice/corpora 或 data/corpora 下的子目录"
    if not raw:
        raise _HttpError(400, hint)
    p = Path(raw)
    if not p.is_absolute():
        raise _HttpError(400, hint)
    try:
        if not p.is_dir():
            raise _HttpError(400, hint)
        rp = p.resolve()
    except OSError:
        raise _HttpError(400, hint)
    for root in CORPUS_ROOTS:
        try:
            if not root.is_dir():
                continue
            real_root = root.resolve()
        except OSError:
            continue
        if real_root in rp.parents:
            return rp
    raise _HttpError(400, hint)


def _cuda_available() -> bool:
    global _cuda_ok
    if _cuda_ok is None:
        try:
            import torch
            _cuda_ok = bool(torch.cuda.is_available())
        except Exception:
            _cuda_ok = False
    return _cuda_ok

LANG_NAMES = {
    "es": "Spanish",
    "en": "English",
    "zh": "Chinese",
}

# Curated Edge neural voices (Microsoft, free, online).
EDGE_VOICES = {
    "es": ["es-ES-ElviraNeural", "es-ES-AlvaroNeural", "es-MX-DaliaNeural", "es-MX-JorgeNeural", "es-AR-ElenaNeural"],
    "en": ["en-US-AriaNeural", "en-US-GuyNeural", "en-GB-SoniaNeural", "en-GB-RyanNeural", "en-US-JennyNeural"],
    "zh": ["zh-CN-XiaoxiaoNeural", "zh-CN-YunxiNeural", "zh-CN-XiaoyiNeural", "zh-CN-YunyangNeural"],
}

# kokoro-onnx v1.0 lang codes (espeak-ng): en-us, es, fr-fr, ja, zh-cn ...
KOKORO_LANG = {"es": "es", "en": "en-us", "zh": "zh-cn"}

_state_lock = threading.Lock()
_asr_lock = threading.Lock()
_asr_load_lock = threading.Lock()
_kokoro_load_lock = threading.Lock()
_xtts_load_lock = threading.Lock()
_tts_lock = threading.RLock()
_jobs_lock = threading.Lock()
_cuda_ok: bool | None = None

_asr_model = None
_asr_error: str | None = None
_asr_loading = False
_kokoro = None
_kokoro_error: str | None = None
_xtts = None
_xtts_error: str | None = None
_xtts_latents: dict[str, tuple] = {}

_SECRET_RE = re.compile(
    r"(?:sk-|oc_)[A-Za-z0-9_\-]{4,}|(?i:Bearer)\s+[A-Za-z0-9._~+/=\-]+"
)
_log_lock = threading.Lock()


def mask_secrets(text: str) -> str:
    """Mask API keys / bearer tokens before they reach logs."""
    def _repl(m: re.Match) -> str:
        s = m.group(0)
        if s.lower().startswith("bearer"):
            return "Bearer ***"
        return s[:3] + "***"

    return _SECRET_RE.sub(_repl, str(text))


def _log_to_file_enabled() -> bool:
    return os.environ.get("VOICE_LOG_TO_FILE", "1").strip().lower() not in (
        "0",
        "false",
        "no",
        "off",
    )


def _write_log_line(line: str) -> None:
    if not _log_to_file_enabled():
        return
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        path = LOG_DIR / f"voice-{time.strftime('%Y-%m-%d')}.log"
        with _log_lock:
            with open(path, "a", encoding="utf-8", errors="replace") as fh:
                fh.write(line + "\n")
    except Exception:
        pass


def log(*a):
    msg = mask_secrets(" ".join(str(x) for x in a))
    line = f"[voice] {msg}"
    try:
        print(line, flush=True)
    except Exception:
        pass
    _write_log_line(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {line}")


# ------------------------------------------------------------------ audio utils

def pcm16_to_float(pcm: bytes) -> np.ndarray:
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0


def float_to_pcm16(arr: np.ndarray) -> bytes:
    arr = np.nan_to_num(np.asarray(arr, dtype=np.float32), nan=0.0, posinf=1.0, neginf=-1.0)
    arr = np.clip(arr, -1.0, 1.0)
    return (arr * 32767.0).astype("<i2").tobytes()


def resample(arr: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
    if orig_sr == target_sr or arr.size == 0:
        return arr.astype(np.float32)
    try:
        import librosa
        return librosa.resample(arr.astype(np.float32), orig_sr=orig_sr, target_sr=target_sr)
    except Exception:
        n = int(round(arr.size * target_sr / orig_sr))
        if n <= 0:
            return np.zeros(0, dtype=np.float32)
        xp = np.linspace(0, 1, arr.size, endpoint=False)
        x = np.linspace(0, 1, n, endpoint=False)
        return np.interp(x, xp, arr).astype(np.float32)


def _decode_with_ffmpeg(data: bytes, target_sr: int = 16000) -> tuple[np.ndarray, int]:
    """Decode arbitrary audio via ffmpeg (if on PATH) into 16 kHz mono wav."""
    exe = shutil.which("ffmpeg")
    if not exe:
        raise RuntimeError("ffmpeg not available")
    import soundfile as sf

    with tempfile.TemporaryDirectory(prefix="lingopal_audio_") as td:
        src = Path(td) / "input.bin"
        dst = Path(td) / "decoded.wav"
        src.write_bytes(data)
        proc = subprocess.run(
            [
                exe,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(src),
                "-ac",
                "1",
                "-ar",
                str(int(target_sr)),
                "-f",
                "wav",
                str(dst),
            ],
            capture_output=True,
            timeout=60,
        )
        if proc.returncode != 0 or not dst.exists():
            raise RuntimeError("ffmpeg decode failed")
        arr, sr = sf.read(str(dst), dtype="float32", always_2d=False)
    arr = np.asarray(arr, dtype=np.float32)
    if arr.ndim > 1:
        arr = arr.mean(axis=1)
    return arr.astype(np.float32), int(sr)


def decode_audio(data: bytes, target_sr: int | None = None) -> tuple[np.ndarray, int]:
    """Decode WAV/MP3/FLAC/OGG/M4A bytes to mono float32. Raises ValueError on undecodable data."""
    if not data:
        raise ValueError("empty audio")
    arr = None
    sr = 0
    try:
        import soundfile as sf

        arr, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=False)
    except Exception:
        arr = None
    if arr is None:
        try:
            arr, sr = _decode_with_ffmpeg(data, int(target_sr or 16000))
        except Exception:
            arr = None
    if arr is None:
        try:
            import librosa

            arr, sr = librosa.load(io.BytesIO(data), sr=None, mono=False)
        except Exception as e:
            raise ValueError(f"unsupported audio data ({type(e).__name__})") from e
    arr = np.asarray(arr, dtype=np.float32)
    if arr.ndim > 1:
        arr = arr.mean(axis=0) if arr.shape[0] <= 8 else arr.mean(axis=1)
    if target_sr and sr != target_sr:
        arr = resample(arr, sr, target_sr)
        sr = target_sr
    return arr.astype(np.float32), int(sr)


# ------------------------------------------------------------------ ASR (Qwen3-ASR)

def _load_asr():
    global _asr_model, _asr_error, _asr_loading
    with _asr_load_lock:
        if _asr_model is not None or _asr_error is not None:
            return
        with _state_lock:
            _asr_loading = True
        try:
            import torch
            from qwen_asr import Qwen3ASRModel

            if not ASR_DIR.exists():
                raise RuntimeError(
                    f"ASR model directory not found: {ASR_DIR}. Run: python voice/download_models.py"
                )
            use_cuda = _cuda_available()
            device = "cuda:0" if use_cuda else "cpu"
            dtype = torch.bfloat16 if use_cuda else torch.float32
            log(f"loading Qwen3-ASR from {ASR_DIR} on {device} ({dtype}) ...")
            t0 = time.time()
            model = Qwen3ASRModel.from_pretrained(
                str(ASR_DIR),
                dtype=dtype,
                device_map=device,
                max_inference_batch_size=1,
                max_new_tokens=256,
            )
            _asr_model = model
            log(f"Qwen3-ASR loaded in {time.time() - t0:.1f}s")
        except Exception as e:
            _asr_error = f"{type(e).__name__}: {e}"
            log("ASR load failed:", _asr_error)
            traceback.print_exc()
        finally:
            _asr_loading = False


def _transcribe_array(arr: np.ndarray, lang: str | None) -> dict:
    """Run the Qwen3-ASR pipeline on a 16 kHz mono float32 array."""
    arr = np.asarray(arr, dtype=np.float32)
    if arr.ndim > 1:
        arr = arr.mean(axis=1)
    if arr.size == 0:
        return {"text": "", "language": ""}
    dur = arr.size / 16000.0
    if dur > MAX_ASR_SECONDS:
        raise ValueError(f"audio too long ({dur:.1f}s > {MAX_ASR_SECONDS:.0f}s)")
    if dur < MIN_ASR_SECONDS:
        raise ValueError("audio too short")
    peak = float(np.max(np.abs(arr)))
    if peak < 0.002:
        return {"text": "", "language": "", "silent": True}
    lang_key = (lang or "").split("-")[0].lower()
    if lang_key and not LANG_RE.match(lang or ""):
        raise ValueError("invalid lang")
    lang_name = LANG_NAMES.get(lang_key)
    with _asr_lock:
        results = _asr_model.transcribe(audio=(arr, 16000), language=lang_name)
    r = results[0]
    return {"text": (r.text or "").strip(), "language": getattr(r, "language", "") or ""}


def asr_transcribe(wav_bytes: bytes, lang: str | None) -> dict:
    if _asr_model is None and _asr_error is None:
        _load_asr()
    if _asr_model is None:
        raise RuntimeError(_asr_error or "ASR model not loaded")
    arr, sr = decode_audio(wav_bytes, target_sr=16000)
    return _transcribe_array(arr, lang)


def asr_pcm_transcribe(pcm_bytes: bytes, sample_rate: int, lang: str | None) -> dict:
    """Raw PCM s16le mono -> Qwen3-ASR directly (no WAV/container decode step)."""
    if not (8000 <= sample_rate <= 96000):
        raise ValueError(f"invalid sample rate ({sample_rate})")
    if not pcm_bytes or len(pcm_bytes) % 2:
        raise ValueError("invalid pcm16 data")
    arr = pcm16_to_float(pcm_bytes)
    if sample_rate != 16000:
        arr = resample(arr, sample_rate, 16000)
    if _asr_model is None and _asr_error is None:
        _load_asr()
    if _asr_model is None:
        raise RuntimeError(_asr_error or "ASR model not loaded")
    return _transcribe_array(arr, lang)


def asr_file_transcribe(data: bytes, lang: str | None) -> dict:
    """Uploaded audio file -> decode to 16k mono float -> same ASR pipeline."""
    arr, sr = decode_audio(data, target_sr=16000)
    if _asr_model is None and _asr_error is None:
        _load_asr()
    if _asr_model is None:
        raise RuntimeError(_asr_error or "ASR model not loaded")
    return _transcribe_array(arr, lang)


# ------------------------------------------------------------------ TTS engines

def _load_kokoro():
    global _kokoro, _kokoro_error
    with _kokoro_load_lock:
        if _kokoro is not None or _kokoro_error is not None:
            return
        try:
            from kokoro_onnx import Kokoro

            model = KOKORO_DIR / "kokoro-v1.0.onnx"
            voices = KOKORO_DIR / "voices-v1.0.bin"
            if not model.exists() or not voices.exists():
                raise RuntimeError(f"Kokoro model files missing in {KOKORO_DIR}")
            log("loading Kokoro ...")
            _kokoro = Kokoro(str(model), str(voices))
            log("Kokoro loaded")
        except Exception as e:
            _kokoro_error = f"{type(e).__name__}: {e}"
            log("Kokoro load failed:", _kokoro_error)


_KOKORO_VOICE_NAMES: list[str] | None = None


def kokoro_voices() -> list[str]:
    """List Kokoro voice names WITHOUT loading the ONNX model.

    /voices used to call _load_kokoro(), blocking up to 15s (and triggering model load)
    on every first page load. The voice names are the npz keys of voices-v1.0.bin, so
    reading them directly keeps /voices instant while models are still warming.
    """
    global _KOKORO_VOICE_NAMES
    if _kokoro is not None:
        try:
            return sorted(_kokoro.get_voices())
        except Exception:
            pass
    if _KOKORO_VOICE_NAMES is not None:
        return _KOKORO_VOICE_NAMES
    try:
        with np.load(str(KOKORO_DIR / "voices-v1.0.bin")) as data:
            _KOKORO_VOICE_NAMES = sorted(str(k) for k in data.files)
    except Exception:
        _KOKORO_VOICE_NAMES = []
    return _KOKORO_VOICE_NAMES


def kokoro_tts(text: str, voice: str, lang: str, speed: float) -> np.ndarray:
    _load_kokoro()
    if _kokoro is None:
        raise RuntimeError(_kokoro_error or "Kokoro not available")
    lang_code = KOKORO_LANG.get((lang or "en").split("-")[0].lower(), "en-us")
    voices = set(kokoro_voices())
    if voice not in voices:
        # default voice per language prefix
        prefix = {"es": "ef_", "en": "af_", "zh": "zf_"}.get((lang or "en").split("-")[0].lower(), "af_")
        cand = [v for v in sorted(voices) if v.startswith(prefix)]
        voice = cand[0] if cand else (sorted(voices)[0] if voices else "af_heart")
    samples, sr = _kokoro.create(text, voice=voice, speed=float(speed or 1.0), lang=lang_code)
    arr = np.asarray(samples, dtype=np.float32)
    if sr != OUT_SR:
        arr = resample(arr, sr, OUT_SR)
    return arr


def edge_tts(text: str, voice: str, lang: str, speed: float) -> np.ndarray:
    import asyncio
    import edge_tts

    lang_key = (lang or "en").split("-")[0].lower()
    cands = EDGE_VOICES.get(lang_key, EDGE_VOICES["en"])
    if voice not in cands:
        voice = cands[0]
    # edge-tts rate: "+10%" / "-10%"
    pct = int(round((float(speed or 1.0) - 1.0) * 100))
    rate = f"{pct:+d}%"

    async def run() -> bytes:
        comm = edge_tts.Communicate(text, voice, rate=rate)
        chunks = bytearray()
        async for ch in comm.stream():
            if ch.get("type") == "audio":
                chunks.extend(ch["data"])
        return bytes(chunks)

    mp3 = asyncio.run(asyncio.wait_for(run(), timeout=25.0))
    if not mp3:
        raise RuntimeError("edge-tts returned no audio")
    arr, _sr = decode_audio(mp3, target_sr=OUT_SR)
    return arr


# ------------------------------------------------------------------ Piper TTS (fast local neural TTS)

_piper_procs: dict[str, "_PiperProc"] = {}
_piper_meta: dict[str, dict] | None = None
_piper_proc_lock = threading.Lock()
_piper_tmp_counter = 0


def _piper_meta_map() -> dict[str, dict]:
    """Scan the piper voices dir: {voice_name: {onnx, config, sr}}."""
    global _piper_meta
    if _piper_meta is not None:
        return _piper_meta
    out: dict[str, dict] = {}
    try:
        if PIPER_VOICES_DIR.is_dir():
            for d in sorted(PIPER_VOICES_DIR.iterdir()):
                if not d.is_dir():
                    continue
                onnx = d / f"{d.name}.onnx"
                if not onnx.is_file():
                    cands = sorted(d.glob("*.onnx"))
                    onnx = cands[0] if cands else None
                if onnx is None or not onnx.is_file():
                    continue
                cfg_path = Path(str(onnx) + ".json")
                sr = 22050
                try:
                    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
                    sr = int((cfg.get("audio") or {}).get("sample_rate") or 22050)
                except Exception:
                    pass
                out[d.name] = {"onnx": onnx, "config": cfg_path, "sr": sr}
    except Exception:
        pass
    _piper_meta = out
    return out


# These espeak Spanish voices crash piper 1.3 on Windows ("aɪ" multi-codepoint phoneme).
_PIPER_BROKEN = {"es_ES-davefx-medium", "es_ES-sharvard-medium"}


def piper_voices_map() -> dict[str, list[str]]:
    m: dict[str, list[str]] = {"en": [], "es": [], "zh": []}
    for name in _piper_meta_map():
        if name in _PIPER_BROKEN:
            continue
        lang = name.split("_")[0].lower()
        if lang in m:
            m[lang].append(name)
    return m


def _pick_piper_voice(voice: str, lang: str) -> str:
    m = _piper_meta_map()
    if voice in m and voice not in _PIPER_BROKEN:
        return voice
    lang_key = (lang or "en").split("-")[0].lower()
    for cand in (PIPER_DEFAULTS.get(lang_key, ""), *piper_voices_map().get(lang_key, []), *sorted(m)):
        if cand and cand in m:
            return cand
    raise RuntimeError("Piper voices not installed")


class _PiperProc:
    """Persistent piper.exe process; JSON lines in, one WAV file per utterance (~0.1-0.4 s)."""

    def __init__(self, name: str, info: dict, speed: float = 1.0):
        exe = PIPER_DIR / "piper.exe"
        if not exe.is_file():
            raise RuntimeError(f"piper.exe not found in {PIPER_DIR}")
        self.name = name
        self.info = info
        self.lock = threading.Lock()
        args = [str(exe), "-m", str(info["onnx"]), "--json-input", "--quiet", "--sentence_silence", "0.05"]
        if abs(speed - 1.0) > 0.01:
            args += ["--length_scale", f"{1.0 / max(0.5, min(2.0, speed)):.3f}"]
        flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
        self.proc = subprocess.Popen(
            args, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags
        )

    def alive(self) -> bool:
        return self.proc.poll() is None

    def synth(self, text: str) -> tuple[np.ndarray, int]:
        global _piper_tmp_counter
        TTS_TMP_DIR.mkdir(parents=True, exist_ok=True)
        with self.lock:
            _piper_tmp_counter += 1
            out = TTS_TMP_DIR / f"p_{os.getpid()}_{_piper_tmp_counter}.wav"
            try:
                if not self.alive():
                    raise RuntimeError("piper process is not running")
                line = json.dumps({"text": text, "output_file": str(out)}) + "\n"
                self.proc.stdin.write(line.encode("utf-8"))
                self.proc.stdin.flush()
                deadline = time.time() + 30.0
                size = 0
                done = False
                while time.time() < deadline:
                    if out.is_file():
                        sz = out.stat().st_size
                        if sz > 44:
                            if sz == size:
                                done = True
                                break
                            size = sz
                    if not self.alive():
                        raise RuntimeError("piper exited unexpectedly")
                    time.sleep(0.004)
                if not done:
                    raise RuntimeError("piper synthesis timed out")
                import soundfile as sf

                arr, sr = sf.read(str(out), dtype="float32", always_2d=False)
            finally:
                try:
                    out.unlink(missing_ok=True)
                except Exception:
                    pass
        arr = np.asarray(arr, dtype=np.float32)
        if arr.ndim > 1:
            arr = arr.mean(axis=1)
        return arr, int(sr)

    def close(self) -> None:
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.terminate()
        except Exception:
            pass


def _get_piper_proc(name: str, speed: float = 1.0) -> "_PiperProc":
    key = f"{name}|{round(float(speed), 2)}"
    with _piper_proc_lock:
        p = _piper_procs.get(key)
        if p is None or not p.alive():
            info = _piper_meta_map().get(name)
            if not info:
                raise RuntimeError(f"piper voice not found: {name}")
            p = _PiperProc(name, info, speed)
            _piper_procs[key] = p
        return p


def piper_tts(text: str, voice: str, lang: str, speed: float) -> np.ndarray:
    name = _pick_piper_voice(voice, lang)
    proc = _get_piper_proc(name, float(speed or 1.0))
    arr, sr = proc.synth(text)
    if arr.size == 0:
        raise RuntimeError("piper returned empty audio")
    if sr != OUT_SR:
        arr = resample(arr, sr, OUT_SR)
    return arr.astype(np.float32)


def _warm_piper() -> None:
    for lang in ("en", "es"):
        try:
            voices = piper_voices_map().get(lang) or []
            if voices:
                _get_piper_proc(voices[0])
        except Exception as e:
            log(f"warm piper {lang} failed:", e)


_xtts_models: dict[str, object] = {}
_xtts_errors: dict[str, str] = {}


def _patch_tts_audio_loader() -> None:
    """Route XTTS reference-audio loading through soundfile (avoids torchcodec/FFmpeg DLL dependency on Windows)."""
    try:
        import numpy as _np
        import soundfile as _sf
        import torch as _torch
        from math import gcd as _gcd
        from scipy.signal import resample_poly as _resample_poly
        import TTS.tts.models.xtts as _xtts_mod

        def _load_audio_sf(audiopath, sampling_rate):
            wav, lsr = _sf.read(str(audiopath), dtype="float32", always_2d=True)
            y = wav.mean(axis=1) if wav.shape[1] > 1 else wav[:, 0]
            lsr = int(lsr)
            sampling_rate = int(sampling_rate)
            if lsr != sampling_rate:
                g = _gcd(lsr, sampling_rate)
                y = _resample_poly(y, sampling_rate // g, lsr // g).astype("float32")
            return _torch.from_numpy(_np.clip(y, -1.0, 1.0).astype("float32")).unsqueeze(0)

        _xtts_mod.load_audio = _load_audio_sf
    except Exception as e:  # leave TTS default behavior if patching fails
        log("XTTS audio loader patch skipped:", e)


def _load_xtts(model_dir: str = ""):
    global _xtts, _xtts_error
    key = model_dir or "default"
    with _xtts_load_lock:
        if key in _xtts_models or key in _xtts_errors:
            return
        try:
            os.environ.setdefault("COQUI_TOS_AGREED", "1")
            import torch
            from TTS.api import TTS
            _patch_tts_audio_loader()

            device = "cuda" if _cuda_available() else "cpu"
            if model_dir:
                d = _resolve_under_roots(model_dir, _XTTS_MODEL_ROOTS, "model_dir")
                if not (d / "model.pth").exists() or not (d / "config.json").exists():
                    raise RuntimeError(f"XTTS model dir missing model.pth/config.json: {d.name}")
                d_label = d.name
                t0 = time.time()
                log(f"loading XTTS-v2 ({key}) from {d_label} on {device} ...")
                tts = TTS(model_path=str(d / "model.pth"), config_path=str(d / "config.json")).to(device)
            else:
                log(f"loading XTTS-v2 ({key}) from {XTTS_DIR.name} on {device} ...")
                t0 = time.time()
                if (XTTS_DIR / "model.pth").is_file() and (XTTS_DIR / "config.json").is_file():
                    tts = TTS(model_path=str(XTTS_DIR / "model.pth"), config_path=str(XTTS_DIR / "config.json")).to(device)
                else:
                    tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(device)
            _xtts_models[key] = tts
            _xtts = tts
            log(f"XTTS loaded in {time.time() - t0:.1f}s")
        except Exception as e:
            _xtts_errors[key] = f"{type(e).__name__}: {e}"
            _xtts_error = _xtts_errors[key]
            log("XTTS load failed:", _xtts_error)


def xtts_tts(text: str, ref_wav: str, lang: str, speed: float, model_dir: str = "") -> np.ndarray:
    if model_dir:
        model_dir = str(_resolve_under_roots(model_dir, _XTTS_MODEL_ROOTS, "model_dir"))
    _load_xtts(model_dir)
    key = model_dir or "default"
    tts = _xtts_models.get(key)
    if tts is None:
        raise RuntimeError(_xtts_errors.get(key) or "XTTS not available")
    if not ref_wav:
        raise ValueError("ref_wav required for XTTS")
    rp = _resolve_under_roots(ref_wav, XTTS_REF_ROOTS, "ref_wav")
    if not rp.is_file():
        raise ValueError("ref_wav not found")
    lang_code = (lang or "en").split("-")[0].lower()
    if lang_code not in {"en", "es", "zh"}:
        lang_code = "en"
    with _tts_lock:
        wav = tts.tts(text=text, speaker_wav=str(rp), language=lang_code, speed=float(speed or 1.0))
    arr = np.asarray(wav, dtype=np.float32)
    if arr.ndim > 1:
        arr = arr.mean(axis=1)
    out_sr = int(getattr(getattr(tts, "synthesizer", None), "output_sample_rate", 0) or 0)
    if out_sr and out_sr != OUT_SR:
        arr = resample(arr, out_sr, OUT_SR)
    return arr.astype(np.float32)


def xtts_tts_safe(text: str, ref_wav: str, lang: str, speed: float, model_dir: str = "") -> np.ndarray:
    arr = xtts_tts(text, ref_wav, lang, speed, model_dir)
    if arr.size == 0:
        raise RuntimeError("XTTS returned empty audio")
    return arr


# ------------------------------------------------------------------ streaming TTS (yields float32 chunks @ OUT_SR)

def _pick_kokoro_voice(voice: str, lang: str) -> str:
    voices = set(kokoro_voices())
    if voice in voices:
        return voice
    prefix = {"es": "ef_", "en": "af_", "zh": "zf_"}.get((lang or "en").split("-")[0].lower(), "af_")
    cand = [v for v in sorted(voices) if v.startswith(prefix)]
    return cand[0] if cand else (sorted(voices)[0] if voices else "af_heart")


def _kokoro_stream(text: str, voice: str, lang: str, speed: float):
    """Streaming Kokoro TTS via create_stream() consumed in a worker thread."""
    import asyncio
    import queue

    _load_kokoro()
    if _kokoro is None:
        raise RuntimeError(_kokoro_error or "Kokoro not available")
    lang_code = KOKORO_LANG.get((lang or "en").split("-")[0].lower(), "en-us")
    v = _pick_kokoro_voice(voice, lang)
    q: "queue.Queue" = queue.Queue(maxsize=16)

    def worker() -> None:
        async def run() -> None:
            async for samples, sr in _kokoro.create_stream(text, voice=v, speed=float(speed or 1.0), lang=lang_code):
                arr = np.asarray(samples, dtype=np.float32).reshape(-1)
                if arr.size == 0:
                    continue
                if sr != OUT_SR:
                    arr = resample(arr, sr, OUT_SR)
                q.put(("ok", arr))

        try:
            asyncio.run(run())
        except Exception as e:  # noqa: BLE001
            q.put(("err", e))
        finally:
            q.put(None)

    threading.Thread(target=worker, daemon=True).start()
    while True:
        item = q.get()
        if item is None:
            break
        if item[0] == "err":
            raise item[1]
        yield item[1]


def _xtts_stream(text: str, ref_wav: str, lang: str, speed: float, model_dir: str = ""):
    """Streaming XTTS via model.inference_stream() with cached conditioning latents."""
    if model_dir:
        model_dir = str(_resolve_under_roots(model_dir, _XTTS_MODEL_ROOTS, "model_dir"))
    _load_xtts(model_dir)
    key = model_dir or "default"
    tts = _xtts_models.get(key)
    if tts is None:
        raise RuntimeError(_xtts_errors.get(key) or "XTTS not available")
    if not ref_wav:
        raise ValueError("ref_wav required for XTTS")
    rp = _resolve_under_roots(ref_wav, _ALLOWED_ROOTS + [VOICES_STORE.resolve()], "ref_wav")
    if not rp.is_file():
        raise ValueError("ref_wav not found")
    lang_code = (lang or "en").split("-")[0].lower()
    if lang_code not in {"en", "es", "zh"}:
        lang_code = "en"
    model = getattr(getattr(tts, "synthesizer", None), "tts_model", None)
    if model is None or not hasattr(model, "inference_stream"):
        raise RuntimeError("XTTS streaming unsupported in this build")
    lk = f"{key}|{rp}|{int(rp.stat().st_mtime)}"
    lat = _xtts_latents.get(lk)
    if lat is None:
        lat = model.get_conditioning_latents(audio_path=[str(rp)])
        if len(_xtts_latents) > 16:
            _xtts_latents.clear()
        _xtts_latents[lk] = lat
    gpt_cond_latent, speaker_embedding = lat
    out_sr = 0
    try:
        out_sr = int(getattr(getattr(tts, "synthesizer", None), "output_sample_rate", 0) or 0)
    except Exception:
        out_sr = 0
    if not out_sr:
        out_sr = int(getattr(model, "output_sample_rate", 0) or 24000)
    stream = model.inference_stream(
        text=text,
        language=lang_code,
        gpt_cond_latent=gpt_cond_latent,
        speaker_embedding=speaker_embedding,
        stream_chunk_size=20,
        speed=float(speed or 1.0),
    )
    for chunk in stream:
        if hasattr(chunk, "detach"):
            chunk = chunk.detach().cpu().numpy()
        arr = np.asarray(chunk, dtype=np.float32).reshape(-1)
        if arr.size == 0:
            continue
        if out_sr != OUT_SR:
            arr = resample(arr, out_sr, OUT_SR)
        yield arr


def _tts_stream(engine: str, text: str, voice: str, lang: str, speed: float, ref_wav: str, model_dir: str):
    if engine == "piper":
        arr = piper_tts(text, voice, lang, speed)
        arr = np.asarray(arr, dtype=np.float32).reshape(-1)
        step = max(1, int(OUT_SR * 0.08))
        for i in range(0, arr.size, step):
            yield arr[i : i + step]
    elif engine == "edge":
        arr = edge_tts(text, voice, lang, speed)
        arr = np.asarray(arr, dtype=np.float32).reshape(-1)
        step = max(1, int(OUT_SR * 0.08))
        for i in range(0, arr.size, step):
            yield arr[i : i + step]
    elif engine == "xtts":
        yield from _xtts_stream(text, ref_wav, lang, speed, model_dir)
    elif engine == "kokoro":
        yield from _kokoro_stream(text, voice, lang, speed)
    else:
        raise ValueError("unsupported engine")


# ------------------------------------------------------------------ training jobs (XTTS fine-tune)

_jobs: dict[str, dict] = {}


def _job_file(profile_id: str) -> Path:
    if not PROFILE_ID_RE.match(profile_id or ""):
        raise ValueError("invalid profile_id")
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    p = (JOBS_DIR / f"{profile_id}.json").resolve()
    if JOBS_DIR.resolve() not in p.parents:
        raise ValueError("invalid profile_id")
    return p


def save_job(job: dict) -> None:
    with _jobs_lock:
        _jobs[job["profile_id"]] = job
        try:
            f = _job_file(job["profile_id"])
            tmp = f.with_suffix(f".tmp{os.getpid()}")
            tmp.write_text(json.dumps(job, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, f)
        except Exception:
            pass


def load_job(profile_id: str) -> dict | None:
    if not PROFILE_ID_RE.match(profile_id or ""):
        return None
    with _jobs_lock:
        if profile_id in _jobs:
            return _jobs[profile_id]
    try:
        f = _job_file(profile_id)
    except ValueError:
        return None
    if f.exists():
        try:
            j = json.loads(f.read_text(encoding="utf-8"))
            with _jobs_lock:
                _jobs[profile_id] = j
            return j
        except Exception:
            return None
    return None


def _run_train(job_id: str, corpus_dir: str, out_dir: str, epochs: int) -> None:
    job = load_job(job_id) or {"profile_id": job_id}
    job.update({"status": "running", "started_at": time.time(), "error": None, "log": ""})
    save_job(job)
    log_path = JOBS_DIR / f"{job_id}.log"
    try:
        import subprocess

        script = ROOT / "train_xtts.py"
        if not script.exists():
            raise RuntimeError("train_xtts.py not found")
        env = dict(os.environ)
        env["PYTHONIOENCODING"] = "utf-8"
        with open(log_path, "w", encoding="utf-8", errors="replace") as lf:
            proc = subprocess.run(
                [sys.executable, str(script), "--corpus", corpus_dir, "--out", out_dir, "--epochs", str(epochs)],
                stdout=lf,
                stderr=subprocess.STDOUT,
                env=env,
                timeout=6 * 3600,
            )
        log_text = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
        job["log"] = log_text[-6000:]
        if proc.returncode != 0:
            raise RuntimeError(f"train script exited {proc.returncode}")
        job["status"] = "done"
        job["model_dir"] = out_dir
        job["finished_at"] = time.time()
    except Exception as e:
        job["status"] = "failed"
        if isinstance(e, ValueError):
            job["error"] = str(e)
        elif type(e).__name__ in ("TimeoutExpired",):
            job["error"] = "training timed out after 6h"
        else:
            job["error"] = f"{type(e).__name__}: {e}"
        job["finished_at"] = time.time()
    save_job(job)


# ------------------------------------------------------------------ HTTP

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quieter logs
        return

    # ---- helpers ----
    def _check_client(self) -> bool:
        """Only accept requests addressed to loopback, from loopback origins."""
        host = str(self.headers.get("Host") or "").strip().lower()
        hostname = host.split("]")[0].lstrip("[").rstrip(":")
        if host.startswith("[::1]"):
            hostname = "::1"
        elif ":" in host:
            hostname = host.split(":")[0]
        if hostname not in ("127.0.0.1", "localhost", "::1"):
            self._send_json(403, {"error": "forbidden host"})
            return False
        origin = str(self.headers.get("Origin") or "").strip().lower()
        if origin:
            # Strict parse: 127.0.0.1.evil.com / localhost.evil.com must NOT pass.
            try:
                u = urlparse(origin)
            except ValueError:
                self._send_json(403, {"error": "forbidden origin"})
                return False
            if u.scheme != "http" or u.hostname not in ("127.0.0.1", "localhost", "::1"):
                self._send_json(403, {"error": "forbidden origin"})
                return False
        return True

    def _send_json(self, code: int, obj) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, code: int, body: bytes, ctype: str = "application/octet-stream") -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _start_chunked(self, ctype: str = "application/octet-stream") -> None:
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def _write_chunk(self, data: bytes) -> None:
        if not data:
            return
        self.wfile.write(f"{len(data):X}\r\n".encode("ascii") + data + b"\r\n")
        self.wfile.flush()

    def _end_chunked(self) -> None:
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()

    def _read_body(self, limit: int = MAX_JSON_BODY) -> bytes:
        raw_len = self.headers.get("Content-Length")
        if raw_len is None:
            raise _HttpError(411, "Content-Length required")
        try:
            n = int(raw_len)
        except ValueError:
            raise _HttpError(400, "invalid Content-Length")
        if n < 0:
            raise _HttpError(400, "invalid Content-Length")
        if n > limit:
            self.close_connection = True
            raise _HttpError(413, f"request body too large (limit {limit} bytes)")
        if n == 0:
            return b""
        return self.rfile.read(n)

    def _require_json_ct(self) -> None:
        ct = str(self.headers.get("Content-Type") or "").lower()
        if not ct.startswith("application/json"):
            raise _HttpError(415, "Content-Type must be application/json")

    def _parse_json(self, body: bytes) -> dict:
        try:
            data = json.loads(body.decode("utf-8") or "{}")
        except Exception:
            raise _HttpError(400, "invalid JSON body")
        if not isinstance(data, dict):
            raise _HttpError(400, "JSON object expected")
        return data

    # ---- routes ----
    def do_GET(self):
        if not self._check_client():
            return
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        try:
            if u.path == "/health":
                models_loaded = []
                if _asr_model is not None:
                    models_loaded.append("qwen3-asr")
                if _kokoro is not None:
                    models_loaded.append("kokoro")
                if _xtts_models:
                    models_loaded.append("xtts")
                piper_avail = bool(piper_voices_map().get("en") or piper_voices_map().get("es"))
                if piper_avail:
                    models_loaded.append("piper")
                tts_ready = [m for m in models_loaded if m in ("piper", "kokoro", "xtts")]
                asr_ready = _asr_model is not None
                return self._send_json(
                    200,
                    {
                        "ok": True,
                        "port": PORT,
                        "pid": os.getpid(),
                        "asr_ready": asr_ready,
                        "tts_ready": tts_ready,
                        # ready: both ASR and at least one TTS engine are loaded (usable for voice chat)
                        "ready": bool(asr_ready and tts_ready),
                        "warming": bool(not asr_ready or not tts_ready),
                        "models_loaded": models_loaded,
                        "asr": {
                            "model": ASR_DIR.name,
                            "present": ASR_DIR.exists(),
                            "loaded": _asr_model is not None,
                            "loading": _asr_loading,
                            "error": _asr_error,
                            "device": "cuda" if _cuda_ok else "cpu",
                        },
                        "tts": {
                            "piper": {
                                "present": piper_avail,
                                "loaded": piper_avail,
                                "error": None,
                                "voices": piper_voices_map(),
                            },
                            "kokoro": {
                                "present": (KOKORO_DIR / "kokoro-v1.0.onnx").exists(),
                                "loaded": _kokoro is not None,
                                "error": _kokoro_error,
                            },
                            "edge": {"available": True},
                            "xtts": {
                                "present": (XTTS_DIR / "model.pth").exists(),
                                "loaded": _xtts is not None,
                                "error": _xtts_error,
                            },
                        },
                    },
                )
            if u.path == "/voices":
                kv = kokoro_voices()
                return self._send_json(
                    200,
                    {
                        "piper": piper_voices_map(),
                        "kokoro": {
                            "es": [v for v in kv if v.startswith("e")],
                            "en": [v for v in kv if v.startswith("a")],
                            "zh": [v for v in kv if v.startswith("z")],
                        },
                        "edge": EDGE_VOICES,
                    },
                )
            if u.path == "/train/status":
                pid = (qs.get("id") or [""])[0]
                if not pid or not PROFILE_ID_RE.match(pid):
                    raise _HttpError(400, "invalid id")
                job = load_job(pid)
                if not job:
                    return self._send_json(404, {"error": "job not found"})
                return self._send_json(200, job)
            return self._send_json(404, {"error": "not found"})
        except _HttpError as e:
            return self._send_json(e.code, {"error": e.message})
        except Exception:
            traceback.print_exc()
            return self._send_json(500, {"error": "internal error"})

    def do_POST(self):
        if not self._check_client():
            return
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        try:
            if u.path == "/asr_file":
                body = self._read_body(MAX_ASR_FILE_BODY)
                if not body:
                    raise _HttpError(400, "audio body required")
                ct = str(self.headers.get("Content-Type") or "").strip().lower()
                if not (ct.startswith("audio/") or ct.startswith("application/octet-stream")):
                    raise _HttpError(415, "Content-Type must be audio/* or application/octet-stream")
                lang = (qs.get("lang") or [""])[0]
                if lang and not LANG_RE.match(lang):
                    raise _HttpError(400, "invalid lang")
                t0 = time.time()
                try:
                    res = asr_file_transcribe(body, lang)
                except ValueError as e:
                    raise _HttpError(400, str(e))
                except RuntimeError as e:
                    log("ASR unavailable:", e)
                    raise _HttpError(503, "ASR model not ready")
                res["ms"] = int((time.time() - t0) * 1000)
                return self._send_json(200, res)
            if u.path == "/asr_pcm":
                body = self._read_body(MAX_ASR_BODY)
                if not body:
                    raise _HttpError(400, "audio body required")
                ct = str(self.headers.get("Content-Type") or "").strip().lower()
                if ct and not (ct.startswith("audio/") or ct.startswith("application/octet-stream")):
                    raise _HttpError(415, "Content-Type must be audio/* or application/octet-stream")
                lang = (qs.get("lang") or [""])[0]
                if lang and not LANG_RE.match(lang):
                    raise _HttpError(400, "invalid lang")
                try:
                    sr = int((qs.get("sr") or ["24000"])[0])
                except (TypeError, ValueError):
                    raise _HttpError(400, "invalid sr")
                t0 = time.time()
                try:
                    res = asr_pcm_transcribe(body, sr, lang)
                except ValueError as e:
                    raise _HttpError(400, str(e))
                except RuntimeError as e:
                    log("ASR unavailable:", e)
                    raise _HttpError(503, "ASR model not ready")
                res["ms"] = int((time.time() - t0) * 1000)
                return self._send_json(200, res)
            if u.path == "/asr":
                body = self._read_body(MAX_ASR_BODY)
                if not body:
                    raise _HttpError(400, "audio body required")
                lang = (qs.get("lang") or [""])[0]
                if lang and not LANG_RE.match(lang):
                    raise _HttpError(400, "invalid lang")
                t0 = time.time()
                try:
                    res = asr_transcribe(body, lang)
                except ValueError as e:
                    raise _HttpError(400, str(e))
                except RuntimeError as e:
                    log("ASR unavailable:", e)
                    raise _HttpError(503, "ASR model not ready")
                res["ms"] = int((time.time() - t0) * 1000)
                return self._send_json(200, res)
            if u.path == "/tts":
                self._require_json_ct()
                req = self._parse_json(self._read_body(MAX_JSON_BODY))
                text = str(req.get("text") or "").strip()
                if not text:
                    raise _HttpError(400, "text required")
                if len(text) > MAX_TTS_TEXT:
                    raise _HttpError(400, f"text too long (> {MAX_TTS_TEXT} chars)")
                engine = str(req.get("engine") or "piper").lower()
                if engine not in ALLOWED_ENGINES:
                    raise _HttpError(400, "unsupported engine")
                voice = str(req.get("voice") or "")
                if voice and not VOICE_RE.match(voice):
                    raise _HttpError(400, "invalid voice")
                lang = str(req.get("lang") or "en")
                if not LANG_RE.match(lang):
                    raise _HttpError(400, "invalid lang")
                try:
                    speed = float(req.get("speed") if req.get("speed") is not None else 1.0)
                except (TypeError, ValueError):
                    raise _HttpError(400, "invalid speed")
                if not (0.25 <= speed <= 3.0):
                    raise _HttpError(400, "speed out of range")
                speed = max(0.5, min(2.0, speed))
                ref_wav = str(req.get("ref_wav") or "")
                model_dir = str(req.get("model_dir") or "")
                stream_mode = bool(req.get("stream"))
                t0 = time.time()
                if stream_mode:
                    stream_started = False
                    try:
                        with _tts_lock:
                            gen = _tts_stream(engine, text, voice, lang, speed, ref_wav, model_dir)
                            try:
                                first = next(gen)
                            except StopIteration:
                                raise _HttpError(500, "tts returned no audio")
                            self._start_chunked()
                            stream_started = True
                            try:
                                pcm = float_to_pcm16(first)
                                for i in range(0, len(pcm), 8192):
                                    self._write_chunk(pcm[i : i + 8192])
                                for arr in gen:
                                    pcm = float_to_pcm16(np.asarray(arr, dtype=np.float32))
                                    for i in range(0, len(pcm), 8192):
                                        self._write_chunk(pcm[i : i + 8192])
                            finally:
                                try:
                                    gen.close()
                                except Exception:
                                    pass
                            self._end_chunked()
                        log(f"tts-stream {engine}/{voice or 'default'}/{lang} {len(text)}ch in {time.time()-t0:.2f}s")
                    except _HttpError:
                        raise
                    except ValueError as e:
                        if stream_started:
                            self.close_connection = True
                            log("tts-stream failed mid-stream:", e)
                            return
                        raise _HttpError(400, str(e))
                    except Exception as e:  # noqa: BLE001
                        if stream_started:
                            self.close_connection = True
                            log("tts-stream failed mid-stream:", e)
                            return
                        log("tts-stream unavailable:", e)
                        raise _HttpError(503, "tts unavailable")
                    return
                try:
                    with _tts_lock:
                        if engine == "piper":
                            arr = piper_tts(text, voice, lang, speed)
                        elif engine == "edge":
                            arr = edge_tts(text, voice, lang, speed)
                        elif engine == "xtts":
                            arr = xtts_tts(text, ref_wav, lang, speed, model_dir)
                        else:
                            arr = kokoro_tts(text, voice, lang, speed)
                except ValueError as e:
                    raise _HttpError(400, str(e))
                if arr.size and arr.dtype != np.float32:
                    arr = arr.astype(np.float32)
                pcm = float_to_pcm16(arr)
                log(f"tts {engine}/{voice or 'default'}/{lang} {len(text)}ch -> {len(pcm)//2/OUT_SR:.2f}s in {time.time()-t0:.2f}s")
                return self._send_bytes(200, pcm, "application/octet-stream")
            if u.path == "/train":
                self._require_json_ct()
                req = self._parse_json(self._read_body(MAX_JSON_BODY))
                pid = str(req.get("profile_id") or "").strip()
                corpus_dir = str(req.get("corpus_dir") or "").strip()
                out_dir = str(req.get("out_dir") or "").strip()
                if not PROFILE_ID_RE.match(pid):
                    raise _HttpError(400, "invalid profile_id")
                if not corpus_dir or not out_dir:
                    raise _HttpError(400, "profile_id, corpus_dir, out_dir required")
                cpath = _require_corpus_dir(corpus_dir)
                audio_exts = (".wav", ".mp3", ".flac", ".ogg", ".m4a")
                try:
                    n_audio = sum(1 for x in cpath.rglob("*") if x.suffix.lower() in audio_exts and x.is_file())
                except OSError:
                    n_audio = 0
                if n_audio < 3:
                    raise _HttpError(400, "corpus_dir needs at least 3 audio files")
                voices_root = VOICES_STORE.resolve()
                try:
                    out_path = _resolve_under_roots(out_dir, [voices_root], "out_dir")
                except (ValueError, OSError):
                    raise _HttpError(400, "out_dir 必须位于 data/voices 下的子目录")
                if out_path == voices_root or (out_path.exists() and not out_path.is_dir()):
                    raise _HttpError(400, "out_dir 必须是 data/voices 下的目录")
                try:
                    epochs = int(req.get("epochs") if req.get("epochs") is not None else 4)
                except (TypeError, ValueError):
                    raise _HttpError(400, "invalid epochs")
                if not (1 <= epochs <= 20):
                    raise _HttpError(400, "epochs must be 1..20")
                with _jobs_lock:
                    prev = _jobs.get(pid)
                    if prev and prev.get("status") in ("queued", "running"):
                        raise _HttpError(409, "a training job for this profile is already running")
                    job = {
                        "profile_id": pid,
                        "status": "queued",
                        "epochs": epochs,
                        "corpus_dir": str(cpath),
                        "out_dir": str(out_path),
                        "created_at": time.time(),
                    }
                    _jobs[pid] = job
                save_job(job)
                threading.Thread(target=_run_train, args=(pid, str(cpath), str(out_path), epochs), daemon=True).start()
                return self._send_json(200, job)
            return self._send_json(404, {"error": "not found"})
        except _HttpError as e:
            return self._send_json(e.code, {"error": e.message})
        except Exception:
            traceback.print_exc()
            return self._send_json(500, {"error": "internal error"})


class _HttpError(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class VoiceHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def server_bind(self) -> None:
        # 单实例保护：独占绑定端口（Windows 下 allow_reuse_address 会让两个 sidecar 同时绑定 8178，
        # 导致模型被重复加载、GPU/CPU 争抢、语音卡顿甚至 OOM）。
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            try:
                self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            except OSError:
                pass
        super().server_bind()


_server: VoiceHTTPServer | None = None
_shutdown_started = False
_shutdown_lock = threading.Lock()


def _release_resources() -> None:
    """Drop model references and release GPU memory (best effort)."""
    global _asr_model, _kokoro, _xtts
    try:
        with _piper_proc_lock:
            for p in _piper_procs.values():
                try:
                    p.close()
                except Exception:
                    pass
            _piper_procs.clear()
    except Exception:
        pass
    try:
        with _state_lock:
            _asr_model = None
            _kokoro = None
            _xtts = None
        _xtts_models.clear()
    except Exception:
        pass
    try:
        import gc
        gc.collect()
    except Exception:
        pass
    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def _handle_exit_signal(signum, frame=None) -> None:
    global _shutdown_started
    with _shutdown_lock:
        if _shutdown_started:
            return
        _shutdown_started = True
    try:
        log(f"received signal {signum}, shutting down ...")
    except Exception:
        pass

    def _cleanup() -> None:
        try:
            _release_resources()
        except Exception:
            pass
        try:
            srv = _server
            if srv is not None:
                srv.shutdown()
                srv.server_close()
        except Exception:
            pass
        os._exit(0)

    threading.Thread(target=_cleanup, name="voice-shutdown", daemon=True).start()
    # Never hang on exit: force quit after at most 3 seconds.
    try:
        watchdog = threading.Timer(3.0, lambda: os._exit(0))
        watchdog.daemon = True
        watchdog.start()
    except Exception:
        pass


def _install_signal_handlers() -> None:
    for sig_name in ("SIGINT", "SIGTERM", "SIGBREAK"):
        sig = getattr(signal, sig_name, None)
        if sig is None:
            continue
        try:
            signal.signal(sig, _handle_exit_signal)
        except (ValueError, OSError):
            pass


def _warm_xtts() -> None:
    if (XTTS_DIR / "model.pth").is_file() and (XTTS_DIR / "config.json").is_file():
        _load_xtts("")


def _warm_asr_infer() -> None:
    """One throw-away transcription to warm up CUDA kernels (first ASR call is ~1.5s slower)."""
    if _asr_model is None:
        return
    try:
        arr = piper_tts("Hola, ¿qué tal?", "", "es", 1.0)
        arr16 = resample(np.asarray(arr, dtype=np.float32), OUT_SR, 16000)
        t0 = time.time()
        _transcribe_array(arr16, "es")
        log(f"asr warm-up inference {time.time() - t0:.2f}s")
    except Exception as e:  # noqa: BLE001
        log("asr warm-up skipped:", e)


def _warm_models() -> None:
    """Warm-load models SEQUENTIALLY in one background thread.

    Running _load_kokoro / _load_asr / _load_xtts in parallel threads made their heavy
    imports (torch / transformers / qwen_asr / TTS) contend on Python's import lock on
    Windows: cold start took up to 3+ minutes instead of ~1 minute.
    """
    t0 = time.time()
    for name, fn in (("piper", _warm_piper), ("asr", _load_asr), ("asr-infer", _warm_asr_infer), ("kokoro", _load_kokoro), ("xtts", _warm_xtts)):
        if _shutdown_started:
            return
        try:
            fn()
            log(f"warm {name} done at +{time.time() - t0:.1f}s")
        except Exception as e:  # noqa: BLE001
            log(f"warm {name} failed:", e)
    log(f"all models warmed in {time.time() - t0:.1f}s")


def main():
    global _server
    log(f"sidecar starting on http://{HOST}:{PORT}")
    log(f"models dir: {MODELS}")
    log(f"asr present: {ASR_DIR.exists()} | kokoro present: {(KOKORO_DIR / 'kokoro-v1.0.onnx').exists()} | xtts present: {(XTTS_DIR / 'model.pth').exists()}")
    try:
        srv = VoiceHTTPServer((HOST, PORT), Handler)
    except OSError as e:
        err_no = getattr(e, "winerror", None) or getattr(e, "errno", None)
        msg = str(e)
        if err_no in (98, 10048) or "10048" in msg or "Address already in use" in msg or "Only one usage" in msg or "通常每个套接字地址" in msg:
            log(f"another sidecar instance is already running on {HOST}:{PORT}; exiting duplicate instance")
            sys.exit(0)
        log(f"failed to start server on {HOST}:{PORT}: {e}")
        sys.exit(1)
    _server = srv
    _install_signal_handlers()
    # Warm-load TTS + ASR sequentially in one background thread (see _warm_models).
    threading.Thread(target=_warm_models, name="warm-models", daemon=True).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        if not _shutdown_started:
            _handle_exit_signal("SIGINT")
            return
    finally:
        if not _shutdown_started:
            _release_resources()
            try:
                srv.server_close()
            except Exception:
                pass


if __name__ == "__main__":
    main()
