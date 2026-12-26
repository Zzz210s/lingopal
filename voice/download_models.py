#!/usr/bin/env python
"""Download LingoPal local voice models into voice/models/.

Usage:
  python voice/download_models.py            # all: ASR + Kokoro + XTTS
  python voice/download_models.py --asr      # Qwen3-ASR-0.6B only
  python voice/download_models.py --kokoro   # Kokoro-82M onnx
  python voice/download_models.py --xtts     # Coqui XTTS-v2 (voice clone / fine-tune)
  python voice/download_models.py --mirror   # use hf-mirror.com for HuggingFace files
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MODELS = Path(os.environ.get("LINGOPAL_VOICE_MODELS", ROOT / "models"))

KOKORO_BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
KOKORO_FILES = ["kokoro-v1.0.onnx", "voices-v1.0.bin"]
XTTS_FILES = ["config.json", "model.pth", "vocab.json", "speakers_xtts.pth", "dvae.pth", "mel_stats.pth", "hash.md5"]
XTTS_REPO = "coqui/XTTS-v2"


def download(url: str, dest: Path, label: str) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0:
        print(f"  [skip] {label} ({dest.stat().st_size / 1e6:.1f} MB)")
        return
    tmp = dest.with_suffix(dest.suffix + ".part")
    print(f"  [get ] {label} <- {url}")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "LingoPal/0.6"})
        with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
            total = int(r.headers.get("Content-Length") or 0)
            done = 0
            last = 0
            while True:
                chunk = r.read(1024 * 1024)
                if not chunk:
                    break
                f.write(chunk)
                done += len(chunk)
                if done - last > 50 * 1024 * 1024 or done == total:
                    last = done
                    pct = f" ({done / total * 100:.0f}%)" if total else ""
                    print(f"         {done / 1e6:.1f}/{total / 1e6:.1f} MB{pct}", flush=True)
            if total and done != total:
                raise RuntimeError(f"incomplete download: {done}/{total} bytes")
        tmp.replace(dest)
    except Exception:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        raise


def fetch_hf_file(repo: str, filename: str, dest: Path, mirror: bool) -> None:
    if dest.exists() and dest.stat().st_size > 0:
        print(f"  [skip] {filename} ({dest.stat().st_size / 1e6:.1f} MB)")
        return
    try:
        from huggingface_hub import hf_hub_download

        path = hf_hub_download(repo_id=repo, filename=filename, local_dir=str(dest.parent))
        got = Path(path)
        if got.resolve() != dest.resolve() and got.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            if dest.exists():
                dest.unlink()
            try:
                os.link(got, dest)
            except OSError:
                shutil.copyfile(got, dest)
        if dest.exists() and dest.stat().st_size > 0:
            print(f"  [ok  ] {filename} ({dest.stat().st_size / 1e6:.1f} MB)")
            return
    except Exception as e:
        print(f"  [warn] huggingface_hub failed ({e}); trying direct URL")
    bases = ["https://hf-mirror.com", "https://huggingface.co"] if mirror else ["https://huggingface.co", "https://hf-mirror.com"]
    last_err = None
    for base in bases:
        try:
            download(f"{base}/{repo}/resolve/main/{filename}", dest, filename)
            return
        except Exception as e:
            last_err = e
    raise RuntimeError(f"failed to download {repo}/{filename}: {last_err}")


def fetch_asr(mirror: bool) -> None:
    dest = MODELS / "Qwen3-ASR-0.6B"
    print(f"== Qwen3-ASR-0.6B -> {dest}")
    files = [
        "config.json",
        "generation_config.json",
        "chat_template.json",
        "merges.txt",
        "vocab.json",
        "tokenizer_config.json",
        "preprocessor_config.json",
        "model.safetensors",
    ]
    dest.mkdir(parents=True, exist_ok=True)
    for f in files:
        fetch_hf_file("Qwen/Qwen3-ASR-0.6B", f, dest / f, mirror)


def fetch_kokoro(_mirror: bool) -> None:
    dest = MODELS / "kokoro"
    print(f"== Kokoro-82M onnx -> {dest}")
    for f in KOKORO_FILES:
        download(f"{KOKORO_BASE}/{f}", dest / f, f)


def fetch_xtts(mirror: bool) -> None:
    dest = MODELS / "xtts_v2"
    print(f"== XTTS-v2 -> {dest}")
    dest.mkdir(parents=True, exist_ok=True)
    for f in XTTS_FILES:
        fetch_hf_file(XTTS_REPO, f, dest / f, mirror)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--asr", action="store_true")
    ap.add_argument("--kokoro", action="store_true")
    ap.add_argument("--xtts", action="store_true")
    ap.add_argument("--mirror", action="store_true")
    ap.add_argument("--verify-only", action="store_true")
    args = ap.parse_args()
    all_ = not (args.asr or args.kokoro or args.xtts)
    if args.verify_only:
        missing = []
        if all_ or args.asr:
            for f in ("config.json", "model.safetensors", "vocab.json", "merges.txt"):
                if not (MODELS / "Qwen3-ASR-0.6B" / f).exists():
                    missing.append(f"Qwen3-ASR-0.6B/{f}")
        if all_ or args.kokoro:
            for f in KOKORO_FILES:
                if not (MODELS / "kokoro" / f).exists():
                    missing.append(f"kokoro/{f}")
        if all_ or args.xtts:
            for f in XTTS_FILES:
                if f != "hash.md5" and not (MODELS / "xtts_v2" / f).exists():
                    missing.append(f"xtts_v2/{f}")
        print("missing:", missing or "none")
        sys.exit(1 if missing else 0)
    try:
        if all_ or args.asr:
            fetch_asr(args.mirror)
        if all_ or args.kokoro:
            fetch_kokoro(args.mirror)
        if all_ or args.xtts:
            fetch_xtts(args.mirror)
    except Exception as e:
        print(f"download failed: {e}")
        sys.exit(1)
    print("done. models dir:", MODELS)


if __name__ == "__main__":
    main()
