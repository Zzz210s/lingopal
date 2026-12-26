import test from "node:test";
import assert from "node:assert/strict";

import {
  EVAL_SYSTEMS,
  LANGS,
  LEVELS,
  LEVEL_PROFILES,
  buildInstructions,
  evalSystemForLevel,
  normalizeLevelCode,
  resolveLevelProfile,
  systemsForLang,
} from "../server/prompt.ts";

const LANGS_BY_KEY = {
  en: ["ielts", "cambridge", "toefl"],
  es: ["dele", "siele"],
  fr: ["delf"],
  ja: ["jlpt"],
};

test("langs: en/es/fr/ja are all present with coherent variants", () => {
  assert.deepEqual(Object.keys(LANGS).sort(), ["en", "es", "fr", "ja"]);

  for (const code of ["en", "es", "fr", "ja"]) {
    const lang = LANGS[code];
    assert.ok(lang, `${code} exists`);
    assert.equal(lang.code, code);
    assert.ok(lang.name && lang.native, `${code} names present`);
    assert.ok(lang.variants.length >= 1, `${code} has variants`);
    assert.ok(lang.variants.some((v) => v.code === lang.defaultVariant), `${code} defaultVariant matches a variant`);
    for (const v of lang.variants) {
      assert.ok(v.code && v.label && v.hint, `${code} variant fields complete`);
    }
  }

  assert.equal(LANGS.fr.name, "French");
  assert.equal(LANGS.fr.native, "Français");
  assert.equal(LANGS.fr.defaultVariant, "fr-FR");
  assert.deepEqual(LANGS.fr.variants.map((v) => v.code), ["fr-FR"]);
  assert.equal(LANGS.fr.variants[0].label, "法国标准法语");

  assert.equal(LANGS.ja.name, "Japanese");
  assert.equal(LANGS.ja.native, "日本語");
  assert.equal(LANGS.ja.defaultVariant, "ja-JP");
  assert.deepEqual(LANGS.ja.variants.map((v) => v.code), ["ja-JP"]);
  assert.equal(LANGS.ja.variants[0].label, "标准东京日语");

  // Legacy constants and en/es data stay intact.
  assert.deepEqual(LEVELS, ["A1", "A2", "B1", "B2", "C1", "C2"]);
  assert.equal(LANGS.es.defaultVariant, "es-ES");
  assert.ok(LANGS.es.variants.some((v) => v.code === "es-MX"));
  assert.equal(LANGS.en.defaultVariant, "en-US");
});

test("systemsForLang maps every language to its evaluation systems", () => {
  for (const [lang, systems] of Object.entries(LANGS_BY_KEY)) {
    assert.deepEqual(systemsForLang(lang), systems, `${lang} systems`);
  }
});

test("evaluation systems: catalogue fields, scales and levels", () => {
  const expectedScales = {
    ielts: { scaleMax: 9, scaleStep: 0.5, passThreshold: 6.5 },
    cambridge: { scaleMax: 5, scaleStep: 0.5, passThreshold: 3 },
    toefl: { scaleMax: 30, scaleStep: 1, passThreshold: 20 },
    dele: { scaleMax: 3, scaleStep: 0.25, passThreshold: 2 },
    siele: { scaleMax: 250, scaleStep: 1, passThreshold: 125 },
    delf: { scaleMax: 25, scaleStep: 0.5, passThreshold: 12.5 },
    jlpt: { scaleMax: 5, scaleStep: 0.5, passThreshold: 3 },
  };

  assert.deepEqual(Object.keys(EVAL_SYSTEMS).sort(), Object.keys(expectedScales).sort());
  for (const [id, sys] of Object.entries(EVAL_SYSTEMS)) {
    assert.equal(sys.id, id);
    assert.ok(sys.lang in LANGS_BY_KEY);
    assert.ok(LANGS_BY_KEY[sys.lang].includes(id), `${id} belongs to its language`);
    assert.ok(sys.name && sys.nameZh && sys.noteZh, `${id} display fields present`);
    assert.ok(sys.criteria.length >= 3, `${id} has at least 3 criteria`);
    assert.ok(sys.levels.length >= 5, `${id} has at least 5 levels`);
    assert.ok(sys.levels.includes(sys.levels[0]));
    for (const level of sys.levels) {
      assert.ok(LEVEL_PROFILES[level], `${level} profile exists`);
    }
    assert.deepEqual(
      { scaleMax: sys.scaleMax, scaleStep: sys.scaleStep, passThreshold: sys.passThreshold },
      expectedScales[id],
      `${id} scale`,
    );
  }

  assert.match(EVAL_SYSTEMS.jlpt.noteZh, /没有口语/);
  assert.match(EVAL_SYSTEMS.siele.noteZh, /没有官方及格线/);
  assert.equal(EVAL_SYSTEMS.toefl.criteria.map((c) => c.key).join(","), "topic_development,delivery,language_use");
  assert.equal(EVAL_SYSTEMS.siele.criteria.map((c) => c.key).join(","), "coherencia,fluidez,correccion,alcance");
  assert.equal(EVAL_SYSTEMS.delf.criteria.map((c) => c.key).join(","), "coherence,lexical_range,grammar_accuracy,pronunciation");
  assert.equal(EVAL_SYSTEMS.jlpt.criteria.map((c) => c.key).join(","), "fluency_coherence,vocabulary,grammar,pronunciation");
});

