import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { WebSocketServer } from "ws";
import { ROOT, DOC_LIMITS, loadConfig, resolveProvider } from "./config.ts";
import * as db from "./db.ts";
import {
  LANGS,
  SCENARIOS,
  EVAL_SYSTEMS,
  LEVEL_PROFILES,
  resolveLevelProfile,
} from "./prompt.ts";
import {
  handleVoiceConnection,
  endVoiceSession,
  isVoiceActive,
  closeAllVoiceSessionsGracefully,
  waitForPendingSessions,
  activeVoiceCount,
} from "./hub.ts";
import { chunkText, detectKind, parseDocument, startExtraction, getQueueState, recoverStaleExtractions } from "./docs.ts";
import { isBudgetExceeded, budgetMessage } from "./budget.ts";
import { log, logError } from "./logger.ts";
import {
  sidecarHealth,
  sidecarReady,
  sidecarTts,
  sidecarVoices,
  sidecarTrain,
  sidecarTrainStatus,
  type SidecarHealth,
} from "./tts.ts";
import { textHeaders, localLlmFilesPresent } from "./config.ts";
import { ensureLocalLlm, stopLocalLlm, localLlmStatus } from "./localLlm.ts";
import { isAllowedCorpusDir, corpusDirHint } from "./voicepaths.ts";

const cfg = loadConfig();
const provider = resolveProvider(cfg);
const webDir = path.join(ROOT, "web");
const VERSION = "0.10.1";
const DATA_DIR = path.join(ROOT, "data");
const VOICES_DIR = path.join(DATA_DIR, "voices");
const BACKUPS_DIR = path.join(DATA_DIR, "backups");
const MAX_REF_AUDIO_BYTES = 50_000_000;
const REF_AUDIO_JSON_LIMIT = 72_000_000;

/* Cached sidecar health / voices / model list (refreshed lazily). */
let healthCache: { at: number; value: SidecarHealth | null } = { at: 0, value: null };
async function getSidecarHealth(force = false): Promise<SidecarHealth | null> {
  if (!force && Date.now() - healthCache.at < 4000) return healthCache.value;
  const value = await sidecarHealth(cfg.voiceSidecarUrl, 1800);
  healthCache = { at: Date.now(), value };
  return value;
}
let voicesCache: { at: number; value: unknown } = { at: 0, value: null };
async function getSidecarVoices(force = false): Promise<unknown> {
  if (!force && voicesCache.value && Date.now() - voicesCache.at < 30000) return voicesCache.value;
  const value = await sidecarVoices(cfg.voiceSidecarUrl);
  if (value) voicesCache = { at: Date.now(), value };
  return value;
}
let sidecarSpawnInFlight = false;
let sidecarLastSpawnAt = 0;
let sidecarSpawnError: string | null = null;
let sidecarFailStreak = 0;
const SIDECAR_RETRY_MS = 30000;
const SIDECAR_FAIL_LIMIT = 3;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function maybeSpawnSidecar(force = false): Promise<void> {
  if (provider !== "local" || !cfg.sidecarAutostart) return;
  if (sidecarSpawnInFlight) return;
  try {
    const existing = await getSidecarHealth(true);
    if (existing?.ok) {
      sidecarSpawnError = null;
      sidecarFailStreak = 0;
      log("debug", "sidecar", "本地语音 sidecar 已在运行", { url: cfg.voiceSidecarUrl });
      return;
    }
  } catch (err) {
    logError("sidecar", err, { stage: "health_before_spawn" });
  }
  if (!force && Date.now() - sidecarLastSpawnAt < SIDECAR_RETRY_MS) return;
  if (!force && sidecarFailStreak >= SIDECAR_FAIL_LIMIT) return;
  sidecarSpawnInFlight = true;
  sidecarLastSpawnAt = Date.now();
  sidecarSpawnError = null;
  try {
    const script = path.join(ROOT, "voice", process.platform === "win32" ? "start_voice.cmd" : "voice_server.py");
    const child =
      process.platform === "win32"
        ? spawn("cmd.exe", ["/c", script, "--quiet"], { detached: true, stdio: "ignore", windowsHide: true })
        : spawn("python3", [script], { detached: true, stdio: "ignore" });
    child.on("error", (err) => {
      sidecarSpawnError = err instanceof Error ? err.message : String(err);
      sidecarFailStreak += 1;
      log("warn", "sidecar", "本地语音 sidecar 启动失败", { error: sidecarSpawnError });
    });
    child.unref();
    log("info", "sidecar", "正在启动本地语音 sidecar", { script });
    for (let attempt = 0; attempt < 25; attempt++) {
      await sleep(2000);
      if (sidecarSpawnError) break;
      try {
        const health = await getSidecarHealth(true);
        if (health?.ok) {
          sidecarSpawnError = null;
          sidecarFailStreak = 0;
          log("info", "sidecar", "本地语音 sidecar 已启动（模型预热中，前端会自动刷新就绪状态）", { url: cfg.voiceSidecarUrl });
          return;
        }
      } catch (err) {
        logError("sidecar", err, { stage: "health_poll", attempt });
      }
    }
    sidecarFailStreak += 1;
    if (sidecarFailStreak >= SIDECAR_FAIL_LIMIT) {
      sidecarSpawnError = "本地语音 sidecar 多次启动失败";
      log("warn", "sidecar", "本地语音 sidecar 多次启动失败，停止自动拉起", { url: cfg.voiceSidecarUrl });
    } else if (!sidecarSpawnError) {
      log("warn", "sidecar", "本地语音 sidecar 尚未监听，稍后自动重试", { url: cfg.voiceSidecarUrl, failStreak: sidecarFailStreak });
    }
  } catch (err) {
    sidecarFailStreak += 1;
    sidecarSpawnError = err instanceof Error ? err.message : String(err);
    log("warn", "sidecar", "本地语音 sidecar 启动失败", { error: sidecarSpawnError });
  } finally {
    sidecarSpawnInFlight = false;
  }
}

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
  const declared = Number(req.headers["content-length"] || "0");
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    const err = new Error("请求体过大（超出大小限制）") as Error & { status?: number };
    err.status = 413;
    throw err;
  }
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      const err = new Error("请求体过大（超出大小限制）") as Error & { status?: number };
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString("utf8"));
  } catch {
    const err = new Error("invalid json") as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]" || h === "::1";
}

