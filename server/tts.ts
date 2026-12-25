/**
 * Client for the local Python voice sidecar (voice/voice_server.py).
 * The sidecar wraps Qwen3-ASR (speech → text), Kokoro / Edge / XTTS (text → speech).
 * Everything is optional: if the sidecar is not running the app falls back to text mode.
 */

export interface SidecarAsrHealth {
  model: string;
  present: boolean;
  loaded: boolean;
  loading: boolean;
  error: string | null;
  device: string;
}
export interface SidecarTtsEngineHealth {
  present?: boolean;
  loaded?: boolean;
  available?: boolean;
  error?: string | null;
}
export interface SidecarHealth {
  ok: boolean;
  port?: number;
  asr: SidecarAsrHealth;
  tts: {
    kokoro: SidecarTtsEngineHealth;
    edge: SidecarTtsEngineHealth;
    xtts: SidecarTtsEngineHealth;
  };
}

export const SIDECAR_TIMEOUT_MS = 8000;
export const SIDECAR_TTS_TIMEOUT_MS = 30000;
export const SIDECAR_ASR_TIMEOUT_MS = 60000;

function base(url: string): string {
  return url.replace(/\/$/, "");
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function sidecarHealth(url: string, timeoutMs = 2500): Promise<SidecarHealth | null> {
  try {
    const res = await fetchWithTimeout(`${base(url)}/health`, { method: "GET" }, timeoutMs);
    if (!res.ok) return null;
    const data = (await res.json()) as SidecarHealth;
    if (!data || typeof data !== "object") return null;
    return data;
  } catch {
    return null;
  }
}

export interface SidecarTtsRequest {
  text: string;
  engine: string; // kokoro | edge | xtts
  voice?: string;
  lang: string; // es | en | zh
  speed?: number;
  refWav?: string; // XTTS clone reference audio path
  modelDir?: string; // XTTS fine-tuned model directory
}

/** Returns raw PCM s16le 24 kHz mono audio. */
export async function sidecarTts(url: string, req: SidecarTtsRequest): Promise<Buffer> {
  const res = await fetchWithTimeout(
    `${base(url)}/tts`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: req.text,
        engine: req.engine,
        voice: req.voice || "",
        lang: req.lang,
        speed: req.speed ?? 1.0,
        ref_wav: req.refWav || "",
        model_dir: req.modelDir || "",
      }),
    },
    SIDECAR_TTS_TIMEOUT_MS,
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`sidecar tts HTTP ${res.status}: ${txt.slice(0, 200)}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error("sidecar tts returned empty audio");
  return buf;
}

export interface SidecarAsrResult {
  text: string;
  language: string;
  ms?: number;
}

export async function sidecarAsr(url: string, wav: Buffer, lang: string): Promise<SidecarAsrResult> {
  const res = await fetchWithTimeout(
    `${base(url)}/asr?lang=${encodeURIComponent(lang)}`,
    {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: new Uint8Array(wav),
    },
    SIDECAR_ASR_TIMEOUT_MS,
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`sidecar asr HTTP ${res.status}: ${txt.slice(0, 200)}`);
  }
  const data = (await res.json()) as SidecarAsrResult;
  return { text: String(data?.text || "").trim(), language: String(data?.language || ""), ms: data?.ms };
}

export async function sidecarVoices(url: string): Promise<unknown> {
  try {
    const res = await fetchWithTimeout(`${base(url)}/voices`, { method: "GET" }, 4000);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function sidecarTrain(
  url: string,
  req: { profile_id: string; corpus_dir: string; out_dir: string; epochs?: number },
): Promise<unknown> {
  const res = await fetchWithTimeout(
    `${base(url)}/train`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    },
    10000,
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`sidecar train HTTP ${res.status}: ${txt.slice(0, 200)}`);
  }
  return await res.json();
}

export async function sidecarTrainStatus(url: string, profileId: string): Promise<any | null> {
  try {
    const res = await fetchWithTimeout(
      `${base(url)}/train/status?id=${encodeURIComponent(profileId)}`,
      { method: "GET" },
      4000,
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Wrap raw PCM s16le mono audio in a minimal WAV container. */
export function pcmToWav(pcm: Buffer, sampleRate = 24000): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Decode browser PCM16 base64 (24 kHz mono) into a Float32Array in [-1, 1]. */
export function b64PcmToFloat(b64: string): Float32Array {
  const buf = Buffer.from(b64, "base64");
  const n = Math.floor(buf.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

export function floatToPcm16(samples: Float32Array): Buffer {
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return buf;
}
