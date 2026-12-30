import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "..");

/** Minimal .env loader (no dependency). Values already present in process.env win. */
function loadDotEnv(): void {
  const file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

loadDotEnv();

export type VoiceProviderName = "openai" | "local" | "text" | "mock";

export interface AppConfig {
  port: number;
  host: string;
  openaiApiKey: string;
  realtimeApiKey: string;
  openaiBaseUrl: string;
  realtimeUrl: string;
  realtimeModel: string;
  transcribeModel: string;
  transcribeLanguages: string[];
  coachModel: string;
  assessModel: string;
  extractModel: string;
  /** Default conversation model for local/text providers when settings.llmModel is empty. */
  llmModel: string;
  voice: string;
  speed: number;
  providerPreference: string;
  /** Local Python voice sidecar (Qwen3-ASR + Kokoro/Edge/XTTS). */
  voiceSidecarUrl: string;
  ttsEngine: string;
  ttsVoice: string;
  /** Minimum log level: debug | info | warn | error (env LOG_LEVEL). */
  logLevel: string;
  /** Embedding model for semantic KP retrieval (env EMBED_MODEL, "" = disabled). */
  embedModel: string;
  /** Auto-start the local voice sidecar (env VOICE_AUTOSTART). */
  sidecarAutostart: boolean;
  /** Local llama.cpp server (OpenAI /responses compatible) for ultra-low-latency dialogue. */
  localLlmUrl: string;
  localLlmModel: string;
  localLlmAutostart: boolean;
  localLlmExe: string;
  localLlmGguf: string;
  localLlmCtx: number;
}

/** Document ingestion limits. */
export const DOC_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxChars: 300_000,
  maxKps: 400,
  chunkChars: 3000,
  chunkOverlap: 200,
};

export function loadConfig(): AppConfig {
  const key = (process.env.OPENAI_API_KEY || "").trim();
  const baseUrl = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  // OpenCode Go is a text-only gateway: its key cannot open an OpenAI Realtime session,
  // so only an explicit REALTIME_API_KEY enables real voice there.
  const realtimeKey = (process.env.REALTIME_API_KEY || (isOpenCodeGo(baseUrl) ? "" : key)).trim();
  return {
    port: Number(process.env.PORT || 8787),
    host: "127.0.0.1",
    openaiApiKey: key,
    realtimeApiKey: realtimeKey,
    openaiBaseUrl: baseUrl,
    realtimeUrl: (process.env.OPENAI_REALTIME_URL || "wss://api.openai.com/v1/realtime").replace(/\/$/, ""),
    realtimeModel: process.env.REALTIME_MODEL || "gpt-realtime-2.1-mini",
    transcribeModel: process.env.TRANSCRIBE_MODEL || "gpt-transcribe",
    transcribeLanguages: (process.env.TRANSCRIBE_LANGUAGES ?? "en,es,zh")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    coachModel: process.env.COACH_MODEL || "gpt-4o-mini",
    assessModel: process.env.ASSESS_MODEL || "gpt-5.4-mini",
    extractModel: process.env.EXTRACT_MODEL || "gpt-5.4-mini",
    llmModel: process.env.LLM_MODEL || "deepseek-v4.1-flash-fast",
    voice: process.env.VOICE || "marin",
    speed: Number(process.env.VOICE_SPEED || 1.0),
    providerPreference: (process.env.VOICE_PROVIDER || "auto").toLowerCase(),
    voiceSidecarUrl: (process.env.VOICE_SIDECAR_URL || "http://127.0.0.1:8178").replace(/\/$/, ""),
    ttsEngine: (process.env.TTS_ENGINE || "piper").toLowerCase(),
    ttsVoice: process.env.TTS_VOICE || "",
    logLevel: (process.env.LOG_LEVEL || "info").trim().toLowerCase() || "info",
    embedModel: (process.env.EMBED_MODEL || "").trim(),
    sidecarAutostart: !["0", "false"].includes((process.env.VOICE_AUTOSTART ?? "true").trim().toLowerCase()),
    localLlmUrl: (process.env.LOCAL_LLM_URL || "http://127.0.0.1:8081/v1").replace(/\/$/, ""),
    localLlmModel: (process.env.LOCAL_LLM_MODEL || "qwen3-local").trim(),
    localLlmAutostart: !["0", "false"].includes((process.env.LOCAL_LLM_AUTOSTART ?? "true").trim().toLowerCase()),
    localLlmExe: path.resolve(ROOT, process.env.LOCAL_LLM_EXE || "voice/llama/llama-server.exe"),
    localLlmGguf: path.resolve(ROOT, process.env.LOCAL_LLM_GGUF || "voice/models/llm/Qwen3-4B-Instruct-2507-Q4_K_M.gguf"),
    localLlmCtx: Number(process.env.LOCAL_LLM_CTX || 4096) || 4096,
  };
}

