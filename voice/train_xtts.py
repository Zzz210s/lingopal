#!/usr/bin/env python
"""Fine-tune XTTS-v2 on a personal voice corpus (LingoPal voice profile training).

Corpus layout (either):
  corpus/
    metadata.csv          # lines: filename|text   (filename without extension)
    wavs/*.wav            # 6-20 s clean mono clips, 22-24 kHz recommended
or:
  corpus/
    metadata.csv
    *.wav

Output: out_dir/ with model.pth + config.json (+ vocab.json) usable by the sidecar
(POST /tts with engine=xtts, model_dir=out_dir, ref_wav=<one of your clips>).

This wraps the official Coqui XTTS GPT fine-tuning recipe. It is experimental and
needs a CUDA GPU with >= 6 GB VRAM; for a quick start prefer zero-shot cloning
(upload a 6-15 s reference clip in the LingoPal UI).
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MODELS = Path(os.environ.get("LINGOPAL_VOICE_MODELS", ROOT / "models"))
BASE_XTTS = MODELS / "xtts_v2"
sys.path.insert(0, str(ROOT))
try:
    from native_dlls import preload_windows_dlls

    preload_windows_dlls()
except Exception:
    pass


def find_metadata(corpus: Path) -> Path:
    for name in ("metadata.csv", "metadata.txt", "metadata.csv.txt"):
        p = corpus / name
        if p.exists():
            return p
    raise SystemExit(f"metadata.csv not found in {corpus} (format: filename|text per line)")


def resolve_audio(corpus: Path, stem: str) -> Path:
    for cand in (
        corpus / "wavs" / f"{stem}.wav",
        corpus / f"{stem}.wav",
        corpus / "wavs" / f"{Path(stem).name}.wav",
        corpus / f"{Path(stem).name}.wav",
    ):
        if cand.exists():
            return cand
    raise SystemExit(f"audio not found for '{stem}' under {corpus}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--epochs", type=int, default=4)
    ap.add_argument("--batch-size", type=int, default=2)
    ap.add_argument("--grad-accum", type=int, default=4)
    ap.add_argument("--lr", type=float, default=5e-6)
    ap.add_argument("--language", default="en")
    args = ap.parse_args()

    corpus = Path(args.corpus).expanduser().resolve()
    out = Path(args.out).expanduser().resolve()
    out.mkdir(parents=True, exist_ok=True)
    meta = find_metadata(corpus)

    rows = []
    for raw in meta.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or "|" not in line:
            continue
        stem, text = line.split("|", 1)
        stem = stem.strip().replace("\\", "/")
        text = text.strip()
        if not text:
            continue
        rows.append((resolve_audio(corpus, stem), text))
    if len(rows) < 4:
        raise SystemExit(f"need at least 4 audio/text pairs, found {len(rows)}")
    print(f"[train] corpus: {len(rows)} clips from {corpus}")

    # Write a clean LJSpeech-style dataset dir the XTTS recipe understands.
    ds = out / "dataset"
    wavs = ds / "wavs"
    if ds.exists():
        shutil.rmtree(ds)
    wavs.mkdir(parents=True)
    lines = []
    for i, (wav, text) in enumerate(rows):
        dst = wavs / f"clip_{i:04d}.wav"
        try:
            import soundfile as sf

            data, sr = sf.read(str(wav), dtype="float32", always_2d=False)
            if data.ndim > 1:
                data = data.mean(axis=1)
            sf.write(str(dst), data, sr)
        except Exception:
            shutil.copyfile(wav, dst)
        lines.append(f"clip_{i:04d}|{text}|{text}")
    (ds / "metadata.csv").write_text("\n".join(lines), encoding="utf-8")

    if not (BASE_XTTS / "model.pth").exists():
        raise SystemExit(
            f"base XTTS-v2 weights missing: {BASE_XTTS}. Run: python voice/download_models.py --xtts"
        )

    try:
        import torch
        from trainer import Trainer, TrainerArgs
        from TTS.tts.configs.xtts_config import XttsConfig, XttsAudioConfig
        from TTS.tts.configs.shared_configs import BaseDatasetConfig
        from TTS.tts.datasets import load_tts_samples
        from TTS.tts.layers.xtts.trainer.gpt_trainer import GPTArgs, GPTTrainer, GPTTrainerConfig
        from TTS.tts.layers.xtts.tokenizer import VoiceBpeTokenizer
    except Exception as e:
        raise SystemExit(
            f"coqui-tts / trainer not installed ({type(e).__name__}: {e}). "
            "Install with: pip install coqui-tts trainer"
        )

    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cpu":
        print("[train] WARNING: no CUDA GPU detected; XTTS fine-tuning on CPU is extremely slow")

    tokenizer = VoiceBpeTokenizer(vocab_file=str(BASE_XTTS / "vocab.json"))
    config = GPTTrainerConfig()
    config.output_path = str(out)
    config.model_args = GPTArgs(
        max_conditioning_length=132300,
        min_conditioning_length=66150,
        debug_loading_failures=False,
        max_wav_length=255995,
        max_text_length=200,
        mel_norm_file=str(BASE_XTTS / "mel_stats.pth"),
        dvae_checkpoint=str(BASE_XTTS / "dvae.pth"),
        xtts_checkpoint=str(BASE_XTTS / "model.pth"),
        tokenizer_file=str(BASE_XTTS / "vocab.json"),
        gpt_num_audio_tokens=1026,
        gpt_start_audio_token=1024,
        gpt_stop_audio_token=1025,
        gpt_use_masking_gt_prompt_approach=True,
        gpt_use_perceiver_resampler=True,
    )
    config.audio = XttsAudioConfig(
        sample_rate=22050,
        dvae_sample_rate=22050,
        output_sample_rate=24000,
    )
    config.batch_size = args.batch_size
    config.num_loader_workers = 0
    config.num_eval_loader_workers = 0
    config.epochs = args.epochs
    config.save_step = max(1, args.epochs * 45)
    config.save_n_checkpoints = 1
    config.print_step = 10
    config.lr = args.lr
    config.optimizer_params = {}
    config.grad_accum_elements = args.grad_accum
    config.run_name = "lingopal_voice"
    # Skip the trainer's built-in eval synthesis (its 0.29 format is a list of
    # dicts, and in-trainer synthesis is slow/unstable); we verify the final
    # model separately by loading it in the sidecar and transcribing back.
    config.test_sentences = []

    dataset_config = BaseDatasetConfig(
        formatter="ljspeech",
        meta_file_train="metadata.csv",
        path=str(ds),
        language=args.language,
    )
    config.datasets = [dataset_config]
    train_samples, eval_samples = load_tts_samples(
        config,
        eval_split=True,
        eval_split_max_size=2,
        eval_split_size=0.1,
    )
    model = GPTTrainer.init_from_config(config)
    trainer = Trainer(
        TrainerArgs(
            restore_path=None,
            skip_train_epoch=False,
            start_with_eval=False,
            grad_accum_steps=args.grad_accum,
        ),
        config,
        output_path=str(out),
        model=model,
        train_samples=train_samples,
        eval_samples=eval_samples,
    )
    trainer.fit()

    # Collect the best checkpoint into out/model.pth + config.json + vocab.json
    best = None
    for p in sorted(out.rglob("best_model*.pth"), key=lambda x: x.stat().st_mtime, reverse=True):
        best = p
        break
    if best is None:
        for pat in ("checkpoint_*.pth", "model.pth"):
            for p in sorted(out.rglob(pat), key=lambda x: x.stat().st_mtime, reverse=True):
                # never pick the output file we are about to write
                if p.resolve() == (out / "model.pth").resolve():
                    continue
                best = p
                break
            if best is not None:
                break
    if best is None:
        raise SystemExit("training finished but no checkpoint was found")
    if best.resolve() != (out / "model.pth").resolve():
        tmp_out = out / "model.pth.tmp"
        shutil.copyfile(best, tmp_out)
        tmp_out.replace(out / "model.pth")
    shutil.copyfile(BASE_XTTS / "config.json", out / "config.json")
    shutil.copyfile(BASE_XTTS / "vocab.json", out / "vocab.json")
    for extra in ("dvae.pth", "mel_stats.pth", "speakers_xtts.pth"):
        if (BASE_XTTS / extra).exists() and not (out / extra).exists():
            shutil.copyfile(BASE_XTTS / extra, out / extra)
    # drop the temporary dataset wavs to save disk space
    shutil.rmtree(out / "dataset", ignore_errors=True)
    print(f"[train] done. model: {out / 'model.pth'}")


if __name__ == "__main__":
    main()
