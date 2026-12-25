import test from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import {
  EVAL_SYSTEMS,
  LEVEL_PROFILES,
  LANGS,
  buildInstructions,
  normalizeLevelCode,
  resolveLevelProfile,
  systemsForLang,
  evalSystemForLevel,
} from "../server/prompt.ts";
import {
  detectKind,
  docxToText,
  chunkText,
  parseExtractResult,
  mergeKps,
} from "../server/docs.ts";
import { parseCoachReport, buildCoachPayload } from "../server/coach.ts";
import { parseAssessment, mockAssessment } from "../server/assess.ts";

test("level normalization: CEFR legacy codes map into the language's evaluation systems", () => {
  assert.equal(normalizeLevelCode("es", "A2"), "dele-a2");
  assert.equal(normalizeLevelCode("es", "B2"), "dele-b2");
  assert.equal(normalizeLevelCode("es", "ielts-7.0"), "dele-c1", "foreign system maps via CEFR");
  assert.equal(normalizeLevelCode("es", "garbage"), "dele-a2");

  assert.equal(normalizeLevelCode("en", "B2"), "ielts-6.0");
  assert.equal(normalizeLevelCode("en", "B2", "cambridge"), "cambridge-b2");
  assert.equal(normalizeLevelCode("en", "A1", "cambridge"), "cambridge-a2");
  assert.equal(normalizeLevelCode("en", "dele-b1"), "ielts-5.0", "foreign system maps via CEFR");
  assert.equal(normalizeLevelCode("en", "cambridge-c1", "ielts"), "ielts-7.0");
  assert.equal(normalizeLevelCode("en", "ielts-6.5", "ielts"), "ielts-6.5");
});

test("evaluation systems: levels, rubrics, pass rules, language availability", () => {
  assert.deepEqual(systemsForLang("en"), ["ielts", "cambridge"]);
  assert.deepEqual(systemsForLang("es"), ["dele"]);

  for (const [id, sys] of Object.entries(EVAL_SYSTEMS)) {
    assert.ok(sys.levels.length >= 5, `${id} has levels`);
    for (const lv of sys.levels) {
      const prof = LEVEL_PROFILES[lv];
      assert.ok(prof, `profile ${lv} exists`);
      assert.equal(prof.system, id);
      assert.equal(prof.rubric.length >= 3, true, `${lv} has rubric`);
      if (id === "ielts") {
        assert.equal(prof.passRule.threshold, Number(lv.split("-")[1]), "IELTS level's own band is its threshold");
      } else {
        assert.equal(prof.passRule.threshold, sys.passThreshold);
      }
      assert.equal(prof.passRule.scaleMax, sys.scaleMax);
      assert.ok(prof.contract.sentenceWords[0] < prof.contract.sentenceWords[1]);
      assert.ok(prof.contract.grammarCeiling.length > 0);
      assert.ok(prof.contract.vocabBand);
    }
  }
  assert.equal(EVAL_SYSTEMS.ielts.passThreshold, 6.5);
  assert.equal(EVAL_SYSTEMS.ielts.scaleMax, 9);
  assert.equal(EVAL_SYSTEMS.cambridge.passThreshold, 3);
  assert.equal(EVAL_SYSTEMS.cambridge.scaleMax, 5);
  assert.equal(EVAL_SYSTEMS.dele.passThreshold, 2);
  assert.equal(EVAL_SYSTEMS.dele.scaleMax, 3);
  assert.equal(evalSystemForLevel("cambridge-b2"), "cambridge");
  assert.equal(evalSystemForLevel("dele-b1"), "dele");
  assert.equal(resolveLevelProfile("en", "ielts-7.0").code, "ielts-7.0");
  assert.deepEqual(LANGS.en.systems ?? systemsForLang("en"), ["ielts", "cambridge"]);
});

