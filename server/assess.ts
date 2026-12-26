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
  timeoutMs = 60000,
): Promise<{ data: any; costUsd: number; model: string }> {
  const tryModel = async (m: string) => {
    const body = {
      model: m,
      instructions,
      input: JSON.stringify(payload),
      text: { format: { type: "json_schema", name: schemaName, strict: true, schema } },
      max_output_tokens: 2000,
    };
    const res = await fetch(`${cfg.openaiBaseUrl}/responses`, {
      method: "POST",
      headers: textHeaders(cfg),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const err = new Error(`assess HTTP ${res.status}: ${errText.slice(0, 300)}`) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    const data = (await res.json()) as any;
    const p = coachPrice(m);
    const usage = data?.usage || {};
    const costUsd = ((usage.input_tokens || 0) * p.in + (usage.output_tokens || 0) * p.out) / 1_000_000;
    return { data, costUsd, model: m };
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
  if (!parsed) throw new Error("评估结果无法解析");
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