test("level profiles: complete, consistent with systems, and no orphan codes", () => {
  for (const [id, sys] of Object.entries(EVAL_SYSTEMS)) {
    const criteriaKeys = sys.criteria.map((c) => c.key).sort();
    for (const code of sys.levels) {
      const profile = LEVEL_PROFILES[code];
      assert.ok(profile, `profile ${code} exists`);
      assert.equal(profile.code, code, `${code} code matches key`);
      assert.equal(profile.system, id, `${code} system matches`);
      assert.ok(profile.cefr && profile.label && profile.labelZh && profile.targetZh, `${code} text fields`);

      // Rubric keys must match the system criteria exactly, each with a Chinese descriptor.
      assert.deepEqual(
        profile.rubric.map((r) => r.key).sort(),
        criteriaKeys,
        `${code} rubric keys match ${id} criteria`,
      );
      assert.equal(profile.rubric.length, sys.criteria.length);
      for (const r of profile.rubric) {
        assert.ok(r.labelZh, `${code}/${r.key} labelZh`);
        assert.ok(r.descriptorZh, `${code}/${r.key} descriptorZh`);
      }

      // Tutor contract shape.
      const c = profile.contract;
      assert.ok(Array.isArray(c.sentenceWords) && c.sentenceWords.length === 2, `${code} sentenceWords`);
      assert.equal(typeof c.sentenceWords[0], "number");
      assert.equal(typeof c.sentenceWords[1], "number");
      assert.ok(c.sentenceWords[0] < c.sentenceWords[1], `${code} sentenceWords min<max`);
      assert.ok(c.grammarCeiling.length > 0, `${code} grammarCeiling`);
      assert.ok(c.grammarTargets.length > 0, `${code} grammarTargets`);
      assert.ok(c.vocabBand && c.pace && c.questionStyle && c.idiomUse, `${code} contract text fields`);

      // Pass rule.
      assert.ok(profile.passRule, `${code} passRule`);
      assert.ok(profile.passRule.threshold > 0, `${code} threshold > 0`);
      assert.ok(profile.passRule.threshold <= profile.passRule.scaleMax, `${code} threshold <= scaleMax`);
      assert.equal(profile.passRule.scaleMax, sys.scaleMax);
      assert.equal(profile.passRule.step, sys.scaleStep);

      // nextUp points at a real level in the same system (or itself at the top).
      assert.ok(profile.nextUp, `${code} nextUp present`);
      assert.ok(sys.levels.includes(profile.nextUp), `${code} nextUp is a valid ${id} level`);
    }
  }

  const listed = new Set(Object.values(EVAL_SYSTEMS).flatMap((sys) => sys.levels));
  for (const [code, profile] of Object.entries(LEVEL_PROFILES)) {
    assert.ok(listed.has(code), `profile ${code} is listed in a system`);
    assert.ok(EVAL_SYSTEMS[profile.system].levels.includes(code), `profile ${code} belongs to its system levels`);
  }

  // Representative level thresholds.
  assert.equal(LEVEL_PROFILES["toefl-20"].passRule.threshold, 20);
  assert.equal(LEVEL_PROFILES["siele-b1"].passRule.threshold, 125);
  assert.equal(LEVEL_PROFILES["delf-b1"].passRule.threshold, 12.5);
  assert.equal(LEVEL_PROFILES["jlpt-n3"].passRule.threshold, 3);
});

test("buildInstructions handles French and Japanese levels without hardcoded en/es wording", () => {
  const fr = buildInstructions({
    targetLang: "fr",
    variant: "fr-FR",
    level: "delf-b1",
    scenario: "cafe",
    mode: "immersion",
  });
  assert.match(fr, /delf-b1/);
  assert.match(fr, /DELF B1/);
  assert.match(fr, /French/);
  assert.match(fr, /Level contract/);
  assert.doesNotMatch(fr, /target language is Spanish/);

  const ja = buildInstructions({
    targetLang: "ja",
    variant: "ja-JP",
    level: "jlpt-n3",
    scenario: "job_interview",
    mode: "scaffold",
  });
  assert.match(ja, /jlpt-n3/);
  assert.match(ja, /JLPT N3/);
  assert.match(ja, /Japanese/);
  assert.match(ja, /Level contract/);
  assert.doesNotMatch(ja, /target language is Spanish/);

  const toefl = buildInstructions({
    targetLang: "en",
    variant: "en-US",
    level: "toefl-24",
    scenario: "travel",
    mode: "immersion",
  });
  assert.match(toefl, /toefl-24/);
  assert.match(toefl, /TOEFL iBT 24/);
});

