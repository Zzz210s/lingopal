import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LANGS, systemsForLang, LEVEL_PROFILES } from "../server/prompt.ts";
import {
  initDb,
  closeDb,
  SCHEMA_VERSION,
  getDbFilePath,
  importAll,
  countSessions,
  coerceSettings,
  getKpEmbeddings,
  upsertKpEmbeddings,
  defaultSettings,
  getSettings,
  saveSettings,
  validateSettingsPatch,
  createSession,
  endSession,
  addCost,
  nextTurnIdx,
  addTurn,
  addCoach,
  addVocab,
  getSessionDetail,
  listSessions,
  todayUsage,
  listVocab,
  exportAll,
  clearSessionsOnly,
  clearAll,
  createDoc,
  getDocRow,
  listDocs,
  updateDoc,
  addDocChunks,
  addKps,
  getDocDetail,
  getDocCoverage,
  deleteDoc,
  getKpWindow,
  markKpIntroduced,
  recordKpUsage,
  addAssessment,
  addPlacement,
  latestPlacement,
} from "../server/db.ts";

initDb(":memory:");

test("settings defaults + 固定默认值（仅语言/音色可配置）", () => {
  const base = defaultSettings("marin", 1);
  const stored = getSettings(base);
  assert.equal(stored.targetLang, "es");
  assert.equal(stored.evalSystem, "dele");
  assert.equal(stored.level, "dele-a2");

  const patched = validateSettingsPatch(
    { level: "B2", speed: 9, sessionMinutes: 0, dailyBudgetUsd: -1, targetLang: "zz", voice: "x y", scenario: "cafe", llmModel: "gpt-5.6-luna" },
    base,
  );
  assert.equal(patched.level, "dele-a2", "水平不可配置");
  assert.equal(patched.evalSystem, "dele");
  assert.equal(patched.speed, 1, "语速固定 1.0");
  assert.equal(patched.sessionMinutes, 15, "单次时长固定 15");
  assert.equal(patched.scenario, "free_talk");
  assert.equal(patched.llmModel, "");
  assert.equal(patched.targetLang, "es");
  assert.equal(patched.voice, "marin");

  const en = validateSettingsPatch({ targetLang: "en", level: "ielts-6.5", evalSystem: "cambridge" }, base);
  assert.equal(en.targetLang, "en");
  assert.equal(en.variant, "en-US");
  assert.equal(en.evalSystem, "ielts");
  assert.equal(en.level, "ielts-6.0");

  saveSettings(patched);
  assert.equal(getSettings(base).level, "dele-a2");
});

test("documents: chunks, kp extraction storage, focus window, mastery rule, coverage", () => {
  const doc = createDoc({ title: "Unit 1", filename: "unit1.txt", mime: "text/plain", size_bytes: 1200, char_count: 600 });
  assert.equal(doc.status, "pending");
  addDocChunks(doc.id, ["chunk a", "chunk b"]);
  updateDoc(doc.id, { progress_total: 2, progress_done: 2, status: "ready", kp_count: 3 });
  addKps(doc.id, [
    { seq: 0, kind: "vocab", term: "café", meaning_zh: "咖啡", example: "un café", note: "", level_hint: "A2", source_chunk_idx: 0, source_quote: "" },
    { seq: 1, kind: "grammar", term: "ir a + inf", meaning_zh: "将要做", example: "voy a ir", note: "", level_hint: "A2", source_chunk_idx: 0, source_quote: "" },
    { seq: 2, kind: "phrase", term: "por favor", meaning_zh: "请", example: "", note: "", level_hint: "A2", source_chunk_idx: 1, source_quote: "" },
  ]);
  const kps = getDocDetail(doc.id).kps;
  assert.equal(kps.length, 3);
  assert.equal(kps[0].status, 0);

  const win = getKpWindow(doc.id, 2);
  assert.equal(win.length, 2);
  markKpIntroduced([win[0].id, win[1].id]);
  assert.equal(getDocDetail(doc.id).kps.find((k) => k.id === win[0].id).status, 1);

  // incorrect use → status 2 (learning)
  recordKpUsage(doc.id, "sess-1", [{ id: kps[0].id, ok: false }]);
  let cov = getDocCoverage(doc.id);
  assert.deepEqual(cov, { total: 3, mastered: 0, learning: 2, unseen: 1 });

  // correct twice across two sessions → mastered (4) with review date
  recordKpUsage(doc.id, "sess-1", [{ id: kps[0].id, ok: true }]);
  recordKpUsage(doc.id, "sess-2", [{ id: kps[0].id, ok: true }]);
  cov = getDocCoverage(doc.id);
  assert.equal(cov.mastered, 1);
  const after = getDocDetail(doc.id).kps.find((k) => k.id === kps[0].id);
  assert.equal(after.status, 4);
  assert.ok(after.next_review, "mastered kp gets a next_review date");

  const listed = listDocs();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].coverage.total, 3);

  assert.equal(deleteDoc(doc.id), true);
  assert.equal(getDocRow(doc.id), null);
});

