import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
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
  epubToText,
  pptxToText,
  parseDocument,
  chunkText,
  parseExtractResult,
  mergeKps,
  startExtraction,
  getQueueState,
} from "../server/docs.ts";
import { initDb, closeDb, createDoc, getDocRow, updateDoc, addDocChunks, deleteDoc } from "../server/db.ts";

initDb(":memory:");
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
  assert.deepEqual(systemsForLang("en"), ["ielts", "cambridge", "toefl"]);
  assert.deepEqual(systemsForLang("es"), ["dele", "siele"]);
  assert.deepEqual(systemsForLang("fr"), ["delf"]);
  assert.deepEqual(systemsForLang("ja"), ["jlpt"]);

  for (const [id, sys] of Object.entries(EVAL_SYSTEMS)) {
    assert.ok(sys.levels.length >= 5, `${id} has levels`);
    for (const lv of sys.levels) {
      const prof = LEVEL_PROFILES[lv];
      assert.ok(prof, `profile ${lv} exists`);
      assert.equal(prof.system, id);
      assert.equal(prof.rubric.length >= 3, true, `${lv} has rubric`);
      if (id === "ielts" || id === "toefl") {
        assert.equal(prof.passRule.threshold, Number(lv.split("-")[1]), "level's own score is its threshold");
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
  assert.deepEqual(LANGS.en.systems ?? systemsForLang("en"), ["ielts", "cambridge", "toefl"]);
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

function listenServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

function closeServer(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

test("documents: detectKind supports epub / pptx / audio / subtitles", () => {
  assert.equal(detectKind("book.epub", ""), "epub");
  assert.equal(detectKind("x.bin", "application/epub+zip"), "epub");
  assert.equal(detectKind("deck.pptx", ""), "pptx");
  assert.equal(
    detectKind("x.bin", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    "pptx",
  );
  for (const ext of ["wav", "mp3", "m4a", "ogg", "flac"]) {
    assert.equal(detectKind(`clip.${ext}`, ""), "audio", `.${ext} detected as audio`);
  }
  assert.equal(detectKind("x.bin", "audio/wav"), "audio");
  assert.equal(detectKind("subs.srt", ""), "text");
  assert.equal(detectKind("subs.vtt", "text/vtt"), "text");
  assert.equal(detectKind("a.png", "image/png"), null);
});

test("documents: EPUB extraction follows spine order and decodes entities", async () => {
  const longA = "Chapter alpha content &amp; details. " .repeat(6);
  const longB = "Chapter beta content &lt;with&gt; entities. ".repeat(6);
  const zip = zipSync({
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8(
      `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    ),
    "OEBPS/content.opf": strToU8(
      `<?xml version="1.0"?><package><manifest>` +
        `<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>` +
        `<item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>` +
        `</manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>`,
    ),
    "OEBPS/a.xhtml": strToU8(
      `<html><head><title>Skip me</title><style>body{color:red}</style></head><body><script>alert(1)</script><p>${longA}</p></body></html>`,
    ),
    "OEBPS/b.xhtml": strToU8(
      `<html><body><div>${longB}</div></body></html>`,
    ),
  });
  const direct = epubToText(zip);
  assert.ok(direct.indexOf("Chapter beta") < direct.indexOf("Chapter alpha"), "spine order wins over filename order");
  assert.match(direct, /content & details/);
  assert.match(direct, /content <with> entities/);
  assert.doesNotMatch(direct, /alert\(1\)|color:red|Skip me/);

  const parsed = await parseDocument("book.epub", "application/epub+zip", Buffer.from(zip));
  assert.equal(parsed.kind, "epub");
  assert.ok(parsed.text.indexOf("Chapter beta") < parsed.text.indexOf("Chapter alpha"));
  assert.throws(() => epubToText(strToU8("not a zip")), /无法解析 EPUB/);

  // fallback when container/OPF is missing: html files by filename order
  const fb = zipSync({
    "b.html": strToU8(`<html><body><p>${longB}</p></body></html>`),
    "a.html": strToU8(`<html><body><p>${longA}</p></body></html>`),
  });
  const fbText = epubToText(fb);
  assert.ok(fbText.indexOf("Chapter alpha") < fbText.indexOf("Chapter beta"));
});

test("documents: PPTX extraction orders slides numerically and decodes entities", async () => {
  const t1 = "Slide one text &amp; more. ".repeat(8);
  const t2 = "Slide two text &#233; extra. ".repeat(8);
  const slideXml = (txt) =>
    strToU8(`<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${txt}</a:t></a:r></a:p><a:p><a:r><a:t>Second line</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  const zip = zipSync({
    "ppt/slides/slide10.xml": slideXml("Slide ten after"),
    "ppt/slides/slide2.xml": slideXml(t2),
    "ppt/slides/slide1.xml": slideXml(t1),
  });
  const text = pptxToText(zip);
  assert.ok(text.indexOf("Slide one") < text.indexOf("Slide two"));
  assert.ok(text.indexOf("Slide two") < text.indexOf("Slide ten"), "numeric order: slide2 before slide10");
  assert.match(text, /text & more/);
  assert.match(text, /text é extra/);
  assert.match(text, /Second line/);

  const parsed = await parseDocument("deck.pptx", "", Buffer.from(zip));
  assert.equal(parsed.kind, "pptx");
  assert.ok(parsed.text.indexOf("Slide one") < parsed.text.indexOf("Slide two"));
  assert.throws(() => pptxToText(zipSync({ "ppt/slides/notes.xml": strToU8("x") })), /未找到幻灯片/);
  assert.throws(() => pptxToText(strToU8("not a zip")), /无法解析 PowerPoint/);
});

test("documents: audio parsing uses sidecar /asr_file and friendly errors", async () => {
  const transcript = "hello audio transcript this is enough long text for audio";
  let seen = null;
  const { srv, port } = await listenServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen = {
        url: req.url,
        method: req.method,
        contentType: req.headers["content-type"],
        body: Buffer.concat(chunks),
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: transcript, language: "en" }));
    });
  });
  try {
    const cfg = { voiceSidecarUrl: `http://127.0.0.1:${port}` };
    const audio = Buffer.from("fake-wav-bytes");
    const parsed = await parseDocument("a.wav", "audio/wav", audio, cfg);
    assert.equal(parsed.kind, "audio");
    assert.equal(parsed.text, transcript);
    assert.equal(seen.method, "POST");
    assert.equal(seen.url, "/asr_file");
    assert.equal(seen.contentType, "audio/wav");
    assert.deepEqual(seen.body, audio);

    // lang query param + non-audio mime falls back to octet-stream
    const cfgLang = { voiceSidecarUrl: `http://127.0.0.1:${port}` };
    await parseDocument("b.mp3", "text/plain", audio, cfgLang);
    assert.equal(seen.contentType, "application/octet-stream");

    // no cfg
    await assert.rejects(() => parseDocument("a.wav", "audio/wav", audio), /音频转写需要服务端配置/);

    // too large (>25MB)
    const big = Buffer.alloc(25 * 1024 * 1024 + 1);
    await assert.rejects(() => parseDocument("big.wav", "audio/wav", big, cfg), /音频文件过大（最大 25MB）/);
  } finally {
    await closeServer(srv);
  }

  // unreachable sidecar → friendly Chinese error
  const tmp = await listenServer((req, res) => res.end());
  const deadPort = tmp.port;
  await closeServer(tmp.srv);
  await assert.rejects(
    () => parseDocument("a.wav", "audio/wav", Buffer.from("abc"), { voiceSidecarUrl: `http://127.0.0.1:${deadPort}` }),
    /音频转写失败：本地语音 sidecar 未启动或不可用（请先运行 voice\\start_voice\.cmd）——/,
  );
});

test("documents: extraction queue runs serially and reports queued state", async () => {
  let active = 0;
  let maxConcurrent = 0;
  const { srv, port } = await listenServer((req, res) => {
    active += 1;
    maxConcurrent = Math.max(maxConcurrent, active);
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      setTimeout(() => {
        active -= 1;
        const payload = {
          language: "en",
          knowledge_points: [{ kind: "vocab", term: "hello", meaning_zh: "你好", example: "", note: "", level_hint: "A1" }],
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ output_text: JSON.stringify(payload), usage: { input_tokens: 10, output_tokens: 10 } }));
      }, 150);
    });
  });
  const doc1 = createDoc({ title: "d1", filename: "d1.txt", mime: "text/plain", size_bytes: 10, char_count: 10 });
  const doc2 = createDoc({ title: "d2", filename: "d2.txt", mime: "text/plain", size_bytes: 10, char_count: 10 });
  addDocChunks(doc1.id, ["first document chunk"]);
  addDocChunks(doc2.id, ["second document chunk"]);
  updateDoc(doc1.id, { progress_total: 1 });
  updateDoc(doc2.id, { progress_total: 1 });
  const cfg = {
    openaiApiKey: "test-key",
    openaiBaseUrl: `http://127.0.0.1:${port}`,
    extractModel: "test-model",
    coachModel: "test-model",
  };
  try {
    startExtraction(doc1.id, cfg);
    startExtraction(doc2.id, cfg);
    // second doc queued while first is extracting
    assert.equal(getDocRow(doc1.id).status, "extracting");
    assert.equal(getDocRow(doc2.id).status, "queued");
    // duplicate queue request is ignored
    startExtraction(doc2.id, cfg);
    assert.deepEqual(getQueueState().queued, [doc2.id]);
    assert.equal(getQueueState().running, doc1.id);

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      const s1 = getDocRow(doc1.id)?.status;
      const s2 = getDocRow(doc2.id)?.status;
      if (s1 === "ready" && s2 === "ready") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const r1 = getDocRow(doc1.id);
    const r2 = getDocRow(doc2.id);
    assert.equal(r1.status, "ready", `doc1 ready (error: ${r1.error})`);
    assert.equal(r2.status, "ready", `doc2 ready (error: ${r2.error})`);
    assert.equal(r1.kp_count, 1);
    assert.equal(r2.kp_count, 1);
    assert.equal(maxConcurrent, 1, "extraction requests must not overlap");
    assert.deepEqual(getQueueState(), { running: null, queued: [] });
  } finally {
    await closeServer(srv);
    deleteDoc(doc1.id);
    deleteDoc(doc2.id);
    closeDb();
  }
});