test("normalizeLevelCode / mapCefrLike cross-language CEFR mapping and fallbacks", () => {
  // Native level codes stay valid.
  assert.equal(normalizeLevelCode("fr", "delf-b1"), "delf-b1");
  assert.equal(normalizeLevelCode("ja", "jlpt-n3"), "jlpt-n3");
  assert.equal(normalizeLevelCode("en", "toefl-20"), "toefl-20");
  assert.equal(normalizeLevelCode("es", "siele-b1"), "siele-b1");
  assert.equal(evalSystemForLevel("toefl-24"), "toefl");
  assert.equal(evalSystemForLevel("siele-c1"), "siele");
  assert.equal(evalSystemForLevel("delf-b2"), "delf");
  assert.equal(evalSystemForLevel("dalf-c1"), "delf");
  assert.equal(evalSystemForLevel("jlpt-n2"), "jlpt");
  assert.equal(evalSystemForLevel("not-a-level"), null);

  // Legacy CEFR codes map into the target language's default system.
  assert.equal(normalizeLevelCode("fr", "B1"), "delf-b1");
  assert.equal(normalizeLevelCode("fr", "C1"), "dalf-c1");
  assert.equal(normalizeLevelCode("ja", "B1"), "jlpt-n3");
  assert.equal(normalizeLevelCode("ja", "C1"), "jlpt-n1");
  assert.equal(normalizeLevelCode("en", "B2", "toefl"), "toefl-20");
  assert.equal(normalizeLevelCode("es", "B1", "siele"), "siele-b1");

  // Cross-language / cross-system mapping through CEFR.
  assert.equal(normalizeLevelCode("en", "ielts-6.0"), "ielts-6.0");
  assert.equal(normalizeLevelCode("fr", "ielts-6.0"), "delf-b2");
  assert.equal(normalizeLevelCode("ja", "ielts-6.0"), "jlpt-n2");
  assert.equal(normalizeLevelCode("fr", "jlpt-n3"), "delf-b1");
  assert.equal(normalizeLevelCode("ja", "delf-b1"), "jlpt-n3");
  assert.equal(normalizeLevelCode("en", "dele-b1"), "ielts-5.0");
  assert.equal(normalizeLevelCode("en", "jlpt-n3"), "ielts-5.0");
  assert.equal(normalizeLevelCode("es", "ielts-7.0"), "dele-c1");
  assert.equal(normalizeLevelCode("fr", "delf-b1", "jlpt"), "delf-b1", "invalid system for language is ignored");
  assert.equal(resolveLevelProfile("fr", "ielts-6.0").code, "delf-b2");
  assert.equal(resolveLevelProfile("ja", "jlpt-n3").code, "jlpt-n3");

  // Invalid codes fall back to the first level of the requested system.
  assert.equal(normalizeLevelCode("fr", "garbage"), "delf-a1");
  assert.equal(normalizeLevelCode("ja", "garbage"), "jlpt-n5");
  assert.equal(normalizeLevelCode("en", "garbage", "toefl"), "toefl-14");
  assert.equal(normalizeLevelCode("en", "garbage", "ielts"), "ielts-4.5");
  assert.equal(normalizeLevelCode("es", "garbage", "siele"), "siele-a1");
  assert.equal(normalizeLevelCode("es", "garbage", "dele"), "dele-a1");

  // Legacy en/es behavior remains when no explicit system is supplied.
  assert.equal(normalizeLevelCode("es", "A2"), "dele-a2");
  assert.equal(normalizeLevelCode("es", "garbage"), "dele-a2");
  assert.equal(normalizeLevelCode("en", "B2"), "ielts-6.0");
  assert.equal(normalizeLevelCode("en", "garbage"), "ielts-5.0");
});

test("normalizeLevelCode: near-miss numeric codes snap to the nearest level", () => {
  assert.equal(normalizeLevelCode("en", "ielts-6", "ielts"), "ielts-6.0");
  assert.equal(normalizeLevelCode("en", "ielts-6.2", "ielts"), "ielts-6.0");
  assert.equal(normalizeLevelCode("en", "ielts-6.9", "ielts"), "ielts-7.0");
  assert.equal(normalizeLevelCode("en", "toefl-23", "toefl"), "toefl-24");
  assert.equal(normalizeLevelCode("en", "toefl-10", "toefl"), "toefl-14");
});
