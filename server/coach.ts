import { COACH_INSTRUCTIONS, COACH_SCHEMA, LANGS, SCENARIOS } from "./prompt.ts";
import type { CoachReport } from "./db.ts";
import { coachPrice, type AppConfig } from "./config.ts";

export interface CoachInput {
  targetLang: "en" | "es";
  variant: string;
  level: string;
  scenario: string;
  mode: string;
  learnerText: string;
  assistantText: string;
  history: { role: string; text: string }[];
}

export interface CoachResult {
  report: CoachReport;
  costUsd: number;
}

function extractOutputText(data: any): string {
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
  return {
    corrections,
    translation_zh: str(obj.translation_zh),
    new_vocab,
    next_hint_zh: str(obj.next_hint_zh),
  };
}

async function callCoachOnce(input: CoachInput, cfg: AppConfig): Promise<CoachResult> {
  const lang = LANGS[input.targetLang] || LANGS.es;
  const scenario = SCENARIOS.find((s) => s.id === input.scenario);
  const payload = {
    target_language: `${lang.name} (${input.variant})`,
    cefr_level: input.level,
    practice_mode: input.mode,
    scenario: scenario ? `${scenario.labelZh}: ${scenario.hintEn}` : input.scenario,
    learner_said: input.learnerText,
    tutor_replied: input.assistantText,
    recent_context: input.history,
    output_language_for_explanations: "Simplified Chinese",
  };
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
    headers: {
      Authorization: `Bearer ${cfg.openaiApiKey}`,
      "Content-Type": "application/json",
    },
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
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
