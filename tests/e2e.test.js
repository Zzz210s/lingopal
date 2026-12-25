import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitUntil(fn, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await sleep(25);
  }
  throw new Error(`timeout waiting for ${label}`);
}

test("e2e: mock provider full flow (HTTP + WS + DB)", { timeout: 30000 }, async () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const dbFile = path.join(os.tmpdir(), `lingopal-e2e-${process.pid}-${Date.now()}.db`);
  const env = { ...process.env, PORT: String(port), LINGOPAL_DB: dbFile, VOICE_PROVIDER: "auto" };
  delete env.OPENAI_API_KEY;

  const child = spawn(process.execPath, ["server/index.ts"], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (d) => (logs += d.toString()));
  child.stderr.on("data", (d) => (logs += d.toString()));

  const base = `http://127.0.0.1:${port}`;
  try {
    // wait for server
    await waitUntil(
      () => fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false),
      10000,
      "server health",
    );

    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);

    const meta = await (await fetch(`${base}/api/meta`)).json();
    assert.equal(meta.provider, "mock");
    assert.ok(meta.langs.find((l) => l.code === "es").variants.some((v) => v.code === "es-ES"));
    assert.ok(Array.isArray(meta.voices) && meta.voices.some((v) => v.id === "marin"));

    const putRes = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetLang: "es", variant: "es-ES", level: "B2", scenario: "cafe" }),
    });
    assert.equal(putRes.status, 200);
    assert.equal((await putRes.json()).level, "B2");

    const sessRes = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionMinutes: 5 }),
    });
    assert.equal(sessRes.status, 201);
    const sessJson = await sessRes.json();
    assert.equal(sessJson.provider, "mock");
    const sid = sessJson.session.id;
    assert.ok(sid);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/voice?sessionId=${sid}`);
    const msgs = [];
    ws.on("message", (d) => {
      try {
        msgs.push(JSON.parse(d.toString()));
      } catch {
        /* ignore */
      }
    });
    const closed = new Promise((res) => ws.on("close", (code) => res(code)));
    await new Promise((res, rej) => {
      ws.on("open", res);
      ws.on("error", rej);
    });
    ws.send(JSON.stringify({ type: "start" }));

    const ready = await waitUntil(() => msgs.find((m) => m.type === "ready"), 5000, "ready");
    assert.equal(ready.mock, true);
    await waitUntil(() => msgs.find((m) => m.type === "turn_saved"), 5000, "greeting turn_saved");
    const greeting = msgs.find((m) => m.type === "turn_saved");
    assert.equal(greeting.userText, null);
    assert.match(greeting.assistantText, /Hola|día/);

    msgs.length = 0;
    ws.send(JSON.stringify({ type: "user_text", text: "Hola, quiero un café con leche." }));
    await waitUntil(() => msgs.find((m) => m.type === "user_text_ack"), 3000, "user_text_ack");
    const saved = await waitUntil(
      () => msgs.find((m) => m.type === "turn_saved" && m.userText !== null),
      8000,
      "turn_saved",
    );
    assert.equal(saved.userText, "Hola, quiero un café con leche.");
    assert.ok(saved.userTurnId > 0);
    const coach = await waitUntil(() => msgs.find((m) => m.type === "coach"), 6000, "coach");
    assert.match(coach.data.translation_zh, /模拟模式/);
    const usage = msgs.find((m) => m.type === "usage");
    assert.ok(usage && typeof usage.costUsd === "number");

    ws.send(JSON.stringify({ type: "ping" }));
    await waitUntil(() => msgs.find((m) => m.type === "pong"), 3000, "pong");

    ws.send(JSON.stringify({ type: "stop" }));
    await closed;

    const detail = await (await fetch(`${base}/api/sessions/${sid}`)).json();
    assert.equal(detail.status, "ended");
    assert.ok(detail.turns.length >= 3);
    const userTurn = detail.turns.find((t) => t.role === "user");
    assert.equal(userTurn.text, "Hola, quiero un café con leche.");
    assert.ok(userTurn.coach && userTurn.coach.corrections);

    const list = await (await fetch(`${base}/api/sessions`)).json();
    assert.ok(list.sessions.some((s) => s.id === sid));

    const dump = await (await fetch(`${base}/api/export`)).json();
    assert.ok(Array.isArray(dump.sessions) && dump.sessions.length >= 1);

    // bad session id rejected
    const bad = await fetch(`${base}/api/sessions/does-not-exist`);
    assert.equal(bad.status, 404);
  } catch (err) {
    console.error("server logs:\n" + logs);
    throw err;
  } finally {
    child.kill();
    await sleep(150);
    for (const f of [dbFile, dbFile + "-wal", dbFile + "-shm"]) {
      try { fs.unlinkSync(f); } catch { /* ignore */ }
    }
  }
});
