import {
  ASSESS_INSTRUCTIONS,
  ASSESS_SCHEMA,
  EVAL_SYSTEMS,
  LEVEL_PROFILES,
  PLACEMENT_INSTRUCTIONS,
  PLACEMENT_SCHEMA,
  resolveLevelProfile,
  normalizeLevelCode,
  LANGS,
  type EvalSystem,
  type LangCode,
  type LevelProfile,
} from "./prompt.ts";
import type { AssessmentPayload, PlacementPayload } from "./db.ts";
import * as db from "./db.ts";
import { extractOutputText } from "./coach.ts";
import { coachPrice, textHeaders, type AppConfig } from "./config.ts";
import { logError } from "./logger.ts";

function roundToStep(n: number, step: number): number {
  return Math.round(n / step) * step;
}

export interface RetryOptions {
  /** Total attempts (including the first). Default 3. */
  attempts?: number;
  /** Initial backoff delay before retry #1. Default 800ms. */
  baseDelayMs?: number;
  /** Upper bound for any single delay. Default 5000ms. */
  maxDelayMs?: number;
  /** Decide whether an error may be retried. */
  isRetryable?: (err: unknown) => boolean;
  /** Called after a failure, before sleeping; attempt is the 1-based failed attempt number. */
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
}

/** Default retryability: network failures and transient HTTP statuses only. */
export function isRetryableError(err: unknown): boolean {
  if (!err) return false;
  const e = err as { status?: unknown; name?: unknown; message?: unknown; code?: unknown };
  if (typeof e.status === "number" && Number.isFinite(e.status) && e.status > 0) {
    return e.status === 408 || e.status === 425 || e.status === 429 || (e.status >= 500 && e.status <= 599);
  }
  const name = typeof e.name === "string" ? e.name : "";
  if (name === "AbortError" || name === "TimeoutError") return true;
  const msg = typeof e.message === "string" ? e.message : String(err ?? "");
  const code = typeof e.code === "string" ? e.code : "";
  // Only network-ish messages (incl. fetch's TypeError("fetch failed")); plain TypeErrors must not retry.
  return /fetch failed|failed to fetch|network|socket|timeout|timed out|aborted|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE/i.test(
    `${msg} ${code}`,
  );
}

/**
 * Run `fn` with bounded retries. Backoff is exponential (baseDelayMs * 2^(attempt-1),
 * capped at maxDelayMs) plus up to 20% positive jitter, itself capped at maxDelayMs.
 * Non-retryable errors (default: HTTP 4xx other than 408/425/429) throw immediately.
 */
export async function withRetries<T>(
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const finite = (v: unknown, fallback: number): number =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;
  const attempts = Math.max(1, Math.floor(finite(opts.attempts, 3)));
  const baseDelayMs = Math.max(0, finite(opts.baseDelayMs, 800));
  const maxDelayMs = Math.max(0, finite(opts.maxDelayMs, 5000));
  const isRetryable = opts.isRetryable ?? isRetryableError;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt >= attempts || !isRetryable(err)) throw err;
      const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const ra = (err as { retryAfterMs?: unknown })?.retryAfterMs;
      const retryAfter = typeof ra === "number" && Number.isFinite(ra) && ra > 0 ? ra : null;
      const delayMs = Math.min(
        maxDelayMs,
        retryAfter !== null ? Math.max(exp, retryAfter) : Math.round(exp * (1 + Math.random() * 0.2)),
      );
      try { opts.onRetry?.(err, attempt, delayMs); } catch { /* callback must not break retry */ }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Validate / normalise a raw assessment object against the level profile. */
