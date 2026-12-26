import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "../server/config.ts";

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
    assert.equal(meta.version, "0.6.1");
    assert.deepEqual(
      meta.systems.map((s) => s.id).sort(),
      ["cambridge", "dele", "ielts"],
    );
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

    const vocab = await (await fetch(`${base}/api/vocab`)).json();
    assert.ok(Array.isArray(vocab.vocab));

    const dump = await (await fetch(`${base}/api/export`)).json();
    for (const key of ["sessions", "turns", "coaches", "vocab", "docs", "kp", "assessments", "placements"]) {
      assert.ok(Array.isArray(dump[key]), `export has ${key}`);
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
    child.kill();
    await sleep(100);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});
