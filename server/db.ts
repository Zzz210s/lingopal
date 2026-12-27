import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.ts";
import {
  LANGS,
  SCENARIOS,
  LEVEL_PROFILES,
  EVAL_SYSTEMS,
  systemsForLang,
  normalizeLevelCode,
  type EvalSystem,
} from "./prompt.ts";

export interface Settings {
  targetLang: string;
  variant: string;
  evalSystem: EvalSystem;
  level: string;
  scenario: string;
  mode: "immersion" | "scaffold";
  voice: string;
  speed: number;
  sessionMinutes: number;
  dailyMinutes: number;
  dailyBudgetUsd: number;
  activeDocId: string;
  /** TTS engine for the local voice pipeline: kokoro | edge | xtts. */
  ttsEngine: string;
  /** TTS voice id ("" = engine default for the target language). */
  ttsVoice: string;
  /** Dialogue model override for text/local modes ("" = COACH_MODEL from .env). */
  llmModel: string;
  /** XTTS voice profile id (clone reference or fine-tuned model), "" = none. */
  voiceProfileId: string;
  /** Local mode endpoint silence: ms of silence that ends the learner's utterance (150–1500). */
  vadSilenceMs: number;
  /** TTS delivery for local/text voice modes: whole = synthesize full reply (smoothest) | stream = low first-chunk latency. */
  ttsMode: "whole" | "stream";
  /** Barge-in: off = half-duplex (ignore mic while AI speaks) | auto = strict automatic barge-in. */
  bargeIn: "off" | "auto";
}

export interface SessionRow {
  id: string;
  target_lang: string;
  variant: string;
  level: string;
  eval_system: string | null;
  doc_id: string | null;
  scenario: string;
  mode: string;
  provider: string;
  model: string;
  voice: string;
  speed: number;
  started_at: string;
  ended_at: string | null;
  cost_usd: number;
  status: string;
  summary: string | null;
}

export interface TurnRow {
  id: number;
  session_id: string;
  idx: number;
  role: "user" | "assistant";
  text: string;
  interrupted: number;
  audio_ms: number;
  ts: string;
}

export interface CoachRow {
  id: number;
  session_id: string;
  turn_id: number;
  original: string;
  corrections_json: string;
  translation_zh: string;
  new_vocab_json: string;
  next_hint_zh: string;
  created_at: string;
}

export interface CoachReport {
  corrections: { original: string; corrected: string; type: string; explanation_zh: string }[];
  translation_zh: string;
  new_vocab: { term: string; pos: string; meaning_zh: string; example: string }[];
  next_hint_zh: string;
  level_signal?: "on" | "above" | "below";
  kp_used?: { id: number; ok: boolean }[];
}