export function resolveProvider(cfg: AppConfig): VoiceProviderName {
  const pref = cfg.providerPreference;
  if (pref === "mock") return "mock";
  if (pref === "openai") return cfg.realtimeApiKey ? "openai" : cfg.openaiApiKey ? "local" : "mock";
  if (pref === "text") return cfg.openaiApiKey ? "text" : "mock";
  if (pref === "local") return "local";
  // auto: prefer OpenAI Realtime when a realtime key exists, else the local voice pipeline
  // (works fully offline with the local llama.cpp dialogue model), else mock.
  if (cfg.realtimeApiKey) return "openai";
  if (cfg.openaiApiKey) return "local";
  return localLlmFilesPresent(cfg) ? "local" : "mock";
}

/** True when the local llama.cpp dialogue model files exist on disk. */
export function localLlmFilesPresent(cfg: Pick<AppConfig, "localLlmExe" | "localLlmGguf">): boolean {
  return fs.existsSync(cfg.localLlmExe) && fs.existsSync(cfg.localLlmGguf);
}

/** True when the text-layer base URL is the OpenCode Go gateway (needs its session header). */
export function isOpenCodeGo(baseUrl: string): boolean {
  return /opencode\.ai\/inference\/go/i.test(baseUrl);
}

let textSessionId = `lingopal-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Headers for text-layer requests (coach / assess / extract / placement).
 * OpenCode Go asks clients to identify themselves and send a stable x-opencode-session.
 */
export function textHeaders(
  cfg: Pick<AppConfig, "openaiApiKey" | "openaiBaseUrl">,
  contentType = "application/json",
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.openaiApiKey}`,
    "Content-Type": contentType,
    "User-Agent": "LingoPal/0.4 (local language tutor)",
  };
  if (isOpenCodeGo(cfg.openaiBaseUrl)) headers["x-opencode-session"] = textSessionId;
  return headers;
}

/** Per-1M-token prices (USD) on the OpenAI standard tier. Update if prices change. */
export interface ModelPrice {
  audioIn: number;
  audioOut: number;
  cachedAudioIn: number;
  textIn: number;
  textOut: number;
}

export const REALTIME_PRICES: Record<string, ModelPrice> = {
  "gpt-realtime-2.1": { audioIn: 32, audioOut: 64, cachedAudioIn: 0.4, textIn: 4, textOut: 24 },
  "gpt-realtime-2.1-mini": { audioIn: 10, audioOut: 20, cachedAudioIn: 0.3, textIn: 0.6, textOut: 2.4 },
  "gpt-realtime-2": { audioIn: 32, audioOut: 64, cachedAudioIn: 0.4, textIn: 4, textOut: 24 },
  "gpt-realtime-mini": { audioIn: 10, audioOut: 20, cachedAudioIn: 0.3, textIn: 0.6, textOut: 2.4 },
};

export function realtimePrice(model: string): ModelPrice {
  return REALTIME_PRICES[model] || REALTIME_PRICES["gpt-realtime-2.1-mini"];
}

export const TRANSCRIBE_USD_PER_MIN = 0.0045; // gpt-transcribe

export const COACH_PRICES: Record<string, { in: number; out: number }> = {
  "gpt-4o-mini": { in: 0.15, out: 0.6 },
  "gpt-5.4-mini": { in: 0.75, out: 4.5 },
  "gpt-4.1-mini": { in: 0.4, out: 1.6 },
  "gpt-5.6-luna": { in: 0.2, out: 1.2 },
  "gpt-5.4-nano": { in: 0.2, out: 1.25 },
};

export function coachPrice(model: string): { in: number; out: number } {
  return COACH_PRICES[model] || { in: 0.15, out: 0.6 };
}

export function estimateRealtimeCost(
  model: string,
  usage: {
    input_tokens?: number;
    output_tokens?: number;
    input_token_details?: Record<string, unknown>;
    output_token_details?: Record<string, unknown>;
  } | null | undefined,
): number {
  if (!usage) return 0;
  const p = realtimePrice(model);
  const inDet = (usage.input_token_details || {}) as Record<string, any>;
  const outDet = (usage.output_token_details || {}) as Record<string, any>;
  const totalIn = usage.input_tokens || 0;
  const totalOut = usage.output_tokens || 0;
  const audioIn = Number(inDet.audio_tokens) || 0;
  // cached_tokens is the combined (text + audio) cached total; prefer the audio breakdown when present.
  const cachedDetails = (inDet.cached_tokens_details || {}) as Record<string, any>;
  const cachedAudio = Math.min(
    audioIn,
    Number(cachedDetails.audio_tokens ?? inDet.cached_tokens) || 0,
  );
  const textIn = Number(inDet.text_tokens) || Math.max(0, totalIn - audioIn);
  const audioOut = Number(outDet.audio_tokens) || 0;
  const textOut = Number(outDet.text_tokens) || Math.max(0, totalOut - audioOut);
  const uncachedAudioIn = Math.max(0, audioIn - cachedAudio);
  const usd =
    (uncachedAudioIn * p.audioIn +
      cachedAudio * p.cachedAudioIn +
      textIn * p.textIn +
      audioOut * p.audioOut +
      textOut * p.textOut) /
    1_000_000;
  return usd;
}

export function estimateTranscribeCost(audioMs: number): number {
  return (audioMs / 60000) * TRANSCRIBE_USD_PER_MIN;
}
