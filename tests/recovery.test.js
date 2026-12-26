import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as db from "../server/db.ts";
import { recoverStaleExtractions } from "../server/docs.ts";
import { loadConfig } from "../server/config.ts";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lingopal-recovery-"));
}

async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 30));
  }
  return false;
}

test("backupTo: consistent snapshot includes freshly committed rows under WAL", () => {
  const dir = tmpDir();
  const dbFile = path.join(dir, "app.db");
  const outFile = path.join(dir, "backup.db");
  db.initDb(dbFile);
  try {
    const doc = db.createDoc({ title: "t", filename: "f.txt", mime: "text/plain", size_bytes: 10, char_count: 5 });
    db.updateDoc(doc.id, { status: "ready" });
    db.backupTo(outFile);
    const reader = new DatabaseSync(outFile);
    const row = reader.prepare("SELECT id, status FROM docs WHERE id = ?").get(doc.id);
    reader.close();
    assert.deepEqual({ ...row }, { id: doc.id, status: "ready" });
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("recoverStaleExtractions: re-runs interrupted docs and fails chunk-less ones", async () => {
  const dir = tmpDir();
  db.initDb(path.join(dir, "app.db"));
  try {
    const cfg = { ...loadConfig(), openaiApiKey: "" };
    const d1 = db.createDoc({ title: "a", filename: "a.txt", mime: "text/plain", size_bytes: 10, char_count: 700 });
    db.addDocChunks(d1.id, ["hello ".repeat(80)]);
    db.updateDoc(d1.id, { status: "extracting" });
    const d2 = db.createDoc({ title: "b", filename: "b.txt", mime: "text/plain", size_bytes: 10, char_count: 10 });
    db.updateDoc(d2.id, { status: "pending" });
    const d3 = db.createDoc({ title: "c", filename: "c.txt", mime: "text/plain", size_bytes: 10, char_count: 10 });
    db.updateDoc(d3.id, { status: "ready" });

    recoverStaleExtractions(cfg);
    assert.ok(
      await waitFor(() => db.getDocRow(d1.id)?.status === "failed"),
      "interrupted doc should be re-queued and fail fast without API key",
    );
    assert.ok(await waitFor(() => db.getDocRow(d2.id)?.status === "failed"));
    assert.equal(db.getDocRow(d3.id)?.status, "ready");
    assert.match(String(db.getDocRow(d2.id)?.error || ""), /重启/);
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