export function parseAssessment(raw: unknown, profile: LevelProfile): AssessmentPayload | null {
  let obj: any = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      const m = raw.match(/\{[\s\S]*\}/);
      if (!m) return null;
      try { obj = JSON.parse(m[0]); } catch { return null; }
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const { scaleMax, step, threshold } = profile.passRule;
  const rubricByKey = new Map(profile.rubric.map((r) => [r.key, r]));
  const criteriaRaw: any[] = Array.isArray(obj.criteria) ? obj.criteria : [];
  const criteria: AssessmentPayload["criteria"] = [];
  for (const c of criteriaRaw) {
    if (!c || typeof c !== "object") continue;
    const key = str(c.key);
    const def = rubricByKey.get(key);
    if (!def) continue;
    let score: number | null = null;
    if (key !== "pronunciation" && typeof c.score === "number" && Number.isFinite(c.score)) {
      score = roundToStep(clamp(c.score, 0, scaleMax), step);
      if (score > scaleMax) score = scaleMax;
    }
    const evidence: string[] = Array.isArray(c.evidence)
      ? c.evidence.filter((e: unknown) => typeof e === "string" && e.trim()).map((e: string) => e.trim().slice(0, 200)).slice(0, 3)
      : [];
    criteria.push({ key, labelZh: def.labelZh, score, evidence, comment_zh: str(c.comment_zh).slice(0, 200) });
  }
  // Ensure every rubric criterion is present (in rubric order).
  const ordered: AssessmentPayload["criteria"] = [];
  for (const def of profile.rubric) {
    const found = criteria.find((c) => c.key === def.key);
    ordered.push(
      found || { key: def.key, labelZh: def.labelZh, score: null, evidence: [], comment_zh: "" },
    );
  }
  const scored = ordered.filter((c) => c.key !== "pronunciation" && typeof c.score === "number") as (AssessmentPayload["criteria"][number] & { score: number })[];
  if (!scored.length) return null;
  let overallScore = scored.reduce((a, c) => a + c.score, 0) / scored.length;
  overallScore = roundToStep(clamp(overallScore, 0, scaleMax), step);
  const pass = overallScore >= threshold;
  const systemInfo = EVAL_SYSTEMS[profile.system];
  const label = `${profile.labelZh} · ${pass ? "达标" : "未达标"}（${overallScore}/${scaleMax}）`;
  const levelList = systemInfo.levels;
  let estimated = str(obj.estimated_level);
  if (!levelList.includes(estimated)) {
    const mapped = normalizeLevelCode(systemInfo.lang, estimated || profile.code, profile.system);
    estimated = levelList.includes(mapped) ? mapped : profile.code;
  }
  const tcRaw = obj.tutor_compliance && typeof obj.tutor_compliance === "object" ? obj.tutor_compliance : {};
  const compliance = {
    score: clamp(Math.round(Number(tcRaw.score) || 5), 1, 5),
    violations: Array.isArray(tcRaw.violations)
      ? tcRaw.violations.filter((v: unknown) => typeof v === "string" && v.trim()).map((v: string) => v.slice(0, 160)).slice(0, 5)
      : [],
    comment_zh: str(tcRaw.comment_zh).slice(0, 200),
  };
  const list = (v: unknown, max: number): string[] =>
    Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 160)).slice(0, max) : [];
  const confidence = ["low", "medium", "high"].includes(str(obj.confidence)) ? (str(obj.confidence) as "low" | "medium" | "high") : "medium";
  return {
    criteria: ordered,
    overall: { score: overallScore, label, pass },
    estimated_level: estimated,
    tutor_compliance: compliance,
    strengths_zh: list(obj.strengths_zh, 4),
    next_steps_zh: list(obj.next_steps_zh, 4),
    confidence,
    note_zh: str(obj.note_zh) || "这是模拟评估，并非官方考试成绩。",
  };
}

