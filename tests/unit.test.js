import test from "node:test";
import assert from "node:assert/strict";

import { buildInstructions, LANGS, SCENARIOS, LEVELS, COACH_SCHEMA } from "../server/prompt.ts";
import {
  estimateRealtimeCost,
  estimateTranscribeCost,
  loadConfig,
  resolveProvider,
  realtimePrice,
  coachPrice,
  textHeaders,
  isOpenCodeGo,
  TRANSCRIBE_USD_PER_MIN,
} from "../server/config.ts";
import { parseCoachReport } from "../server/coach.ts";

test("prompt: Spanish Castilian instructions include variant hints and learner level", () => {
  const text = buildInstructions({
    targetLang: "es",
    variant: "es-ES",
    level: "A2",
    scenario: "cafe",
    mode: "immersion",
  });
  assert.match(text, /Spain|Castilian|España/i);
  assert.match(text, /A2/);
  assert.match(text, /café|coffee|restaurant/i);
  assert.match(text, /1–2|1-2|two short/i);
});

test("prompt: English scaffold mode mentions Chinese hints", () => {
  const text = buildInstructions({
    targetLang: "en",
    variant: "en-US",
    level: "B1",
    scenario: "job_interview",
    mode: "scaffold",
  });
  assert.match(text, /American English|en-US|US/i);
  assert.match(text, /B1/);
  assert.match(text, /中文|Chinese/);
  assert.match(text, /interview/i);
});

test("prompt: catalogue integrity", () => {
  assert.deepEqual(Object.keys(LANGS).sort(), ["en", "es"]);
  assert.equal(LANGS.es.defaultVariant, "es-ES");
  assert.ok(LANGS.es.variants.some((v) => v.code === "es-ES"));
  assert.ok(LANGS.en.variants.some((v) => v.code === "en-US"));
  assert.ok(SCENARIOS.length >= 8);
  assert.ok(SCENARIOS.some((s) => s.id === "cafe"));
  assert.deepEqual(LEVELS, ["A1", "A2", "B1", "B2", "C1", "C2"]);
  assert.equal(COACH_SCHEMA.type, "object");
  assert.equal(COACH_SCHEMA.additionalProperties, false);
  assert.ok(COACH_SCHEMA.required.includes("corrections"));
  assert.equal(COACH_SCHEMA.properties.corrections.maxItems, 2);
  assert.equal(COACH_SCHEMA.properties.new_vocab.maxItems, 3);
});

test("config: realtime cost from token usage (mini)", () => {
  const usd = estimateRealtimeCost("gpt-realtime-2.1-mini", {
    input_tokens: 2_000_000,
    output_tokens: 1_000_000,
    input_token_details: { audio_tokens: 1_500_000, text_tokens: 500_000, cached_tokens: 200_000 },
    output_token_details: { audio_tokens: 900_000, text_tokens: 100_000 },
  });
  // audioIn uncached 1.3M*10/1M + cached 0.2M*0.3/1M + textIn 0.5M*0.6/1M
  // + audioOut 0.9M*20/1M + textOut 0.1M*2.4/1M
  const expected = 1.3 * 10 + 0.2 * 0.3 + 0.5 * 0.6 + 0.9 * 20 + 0.1 * 2.4;
  assert.ok(Math.abs(usd - expected) < 1e-9, `${usd} vs ${expected}`);
  assert.equal(estimateRealtimeCost("gpt-realtime-2.1-mini", null), 0);
  assert.equal(realtimePrice("unknown-model").audioIn, 10);
});

test("config: transcription cost per minute", () => {
  assert.ok(Math.abs(estimateTranscribeCost(60_000) - TRANSCRIBE_USD_PER_MIN) < 1e-12);
  assert.ok(Math.abs(estimateTranscribeCost(15_000) - 0.001125) < 1e-9);
  assert.equal(estimateTranscribeCost(0), 0);
});

