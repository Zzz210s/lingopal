import { coachPrice, textHeaders } from "../config.ts";
import { b64PcmToFloat, floatToPcm16, sidecarAsrPcm, sidecarTts, sidecarTtsStream } from "../tts.ts";
import type { AdapterEvent, AdapterOptions, VoiceAdapter } from "./types.ts";
import type { LangCode } from "../prompt.ts";

/**
 * Local voice adapter (方案 A):
 *   mic PCM (24 kHz, from browser) → server-side VAD → Qwen3-ASR sidecar → text LLM (OpenCode Go / OpenAI)
 *   → streamed reply text → sentence-split → Kokoro / Edge / XTTS sidecar → PCM audio back to browser.
 *
 * The dialogue model can be ANY text model reachable through the OpenAI-compatible /responses API,
 * so every OpenCode Go model's output can be spoken. Same event contract as the Realtime adapter.
 */
export interface LocalVoiceOptions extends AdapterOptions {
  apiKey: string;
  baseUrl: string;
  chatModel: string;
  chatLocal?: boolean;
  sidecarUrl: string;
  ttsEngine: string; // kokoro | edge | xtts
  ttsVoice: string; // "" = engine default
  langCode: LangCode; // en | es | fr | ja
  variant: string; // es-ES | es-MX | en-US | en-GB ...
  refWav?: string; // XTTS clone reference audio
  modelDir?: string; // XTTS fine-tuned model directory
  vadSilenceMs?: number; // ms of silence that ends the learner's utterance (default 350)
  ttsMode?: "whole" | "stream"; // whole (default): synthesize the full reply once (smooth); stream: sentence streaming
  bargeIn?: boolean; // true = strict automatic barge-in; false (default) = half-duplex while AI speaks
  /** Push-to-talk mode (按住说话): no automatic VAD endpoint, the client sends ptt_start/ptt_end. */
  ptt?: boolean;
}

interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

const SR = 24000;
const FRAME = 480; // 20 ms
const PREROLL_FRAMES = 15; // 300 ms before speech onset
const DEFAULT_SILENCE_MS = 350; // silence that ends the utterance (was 640 ms)
const MIN_SPEECH_FRAMES = 8; // ignore blips shorter than 160 ms
const MAX_UTTERANCE_FRAMES = 1000; // 20 s hard cap

const ABBREV = new Set([
  "sr", "sra", "srta", "dr", "dra", "mr", "mrs", "ms", "st", "vs", "etc", "ej", "p.ej", "ud", "uds", "av", "avda", "núm", "num",
]);

