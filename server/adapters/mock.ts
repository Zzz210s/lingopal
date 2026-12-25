import type { AdapterOptions, VoiceAdapter } from "./types.ts";

/**
 * Offline stand-in used when no OPENAI_API_KEY is configured.
 * Text-in / text-out only: no audio is produced. Lets the whole
 * UI + DB + coach pipeline be exercised without network access.
 */
export class MockAdapter implements VoiceAdapter {
  readonly name = "mock";
  private opts: AdapterOptions;
  private timers = new Set<NodeJS.Timeout>();
  private userSeq = 0;
  private respSeq = 0;
  private closed = false;

  constructor(opts: AdapterOptions) {
    this.opts = opts;
  }

  private later(ms: number, fn: () => void): void {
    if (this.closed) return;
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.closed) fn();
    }, ms);
    this.timers.add(t);
  }

  connect(): void {
    this.later(80, () => {
      this.opts.onEvent({ type: "ready", model: "mock", voice: this.opts.voice, mock: true });
    });
  }

  begin(): void {
    const es = this.opts.settings.targetLang === "es";
    this.queueReply(
      es
        ? "¡Hola! Me alegra hablar contigo. ¿Qué tal tu día hoy?"
        : "Hi there! Nice to talk with you. How is your day going?",
      120,
    );
  }

  private queueReply(text: string, delayMs: number): void {
    const respId = `mock-resp-${++this.respSeq}`;
    const itemId = `mock-item-${this.respSeq}`;
    this.later(delayMs, () => {
      this.opts.onEvent({ type: "response_started", responseId: respId });
    });
    // stream the transcript word by word
    const words = text.split(" ");
    let i = 0;
    const step = () => {
      if (i >= words.length) {
        this.later(60, () => {
          this.opts.onEvent({ type: "assistant_transcript_done", responseId: respId, itemId, text });
          this.opts.onEvent({ type: "response_done", responseId: respId, status: "completed", usage: null, transcript: text });
        });
        return;
      }
      const chunk = words.slice(i, i + 2).join(" ") + (i + 2 < words.length ? " " : "");
      i += 2;
      this.opts.onEvent({ type: "assistant_transcript_delta", responseId: respId, itemId, delta: chunk });
      this.later(140, step);
    };
    this.later(delayMs + 120, step);
  }

  sendAudio(_b64: string): void {
    /* microphone audio ignored in mock mode */
  }

  sendUserText(text: string): void {
    const itemId = `mock-user-${++this.userSeq}`;
    this.later(40, () => {
      this.opts.onEvent({ type: "user_transcript", itemId, text });
    });
    const es = this.opts.settings.targetLang === "es";
    const trimmed = text.trim();
    const reply = es
      ? `Muy bien. ¿Puedes contarme un poco más sobre "${trimmed.slice(0, 24)}"?`
      : `Good. Can you tell me a little more about "${trimmed.slice(0, 24)}"?`;
    this.queueReply(reply, 320);
  }

  interrupt(_opts: { itemId?: string; audioEndMs?: number }): void {
    /* nothing playing in mock mode */
  }

  updateInstructions(_instructions: string): void {
    /* mock mode has no upstream session */
  }

  close(): void {
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }
}
