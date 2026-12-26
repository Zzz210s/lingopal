import test from "node:test";
import assert from "node:assert/strict";
import {
  initDb,
  closeDb,
  createDoc,
  addDocChunks,
  addKps,
  listKps,
} from "../server/db.ts";
import { tokenize, rankKpsLexical, rankFocusKps } from "../server/retrieval.ts";

function mkKp(over = {}) {
  return {
    id: 1,
    doc_id: "d1",
    seq: 1,
    kind: "vocab",
    term: "",
    meaning_zh: "",
    example: "",
    note: "",
    level_hint: "",
    source_chunk_idx: null,
    source_quote: "",
    status: 0,
    exposures: 0,
    attempts: 0,
    productions: 0,
    last_seen: null,
    last_ok: null,
    sessions_seen: [],
    next_review: null,
    ...over,
  };
}

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test("tokenize: Latin with accents, apostrophes, digits, CJK unigrams/bigrams", () => {
  assert.deepEqual(tokenize("Café con LECHE, 123!"), ["café", "con", "leche", "123"]);
  assert.deepEqual(tokenize("l'eau à l'école"), ["l'eau", "à", "l'école"]);
  assert.deepEqual(tokenize("hello 世界"), ["hello", "世", "世界", "界"]);
  const cjk = tokenize("我喜欢咖啡");
  assert.equal(cjk.length, 9);
  assert.ok(cjk.includes("我"));
  assert.ok(cjk.includes("咖啡"));
  assert.ok(cjk.includes("喜欢"));
  assert.deepEqual(tokenize("こんにちは"), ["こ", "こん", "ん", "んに", "に", "にち", "ち", "ちは", "は"]);
  assert.deepEqual(tokenize(""), []);
  assert.deepEqual(tokenize("!!! ...  "), []);
});

test("rankKpsLexical: BM25 relevance + mastery priority + dedupe/limit", () => {
  const chunks = [{ idx: 0, text: "quiero un café con leche" }];
  const mastered = mkKp({ id: 3, seq: 1, term: "café", example: "quiero un café", status: 4, exposures: 3, source_chunk_idx: 0 });
  const learning = mkKp({ id: 2, seq: 2, term: "café", example: "quiero un café", status: 2, exposures: 1, source_chunk_idx: 0 });
  const unseen = mkKp({ id: 1, seq: 3, term: "café", example: "quiero un café", status: 0, exposures: 0, source_chunk_idx: 0 });
  const ranked = rankKpsLexical([mastered, learning, unseen], chunks, "quiero un café", 3);
  assert.deepEqual(ranked.map((k) => k.id), [1, 2, 3], "unseen first, learning next, mastered last");
  assert.deepEqual(rankKpsLexical([mastered, learning, unseen], chunks, "quiero un café", 2).map((k) => k.id), [1, 2]);

  const relevant = mkKp({ id: 10, seq: 2, term: "café", example: "un café por favor", status: 0, exposures: 0, source_chunk_idx: 0 });
  const irrelevant = mkKp({ id: 11, seq: 1, term: "biblioteca", meaning_zh: "图书馆", example: "voy a la biblioteca", status: 0, exposures: 0, source_chunk_idx: 1 });
  const r2 = rankKpsLexical(
    [irrelevant, relevant],
    [{ idx: 0, text: "café con leche" }, { idx: 1, text: "biblioteca" }],
    "café",
    1,
  );
  assert.deepEqual(r2.map((k) => k.id), [10], "higher BM25 within the same mastery bucket wins");

  const e1 = mkKp({ id: 21, seq: 2, status: 0, exposures: 0 });
  const e2 = mkKp({ id: 22, seq: 1, status: 0, exposures: 0 });
  const e3 = mkKp({ id: 23, seq: 0, status: 2, exposures: 1 });
  const e4 = mkKp({ id: 24, seq: 0, status: 4, exposures: 4 });
  assert.deepEqual(
    rankKpsLexical([e1, e2, e3, e4], [], "", 10).map((k) => k.id),
    [22, 21, 23, 24],
    "empty recentText sorts by mastery bucket then seq",
  );

  assert.deepEqual(rankKpsLexical([unseen, unseen, learning], chunks, "café", 1).map((k) => k.id), [1]);
  const deduped = rankKpsLexical([unseen, unseen, learning], chunks, "café", 10);
  assert.equal(deduped.length, 2);
  assert.equal(new Set(deduped.map((k) => k.id)).size, 2);
  assert.equal(rankKpsLexical([unseen], chunks, "café", 0).length, 0);
  assert.equal(rankKpsLexical([], chunks, "café", 5).length, 0);
});

test("rankFocusKps: lexical path when embeddings are not configured", async () => {
  const savedKey = process.env.OPENAI_API_KEY;
  const savedModel = process.env.EMBED_MODEL;
  process.env.OPENAI_API_KEY = "";
  process.env.EMBED_MODEL = "";
  try {
    closeDb();
    initDb(":memory:");
    const doc = createDoc({ title: "Unit", filename: "u.txt", mime: "text/plain", size_bytes: 50, char_count: 50 });
    addDocChunks(doc.id, ["café con leche", "la biblioteca"]);
    addKps(doc.id, [
      { kind: "vocab", term: "café", meaning_zh: "咖啡", example: "un café", note: "", level_hint: "", source_chunk_idx: 0, source_quote: "" },
      { kind: "vocab", term: "biblioteca", meaning_zh: "图书馆", example: "la biblioteca", note: "", level_hint: "", source_chunk_idx: 1, source_quote: "" },
      { kind: "vocab", term: "gracias", meaning_zh: "谢谢", example: "muchas gracias", note: "", level_hint: "", source_chunk_idx: 0, source_quote: "" },
    ]);
    const emptyDoc = createDoc({ title: "Empty", filename: "e.txt", mime: "text/plain", size_bytes: 1, char_count: 1 });
    assert.deepEqual(await rankFocusKps(emptyDoc.id), []);

    const top2 = await rankFocusKps(doc.id, { limit: 2, recentText: "quiero un café" });
    assert.equal(top2.length, 2);
    assert.equal(top2[0].term, "café");
    assert.equal(new Set(top2.map((k) => k.id)).size, 2);

    const all = await rankFocusKps(doc.id, { recentText: "café" });
    assert.equal(all.length, 3, "default limit 7 returns all kps");
    assert.equal(all[0].term, "café");

    const cafe = listKps(doc.id).find((k) => k.term === "café");
    const raw = initDb();
    raw.prepare("UPDATE kp_state SET status = 4, exposures = 3 WHERE kp_id = ?").run(cafe.id);
    const after = await rankFocusKps(doc.id, { limit: 1, recentText: "café" });
    assert.notEqual(after[0].id, cafe.id, "mastered kp is de-prioritised");
    closeDb();
  } finally {
    restoreEnv("OPENAI_API_KEY", savedKey);
    restoreEnv("EMBED_MODEL", savedModel);
  }
});
