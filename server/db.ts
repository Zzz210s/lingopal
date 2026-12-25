import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.ts";
import { LANGS, SCENARIOS } from "./prompt.ts";

export interface Settings {
  targetLang: "en" | "es";
  variant: string;
  level: string;
  scenario: string;
  mode: "immersion" | "scaffold";
  voice: string;
  speed: number;
  sessionMinutes: number;
  dailyMinutes: number;
  dailyBudgetUsd: number;
}

export interface SessionRow {
  id: string;
  target_lang: string;
  variant: string;
  level: string;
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
}

let db: DatabaseSync | null = null;

export function initDb(file?: string): DatabaseSync {
  if (db) return db;
  const dir = path.join(ROOT, "data");
  fs.mkdirSync(dir, { recursive: true });
  const dbFile = file || path.join(dir, "app.db");
  if (dbFile !== ":memory:") fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  db = new DatabaseSync(dbFile);
  db.exec(`
    PRAGMA journal_mode = WAL;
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
      summary TEXT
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
    CREATE INDEX IF NOT EXISTS idx_turns_session ON turns(session_id, idx);
    CREATE INDEX IF NOT EXISTS idx_coaches_session ON coaches(session_id, turn_id);
  `);
  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

function getDb(): DatabaseSync {
  if (!db) initDb();
  return db!;
}

export function defaultSettings(cfgVoice: string, cfgSpeed: number): Settings {
  return {
    targetLang: "es",
    variant: "es-ES",
    level: "A2",
    scenario: "free_talk",
    mode: "immersion",
    voice: cfgVoice,
    speed: cfgSpeed,
    sessionMinutes: 15,
    dailyMinutes: 30,
    dailyBudgetUsd: 3,
  };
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
  return out;
}

const ALLOWED_LANGS = ["en", "es"];
const ALLOWED_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];
const ALLOWED_MODES = ["immersion", "scaffold"];

export function validateSettingsPatch(patch: Record<string, unknown>, base: Settings): Settings {
  const out: Settings = { ...base };
  const num = (v: unknown, min: number, max: number): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  };
  if (typeof patch.targetLang === "string" && ALLOWED_LANGS.includes(patch.targetLang)) out.targetLang = patch.targetLang as Settings["targetLang"];
  const langDef = LANGS[out.targetLang];
  if (typeof patch.variant === "string" && langDef.variants.some((v) => v.code === patch.variant)) {
    out.variant = patch.variant;
  }
  // Keep the variant valid for the (possibly switched) language.
  if (!langDef.variants.some((v) => v.code === out.variant)) out.variant = langDef.defaultVariant;
  if (typeof patch.level === "string" && ALLOWED_LEVELS.includes(patch.level)) out.level = patch.level;
  if (typeof patch.scenario === "string" && SCENARIOS.some((s) => s.id === patch.scenario)) out.scenario = patch.scenario;
  if (typeof patch.mode === "string" && ALLOWED_MODES.includes(patch.mode)) out.mode = patch.mode as Settings["mode"];
  if (typeof patch.voice === "string" && /^[a-zA-Z0-9_-]{2,30}$/.test(patch.voice)) out.voice = patch.voice;
  const sp = num(patch.speed, 0.25, 1.5);
  if (sp !== null) out.speed = sp;
  const sm = num(patch.sessionMinutes, 1, 50);
  if (sm !== null) out.sessionMinutes = Math.round(sm);
  const dm = num(patch.dailyMinutes, 1, 600);
  if (dm !== null) out.dailyMinutes = Math.round(dm);
  const db = num(patch.dailyBudgetUsd, 0, 1000);
  if (db !== null) out.dailyBudgetUsd = db;
  return out;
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
    started_at: new Date().toISOString(),
    ended_at: null,
    cost_usd: 0,
    status: "active",
    summary: null,
  };
  getDb()
    .prepare(
      `INSERT INTO sessions(id, target_lang, variant, level, scenario, mode, provider, model, voice, speed, started_at, ended_at, cost_usd, status, summary)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id, row.target_lang, row.variant, row.level, row.scenario, row.mode,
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

export function getSessionDetail(id: string): (SessionRow & { turns: (TurnRow & { coach?: CoachReport | null })[] }) | null {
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
  };
}

export function listSessions(limit = 100): (SessionRow & { turn_count: number; preview: string })[] {
  const rows = getDb()
    .prepare(
      `SELECT s.*, (SELECT COUNT(*) FROM turns t WHERE t.session_id = s.id) AS turn_count,
              COALESCE((SELECT t.text FROM turns t WHERE t.session_id = s.id AND t.role = 'user' ORDER BY t.idx ASC LIMIT 1), '') AS preview
       FROM sessions s ORDER BY s.started_at DESC LIMIT ?`,
    )
    .all(limit) as unknown as (SessionRow & { turn_count: number; preview: string })[];
  return rows.map((r) => ({ ...r }));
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
    settings: d.prepare("SELECT * FROM settings").all(),
    sessions: d.prepare("SELECT * FROM sessions ORDER BY started_at").all(),
    turns: d.prepare("SELECT * FROM turns ORDER BY id").all(),
    coaches: d.prepare("SELECT * FROM coaches ORDER BY id").all(),
    vocab: d.prepare("SELECT * FROM vocab ORDER BY id").all(),
  };
}

export function clearAll(): void {
  const d = getDb();
  d.exec("DELETE FROM coaches; DELETE FROM turns; DELETE FROM sessions; DELETE FROM vocab;");
}

export function clearSessionsOnly(): void {
  const d = getDb();
  d.exec("DELETE FROM coaches; DELETE FROM turns; DELETE FROM sessions;");
}
