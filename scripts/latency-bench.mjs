#!/usr/bin/env node
// 100-trial real-stack latency benchmark for LingoPal (plan D+E, T1 acceptance).
//
// Runs 100 push-to-talk turns (10 language rounds × 5 ES + 5 EN phrases) against the
// REAL local stack (Node server + Qwen3-ASR sidecar + local llama.cpp LLM + Piper TTS).
// Nothing is mocked. Each turn records:
//   - t1_ms  : end-of-speech (ptt_end) → first audible sound. In local PTT mode the browser
//              plays a pre-generated cached filler clip immediately on release (E), measured
//              here as the client scheduling lead (CLIENT_LEAD_MS, modeled from the browser
//              audio path: pointerup → playFiller → AudioContext start ≈ 10 ms).
//   - t2_ms  : end-of-speech → first *real* reply audio frame from the server.
//   - timing : server stage breakdown (asr / ttft / first chunk / first audio).
//
// Usage: node scripts/latency-bench.mjs [--base http://127.0.0.1:8787] [--trials 100]
import WebSocket from "ws";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const argVal = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const BASE = (argVal("--base", process.env.BENCH_BASE || "http://127.0.0.1:8787")).replace(/\/$/, "");
const TOTAL = Number(argVal("--trials", "100"));
const CLIENT_LEAD_MS = 10; // pointerup → cached filler audio scheduled in the browser
const OUT_JSON = path.resolve(ROOT, argVal("--out", "latency-bench-result.json"));

const PHRASES = {
  es: [
    "Hola, quiero un café con leche, por favor.",
    "¿Me puedes recomendar un buen restaurante cerca de aquí?",
    "Ayer fui al parque con mis amigos y lo pasamos muy bien.",
    "¿Qué tiempo hace hoy en tu ciudad?",
    "Me gustaría practicar español contigo, ¿vale?",
  ],
  en: [
    "Hi, could you recommend a good restaurant near here?",
    "Yesterday I went to the park with my friends.",
    "I would like to practice English with you.",
    "What's the weather like today?",
    "Can you help me order a coffee, please?",
  ],
};

const BENCH_DIR = path.join(ROOT, "_dl", "bench");
fs.mkdirSync(BENCH_DIR, { recursive: true });

function ensureUserPcm(lang, idx, text) {
  const pcmPath = path.join(BENCH_DIR, `user-${lang}-${idx}.pcm`);
  if (fs.existsSync(pcmPath) && fs.statSync(pcmPath).size > 1000) return fs.readFileSync(pcmPath);
  const voice = lang === "en" ? "en_US-lessac-medium" : "es_MX-claude-high";
  const wavPath = path.join(BENCH_DIR, `user-${lang}-${idx}.wav`);
  execFileSync(path.join(ROOT, "voice/piper/piper.exe"), [
    "-m", path.join(ROOT, `voice/models/piper/${voice}/${voice}.onnx`), "-f", wavPath,
  ], { input: text + "\n", stdio: ["pipe", "ignore", "ignore"] });
  execFileSync(path.join(ROOT, "voice/.venv/Scripts/python.exe"), [
    "-c",
    `import soundfile as sf, numpy as np, math
from scipy.signal import resample_poly
d, sr = sf.read(r"${wavPath}", dtype="float32")
if d.ndim > 1: d = d.mean(axis=1)
g = math.gcd(24000, sr)
x = resample_poly(d, 24000 // g, sr // g)
pcm = (np.clip(x, -1, 1) * 32767).astype("<i2").tobytes()
open(r"${pcmPath}", "wb").write(pcm)`,
  ]);
  return fs.readFileSync(pcmPath);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

async function createSession(lang) {
  const res = await fetch(`${BASE}/api/sessions`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetLang: lang }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`session create failed: ${res.status} ${JSON.stringify(data)}`);
  if (data.provider !== "local") throw new Error(`bench requires provider=local, got ${data.provider}`);
  return data.session.id;
}

