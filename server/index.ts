import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { WebSocketServer } from "ws";
import { ROOT, DOC_LIMITS, loadConfig, resolveProvider } from "./config.ts";
import * as db from "./db.ts";
import {
  LANGS,
  SCENARIOS,
  LEVELS,
  EVAL_SYSTEMS,
  LEVEL_PROFILES,
  systemsForLang,
  resolveLevelProfile,
  evalSystemForLevel,
  type EvalSystem,
} from "./prompt.ts";
import { handleVoiceConnection } from "./hub.ts";
import { chunkText, detectKind, parseDocument, startExtraction } from "./docs.ts";
import { runPlacement } from "./assess.ts";

const cfg = loadConfig();
const provider = resolveProvider(cfg);
const webDir = path.join(ROOT, "web");
const VERSION = "0.4.0";
const VOICES = [
  { id: "marin", label: "Marin（推荐·自然）" },
  { id: "cedar", label: "Cedar（推荐·沉稳）" },
  { id: "alloy", label: "Alloy" },
  { id: "ash", label: "Ash" },
  { id: "ballad", label: "Ballad" },
  { id: "coral", label: "Coral" },
  { id: "echo", label: "Echo" },
  { id: "sage", label: "Sage" },
  { id: "shimmer", label: "Shimmer" },
  { id: "verse", label: "Verse" },
];

db.initDb(process.env.LINGOPAL_DB || process.env.LENGUA_DB || undefined);
const defaults = db.defaultSettings(cfg.voice, cfg.speed);

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".md": "text/markdown; charset=utf-8",
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(data);
}

async function readRaw(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const err = new Error("payload too large") as Error & { status?: number };
      err.status = 413;
      throw err;
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: http.IncomingMessage, limit = 1_000_000): Promise<Record<string, unknown>> {
  const buf = await readRaw(req, limit);
  if (!buf.length) return {};
  const parsed = JSON.parse(buf.toString("utf8"));
  return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
}

