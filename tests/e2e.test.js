import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "../server/config.ts";
import { isBudgetExceeded, budgetMessage } from "../server/budget.ts";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs = 15000) {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error("waitUntil timed out");
    await sleep(80);
  }
}

class WsClient {
  constructor(url) {
    this.url = url;
    this.queue = [];
    this.waiters = [];
    this.closed = false;
    this.opened = false;
    this.pending = [];
    this.ws = new WebSocket(url);
    this.ws.addEventListener("open", () => {
      this.opened = true;
      for (const p of this.pending.splice(0)) this.ws.send(p);
    });
    this.ws.addEventListener("message", (ev) => {
      const data = JSON.parse(String(ev.data));
      const idx = this.waiters.findIndex((w) => w.match(data));
      if (idx >= 0) {
        const [w] = this.waiters.splice(idx, 1);
        clearTimeout(w.timer);
        w.resolve(data);
      } else {
        this.queue.push(data);
      }
    });
    this.ws.addEventListener("close", () => {
      this.closed = true;
    });
  }
  waitFor(match, timeoutMs = 15000, label = typeof match === "function" ? match.toString().slice(0, 140) : String(match)) {
    const pred = typeof match === "function" ? match : (m) => m.type === match;
    const i = this.queue.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.queue.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const w = { match: pred, resolve };
      w.timer = setTimeout(() => {
        const k = this.waiters.indexOf(w);
        if (k >= 0) this.waiters.splice(k, 1);
        reject(new Error(`timeout waiting for ${label}; got types: ${this.queue.map((m) => m.type).join(",")}`));
      }, timeoutMs);
      this.waiters.push(w);
    });
  }
  send(obj) {
    const data = JSON.stringify(obj);
    if (this.opened) this.ws.send(data);
    else this.pending.push(data);
  }
}

test("budget: pure helpers", () => {
  assert.equal(isBudgetExceeded(1, 0), false, "budget 0 = unlimited");
  assert.equal(isBudgetExceeded(100, -5), false, "negative budget = unlimited");
  assert.equal(isBudgetExceeded(0.99, 1), false);
  assert.equal(isBudgetExceeded(1, 1), true, "reaching the budget counts as exceeded");
  assert.equal(isBudgetExceeded(1.5, 1), true);
  const msg = budgetMessage(1, 2);
  assert.match(msg, /1\.00/);
  assert.match(msg, /2\.00/);
  assert.match(msg, /预算/);
});