test("session, turns, coach, vocab, assessment lifecycle", () => {
  const s = createSession({
    target_lang: "es",
    variant: "es-ES",
    level: "dele-a2",
    eval_system: "dele",
    scenario: "cafe",
    mode: "immersion",
    provider: "mock",
    model: "mock",
    voice: "offline",
    speed: 1,
  });
  assert.equal(nextTurnIdx(s.id), 1);
  const t1 = addTurn(s.id, 1, "user", "Quiero un café.", false, 1200);
  const t2 = addTurn(s.id, 2, "assistant", "¡Claro! ¿Solo o con leche?", false, 0);
  assert.equal(nextTurnIdx(s.id), 3);
  const report = {
    corrections: [{ original: "Quiero un café", corrected: "Quiero un café, por favor", type: "vocab", explanation_zh: "加 por favor 更礼貌" }],
    translation_zh: "我想要一杯咖啡。",
    new_vocab: [{ term: "leche", pos: "n.f.", meaning_zh: "牛奶", example: "con leche" }],
    next_hint_zh: "试着说 con leche",
  };
  addCoach(s.id, t1, "Quiero un café.", report);
  addVocab("leche", "es", "n.f.", "牛奶", "con leche");
  addVocab("leche", "es", "n.f.", "dup ignored", "dup");
  addCost(s.id, 0.0123);

  const assessment = {
    criteria: [
      { key: "coherencia", labelZh: "连贯", score: 2, evidence: ["Quiero un café."], comment_zh: "ok" },
      { key: "fluidez", labelZh: "流利", score: 2, evidence: [], comment_zh: "" },
      { key: "correccion", labelZh: "正确性", score: 2, evidence: [], comment_zh: "" },
      { key: "alcance", labelZh: "语言广度", score: 2, evidence: [], comment_zh: "" },
    ],
    overall: { score: 2, label: "DELE A2 · 达标（2/3）", pass: true },
    estimated_level: "dele-a2",
    tutor_compliance: { score: 5, violations: [], comment_zh: "ok" },
    strengths_zh: ["表达清楚"],
    next_steps_zh: ["多加连接词"],
    confidence: "medium",
    note_zh: "模拟评估",
  };
  addAssessment(s.id, "dele", "dele-a2", assessment);
  endSession(s.id, "ended");

  const detail = getSessionDetail(s.id);
  assert.ok(detail);
  assert.equal(detail.turns.length, 2);
  assert.equal(detail.turns[0].coach.corrections.length, 1);
  assert.equal(detail.turns[1].coach, undefined);
  assert.equal(detail.status, "ended");
  assert.ok(Math.abs(detail.cost_usd - 0.0123) < 1e-9);
  assert.equal(detail.assessment.overall.pass, true);
  assert.equal(detail.assessment.system, "dele");

  const listed = listSessions(10);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].turn_count, 2);
  assert.equal(listed[0].preview, "Quiero un café.");
  assert.equal(listed[0].overall_score, 2);
  assert.equal(listed[0].estimated_level, "dele-a2");

  const vocab = listVocab(10);
  assert.equal(vocab.length, 1);
  assert.equal(vocab[0].term, "leche");

  const usage = todayUsage();
  assert.equal(usage.costUsd > 0, true);

  const placement = addPlacement(s.id, "dele", {
    estimated_level: "dele-a2",
    recommended_level: "dele-a2",
    confidence: "medium",
    summary_zh: "基础交流",
    rationale_zh: ["能表达日常需求"],
  });
  assert.ok(placement > 0);
  assert.equal(latestPlacement("dele").recommended_level, "dele-a2");

  const dump = exportAll();
  for (const key of ["sessions", "turns", "coaches", "vocab", "docs", "kp", "assessments", "placements"]) {
    assert.equal(Object.keys(dump).includes(key), true, `export has ${key}`);
    assert.ok(Array.isArray(dump[key]));
  }
});