function cleanForTts(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>~]/g, "")
    .replace(/\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Split off complete sentences from the buffer; returns [sentences, remainder]. */
function takeSentences(buf: string): [string[], string] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < buf.length; i++) {
    const ch = buf[i];
    if (ch === "\n") {
      const s = buf.slice(start, i).trim();
      if (s) out.push(s);
      start = i + 1;
      continue;
    }
    if (".!?…。！？".includes(ch)) {
      let j = i;
      while (j + 1 < buf.length && ".!?…。！？".includes(buf[j + 1])) j++;
      const next = buf[j + 1];
      if (next !== undefined && !/\s|["'”’)\]]/.test(next)) continue; // e.g. 3.5 or ellipsis mid-token
      if (ch === ".") {
        const word = (buf.slice(start, i).match(/([\p{L}.]+)$/u)?.[1] || "").toLowerCase().replace(/\./g, "");
        if (ABBREV.has(word)) continue;
      }
      let end = j + 1;
      while (end < buf.length && /["'”’)\]]/.test(buf[end])) end++;
      const s = buf.slice(start, end).trim();
      if (s) out.push(s);
      start = end;
      i = end - 1;
    }
  }
  return [out, buf.slice(start)];
}

function wordCount(s: string): number {
  return (s.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu) || []).length;
}

/**
 * First-piece splitter for low-latency TTS: as soon as a usable first piece is streamed,
 * return it instead of waiting for a full sentence (A+B latency optimisation).
 * Priority: complete sentence → clause punctuation with ≥4 words → 7-word boundary → 80 chars.
 */
export function takeFirstChunk(buf: string): [string | null, string] {
  const [sents, rest] = takeSentences(buf);
  if (sents.length) {
    const tail = sents.length > 1 ? sents.slice(1).join(" ") + (rest ? " " + rest : "") : rest;
    return [sents[0], tail];
  }
  for (let i = 0; i < buf.length; i++) {
    const ch = buf[i];
    const isClause = ",;:،；：".includes(ch) || ((ch === "—" || ch === "–") && buf[i + 1] !== ch);
    if (!isClause) continue;
    if (wordCount(buf.slice(0, i)) >= 4) {
      return [buf.slice(0, i + 1).trim(), buf.slice(i + 1)];
    }
  }
  const words = [...buf.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)];
  if (words.length >= 8) {
    const w = words[6];
    let end = (w.index ?? 0) + w[0].length;
    while (end < buf.length && ".,!?;:،；：”’\")]".includes(buf[end])) end++;
    return [buf.slice(0, end).trim(), buf.slice(end)];
  }
  if (buf.length > 80) {
    const sp = buf.lastIndexOf(" ", 80);
    if (sp > 10) return [buf.slice(0, sp).trim(), buf.slice(sp + 1)];
  }
  return [null, buf];
}

export class LocalVoiceAdapter implements VoiceAdapter {
  readonly name = "local-voice";
  private opts: LocalVoiceOptions;
  private history: ChatTurn[] = [];
  private instructions: string;
  private closed = false;
  private seq = 0;

  // current generation
  private abort: AbortController | null = null;
  private current: { responseId: string; itemId: string; text: string; status: string } | null = null;
  private ttsQueue: { text: string; responseId: string; itemId: string; epoch: number }[] = [];
  private ttsRunning = false;
  private ttsEpoch = 0;
  private ttsAbort: AbortController | null = null;
  private playbackEndsAt = 0; // estimated end (ms epoch) of the audio already sent to the client
  // latency timing (A+B): times are ms since the learner finished speaking
  private speechEndAt = 0;
  private turnAsrMs: number | undefined;
  private turnTtftMs: number | undefined;
  private turnFirstChunkMs: number | undefined;
  private timingEmittedFor = "";
  // residual samples for partial frames + audio captured while ASR is busy
  private frameCarry: Float32Array | null = null;
  private pendingAudio: Float32Array[] = [];
  private pendingSamples = 0;

  // VAD state
  private speaking = false;
  private speechItemId = "";
  private speechFrames: Float32Array[] = [];
  private preRoll: Float32Array[] = [];
  private silenceCount = 0;
  private speechFrameCount = 0;
  private noiseFloor = 0.004;
  private loudFrames = 0;
  private transcribing = false;
  private speechStartedAt = 0;
  // push-to-talk state
  private ptt: boolean;
  private pttHeld = false;
  private pttTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: LocalVoiceOptions) {
    this.opts = opts;
    this.ptt = opts.ptt === true;
    this.instructions = opts.instructions;
  }

  private clearPttTimer(): void {
    if (this.pttTimer) clearTimeout(this.pttTimer);
    this.pttTimer = null;
  }

  /** Push-to-talk: user pressed and started speaking. */
  pttStart(): void {
    if (this.closed) return;
    if (this.transcribing) return;
    if (this.pttHeld) return;
    // barge-in: stop any audio/generation that is still in flight
    if (this.ttsRunning || this.ttsQueue.length || this.current || this.speaking) this.abortCurrent("barge-in");
    this.clearPttTimer();
    this.pttHeld = true;
    this.speaking = true;
    this.speechItemId = `litem_${Date.now().toString(36)}_${++this.seq}`;
    this.speechFrames = [];
    this.speechFrameCount = 0;
    this.silenceCount = 0;
    this.loudFrames = 0;
    this.preRoll = [];
    this.speechStartedAt = Date.now();
    this.opts.onEvent({ type: "speech_started", itemId: this.speechItemId });
    this.pttTimer = setTimeout(() => {
      if (this.pttHeld) this.pttEnd();
    }, 30000);
  }

  /** Push-to-talk: user released the button → finish the utterance immediately (0 ms endpoint wait). */
  pttEnd(): void {
    this.clearPttTimer();
    if (!this.pttHeld) return;
    this.pttHeld = false;
    if (!this.speaking) return;
    if (this.transcribing) return;
    if (this.speechFrameCount < MIN_SPEECH_FRAMES) {
      const itemId = this.speechItemId;
      this.speaking = false;
      this.speechFrames = [];
      this.speechFrameCount = 0;
      this.opts.onEvent({ type: "speech_stopped", itemId });
      this.opts.onEvent({ type: "transcript_failed", itemId, message: "说话时间太短" });
      return;
    }
    this.endUtterance();
  }

  connect(): void {
    this.opts.onEvent({
      type: "notice",
      message: this.ptt
        ? `本地语音模式：按住说话（松开立刻识别）· Qwen3-ASR + ${this.opts.ttsEngine} 语音合成 · 对话由 ${this.opts.chatModel} 生成。`
        : `本地语音模式：Qwen3-ASR 识别 + ${this.opts.ttsEngine} 语音合成；对话由 ${this.opts.chatModel} 生成。`,
    });
    this.opts.onEvent({
      type: "ready",
      model: this.opts.chatModel,
      voice: this.opts.ttsVoice || this.opts.ttsEngine,
      mock: false,
    });
  }

  begin(): void {
    this.speechEndAt = Date.now();
    this.turnAsrMs = undefined;
    this.turnTtftMs = undefined;
    this.turnFirstChunkMs = undefined;
    void this.generate(
      "请用目标语言向学习者自然打招呼（1 句，简短，符合场景与等级），然后开始对话。只输出这一句话。",
    );
  }

  sendAudio(b64: string): void {
    if (this.closed) return;
    let samples: Float32Array;
    try {
      samples = b64PcmToFloat(b64);
    } catch {
      return;
    }
    if (!samples.length) return;
    let buf = samples;
    if (this.frameCarry && this.frameCarry.length) {
      const merged = new Float32Array(this.frameCarry.length + samples.length);
      merged.set(this.frameCarry, 0);
      merged.set(samples, this.frameCarry.length);
      buf = merged;
      this.frameCarry = null;
    }
    const full = buf.length - (buf.length % FRAME);
    if (full < buf.length) this.frameCarry = buf.slice(full).slice();
    if (full === 0) return;
    const chunk = buf.subarray(0, full).slice();
    if (this.transcribing) {
      // buffer up to ~20 s of audio while ASR is running
      if (this.pendingSamples < SR * 20) {
        this.pendingAudio.push(chunk);
        this.pendingSamples += chunk.length;
      }
      return;
    }
    this.feedSamples(chunk);
  }

  private feedSamples(chunk: Float32Array): void {
    if (this.ptt) {
      for (let off = 0; off < chunk.length; off += FRAME) {
        const frame = chunk.subarray(off, Math.min(chunk.length, off + FRAME));
        if (frame.length < FRAME) break;
        if (this.pttHeld && this.speaking) {
          this.speechFrames.push(frame.slice());
          this.speechFrameCount += 1;
          if (this.speechFrameCount >= MAX_UTTERANCE_FRAMES) {
            this.clearPttTimer();
            this.pttHeld = false;
            this.endUtterance();
            break;
          }
        } else if (!this.speaking) {
          this.preRoll.push(frame.slice());
          if (this.preRoll.length > PREROLL_FRAMES) this.preRoll.shift();
        }
      }
      return;
    }
    const ttsBusy = this.ttsRunning || this.ttsQueue.length > 0;
    for (let off = 0; off < chunk.length; off += FRAME) {
      const frame = chunk.subarray(off, Math.min(chunk.length, off + FRAME));
      if (frame.length < FRAME) break;
      // include the playback tail (already-sent PCM still sounding on the client) as "assistant speaking"
      const assistantSpeaking = ttsBusy || Date.now() < this.playbackEndsAt + 150;
      this.processFrame(frame, assistantSpeaking);
    }
  }

  private frameRms(frame: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    return Math.sqrt(sum / frame.length);
  }

  private processFrame(frame: Float32Array, assistantSpeaking: boolean): void {
    if (assistantSpeaking && this.opts.bargeIn !== true && !this.speaking) {
      // 半双工（默认，bargeIn=off）：AI 正在说话/播放时忽略麦克风起讲判定，只保留预卷。
      // 避免扬声器回声/噪声被误判为“抢话”而反复打断、截断 AI 语音（卡顿感的主因之一）。
      this.loudFrames = 0;
      this.preRoll.push(frame.slice());
      if (this.preRoll.length > PREROLL_FRAMES) this.preRoll.shift();
      return;
    }
    const rms = this.frameRms(frame);
    if (!this.speaking) {
      // adaptive noise floor (slow EMA), clamped
      this.noiseFloor = Math.max(0.0015, Math.min(0.03, this.noiseFloor * 0.985 + rms * 0.015));
      const threshold = assistantSpeaking
        ? Math.max(0.05, this.noiseFloor * 4)
        : Math.max(0.012, this.noiseFloor * 2.8);
      if (rms > threshold) this.loudFrames += 1;
      else this.loudFrames = 0;
      const need = assistantSpeaking ? 6 : 2;
      if (this.loudFrames >= need) {
        // barge-in: stop the assistant before starting the new utterance
        if (assistantSpeaking) this.abortCurrent("barge-in");
        this.speaking = true;
        this.speechItemId = `litem_${Date.now().toString(36)}_${++this.seq}`;
        this.speechFrames = [...this.preRoll];
        this.speechFrames.push(frame.slice());
        this.preRoll = [];
        this.silenceCount = 0;
        this.speechFrameCount = 1;
        this.loudFrames = 0;
        this.speechStartedAt = Date.now();
        this.opts.onEvent({ type: "speech_started", itemId: this.speechItemId });
      } else {
        this.preRoll.push(frame.slice());
        if (this.preRoll.length > PREROLL_FRAMES) this.preRoll.shift();
      }
      return;
    }

    // currently in speech
    this.speechFrames.push(frame.slice());
    this.speechFrameCount += 1;
    const endThreshold = Math.max(0.008, this.noiseFloor * 2.2);
    if (rms < endThreshold) this.silenceCount += 1;
    else this.silenceCount = 0;
    const silenceMs = Number.isFinite(this.opts.vadSilenceMs) ? this.opts.vadSilenceMs! : DEFAULT_SILENCE_MS;
    const silenceFrames = Math.max(3, Math.round(silenceMs / 20));
    if (this.silenceCount >= silenceFrames || this.speechFrameCount >= MAX_UTTERANCE_FRAMES) {
      this.endUtterance();
    }
  }

  forceEndUtterance(): void {
    if (!this.closed && this.speaking) this.endUtterance();
  }

  private endUtterance(): void {
    const itemId = this.speechItemId;
    const frames = this.speechFrames;
    const speechFrames = this.speechFrameCount;
    // approximate the moment the learner actually stopped talking (end of last voiced frame)
    this.speechEndAt = Date.now() - this.silenceCount * 20;
    this.turnAsrMs = undefined;
    this.turnTtftMs = undefined;
    this.turnFirstChunkMs = undefined;
    this.speaking = false;
    this.speechFrames = [];
    this.speechItemId = "";
    this.silenceCount = 0;
    this.speechFrameCount = 0;
    this.loudFrames = 0;
    this.preRoll = [];
    this.opts.onEvent({ type: "speech_stopped", itemId });
    if (speechFrames < MIN_SPEECH_FRAMES || !frames.length) {
      if (this.ptt) this.opts.onEvent({ type: "transcript_failed", itemId, message: "说话时间太短" });
      return;
    }
    void this.transcribeAndReply(itemId, frames);
  }

  private async transcribeAndReply(itemId: string, frames: Float32Array[]): Promise<void> {
    if (this.closed) return;
    this.transcribing = true;
    try {
      const total = frames.reduce((n, f) => n + f.length, 0);
      const all = new Float32Array(total);
      let off = 0;
      for (const f of frames) {
        all.set(f, off);
        off += f.length;
      }
      // Send the raw PCM samples straight to the sidecar — no WAV wrapper, no re-encoding.
      const pcm = floatToPcm16(all);
      const lang = this.opts.langCode || "en";
      let text = "";
      const asrT0 = Date.now();
      try {
        const res = await sidecarAsrPcm(this.opts.sidecarUrl, pcm, lang, SR);
        text = res.text;
        this.turnAsrMs = Date.now() - asrT0;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.opts.onEvent({ type: "transcript_failed", itemId, message: `语音识别失败：${msg}` });
        return;
      }
      if (this.closed) return;
      if (!text) {
        this.opts.onEvent({ type: "transcript_failed", itemId, message: "没有识别到语音内容" });
        return;
      }
      this.opts.onEvent({ type: "user_transcript", itemId, text });
      this.history.push({ role: "user", content: text });
      if (this.history.length > 12) this.history = this.history.slice(-12);
      await this.generate();
    } finally {
      this.transcribing = false;
      this.preRoll = [];
      this.loudFrames = 0;
      if (!this.closed) {
        const pending = this.pendingAudio;
        this.pendingAudio = [];
        const count = this.pendingSamples;
        this.pendingSamples = 0;
        if (count > 0 && pending.length) {
          const merged = new Float32Array(count);
          let o = 0;
          for (const p of pending) {
            merged.set(p, o);
            o += p.length;
          }
          this.feedSamples(merged);
        }
      }
    }
  }

  sendUserText(text: string): void {
    const clean = text.trim();
    if (!clean || this.closed) return;
    this.speechEndAt = Date.now();
    this.turnAsrMs = undefined;
    this.history.push({ role: "user", content: clean });
    if (this.history.length > 12) this.history = this.history.slice(-12);
    void this.generate();
  }

  interrupt(_opts: { itemId?: string; audioEndMs?: number }): void {
    this.abortCurrent("interrupted");
  }

  updateInstructions(instructions: string): void {
    this.instructions = instructions;
  }

  close(): void {
    this.closed = true;
    this.clearPttTimer();
    this.pttHeld = false;
    this.abortCurrent("closed");
  }

  private abortCurrent(status: string): void {
    this.ttsEpoch += 1;
    this.ttsQueue = [];
    if (this.current) this.current.status = status;
    if (this.abort) {
      try {
        this.abort.abort();
      } catch {
        /* ignore */
      }
      this.abort = null;
    }
    if (this.ttsAbort) {
      try {
        this.ttsAbort.abort();
      } catch {
        /* ignore */
      }
      this.ttsAbort = null;
    }
  }

  // ------------------------------------------------------------------ generation

  private async generate(extraInstruction?: string): Promise<void> {
    if (this.closed) return;
    this.abortCurrent("cancelled");
    const responseId = `lresp_${Date.now().toString(36)}_${++this.seq}`;
    const itemId = `lout_${this.seq}`;
    const current = { responseId, itemId, text: "", status: "completed" };
    this.current = current;
    const epoch = this.ttsEpoch;
    if (!this.speechEndAt) this.speechEndAt = Date.now();
    this.turnTtftMs = undefined;
    this.turnFirstChunkMs = undefined;
    this.opts.onEvent({ type: "response_started", responseId });

    const ctrl = new AbortController();
    this.abort = ctrl;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 90000);
    const instructions = extraInstruction
      ? `${this.instructions}\n\n# This turn\n${extraInstruction}`
      : this.instructions;
    const input: ChatTurn[] = [...this.history];
    if (!input.length) input.push({ role: "user", content: "（请开始）" });
    // llama.cpp /responses rejects assistant items without an explicit `type` field,
    // so local-model mode sends the conversation as a plain transcript string.
    const chatInput = this.opts.chatLocal
      ? input.map((t) => `${t.role === "assistant" ? "Assistant" : "User"}: ${t.content}`).join("\n")
      : input;

    let usage: { input_tokens?: number; output_tokens?: number } | null = null;
    let ttsBuf = "";
    let enqueuedAny = false;
    let firstChunkDone = false;
    const wholeMode = this.opts.ttsMode !== "stream";
    const chatBody: Record<string, unknown> = {
      model: this.opts.chatModel,
      instructions,
      input: chatInput,
      stream: true,
      max_output_tokens: 400,
    };
    if (/^gpt-(5|6)\./i.test(this.opts.chatModel)) chatBody.reasoning = { effort: "none" };
    try {
      const res = await fetch(`${this.opts.baseUrl}/responses`, {
        method: "POST",
        headers: textHeaders({ openaiApiKey: this.opts.apiKey, openaiBaseUrl: this.opts.baseUrl }),
        body: JSON.stringify(chatBody),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const txt = await res.text().catch(() => "");
        throw new Error(`chat HTTP ${res.status}: ${txt.slice(0, 200)}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let done = false;
      while (!done) {
        const { value, done: rd } = await reader.read();
        if (rd) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let ev: any;
          try {
            ev = JSON.parse(payload);
          } catch {
            continue;
          }
          const type = ev?.type;
          if (type === "response.output_text.delta" && typeof ev.delta === "string" && ev.delta) {
            if (this.closed) return;
            if (this.current !== current) {
              done = true;
              break;
            }
            current.text += ev.delta;
            this.opts.onEvent({ type: "assistant_transcript_delta", responseId, itemId, delta: ev.delta });
            if (this.turnTtftMs === undefined) this.turnTtftMs = Date.now() - this.speechEndAt;
            ttsBuf += ev.delta;
            if (!wholeMode) {
              if (!firstChunkDone) {
                const [chunk, rest] = takeFirstChunk(ttsBuf);
                if (chunk) {
                  ttsBuf = rest;
                  firstChunkDone = true;
                  this.enqueueTts(chunk, responseId, itemId, epoch);
                  enqueuedAny = true;
                  if (this.turnFirstChunkMs === undefined) this.turnFirstChunkMs = Date.now() - this.speechEndAt;
                }
              } else {
                const [sents, rest] = takeSentences(ttsBuf);
                ttsBuf = rest;
                for (const s of sents) {
                  this.enqueueTts(s, responseId, itemId, epoch);
                  enqueuedAny = true;
                }
              }
            }
          } else if (type === "response.completed" || type === "response.incomplete") {
            const u = ev?.response?.usage;
            if (u) usage = { input_tokens: u.input_tokens, output_tokens: u.output_tokens };
            done = true;
          } else if (type === "response.failed" || type === "error") {
            throw new Error(ev?.response?.error?.message || ev?.message || "chat failed");
          }
        }
      }
      if (current.status === "completed" && current.text.trim()) {
        this.history.push({ role: "assistant", content: current.text.trim() });
      }
    } catch (err) {
      if (this.closed) return;
      if (timedOut) {
        current.status = "failed";
        this.opts.onEvent({ type: "error", message: "AI 对话生成超时", code: "chat_timeout" });
      } else if (ctrl.signal.aborted || current.status !== "completed") {
        current.status = current.text.trim() ? "cancelled" : "failed";
      } else {
        current.status = "failed";
        const message = err instanceof Error ? err.message : String(err);
        this.opts.onEvent({ type: "error", message: `AI 对话生成失败：${message}`, code: "chat_failed" });
      }
    } finally {
      clearTimeout(timeout);
      if (this.abort === ctrl) this.abort = null;
    }
    if (this.closed) return;

    const text = current.text.trim();
    if (current.status === "completed" && !text) current.status = "failed";
    // flush remaining text to TTS
    if (current.status !== "failed") {
      if (wholeMode) {
        // Q 模式（默认）：整段回复一次性送入 TTS，整块音频回传 → 客户端播放连续无欠载
        const whole = cleanForTts(text);
        if (whole) {
          if (this.turnFirstChunkMs === undefined) this.turnFirstChunkMs = Date.now() - this.speechEndAt;
          this.enqueueTts(whole, responseId, itemId, epoch);
          enqueuedAny = true;
        }
      } else {
        const rest = cleanForTts(ttsBuf);
        if (rest) {
          this.enqueueTts(rest, responseId, itemId, epoch);
          enqueuedAny = true;
        }
        // fall back to synthesizing the whole reply only if nothing was enqueued (e.g. no sentence split)
        if (!enqueuedAny && text) {
          this.enqueueTts(cleanForTts(text), responseId, itemId, epoch);
          enqueuedAny = true;
        }
      }
    }
    this.opts.onEvent({ type: "assistant_transcript_done", responseId, itemId, text });
    if (usage) {
      const p = coachPrice(this.opts.chatModel);
      const usd = ((usage.input_tokens || 0) * p.in + (usage.output_tokens || 0) * p.out) / 1_000_000;
      if (usd > 0) this.opts.onEvent({ type: "cost", usd });
    }
    if (this.timingEmittedFor !== responseId && !enqueuedAny && this.current === current) {
      this.emitTiming(responseId, false);
    }
    // wait for this response's TTS queue to drain before signalling response_done
    await this.drainTts(epoch);
    if (this.closed) return;
    this.opts.onEvent({
      type: "response_done",
      responseId,
      status: current.status,
      usage: null,
      transcript: text,
    });
    if (this.current === current) this.current = null;
  }

  // ------------------------------------------------------------------ TTS

  private enqueueTts(text: string, responseId: string, itemId: string, epoch: number): void {
    const clean = cleanForTts(text);
    if (!clean || clean.replace(/[^\p{L}\p{N}]/gu, "").length < 2) return;
    if (epoch !== this.ttsEpoch || this.closed) return;
    this.ttsQueue.push({ text: clean, responseId, itemId, epoch });
    this.kickTts();
  }

  private kickTts(): void {
    if (this.ttsRunning || this.closed) return;
    this.ttsRunning = true;
    void this.runTtsLoop().finally(() => {
      this.ttsRunning = false;
      if (!this.closed && this.ttsQueue.length) this.kickTts();
    });
  }

  private ttsLang(): string {
    return (this.opts.langCode || "en").toLowerCase();
  }

  private defaultVoice(): string {
    if (this.opts.ttsVoice) return this.opts.ttsVoice;
    const lang = this.ttsLang();
    const variant = (this.opts.variant || "").toLowerCase();
    if (this.opts.ttsEngine === "edge") {
      if (lang === "es") return variant.includes("-mx") ? "es-MX-DaliaNeural" : "es-ES-ElviraNeural";
      if (lang === "zh") return "zh-CN-XiaoxiaoNeural";
      return variant.includes("gb") ? "en-GB-SoniaNeural" : "en-US-AriaNeural";
    }
    if (this.opts.ttsEngine === "piper") {
      if (lang === "es") return "es_MX-claude-high";
      if (lang === "en") return "en_US-lessac-medium";
      return "";
    }
    if (lang === "es") return "ef_dora";
    if (lang === "zh") return "zf_xiaoxiao";
    return "af_heart";
  }

  private emitTiming(responseId: string, audio: boolean): void {
    if (this.timingEmittedFor === responseId) return;
    this.timingEmittedFor = responseId;
    const totalMs = Math.max(0, Date.now() - this.speechEndAt);
    const data: { asrMs?: number; ttftMs?: number; firstChunkMs?: number; firstAudioMs?: number; totalMs: number } = { totalMs };
    if (this.turnAsrMs !== undefined) data.asrMs = this.turnAsrMs;
    if (this.turnTtftMs !== undefined) data.ttftMs = this.turnTtftMs;
    if (this.turnFirstChunkMs !== undefined) data.firstChunkMs = this.turnFirstChunkMs;
    if (audio) data.firstAudioMs = totalMs;
    this.opts.onEvent({ type: "timing", data });
  }

  private async runTtsLoop(): Promise<void> {
    while (this.ttsQueue.length && !this.closed) {
      const item = this.ttsQueue.shift()!;
      if (item.epoch !== this.ttsEpoch) continue;
      const ctrl = new AbortController();
      this.ttsAbort = ctrl;
      let itemFirst = false;
      const ttsReq = {
        text: item.text,
        engine: this.opts.ttsEngine,
        voice: this.defaultVoice(),
        lang: this.ttsLang(),
        speed: this.opts.speed,
        refWav: this.opts.refWav,
        modelDir: this.opts.modelDir,
      };
      const emitChunk = (pcm: Uint8Array): void => {
        if (this.closed || item.epoch !== this.ttsEpoch || !pcm?.length) return;
        const durMs = ((pcm.length / 2) / SR) * 1000;
        // track when the already-sent audio will finish playing on the client
        this.playbackEndsAt = Math.max(Date.now(), this.playbackEndsAt) + durMs;
        if (!itemFirst) {
          itemFirst = true;
          this.emitTiming(item.responseId, true);
        }
        this.opts.onEvent({ type: "audio_delta", responseId: item.responseId, itemId: item.itemId, pcm });
      };
      try {
        if (this.opts.ttsMode !== "stream") {
          // Q 模式：整段非流式合成，一块 PCM 一次回传（不可打断地连续播放）
          const pcm = await sidecarTts(this.opts.sidecarUrl, ttsReq, ctrl.signal);
          emitChunk(pcm);
        } else {
          await sidecarTtsStream(this.opts.sidecarUrl, ttsReq, emitChunk, ctrl.signal);
        }
      } catch (err) {
        if (this.closed || item.epoch !== this.ttsEpoch) continue;
        this.emitTiming(item.responseId, false);
        const msg = err instanceof Error ? err.message : String(err);
        this.opts.onEvent({ type: "notice", message: `语音合成失败：${msg.slice(0, 180)}` });
        continue;
      } finally {
        if (this.ttsAbort === ctrl) this.ttsAbort = null;
      }
    }
  }

  private async drainTts(epoch: number): Promise<void> {
    const deadline = Date.now() + 60000;
    while ((this.ttsRunning || this.ttsQueue.length) && Date.now() < deadline) {
      if (this.closed || epoch !== this.ttsEpoch) return;
      await new Promise((r) => setTimeout(r, 40));
    }
  }
}
