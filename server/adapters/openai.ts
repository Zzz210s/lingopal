import WebSocket from "ws";
import type { AdapterEvent, AdapterOptions, VoiceAdapter } from "./types.ts";
import { OPENING_INSTRUCTION } from "../prompt.ts";

type Stage = "initial" | "noLanguages" | "noTranscription";

interface RawServerEvent {
  type: string;
  [k: string]: any;
}

/**
 * OpenAI Realtime (GA) adapter, server-side WebSocket transport.
 * Browser <-> local hub <-> wss://api.openai.com/v1/realtime?model=...
 *
 * Normalized events are emitted through opts.onEvent.
 */
export class OpenAIRealtimeAdapter implements VoiceAdapter {
  readonly name = "openai";
  private ws: WebSocket | null = null;
  private opts: AdapterOptions;
  private apiKey: string;
  private realtimeUrl: string;
  private stage: Stage = "initial";
  private ready = false;
  private closing = false;
  private activeResponseId: string | null = null;
  private instructions: string;
  /** Outbound frames queued while the upstream socket is still CONNECTING. */
  private outbox: string[] = [];
  /** Typed input requested a response while a previous one was being cancelled. */
  private pendingCreate = false;
  private createRetries = 0;
  /** session.update deferred until the in-flight response finishes. */
  private pendingSessionUpdate = false;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: AdapterOptions & { apiKey: string; realtimeUrl: string }) {
    this.opts = opts;
    this.apiKey = opts.apiKey;
    this.realtimeUrl = opts.realtimeUrl;
    this.instructions = opts.instructions;
  }

  private emit(ev: AdapterEvent): void {
    this.opts.onEvent(ev);
  }

  private sendRaw(obj: Record<string, unknown>): boolean {
    const ws = this.ws;
    if (!ws) return false;
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
      return true;
    }
    if (ws.readyState === WebSocket.CONNECTING) {
      if (this.outbox.length < 500) this.outbox.push(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  connect(): void {
    const url = `${this.realtimeUrl}?model=${encodeURIComponent(this.opts.model)}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        handshakeTimeout: 15000,
        perMessageDeflate: false,
        maxPayload: 32 * 1024 * 1024,
      });
    } catch (err) {
      this.emit({ type: "error", message: `无法连接 OpenAI Realtime: ${(err as Error).message}` });
      this.emit({ type: "closed", code: 1006, reason: "connect failed" });
      return;
    }
    this.ws = ws;
    this.readyTimer = setTimeout(() => {
      if (this.ready || this.closing) return;
      this.emit({ type: "error", message: "OpenAI Realtime 握手超时（20s），请检查网络或 REALTIME_API_KEY。", code: "handshake_timeout" });
      this.emit({ type: "closed", code: 1006, reason: "handshake timeout" });
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }, 20000);
    ws.on("open", () => {
      this.sendSessionUpdate();
      // Flush frames queued before the handshake finished (typed input etc.), after session.update.
      const queued = this.outbox;
      this.outbox = [];
      for (const frame of queued) {
        try {
          ws.send(frame);
        } catch {
          /* ignore */
        }
      }
    });
    ws.on("message", (data: WebSocket.RawData) => {
      try {
        const ev = JSON.parse(data.toString()) as RawServerEvent;
        this.handleEvent(ev);
      } catch {
        /* ignore malformed frame */
      }
    });
    ws.on("error", (err: Error) => {
      if (!this.ready) {
        this.emit({ type: "error", message: `OpenAI Realtime 连接错误: ${err.message}` });
      }
      // a 'close' event always follows; handled below
    });
    ws.on("close", (code: number, reason: Buffer) => {
      if (this.readyTimer) {
        clearTimeout(this.readyTimer);
        this.readyTimer = null;
      }
      const why = reason?.toString() || "";
      if (!this.closing) {
        this.emit({ type: "closed", code, reason: why });
      }
      this.closing = true;
    });
  }

  private sessionUpdatePayload(): Record<string, unknown> {
    const o = this.opts;
    const input: Record<string, unknown> = {
      format: { type: "audio/pcm", rate: 24000 },
      noise_reduction: { type: "near_field" },
      turn_detection: {
        type: "semantic_vad",
        eagerness: "low",
        create_response: true,
        interrupt_response: true,
      },
    };
    if (this.stage !== "noTranscription" && o.transcribeModel) {
      const tr: Record<string, unknown> = { model: o.transcribeModel };
      if (this.stage === "initial" && o.transcribeLanguages.length > 0) {
        tr.languages = o.transcribeLanguages;
      }
      input.transcription = tr;
    }
    return {
      type: "session.update",
      session: {
        type: "realtime",
        model: o.model,
        output_modalities: ["audio"],
        instructions: this.instructions,
        audio: {
          input,
          output: {
            format: { type: "audio/pcm", rate: 24000 },
            voice: o.voice,
            speed: o.speed,
          },
        },
      },
    };
  }

  private sendSessionUpdate(): void {
    this.sendRaw(this.sessionUpdatePayload());
  }

  private extractTranscript(resp: any): string {
    const out: any[] = Array.isArray(resp?.output) ? resp.output : [];
    let text = "";
    for (const item of out) {
      if (!item || item.role !== "assistant") continue;
      for (const c of item.content || []) {
        if (typeof c?.transcript === "string") text += c.transcript;
        else if (typeof c?.text === "string") text += c.text;
      }
    }
    return text;
  }

  /** Returns true when the error was handled (benign or retried). */
  private handleServerError(err: any): boolean {
    const message = String(err?.message || "");
    const code = String(err?.code || "");
    const param = String(err?.param || "");

    // Benign: cancelling when nothing is active (also clears a stale active id)
    if (/no active response|cancellation failed|response_cancel_not_active/i.test(message) || code === "response_cancel_not_active") {
      this.activeResponseId = null;
      this.flushPendingCreate();
      return true;
    }
    // A response.create raced an in-flight response: wait briefly and retry.
    if (/already_has_active_response|already has an active response|active response/i.test(message)) {
      if (this.createRetries < 3) {
        this.createRetries += 1;
        const delay = 250 * this.createRetries;
        setTimeout(() => {
          if (this.closing) return;
          if (this.activeResponseId) {
            this.pendingCreate = true;
            return;
          }
          this.sendRaw({ type: "response.create" });
        }, delay);
      } else {
        this.createRetries = 0;
        this.pendingCreate = false;
        this.emit({
          type: "error",
          code,
          message: "上一轮回复尚未结束，无法生成新回复，请稍后再试一次。",
        });
      }
      return true;
    }
    // Truncation bounds errors are non-fatal
    if (/truncat/i.test(message)) {
      this.emit({ type: "notice", message: `截断提示: ${message}` });
      return true;
    }
    if (!this.ready && this.stage !== "noTranscription") {
      const mentionsTranscription = /transcription|transcri|language/i.test(`${message} ${param} ${code}`);
      if (mentionsTranscription) {
        if (this.stage === "initial") {
          this.stage = "noLanguages";
          this.emit({ type: "notice", message: "输入转写语言提示不被接受，已自动重试（自动识别语种）。" });
        } else {
          this.stage = "noTranscription";
          this.emit({ type: "notice", message: "输入转写不可用，已关闭字幕；语音对话不受影响。" });
          this.emit({ type: "transcription_disabled" });
        }
        this.sendSessionUpdate();
        return true;
      }
      if (/model/i.test(`${message} ${param}`) && /not found|does not exist|unsupported|invalid/i.test(message)) {
        this.emit({
          type: "error",
          code,
          message: `模型不可用（${this.opts.model}）: ${message}。请在 .env 修改 REALTIME_MODEL。`,
        });
        return true;
      }
    }
    this.emit({ type: "error", code, message });
    return true;
  }

  private handleEvent(ev: RawServerEvent): void {
    switch (ev.type) {
      case "session.created":
        return;
      case "session.updated": {
        if (!this.ready) {
          this.ready = true;
          if (this.readyTimer) {
            clearTimeout(this.readyTimer);
            this.readyTimer = null;
          }
          this.emit({ type: "ready", model: this.opts.model, voice: this.opts.voice, mock: false });
          if (this.pendingSessionUpdate) {
            this.pendingSessionUpdate = false;
            this.sendSessionUpdate();
          }
        }
        return;
      }
      case "error": {
        this.handleServerError(ev.error);
        return;
      }
      case "input_audio_buffer.speech_started": {
        this.emit({ type: "speech_started", itemId: String(ev.item_id || "") });
        return;
      }
      case "input_audio_buffer.speech_stopped": {
        this.emit({ type: "speech_stopped", itemId: String(ev.item_id || "") });
        return;
      }
      case "conversation.item.input_audio_transcription.delta": {
        if (ev.delta) this.emit({ type: "user_transcript_delta", itemId: String(ev.item_id || ""), delta: String(ev.delta) });
        return;
      }
      case "conversation.item.input_audio_transcription.completed": {
        this.emit({ type: "user_transcript", itemId: String(ev.item_id || ""), text: String(ev.transcript || "") });
        return;
      }
      case "conversation.item.input_audio_transcription.failed": {
        this.emit({ type: "transcript_failed", itemId: String(ev.item_id || ""), message: String(ev.error?.message || "transcription failed") });
        return;
      }
      case "response.created": {
        const id = String(ev.response?.id || ev.response_id || "");
        this.activeResponseId = id || this.activeResponseId;
        this.createRetries = 0;
        this.emit({ type: "response_started", responseId: this.activeResponseId || "" });
        return;
      }
      case "response.output_audio.delta": {
        if (ev.delta) {
          this.emit({
            type: "audio_delta",
            responseId: String(ev.response_id || this.activeResponseId || ""),
            itemId: String(ev.item_id || ""),
            b64: String(ev.delta),
          });
        }
        return;
      }
      case "response.output_audio_transcript.delta": {
        if (ev.delta) {
          this.emit({
            type: "assistant_transcript_delta",
            responseId: String(ev.response_id || this.activeResponseId || ""),
            itemId: String(ev.item_id || ""),
            delta: String(ev.delta),
          });
        }
        return;
      }
      case "response.output_audio_transcript.done": {
        this.emit({
          type: "assistant_transcript_done",
          responseId: String(ev.response_id || this.activeResponseId || ""),
          itemId: String(ev.item_id || ""),
          text: String(ev.transcript || ""),
        });
        return;
      }
      case "response.done": {
        const resp = ev.response || {};
        const rid = String(resp.id || this.activeResponseId || "");
        if (this.activeResponseId === rid) this.activeResponseId = null;
        this.emit({
          type: "response_done",
          responseId: rid,
          status: String(resp.status || "completed"),
          usage: (resp.usage as Record<string, unknown>) || null,
          transcript: this.extractTranscript(resp),
        });
        this.flushPendingCreate();
        if (this.pendingSessionUpdate) {
          this.pendingSessionUpdate = false;
          this.sendSessionUpdate();
        }
        return;
      }
      case "conversation.item.truncated":
      case "conversation.item.created":
      case "conversation.item.added":
      case "conversation.item.done":
      case "response.output_item.added":
      case "response.output_item.done":
      case "response.content_part.added":
      case "response.content_part.done":
      case "response.output_audio.done":
      case "input_audio_buffer.committed":
      case "rate_limits.updated":
        return;
      default:
        return;
    }
  }

  updateInstructions(instructions: string): void {
    if (!instructions || instructions === this.instructions) return;
    this.instructions = instructions;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.activeResponseId) {
      // Sending session.update mid-response is rejected by the server; defer to response.done.
      this.pendingSessionUpdate = true;
      return;
    }
    this.sendSessionUpdate();
  }

  sendAudio(b64: string): void {
    this.sendRaw({ type: "input_audio_buffer.append", audio: b64 });
  }

  sendUserText(text: string): void {
    this.sendRaw({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    });
    this.requestResponse();
  }

  /** Ask the server for a response; if one is still in flight, cancel it and create after response.done. */
  private requestResponse(): void {
    if (this.activeResponseId) {
      this.sendRaw({ type: "response.cancel" });
      this.pendingCreate = true;
      return;
    }
    this.sendRaw({ type: "response.create" });
  }

  private flushPendingCreate(): void {
    if (!this.pendingCreate || this.closing) return;
    this.pendingCreate = false;
    const startedAt = Date.now();
    const trySend = (): void => {
      if (this.closing) return;
      if (this.activeResponseId) {
        // Give the server a little time to emit response.done; do not spin forever.
        if (Date.now() - startedAt < 5000) {
          this.pendingCreate = true;
          setTimeout(() => {
            this.pendingCreate = false;
            trySend();
          }, 150);
        }
        return;
      }
      this.sendRaw({ type: "response.create" });
    };
    setTimeout(trySend, 20);
  }

  interrupt(opts: { itemId?: string; audioEndMs?: number }): void {
    if (this.activeResponseId) {
      this.sendRaw({ type: "response.cancel" });
    }
    if (opts.itemId && typeof opts.audioEndMs === "number" && opts.audioEndMs >= 1) {
      this.sendRaw({
        type: "conversation.item.truncate",
        item_id: opts.itemId,
        content_index: 0,
        audio_end_ms: Math.round(opts.audioEndMs),
      });
    }
  }

  begin(): void {
    this.sendRaw({
      type: "response.create",
      response: { instructions: OPENING_INSTRUCTION },
    });
  }

  close(): void {
    this.closing = true;
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    try {
      this.ws?.close(1000, "client stop");
    } catch {
      /* ignore */
    }
    this.ws = null;
  }
}
