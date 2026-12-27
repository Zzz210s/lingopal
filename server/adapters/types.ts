import type { Settings } from "../db.ts";

export type AdapterEvent =
  | { type: "ready"; model: string; voice: string; mock: boolean }
  | { type: "speech_started"; itemId: string }
  | { type: "speech_stopped"; itemId: string }
  | { type: "user_transcript_delta"; itemId: string; delta: string }
  | { type: "user_transcript"; itemId: string; text: string }
  | { type: "transcript_failed"; itemId: string; message: string }
  | { type: "response_started"; responseId: string }
  | { type: "audio_delta"; responseId: string; itemId: string; b64?: string; pcm?: Buffer }
  | { type: "assistant_transcript_delta"; responseId: string; itemId: string; delta: string }
  | { type: "assistant_transcript_done"; responseId: string; itemId: string; text: string }
  | {
      type: "response_done";
      responseId: string;
      status: string;
      usage: Record<string, unknown> | null;
      transcript: string;
    }
  | { type: "notice"; message: string }
  | { type: "cost"; usd: number }
  | {
      type: "timing";
      data: {
        asrMs?: number;
        ttftMs?: number;
        firstChunkMs?: number;
        firstAudioMs?: number;
        totalMs?: number;
      };
    }
  | { type: "transcription_disabled" }
  | { type: "error"; message: string; code?: string }
  | { type: "closed"; code: number; reason: string };

export interface AdapterOptions {
  settings: Settings;
  instructions: string;
  model: string;
  voice: string;
  speed: number;
  transcribeModel: string;
  transcribeLanguages: string[];
  onEvent: (ev: AdapterEvent) => void;
}

export interface VoiceAdapter {
  readonly name: string;
  connect(): void;
  sendAudio(b64: string): void;
  sendUserText(text: string): void;
  interrupt(opts: { itemId?: string; audioEndMs?: number }): void;
  begin(): void; // ask the model to produce the opening greeting
  updateInstructions(instructions: string): void; // swap the session instructions mid-session (focus window changed)
  /** Optional: end the current learner utterance immediately ("说完了" button). */
  forceEndUtterance?(): void;
  close(): void;
}

export interface AdapterEnv {
  apiKey: string;
  baseUrl: string;
  realtimeUrl: string;
  coachModel: string;
}
