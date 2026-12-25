import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { WebSocketServer } from "ws";
import { ROOT, loadConfig, resolveProvider } from "./config.ts";
import * as db from "./db.ts";
import { LANGS, SCENARIOS, LEVELS } from "./prompt.ts";
import { handleVoiceConnection } from "./hub.ts";

const cfg = loadConfig();
const provider = resolveProvider(cfg);
const webDir = path.join(ROOT, "web");
const VERSION = "0.3.0";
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

async function readJson(req: http.IncomingMessage, limit = 1_000_000): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("payload too large");
    chunks.push(chunk as Buffer);
  }
  if (!size) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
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
    model: provider === "openai" ? cfg.realtimeModel : "mock",
    transcribeModel: cfg.transcribeModel,
    coachModel: cfg.coachModel,
    voices: VOICES,
    langs: Object.values(LANGS).map((l) => ({
      code: l.code,
      name: l.name,
      native: l.native,
      defaultVariant: l.defaultVariant,
      variants: l.variants.map((v) => ({ code: v.code, label: v.label })),
    })),
    scenarios: SCENARIOS,
    levels: LEVELS,
    settings: db.getSettings(defaults),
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
        const next = db.validateSettingsPatch(body, db.getSettings(defaults));
        db.saveSettings(next);
        return sendJson(res, 200, next);
      }
      if (method === "POST" && pathname === "/api/sessions") {
        const body = await readJson(req);
        const s = db.validateSettingsPatch(body, db.getSettings(defaults));
        db.saveSettings(s);
        const row = db.createSession({
          target_lang: s.targetLang,
          variant: s.variant,
          level: s.level,
          scenario: s.scenario,
          mode: s.mode,
          provider,
          model: provider === "openai" ? cfg.realtimeModel : "mock",
          voice: provider === "openai" ? s.voice : "offline",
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
        // debugging aid: show the effective instructions (no secrets)
        return sendJson(res, 200, { coachModel: cfg.coachModel, transcribeModel: cfg.transcribeModel });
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
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) sendJson(res, 500, { error: msg });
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
      ? `  → 引擎: OpenAI Realtime (${cfg.realtimeModel}) · 音色 ${cfg.voice} · 教练 ${cfg.coachModel}`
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
