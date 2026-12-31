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
  pid?: number;
  asr_ready?: boolean;
  tts_ready?: string[];
  ready?: boolean;
  warming?: boolean;
  models_loaded?: string[];
  asr: SidecarAsrHealth;
  tts: {
    piper?: SidecarTtsEngineHealth;
    kokoro: SidecarTtsEngineHealth;
    edge: SidecarTtsEngineHealth;
    xtts: SidecarTtsEngineHealth;
  };
}

/**
 * True once the sidecar process is reachable AND the voice-chat models are loaded
 * (Qwen3-ASR + at least one TTS engine). "ok" alone only means the HTTP server is up,
 * which happens seconds before the models finish warming.
 */
export function sidecarReady(h: SidecarHealth | null | undefined): boolean {
  if (!h?.ok) return false;
  if (typeof h.ready === "boolean") return h.ready;
  return Boolean(h.asr_ready && (h.tts_ready?.length ?? 0) > 0);
}

export const SIDECAR_TTS_TIMEOUT_MS = 60000;
export const SIDECAR_ASR_TIMEOUT_MS = 90000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;

function base(url: string): string {
  return url.replace(/\/$/, "");
}

/**
 * Fetch + read the response body under a single deadline, with a hard size cap.
 * (The plain fetch timeout only covers the response headers.)
 */