test("buildInstructions carries the level contract, rubric summary and focus knowledge points", () => {
  const p = resolveLevelProfile("es", "dele-a2");
  const text = buildInstructions({
    targetLang: "es",
    variant: "es-ES",
    level: "dele-a2",
    scenario: "cafe",
    mode: "immersion",
    focusKps: [{ id: 1, term: "por favor", kind: "phrase", meaningZh: "请", example: "Un café, por favor." }],
  });
  assert.match(text, /DELE A2/);
  assert.match(text, /Level contract/);
  assert.match(text, /Sentence length: \d+–\d+ words/);
  assert.match(text, /Grammar ceiling/);
  assert.match(text, /knowledge points to consolidate/i);
  assert.match(text, /por favor/);
  assert.match(text, /Un café, por favor\./);
  assert.ok(text.length > 1200);
  // IELTS prompt uses band rubric
  const ielts = buildInstructions({ targetLang: "en", variant: "en-GB", level: "ielts-6.5", scenario: "job_interview", mode: "scaffold" });
  assert.match(ielts, /IELTS 6\.5/);
  assert.match(ielts, /Level contract/);
  // Unknown level falls back safely
  const fb = buildInstructions({ targetLang: "en", variant: "en-US", level: "nonsense", scenario: "free_talk", mode: "immersion" });
  assert.match(fb, /IELTS 5\.0/);
});

test("coach report: level_signal + kp_used parsing and payload", () => {
  const payload = buildCoachPayload({
    targetLang: "es",
    variant: "es-ES",
    level: "dele-a2",
    evalSystem: "dele",
    mode: "immersion",
    scenario: "cafe",
    userText: "Quiero un café",
    assistantText: "¡Claro! ¿Solo o con leche?",
    recentTurns: [],
    focusKps: [{ id: 7, term: "por favor", kind: "phrase", meaningZh: "请", example: "Un café, por favor." }],
  });
  assert.equal(payload.evaluation_system, "dele");
  assert.match(String(payload.target_level), /DELE A2/);
  assert.deepEqual(payload.focus_knowledge_points, [{ id: 7, term: "por favor", kind: "phrase", meaning_zh: "请", example: "Un café, por favor." }]);

  const report = parseCoachReport(
    JSON.stringify({
      corrections: [{ original: "Quiero un café", corrected: "Quiero un café, por favor.", type: "vocab", explanation_zh: "更礼貌" }],
      translation_zh: "我想要一杯咖啡。",
      new_vocab: [{ term: "leche", pos: "n.f.", meaning_zh: "牛奶", example: "con leche" }],
      next_hint_zh: "试试 con leche",
      level_signal: "on",
      kp_used: [{ id: 7, ok: true }],
    }),
  );
  assert.ok(report);
  assert.equal(report.level_signal, "on");
  assert.deepEqual(report.kp_used, [{ id: 7, ok: true }]);
  assert.equal(report.corrections.length, 1);

  // bad types are normalized, unknown kp ids dropped, too many corrections trimmed to 2
  const messy = parseCoachReport({
    corrections: [
      { original: "a", corrected: "b", type: "spelling", explanation_zh: "x" },
      { original: "c", corrected: "d", type: "grammar", explanation_zh: "y" },
      { original: "e", corrected: "f", type: "vocab", explanation_zh: "z" },
    ],
    translation_zh: "t",
    new_vocab: [],
    next_hint_zh: "h",
    level_signal: "above",
    kp_used: [{ id: "bad", ok: true }, { id: 7, ok: false }],
  });
  assert.equal(messy.corrections.length, 2);
  assert.equal(messy.corrections[0].type, "grammar", "unknown correction type normalized");
  assert.deepEqual(messy.kp_used, [{ id: 7, ok: false }]);
  assert.equal(messy.level_signal, "above");
  assert.equal(parseCoachReport("not json"), null);
});

test("assessment parsing + mock assessment for every system", () => {
  for (const lv of ["ielts-6.5", "cambridge-b2", "dele-a2"]) {
    const prof = LEVEL_PROFILES[lv];
    const mock = mockAssessment(prof, { on: 3, above: 1, below: 0 }, 5);
    const parsed = parseAssessment(mock, prof);
    assert.ok(parsed, `${lv} mock payload parses`);
    assert.equal(parsed.criteria.length, prof.rubric.length);
    assert.equal(parsed.overall.pass, true);
    assert.equal(parsed.estimated_level, lv);
    assert.equal(parsed.confidence, "medium");
    // scores are clamped/rounded to the system step
    for (const c of parsed.criteria) {
      if (c.score === null) continue;
      assert.ok(c.score >= 0 && c.score <= prof.passRule.scaleMax);
    }
  }
  const prof = LEVEL_PROFILES["dele-a2"];
  const bad = parseAssessment({ overall: {}, criteria: "nope" }, prof);
  assert.equal(bad, null, "invalid assessment rejected");
  // out-of-range score is clamped; missing criteria get null score
  const partial = parseAssessment(
    { overall: { score: 99, pass: true }, criteria: [{ key: "correccion", score: 99, comment_zh: "ok" }], strengths_zh: ["x"], next_steps_zh: ["y"] },
    prof,
  );
  assert.ok(partial);
  assert.equal(partial.overall.score, prof.passRule.scaleMax);
  assert.equal(partial.criteria.find((c) => c.key === "correccion").score, prof.passRule.scaleMax);
  assert.equal(partial.criteria.find((c) => c.key === "fluidez").score, null);
});

