import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function todayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function logsDir(): string {
  const override = (process.env.LINGOPAL_LOG_DIR || "").trim();
  return override || path.join(ROOT, "data", "logs");
}

export function getLogFilePath(): string {
  return path.join(logsDir(), `app-${todayStamp()}.log`);
}

export function maskSecrets(text: string): string {
  try {
    let out = String(text ?? "");
    out = out.replace(/sk-[A-Za-z0-9_-]{6,}/gi, "***");
    out = out.replace(/oc_[A-Za-z0-9_-]{6,}/gi, "***");
    out = out.replace(/Bearer\s+\S+/gi, "***");
    out = out.replace(/(authorization|x-voice-token|api[_-]?key)["':\s=]+[^\s",}]+/gi, "***");
    return out;
  } catch {
    return "***";
  }
}

function safeSerialize(value: unknown): string {
  try {
    const seen = new WeakSet<object>();
    const json = JSON.stringify(value, (_key, val) => {
      if (val instanceof Error) {
        const out: Record<string, unknown> = {
          name: val.name,
          message: val.message,
        };
        if (val.stack) out.stack = val.stack;
        for (const [k, v] of Object.entries(val)) {
          if (k !== "name" && k !== "message" && k !== "stack") out[k] = v;
        }
        return out;
      }
      if (typeof val === "bigint") return val.toString();
      if (typeof val === "object" && val !== null) {
        if (seen.has(val)) return "[Circular]";
        seen.add(val);
      }
      return val;
    });
    return typeof json === "string" ? json : String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return "[Unserializable]";
    }
  }
}

function configuredLevel(): number {
  const raw = (process.env.LOG_LEVEL || "info").trim().toLowerCase();
  return LEVEL_RANK[raw as LogLevel] ?? LEVEL_RANK.info;
}

function consoleWrite(level: LogLevel, line: string): void {
  if (level === "debug") console.debug(line);
  else if (level === "info") console.info(line);
  else if (level === "warn") console.warn(line);
  else console.error(line);
}

function singleLine(s: string): string {
  return s.replace(/\r?\n/g, "\\n");
}

export function log(level: LogLevel, scope: string, message: string, meta?: unknown): void {
  try {
    const lvl: LogLevel = level in LEVEL_RANK ? level : "info";
    if (LEVEL_RANK[lvl] < configuredLevel()) return;
    const msg = maskSecrets(singleLine(String(message ?? "")));
    const sc = singleLine(String(scope ?? "app"));
    let line = `[${new Date().toISOString()}] ${lvl.toUpperCase()} [${sc}] ${msg}`;
    if (meta !== undefined) {
      const metaText = maskSecrets(singleLine(safeSerialize(meta)));
      line += ` ${metaText}`;
    }
    try {
      consoleWrite(lvl, line);
    } catch {
      /* console failure must not throw */
    }
    try {
      const file = getLogFilePath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, line + "\n", "utf8");
    } catch {
      /* file logging failure is silent */
    }
  } catch {
    /* logging must never throw */
  }
}

export function logError(scope: string, err: unknown, meta?: unknown): void {
  try {
    let name = "Error";
    let message = "";
    let stack = "";
    if (err instanceof Error) {
      name = err.name || "Error";
      message = err.message || "";
      stack = err.stack || "";
    } else if (err && typeof err === "object") {
      const e = err as { name?: unknown; message?: unknown; stack?: unknown };
      name = e.name ? String(e.name) : "Error";
      message = e.message !== undefined ? String(e.message) : "";
      stack = typeof e.stack === "string" ? e.stack : "";
    } else if (err !== undefined && err !== null) {
      message = String(err);
    }
    const payload: Record<string, unknown> = {};
    if (meta !== undefined) payload.meta = meta;
    if (stack) payload.stack = stack;
    log("error", scope, `${name}: ${message}`, Object.keys(payload).length ? payload : undefined);
  } catch {
    /* logging must never throw */
  }
}