test("clear keeps vocab/docs vs clears everything", () => {
  const doc = createDoc({ title: "Keep me", filename: "keep.txt", mime: "text/plain", size_bytes: 10, char_count: 10 });
  clearSessionsOnly();
  assert.equal(listSessions(10).length, 0);
  assert.equal(listVocab(10).length, 1, "vocab survives session clear");
  assert.ok(getDocRow(doc.id), "docs survive session clear");
  clearAll();
  assert.equal(listVocab(10).length, 0);
  assert.equal(listDocs().length, 0, "clearAll removes docs");
  assert.equal(getSettings(defaultSettings("marin", 1)).targetLang, "es");
  closeDb();
});

test("v0.6 settings: tts engine / voice / llm model / voice profile + voice_profiles CRUD", async () => {
  initDb(":memory:");
  const db = await import("../server/db.ts");
  const base = defaultSettings("marin", 1);
  assert.equal(base.ttsEngine, "kokoro");
  assert.equal(base.llmModel, "");
  assert.equal(base.voiceProfileId, "");
  const v = validateSettingsPatch({ ttsEngine: "xtts", ttsVoice: "ef_dora", llmModel: "gpt-5.6-luna", voiceProfileId: "vp-abc" }, base);
  assert.equal(v.ttsEngine, "xtts");
  assert.equal(v.ttsVoice, "ef_dora");
  assert.equal(v.llmModel, "", "对话模型不再可配置");
  assert.equal(v.voiceProfileId, "vp-abc");
  const bad = validateSettingsPatch({ ttsEngine: "nope" }, base);
  assert.equal(bad.ttsEngine, "kokoro");
  saveSettings({ ...base, ttsEngine: "xtts", ttsVoice: "ef_dora", llmModel: "gpt-5.6-luna", voiceProfileId: "vp-abc" });
  const s2 = getSettings(base);
  assert.equal(s2.ttsEngine, "xtts");
  assert.equal(s2.ttsVoice, "ef_dora");
  assert.equal(s2.llmModel, "");
  assert.equal(s2.voiceProfileId, "vp-abc");

  const p1 = db.createVoiceProfile({ id: "vp-clone", name: "我的克隆", kind: "clone", ref_wav: "x.wav", status: "ready" });
  assert.equal(p1.kind, "clone");
  const p2 = db.createVoiceProfile({ id: "vp-train", name: "语料训练", kind: "trained", corpus_dir: "D:/corpus", status: "draft" });
  assert.equal(p2.corpus_dir, "D:/corpus");
  assert.equal(db.listVoiceProfiles().length, 2);
  db.updateVoiceProfile("vp-train", { status: "training" });
  assert.equal(db.getVoiceProfile("vp-train").status, "training");
  const exp = exportAll();
  assert.equal(exp.voice_profiles.length, 2);
  db.deleteVoiceProfile("vp-clone");
  assert.equal(db.getVoiceProfile("vp-clone"), null);
  clearAll();
  assert.equal(db.listVoiceProfiles().length, 0);
  closeDb();
});

