import test from "node:test";
import assert from "node:assert/strict";
import {
  initDb,
  closeDb,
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
} from "../server/db.ts";

initDb(":memory:");

test("settings defaults + validation bounds", () => {
  const base = defaultSettings("marin", 1);
  const stored = getSettings(base);
  assert.equal(stored.targetLang, "es");
  assert.equal(stored.level, "A2");

  const patched = validateSettingsPatch(
    { level: "B2", speed: 9, sessionMinutes: 0, dailyBudgetUsd: -1, targetLang: "fr", voice: "x y" },
    base,
  );
  assert.equal(patched.level, "B2");
  assert.equal(patched.speed, base.speed, "out-of-range speed rejected");
  assert.equal(patched.sessionMinutes, base.sessionMinutes);
  assert.equal(patched.dailyBudgetUsd, base.dailyBudgetUsd);
  assert.equal(patched.targetLang, "es");
  assert.equal(patched.voice, base.voice);

  saveSettings(patched);
  assert.equal(getSettings(base).level, "B2");
});

test("session, turns, coach, vocab lifecycle", () => {
  const s = createSession({
    target_lang: "es",
    variant: "es-ES",
    level: "A2",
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
  endSession(s.id, "ended");

  const detail = getSessionDetail(s.id);
  assert.ok(detail);
  assert.equal(detail.turns.length, 2);
  assert.equal(detail.turns[0].coach.corrections.length, 1);
  assert.equal(detail.turns[1].coach, undefined);
  assert.equal(detail.status, "ended");
  assert.ok(Math.abs(detail.cost_usd - 0.0123) < 1e-9);

  const listed = listSessions(10);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].turn_count, 2);
  assert.equal(listed[0].preview, "Quiero un café.");

  const vocab = listVocab(10);
  assert.equal(vocab.length, 1);
  assert.equal(vocab[0].term, "leche");

  const usage = todayUsage();
  assert.equal(usage.costUsd > 0, true);

  const dump = exportAll();
  assert.equal(Object.keys(dump).includes("sessions"), true);
  assert.ok(Array.isArray(dump.sessions));
});

test("clear keeps vocab vs clears everything", () => {
  clearSessionsOnly();
  assert.equal(listSessions(10).length, 0);
  assert.equal(listVocab(10).length, 1, "vocab survives session clear");
  clearAll();
  assert.equal(listVocab(10).length, 0);
  assert.equal(getSettings(defaultSettings("marin", 1)).targetLang, "es");
  closeDb();
});
