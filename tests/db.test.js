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

test("settings defaults + validation bounds + eval systems", () => {
  const base = defaultSettings("marin", 1);
  const stored = getSettings(base);
  assert.equal(stored.targetLang, "es");
  assert.equal(stored.evalSystem, "dele");
  assert.equal(stored.level, "dele-a2");

  const patched = validateSettingsPatch(
    { level: "B2", speed: 9, sessionMinutes: 0, dailyBudgetUsd: -1, targetLang: "fr", voice: "x y" },
    base,
  );
  assert.equal(patched.level, "dele-b2", "legacy CEFR maps into the Spanish system");
  assert.equal(patched.evalSystem, "dele");
  assert.equal(patched.speed, base.speed, "out-of-range speed rejected");
  assert.equal(patched.sessionMinutes, base.sessionMinutes);
  assert.equal(patched.dailyBudgetUsd, base.dailyBudgetUsd);
  assert.equal(patched.targetLang, "es");
  assert.equal(patched.voice, base.voice);

  // switching language remaps the level into the new language's system
  const en = validateSettingsPatch({ targetLang: "en", level: "ielts-6.5" }, base);
  assert.equal(en.targetLang, "en");
  assert.equal(en.variant, "en-US");
  assert.equal(en.evalSystem, "ielts");
  assert.equal(en.level, "ielts-6.5");

  // cambridge level implies cambridge system
  const camb = validateSettingsPatch({ level: "cambridge-b2" }, en);
  assert.equal(camb.evalSystem, "cambridge");
  assert.equal(camb.level, "cambridge-b2");

  // switching system without a level maps by CEFR
  const ieltsAgain = validateSettingsPatch({ evalSystem: "ielts" }, camb);
  assert.equal(ieltsAgain.evalSystem, "ielts");
  assert.equal(ieltsAgain.level, "ielts-6.0", "B2 maps to IELTS 6.0");

  saveSettings(patched);
  assert.equal(getSettings(base).level, "dele-b2");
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
  const db = await import("../server/db.ts");
  const base = defaultSettings("marin", 1);
  assert.equal(base.ttsEngine, "kokoro");
  assert.equal(base.llmModel, "");
  assert.equal(base.voiceProfileId, "");
  const v = validateSettingsPatch({ ttsEngine: "xtts", ttsVoice: "ef_dora", llmModel: "gpt-5.6-luna", voiceProfileId: "vp-abc" }, base);
  assert.equal(v.ttsEngine, "xtts");
  assert.equal(v.ttsVoice, "ef_dora");
  assert.equal(v.llmModel, "gpt-5.6-luna");
  assert.equal(v.voiceProfileId, "vp-abc");
  const bad = validateSettingsPatch({ ttsEngine: "nope" }, base);
  assert.equal(bad.ttsEngine, "kokoro");
  saveSettings({ ...base, ttsEngine: "xtts", ttsVoice: "ef_dora", llmModel: "gpt-5.6-luna", voiceProfileId: "vp-abc" });
  const s2 = getSettings(base);
  assert.equal(s2.ttsEngine, "xtts");
  assert.equal(s2.ttsVoice, "ef_dora");
  assert.equal(s2.llmModel, "gpt-5.6-luna");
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
});
