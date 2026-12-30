#!/usr/bin/env node
// Real-browser PTT + filler check against the live local stack (Edge headless + fake mic).
// Measures in-page: pointerup → filler audio scheduled (T1 client) and pointerup → first
// server reply audio frame (T2), across several hold-to-talk turns.
//
// Usage: node scripts/ptt-browser-check.mjs --base http://127.0.0.1:8787 --trials 3
import { chromium } from "playwright-core";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const argVal = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const BASE = (argVal("--base", "http://127.0.0.1:8787")).replace(/\/$/, "");
const TRIALS = Number(argVal("--trials", "3"));
const WAV = path.resolve(ROOT, argVal("--wav", "_dl/bench/user-es-0.wav"));
if (!fs.existsSync(WAV)) throw new Error(`fake mic wav not found: ${WAV}`);

const browser = await chromium.launch({
  channel: "msedge",
  headless: true,
  args: [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-audio-capture=${WAV}`,
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
  ],
});
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.grantPermissions(["microphone"], { origin: new URL(BASE).origin });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#btnStart", { state: "visible", timeout: 15000 });
// pick Spanish
await page.click('#segLang button[data-lang="es"]').catch(() => {});
await page.waitForTimeout(400);
await page.click("#btnStart");
await page.waitForFunction(() => !document.querySelector("#btnMic")?.disabled, null, { timeout: 20000 });
await page.waitForTimeout(2500); // greeting + filler preload

const results = [];
for (let i = 0; i < TRIALS; i++) {
  await page.evaluate(() => { window.__lpPtt = {}; });
  const box = await page.locator("#btnMic").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(2100);
  await page.mouse.up();
  const tUp = Date.now();
  let frameOk = true;
  try {
    await page.waitForFunction(() => window.__lpPtt && window.__lpPtt.firstFrameAt, null, { timeout: 15000 });
  } catch { frameOk = false; }
  await page.waitForTimeout(1200);
  const ptt = await page.evaluate(() => window.__lpPtt || {});
  const pill = await page.locator("#latencyPill").innerText().catch(() => "");
  const r = {
    trial: i + 1,
    t1FillerDelayMs: ptt.fillerDelayMs != null ? +ptt.fillerDelayMs.toFixed(1) : null,
    t2FirstFrameMs: ptt.firstFrameAt && ptt.upAt ? +(ptt.firstFrameAt - ptt.upAt).toFixed(0) : null,
    firstFrame: frameOk,
    pill,
    wallMs: Date.now() - tUp,
  };
  results.push(r);
  console.log(`trial ${r.trial}: T1 fillerDelay=${r.t1FillerDelayMs}ms  T2 firstAudio=${r.t2FirstFrameMs}ms  pill="${pill}"`);
  await page.waitForTimeout(1500);
}
console.log(JSON.stringify(results, null, 2));
if (errors.length) console.log("page errors:", errors.slice(0, 5));
await browser.close();
process.exit(results.every((r) => r.t1FillerDelayMs != null && r.t1FillerDelayMs <= 500) ? 0 : 1);