async function fetchBody(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ status: number; ok: boolean; body: Buffer }> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const onExtAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener("abort", onExtAbort, { once: true });
  }
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.body) {
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, ok: res.ok, body: buf };
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        throw new Error(`sidecar response too large (>${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
    return { status: res.status, ok: res.ok, body: Buffer.concat(chunks) };
  } catch (err) {
    if (timedOut) throw new Error(`sidecar timeout after ${timeoutMs}ms`);
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onExtAbort);
  }
}

export async function sidecarHealth(url: string, timeoutMs = 4000): Promise<SidecarHealth | null> {
  try {
    const r = await fetchBody(`${base(url)}/health`, { method: "GET" }, timeoutMs, MAX_JSON_BYTES);
    if (!r.ok) return null;
    const data = JSON.parse(r.body.toString("utf-8")) as SidecarHealth;
    if (!data || typeof data !== "object") return null;
    return data;
  } catch {
    return null;
  }
}

export interface SidecarTtsRequest {
  text: string;
  engine: string; // piper | kokoro | edge | xtts
  voice?: string;
  lang: string; // es | en | zh
  speed?: number;
  refWav?: string; // XTTS clone reference audio path
  modelDir?: string; // XTTS fine-tuned model directory
}

/** Returns raw PCM s16le 24 kHz mono audio. */
export async function sidecarTts(url: string, req: SidecarTtsRequest, signal?: AbortSignal): Promise<Buffer> {
  const r = await fetchBody(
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
    MAX_AUDIO_BYTES,
    signal,
  );
  if (!r.ok) {
    throw new Error(`sidecar tts HTTP ${r.status}: ${r.body.toString("utf-8").slice(0, 200)}`);
  }
  if (!r.body.length) throw new Error("sidecar tts returned empty audio");
  return r.body;
}

/** Streams raw PCM s16le 24 kHz mono chunks from the sidecar's streaming /tts endpoint. */
export async function sidecarTtsStream(
  url: string,
  req: SidecarTtsRequest,
  onChunk: (pcm: Buffer) => void,
  signal?: AbortSignal,
): Promise<void> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("sidecar tts stream timeout")), SIDECAR_TTS_TIMEOUT_MS);
  const onAbort = () => ctrl.abort(new Error("aborted"));
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      throw new Error("aborted");
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  let total = 0;
  try {
    const res = await fetch(`${base(url)}/tts`, {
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
        stream: true,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`sidecar tts HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const reader = (res.body as any)?.getReader?.();
    if (!reader) throw new Error("sidecar tts stream empty body");
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.length) {
        total += value.length;
        onChunk(Buffer.from(value));
      }
    }
    if (!total) throw new Error("sidecar tts stream returned empty audio");
  } catch (err) {
    if (signal?.aborted) throw new Error("aborted");
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export interface SidecarAsrResult {
  text: string;
  language: string;
  ms?: number;
}

export async function sidecarAsr(url: string, wav: Buffer, lang: string): Promise<SidecarAsrResult> {
  const r = await fetchBody(
    `${base(url)}/asr?lang=${encodeURIComponent(lang)}`,
    {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: new Uint8Array(wav),
    },
    SIDECAR_ASR_TIMEOUT_MS,
    MAX_JSON_BYTES,
  );
  if (!r.ok) {
    throw new Error(`sidecar asr HTTP ${r.status}: ${r.body.toString("utf-8").slice(0, 200)}`);
  }
  const data = JSON.parse(r.body.toString("utf-8")) as SidecarAsrResult;
  return {
    text: String(data?.text || "").trim(),
    language: String(data?.language || ""),
    ms: data?.ms,
  };
}

/**
 * Transcribe raw PCM s16le mono audio directly through the sidecar's native audio
 * endpoint (/asr_pcm). No WAV/container header is added: Qwen3-ASR consumes the
 * waveform itself.
 */
export async function sidecarAsrPcm(
  url: string,
  pcm: Buffer,
  lang: string,
  sampleRate = 24000,
): Promise<SidecarAsrResult> {
  const r = await fetchBody(
    `${base(url)}/asr_pcm?lang=${encodeURIComponent(lang)}&sr=${encodeURIComponent(String(sampleRate))}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(pcm),
    },
    SIDECAR_ASR_TIMEOUT_MS,
    MAX_JSON_BYTES,
  );
  if (!r.ok) {
    throw new Error(`sidecar asr HTTP ${r.status}: ${r.body.toString("utf-8").slice(0, 200)}`);
  }
  const data = JSON.parse(r.body.toString("utf-8")) as SidecarAsrResult;
  return {
    text: String(data?.text || "").trim(),
    language: String(data?.language || ""),
    ms: data?.ms,
  };
}

/** Max size for document audio uploads to the sidecar (/asr_file). */
export const MAX_ASR_FILE_BYTES = 25 * 1024 * 1024;

/**
 * Transcribe a raw audio file (wav/mp3/m4a/ogg/flac) via the sidecar's /asr_file endpoint.
 * Body is the raw file bytes; response is JSON { text, language }.
 */
export async function sidecarAsrFile(
  url: string,
  audio: Buffer,
  filename: string,
  mime: string,
  lang?: string,
): Promise<SidecarAsrResult> {
  if (audio.length > MAX_ASR_FILE_BYTES) {
    throw new Error("音频文件过大（最大 25MB）");
  }
  const qs = lang ? `?lang=${encodeURIComponent(lang)}` : "";
  const rawMime = (mime || "").split(";")[0].trim().toLowerCase();
  const contentType = !rawMime || rawMime === "text/plain" || rawMime.startsWith("text/") ? "application/octet-stream" : mime;
  // Longer audio files get up to 180s; otherwise use the existing ASR timeout.
  const timeoutMs = audio.length > 4 * 1024 * 1024 ? 180_000 : SIDECAR_ASR_TIMEOUT_MS;
  const r = await fetchBody(
    `${base(url)}/asr_file${qs}`,
    {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: new Uint8Array(audio),
    },
    timeoutMs,
    MAX_JSON_BYTES,
  );
  if (!r.ok) {
    let detail = "";
    const bodyText = r.body.toString("utf-8");
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && typeof parsed.error === "string") detail = parsed.error;
    } catch {
      /* not JSON */
    }
    if (!detail) detail = bodyText.slice(0, 200);
    throw new Error(`音频转写服务返回 HTTP ${r.status}：${detail || "未知错误"}`);
  }
  let data: any;
  try {
    data = JSON.parse(r.body.toString("utf-8"));
  } catch {
    throw new Error("音频转写服务返回了无效的 JSON");
  }
  if (!data || typeof data.text !== "string") {
    throw new Error("音频转写服务返回结果缺少 text 字段");
  }
  return {
    text: data.text.trim(),
    language: typeof data.language === "string" ? data.language : "",
    ms: typeof data.ms === "number" ? data.ms : undefined,
  };
}

export async function sidecarVoices(url: string): Promise<unknown> {
  try {
    const r = await fetchBody(`${base(url)}/voices`, { method: "GET" }, 4000, MAX_JSON_BYTES);
    if (!r.ok) return null;
    return JSON.parse(r.body.toString("utf-8"));
  } catch {
    return null;
  }
}

export async function sidecarTrain(
  url: string,
  req: { profile_id: string; corpus_dir: string; out_dir: string; epochs?: number },
): Promise<unknown> {
  const r = await fetchBody(
    `${base(url)}/train`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    },
    10000,
    MAX_JSON_BYTES,
  );
  if (!r.ok) {
    throw new Error(`sidecar train HTTP ${r.status}: ${r.body.toString("utf-8").slice(0, 200)}`);
  }
  return JSON.parse(r.body.toString("utf-8"));
}

export async function sidecarTrainStatus(url: string, profileId: string): Promise<any | null> {
  try {
    const r = await fetchBody(
      `${base(url)}/train/status?id=${encodeURIComponent(profileId)}`,
      { method: "GET" },
      4000,
      MAX_JSON_BYTES,
    );
    if (!r.ok) return null;
    return JSON.parse(r.body.toString("utf-8"));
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