/** Offline assessment for mock mode (derived from the tutor's level signals). */
export function mockAssessment(
  profile: LevelProfile,
  signals: { on: number; above: number; below: number },
  userTurns: number,
): AssessmentPayload {
  const { scaleMax, step, threshold } = profile.passRule;
  const total = signals.on + signals.above + signals.below;
  let base = threshold;
  if (total > 0) {
    const ratio = (signals.above - signals.below) / total;
    base = clamp(threshold + ratio * step * 2, 0, scaleMax);
  }
  base = roundToStep(base, step);
  const criteria: AssessmentPayload["criteria"] = profile.rubric.map((r) => ({
    key: r.key,
    labelZh: r.labelZh,
    score: r.key === "pronunciation" ? null : base,
    evidence: [],
    comment_zh: r.key === "pronunciation" ? "模拟模式不评分。" : "（模拟模式示例评分）",
  }));
  const scored = criteria.filter((c) => c.score !== null);
  const overallScore = roundToStep(scored.reduce((a, c) => a + (c.score || 0), 0) / Math.max(1, scored.length), step);
  const pass = overallScore >= threshold;
  return {
    criteria,
    overall: { score: overallScore, label: `${profile.labelZh} · ${pass ? "达标" : "未达标"}（${overallScore}/${scaleMax}）`, pass },
    estimated_level: profile.code,
    tutor_compliance: { score: 5, violations: [], comment_zh: "模拟模式：无真实对话可供检查。" },
    strengths_zh: ["（模拟模式）配置 OPENAI_API_KEY 后可获得真实评估。"],
    next_steps_zh: ["填入 Key 并重启后，完成一次真实对话即可得到评分。"],
    confidence: userTurns >= 4 ? "medium" : "low",
    note_zh: "模拟模式示例评估，并非真实评分。",
  };
}