export interface DocRow {
  id: string;
  title: string;
  filename: string;
  mime: string;
  size_bytes: number;
  char_count: number;
  lang: string;
  status: string;
  progress_done: number;
  progress_total: number;
  kp_count: number;
  cost_usd: number;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface KpRow {
  id: number;
  doc_id: string;
  seq: number;
  kind: string;
  term: string;
  meaning_zh: string;
  example: string;
  note: string;
  level_hint: string;
  source_chunk_idx: number | null;
  source_quote: string;
}

export interface KpStateRow {
  kp_id: number;
  doc_id: string;
  status: number;
  exposures: number;
  attempts: number;
  productions: number;
  last_seen: string | null;
  last_ok: number | null;
  sessions_seen: string;
  next_review: string | null;
}

export interface KpWithState extends KpRow {
  status: number;
  exposures: number;
  attempts: number;
  productions: number;
  last_seen: string | null;
  last_ok: number | null;
  sessions_seen: string[];
  next_review: string | null;
}

export interface DocCoverage {
  total: number;
  mastered: number;
  learning: number;
  unseen: number;
}

export interface AssessmentPayload {
  criteria: { key: string; labelZh: string; score: number | null; evidence: string[]; comment_zh: string }[];
  overall: { score: number; label: string; pass: boolean };
  estimated_level: string;
  tutor_compliance: { score: number; violations: string[]; comment_zh: string };
  strengths_zh: string[];
  next_steps_zh: string[];
  confidence: "low" | "medium" | "high";
  note_zh: string;
}

export interface PlacementPayload {
  estimated_level: string;
  recommended_level: string;
  confidence: "low" | "medium" | "high";
  summary_zh: string;
  rationale_zh: string[];
}

export const SCHEMA_VERSION = 2;

let db: DatabaseSync | null = null;
let currentDbFile: string | null = null;

function ensureColumn(d: DatabaseSync, table: string, column: string, decl: string): void {
  const cols = d.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    d.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}

function migrateToV1(d: DatabaseSync): void {
  d.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      target_lang TEXT NOT NULL,
      variant TEXT NOT NULL,
      level TEXT NOT NULL,
      scenario TEXT NOT NULL,
      mode TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      voice TEXT NOT NULL,
      speed REAL NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      cost_usd REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      summary TEXT,
      eval_system TEXT,
      doc_id TEXT
    );
    CREATE TABLE IF NOT EXISTS turns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      role TEXT NOT NULL,
      text TEXT NOT NULL,
      interrupted INTEGER NOT NULL DEFAULT 0,
      audio_ms INTEGER NOT NULL DEFAULT 0,
      ts TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS coaches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      turn_id INTEGER NOT NULL,
      original TEXT NOT NULL,
      corrections_json TEXT NOT NULL,
      translation_zh TEXT NOT NULL,
      new_vocab_json TEXT NOT NULL,
      next_hint_zh TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vocab (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term TEXT NOT NULL,
      lang TEXT NOT NULL,
      pos TEXT,
      meaning_zh TEXT,
      example TEXT,
      first_seen TEXT NOT NULL,
      UNIQUE(term, lang)
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS docs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      char_count INTEGER NOT NULL DEFAULT 0,
      lang TEXT NOT NULL DEFAULT 'other',
      status TEXT NOT NULL DEFAULT 'pending',
      progress_done INTEGER NOT NULL DEFAULT 0,
      progress_total INTEGER NOT NULL DEFAULT 0,
      kp_count INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS doc_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      text TEXT NOT NULL,
      char_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS kp (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL,
      term TEXT NOT NULL,
      meaning_zh TEXT NOT NULL DEFAULT '',
      example TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      level_hint TEXT NOT NULL DEFAULT '',
      source_chunk_idx INTEGER,
      source_quote TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS kp_state (
      kp_id INTEGER PRIMARY KEY,
      doc_id TEXT NOT NULL,
      status INTEGER NOT NULL DEFAULT 0,
      exposures INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      productions INTEGER NOT NULL DEFAULT 0,
      last_seen TEXT,
      last_ok INTEGER,
      sessions_seen TEXT NOT NULL DEFAULT '[]',
      next_review TEXT
    );
    CREATE TABLE IF NOT EXISTS assessments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      system TEXT,
      level_code TEXT,
      payload_json TEXT NOT NULL,
      overall_score REAL,
      estimated_level TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS placements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      system TEXT,
      estimated_level TEXT,
      recommended_level TEXT,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS voice_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref_wav TEXT,
      corpus_dir TEXT,
      model_dir TEXT,
      status TEXT NOT NULL DEFAULT 'ready',
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_turns_session ON turns(session_id, idx);
    CREATE INDEX IF NOT EXISTS idx_coaches_session ON coaches(session_id, turn_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_doc ON doc_chunks(doc_id, idx);
    CREATE INDEX IF NOT EXISTS idx_kp_doc ON kp(doc_id, seq);
    CREATE INDEX IF NOT EXISTS idx_kpstate_doc ON kp_state(doc_id, status);
    CREATE INDEX IF NOT EXISTS idx_assess_session ON assessments(session_id);
  `);
  ensureColumn(d, "sessions", "eval_system", "TEXT");
  ensureColumn(d, "sessions", "doc_id", "TEXT");
}

function migrateToV2(d: DatabaseSync): void {
  d.exec(`
    CREATE TABLE IF NOT EXISTS kp_embeddings (
      kp_id INTEGER PRIMARY KEY,
      doc_id TEXT NOT NULL,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vec BLOB NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_kpemb_doc ON kp_embeddings(doc_id, model);
  `);
}

function runMigrations(d: DatabaseSync): void {
  const row = d.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  const current = Number(row?.user_version ?? 0) || 0;
  if (current >= SCHEMA_VERSION) {
    ensureColumn(d, "sessions", "eval_system", "TEXT");
    ensureColumn(d, "sessions", "doc_id", "TEXT");
    return;
  }
  d.exec("BEGIN IMMEDIATE");
  try {
    if (current < 1) migrateToV1(d);
    if (current < 2) migrateToV2(d);
    ensureColumn(d, "sessions", "eval_system", "TEXT");
    ensureColumn(d, "sessions", "doc_id", "TEXT");
    d.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
    d.exec("COMMIT");
  } catch (err) {
    try {
      d.exec("ROLLBACK");
    } catch {
      /* ignore rollback failure */
    }
    throw err;
  }
}

export function initDb(file?: string): DatabaseSync {
  if (db) return db;
  const dir = path.join(ROOT, "data");
  fs.mkdirSync(dir, { recursive: true });
  const dbFile = file || path.join(dir, "app.db");
  if (dbFile !== ":memory:") fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const d = new DatabaseSync(dbFile);
  try {
    d.exec("PRAGMA journal_mode = WAL;");
    runMigrations(d);
  } catch (err) {
    try {
      d.close();
    } catch {
      /* ignore close failure */
    }
    throw err;
  }
  db = d;
  currentDbFile = dbFile;
  return db;
}

export function getDbFilePath(): string {
  return currentDbFile || path.join(ROOT, "data", "app.db");
}

/** Consistent snapshot of the live DB (includes WAL contents) written to `file`. */
export function backupTo(file: string): void {
  getDb().prepare("VACUUM INTO ?").run(path.resolve(file));
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
  currentDbFile = null;
}

function getDb(): DatabaseSync {
  if (!db) initDb();
  return db!;
}

/** 每个语言唯一的默认评价体系 / 水平 / 变体（v0.9 起用户不再配置这些选项）。 */
export const LANG_DEFAULTS: Record<string, { variant: string; evalSystem: EvalSystem; level: string }> = {
  en: { variant: "en-US", evalSystem: "ielts", level: "ielts-6.0" },
  es: { variant: "es-ES", evalSystem: "dele", level: "dele-a2" },
};

export function defaultSettings(cfgVoice: string, cfgSpeed: number): Settings {
  const ld = LANG_DEFAULTS.es;
  return {
    targetLang: "es",
    variant: ld.variant,
    evalSystem: ld.evalSystem,
    level: ld.level,
    scenario: "free_talk",
    mode: "immersion",
    voice: cfgVoice,
    speed: cfgSpeed,
    sessionMinutes: 15,
    dailyMinutes: 30,
    dailyBudgetUsd: 3,
    activeDocId: "",
    ttsEngine: "kokoro",
    ttsVoice: "",
    llmModel: "",
    voiceProfileId: "",
    vadSilenceMs: 350,
    ttsMode: "whole",
    bargeIn: "off",
  };
}

function systemsOf(lang: string): EvalSystem[] {
  return systemsForLang(lang as any) as EvalSystem[];
}

function firstLevelOf(system: string): string | null {
  const info = (EVAL_SYSTEMS as Record<string, { levels?: string[] } | undefined>)[system];
  const first = info?.levels?.[0];
  return typeof first === "string" && first ? first : null;
}

/** Make sure evalSystem/level/variant are coherent with targetLang (also migrates legacy CEFR values). */
export function coerceSettings(s: Settings): Settings {
  const out: Settings = { ...s };
  if (!LANGS[out.targetLang]) out.targetLang = "es";
  const ld = LANG_DEFAULTS[out.targetLang] || LANG_DEFAULTS.es;
  const langDef = LANGS[out.targetLang];
  if (!langDef.variants.some((v) => v.code === out.variant)) out.variant = langDef.defaultVariant;
  if (typeof out.activeDocId !== "string") out.activeDocId = "";
  if (!["kokoro", "edge", "xtts"].includes(out.ttsEngine)) out.ttsEngine = "kokoro";
  if (typeof out.ttsVoice !== "string") out.ttsVoice = "";
  if (typeof out.llmModel !== "string") out.llmModel = "";
  if (typeof out.voiceProfileId !== "string") out.voiceProfileId = "";
  // v0.9：除「练习语言 + 音色」外，其余选项不再对外配置，统一使用固定默认值。
  out.variant = ld.variant;
  out.evalSystem = ld.evalSystem;
  out.level = ld.level;
  out.scenario = "free_talk";
  out.mode = "immersion";
  out.speed = 1;
  out.sessionMinutes = 15;
  out.voice = "marin";
  out.llmModel = "";
  out.vadSilenceMs = 350;
  out.ttsMode = "whole";
  out.bargeIn = "off";
  return out;
}

export function getSettings(defaults: Settings): Settings {
  const rows = getDb().prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
  const out: Settings = { ...defaults };
  for (const r of rows) {
    try {
      const v = JSON.parse(r.value);
      if (r.key in out) (out as unknown as Record<string, unknown>)[r.key] = v;
    } catch {
      /* ignore corrupt value */
    }
  }
  return coerceSettings(out);
}

const ALLOWED_MODES = ["immersion", "scaffold"];

export function validateSettingsPatch(patch: Record<string, unknown>, base: Settings): Settings {
  const out: Settings = { ...base };
  const num = (v: unknown, min: number, max: number): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  };
  if (typeof patch.targetLang === "string" && LANGS[patch.targetLang]) {
    if (patch.targetLang !== out.targetLang) {
      const ld = LANG_DEFAULTS[patch.targetLang] || LANG_DEFAULTS.es;
      out.evalSystem = ld.evalSystem;
      out.level = ld.level;
      out.variant = ld.variant;
    }
    out.targetLang = patch.targetLang;
  }
  const ld = LANG_DEFAULTS[out.targetLang] || LANG_DEFAULTS.es;
  const systems = systemsOf(out.targetLang);
  if (typeof patch.evalSystem === "string" && systems.includes(patch.evalSystem as EvalSystem)) {
    out.evalSystem = patch.evalSystem as EvalSystem;
    const prof = LEVEL_PROFILES[out.level];
    if (!prof || prof.system !== out.evalSystem) {
      out.level = normalizeLevelCode(out.targetLang as any, prof?.cefr ?? out.level, out.evalSystem);
    }
  } else if (!systems.includes(out.evalSystem)) {
    out.evalSystem = ld.evalSystem;
    if (!LEVEL_PROFILES[out.level] || LEVEL_PROFILES[out.level].system !== out.evalSystem) out.level = ld.level;
  }
  if (typeof patch.level === "string") {
    const raw = patch.level.trim();
    const prof = LEVEL_PROFILES[raw];
    if (prof && systems.includes(prof.system as EvalSystem)) {
      out.level = prof.code;
      out.evalSystem = prof.system as EvalSystem;
    } else {
      // Legacy CEFR value or unknown: map to the current system.
      let mapped = normalizeLevelCode(out.targetLang as any, raw, out.evalSystem);
      const p2 = LEVEL_PROFILES[mapped];
      if (p2 && systems.includes(p2.system as EvalSystem)) {
        out.level = mapped;
        out.evalSystem = p2.system as EvalSystem;
      } else {
        const first = firstLevelOf(out.evalSystem);
        if (first) out.level = first;
      }
    }
  }
  const langDef = LANGS[out.targetLang];
  if (typeof patch.variant === "string" && langDef.variants.some((v) => v.code === patch.variant)) {
    out.variant = patch.variant;
  }
  // Keep the variant valid for the (possibly switched) language.
  if (!langDef.variants.some((v) => v.code === out.variant)) out.variant = langDef.defaultVariant;
  if (typeof patch.scenario === "string" && SCENARIOS.some((s) => s.id === patch.scenario)) out.scenario = patch.scenario;
  if (typeof patch.mode === "string" && ALLOWED_MODES.includes(patch.mode)) out.mode = patch.mode as Settings["mode"];
  if (typeof patch.voice === "string" && /^[a-zA-Z0-9_-]{2,30}$/.test(patch.voice)) out.voice = patch.voice;
  const sp = num(patch.speed, 0.25, 1.5);
  if (sp !== null) out.speed = sp;
  const sm = num(patch.sessionMinutes, 1, 50);
  if (sm !== null) out.sessionMinutes = Math.round(sm);
  const dm = num(patch.dailyMinutes, 1, 600);
  if (dm !== null) out.dailyMinutes = Math.round(dm);
  const budget = num(patch.dailyBudgetUsd, 0, 1000);
  if (budget !== null) out.dailyBudgetUsd = budget;
  if (typeof patch.activeDocId === "string") {
    const id = patch.activeDocId.trim();
    if (id === "" || /^[A-Za-z0-9-]{1,64}$/.test(id)) out.activeDocId = id;
  }
  if (typeof patch.ttsEngine === "string" && ["kokoro", "edge", "xtts"].includes(patch.ttsEngine)) {
    out.ttsEngine = patch.ttsEngine;
  }
  if (typeof patch.ttsVoice === "string" && patch.ttsVoice.length <= 80) out.ttsVoice = patch.ttsVoice.trim();
  if (typeof patch.llmModel === "string" && /^[a-zA-Z0-9._:-]{0,80}$/.test(patch.llmModel.trim())) {
    out.llmModel = patch.llmModel.trim();
  }
  if (typeof patch.voiceProfileId === "string") {
    const id = patch.voiceProfileId.trim();
    if (id === "" || /^[A-Za-z0-9-]{1,64}$/.test(id)) out.voiceProfileId = id;
  }
  const vad = num(patch.vadSilenceMs, 150, 1500);
  if (vad !== null) out.vadSilenceMs = Math.round(vad);
  if (patch.ttsMode === "whole" || patch.ttsMode === "stream") out.ttsMode = patch.ttsMode;
  if (patch.bargeIn === "off" || patch.bargeIn === "auto") out.bargeIn = patch.bargeIn;
  return coerceSettings(out);
}

export function saveSettings(s: Settings): void {
  const stmt = getDb().prepare(
    "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  for (const [k, v] of Object.entries(s)) stmt.run(k, JSON.stringify(v));
}

export function createSession(input: {
  target_lang: string;
  variant: string;
  level: string;
  eval_system?: string;
  doc_id?: string;
  scenario: string;
  mode: string;
  provider: string;
  model: string;
  voice: string;
  speed: number;
}): SessionRow {
  const row: SessionRow = {
    id: randomUUID(),
    ...input,
    eval_system: input.eval_system ?? LEVEL_PROFILES[input.level]?.system ?? null,
    doc_id: input.doc_id || null,
    started_at: new Date().toISOString(),
    ended_at: null,
    cost_usd: 0,
    status: "active",
    summary: null,
  };
  getDb()
    .prepare(
      `INSERT INTO sessions(id, target_lang, variant, level, eval_system, doc_id, scenario, mode, provider, model, voice, speed, started_at, ended_at, cost_usd, status, summary)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id, row.target_lang, row.variant, row.level, row.eval_system, row.doc_id, row.scenario, row.mode,
      row.provider, row.model, row.voice, row.speed, row.started_at, row.ended_at,
      row.cost_usd, row.status, row.summary,
    );
  return row;
}

export function getSessionRow(id: string): SessionRow | null {
  const r = getDb().prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  return r ? { ...r } : null;
}

export function endSession(id: string, status = "ended"): void {
  getDb()
    .prepare("UPDATE sessions SET ended_at = ?, status = ? WHERE id = ? AND ended_at IS NULL")
    .run(new Date().toISOString(), status, id);
}

export function addCost(id: string, usd: number): void {
  getDb().prepare("UPDATE sessions SET cost_usd = cost_usd + ? WHERE id = ?").run(usd, id);
}

export function nextTurnIdx(sessionId: string): number {
  const r = getDb().prepare("SELECT COALESCE(MAX(idx), 0) AS m FROM turns WHERE session_id = ?").get(sessionId) as { m: number };
  return (r?.m || 0) + 1;
}

export function addTurn(sessionId: string, idx: number, role: "user" | "assistant", text: string, interrupted = false, audioMs = 0): number {
  const info = getDb()
    .prepare("INSERT INTO turns(session_id, idx, role, text, interrupted, audio_ms, ts) VALUES(?, ?, ?, ?, ?, ?, ?)")
    .run(sessionId, idx, role, text, interrupted ? 1 : 0, Math.round(audioMs), new Date().toISOString());
  return Number(info.lastInsertRowid);
}

export function addCoach(sessionId: string, turnId: number, original: string, report: CoachReport): number {
  const info = getDb()
    .prepare(
      `INSERT INTO coaches(session_id, turn_id, original, corrections_json, translation_zh, new_vocab_json, next_hint_zh, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      sessionId, turnId, original,
      JSON.stringify(report.corrections || []),
      report.translation_zh || "",
      JSON.stringify(report.new_vocab || []),
      report.next_hint_zh || "",
      new Date().toISOString(),
    );
  return Number(info.lastInsertRowid);
}

export function addVocab(term: string, lang: string, pos: string, meaningZh: string, example: string): void {
  getDb()
    .prepare(
      `INSERT INTO vocab(term, lang, pos, meaning_zh, example, first_seen) VALUES(?, ?, ?, ?, ?, ?)
       ON CONFLICT(term, lang) DO NOTHING`,
    )
    .run(term, lang, pos, meaningZh, example, new Date().toISOString());
}

/* ------------------------------------------------------------------ */
/* Documents & knowledge points                                         */
/* ------------------------------------------------------------------ */

export function createDoc(input: { title: string; filename: string; mime: string; size_bytes: number; char_count: number }): DocRow {
  const now = new Date().toISOString();
  const row: DocRow = {
    id: randomUUID(),
    title: input.title,
    filename: input.filename,
    mime: input.mime,
    size_bytes: input.size_bytes,
    char_count: input.char_count,
    lang: "other",
    status: "pending",
    progress_done: 0,
    progress_total: 0,
    kp_count: 0,
    cost_usd: 0,
    error: null,
    created_at: now,
    updated_at: now,
  };
  getDb()
    .prepare(
      `INSERT INTO docs(id, title, filename, mime, size_bytes, char_count, lang, status, progress_done, progress_total, kp_count, cost_usd, error, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(row.id, row.title, row.filename, row.mime, row.size_bytes, row.char_count, row.lang, row.status, row.progress_done, row.progress_total, row.kp_count, row.cost_usd, row.error, row.created_at, row.updated_at);
  return row;
}

export function getDocRow(id: string): DocRow | null {
  const r = getDb().prepare("SELECT * FROM docs WHERE id = ?").get(id) as DocRow | undefined;
  return r ? { ...r } : null;
}

export function listDocs(): (DocRow & { coverage: DocCoverage })[] {
  const rows = getDb().prepare("SELECT * FROM docs ORDER BY created_at DESC").all() as unknown as DocRow[];
  return rows.map((r) => ({ ...r, coverage: getDocCoverage(r.id) }));
}

export function updateDoc(id: string, patch: Partial<Pick<DocRow, "status" | "lang" | "progress_done" | "progress_total" | "kp_count" | "cost_usd" | "error">>): void {
  const cur = getDocRow(id);
  if (!cur) return;
  const next = { ...cur, ...patch, updated_at: new Date().toISOString() };
  getDb()
    .prepare("UPDATE docs SET status = ?, lang = ?, progress_done = ?, progress_total = ?, kp_count = ?, cost_usd = ?, error = ?, updated_at = ? WHERE id = ?")
    .run(next.status, next.lang, next.progress_done, next.progress_total, next.kp_count, next.cost_usd, next.error, next.updated_at, id);
}

export function addDocChunks(docId: string, chunks: string[]): void {
  const stmt = getDb().prepare("INSERT INTO doc_chunks(doc_id, idx, text, char_count) VALUES(?, ?, ?, ?)");
  chunks.forEach((text, idx) => stmt.run(docId, idx, text, text.length));
}

export function listDocChunks(docId: string): { idx: number; text: string }[] {
  return getDb().prepare("SELECT idx, text FROM doc_chunks WHERE doc_id = ? ORDER BY idx ASC").all(docId) as unknown as { idx: number; text: string }[];
}

export function addKps(
  docId: string,
  items: { kind: string; term: string; meaning_zh: string; example: string; note: string; level_hint: string; source_chunk_idx?: number | null; source_quote?: string }[],
): number {
  const d = getDb();
  const stmt = d.prepare(
    `INSERT INTO kp(doc_id, seq, kind, term, meaning_zh, example, note, level_hint, source_chunk_idx, source_quote)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stStmt = d.prepare("INSERT OR IGNORE INTO kp_state(kp_id, doc_id, status) VALUES(?, ?, 0)");
  const maxRow = d.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM kp WHERE doc_id = ?").get(docId) as { m: number };
  let seq = maxRow?.m || 0;
  let added = 0;
  for (const it of items) {
    seq += 1;
    const info = stmt.run(docId, seq, it.kind, it.term, it.meaning_zh || "", it.example || "", it.note || "", it.level_hint || "", it.source_chunk_idx ?? null, it.source_quote || "");
    stStmt.run(Number(info.lastInsertRowid), docId);
    added += 1;
  }
  if (added > 0) {
    const c = d.prepare("SELECT COUNT(*) AS n FROM kp WHERE doc_id = ?").get(docId) as { n: number };
    d.prepare("UPDATE docs SET kp_count = ?, updated_at = ? WHERE id = ?").run(c?.n || 0, new Date().toISOString(), docId);
  }
  return added;
}

function parseKpWithState(r: any): KpWithState {
  let seen: string[] = [];
  try {
    const v = JSON.parse(r.sessions_seen || "[]");
    if (Array.isArray(v)) seen = v.map(String);
  } catch { /* ignore */ }
  return {
    id: r.id,
    doc_id: r.doc_id,
    seq: r.seq,
    kind: r.kind,
    term: r.term,
    meaning_zh: r.meaning_zh || "",
    example: r.example || "",
    note: r.note || "",
    level_hint: r.level_hint || "",
    source_chunk_idx: r.source_chunk_idx ?? null,
    source_quote: r.source_quote || "",
    status: r.status ?? 0,
    exposures: r.exposures ?? 0,
    attempts: r.attempts ?? 0,
    productions: r.productions ?? 0,
    last_seen: r.last_seen ?? null,
    last_ok: r.last_ok ?? null,
    sessions_seen: seen,
    next_review: r.next_review ?? null,
  };
}

export function listKps(docId: string): KpWithState[] {
  const rows = getDb()
    .prepare(
      `SELECT kp.*, ks.status, ks.exposures, ks.attempts, ks.productions, ks.last_seen, ks.last_ok, ks.sessions_seen, ks.next_review
       FROM kp LEFT JOIN kp_state ks ON ks.kp_id = kp.id
       WHERE kp.doc_id = ? ORDER BY kp.seq ASC`,
    )
    .all(docId) as any[];
  return rows.map(parseKpWithState);
}

export function getDocDetail(id: string): (DocRow & { coverage: DocCoverage; chunk_count: number; kps: KpWithState[] }) | null {
  const doc = getDocRow(id);
  if (!doc) return null;
  const chunkCount = (getDb().prepare("SELECT COUNT(*) AS n FROM doc_chunks WHERE doc_id = ?").get(id) as { n: number })?.n || 0;
  return {
    ...doc,
    coverage: getDocCoverage(id),
    chunk_count: chunkCount,
    kps: listKps(id),
  };
}

export function getDocCoverage(docId: string): DocCoverage {
  const rows = getDb()
    .prepare(
      `SELECT ks.status, COUNT(*) AS n FROM kp LEFT JOIN kp_state ks ON ks.kp_id = kp.id WHERE kp.doc_id = ? GROUP BY ks.status`,
    )
    .all(docId) as { status: number | null; n: number }[];
  let total = 0, mastered = 0, learning = 0, unseen = 0;
  for (const r of rows) {
    const n = Number(r.n) || 0;
    total += n;
    const st = r.status ?? 0;
    if (st >= 4) mastered += n;
    else if (st >= 1) learning += n;
    else unseen += n;
  }
  return { total, mastered, learning, unseen };
}

/* ------------------------------------------------------------------ */
/* Knowledge point embeddings (v2)                                      */
/* ------------------------------------------------------------------ */

function blobToFloat32(blob: unknown): Float32Array {
  let bytes: Uint8Array | null = null;
  if (blob instanceof Uint8Array) bytes = blob;
  else if (typeof blob === "string" && blob.length > 0) {
    try {
      bytes = Buffer.from(blob, "base64");
    } catch {
      bytes = null;
    }
  }
  if (!bytes) return new Float32Array(0);
  const n = Math.floor(bytes.byteLength / 4);
  const out = new Float32Array(n);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < n; i++) out[i] = dv.getFloat32(i * 4, true);
  return out;
}

function float32ToBlob(vec: Float32Array): Buffer {
  const out = Buffer.alloc(vec.length * 4);
  for (let i = 0; i < vec.length; i++) {
    const v = Number.isFinite(vec[i]) ? vec[i] : 0;
    out.writeFloatLE(v, i * 4);
  }
  return out;
}

export function getKpEmbeddings(docId: string, model: string): { kp_id: number; vec: Float32Array }[] {
  const rows = getDb()
    .prepare("SELECT kp_id, vec FROM kp_embeddings WHERE doc_id = ? AND model = ? ORDER BY kp_id ASC")
    .all(docId, model) as { kp_id: number; vec: unknown }[];
  return rows.map((r) => ({ kp_id: Number(r.kp_id), vec: blobToFloat32(r.vec) }));
}

export function upsertKpEmbeddings(
  docId: string,
  model: string,
  rows: { kp_id: number; vec: Float32Array }[],
): void {
  if (!rows || rows.length === 0) return;
  const d = getDb();
  const now = new Date().toISOString();
  const stmt = d.prepare(
    `INSERT INTO kp_embeddings(kp_id, doc_id, model, dim, vec, updated_at) VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(kp_id) DO UPDATE SET doc_id = excluded.doc_id, model = excluded.model, dim = excluded.dim, vec = excluded.vec, updated_at = excluded.updated_at`,
  );
  d.exec("BEGIN IMMEDIATE");
  try {
    for (const r of rows) {
      if (!r || typeof r.kp_id !== "number" || !Number.isFinite(r.kp_id)) continue;
      const vec = r.vec instanceof Float32Array ? r.vec : Float32Array.from(r.vec as ArrayLike<number>);
      stmt.run(r.kp_id, docId, model, vec.length, float32ToBlob(vec), now);
    }
    d.exec("COMMIT");
  } catch (err) {
    try {
      d.exec("ROLLBACK");
    } catch {
      /* ignore rollback failure */
    }
    throw err;
  }
}

export function deleteDoc(id: string): boolean {
  const d = getDb();
  const doc = getDocRow(id);
  if (!doc) return false;
  d.prepare("DELETE FROM kp_state WHERE doc_id = ?").run(id);
  d.prepare("DELETE FROM kp_embeddings WHERE doc_id = ?").run(id);
  d.prepare("DELETE FROM kp WHERE doc_id = ?").run(id);
  d.prepare("DELETE FROM doc_chunks WHERE doc_id = ?").run(id);
  d.prepare("DELETE FROM docs WHERE id = ?").run(id);
  return true;
}

/** Focus window: least-practised points first; mastered points only when review is due. */
export function getKpWindow(docId: string, limit = 7): KpWithState[] {
  const now = new Date().toISOString();
  const rows = getDb()
    .prepare(
      `SELECT kp.*, ks.status, ks.exposures, ks.attempts, ks.productions, ks.last_seen, ks.last_ok, ks.sessions_seen, ks.next_review
       FROM kp JOIN kp_state ks ON ks.kp_id = kp.id
       WHERE kp.doc_id = ? AND (COALESCE(ks.status, 0) < 4 OR (ks.next_review IS NOT NULL AND ks.next_review <= ?))
       ORDER BY COALESCE(ks.status, 0) ASC, COALESCE(ks.last_seen, '') ASC, kp.seq ASC
       LIMIT ?`,
    )
    .all(docId, now, limit) as any[];
  return rows.map(parseKpWithState);
}

export function markKpIntroduced(kpIds: number[]): void {
  if (!kpIds.length) return;
  const now = new Date().toISOString();
  const stmt = getDb().prepare(
    "UPDATE kp_state SET status = MAX(status, 1), exposures = exposures + 1, last_seen = COALESCE(last_seen, ?) WHERE kp_id = ?",
  );
  for (const id of kpIds) stmt.run(now, id);
}

export function recordKpUsage(docId: string, sessionId: string, used: { id: number; ok: boolean }[]): number {
  const d = getDb();
  let updated = 0;
  const now = new Date();
  const nowIso = now.toISOString();
  for (const u of used) {
    if (!u || typeof u.id !== "number") continue;
    const row = d
      .prepare(
        `SELECT kp.id, ks.* FROM kp JOIN kp_state ks ON ks.kp_id = kp.id WHERE kp.id = ? AND kp.doc_id = ?`,
      )
      .get(u.id, docId) as any;
    if (!row) continue;
    const seen: string[] = (() => {
      try { const v = JSON.parse(row.sessions_seen || "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
    })();
    if (!seen.includes(sessionId)) seen.push(sessionId);
    let status = row.status ?? 0;
    let attempts = row.attempts ?? 0;
    let productions = row.productions ?? 0;
    const ok = !!u.ok;
    if (ok) {
      productions += 1;
      status = Math.max(status, 3);
    } else {
      attempts += 1;
      status = Math.max(status, 2);
    }
    let nextReview: string | null = row.next_review ?? null;
    if (ok && productions >= 2 && seen.length >= 2) {
      status = 4;
      const days = Math.pow(2, Math.min(productions - 2, 5));
      nextReview = new Date(now.getTime() + days * 86400 * 1000).toISOString();
    }
    d.prepare(
      `UPDATE kp_state SET status = ?, attempts = ?, productions = ?, last_seen = ?, last_ok = ?, sessions_seen = ?, next_review = ? WHERE kp_id = ?`,
    ).run(status, attempts, productions, nowIso, ok ? 1 : 0, JSON.stringify(seen), nextReview, u.id);
    updated += 1;
  }
  return updated;
}

/* ------------------------------------------------------------------ */
/* Assessments & placements                                             */
/* ------------------------------------------------------------------ */

export function addAssessment(
  sessionId: string,
  system: string,
  levelCode: string,
  payload: AssessmentPayload,
): number {
  const info = getDb()
    .prepare(
      `INSERT INTO assessments(session_id, system, level_code, payload_json, overall_score, estimated_level, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(sessionId, system, levelCode, JSON.stringify(payload), payload.overall?.score ?? null, payload.estimated_level || "", new Date().toISOString());
  return Number(info.lastInsertRowid);
}

export function getAssessmentBySession(sessionId: string): (AssessmentPayload & { id: number; system: string; level_code: string; created_at: string }) | null {
  const r = getDb().prepare("SELECT * FROM assessments WHERE session_id = ? ORDER BY id DESC LIMIT 1").get(sessionId) as any;
  if (!r) return null;
  try {
    const payload = JSON.parse(r.payload_json) as AssessmentPayload;
    return { ...payload, id: r.id, system: r.system || "", level_code: r.level_code || "", created_at: r.created_at };
  } catch {
    return null;
  }
}

export function addPlacement(sessionId: string | null, system: string, payload: PlacementPayload): number {
  const info = getDb()
    .prepare(
      `INSERT INTO placements(session_id, system, estimated_level, recommended_level, payload_json, created_at)
       VALUES(?, ?, ?, ?, ?, ?)`,
    )
    .run(sessionId, system, payload.estimated_level || "", payload.recommended_level || "", JSON.stringify(payload), new Date().toISOString());
  return Number(info.lastInsertRowid);
}

export function latestPlacement(system: string): (PlacementPayload & { id: number; session_id: string | null; system: string; created_at: string }) | null {
  const r = getDb().prepare("SELECT * FROM placements WHERE system = ? ORDER BY id DESC LIMIT 1").get(system) as any;
  if (!r) return null;
  try {
    const payload = JSON.parse(r.payload_json) as PlacementPayload;
    return { ...payload, id: r.id, session_id: r.session_id ?? null, system: r.system || "", created_at: r.created_at };
  } catch {
    return null;
  }
}

export function getSessionDetail(
  id: string,
): (SessionRow & {
  turns: (TurnRow & { coach?: CoachReport | null })[];
  assessment?: (AssessmentPayload & { id: number; system: string; level_code: string; created_at: string }) | null;
  doc_coverage?: DocCoverage | null;
}) | null {
  const s = getSessionRow(id);
  if (!s) return null;
  const turns = getDb().prepare("SELECT * FROM turns WHERE session_id = ? ORDER BY idx ASC").all(id) as unknown as TurnRow[];
  const coaches = getDb().prepare("SELECT * FROM coaches WHERE session_id = ? ORDER BY turn_id ASC").all(id) as unknown as CoachRow[];
  const coachByTurn = new Map<number, { coach: CoachReport }>();
  for (const c of coaches) {
    let corrections: CoachReport["corrections"] = [];
    let new_vocab: CoachReport["new_vocab"] = [];
    try { corrections = JSON.parse(c.corrections_json); } catch { /* ignore */ }
    try { new_vocab = JSON.parse(c.new_vocab_json); } catch { /* ignore */ }
    coachByTurn.set(c.turn_id, {
      coach: { corrections, translation_zh: c.translation_zh, new_vocab, next_hint_zh: c.next_hint_zh },
    });
  }
  return {
    ...s,
    turns: turns.map((t) => ({ ...t, ...(coachByTurn.get(t.id) || {}) })),
    assessment: getAssessmentBySession(id),
    doc_coverage: s.doc_id ? getDocCoverage(s.doc_id) : null,
  };
}

export interface SessionListOptions {
  limit?: number;
  offset?: number;
  q?: string;
}

function escapeLike(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function normalizeSessionQuery(q: unknown): string {
  if (typeof q !== "string") return "";
  return q.trim().slice(0, 100);
}

function sessionSearchWhere(q: string): { clause: string; params: string[] } {
  if (!q) return { clause: "", params: [] };
  const pat = `%${escapeLike(q)}%`;
  const clause =
    "WHERE (s.target_lang LIKE ? ESCAPE '\\' OR s.level LIKE ? ESCAPE '\\' OR s.scenario LIKE ? ESCAPE '\\' OR s.model LIKE ? ESCAPE '\\' OR COALESCE((SELECT t.text FROM turns t WHERE t.session_id = s.id AND t.role = 'user' ORDER BY t.idx ASC LIMIT 1), '') LIKE ? ESCAPE '\\')";
  return { clause, params: [pat, pat, pat, pat, pat] };
}

export function listSessions(
  limitOrOpts?: number | SessionListOptions,
): (SessionRow & { turn_count: number; preview: string; overall_score: number | null; estimated_level: string | null })[] {
  let limit: number;
  let offset = 0;
  let q = "";
  if (typeof limitOrOpts === "object" && limitOrOpts !== null) {
    const rawLimit = limitOrOpts.limit;
    limit = typeof rawLimit === "number" && Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 50;
    const rawOffset = Number(limitOrOpts.offset);
    offset = Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;
    q = normalizeSessionQuery(limitOrOpts.q);
  } else {
    const rawLimit = typeof limitOrOpts === "number" && Number.isFinite(limitOrOpts) ? Math.trunc(limitOrOpts) : 100;
    limit = rawLimit;
  }
  limit = Math.min(200, Math.max(1, limit));
  const where = sessionSearchWhere(q);
  const rows = getDb()
    .prepare(
      `SELECT s.*, (SELECT COUNT(*) FROM turns t WHERE t.session_id = s.id) AS turn_count,
              COALESCE((SELECT t.text FROM turns t WHERE t.session_id = s.id AND t.role = 'user' ORDER BY t.idx ASC LIMIT 1), '') AS preview,
              (SELECT a.overall_score FROM assessments a WHERE a.session_id = s.id ORDER BY a.id DESC LIMIT 1) AS overall_score,
              (SELECT a.estimated_level FROM assessments a WHERE a.session_id = s.id ORDER BY a.id DESC LIMIT 1) AS estimated_level
       FROM sessions s ${where.clause} ORDER BY s.started_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...where.params, limit, offset) as unknown as (SessionRow & { turn_count: number; preview: string; overall_score: number | null; estimated_level: string | null })[];
  return rows.map((r) => ({ ...r }));
}

export function countSessions(q?: string): number {
  const query = normalizeSessionQuery(q);
  const where = sessionSearchWhere(query);
  const row = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM sessions s ${where.clause}`)
    .get(...where.params) as { n?: number } | undefined;
  return Number(row?.n) || 0;
}

/** Minutes used today (by sessions started today). */
export function todayUsage(): { minutes: number; costUsd: number } {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const rows = getDb()
    .prepare("SELECT started_at, ended_at, cost_usd FROM sessions WHERE started_at >= ?")
    .all(start.toISOString()) as { started_at: string; ended_at: string | null; cost_usd: number }[];
  const now = Date.now();
  let ms = 0;
  let cost = 0;
  for (const r of rows) {
    const a = Date.parse(r.started_at);
    const b = r.ended_at ? Date.parse(r.ended_at) : now;
    ms += Math.max(0, Math.min(b - a, 2 * 3600 * 1000));
    cost += r.cost_usd || 0;
  }
  const docCost = (getDb().prepare("SELECT COALESCE(SUM(cost_usd), 0) AS c FROM docs WHERE created_at >= ?").get(start.toISOString()) as { c: number })?.c || 0;
  cost += docCost;
  return { minutes: ms / 60000, costUsd: cost };
}

export function listVocab(limit = 500): { term: string; lang: string; pos: string; meaning_zh: string; example: string; first_seen: string }[] {
  return getDb()
    .prepare("SELECT term, lang, pos, meaning_zh, example, first_seen FROM vocab ORDER BY first_seen DESC LIMIT ?")
    .all(limit) as unknown as { term: string; lang: string; pos: string; meaning_zh: string; example: string; first_seen: string }[];
}

export function exportAll(): Record<string, unknown> {
  const d = getDb();
  return {
    exported_at: new Date().toISOString(),
    export_version: 2,
    schema_version: 2,
    settings: d.prepare("SELECT * FROM settings").all(),
    sessions: d.prepare("SELECT * FROM sessions ORDER BY started_at").all(),
    turns: d.prepare("SELECT * FROM turns ORDER BY id").all(),
    coaches: d.prepare("SELECT * FROM coaches ORDER BY id").all(),
    vocab: d.prepare("SELECT * FROM vocab ORDER BY id").all(),
    docs: d.prepare("SELECT * FROM docs ORDER BY created_at").all(),
    doc_chunks: d.prepare("SELECT * FROM doc_chunks ORDER BY id").all(),
    kp: d.prepare("SELECT * FROM kp ORDER BY id").all(),
    kp_state: d.prepare("SELECT * FROM kp_state ORDER BY kp_id").all(),
    assessments: d.prepare("SELECT * FROM assessments ORDER BY id").all(),
    placements: d.prepare("SELECT * FROM placements ORDER BY id").all(),
    voice_profiles: d.prepare("SELECT * FROM voice_profiles ORDER BY created_at").all(),
  };
}

interface ImportTableSpec {
  key: string;
  table: string;
  columns: string[];
  defaults?: Record<string, unknown>;
}

const IMPORT_TABLES: ImportTableSpec[] = [
  { key: "settings", table: "settings", columns: ["key", "value"] },
  {
    key: "sessions",
    table: "sessions",
    columns: [
      "id", "target_lang", "variant", "level", "eval_system", "doc_id", "scenario", "mode",
      "provider", "model", "voice", "speed", "started_at", "ended_at", "cost_usd", "status", "summary",
    ],
    defaults: { eval_system: null, doc_id: null, ended_at: null, cost_usd: 0, status: "active", summary: null },
  },
  {
    key: "turns",
    table: "turns",
    columns: ["id", "session_id", "idx", "role", "text", "interrupted", "audio_ms", "ts"],
    defaults: { id: null, interrupted: 0, audio_ms: 0 },
  },
  {
    key: "coaches",
    table: "coaches",
    columns: ["id", "session_id", "turn_id", "original", "corrections_json", "translation_zh", "new_vocab_json", "next_hint_zh", "created_at"],
    defaults: { id: null },
  },
  {
    key: "vocab",
    table: "vocab",
    columns: ["id", "term", "lang", "pos", "meaning_zh", "example", "first_seen"],
    defaults: { id: null, pos: null, meaning_zh: null, example: null },
  },
  {
    key: "docs",
    table: "docs",
    columns: ["id", "title", "filename", "mime", "size_bytes", "char_count", "lang", "status", "progress_done", "progress_total", "kp_count", "cost_usd", "error", "created_at", "updated_at"],
    defaults: { mime: "", size_bytes: 0, char_count: 0, lang: "other", status: "pending", progress_done: 0, progress_total: 0, kp_count: 0, cost_usd: 0, error: null },
  },
  {
    key: "doc_chunks",
    table: "doc_chunks",
    columns: ["id", "doc_id", "idx", "text", "char_count"],
    defaults: { id: null, char_count: 0 },
  },
  {
    key: "kp",
    table: "kp",
    columns: ["id", "doc_id", "seq", "kind", "term", "meaning_zh", "example", "note", "level_hint", "source_chunk_idx", "source_quote"],
    defaults: { id: null, meaning_zh: "", example: "", note: "", level_hint: "", source_chunk_idx: null, source_quote: "" },
  },
  {
    key: "kp_state",
    table: "kp_state",
    columns: ["kp_id", "doc_id", "status", "exposures", "attempts", "productions", "last_seen", "last_ok", "sessions_seen", "next_review"],
    defaults: { status: 0, exposures: 0, attempts: 0, productions: 0, last_seen: null, last_ok: null, sessions_seen: "[]", next_review: null },
  },
  {
    key: "kp_embeddings",
    table: "kp_embeddings",
    columns: ["kp_id", "doc_id", "model", "dim", "vec", "updated_at"],
  },
  {
    key: "assessments",
    table: "assessments",
    columns: ["id", "session_id", "system", "level_code", "payload_json", "overall_score", "estimated_level", "created_at"],
    defaults: { id: null, system: null, level_code: null, overall_score: null, estimated_level: "" },
  },
  {
    key: "placements",
    table: "placements",
    columns: ["id", "session_id", "system", "estimated_level", "recommended_level", "payload_json", "created_at"],
    defaults: { id: null, session_id: null, system: null, estimated_level: "", recommended_level: "" },
  },
  {
    key: "voice_profiles",
    table: "voice_profiles",
    columns: ["id", "name", "kind", "ref_wav", "corpus_dir", "model_dir", "status", "error", "created_at", "updated_at"],
    defaults: { ref_wav: null, corpus_dir: null, model_dir: null, status: "ready", error: null },
  },
];

function toSqlValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v !== null && typeof v === "object" && !(v instanceof Uint8Array)) {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return v;
}

function embeddingBlobFromImport(vec: unknown, dim: unknown): Buffer | null {
  if (vec instanceof Uint8Array) return Buffer.from(vec);
  if (Array.isArray(vec)) {
    const nums = vec.map((x) => Number(x));
    if (nums.some((x) => !Number.isFinite(x))) return null;
    const d = typeof dim === "number" && Number.isFinite(dim) ? Math.trunc(dim) : 0;
    if (d > 0 && nums.length === d * 4 && nums.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) {
      return Buffer.from(nums as number[]);
    }
    const out = Buffer.alloc(nums.length * 4);
    for (let i = 0; i < nums.length; i++) out.writeFloatLE(nums[i], i * 4);
    return out;
  }
  if (vec && typeof vec === "object") {
    const obj = vec as { type?: string; data?: unknown };
    if (Array.isArray(obj.data)) {
      const nums = obj.data.map((x) => Number(x));
      if (nums.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) return Buffer.from(nums as number[]);
    }
  }
  if (typeof vec === "string" && vec.length > 0) {
    try {
      const buf = Buffer.from(vec, "base64");
      if (buf.length > 0 && buf.length % 4 === 0) return buf;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function importAll(data: Record<string, unknown>): { imported: Record<string, number> } {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("无效的备份文件：缺少 sessions 数组");
  }
  const obj = data as Record<string, unknown>;
  if (!Array.isArray(obj.sessions)) {
    throw new Error("无效的备份文件：缺少 sessions 数组");
  }
  const specsByKey = new Map(IMPORT_TABLES.map((s) => [s.key, s]));
  for (const [key, value] of Object.entries(obj)) {
    if (!specsByKey.has(key)) continue;
    if (!Array.isArray(value)) throw new Error(`无效的备份文件：${key} 必须是数组`);
  }
  for (const spec of IMPORT_TABLES) {
    const rows = obj[spec.key];
    if (rows === undefined) continue;
    if (!Array.isArray(rows)) throw new Error(`无效的备份文件：${spec.key} 必须是数组`);
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error(`无效的备份文件：${spec.key} 包含无效行`);
      }
    }
  }

  const d = getDb();
  const imported: Record<string, number> = {};
  d.exec("BEGIN IMMEDIATE");
  try {
    for (const spec of IMPORT_TABLES) {
      const rows = obj[spec.key];
      if (rows === undefined) continue;
      const list = rows as Record<string, unknown>[];
      const placeholders = spec.columns.map(() => "?").join(", ");
      const stmt = d.prepare(
        `INSERT OR REPLACE INTO ${spec.table}(${spec.columns.join(", ")}) VALUES(${placeholders})`,
      );
      let n = 0;
      for (const r of list) {
        let values: unknown[];
        if (spec.key === "kp_embeddings") {
          const blob = embeddingBlobFromImport(r.vec, r.dim);
          if (!blob) throw new Error("无效的备份文件：kp_embeddings.vec 无效");
          const dim = typeof r.dim === "number" && Number.isFinite(r.dim) ? Math.trunc(r.dim) : Math.floor(blob.length / 4);
          values = [
            toSqlValue(r.kp_id),
            toSqlValue(r.doc_id),
            toSqlValue(r.model),
            dim,
            blob,
            toSqlValue(r.updated_at ?? new Date().toISOString()),
          ];
        } else {
          values = spec.columns.map((col) => {
            const raw = r[col] !== undefined ? r[col] : spec.defaults?.[col];
            return toSqlValue(raw);
          });
        }
        stmt.run(...(values as any[]));
        n += 1;
      }
      imported[spec.key] = n;
    }
    d.exec("COMMIT");
  } catch (err) {
    try {
      d.exec("ROLLBACK");
    } catch {
      /* ignore rollback failure */
    }
    // Make sure the schema/version stays healthy after a failed import.
    try {
      runMigrations(d);
    } catch {
      /* ignore */
    }
    throw err;
  }
  return { imported };
}

export function clearAll(): void {
  const d = getDb();
  d.exec(
    "DELETE FROM coaches; DELETE FROM turns; DELETE FROM assessments; DELETE FROM placements; DELETE FROM sessions; DELETE FROM vocab; DELETE FROM kp_state; DELETE FROM kp_embeddings; DELETE FROM kp; DELETE FROM doc_chunks; DELETE FROM docs; DELETE FROM voice_profiles;",
  );
  d.prepare("UPDATE settings SET value = ? WHERE key = 'activeDocId'").run(JSON.stringify(""));
}

export function clearSessionsOnly(): void {
  const d = getDb();
  d.exec("DELETE FROM coaches; DELETE FROM turns; DELETE FROM assessments; DELETE FROM placements; DELETE FROM sessions;");
}

/* ============================ 语音档案（XTTS 克隆 / 语料微调） ============================ */

export interface VoiceProfileRow {
  id: string;
  name: string;
  kind: "clone" | "trained";
  ref_wav: string | null;
  corpus_dir: string | null;
  model_dir: string | null;
  status: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export function listVoiceProfiles(): VoiceProfileRow[] {
  return getDb().prepare("SELECT * FROM voice_profiles ORDER BY created_at DESC").all() as unknown as VoiceProfileRow[];
}

export function getVoiceProfile(id: string): VoiceProfileRow | null {
  const r = getDb().prepare("SELECT * FROM voice_profiles WHERE id = ?").get(id) as unknown as VoiceProfileRow | undefined;
  return r || null;
}

export function createVoiceProfile(input: {
  id?: string;
  name: string;
  kind: "clone" | "trained";
  ref_wav?: string | null;
  corpus_dir?: string | null;
  model_dir?: string | null;
  status?: string;
}): VoiceProfileRow {
  const id = input.id || randomUUID();
  const now = new Date().toISOString();
  getDb()
    .prepare(
      "INSERT INTO voice_profiles(id, name, kind, ref_wav, corpus_dir, model_dir, status, error, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      id,
      input.name,
      input.kind,
      input.ref_wav ?? null,
      input.corpus_dir ?? null,
      input.model_dir ?? null,
      input.status || "ready",
      null,
      now,
      now,
    );
  return getVoiceProfile(id)!;
}

export function updateVoiceProfile(
  id: string,
  patch: Partial<Pick<VoiceProfileRow, "name" | "status" | "error" | "model_dir" | "ref_wav" | "corpus_dir">>,
): void {
  const cur = getVoiceProfile(id);
  if (!cur) return;
  getDb()
    .prepare(
      "UPDATE voice_profiles SET name = ?, status = ?, error = ?, model_dir = ?, ref_wav = ?, corpus_dir = ?, updated_at = ? WHERE id = ?",
    )
    .run(
      patch.name ?? cur.name,
      patch.status ?? cur.status,
      patch.error === undefined ? cur.error : patch.error,
      patch.model_dir === undefined ? cur.model_dir : patch.model_dir,
      patch.ref_wav === undefined ? cur.ref_wav : patch.ref_wav,
      patch.corpus_dir === undefined ? cur.corpus_dir : patch.corpus_dir,
      new Date().toISOString(),
      id,
    );
}

export function deleteVoiceProfile(id: string): void {
  getDb().prepare("DELETE FROM voice_profiles WHERE id = ?").run(id);
}
