import {
  COACH_INSTRUCTIONS,
  COACH_SCHEMA,
  LANGS,
  SCENARIOS,
  LEVEL_PROFILES,
  resolveLevelProfile,
  evalSystemForLevel,
  type LangCode,
} from "./prompt.ts";
import type { CoachReport } from "./db.ts";
import { coachPrice, textHeaders, type AppConfig } from "./config.ts";
import { logError } from "./logger.ts";

export interface CoachInput {
  targetLang: LangCode;
  variant: string;
  level: string;
  evalSystem?: string;
  scenario: string;
  mode: string;
  learnerText: string;
  assistantText: string;
  history: { role: string; text: string }[];
  focusKps?: { id: number; term: string; kind: string; meaningZh?: string; example?: string }[];
}

export interface CoachResult {
  report: CoachReport;
  costUsd: number;
}

export function extractOutputText(data: any): string {
  if (typeof data?.output_text === "string" && data.output_text.trim()) return data.output_text;
  const out: any[] = Array.isArray(data?.output) ? data.output : [];
  let text = "";
  for (const item of out) {
    for (const c of item?.content || []) {
      if (c?.type === "output_text" && typeof c.text === "string") text += c.text;
      else if (typeof c?.text === "string") text += c.text;
    }
  }
  return text;
}

const TYPES = new Set(["grammar", "vocab", "word_order", "pronunciation_hint"]);
const SIGNALS = new Set(["on", "above", "below"]);

export function parseCoachReport(raw: unknown): CoachReport | null {
  let obj: any = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      // tolerate ```json fences
      const m = raw.match(/\{[\s\S]*\}/);
      if (!m) return null;
      try {
        obj = JSON.parse(m[0]);
      } catch {
        return null;
      }
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
  const correctionsRaw: any[] = Array.isArray(obj.corrections) ? obj.corrections : [];
  const corrections = correctionsRaw
    .filter((c) => c && typeof c === "object")
    .map((c) => ({
      original: str(c.original),
      corrected: str(c.corrected),
      type: TYPES.has(str(c.type)) ? str(c.type) : "grammar",
      explanation_zh: str(c.explanation_zh),
    }))
    .filter((c) => c.original || c.corrected)
    .slice(0, 2);
  const vocabRaw: any[] = Array.isArray(obj.new_vocab) ? obj.new_vocab : [];
  const new_vocab = vocabRaw
    .filter((v) => v && typeof v === "object" && str(v.term))
    .map((v) => ({
      term: str(v.term),
      pos: str(v.pos),
      meaning_zh: str(v.meaning_zh),
      example: str(v.example),
    }))
    .slice(0, 3);
  const signal = str(obj.level_signal);
  const kpRaw: any[] = Array.isArray(obj.kp_used) ? obj.kp_used : [];
  const kp_used = kpRaw
    .filter((k) => k && typeof k === "object" && Number.isInteger(k.id))
    .map((k) => ({ id: Number(k.id), ok: k.ok === true }))
    .slice(0, 8);
  return {
    corrections,
    translation_zh: str(obj.translation_zh),
    new_vocab,
    next_hint_zh: str(obj.next_hint_zh),
    ...(SIGNALS.has(signal) ? { level_signal: signal as "on" | "above" | "below" } : {}),
    ...(kp_used.length ? { kp_used } : {}),
  };
}

export function buildCoachPayload(input: CoachInput): Record<string, unknown> {
  const lang = LANGS[input.targetLang] || LANGS.es;
  const scenario = SCENARIOS.find((s) => s.id === input.scenario);
  const system = input.evalSystem || evalSystemForLevel(input.level);
  const prof = resolveLevelProfile(input.targetLang, input.level, system);
  const payload: Record<string, unknown> = {
    target_language: `${lang.name} (${input.variant})`,
    evaluation_system: prof?.system || system,
    target_level: prof ? `${prof.label} (${prof.labelZh})` : input.level,
    cefr_reference: prof?.cefr || "",
    practice_mode: input.mode,
    scenario: scenario ? `${scenario.labelZh}: ${scenario.hintEn}` : input.scenario,
    learner_said: input.learnerText,
    tutor_replied: input.assistantText,
    recent_context: input.history,
    output_language_for_explanations: "Simplified Chinese",
  };
  if (input.focusKps && input.focusKps.length) {
    payload.focus_knowledge_points = input.focusKps.map((k) => ({
      id: k.id,
      term: k.term,
      kind: k.kind,
      meaning_zh: k.meaningZh || "",
      example: k.example || "",
    }));
  }
  return payload;
}

async function callCoachOnce(input: CoachInput, cfg: AppConfig): Promise<CoachResult> {
  const payload = buildCoachPayload(input);
  const body = {
    model: cfg.coachModel,
    instructions: COACH_INSTRUCTIONS,
    input: JSON.stringify(payload),
    text: {
      format: { type: "json_schema", name: "coach_report", strict: true, schema: COACH_SCHEMA },
    },
    max_output_tokens: 900,
  };
  const res = await fetch(`${cfg.openaiBaseUrl}/responses`, {
    method: "POST",
    headers: textHeaders(cfg),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const err = new Error(`coach HTTP ${res.status}: ${errText.slice(0, 300)}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const data = (await res.json()) as any;
  const text = extractOutputText(data);
  const report = parseCoachReport(text);
  if (!report) throw new Error("coach returned unparsable JSON");
  const p = coachPrice(cfg.coachModel);
  const usage = data?.usage || {};
  const costUsd = ((usage.input_tokens || 0) * p.in + (usage.output_tokens || 0) * p.out) / 1_000_000;
  return { report, costUsd };
}

export async function runCoach(input: CoachInput, cfg: AppConfig): Promise<CoachResult> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await callCoachOnce(input, cfg);
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 500 && status !== 429) break; // no point retrying 4xx
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  logError("coach", lastErr, { model: cfg.coachModel });
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