test("e2e: mock voice session, settings, history, export, docs", async () => {
  const port = 19000 + Math.floor(Math.random() * 1000);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lingopal-e2e-"));
  const dbFile = path.join(tmpDir, "test.db");
  const child = spawn(process.execPath, ["server/index.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      LINGOPAL_DB: dbFile,
      VOICE_PROVIDER: "auto",
      OPENAI_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  child.stdout.on("data", (d) => (serverLog += d));
  child.stderr.on("data", (d) => (serverLog += d));
  const base = `http://127.0.0.1:${port}`;

  try {
    await waitUntil(async () => {
      try {
        const r = await fetch(`${base}/api/health`);
        return r.ok;
      } catch {
        return false;
      }
    }, 15000);

    const html = await fetch(`${base}/`);
    assert.equal(html.status, 200);
    assert.match(html.headers.get("content-type") || "", /text\/html/);
    const htmlText = await html.text();
    assert.match(htmlText, /LingoPal/);
    assert.equal((await fetch(`${base}/app.js`)).status, 200);
    assert.equal((await fetch(`${base}/styles.css`)).status, 200);

    const meta = await (await fetch(`${base}/api/meta`)).json();
    assert.equal(meta.provider, "mock");
    assert.equal(meta.version, "0.9.0");
    assert.deepEqual(
      meta.systems.map((s) => s.id).sort(),
      ["cambridge", "dele", "ielts", "siele", "toefl"],
    );
    assert.equal(typeof meta.today.budgetExceeded, "boolean");
    assert.equal(meta.today.dailyBudgetUsd, meta.settings.dailyBudgetUsd);
    assert.ok(Array.isArray(meta.docs));
    assert.ok(meta.docsQueue && Array.isArray(meta.docsQueue.queued));
    assert.ok(meta.systems.every((s) => Array.isArray(s.levels) && s.levels.length >= 5));
    assert.ok(Array.isArray(meta.langs));
    assert.ok(meta.langs.every((l) => Array.isArray(l.systems)));
    assert.ok(Array.isArray(meta.voices));
    assert.ok(Array.isArray(meta.scenarios));
    assert.ok(Array.isArray(meta.levels));

    // Settings: eval system + level validation (unknown/foreign levels are mapped, never trusted raw)
    const mapped = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ level: "ielts-7.0" }), // ielts level while targetLang=es → mapped into dele
    });
    assert.equal(mapped.status, 200);
    const mappedSettings = await mapped.json();
    assert.equal(mappedSettings.evalSystem, "dele");
    assert.ok(mappedSettings.level.startsWith("dele-"), `mapped level stays in dele: ${mappedSettings.level}`);

    const put = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetLang: "es", evalSystem: "dele", level: "dele-a2", scenario: "cafe", voice: meta.voices[0].id }),
    });
    assert.equal(put.status, 200);
    const settings = await put.json();
    assert.equal(settings.evalSystem, "dele");
    assert.equal(settings.level, "dele-a2");
    assert.equal(settings.scenario, "free_talk", "场景不再可配置");
    assert.equal(settings.mode, "immersion");
    assert.equal(settings.sessionMinutes, 15);

    // Document upload: mock provider → fails cleanly without an API key
    const docRes = await fetch(`${base}/api/docs?name=unit1.txt&title=Unit%201`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "Hola, quiero un cafe con leche y un croissant, por favor. Voy a pagar con tarjeta. ¿Cuanto cuesta el desayuno completo? Tambien quiero saber si tienen zumo de naranja natural y si el servicio esta incluido en el precio.",
    });
    assert.equal(docRes.status, 201);
    const docCreated = await docRes.json();
    assert.ok(["pending", "extracting", "failed"].includes(docCreated.doc.status), "doc created and extraction started");
    assert.ok(docCreated.chunk_count >= 1);
    const docId = docCreated.doc.id;

    // Create session bound to the doc (doc is not ready yet → session keeps doc_id null)
    const sessRes = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetLang: "es", evalSystem: "dele", level: "dele-a2", scenario: "cafe", voice: meta.voices[0].id, docId }),
    });
    assert.equal(sessRes.status, 201);
    const sess = await sessRes.json();
    assert.equal(sess.provider, "mock");
    assert.equal(sess.mock, true);
    assert.equal(sess.session.eval_system, "dele");
    assert.equal(sess.session.level, "dele-a2");
    assert.equal(sess.session.doc_id, null, "pending doc is not attached");
    const sessionId = sess.session.id;

    // Mock session over WebSocket
    const ws = new WsClient(`ws://127.0.0.1:${port}/ws/voice?sessionId=${sessionId}`);
    try {
      ws.send({ type: "start" });
      const ready = await ws.waitFor("ready");
      assert.equal(ready.mock, true);
      assert.equal(ready.evalSystem, "dele");
      assert.equal(ready.level, "dele-a2");
      // Greeting turn (assistant only)
      await ws.waitFor((m) => m.type === "turn_saved" && m.userTurnId === null);
      await ws.waitFor("assistant_transcript_done");
      await ws.waitFor("response_done");

      ws.send({ type: "ping" });
      await ws.waitFor("pong");

      ws.send({ type: "user_text", text: "Quiero un café con leche, por favor." });
      await ws.waitFor((m) => m.type === "turn_saved" && m.userText === "Quiero un café con leche, por favor.");
      await ws.waitFor("assistant_transcript_done");
      const coach = await ws.waitFor("coach");
      assert.match(coach.data.translation_zh, /模拟模式/);
      assert.ok(Array.isArray(coach.data.corrections));

      ws.send({ type: "user_text", text: "¿Cuánto cuesta?" });
      await ws.waitFor((m) => m.type === "turn_saved" && m.userText === "¿Cuánto cuesta?");
      await ws.waitFor("assistant_transcript_done");
      await ws.waitFor("coach");

      ws.send({ type: "stop" });
      const assess = await ws.waitFor("assessment");
      assert.equal(assess.system, "dele");
      assert.equal(assess.data.overall.pass, true);
      assert.ok(Array.isArray(assess.data.criteria) && assess.data.criteria.length === 4);
      assert.ok(assess.data.tutor_compliance);
      const ended = await ws.waitFor("session_ended");
      assert.equal(ended.reason, "user");
      await waitUntil(async () => ws.closed, 5000);
    } finally {
      try {
        ws.ws.close();
      } catch {}
    }

    const detail = await (await fetch(`${base}/api/sessions/${sessionId}`)).json();
    assert.equal(detail.status, "ended");
    assert.ok(detail.turns.length >= 3);
    assert.ok(detail.turns.some((t) => t.role === "user" && t.coach && t.coach.corrections.length >= 0));
    assert.equal(detail.assessment.overall.pass, true);
    assert.equal(detail.assessment.system, "dele");

    const list = await (await fetch(`${base}/api/sessions?limit=10`)).json();
    assert.equal(list.sessions.length, 1);
    assert.equal(list.sessions[0].turn_count, detail.turns.length);
    assert.equal(list.sessions[0].overall_score, detail.assessment.overall.score);

    // History pagination + search: create a second session and verify limit/offset/q.
    const sess2Res = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetLang: "en", evalSystem: "ielts", level: "ielts-6.5", scenario: "restaurant" }),
    });
    assert.equal(sess2Res.status, 201);
    const sess2 = await sess2Res.json();
    assert.ok(sess2.session.id);

    const page = await (await fetch(`${base}/api/sessions?limit=1&offset=0`)).json();
    assert.equal(page.limit, 1);
    assert.equal(page.offset, 0);
    assert.equal(page.total, 2);
    assert.equal(page.hasMore, true);
    assert.ok(page.sessions.length <= 1);
    const page2 = await (await fetch(`${base}/api/sessions?limit=1&offset=1`)).json();
    assert.equal(page2.hasMore, false);
    assert.equal(page2.sessions.length, 1);

    const miss = await (await fetch(`${base}/api/sessions?q=${encodeURIComponent("不存在的关键字xyz")}`)).json();
    assert.equal(miss.total, 0);
    assert.equal(miss.sessions.length, 0);
    const qEn = await (await fetch(`${base}/api/sessions?q=ielts`)).json();
    assert.equal(qEn.total, 1);
    assert.equal(qEn.sessions.length, 1);
    assert.equal(qEn.sessions[0].id, sess2.session.id);
    const qCafe = await (await fetch(`${base}/api/sessions?q=${encodeURIComponent("café")}`)).json();
    assert.equal(qCafe.total, 1);
    assert.equal(qCafe.sessions[0].id, sessionId);

    const vocab = await (await fetch(`${base}/api/vocab`)).json();
    assert.ok(Array.isArray(vocab.vocab));

    const dump = await (await fetch(`${base}/api/export`)).json();
    assert.equal(dump.export_version, 2);
    for (const key of ["sessions", "turns", "coaches", "vocab", "docs", "kp", "assessments", "placements"]) {
      assert.ok(Array.isArray(dump[key]), `export has ${key}`);
    }

    // Backup export → clear sessions → import round-trip.
    const clearBeforeImport = await fetch(`${base}/api/data/clear`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: "sessions" }),
    });
    assert.equal(clearBeforeImport.status, 200);
    assert.equal((await (await fetch(`${base}/api/sessions?limit=10`)).json()).sessions.length, 0);
    const badImport = await fetch(`${base}/api/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notASessionsArray: true }),
    });
    assert.equal(badImport.status, 400);
    assert.ok((await badImport.json()).error);
    const impRes = await fetch(`${base}/api/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dump),
    });
    assert.equal(impRes.status, 200);
    const imported = await impRes.json();
    assert.equal(imported.ok, true);
    assert.ok(imported.imported.sessions >= 2);
    assert.ok(imported.backup === null || typeof imported.backup === "string");
    const restored = await (await fetch(`${base}/api/sessions?limit=10`)).json();
    assert.equal(restored.sessions.length, 2);
    assert.ok(restored.sessions.some((s) => s.id === sessionId));
    const detailRestored = await (await fetch(`${base}/api/sessions/${sessionId}`)).json();
    assert.equal(detailRestored.turns.length, detail.turns.length);
    const dump2 = await (await fetch(`${base}/api/export`)).json();
    assert.equal(dump2.sessions.length, 2);
    if (imported.backup) {
      try {
        fs.rmSync(path.join(ROOT, imported.backup), { force: true });
      } catch {}
    }

    // Placement without a key → clean 400
    const pl = await fetch(`${base}/api/placement`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetLang: "en", evalSystem: "ielts", transcript: [{ role: "user", text: "I like coffee." }] }),
    });
    assert.equal(pl.status, 400);
    assert.match((await pl.json()).error, /OPENAI_API_KEY/);

    // Document fails cleanly in mock mode → retry + delete
    const docs = await (await fetch(`${base}/api/docs`)).json();
    assert.equal(docs.docs.length, 1);
    await waitUntil(async () => {
      const d = await (await fetch(`${base}/api/docs/${docId}`)).json();
      return d.status === "failed";
    }, 5000);
    const docDetail = await (await fetch(`${base}/api/docs/${docId}`)).json();
    assert.match(docDetail.error || "", /OPENAI_API_KEY/);
    assert.equal(docDetail.coverage.total, 0);
    const retry = await fetch(`${base}/api/docs/${docId}/retry`, { method: "POST" });
    assert.equal(retry.status, 200);
    const del = await fetch(`${base}/api/docs/${docId}`, { method: "DELETE" });
    assert.equal(del.status, 200);
    assert.equal((await fetch(`${base}/api/docs/${docId}`)).status, 404);

    // Clear sessions only (vocab/docs kept)
    const clear = await fetch(`${base}/api/data/clear`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: "sessions" }),
    });
    assert.equal(clear.status, 200);
    const listAfter = await (await fetch(`${base}/api/sessions?limit=10`)).json();
    assert.equal(listAfter.sessions.length, 0);
    const vocabAfter = await (await fetch(`${base}/api/vocab`)).json();
    assert.ok(Array.isArray(vocabAfter.vocab));
  } catch (err) {
    console.error("--- server log ---\n" + serverLog);
    throw err;
  } finally {
    const exit = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exit, sleep(3000)]);
    await sleep(100);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