function hostAllowed(req: http.IncomingMessage): boolean {
  const host = String(req.headers.host || "").toLowerCase();
  const hostname = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  if (!isLoopbackHostname(hostname)) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return isLoopbackHostname(u.hostname) && u.host.toLowerCase() === host;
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
  let real: string;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    real = fs.realpathSync(file);
  } catch {
    return false;
  }
  const webReal = fs.realpathSync(webDir);
  if (!real.startsWith(webReal + path.sep) && real !== webReal) {
    res.writeHead(403).end("forbidden");
    return true;
  }
  const ext = path.extname(real).toLowerCase();
  const headers: Record<string, string> = {
    "content-type": MIME[ext] || "application/octet-stream",
    "cache-control": ext === ".html" ? "no-store" : "no-cache",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
  if (ext === ".js" || ext === ".mjs") headers["cross-origin-opener-policy"] = "same-origin";
  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(real);
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500).end("read error");
    else res.destroy();
  });
  stream.pipe(res);
  return true;
}

async function meta() {
  const today = db.todayUsage();
  const health = await getSidecarHealth();
  const sidecarOk = Boolean(health?.ok);
  const sidecarIsReady = sidecarReady(health);
  // Self-heal: if the sidecar went away, try to bring it back in the background.
  if (provider === "local" && cfg.sidecarAutostart && !sidecarOk) void maybeSpawnSidecar();
  const settings = db.getSettings(defaults);
  const voices = sidecarOk ? await getSidecarVoices() : null;
  const llmFiles = localLlmFilesPresent(cfg);
  const llmStatus = provider === "local" && llmFiles ? await localLlmStatus(cfg) : null;
  const useLocalLlm = Boolean(llmStatus?.available);
  return {
    version: VERSION,
    provider,
    hasKey: Boolean(cfg.openaiApiKey),
    realtimeKey: Boolean(cfg.realtimeApiKey),
    textEnabled: Boolean(cfg.openaiApiKey),
    textBaseUrl: cfg.openaiBaseUrl,
    model:
      provider === "openai"
        ? cfg.realtimeModel
        : provider === "local"
          ? useLocalLlm
            ? cfg.localLlmModel
            : settings.llmModel || cfg.llmModel || cfg.coachModel
          : provider === "text"
            ? settings.llmModel || cfg.llmModel || cfg.coachModel
            : "mock",
    transcribeModel: cfg.transcribeModel,
    coachModel: cfg.coachModel,
    assessModel: cfg.assessModel,
    extractModel: cfg.extractModel,
    localVoice: {
      sidecarUrl: cfg.voiceSidecarUrl,
      // available: HTTP server reachable · ready: ASR + TTS models loaded · warming: reachable but loading
      available: sidecarOk,
      ready: sidecarIsReady,
      warming: sidecarOk && !sidecarIsReady,
      starting: !sidecarOk && provider === "local" && cfg.sidecarAutostart && !sidecarSpawnError,
      spawnError: sidecarSpawnError,
      asr: health?.asr || null,
      tts: health?.tts || null,
      ttsEngine: settings.ttsEngine || cfg.ttsEngine,
      ttsVoice: settings.ttsVoice || cfg.ttsVoice,
      voices: voices || null,
      engines: ["piper", "kokoro", "edge", "xtts"],
      llmModelDefault: cfg.llmModel,
      localLlm: llmStatus
        ? { files: llmFiles, available: llmStatus.available, model: cfg.localLlmModel, url: cfg.localLlmUrl, error: llmStatus.error }
        : { files: llmFiles, available: false, model: cfg.localLlmModel, url: cfg.localLlmUrl, error: "" },
    },
    voices: VOICES,
    fillers: (() => {
      const out: Record<string, string[]> = { en: [], es: [] };
      for (const l of ["en", "es"]) {
        try {
          const dir = path.join(DATA_DIR, "fillers", l);
          for (const f of fs.readdirSync(dir).filter((x) => /^filler_\d+\.wav$/.test(x)).sort()) {
            out[l].push(`/api/fillers/${l}/${f}`);
          }
        } catch {
          /* no fillers yet */
        }
      }
      return out;
    })(),
    langs: Object.values(LANGS).map((l) => ({
      code: l.code,
      name: l.name,
      native: l.native,
      defaultVariant: l.defaultVariant,
      variants: l.variants.map((v) => ({ code: v.code, label: v.label })),
    })),
    systems: Object.values(EVAL_SYSTEMS),
    levelProfiles: LEVEL_PROFILES,
    scenarios: SCENARIOS,
    settings,
    docs: db.listDocs(),
    docsQueue: getQueueState(),
    voiceProfiles: db.listVoiceProfiles(),
    today: {
      minutes: Math.round(today.minutes * 10) / 10,
      costUsd: Math.round(today.costUsd * 1e4) / 1e4,
      budgetExceeded: isBudgetExceeded(today.costUsd, settings.dailyBudgetUsd),
      dailyBudgetUsd: settings.dailyBudgetUsd,
    },
  };
}