function hostAllowed(req: http.IncomingMessage): boolean {
  const host = String(req.headers.host || "");
  const hostname = host.split(":")[0];
  const okHost = hostname === "127.0.0.1" || hostname === "localhost";
  const origin = req.headers.origin;
  if (!okHost) return false;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return (u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.host === host;
  } catch {
    return false;
  }
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): boolean {
  let rel = pathname === "/" ? "/index.html" : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch {
    res.writeHead(400).end("bad path");
    return true;
  }
  const file = path.resolve(webDir, `.${rel}`);
  if (!file.startsWith(webDir + path.sep) && file !== webDir) {
    res.writeHead(403).end("forbidden");
    return true;
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  const headers: Record<string, string> = {
    "content-type": MIME[ext] || "application/octet-stream",
    "cache-control": ext === ".html" ? "no-store" : "no-cache",
  };
  if (ext === ".js" || ext === ".mjs") headers["cross-origin-opener-policy"] = "same-origin";
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
  return true;
}

function meta() {
  const today = db.todayUsage();
  return {
    version: VERSION,
    provider,
    hasKey: Boolean(cfg.openaiApiKey),
    realtimeKey: Boolean(cfg.realtimeApiKey),
    textEnabled: Boolean(cfg.openaiApiKey),
    textBaseUrl: cfg.openaiBaseUrl,
    model: provider === "openai" ? cfg.realtimeModel : provider === "text" ? cfg.coachModel : "mock",
    transcribeModel: cfg.transcribeModel,
    coachModel: cfg.coachModel,
    assessModel: cfg.assessModel,
    extractModel: cfg.extractModel,
    voices: VOICES,
    langs: Object.values(LANGS).map((l) => ({
      code: l.code,
      name: l.name,
      native: l.native,
      defaultVariant: l.defaultVariant,
      variants: l.variants.map((v) => ({ code: v.code, label: v.label })),
      systems: systemsForLang(l.code),
    })),
    systems: Object.values(EVAL_SYSTEMS),
    levelProfiles: LEVEL_PROFILES,
    scenarios: SCENARIOS,
    levels: LEVELS,
    settings: db.getSettings(defaults),
    docs: db.listDocs(),
    today: {
      minutes: Math.round(today.minutes * 10) / 10,
      costUsd: Math.round(today.costUsd * 1e4) / 1e4,
    },
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url || "/", "http://localhost");
    const pathname = u.pathname;
    const method = req.method || "GET";

    if (pathname.startsWith("/api/")) {
      if (!hostAllowed(req)) return sendJson(res, 403, { error: "forbidden host/origin" });

      if (method === "GET" && pathname === "/api/health") {
        return sendJson(res, 200, { ok: true, provider, hasKey: Boolean(cfg.openaiApiKey), version: VERSION });
      }
      if (method === "GET" && pathname === "/api/meta") {
        return sendJson(res, 200, meta());
      }
      if (method === "GET" && pathname === "/api/settings") {
        return sendJson(res, 200, db.getSettings(defaults));
      }
      if (method === "PUT" && pathname === "/api/settings") {
        const body = await readJson(req);
        const base = db.getSettings(defaults);
        const next = db.validateSettingsPatch(body, base);
        if (next.activeDocId && !db.getDocRow(next.activeDocId)) next.activeDocId = "";
        db.saveSettings(next);
        return sendJson(res, 200, next);
      }
      if (method === "POST" && pathname === "/api/sessions") {
        const body = await readJson(req);
        const s = db.validateSettingsPatch(body, db.getSettings(defaults));
        let docId = "";
        if (s.activeDocId) {
          const doc = db.getDocRow(s.activeDocId);
          if (doc && doc.status === "ready") docId = doc.id;
          else s.activeDocId = "";
        }
        db.saveSettings(s);
        const row = db.createSession({
          target_lang: s.targetLang,
          variant: s.variant,
          level: s.level,
          eval_system: s.evalSystem,
          doc_id: docId,
          scenario: s.scenario,
          mode: s.mode,
          provider,
          model:
            provider === "openai" ? cfg.realtimeModel : provider === "text" ? cfg.coachModel : "mock",
          voice: provider === "openai" ? s.voice : provider === "text" ? "browser" : "offline",
          speed: s.speed,
        });
        return sendJson(res, 201, { session: row, provider, mock: provider === "mock" });
      }
      if (method === "GET" && pathname === "/api/sessions") {
        const limit = Math.min(200, Math.max(1, Number(u.searchParams.get("limit")) || 50));
        return sendJson(res, 200, { sessions: db.listSessions(limit) });
      }
      const mSession = pathname.match(/^\/api\/sessions\/([A-Za-z0-9-]+)$/);
      if (mSession && method === "GET") {
        const detail = db.getSessionDetail(mSession[1]);
        if (!detail) return sendJson(res, 404, { error: "session not found" });
        return sendJson(res, 200, detail);
      }
      const mEnd = pathname.match(/^\/api\/sessions\/([A-Za-z0-9-]+)\/end$/);
      if (mEnd && method === "POST") {
        db.endSession(mEnd[1], "ended");
        return sendJson(res, 200, { ok: true });
      }
      /* ---------------- documents ---------------- */
      if (method === "GET" && pathname === "/api/docs") {
        return sendJson(res, 200, { docs: db.listDocs() });
      }
      if (method === "POST" && pathname === "/api/docs") {
        const filename = String(u.searchParams.get("name") || "document.txt").slice(0, 200);
        const mime = String(req.headers["content-type"] || "");
        if (!detectKind(filename, mime)) {
          return sendJson(res, 400, { error: "不支持的文件类型：请上传 PDF、DOCX、TXT 或 Markdown 文件" });
        }
        const buf = await readRaw(req, DOC_LIMITS.maxBytes);
        if (!buf.length) return sendJson(res, 400, { error: "文件内容为空" });
        let parsed: Awaited<ReturnType<typeof parseDocument>>;
        try {
          parsed = await parseDocument(filename, mime, buf);
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        const { text } = parsed;
        const title = String(u.searchParams.get("title") || filename).slice(0, 120);
        const doc = db.createDoc({ title, filename, mime, size_bytes: buf.length, char_count: text.length });
        const chunks = chunkText(text);
        db.addDocChunks(doc.id, chunks);
        db.updateDoc(doc.id, { progress_total: chunks.length });
        startExtraction(doc.id, cfg);
        return sendJson(res, 201, { doc: db.getDocRow(doc.id), chunk_count: chunks.length });
      }
      const mDoc = pathname.match(/^\/api\/docs\/([A-Za-z0-9-]+)$/);
      if (mDoc && method === "GET") {
        const detail = db.getDocDetail(mDoc[1]);
        if (!detail) return sendJson(res, 404, { error: "document not found" });
        return sendJson(res, 200, detail);
      }
      if (mDoc && method === "DELETE") {
        const id = mDoc[1];
        const ok = db.deleteDoc(id);
        if (!ok) return sendJson(res, 404, { error: "document not found" });
        const s = db.getSettings(defaults);
        if (s.activeDocId === id) {
          s.activeDocId = "";
          db.saveSettings(s);
        }
        return sendJson(res, 200, { ok: true });
      }
      const mDocRetry = pathname.match(/^\/api\/docs\/([A-Za-z0-9-]+)\/retry$/);
      if (mDocRetry && method === "POST") {
        const doc = db.getDocRow(mDocRetry[1]);
        if (!doc) return sendJson(res, 404, { error: "document not found" });
        if (doc.status === "extracting") return sendJson(res, 409, { error: "正在抽取中，请稍候" });
        db.updateDoc(doc.id, { status: "pending", error: null, progress_done: 0 });
        startExtraction(doc.id, cfg);
        return sendJson(res, 200, { ok: true, doc: db.getDocRow(doc.id) });
      }
      /* ---------------- placement ---------------- */
      if (method === "POST" && pathname === "/api/placement") {
        if (!cfg.openaiApiKey) return sendJson(res, 400, { error: "未配置 OPENAI_API_KEY：无法进行定级评估" });
        const body = await readJson(req);
        let transcript: { role: string; text: string }[] = [];
        let lang: "en" | "es" = "en";
        let system: EvalSystem = "ielts";
        if (typeof body.sessionId === "string") {
          const detail = db.getSessionDetail(body.sessionId);
          if (!detail) return sendJson(res, 404, { error: "session not found" });
          transcript = detail.turns.map((t) => ({ role: t.role, text: t.text }));
          lang = detail.target_lang === "es" ? "es" : "en";
          system = (detail.eval_system as EvalSystem) || (evalSystemForLevel(detail.level) as EvalSystem) || systemsForLang(lang)[0];
        } else {
          lang = body.targetLang === "es" ? "es" : "en";
          const sys = String(body.evalSystem || "");
          if (systemsForLang(lang).includes(sys as EvalSystem)) system = sys as EvalSystem;
          else system = systemsForLang(lang)[0];
          const raw = Array.isArray(body.transcript) ? body.transcript : [];
          transcript = raw
            .filter((t: any) => t && typeof t.text === "string")
            .map((t: any) => ({ role: t.role === "assistant" ? "assistant" : "user", text: t.text.slice(0, 1000) }));
        }
        try {
          const result = await runPlacement(transcript, lang, system, cfg, typeof body.sessionId === "string" ? body.sessionId : null);
          if (result.costUsd > 0 && typeof body.sessionId === "string") db.addCost(body.sessionId, result.costUsd);
          return sendJson(res, 200, { placement: result.payload, costUsd: result.costUsd });
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      if (method === "GET" && pathname === "/api/vocab") {
        return sendJson(res, 200, { vocab: db.listVocab(500) });
      }
      if (method === "GET" && pathname === "/api/export") {
        const data = JSON.stringify(db.exportAll(), null, 2);
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="lingopal-export-${stamp}.json"`,
          "cache-control": "no-store",
        });
        res.end(data);
        return;
      }
      if (method === "POST" && pathname === "/api/data/clear") {
        const body = await readJson(req);
        if (body.scope === "all") db.clearAll();
        else db.clearSessionsOnly();
        return sendJson(res, 200, { ok: true });
      }
      if (method === "GET" && pathname === "/api/coach-prompts") {
        return sendJson(res, 200, {
          coachModel: cfg.coachModel,
          transcribeModel: cfg.transcribeModel,
          assessModel: cfg.assessModel,
          extractModel: cfg.extractModel,
        });
      }
      return sendJson(res, 404, { error: "not found" });
    }

    if (method === "GET") {
      if (serveStatic(req, res, pathname)) return;
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("not found");
      return;
    }
    res.writeHead(405, { "content-type": "text/plain; charset=utf-8" }).end("method not allowed");
  } catch (err) {
    const status = (err as { status?: number }).status || 500;
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) sendJson(res, status, { error: msg });
    else res.end();
  }
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

server.on("upgrade", (req, socket, head) => {
  let pathname = "";
  try {
    pathname = new URL(req.url || "/", "http://localhost").pathname;
  } catch {
    socket.destroy();
    return;
  }
  if (pathname !== "/ws/voice" || !hostAllowed(req)) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  const sid = new URL(req.url || "/", "http://localhost").searchParams.get("sessionId") || "";
  if (!/^[A-Za-z0-9-]{8,64}$/.test(sid) || !db.getSessionRow(sid)) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    handleVoiceConnection(ws, sid, cfg);
  });
});

server.on("error", (err) => {
  console.error("[server] error:", err.message);
  process.exitCode = 1;
});

const port = Number.isFinite(cfg.port) && cfg.port > 0 ? cfg.port : 8787;
server.listen(port, cfg.host, () => {
  console.log(`\n  本地 AI 口语陪练已启动  v${VERSION}`);
  console.log(`  → http://${cfg.host}:${port}`);
  console.log(
    provider === "openai"
      ? `  → 引擎: OpenAI Realtime (${cfg.realtimeModel}) · 音色 ${cfg.voice} · 教练 ${cfg.coachModel} · 评估 ${cfg.assessModel}`
      : provider === "text"
        ? `  → 引擎: 文字模型语音模式 (${cfg.coachModel}) · AI 对话由模型生成，浏览器负责朗读与语音识别 · 评估 ${cfg.assessModel}`
        : "  → 引擎: 模拟模式（未检测到 OPENAI_API_KEY；在 .env 填入后重启即可启用真实语音）",
  );
  console.log("  按 Ctrl+C 退出\n");
});

function shutdown(): void {
  server.close();
  try { db.closeDb(); } catch { /* ignore */ }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