test("config: provider resolution follows key & preference", () => {
  const saved = { ...process.env };
  const keys = ["VOICE_PROVIDER", "OPENAI_API_KEY", "OPENAI_BASE_URL", "REALTIME_API_KEY", "LOCAL_LLM_EXE", "LOCAL_LLM_GGUF"];
  process.env.LOCAL_LLM_EXE = "__no_local_llm__.exe";
  process.env.LOCAL_LLM_GGUF = "__no_local_llm__.gguf";
  try {
    delete process.env.OPENAI_BASE_URL;
    delete process.env.REALTIME_API_KEY;
    process.env.VOICE_PROVIDER = "auto";
    process.env.OPENAI_API_KEY = "";
    assert.equal(resolveProvider(loadConfig()), "mock");
    process.env.OPENAI_API_KEY = "sk-test";
    assert.equal(resolveProvider(loadConfig()), "openai");
    process.env.VOICE_PROVIDER = "mock";
    assert.equal(resolveProvider(loadConfig()), "mock");
    // OpenCode Go gateway is text-only: its key must not be used as a realtime key,
    // and without a realtime key the provider falls back to the local-voice pipeline
    // (Qwen3-ASR + local TTS; degrades to browser text-voice if the sidecar is down).
    process.env.VOICE_PROVIDER = "auto";
    process.env.OPENAI_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
    const goCfg = loadConfig();
    assert.equal(goCfg.realtimeApiKey, "");
    assert.equal(resolveProvider(goCfg), "local");
    process.env.VOICE_PROVIDER = "local";
    assert.equal(resolveProvider(loadConfig()), "local");
    process.env.VOICE_PROVIDER = "text";
    assert.equal(resolveProvider(loadConfig()), "text");
    process.env.VOICE_PROVIDER = "auto";
    process.env.REALTIME_API_KEY = "sk-realtime";
    assert.equal(resolveProvider(loadConfig()), "openai");
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test("config: OpenCode Go text headers carry session id and user agent", () => {
  const saved = { ...process.env };
  try {
    process.env.OPENAI_API_KEY = "oc_sk_test";
    process.env.OPENAI_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
    const cfg = loadConfig();
    assert.equal(isOpenCodeGo(cfg.openaiBaseUrl), true);
    const h = textHeaders(cfg);
    assert.match(h["x-opencode-session"], /^lingopal-/);
    assert.match(h["User-Agent"], /LingoPal/);
    process.env.OPENAI_BASE_URL = "https://api.openai.com/v1";
    const h2 = textHeaders(loadConfig());
    assert.equal(h2["x-opencode-session"], undefined);
  } finally {
    for (const k of ["OPENAI_API_KEY", "OPENAI_BASE_URL"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test("config: coach price by model", () => {
  assert.deepEqual(coachPrice("gpt-4o-mini"), { in: 0.15, out: 0.6 });
  assert.deepEqual(coachPrice("nope"), { in: 0.15, out: 0.6 });
});

test("coach: parseCoachReport strips excessive corrections/vocab and tolerates fences", () => {
  const raw = {
    corrections: [
      { original: "a", corrected: "b", type: "grammar", explanation_zh: "x" },
      { original: "c", corrected: "d", type: "vocab", explanation_zh: "y" },
      { original: "e", corrected: "f", type: "word_order", explanation_zh: "z" },
    ],
    translation_zh: "中文",
    new_vocab: [
      { term: "t1", pos: "n.", meaning_zh: "m1", example: "ex" },
      { term: "t2", pos: "v.", meaning_zh: "m2", example: "ex" },
      { term: "t3", pos: "adj.", meaning_zh: "m3", example: "ex" },
      { term: "t4", pos: "adv.", meaning_zh: "m4", example: "ex" },
    ],
    next_hint_zh: "继续",
  };
  const r = parseCoachReport(raw);
  assert.equal(r.corrections.length, 2);
  assert.equal(r.new_vocab.length, 3);
  assert.equal(r.translation_zh, "中文");
  assert.equal(r.next_hint_zh, "继续");

  const fenced = parseCoachReport('```json\n{"corrections":[],"translation_zh":"嗯","new_vocab":[],"next_hint_zh":"好"}\n```');
  assert.ok(fenced);
  assert.equal(fenced.corrections.length, 0);
  assert.equal(fenced.translation_zh, "嗯");

  assert.equal(parseCoachReport("not json at all"), null);
  assert.equal(parseCoachReport(null), null);
});

test("config: realtime cost honours cached_tokens_details.audio_tokens", () => {
  const usage = {
    input_tokens: 2000,
    output_tokens: 1000,
    input_token_details: {
      audio_tokens: 1000,
      text_tokens: 1000,
      cached_tokens: 400,
      cached_tokens_details: { audio_tokens: 300 },
    },
    output_token_details: { audio_tokens: 800, text_tokens: 200 },
  };
  // (1000-300)*32 + 300*0.4 + 1000*4 + 800*64 + 200*24 = 82520 -> $0.08252
  const cost = estimateRealtimeCost("gpt-realtime-2.1", usage);
  assert.ok(Math.abs(cost - 0.08252) < 1e-9, `expected 0.08252, got ${cost}`);
});

test("db: settings patch 仅保留语言/音色，其余选项固定为默认", async () => {
  const { defaultSettings, validateSettingsPatch } = await import("../server/db.ts");
  const base = defaultSettings("marin", 1);

  const switched = validateSettingsPatch({ targetLang: "en", variant: "es-MX", scenario: "nope", level: "ielts-8.0", sessionMinutes: 30 }, base);
  assert.equal(switched.targetLang, "en");
  assert.equal(switched.variant, "en-US", "变体按语言固定");
  assert.equal(switched.evalSystem, "ielts", "英语默认 IELTS");
  assert.equal(switched.level, "ielts-6.0", "水平按语言固定");
  assert.equal(switched.scenario, "free_talk");
  assert.equal(switched.sessionMinutes, 15);

  const back = validateSettingsPatch({ targetLang: "es", ttsEngine: "edge", ttsVoice: "es-ES-ElviraNeural" }, switched);
  assert.equal(back.targetLang, "es");
  assert.equal(back.variant, "es-ES");
  assert.equal(back.evalSystem, "dele", "西语默认 DELE");
  assert.equal(back.level, "dele-a2");
  assert.equal(back.ttsEngine, "edge");
  assert.equal(back.ttsVoice, "es-ES-ElviraNeural");
});

test("latency: takeFirstChunk splits early at sentence / clause / word boundary", async () => {
  const { takeFirstChunk } = await import("../server/adapters/local.ts");
  let [c, rest] = takeFirstChunk("Hola, ¿cómo estás? Bien.");
  assert.equal(c, "Hola, ¿cómo estás?");
  assert.equal(rest.trim(), "Bien.");
  [c, rest] = takeFirstChunk("Well I think that, if you want");
  assert.equal(c, "Well I think that,");
  assert.equal(rest.trim(), "if you want");
  [c, rest] = takeFirstChunk("Sure, let me");
  assert.equal(c, null, "fewer than 4 words before a comma keep waiting");
  [c, rest] = takeFirstChunk("one two three four five six seven eight nine");
  assert.equal(c, "one two three four five six seven");
  assert.equal(rest.trim(), "eight nine");
  [c, rest] = takeFirstChunk("just a few words");
  assert.equal(c, null);
});

test("db: vadSilenceMs 固定为 350（不再暴露为配置）", async () => {
  const { defaultSettings, validateSettingsPatch } = await import("../server/db.ts");
  const base = defaultSettings("marin", 1);
  assert.equal(base.vadSilenceMs, 350);
  assert.equal(validateSettingsPatch({ vadSilenceMs: 200 }, base).vadSilenceMs, 350);
  assert.equal(validateSettingsPatch({ vadSilenceMs: 9999 }, base).vadSilenceMs, 350);
});

test("db: ttsMode / bargeIn 固定默认 whole / off", async () => {
  const { defaultSettings, validateSettingsPatch, coerceSettings } = await import("../server/db.ts");
  const base = defaultSettings("marin", 1);
  assert.equal(base.ttsMode, "whole");
  assert.equal(base.bargeIn, "off");
  assert.equal(validateSettingsPatch({ ttsMode: "stream", bargeIn: "auto" }, base).ttsMode, "whole");
  assert.equal(validateSettingsPatch({ ttsMode: "stream", bargeIn: "auto" }, base).bargeIn, "off");
  const c = coerceSettings({ ...base, ttsMode: "weird", bargeIn: "yes" });
  assert.equal(c.ttsMode, "whole");
  assert.equal(c.bargeIn, "off");
});

test("tts: sidecarReady only true when ASR and at least one TTS engine are loaded", async () => {
  const { sidecarReady } = await import("../server/tts.ts");
  assert.equal(sidecarReady(null), false);
  assert.equal(sidecarReady(undefined), false);
  assert.equal(sidecarReady({ ok: false, ready: true }), false);
  assert.equal(sidecarReady({ ok: true, ready: true }), true);
  assert.equal(sidecarReady({ ok: true, ready: false }), false);
  // Old sidecar without the ready flag: derive from asr_ready + tts_ready.
  assert.equal(sidecarReady({ ok: true, asr_ready: true, tts_ready: ["kokoro"] }), true);
  assert.equal(sidecarReady({ ok: true, asr_ready: false, tts_ready: ["kokoro"] }), false);
  assert.equal(sidecarReady({ ok: true, asr_ready: true, tts_ready: [] }), false);
  assert.equal(sidecarReady({ ok: true }), false);
});

test("tts: sidecarAsrPcm sends raw PCM to /asr_pcm without WAV wrapper", async () => {
  const http = await import("node:http");
  const { sidecarAsrPcm } = await import("../server/tts.ts");
  const pcm = Buffer.from([0x00, 0x01, 0xff, 0x7f, 0x10, 0x00]);
  let seen = null;
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen = { url: req.url, ct: req.headers["content-type"], body: Buffer.concat(chunks) };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ text: "hola", language: "Spanish", ms: 5 }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  try {
    const out = await sidecarAsrPcm(`http://127.0.0.1:${port}`, pcm, "es", 24000);
    assert.equal(out.text, "hola");
    assert.equal(seen.url, "/asr_pcm?lang=es&sr=24000");
    assert.equal(seen.ct, "application/octet-stream");
    assert.ok(seen.body.equals(pcm));
    assert.ok(!seen.body.subarray(0, 4).equals(Buffer.from("RIFF")));
  } finally {
    srv.close();
  }
});