test("e2e: daily budget hard limit returns 402 and budget 0 disables it", async () => {
  const port = 19000 + Math.floor(Math.random() * 1000);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lingopal-budget-"));
  const dbFile = path.join(tmpDir, "budget.db");

  // Seed today's spend before starting the server.
  const db = await import("../server/db.ts");
  db.initDb(dbFile);
  const seeded = db.createSession({
    target_lang: "es",
    variant: "es-ES",
    level: "dele-a2",
    eval_system: "dele",
    doc_id: "",
    scenario: "cafe",
    mode: "immersion",
    provider: "mock",
    model: "mock",
    voice: "offline",
    speed: 1,
  });
  db.addCost(seeded.id, 1);
  db.closeDb();

  const child = spawn(process.execPath, ["server/index.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      LINGOPAL_DB: dbFile,
      VOICE_PROVIDER: "auto",
      OPENAI_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  child.stdout.on("data", (d) => (serverLog += d));
  child.stderr.on("data", (d) => (serverLog += d));
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitUntil(async () => {
      try {
        return (await fetch(`${base}/api/health`)).ok;
      } catch {
        return false;
      }
    }, 15000);

    const putBudget = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dailyBudgetUsd: 0.01 }),
    });
    assert.equal(putBudget.status, 200);
    assert.equal((await putBudget.json()).dailyBudgetUsd, 0.01);

    const blocked = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetLang: "es", evalSystem: "dele", level: "dele-a2", scenario: "cafe" }),
    });
    assert.equal(blocked.status, 402);
    const blockedBody = await blocked.json();
    assert.equal(blockedBody.code, "budget_exceeded");
    assert.match(blockedBody.error, /1\.00/);
    assert.match(blockedBody.error, /0\.01/);

    const meta = await (await fetch(`${base}/api/meta`)).json();
    assert.equal(meta.today.budgetExceeded, true);
    assert.equal(meta.today.dailyBudgetUsd, 0.01);

    const putZero = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dailyBudgetUsd: 0 }),
    });
    assert.equal(putZero.status, 200);
    const allowed = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetLang: "es", evalSystem: "dele", level: "dele-a2", scenario: "cafe" }),
    });
    assert.equal(allowed.status, 201);
    const meta2 = await (await fetch(`${base}/api/meta`)).json();
    assert.equal(meta2.today.budgetExceeded, false);
    assert.equal(meta2.today.dailyBudgetUsd, 0);
  } catch (err) {
    console.error("--- budget server log ---\n" + serverLog);
    throw err;
  } finally {
    const exit = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exit, sleep(3000)]);
    await sleep(100);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});
