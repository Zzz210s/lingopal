#!/usr/bin/env python
"""LingoPal local voice sidecar.

HTTP service (127.0.0.1:8178 by default) providing:
  GET  /health              -> engine + model status
  GET  /voices              -> available TTS voices per engine/language
  POST /asr?lang=es         -> body: WAV (16k mono s16le)  => { text, language }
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
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent


def _preload_msvcrt() -> None:
    """Windows: preload a recent MSVC runtime (14.4x+) bundled in voice/msvcrt.

    Some Windows installs still ship msvcp140.dll 14.0.x (VS2017), which makes
    torch / onnxruntime fail with WinError 1114. Preloading the newer DLLs by
    absolute path pins them in the process so later loads resolve to them.
    """
    if os.name != "nt":
        return
    import ctypes

    dll_dir = ROOT / "msvcrt"
    if not dll_dir.is_dir():
        return
    for name in ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "concrt140.dll"):
        p = dll_dir / name
        if p.is_file():
            try:
                ctypes.WinDLL(str(p))
            except OSError:
                pass


_preload_msvcrt()

import numpy as np

MODELS = Path(os.environ.get("LINGOPAL_VOICE_MODELS", ROOT / "models"))
PORT = int(os.environ.get("VOICE_PORT", "8178"))
HOST = os.environ.get("VOICE_HOST", "127.0.0.1")
OUT_SR = 24000
ASR_DIR = Path(os.environ.get("QWEN_ASR_DIR", MODELS / "Qwen3-ASR-0.6B"))
KOKORO_DIR = Path(os.environ.get("KOKORO_DIR", MODELS / "kokoro"))
XTTS_DIR = Path(os.environ.get("XTTS_DIR", MODELS / "xtts_v2"))
JOBS_DIR = MODELS / "train_jobs"

LANG_NAMES = {
    "es": "Spanish",
    "en": "English",
    "zh": "Chinese",
    "fr": "French",
    "de": "German",
    "ja": "Japanese",
    "ko": "Korean",
    "pt": "Portuguese",
    "it": "Italian",
    "ru": "Russian",
}

# Curated Edge neural voices (Microsoft, free, online).
EDGE_VOICES = {
    "es": ["es-ES-ElviraNeural", "es-ES-AlvaroNeural", "es-MX-DaliaNeural", "es-MX-JorgeNeural", "es-AR-ElenaNeural"],
    "en": ["en-US-AriaNeural", "en-US-GuyNeural", "en-GB-SoniaNeural", "en-GB-RyanNeural", "en-US-JennyNeural"],
    "zh": ["zh-CN-XiaoxiaoNeural", "zh-CN-YunxiNeural", "zh-CN-XiaoyiNeural", "zh-CN-YunyangNeural"],
}

KOKORO_LANG = {"es": "es", "en": "en-us", "zh": "zh-cn"}

_state_lock = threading.Lock()
_asr_lock = threading.Lock()
_tts_lock = threading.RLock()

_asr_model = None
_asr_error: str | None = None
_asr_loading = False
_kokoro = None
_kokoro_error: str | None = None
_xtts = None
_xtts_error: str | None = None
_xtts_latents: dict[str, tuple] = {}


def log(*a):
    print("[voice]", *a, flush=True)


# ------------------------------------------------------------------ audio utils

def pcm16_to_float(pcm: bytes) -> np.ndarray:
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0


def float_to_pcm16(arr: np.ndarray) -> bytes:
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


def decode_audio(data: bytes, target_sr: int | None = None) -> tuple[np.ndarray, int]:
    """Decode WAV/MP3/FLAC/OGG bytes to mono float32."""
    import soundfile as sf

    arr, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=False)
    if arr.ndim > 1:
        arr = arr.mean(axis=1)
    if target_sr and sr != target_sr:
        arr = resample(arr, sr, target_sr)
        sr = target_sr
    return arr.astype(np.float32), sr


# ------------------------------------------------------------------ ASR (Qwen3-ASR)

def _load_asr():
    global _asr_model, _asr_error, _asr_loading
    with _state_lock:
        if _asr_model is not None or _asr_loading:
            return
        _asr_loading = True
    try:
        import torch
        from qwen_asr import Qwen3ASRModel

        if not ASR_DIR.exists():
            raise RuntimeError(
                f"ASR model directory not found: {ASR_DIR}. Run: python voice/download_models.py"
            )
        use_cuda = torch.cuda.is_available()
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


def asr_transcribe(wav_bytes: bytes, lang: str | None) -> dict:
    if _asr_model is None:
        _load_asr()
    if _asr_model is None:
        raise RuntimeError(_asr_error or "ASR model not loaded")
    arr, sr = decode_audio(wav_bytes, target_sr=16000)
    if arr.size == 0:
        return {"text": "", "language": ""}
    lang_name = LANG_NAMES.get((lang or "").split("-")[0].lower())
    with _asr_lock:
        results = _asr_model.transcribe(audio=(arr, 16000), language=lang_name)
    r = results[0]
    return {"text": (r.text or "").strip(), "language": getattr(r, "language", "") or ""}


# ------------------------------------------------------------------ TTS engines

def _load_kokoro():
    global _kokoro, _kokoro_error
    if _kokoro is not None or _kokoro_error:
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


def kokoro_voices() -> list[str]:
    _load_kokoro()
    if _kokoro is None:
        return []
    try:
        return sorted(_kokoro.get_voices())
    except Exception:
        return []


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

    mp3 = asyncio.run(run())
    if not mp3:
        raise RuntimeError("edge-tts returned no audio")
    arr, _sr = decode_audio(mp3, target_sr=OUT_SR)
    return arr


_xtts_models: dict[str, object] = {}
_xtts_errors: dict[str, str] = {}


def _load_xtts(model_dir: str = ""):
    global _xtts, _xtts_error
    key = model_dir or "default"
    if key in _xtts_models or key in _xtts_errors:
        return
    try:
        os.environ.setdefault("COQUI_TOS_AGREED", "1")
        import torch
        from TTS.api import TTS

        device = "cuda" if torch.cuda.is_available() else "cpu"
        d = Path(model_dir) if model_dir else XTTS_DIR
        log(f"loading XTTS-v2 ({key}) from {d} on {device} ...")
        t0 = time.time()
        if d.exists() and (d / "model.pth").exists():
            tts = TTS(model_path=str(d / "model.pth"), config_path=str(d / "config.json")).to(device)
        else:
            if model_dir:
                raise RuntimeError(f"XTTS model dir missing model.pth: {d}")
            tts = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(device)
        _xtts_models[key] = tts
        _xtts = tts
        log(f"XTTS loaded in {time.time() - t0:.1f}s")
    except Exception as e:
        _xtts_errors[key] = f"{type(e).__name__}: {e}"
        _xtts_error = _xtts_errors[key]
        log("XTTS load failed:", _xtts_error)


def xtts_tts(text: str, ref_wav: str, lang: str, speed: float, model_dir: str = "") -> np.ndarray:
    _load_xtts(model_dir)
    key = model_dir or "default"
    tts = _xtts_models.get(key)
    if tts is None:
        raise RuntimeError(_xtts_errors.get(key) or "XTTS not available")
    if not ref_wav or not Path(ref_wav).exists():
        raise RuntimeError(f"XTTS reference audio not found: {ref_wav}")
    lang_code = (lang or "en").split("-")[0].lower()
    if lang_code not in {"en", "es", "fr", "de", "it", "pt", "pl", "tr", "ru", "nl", "cs", "ar", "zh", "ja", "hu", "ko", "hi"}:
        lang_code = "en"
    with _tts_lock:
        wav = tts.tts(text=text, speaker_wav=ref_wav, language=lang_code, speed=float(speed or 1.0))
    arr = np.asarray(wav, dtype=np.float32)
    if arr.ndim > 1:
        arr = arr.mean(axis=1)
    return arr


def xtts_tts_safe(text: str, ref_wav: str, lang: str, speed: float, model_dir: str = "") -> np.ndarray:
    arr = xtts_tts(text, ref_wav, lang, speed, model_dir)
    if arr.size == 0:
        raise RuntimeError("XTTS returned empty audio")
    return arr


# ------------------------------------------------------------------ training jobs (XTTS fine-tune)

_jobs: dict[str, dict] = {}


def _job_file(profile_id: str) -> Path:
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    return JOBS_DIR / f"{profile_id}.json"


def save_job(job: dict) -> None:
    _jobs[job["profile_id"]] = job
    try:
        _job_file(job["profile_id"]).write_text(json.dumps(job, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def load_job(profile_id: str) -> dict | None:
    if profile_id in _jobs:
        return _jobs[profile_id]
    f = _job_file(profile_id)
    if f.exists():
        try:
            j = json.loads(f.read_text(encoding="utf-8"))
            _jobs[profile_id] = j
            return j
        except Exception:
            return None
    return None


def _run_train(job_id: str, corpus_dir: str, out_dir: str, epochs: int) -> None:
    job = load_job(job_id) or {"profile_id": job_id}
    job.update({"status": "running", "started_at": time.time(), "error": None, "log": ""})
    save_job(job)
    try:
        import subprocess

        script = ROOT / "train_xtts.py"
        if not script.exists():
            raise RuntimeError("train_xtts.py not found")
        proc = subprocess.run(
            [sys.executable, str(script), "--corpus", corpus_dir, "--out", out_dir, "--epochs", str(epochs)],
            capture_output=True,
            text=True,
            timeout=6 * 3600,
        )
        job["log"] = (proc.stdout or "")[-4000:] + (proc.stderr or "")[-2000:]
        if proc.returncode != 0:
            raise RuntimeError(f"train script exited {proc.returncode}")
        job["status"] = "done"
        job["model_dir"] = out_dir
        job["finished_at"] = time.time()
    except Exception as e:
        job["status"] = "failed"
        job["error"] = f"{type(e).__name__}: {e}"
        job["finished_at"] = time.time()
    save_job(job)


# ------------------------------------------------------------------ HTTP

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quieter logs
        return

    def _send_json(self, code: int, obj) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, code: int, body: bytes, ctype: str = "application/octet-stream") -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return b""
        return self.rfile.read(n)

    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        try:
            if u.path == "/health":
                import torch

                return self._send_json(
                    200,
                    {
                        "ok": True,
                        "port": PORT,
                        "asr": {
                            "model": str(ASR_DIR),
                            "present": ASR_DIR.exists(),
                            "loaded": _asr_model is not None,
                            "loading": _asr_loading,
                            "error": _asr_error,
                            "device": "cuda" if torch.cuda.is_available() else "cpu",
                        },
                        "tts": {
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
                job = load_job(pid) if pid else None
                if not job:
                    return self._send_json(404, {"error": "job not found"})
                return self._send_json(200, job)
            return self._send_json(404, {"error": "not found"})
        except Exception as e:
            traceback.print_exc()
            return self._send_json(500, {"error": f"{type(e).__name__}: {e}"})

    def do_POST(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        try:
            body = self._read_body()
            if u.path == "/asr":
                lang = (qs.get("lang") or [""])[0]
                t0 = time.time()
                res = asr_transcribe(body, lang)
                res["ms"] = int((time.time() - t0) * 1000)
                return self._send_json(200, res)
            if u.path == "/tts":
                req = json.loads(body.decode("utf-8") or "{}")
                text = str(req.get("text") or "").strip()
                if not text:
                    return self._send_json(400, {"error": "text required"})
                engine = str(req.get("engine") or "kokoro").lower()
                voice = str(req.get("voice") or "")
                lang = str(req.get("lang") or "en")
                speed = float(req.get("speed") or 1.0)
                ref_wav = str(req.get("ref_wav") or "")
                model_dir = str(req.get("model_dir") or "")
                t0 = time.time()
                with _tts_lock:
                    if engine == "edge":
                        arr = edge_tts(text, voice, lang, speed)
                    elif engine == "xtts":
                        arr = xtts_tts(text, ref_wav, lang, speed, model_dir)
                    else:
                        arr = kokoro_tts(text, voice, lang, speed)
                if arr.size and arr.dtype != np.float32:
                    arr = arr.astype(np.float32)
                pcm = float_to_pcm16(arr)
                log(f"tts {engine}/{voice}/{lang} {len(text)}ch -> {len(pcm)//2/OUT_SR:.2f}s in {time.time()-t0:.2f}s")
                return self._send_bytes(200, pcm, "application/octet-stream")
            if u.path == "/train":
                req = json.loads(body.decode("utf-8") or "{}")
                pid = str(req.get("profile_id") or "").strip()
                corpus_dir = str(req.get("corpus_dir") or "").strip()
                out_dir = str(req.get("out_dir") or "").strip()
                epochs = int(req.get("epochs") or 4)
                if not pid or not corpus_dir or not out_dir:
                    return self._send_json(400, {"error": "profile_id, corpus_dir, out_dir required"})
                job = {
                    "profile_id": pid,
                    "status": "queued",
                    "epochs": epochs,
                    "corpus_dir": corpus_dir,
                    "out_dir": out_dir,
                    "created_at": time.time(),
                }
                save_job(job)
                threading.Thread(target=_run_train, args=(pid, corpus_dir, out_dir, epochs), daemon=True).start()
                return self._send_json(200, job)
            return self._send_json(404, {"error": "not found"})
        except Exception as e:
            traceback.print_exc()
            return self._send_json(500, {"error": f"{type(e).__name__}: {e}"})


def main():
    log(f"sidecar starting on http://{HOST}:{PORT}")
    log(f"models dir: {MODELS}")
    log(f"asr present: {ASR_DIR.exists()} | kokoro present: {(KOKORO_DIR / 'kokoro-v1.0.onnx').exists()} | xtts present: {(XTTS_DIR / 'model.pth').exists()}")
    # Warm-load ASR in background so first utterance is fast.
    threading.Thread(target=_load_asr, daemon=True).start()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