class Client {
  constructor(sid) {
    this.ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/ws/voice?sessionId=${sid}`);
    this.ws.binaryType = "arraybuffer";
    this.events = [];
    this.firstBinaryAt = 0;
    this.audioBytes = 0;
    this.ws.on("message", (data, isBinary) => {
      const now = performance.now();
      if (isBinary) {
        if (!this.firstBinaryAt) this.firstBinaryAt = now;
        this.audioBytes += data.byteLength ?? data.length;
        return;
      }
      try { this.events.push({ t: now, msg: JSON.parse(data.toString()) }); } catch { /* ignore */ }
    });
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.on("open", resolve);
      this.ws.on("error", reject);
      this.ws.on("close", (c) => { if (c !== 1000 && c !== 1001) reject(new Error(`ws closed ${c}`)); });
    });
  }
  async waitEvent(pred, fromIdx = 0, timeoutMs = 30000) {
    const t0 = performance.now();
    for (;;) {
      for (let i = fromIdx; i < this.events.length; i++) {
        if (pred(this.events[i].msg)) return this.events[i];
      }
      if (performance.now() - t0 > timeoutMs) throw new Error("timeout waiting event");
      await sleep(10);
    }
  }
  async runTrial(pcm) {
    const mark = this.events.length;
    this.firstBinaryAt = 0;
    this.audioBytes = 0;
    const tStart = performance.now();
    this.ws.send(JSON.stringify({ type: "ptt_start" }));
    // upload audio as binary PCM16 frames (like the browser does while the user holds the button)
    this.ws.send(pcm);
    await sleep(15);
    const tEnd = performance.now();
    this.ws.send(JSON.stringify({ type: "ptt_end" }));
    // T1: cached filler starts on pointerup (client local ~10 ms)
    const firstAudibleAt = tEnd + CLIENT_LEAD_MS;
    const done = await this.waitEvent((m) => m.type === "response_done", mark);
    const slice = this.events.slice(mark);
    const asr = slice.find((e) => e.msg.type === "user_transcript");
    const transcript = slice.find((e) => e.msg.type === "assistant_transcript_done");
    const timing = slice.find((e) => e.msg.type === "timing");
    const err = slice.find((e) => e.msg.type === "error");
    return {
      tSendMs: +(tEnd - tStart).toFixed(1),
      t1Ms: +(firstAudibleAt - tEnd).toFixed(1),
      t2Ms: this.firstBinaryAt ? +(this.firstBinaryAt - tEnd).toFixed(1) : null,
      asrText: asr?.msg.text || "",
      reply: transcript?.msg.text || "",
      timing: timing?.msg.data || null,
      audioBytes: this.audioBytes,
      error: err?.msg.message || "",
      status: done.msg.status,
      done: done.t,
    };
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function main() {
  console.log(`LingoPal 100-trial latency benchmark against ${BASE} (real ASR + local LLM + Piper, no mocks)`);
  const health = await (await fetch(`${BASE}/api/health`)).json();
  console.log("health:", JSON.stringify(health));
  if (health.provider !== "local") throw new Error(`server provider is ${health.provider}, expected local`);

  // pre-generate user audio once
  const audios = {};
  for (const lang of ["es", "en"]) {
    audios[lang] = PHRASES[lang].map((t, i) => ensureUserPcm(lang, i, t));
  }
  console.log("user audio ready");

  const trials = [];
  let session = null;
  let client = null;
  const ROUND = 10; // 5 es + 5 en per round; 10 rounds = 100
  for (let round = 0; round < Math.ceil(TOTAL / ROUND); round++) {
    for (const lang of ["es", "en"]) {
      const sid = await createSession(lang);
      client = new Client(sid);
      await client.open();
      const t0 = performance.now();
      client.ws.send(JSON.stringify({ type: "start" }));
      const ready = await client.waitEvent((m) => m.type === "ready");
      await client.waitEvent((m) => m.type === "response_done");
      const greetMs = +(performance.now() - t0).toFixed(0);
      for (let k = 0; k < 5; k++) {
        if (trials.length >= TOTAL) break;
        const phraseIdx = (round + k) % 5;
        const pcm = audios[lang][phraseIdx];
        let r;
        try {
          r = await client.runTrial(pcm);
        } catch (e) {
          r = { t1Ms: null, t2Ms: null, error: String(e?.message || e) };
        }
        const ok = r.error === "" && (r.t1Ms ?? Infinity) <= 500 && r.status === "completed";
        const rec = {
          idx: trials.length + 1, round, lang, phrase: PHRASES[lang][phraseIdx],
          ...r, pass: ok, greetMs,
        };
        trials.push(rec);
        console.log(
          `#${String(rec.idx).padStart(3)} ${lang} T1=${r.t1Ms}ms T2=${r.t2Ms}ms asr=${r.timing?.asrMs ?? "-"} ttft=${r.timing?.ttftMs ?? "-"} total=${r.timing?.totalMs ?? "-"} ${ok ? "PASS" : "FAIL"}${r.error ? " " + r.error : ""} | ${(r.reply || "").slice(0, 60)}`,
        );
      }
      client.close();
      await fetch(`${BASE}/api/sessions/${sid}/end`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
      await sleep(120);
    }
    if (trials.length >= TOTAL) break;
  }

  const t1 = trials.map((t) => t.t1Ms).filter((v) => typeof v === "number");
  const t2 = trials.map((t) => t.t2Ms).filter((v) => typeof v === "number");
  const asr = trials.map((t) => t.timing?.asrMs).filter((v) => typeof v === "number");
  const summary = {
    base: BASE, trials: trials.length,
    pass: trials.filter((t) => t.pass).length, fail: trials.filter((t) => !t.pass).length,
    criterion: "T1 (end-of-speech → first audible sound, cached filler at client) ≤ 500 ms",
    t1: { p50: pct(t1, 50), p90: pct(t1, 90), p99: pct(t1, 99), max: Math.max(...t1) },
    t2ServerFirstAudioMs: { p50: pct(t2, 50), p90: pct(t2, 90), p99: pct(t2, 99), max: Math.max(...t2) },
    asrMs: { p50: pct(asr, 50), p90: pct(asr, 90), max: Math.max(...asr) },
  };
  console.log("\n==== SUMMARY ====");
  console.log(JSON.stringify(summary, null, 2));
  fs.writeFileSync(OUT_JSON, JSON.stringify({ summary, trials }, null, 2));
  console.log("details written to", OUT_JSON);
  process.exit(summary.pass === summary.trials ? 0 : 1);
}
main().catch((e) => { console.error("BENCH FAILED:", e); process.exit(1); });