test("documents: type detection, docx text, chunking, kp extraction parsing & merge", () => {
  assert.equal(detectKind("a.pdf", ""), "pdf");
  assert.equal(detectKind("a.DOCX", ""), "docx");
  assert.equal(detectKind("a.md", ""), "text");
  assert.equal(detectKind("a.txt", "text/plain"), "text");
  assert.equal(detectKind("a.png", "image/png"), null);
  assert.equal(detectKind("a.exe", ""), null);

  const zip = zipSync({
    "word/document.xml": strToU8(
      `<w:document><w:body><w:p><w:r><w:t>Hola &amp; adiós</w:t></w:r></w:p><w:p><w:r><w:t>Segunda línea</w:t></w:r></w:p></w:body></w:document>`,
    ),
  });
  const text = docxToText(zip);
  assert.match(text, /Hola & adiós/);
  assert.match(text, /Segunda línea/);
  assert.throws(() => docxToText(strToU8("not a zip")), /无法解析 Word/);

  const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i}. `).join("");
  const chunks = chunkText(long, 300, 50);
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((c) => c.length <= 300));
  assert.ok(chunks.join(" ").includes("Sentence number 0"));
  assert.ok(chunks.join(" ").includes("Sentence number 59"));
  assert.deepEqual(chunkText(""), []);

  const extracted = parseExtractResult(
    JSON.stringify({
      language: "es",
      knowledge_points: [
        { kind: "vocab", term: "la cuenta", meaning_zh: "账单", example: "La cuenta, por favor.", note: "", level_hint: "A2" },
        { kind: "weird", term: "pagar", meaning_zh: "付款", example: "", note: "", level_hint: "A2" },
        { kind: "grammar", term: "", meaning_zh: "empty term dropped" },
      ],
    }),
  );
  assert.ok(extracted);
  assert.equal(extracted.language, "es");
  assert.equal(extracted.points.length, 2);
  assert.equal(extracted.points[1].kind, "vocab", "unknown kind normalized to vocab");
  assert.equal(parseExtractResult("garbage"), null);

  const merged = mergeKps([
    { kind: "vocab", term: "La Cuenta", meaning_zh: "账单", example: "", note: "n.f.", level_hint: "A2", source_chunk_idx: 0, source_quote: "" },
    { kind: "vocab", term: "la  cuenta", meaning_zh: "", example: "La cuenta, por favor.", note: "常用", level_hint: "A2", source_chunk_idx: 1, source_quote: "" },
    { kind: "phrase", term: "por favor", meaning_zh: "请", example: "", note: "", level_hint: "A1", source_chunk_idx: 0, source_quote: "" },
  ]);
  assert.equal(merged.length, 2, "case/space-insensitive dedupe");
  const cuenta = merged.find((m) => m.term.toLowerCase().includes("cuenta"));
  assert.equal(cuenta.example, "La cuenta, por favor.");
  assert.match(cuenta.note, /n\.f\..*常用/);

  const many = mergeKps(
    [
      ...Array.from({ length: 5 }, (_, i) => ({ kind: "vocab", term: `v${i}`, meaning_zh: "", example: "", note: "", level_hint: "", source_chunk_idx: 0, source_quote: "" })),
      { kind: "grammar", term: "g1", meaning_zh: "", example: "", note: "", level_hint: "", source_chunk_idx: 0, source_quote: "" },
    ],
    3,
  );
  assert.equal(many.length, 3);
  assert.equal(many.some((m) => m.kind === "grammar"), true, "grammar has priority when truncating");
});
