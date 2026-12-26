#!/usr/bin/env python
"""Lightweight self-test for the LingoPal voice sidecar.

Does NOT start the HTTP server and does NOT load any models.
Usage: voice/.venv/Scripts/python.exe voice/selftest_voice.py [--out-wav PATH]
"""
from __future__ import annotations

import inspect
import math
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def make_sine_wav(seconds: float = 1.0, sr: int = 16000, freq: float = 440.0) -> bytes:
    n = int(seconds * sr)
    frames = b"".join(
        struct.pack("<h", int(0.3 * 32767 * math.sin(2.0 * math.pi * freq * i / sr)))
        for i in range(n)
    )
    data_size = len(frames)
    nch = 1
    bits = 16
    byte_rate = sr * nch * bits // 8
    block_align = nch * bits // 8
    fmt = struct.pack("<4sIHHIIHH", b"fmt ", 16, 1, nch, sr, byte_rate, block_align, bits)
    return (
        struct.pack("<4sI4s", b"RIFF", 4 + len(fmt) + 8 + data_size, b"WAVE")
        + fmt
        + struct.pack("<4sI", b"data", data_size)
        + frames
    )


def main() -> int:
    out_wav = None
    argv = sys.argv[1:]
    if "--out-wav" in argv:
        idx = argv.index("--out-wav")
        if idx + 1 < len(argv):
            out_wav = Path(argv[idx + 1])

    import voice_server as vs

    # 1. /asr_file route exists in Handler.do_POST
    post_src = inspect.getsource(vs.Handler.do_POST)
    assert '"/asr_file"' in post_src, "Handler.do_POST missing /asr_file route"
    assert hasattr(vs, "asr_file_transcribe"), "missing asr_file_transcribe"

    # 2. language mappings include fr / ja
    assert vs.LANG_NAMES.get("fr") == "French", f"LANG_NAMES[fr]={vs.LANG_NAMES.get('fr')!r}"
    assert vs.LANG_NAMES.get("ja") == "Japanese", f"LANG_NAMES[ja]={vs.LANG_NAMES.get('ja')!r}"
    assert "fr" in vs.KOKORO_LANG and "ja" in vs.KOKORO_LANG, "KOKORO_LANG missing fr/ja"
    assert vs.EDGE_VOICES.get("fr") and vs.EDGE_VOICES.get("ja"), "EDGE_VOICES missing fr/ja"
    assert vs.EDGE_VOICES["fr"][0] == "fr-FR-DeniseNeural"
    assert vs.EDGE_VOICES["ja"][0] == "ja-JP-NanamiNeural"

    # 3. log token masking
    masked = vs.mask_secrets("key sk-abc123XYZ token oc_abcdef123 Bearer eyJhbGci.payload.sig")
    assert "sk-abc123XYZ" not in masked, f"sk token not masked: {masked}"
    assert "oc_abcdef123" not in masked, f"oc token not masked: {masked}"
    assert "eyJhbGci.payload.sig" not in masked, f"Bearer token not masked: {masked}"
    assert "sk-***" in masked and "Bearer ***" in masked, f"unexpected mask: {masked}"

    # 4. /health has new status fields (static check; no model load)
    get_src = inspect.getsource(vs.Handler.do_GET)
    for field in ('"pid"', '"asr_ready"', '"tts_ready"', '"models_loaded"'):
        assert field in get_src, f"/health missing {field}"

    # 5. decode_audio on 1s 16 kHz sine wav
    wav = make_sine_wav(1.0, 16000, 440.0)
    if out_wav is not None:
        out_wav.parent.mkdir(parents=True, exist_ok=True)
        out_wav.write_bytes(wav)
    arr, sr = vs.decode_audio(wav)
    assert sr == 16000, f"decode_audio sr={sr}, expected 16000"
    assert arr.ndim == 1, f"decode_audio not mono: shape={arr.shape}"
    assert len(arr) == 16000, f"decode_audio len={len(arr)}, expected 16000"
    assert abs(float(arr.max())) > 0.1, "decoded audio looks silent"

    print("SELFTEST OK")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print(f"SELFTEST FAILED: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(1)