const server = http.createServer(async (req, res) => {
  let method = req.method || "GET";
  let pathname = "";
  try {
    const u = new URL(req.url || "/", "http://localhost");
    pathname = u.pathname;
    method = req.method || "GET";

    if (pathname.startsWith("/api/")) {
      if (!hostAllowed(req)) return sendJson(res, 403, { error: "forbidden host/origin" });

      if (method === "GET" && pathname === "/api/health") {
        return sendJson(res, 200, { ok: true, provider, hasKey: Boolean(cfg.openaiApiKey), version: VERSION });
      }
      if (method === "GET" && pathname === "/api/meta") {
        return sendJson(res, 200, await meta());
      }
      /* ---------------- local voice (sidecar) ---------------- */
      if (method === "POST" && pathname === "/api/tts") {
        const body = await readJson(req, 200_000);
        const text = String(body.text || "").trim().slice(0, 2000);
        if (!text) return sendJson(res, 400, { error: "text required" });
        const s = db.getSettings(defaults);
        const engine = String(body.engine || s.ttsEngine || cfg.ttsEngine || "piper").toLowerCase();
        if (!["piper", "kokoro", "edge", "xtts"].includes(engine)) {
          return sendJson(res, 400, { error: "unsupported tts engine" });
        }
        let voice = String(body.voice ?? s.ttsVoice ?? cfg.ttsVoice ?? "").trim();
        if (!/^[A-Za-z0-9_.-]{0,64}$/.test(voice)) return sendJson(res, 400, { error: "invalid voice" });
        const lang = String(body.lang || s.targetLang || "es").toLowerCase();
        if (!/^[a-z]{2}(-[a-z0-9]{2,8})?$/.test(lang)) return sendJson(res, 400, { error: "invalid lang" });
        const rawSpeed = Number(body.speed || s.speed || 1.0);
        const speed = Number.isFinite(rawSpeed) ? Math.min(2, Math.max(0.5, rawSpeed)) : 1.0;
        let refWav: string | undefined;
        let modelDir: string | undefined;
        const profileId = String(body.voiceProfileId || s.voiceProfileId || "").trim();
        if (profileId && !/^[A-Za-z0-9-]{1,64}$/.test(profileId)) {
          return sendJson(res, 400, { error: "invalid voiceProfileId" });
        }
        if (engine === "xtts") {
          if (!profileId) return sendJson(res, 400, { error: "xtts 需要先在「音色」中选择芙宁娜/克隆音色档案" });
          const vp = db.getVoiceProfile(profileId);
          if (!vp) return sendJson(res, 400, { error: "音色档案不存在，请在「音色库」重新选择" });
          if (vp) {
            refWav = vp.ref_wav || undefined;
            modelDir = vp.model_dir || undefined;
            // A trained (fine-tuned) XTTS model still needs a reference clip for
            // speaker conditioning. Profiles created before ref_wav existed (or
            // without an uploaded reference) fall back to the first clip in the
            // training corpus so "语料微调" voices are usable out of the box.
            if (!refWav && vp.corpus_dir) {
              for (const sub of ["wavs", ""]) {
                const dir = sub ? path.join(vp.corpus_dir, sub) : vp.corpus_dir;
                try {
                  const f = fs.readdirSync(dir).filter((n) => /\.(wav|flac|mp3)$/i.test(n)).sort()[0];
                  if (f) { refWav = path.join(dir, f); break; }
                } catch { /* try next */ }
              }
            }
          }
        }
        try {
          const pcm = await sidecarTts(cfg.voiceSidecarUrl, {
            text,
            engine,
            voice,
            lang,
            speed,
            refWav,
            modelDir,
          });
          res.writeHead(200, {
            "content-type": "audio/pcm",
            "content-length": String(pcm.length),
            "cache-control": "no-store",
            "x-tts-engine": engine,
          });
          res.end(pcm);
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const m4 = /^sidecar tts HTTP 4\d\d:/.test(msg);
          return sendJson(res, m4 ? 400 : 502, { error: msg });
        }
      }
      /* ---------------- voice profiles (XTTS clone / corpus training) ---------------- */
      if (method === "GET" && pathname === "/api/voice-profiles") {
        const profiles = db.listVoiceProfiles();
        for (const p of profiles) {
          if (p.kind === "trained" && (p.status === "training" || p.status === "queued")) {
            const st = await sidecarTrainStatus(cfg.voiceSidecarUrl, p.id);
            if (st && st.status && st.status !== p.status) {
              db.updateVoiceProfile(p.id, { status: String(st.status), error: st.error || null, model_dir: st.model_dir || p.model_dir });
            }
          }
        }
        return sendJson(res, 200, { profiles: db.listVoiceProfiles() });
      }
      if (method === "POST" && pathname === "/api/voice-profiles") {
        const body = await readJson(req, REF_AUDIO_JSON_LIMIT);
        const name = String(body.name || "我的音色").trim().slice(0, 60) || "我的音色";
        const kind = body.kind === "trained" ? "trained" : "clone";
        const id = `vp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        if (kind === "clone") {
          const b64 = String(body.audio_b64 || "");
          if (!b64) return sendJson(res, 400, { error: "缺少参考音频（audio_b64）" });
          const extRaw = String(body.ext || "wav").toLowerCase().replace(/[^a-z0-9]/g, "");
          const ext = ["wav", "mp3", "flac", "ogg", "m4a"].includes(extRaw) ? extRaw : "wav";
          const buf = Buffer.from(b64, "base64");
          if (!buf.length || buf.length > MAX_REF_AUDIO_BYTES) return sendJson(res, 400, { error: "参考音频为空或过大（最大 50MB）" });
          await fs.promises.mkdir(VOICES_DIR, { recursive: true });
          const file = path.join(VOICES_DIR, `${id}.${ext}`);
          await fs.promises.writeFile(file, buf);
          try {
            const row = db.createVoiceProfile({ id, name, kind, ref_wav: file, status: "ready" });
            return sendJson(res, 201, { profile: row });
          } catch (err) {
            try { fs.unlinkSync(file); } catch { /* ignore */ }
            throw err;
          }
        }
        const corpusDir = String(body.corpus_dir || "").trim();
        if (!corpusDir) return sendJson(res, 400, { error: "语料训练需要提供本机语料目录路径（corpus_dir）" });
        if (!path.isAbsolute(corpusDir)) return sendJson(res, 400, { error: "corpus_dir 必须是本机绝对路径" });
        try {
          if (!fs.statSync(corpusDir).isDirectory()) return sendJson(res, 400, { error: "corpus_dir 不是目录" });
        } catch {
          return sendJson(res, 400, { error: "corpus_dir 目录不存在" });
        }
        if (!isAllowedCorpusDir(corpusDir)) return sendJson(res, 400, { error: corpusDirHint() });
        // Optional reference clip for the trained profile. Fine-tuned XTTS still
        // conditions on a reference wav; if omitted we fall back to a corpus clip
        // at synthesis time.
        let trainedRef: string | null = null;
        const tB64 = String(body.audio_b64 || "");
        if (tB64) {
          const tExtRaw = String(body.ext || "wav").toLowerCase().replace(/[^a-z0-9]/g, "");
          const tExt = ["wav", "mp3", "flac", "ogg", "m4a"].includes(tExtRaw) ? tExtRaw : "wav";
          const tBuf = Buffer.from(tB64, "base64");
          if (!tBuf.length || tBuf.length > MAX_REF_AUDIO_BYTES) return sendJson(res, 400, { error: "参考音频为空或过大（最大 50MB）" });
          await fs.promises.mkdir(VOICES_DIR, { recursive: true });
          trainedRef = path.join(VOICES_DIR, `${id}-ref.${tExt}`);
          await fs.promises.writeFile(trainedRef, tBuf);
        }
        try {
          const row = db.createVoiceProfile({ id, name, kind, ref_wav: trainedRef, corpus_dir: corpusDir, status: "draft" });
          return sendJson(res, 201, { profile: row });
        } catch (err) {
          if (trainedRef) { try { fs.unlinkSync(trainedRef); } catch { /* ignore */ } }
          throw err;
        }
      }
      const mVp = pathname.match(/^\/api\/voice-profiles\/([A-Za-z0-9-]+)$/);
      if (mVp && method === "DELETE") {
        const p = db.getVoiceProfile(mVp[1]);
        if (!p) return sendJson(res, 404, { error: "profile not found" });
        const insideVoices = (f: string): boolean => {
          try {
            const base = fs.realpathSync(VOICES_DIR);
            const target = path.resolve(f);
            const parent = fs.existsSync(path.dirname(target)) ? fs.realpathSync(path.dirname(target)) : path.dirname(target);
            return path.join(parent, path.basename(target)).startsWith(base + path.sep);
          } catch {
            return false;
          }
        };
        if (p.ref_wav && insideVoices(p.ref_wav)) {
          try { fs.unlinkSync(p.ref_wav); } catch { /* ignore */ }
        }
        if (p.model_dir && insideVoices(p.model_dir)) {
          try { fs.rmSync(p.model_dir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
        db.deleteVoiceProfile(p.id);
        const s = db.getSettings(defaults);
        if (s.voiceProfileId === p.id) {
          s.voiceProfileId = "";
          db.saveSettings(s);
        }
        return sendJson(res, 200, { ok: true });
      }
      const mVpTrain = pathname.match(/^\/api\/voice-profiles\/([A-Za-z0-9-]+)\/train$/);
      if (mVpTrain && method === "POST") {
        const p = db.getVoiceProfile(mVpTrain[1]);
        if (!p) return sendJson(res, 404, { error: "profile not found" });
        if (!p.corpus_dir || !fs.existsSync(p.corpus_dir)) {
          return sendJson(res, 400, { error: `语料目录不存在：${p.corpus_dir || "(未设置)"}` });
        }
        if (!isAllowedCorpusDir(p.corpus_dir)) return sendJson(res, 400, { error: corpusDirHint() });
        const body = await readJson(req, 10_000);
        const epochs = Math.max(1, Math.min(20, Number(body.epochs) || 4));
        fs.mkdirSync(VOICES_DIR, { recursive: true });
        const outDir = path.join(VOICES_DIR, `${p.id}-model`);
        try {
          const job = await sidecarTrain(cfg.voiceSidecarUrl, {
            profile_id: p.id,
            corpus_dir: p.corpus_dir,
            out_dir: outDir,
            epochs,
          });
          db.updateVoiceProfile(p.id, { status: String((job as any)?.status || "queued"), error: null });
          return sendJson(res, 200, { ok: true, job, profile: db.getVoiceProfile(p.id) });
        } catch (err) {
          return sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
        }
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
        const today = db.todayUsage();
        if (s.dailyBudgetUsd > 0 && isBudgetExceeded(today.costUsd, s.dailyBudgetUsd)) {
          log("info", "http", "每日预算已超限，拒绝创建会话", {
            todayCostUsd: today.costUsd,
            dailyBudgetUsd: s.dailyBudgetUsd,
          });
          return sendJson(res, 402, {
            error: budgetMessage(today.costUsd, s.dailyBudgetUsd),
            code: "budget_exceeded",
          });
        }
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
            provider === "openai"
              ? cfg.realtimeModel
              : provider === "local" || provider === "text"
                ? s.llmModel || cfg.llmModel || cfg.coachModel
                : "mock",
          voice:
            provider === "openai"
              ? s.voice
              : provider === "local"
                ? s.ttsVoice || s.ttsEngine || cfg.ttsEngine
                : provider === "text"
                  ? "browser"
                  : "offline",
          speed: s.speed,
        });
        log("info", "http", "会话已创建", {
          sessionId: row.id,
          provider,
          targetLang: s.targetLang,
          level: s.level,
          scenario: s.scenario,
        });
        return sendJson(res, 201, { session: row, provider, mock: provider === "mock" });
      }
      if (method === "GET" && pathname === "/api/sessions") {
        const rawLim = u.searchParams.get("limit");
        const parsedLim = rawLim === null || rawLim.trim() === "" ? NaN : Number(rawLim);
        const limit = Number.isFinite(parsedLim) ? Math.min(200, Math.max(1, Math.trunc(parsedLim))) : 30;
        const rawOff = u.searchParams.get("offset");
        const parsedOff = rawOff === null || rawOff.trim() === "" ? NaN : Number(rawOff);
        const offset = Number.isFinite(parsedOff) && parsedOff > 0 ? Math.trunc(parsedOff) : 0;
        const q = String(u.searchParams.get("q") || "").trim().slice(0, 100);
        const sessions = db.listSessions({ limit, offset, q });
        const total = db.countSessions(q);
        return sendJson(res, 200, { sessions, total, limit, offset, hasMore: offset + sessions.length < total });
      }
      const mSession = pathname.match(/^\/api\/sessions\/([A-Za-z0-9-]+)$/);
      if (mSession && method === "GET") {
        const detail = db.getSessionDetail(mSession[1]);
        if (!detail) return sendJson(res, 404, { error: "session not found" });
        return sendJson(res, 200, detail);
      }
      const mEnd = pathname.match(/^\/api\/sessions\/([A-Za-z0-9-]+)\/end$/);
      if (mEnd && method === "POST") {
        const row = db.getSessionRow(mEnd[1]);
        if (!row) return sendJson(res, 404, { error: "session not found" });
        if (!endVoiceSession(mEnd[1], "user")) db.endSession(mEnd[1], "ended");
        return sendJson(res, 200, { ok: true });
      }
      /* ---------------- documents ---------------- */
      if (method === "GET" && pathname === "/api/docs") {
        return sendJson(res, 200, { docs: db.listDocs(), queue: getQueueState() });
      }
      if (method === "POST" && pathname === "/api/docs") {
        const filename = String(u.searchParams.get("name") || "document.txt").slice(0, 200);
        const mime = String(req.headers["content-type"] || "");
        if (!detectKind(filename, mime)) {
          return sendJson(res, 400, {
            error: "不支持的文件类型：请上传 PDF、DOCX、EPUB、PPTX、TXT/Markdown/SRT/VTT 文件，或音频文件（需本地语音）",
          });
        }
        const buf = await readRaw(req, DOC_LIMITS.maxBytes);
        if (!buf.length) return sendJson(res, 400, { error: "文件内容为空" });
        let parsed: Awaited<ReturnType<typeof parseDocument>>;
        try {
          parsed = await parseDocument(filename, mime, buf, cfg);
        } catch (err) {
          logError("http", err, { stage: "parse_document", filename });
          return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        const { text } = parsed;
        const title = String(u.searchParams.get("title") || filename).slice(0, 120);
        const doc = db.createDoc({ title, filename, mime, size_bytes: buf.length, char_count: text.length });
        const chunks = chunkText(text);
        db.addDocChunks(doc.id, chunks);
        db.updateDoc(doc.id, { progress_total: chunks.length });
        startExtraction(doc.id, cfg);
        log("info", "http", "文档已上传", {
          docId: doc.id,
          filename,
          kind: parsed.kind,
          chars: text.length,
          chunks: chunks.length,
        });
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
      if (method === "GET" && pathname === "/api/vocab") {
        return sendJson(res, 200, { vocab: db.listVocab(500) });
      }
      if (method === "POST" && pathname === "/api/import") {
        const body = await readJson(req, 50_000_000);
        if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray((body as Record<string, unknown>).sessions)) {
          return sendJson(res, 400, { error: "无效的备份文件：缺少 sessions 数组" });
        }
        const queue = getQueueState();
        if (queue.running || queue.queued.length > 0 || activeVoiceCount() > 0) {
          return sendJson(res, 409, { error: "有进行中的会话或文档处理任务，请结束后再导入备份" });
        }
        let backupRel: string | null = null;
        let dbFile = "";
        try {
          dbFile = db.getDbFilePath();
        } catch {
          dbFile = "";
        }
        if (dbFile && dbFile !== ":memory:" && fs.existsSync(dbFile)) {
          try {
            fs.mkdirSync(BACKUPS_DIR, { recursive: true });
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            const backupFile = path.join(BACKUPS_DIR, `app-${stamp}.db`);
            db.backupTo(backupFile);
            backupRel = path.relative(ROOT, backupFile).replace(/\\/g, "/");
          } catch (err) {
            logError("http", err, { stage: "import_backup" });
            return sendJson(res, 500, {
              error: `备份当前数据库失败，已取消导入：${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
        try {
          const result = db.importAll(body);
          const st = db.getSettings(db.defaultSettings(cfg.voice, cfg.speed));
          if (st.activeDocId && !db.getDocRow(st.activeDocId)) {
            db.saveSettings({ ...st, activeDocId: "" });
          }
          log("info", "http", "备份导入完成", { imported: result.imported, backup: backupRel });
          return sendJson(res, 200, { ok: true, imported: result.imported, backup: backupRel });
        } catch (err) {
          logError("http", err, { stage: "import" });
          return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      if (method === "GET" && pathname.startsWith("/api/fillers/")) {
        const rel = pathname.slice("/api/fillers/".length);
        if (!/^(en|es)\/filler_\d+\.wav$/.test(rel)) return sendJson(res, 404, { error: "not found" });
        const file = path.join(DATA_DIR, "fillers", rel);
        if (!fs.existsSync(file)) return sendJson(res, 404, { error: "not found" });
        res.writeHead(200, { "content-type": "audio/wav", "cache-control": "public, max-age=86400" });
        fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
        return;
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
      return sendJson(res, 404, { error: "not found" });
    }

    if (method === "GET" || method === "HEAD") {
      if (serveStatic(req, res, pathname)) return;
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("not found");
      return;
    }
    res.writeHead(405, { "content-type": "text/plain; charset=utf-8" }).end("method not allowed");
  } catch (err) {
    logError("http", err, { method, pathname });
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
    log("debug", "ws", "拒绝 WebSocket 升级：URL 无效");
    socket.destroy();
    return;
  }
  if (pathname !== "/ws/voice" || !hostAllowed(req)) {
    log("debug", "ws", "拒绝 WebSocket 升级：路径或来源不允许", { pathname });
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  const sid = new URL(req.url || "/", "http://localhost").searchParams.get("sessionId") || "";
  const row = /^[A-Za-z0-9-]{8,64}$/.test(sid) ? db.getSessionRow(sid) : undefined;
  if (!row) {
    log("debug", "ws", "拒绝 WebSocket 升级：会话不存在", { pathname });
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  if (row.status === "ended" || row.ended_at) {
    log("debug", "ws", "拒绝 WebSocket 升级：会话已结束", { sessionId: sid });
    socket.write("HTTP/1.1 409 Conflict\r\n\r\n");
    socket.destroy();
    return;
  }
  if (isVoiceActive(sid)) {
    log("debug", "ws", "拒绝 WebSocket 升级：会话已有活动连接", { sessionId: sid });
    socket.write("HTTP/1.1 409 Conflict\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    handleVoiceConnection(ws, sid, cfg);
  });
});

server.on("error", (err) => {
  logError("server", err, { stage: "server_error" });
  console.error("[server] error:", err.message);
  process.exitCode = 1;
});

const port = Number.isFinite(cfg.port) && cfg.port > 0 ? cfg.port : 8787;
server.listen(port, cfg.host, () => {
  const settings = db.getSettings(defaults);
  const today = db.todayUsage();
  log("info", "server", `服务已启动 v${VERSION}`, {
    host: cfg.host,
    port,
    provider,
    todayCostUsd: today.costUsd,
    dailyBudgetUsd: settings.dailyBudgetUsd,
    budgetExceeded: isBudgetExceeded(today.costUsd, settings.dailyBudgetUsd),
  });
  console.log(`\n  本地 AI 口语陪练已启动  v${VERSION}`);
  console.log(`  → http://${cfg.host}:${port}`);
  console.log(
    provider === "openai"
      ? `  → 引擎: OpenAI Realtime (${cfg.realtimeModel}) · 音色 ${cfg.voice} · 教练 ${cfg.coachModel} · 评估 ${cfg.assessModel}`
      : provider === "text"
        ? `  → 引擎: 文字模型语音模式 (${cfg.coachModel}) · AI 对话由模型生成，浏览器负责朗读与语音识别 · 评估 ${cfg.assessModel}`
        : provider === "local"
          ? `  → 引擎: 本地语音模式 (${cfg.voiceSidecarUrl}) · 对话 ${localLlmFilesPresent(cfg) ? `${cfg.localLlmModel}（本地 llama.cpp）` : cfg.llmModel} · ASR/TTS 由本机 sidecar 提供 · 评估 ${cfg.assessModel}`
          : "  → 引擎: 模拟模式（未检测到 OPENAI_API_KEY；在 .env 填入后重启即可启用真实语音）",
  );
  console.log("  按 Ctrl+C 退出\n");
  void maybeSpawnSidecar();
  if (provider === "local" && localLlmFilesPresent(cfg)) {
    void ensureLocalLlm(cfg).then((ok) => {
      if (ok) console.log(`  → 本地对话模型已就绪: ${cfg.localLlmModel} (${cfg.localLlmUrl})`);
      else console.log(`  → 本地对话模型未就绪：将回退云端模型（${cfg.llmModel || cfg.coachModel}）`);
    });
  }
  recoverStaleExtractions(cfg);
});

let shuttingDown = false;
async function shutdown(signal = "shutdown"): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log("info", "server", "收到退出信号，正在保存数据…", { signal });
  const force = setTimeout(() => {
    log("warn", "server", "退出超时，强制退出");
    try {
      db.closeDb();
    } catch {
      /* ignore */
    }
    process.exit(0);
  }, 10_000);
  force.unref();
  try {
    for (const ws of wss.clients) {
      try {
        ws.close(1000, "server shutting down");
      } catch {
        /* ignore */
      }
    }
    await closeAllVoiceSessionsGracefully(6000);
    await waitForPendingSessions(4000);
    stopLocalLlm();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    try {
      db.closeDb();
    } catch (err) {
      logError("server", err, { stage: "closeDb" });
    }
    log("info", "server", "数据已保存，服务已退出");
  } catch (err) {
    logError("server", err, { stage: "shutdown" });
    try {
      db.closeDb();
    } catch {
      /* ignore */
    }
  }
  process.exit(0);
}
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("uncaughtException", (err) => {
  logError("process", err, { event: "uncaughtException" });
});
process.on("unhandledRejection", (reason) => {
  logError("process", reason, { event: "unhandledRejection" });
});