async function callStructured(
  model: string,
  instructions: string,
  schemaName: string,
  schema: unknown,
  payload: Record<string, unknown>,
  cfg: AppConfig,
  timeoutMs = 30000,
): Promise<{ data: any; costUsd: number; model: string }> {
  const tryModel = async (m: string) => {
    const body = {
      model: m,
      instructions,
      input: JSON.stringify(payload),
      text: { format: { type: "json_schema", name: schemaName, strict: true, schema } },
      max_output_tokens: 2000,
    };
    return await withRetries(
      async () => {
        const res = await fetch(`${cfg.openaiBaseUrl}/responses`, {
          method: "POST",
          headers: textHeaders(cfg),
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          const err = new Error(`assess HTTP ${res.status}: ${errText.slice(0, 300)}`) as Error & { status?: number; retryAfterMs?: number };
          err.status = res.status;
          const ra = Number(res.headers.get("retry-after"));
          if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = ra * 1000;
          throw err;
        }
        const data = (await res.json()) as any;
        const p = coachPrice(m);
        const usage = data?.usage || {};
        const costUsd = ((usage.input_tokens || 0) * p.in + (usage.output_tokens || 0) * p.out) / 1_000_000;
        return { data, costUsd, model: m };
      },
      {
        attempts: 2,
        baseDelayMs: 800,
        maxDelayMs: 2000,
        onRetry: (err, attempt) => {
          logError("assess", err, { stage: "retry", model: m, attempt });
        },
      },
    );
  };
  try {
    return await tryModel(model);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (model !== cfg.coachModel && (status === 404 || status === 400)) {
      logError("assess", err, { stage: "fallback", model, fallbackModel: cfg.coachModel });
      return await tryModel(cfg.coachModel);
    }
    throw err;
  }
}

export interface AssessmentResult {
  payload: AssessmentPayload;
  costUsd: number;
  assessmentId: number;
}

export async function runAssessment(sessionId: string, cfg: AppConfig): Promise<AssessmentResult> {
  const detail = db.getSessionDetail(sessionId);
  if (!detail) throw new Error("会话不存在");
  const learnerTurns = detail.turns.filter((t) => t.role === "user" && t.text && t.text !== "（未能识别）");
  if (!learnerTurns.length) throw new Error("本会话没有可评估的学习者发言");
  const lang = (detail.target_lang in LANGS ? detail.target_lang : "en") as LangCode;
  const profile = resolveLevelProfile(lang, detail.level, detail.eval_system || undefined);
  const systemInfo = EVAL_SYSTEMS[profile.system];
  const transcript: { learner: string; tutor: string }[] = [];
  for (let i = 0; i < detail.turns.length; i++) {
    const t = detail.turns[i];
    if (t.role !== "user") continue;
    const next = detail.turns[i + 1];
    transcript.push({
      learner: t.text,
      tutor: next && next.role === "assistant" ? next.text : "",
    });
  }
  const payload = {
    evaluation_framework: {
      system: profile.system,
      name: systemInfo.name,
      nameZh: systemInfo.nameZh,
      scale: { max: systemInfo.scaleMax, step: systemInfo.scaleStep, pass_threshold: systemInfo.passThreshold },
      note_zh: systemInfo.noteZh,
      criteria: systemInfo.criteria,
    },
    target_level: {
      code: profile.code,
      label: profile.label,
      labelZh: profile.labelZh,
      cefr: profile.cefr,
      target_description_zh: profile.targetZh,
    },
    rubric: profile.rubric.map((r) => ({ key: r.key, labelZh: r.labelZh, descriptor_zh: r.descriptorZh })),
    level_contract: profile.contract,
    pass_rule: profile.passRule,
    available_levels: systemInfo.levels.map((code) => {
      const p = LEVEL_PROFILES[code];
      return { code, label: p?.label || code, labelZh: p?.labelZh || "", cefr: p?.cefr || "" };
    }),
    transcript,
    learner_turn_count: learnerTurns.length,
  };
  const { data, costUsd } = await callStructured(
    cfg.assessModel,
    ASSESS_INSTRUCTIONS,
    "assessment_report",
    ASSESS_SCHEMA,
    payload,
    cfg,
  );
  const parsed = parseAssessment(extractOutputText(data), profile);
  if (!parsed) {
    const err = new Error("评估结果无法解析") as Error & { costUsd?: number };
    err.costUsd = costUsd; // the model call succeeded and was billed
    throw err;
  }
  const assessmentId = db.addAssessment(sessionId, profile.system, profile.code, parsed);
  return { payload: parsed, costUsd, assessmentId };
}

export interface PlacementResult {
  payload: PlacementPayload;
  costUsd: number;
  placementId: number;
}

export async function runPlacement(
  transcript: { role: string; text: string }[],
  lang: LangCode,
  evalSystem: EvalSystem,
  cfg: AppConfig,
  sessionId: string | null = null,
): Promise<PlacementResult> {
  const systemInfo = EVAL_SYSTEMS[evalSystem];
  const learner = transcript.filter((t) => t.role === "user" && t.text && t.text.trim());
  if (learner.length < 2) throw new Error("定级对话太短：至少需要 2 轮学习者发言");
  const payload = {
    target_language: LANGS[lang]?.name || lang,
    evaluation_system: evalSystem,
    system_note_zh: systemInfo.noteZh,
    levels: systemInfo.levels.map((code) => {
      const p = LEVEL_PROFILES[code];
      return {
        code,
        label: p?.label || code,
        labelZh: p?.labelZh || "",
        cefr: p?.cefr || "",
        target_description_zh: p?.targetZh || "",
      };
    }),
    transcript: transcript.map((t) => ({ role: t.role, text: t.text })),
    output_language_for_explanations: "Simplified Chinese",
  };
  const { data, costUsd } = await callStructured(
    cfg.assessModel,
    PLACEMENT_INSTRUCTIONS,
    "placement_report",
    PLACEMENT_SCHEMA,
    payload,
    cfg,
  );
  let obj: any = null;
  try {
    obj = JSON.parse(extractOutputText(data));
  } catch {
    const raw = extractOutputText(data);
    const m = raw.match(/\{[\s\S]*\}/);
    try { obj = m ? JSON.parse(m[0]) : null; } catch { obj = null; }
  }
  if (!obj || typeof obj !== "object") throw new Error("定级结果无法解析");
  const valid = (code: unknown): string => {
    const c = String(code || "");
    return systemInfo.levels.includes(c) ? c : normalizeLevelCode(lang, c || "B1", evalSystem);
  };
  const parsed: PlacementPayload = {
    estimated_level: valid(obj.estimated_level),
    recommended_level: valid(obj.recommended_level || obj.estimated_level),
    confidence: ["low", "medium", "high"].includes(obj.confidence) ? obj.confidence : "medium",
    summary_zh: typeof obj.summary_zh === "string" ? obj.summary_zh : "",
    rationale_zh: Array.isArray(obj.rationale_zh) ? obj.rationale_zh.filter((x: unknown) => typeof x === "string").slice(0, 4) : [],
  };
  const placementId = db.addPlacement(sessionId, evalSystem, parsed);
  return { payload: parsed, costUsd, placementId };
}