test("schema migration: fresh db reaches v2 and legacy v0 db upgrades idempotently", () => {
  assert.equal(SCHEMA_VERSION, 2);
  closeDb();
  const mem = initDb(":memory:");
  assert.equal(mem.prepare("PRAGMA user_version").get().user_version, 2);
  assert.equal(getDbFilePath(), ":memory:");
  const memTables = mem.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  assert.ok(memTables.includes("kp_embeddings"));
  const memIdx = mem.prepare("PRAGMA index_list(kp_embeddings)").all().map((r) => r.name);
  assert.ok(memIdx.includes("idx_kpemb_doc"));
  closeDb();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lp-db-mig-"));
  const file = path.join(tmp, "legacy.db");
  try {
    const raw = new DatabaseSync(file);
    raw.exec(`
      CREATE TABLE sessions (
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
      PRAGMA user_version = 0;
    `);
    raw
      .prepare(
        "INSERT INTO sessions(id,target_lang,variant,level,scenario,mode,provider,model,voice,speed,started_at,cost_usd,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run("legacy-1", "es", "es-ES", "dele-a2", "cafe", "immersion", "mock", "mock", "offline", 1, "2025-01-01T00:00:00.000Z", 0, "ended");
    raw.close();

    const upgraded = initDb(file);
    assert.equal(upgraded.prepare("PRAGMA user_version").get().user_version, 2);
    assert.equal(getDbFilePath(), file);
    const cols = upgraded.prepare("PRAGMA table_info(sessions)").all().map((c) => c.name);
    assert.ok(cols.includes("eval_system"));
    assert.ok(cols.includes("doc_id"));
    const tables = upgraded.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    assert.ok(tables.includes("kp_embeddings"));
    assert.ok(tables.includes("turns"));
    assert.ok(tables.includes("kp_state"));
    const idx = upgraded.prepare("PRAGMA index_list(kp_embeddings)").all().map((r) => r.name);
    assert.ok(idx.includes("idx_kpemb_doc"));
    const legacy = upgraded.prepare("SELECT * FROM sessions WHERE id = 'legacy-1'").get();
    assert.equal(legacy.target_lang, "es");
    assert.equal(legacy.eval_system, null);
    assert.equal(legacy.doc_id, null);
    closeDb();

    const reopened = initDb(file);
    assert.equal(reopened.prepare("PRAGMA user_version").get().user_version, 2);
    assert.equal(reopened.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 1);
  } finally {
    closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
    initDb(":memory:");
  }
});

test("exportAll versions + importAll merge/validation/rollback", () => {
  closeDb();
  initDb(":memory:");
  const base = defaultSettings("marin", 1);
  saveSettings({ ...base, targetLang: "en", variant: "en-US", evalSystem: "ielts", level: "ielts-5.0", ttsEngine: "edge" });
  const s1 = createSession({
    target_lang: "en", variant: "en-US", level: "ielts-5.0", eval_system: "ielts", scenario: "cafe",
    mode: "immersion", provider: "mock", model: "mock", voice: "offline", speed: 1,
  });
  const t1 = addTurn(s1.id, 1, "user", "I would like a coffee");
  addCoach(s1.id, t1, "I would like a coffee", { corrections: [], translation_zh: "", new_vocab: [], next_hint_zh: "" });
  addVocab("coffee", "en", "n.", "咖啡", "a coffee");
  const doc = createDoc({ title: "D1", filename: "d1.txt", mime: "text/plain", size_bytes: 10, char_count: 10 });
  addDocChunks(doc.id, ["coffee chunk"]);
  addKps(doc.id, [{ kind: "vocab", term: "coffee", meaning_zh: "咖啡", example: "a coffee", note: "", level_hint: "A1", source_chunk_idx: 0, source_quote: "" }]);

  const dump = exportAll();
  assert.equal(dump.export_version, 2);
  assert.equal(dump.schema_version, 2);
  for (const key of ["settings", "sessions", "turns", "coaches", "vocab", "docs", "doc_chunks", "kp", "kp_state", "assessments", "placements", "voice_profiles"]) {
    assert.ok(Object.prototype.hasOwnProperty.call(dump, key), `export has ${key}`);
    assert.ok(Array.isArray(dump[key]), `${key} is array`);
  }

  const s2 = createSession({
    target_lang: "es", variant: "es-ES", level: "dele-a2", eval_system: "dele", scenario: "travel",
    mode: "immersion", provider: "mock", model: "mock", voice: "offline", speed: 1,
  });
  addTurn(s2.id, 1, "user", "Necesito un mapa");
  assert.equal(countSessions(), 2);

  const res = importAll(dump);
  assert.equal(res.imported.sessions, 1);
  assert.equal(res.imported.turns, 1);
  assert.equal(res.imported.coaches, 1);
  assert.equal(res.imported.vocab, 1);
  assert.equal(res.imported.docs, 1);
  assert.equal(res.imported.doc_chunks, 1);
  assert.equal(res.imported.kp, 1);
  assert.equal(res.imported.kp_state, 1);
  assert.equal(res.imported.settings, Object.keys(base).length);
  assert.equal(countSessions(), 2, "merge keeps sessions created after the export");
  const st = getSettings(defaultSettings("marin", 1));
  assert.equal(st.targetLang, "en");
  assert.equal(st.evalSystem, "ielts");
  assert.equal(st.ttsEngine, "edge");
  importAll(dump);
  assert.equal(countSessions(), 2, "re-import is idempotent");
  assert.equal(listVocab(10).length, 1);

  const empty = importAll({ sessions: [] });
  assert.equal(empty.imported.sessions, 0);
  assert.doesNotThrow(() => importAll({ sessions: [], unknown_table: { not: "an array" } }));

  assert.throws(() => importAll(null), /无效的备份文件：缺少 sessions 数组/);
  assert.throws(() => importAll({}), /无效的备份文件：缺少 sessions 数组/);
  assert.throws(() => importAll({ sessions: "nope" }), /无效的备份文件：缺少 sessions 数组/);
  assert.throws(() => importAll({ sessions: [], turns: {} }), /必须是数组/);
  assert.throws(() => importAll({ sessions: [], settings: {} }), /必须是数组/);

  const before = countSessions();
  const bad = {
    sessions: [
      {
        id: "new-good-rollback", target_lang: "es", variant: "es-ES", level: "dele-a2", scenario: "cafe",
        mode: "immersion", provider: "mock", model: "mock", voice: "offline", speed: 1, started_at: "2025-02-01T00:00:00.000Z",
      },
      {
        id: "bad-row", target_lang: null, variant: "es-ES", level: "dele-a2", scenario: "cafe",
        mode: "immersion", provider: "mock", model: "mock", voice: "offline", speed: 1, started_at: "2025-02-02T00:00:00.000Z",
      },
    ],
  };
  assert.throws(() => importAll(bad));
  assert.equal(countSessions(), before, "failed import rolls back");
  const rawDb = initDb();
  assert.equal(rawDb.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = ?").get("new-good-rollback").n, 0);
  closeDb();
});

test("listSessions pagination/search + countSessions", () => {
  closeDb();
  initDb(":memory:");
  const s1 = createSession({
    target_lang: "es", variant: "es-ES", level: "dele-a2", eval_system: "dele", scenario: "cafe",
    mode: "immersion", provider: "mock", model: "m1", voice: "offline", speed: 1,
  });
  addTurn(s1.id, 1, "user", "Quiero café por favor");
  addTurn(s1.id, 2, "assistant", "Claro");
  const s2 = createSession({
    target_lang: "en", variant: "en-US", level: "ielts-5.0", eval_system: "ielts", scenario: "shopping",
    mode: "immersion", provider: "mock", model: "100%_special", voice: "offline", speed: 1,
  });
  addTurn(s2.id, 1, "assistant", "hello");
  addTurn(s2.id, 2, "user", "I want tea");
  const s3 = createSession({
    target_lang: "es", variant: "es-ES", level: "dele-b1", eval_system: "dele", scenario: "travel",
    mode: "immersion", provider: "mock", model: "m3", voice: "offline", speed: 1,
  });
  addTurn(s3.id, 1, "user", "Necesito un mapa");
  const raw = initDb();
  raw.prepare("UPDATE sessions SET started_at = ? WHERE id = ?").run("2025-01-01T00:00:00.000Z", s1.id);
  raw.prepare("UPDATE sessions SET started_at = ? WHERE id = ?").run("2025-01-02T00:00:00.000Z", s2.id);
  raw.prepare("UPDATE sessions SET started_at = ? WHERE id = ?").run("2025-01-03T00:00:00.000Z", s3.id);

  const all = listSessions(10);
  assert.equal(all.length, 3);
  assert.deepEqual(all.map((r) => r.id), [s3.id, s2.id, s1.id]);
  assert.equal(all.find((r) => r.id === s1.id).preview, "Quiero café por favor");

  const page = listSessions({ limit: 1, offset: 1 });
  assert.equal(page.length, 1);
  assert.equal(page[0].id, s2.id);
  assert.equal(listSessions({ offset: 0 }).length, 3, "options default limit 50 still returns all");
  assert.equal(listSessions(0).length, 1, "limit clamped to at least 1");
  assert.equal(listSessions({ limit: 0 }).length, 1);

  assert.deepEqual(listSessions({ q: "  en  " }).map((r) => r.id), [s2.id]);
  assert.deepEqual(listSessions({ q: "dele-b1" }).map((r) => r.id), [s3.id]);
  assert.deepEqual(listSessions({ q: "cafe" }).map((r) => r.id), [s1.id]);
  assert.deepEqual(listSessions({ q: "special" }).map((r) => r.id), [s2.id]);
  assert.deepEqual(listSessions({ q: "quiero" }).map((r) => r.id), [s1.id]);
  assert.equal(listSessions({ q: "Claro" }).length, 0, "only the first user turn is searched");
  assert.deepEqual(listSessions({ q: "%" }).map((r) => r.id), [s2.id], "% is matched literally");
  assert.deepEqual(listSessions({ q: "_" }).map((r) => r.id), [s2.id], "_ is matched literally");
  assert.equal(listSessions({ q: "100%_special" }).length, 1);
  assert.equal(listSessions({ q: "a".repeat(150) }).length, 0);

  assert.equal(countSessions(), 3);
  assert.equal(countSessions("cafe"), 1);
  assert.equal(countSessions("   "), 3);
  assert.equal(countSessions("%"), 1);
  assert.equal(countSessions("no-such-thing"), 0);
  closeDb();
});

test("kp_embeddings Float32 roundtrip and upsert", () => {
  closeDb();
  initDb(":memory:");
  upsertKpEmbeddings("doc-1", "model-a", [
    { kp_id: 1, vec: new Float32Array([1.5, -2.25, 0.5]) },
    { kp_id: 2, vec: new Float32Array([0, 0.1]) },
  ]);
  const got = getKpEmbeddings("doc-1", "model-a");
  assert.equal(got.length, 2);
  assert.deepEqual(Array.from(got[0].vec).map((v) => Math.round(v * 1000) / 1000), [1.5, -2.25, 0.5]);
  assert.equal(got[0].vec instanceof Float32Array, true);
  assert.equal(getKpEmbeddings("doc-1", "other-model").length, 0);
  upsertKpEmbeddings("doc-1", "model-a", [{ kp_id: 1, vec: new Float32Array([9]) }]);
  const after = getKpEmbeddings("doc-1", "model-a");
  assert.equal(after.length, 2);
  assert.equal(after.find((r) => r.kp_id === 1).vec[0], 9);
  const raw = initDb();
  const row = raw.prepare("SELECT dim, updated_at FROM kp_embeddings WHERE kp_id = 1").get();
  assert.equal(row.dim, 1);
  assert.ok(row.updated_at);
  closeDb();
});

test("settings validation: 语言切换自动套用该语言固定体系与水平", () => {
  const base = defaultSettings("marin", 1);
  const badLang = validateSettingsPatch({ targetLang: "zz" }, base);
  assert.equal(badLang.targetLang, "es");

  const enBad = validateSettingsPatch({ targetLang: "en", variant: "not-real", evalSystem: "not-real", level: "nope" }, base);
  assert.equal(enBad.targetLang, "en");
  assert.equal(enBad.variant, LANGS.en.defaultVariant);
  assert.equal(enBad.evalSystem, "ielts");
  assert.equal(enBad.level, "ielts-6.0");
  assert.equal(LEVEL_PROFILES[enBad.level].system, enBad.evalSystem);

  const coerced = coerceSettings({ ...base, targetLang: "en", variant: "xx", evalSystem: "bogus", level: "dele-a2" });
  assert.equal(coerced.variant, LANGS.en.defaultVariant);
  assert.equal(coerced.evalSystem, "ielts");
  assert.equal(coerced.level, "ielts-6.0");
  assert.equal(LEVEL_PROFILES[coerced.level].system, coerced.evalSystem);

  const esAgain = validateSettingsPatch({ targetLang: "es", evalSystem: "siele", level: "siele-b2" }, enBad);
  assert.equal(esAgain.evalSystem, "dele");
  assert.equal(esAgain.level, "dele-a2");
  assert.equal(LANGS.fr, undefined, "法语已移除");
  assert.equal(LANGS.ja, undefined, "日语已移除");
});
