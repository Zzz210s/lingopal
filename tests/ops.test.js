import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { maskSecrets, log, logError, getLogFilePath } from "../server/logger.ts";
import { loadConfig } from "../server/config.ts";

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function localDateStamp(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

test("maskSecrets masks all supported secret patterns", () => {
  assert.equal(maskSecrets("key sk-abcdef123456 here"), "key *** here");
  assert.equal(maskSecrets("SK-ABCDEF123"), "***");
  assert.equal(maskSecrets("oc_abcdef123456"), "***");
  assert.equal(maskSecrets("oc_sk_abcdef123456"), "***");
  assert.equal(maskSecrets("Authorization: Bearer abc.def"), "***");
  assert.equal(maskSecrets("bearer xyz"), "***");
  assert.equal(maskSecrets("x-voice-token: secret123"), "***");
  assert.equal(maskSecrets("api_key=secret123"), "***");
  assert.equal(maskSecrets("api-key: secret123"), "***");
  const quoted = maskSecrets('apiKey: "secret123"');
  assert.ok(quoted.includes("***"));
  assert.equal(quoted.includes("secret123"), false);
  const normal = "normal text, no secrets";
  assert.equal(maskSecrets(normal), normal);
});

test("logger writes to log file, filters by LOG_LEVEL, masks secrets, never throws", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-logs-"));
  const savedDir = process.env.LINGOPAL_LOG_DIR;
  const savedLevel = process.env.LOG_LEVEL;
  const origConsole = {
    debug: console.debug,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  const printed = [];
  console.debug = (...a) => printed.push(a.join(" "));
  console.info = (...a) => printed.push(a.join(" "));
  console.warn = (...a) => printed.push(a.join(" "));
  console.error = (...a) => printed.push(a.join(" "));
  process.env.LINGOPAL_LOG_DIR = dir;
  process.env.LOG_LEVEL = "debug";
  try {
    const file = getLogFilePath();
    assert.equal(file, path.join(dir, `app-${localDateStamp()}.log`));
    assert.equal(fs.existsSync(file), false, "log file is created lazily");

    log("info", "scope", "hello sk-abcdef123456", { token: "oc_abcdef123456", nested: { x: 1 } });
    assert.equal(fs.existsSync(file), true);
    let text = fs.readFileSync(file, "utf8");
    assert.match(text, /^\s*\[\d{4}-\d{2}-\d{2}T.*\] INFO \[scope\] hello \*\*\* /m);
    assert.ok(text.includes("oc_***") === false);
    assert.equal(text.includes("sk-abcdef123456"), false);
    assert.equal(text.includes("oc_abcdef123456"), false);
    assert.ok(text.includes("[Circular]") === false);
    assert.ok(printed.some((l) => l.includes("INFO [scope] hello ***")));

    const lineCount = () => fs.readFileSync(file, "utf8").trim().split("\n").length;
    const before = lineCount();
    process.env.LOG_LEVEL = "error";
    log("info", "scope", "filtered-info");
    log("debug", "scope", "filtered-debug");
    log("warn", "scope", "filtered-warn");
    assert.equal(lineCount(), before, "levels below LOG_LEVEL are dropped");
    log("error", "scope", "visible-error");
    text = fs.readFileSync(file, "utf8");
    assert.ok(text.includes("visible-error"));
    assert.equal(text.includes("filtered-info"), false);

    logError("scope", new Error("boom"), { requestId: "r1" });
    text = fs.readFileSync(file, "utf8");
    assert.match(text, /ERROR \[scope\] Error: boom/);
    assert.ok(text.includes("r1"));
    assert.ok(text.includes("stack"));

    process.env.LOG_LEVEL = "debug";
    const circular = {};
    circular.self = circular;
    assert.doesNotThrow(() => log("info", "scope", "circ", circular));
    assert.doesNotThrow(() => log("warn", "scope", "err-meta", new Error("inner")));
    assert.doesNotThrow(() => log("info", "scope", "bigint", { n: 10n }));
    assert.doesNotThrow(() => log("info", "scope", "undef", undefined));
    assert.doesNotThrow(() => logError("scope", null));
    assert.doesNotThrow(() => logError("scope", "string error"));
    assert.doesNotThrow(() => maskSecrets(undefined));
    text = fs.readFileSync(file, "utf8");
    assert.ok(text.includes("[Circular]"));
    assert.ok(text.includes("inner"));
  } finally {
    console.debug = origConsole.debug;
    console.info = origConsole.info;
    console.warn = origConsole.warn;
    console.error = origConsole.error;
    restoreEnv("LINGOPAL_LOG_DIR", savedDir);
    restoreEnv("LOG_LEVEL", savedLevel);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig new fields: logLevel / embedModel / sidecarAutostart", () => {
  const keys = ["LOG_LEVEL", "EMBED_MODEL", "VOICE_AUTOSTART"];
  const saved = {};
  for (const k of keys) saved[k] = process.env[k];
  try {
    for (const k of keys) delete process.env[k];
    let cfg = loadConfig();
    assert.equal(cfg.logLevel, "info");
    assert.equal(cfg.embedModel, "");
    assert.equal(cfg.sidecarAutostart, true);

    process.env.LOG_LEVEL = "DEBUG";
    process.env.EMBED_MODEL = "text-embedding-3-small";
    process.env.VOICE_AUTOSTART = "0";
    cfg = loadConfig();
    assert.equal(cfg.logLevel, "debug");
    assert.equal(cfg.embedModel, "text-embedding-3-small");
    assert.equal(cfg.sidecarAutostart, false);

    process.env.LOG_LEVEL = "warn";
    process.env.VOICE_AUTOSTART = "false";
    cfg = loadConfig();
    assert.equal(cfg.logLevel, "warn");
    assert.equal(cfg.sidecarAutostart, false);

    process.env.VOICE_AUTOSTART = "FALSE";
    cfg = loadConfig();
    assert.equal(cfg.sidecarAutostart, false);

    process.env.VOICE_AUTOSTART = "1";
    cfg = loadConfig();
    assert.equal(cfg.sidecarAutostart, true);

    delete process.env.VOICE_AUTOSTART;
    cfg = loadConfig();
    assert.equal(cfg.sidecarAutostart, true);
  } finally {
    for (const k of keys) restoreEnv(k, saved[k]);
  }
});
