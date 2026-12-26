// LingoPal · Playwright 浏览器冒烟测试（mock 服务 + 系统 Edge headless）
// 运行：npm run test:browser  （或 node tests/browser.smoke.mjs）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitUntil(fn, timeoutMs = 15000, label = "waitUntil") {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`${label} timed out after ${timeoutMs}ms`);
    await sleep(100);
  }
}

const passed = [];
let failedStep = null;

async function step(name, fn) {
  try {
    await fn();
    passed.push(name);
    console.log(`PASS ${name}`);
  } catch (err) {
    failedStep = name;
    throw err;
  }
}

const port = await getFreePort();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lingopal-browser-smoke-"));
const dbFile = path.join(tmpDir, "smoke.db");
const tmpTxt = path.join(tmpDir, "browser-smoke-doc.txt");
const base = `http://127.0.0.1:${port}`;

let child = null;
let serverLog = "";
let browser = null;
let backupRel = null;
const pageErrors = [];
const consoleErrors = [];
const badResponses = [];

try {
  child = spawn(process.execPath, ["server/index.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      LINGOPAL_DB: dbFile,
      VOICE_PROVIDER: "mock",
      OPENAI_API_KEY: "",
      VOICE_AUTOSTART: "0",
      LOG_LEVEL: "debug",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => (serverLog += d));
  child.stderr.on("data", (d) => (serverLog += d));

  let browserContext = null;
  let page = null;

  await step("1. 启动 mock 服务并等待 /api/health 就绪", async () => {
    await waitUntil(async () => {
      try {
        const r = await fetch(`${base}/api/health`);
        return r.ok;
      } catch {
        return false;
      }
    }, 15000, "health check");
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.ok(health && typeof health === "object");
  });

  await step("1b. 启动 msedge headless（1280×900）并挂载错误监听", async () => {
    browser = await chromium.launch({ channel: "msedge", headless: true });
    browserContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    page = await browserContext.newPage();
    page.setDefaultTimeout(12000);
    page.on("pageerror", (err) => {
      pageErrors.push(err?.stack || err?.message || String(err));
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("response", (res) => {
      const status = res.status();
      if (status >= 400) {
        const url = res.url();
        if (/favicon\.ico$/i.test(url)) return;
        badResponses.push({ url, status });
      }
    });
  });

  await step("2. 设置页：语言按钮 4 个，法语 DELF 联动，切回英语 IELTS 并选等级", async () => {
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#viewSetup", { state: "visible" });
    await page.waitForFunction(() => document.querySelectorAll("#segLang button[data-lang]").length === 4);
    const langs = await page.$$eval("#segLang button", (els) => els.map((e) => e.dataset.lang));
    assert.deepEqual([...langs].sort(), ["en", "es", "fr", "ja"]);

    await page.locator('#segLang button[data-lang="fr"]').click();
    await page.waitForFunction(() => {
      const sel = document.getElementById("selSystem");
      return sel && [...sel.options].some((o) => o.value === "delf");
    });
    const frSystems = await page.$$eval("#selSystem option", (els) =>
      els.map((e) => ({ value: e.value, text: e.textContent || "" })),
    );
    assert.ok(
      frSystems.some((s) => s.value === "delf" && /DELF/i.test(s.text)),
      `法语评价体系应含 DELF，实际：${JSON.stringify(frSystems)}`,
    );
    const frLevels = await page.$$eval("#selLevel option", (els) => els.map((e) => e.value));
    assert.ok(frLevels.length > 0, "法语等级选项应非空");
    assert.ok(frLevels.some((v) => v.startsWith("delf-")), `法语等级应含 delf-*，实际：${frLevels.join(",")}`);
    assert.ok(
      frLevels.every((v) => v.startsWith("delf-") || v.startsWith("dalf-")),
      `法语等级应全部为 DELF/DALF 等级，实际：${frLevels.join(",")}`,
    );

    await page.locator('#segLang button[data-lang="en"]').click();
    await page.waitForFunction(() => {
      const sel = document.getElementById("selSystem");
      if (!sel) return false;
      const vals = [...sel.options].map((o) => o.value);
      return ["ielts", "cambridge", "toefl"].every((v) => vals.includes(v));
    });
    const enSystems = await page.$$eval("#selSystem option", (els) => els.map((e) => e.value));
    for (const id of ["ielts", "cambridge", "toefl"]) {
      assert.ok(enSystems.includes(id), `英语评价体系应含 ${id}，实际：${enSystems.join(",")}`);
    }
    await page.selectOption("#selSystem", "ielts");
    await page.waitForFunction(() =>
      [...document.querySelectorAll("#selLevel option")].some((o) => o.value.startsWith("ielts-")),
    );
    await page.selectOption("#selLevel", "ielts-6.0");
    await page.waitForFunction(() => document.getElementById("selLevel").value === "ielts-6.0");
    await page.waitForTimeout(400); // 等 settings debounce 落库
  });

  const userSentence = "Hello, I would like to practice English today.";

  await step("3. 开始会话，输入用户句子并收到 mock 教练反馈", async () => {
    await page.click("#btnStart");
    await page.waitForSelector("#viewSession", { state: "visible" });
    await page.waitForFunction(() => {
      const t = document.getElementById("sessTitle");
      return t && t.textContent && !t.textContent.trim().startsWith("—");
    });
    // mock 下 onReady 与 greeting 气泡证明 WS 已就绪
    await page.waitForFunction(
      () => document.querySelectorAll("#transcript .bubble.assistant").length >= 1,
      null,
      { timeout: 10000 },
    );
    const bannerText = await page.locator("#banner").innerText().catch(() => "");
    assert.match(bannerText, /模拟模式|模拟/, `banner 应提示模拟模式，实际：${bannerText}`);

    await page.fill("#typeInput", userSentence);
    await page.press("#typeInput", "Enter");
    await page.waitForFunction(
      (needle) =>
        [...document.querySelectorAll("#transcript .bubble.user .txt")].some((el) =>
          (el.textContent || "").includes(needle),
        ),
      "practice English today",
      { timeout: 10000 },
    );
    const bodyText = await page.locator("body").innerText();
    assert.ok(bodyText.includes("practice English today"), "页面应显示用户句子的至少一段");

    await page.waitForFunction(
      () => {
        const list = document.getElementById("coachList");
        if (!list) return false;
        const card = list.querySelector(".coach-card");
        return !!card && (list.textContent || "").includes("反馈");
      },
      null,
      { timeout: 10000 },
    );
    const coachText = await page.locator("#coachList").innerText();
    assert.match(coachText, /反馈/, `coach 区域应出现反馈，实际：${coachText}`);
  });

  await step("4. 结束会话，出现评估/结束面板，并返回设置页", async () => {
    await page.click("#btnStop");
    await page.waitForFunction(
      () => {
        const el = document.getElementById("endPanel");
        return !!el && !el.classList.contains("hidden") && (el.textContent || "").trim().length > 0;
      },
      null,
      { timeout: 15000 },
    );
    const endText = await page.locator("#endPanel").innerText();
    assert.match(endText, /本次练习已结束|水平评估|已保存/, `结束面板文本异常：${endText}`);
    assert.ok((await page.locator("#endPanel .end-assess").count()) >= 1, "结束面板应包含评估区域");
    assert.match(endText, /水平评估/, "结束面板应包含水平评估标题");

    await page.click("#btnEndHome");
    await page.waitForSelector("#viewSetup", { state: "visible" });
  });

  await step("5. 历史记录：列表、搜索、无结果、清空搜索、详情与关闭", async () => {
    await page.click("#btnHistory");
    await page.waitForFunction(() => !!document.getElementById("dlgHistory")?.open);
    await page.waitForFunction(
      () => document.querySelectorAll("#historyList .hist-item[data-id]").length >= 1,
      null,
      { timeout: 10000 },
    );

    const [searchResp] = await Promise.all([
      page.waitForResponse((r) => {
        try {
          const u = new URL(r.url());
          return u.pathname === "/api/sessions" && u.searchParams.get("q") === "practice";
        } catch {
          return false;
        }
      }),
      page.fill("#histSearch", "practice"),
    ]);
    assert.equal(searchResp.status(), 200);
    await page.waitForFunction(
      () => {
        const items = [...document.querySelectorAll("#historyList .hist-item[data-id]")];
        return items.length >= 1 && items.some((el) => (el.textContent || "").includes("practice"));
      },
      null,
      { timeout: 10000 },
    );

    const [noMatchResp] = await Promise.all([
      page.waitForResponse((r) => {
        try {
          const u = new URL(r.url());
          return u.pathname === "/api/sessions" && u.searchParams.get("q") === "zzzz-nomatch";
        } catch {
          return false;
        }
      }),
      page.fill("#histSearch", "zzzz-nomatch"),
    ]);
    assert.equal(noMatchResp.status(), 200);
    const noMatchData = await noMatchResp.json();
    assert.equal(noMatchData.sessions.length, 0);
    await page.waitForFunction(
      () => {
        const list = document.getElementById("historyList");
        return (
          !!list &&
          list.querySelectorAll(".hist-item[data-id]").length === 0 &&
          (list.textContent || "").includes("没有匹配")
        );
      },
      null,
      { timeout: 10000 },
    );

    const [clearResp] = await Promise.all([
      page.waitForResponse((r) => {
        try {
          const u = new URL(r.url());
          return u.pathname === "/api/sessions" && u.searchParams.get("q") === "";
        } catch {
          return false;
        }
      }),
      page.fill("#histSearch", ""),
    ]);
    assert.equal(clearResp.status(), 200);
    await page.waitForFunction(
      () => document.querySelectorAll("#historyList .hist-item[data-id]").length >= 1,
      null,
      { timeout: 10000 },
    );

    await page.locator("#historyList .hist-item[data-id]").first().click();
    await page.waitForFunction(
      () => {
        const dlg = document.getElementById("dlgDetail");
        const body = document.getElementById("detailBody");
        return !!dlg && dlg.open && (body?.textContent || "").includes("practice English today");
      },
      null,
      { timeout: 10000 },
    );

    await page.click("#btnCloseDetail");
    await page.waitForFunction(() => !document.getElementById("dlgDetail").open);
    await page.click("#btnCloseHistory");
    await page.waitForFunction(() => !document.getElementById("dlgHistory").open);
  });

  await step("6. 文档库：accept 含 .epub/.pptx，上传 txt 后列表出现并显示状态", async () => {
    await page.click("#btnDocs");
    await page.waitForFunction(() => !!document.getElementById("dlgDocs")?.open);
    const accept = (await page.getAttribute("#fileDoc", "accept")) || "";
    assert.ok(accept.includes(".epub"), `#fileDoc accept 应含 .epub，实际：${accept}`);
    assert.ok(accept.includes(".pptx"), `#fileDoc accept 应含 .pptx，实际：${accept}`);

    const docText =
      "Learning English every day helps you speak with confidence. " +
      "In this lesson we practice ordering food at a restaurant, asking for directions, " +
      "and talking about our daily routines. The waiter will greet you and ask what you would like to eat. " +
      "Try to answer in full sentences and use polite expressions such as please and thank you. " +
      "After the meal, you can ask for the bill and say goodbye to the staff. " +
      "Keep practicing with a friend or tutor whenever you have time, and review new words regularly.";
    assert.ok(docText.length >= 200, "临时 txt 内容应 >= 200 字符");
    fs.writeFileSync(tmpTxt, docText, "utf8");
    const docName = path.basename(tmpTxt);

    await page.setInputFiles("#fileDoc", tmpTxt);
    await page.waitForFunction(
      (name) => {
        const rows = [...document.querySelectorAll("#docsList .doc-row")];
        return rows.some((r) => (r.textContent || "").includes(name));
      },
      docName,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      (name) => {
        const rows = [...document.querySelectorAll("#docsList .doc-row")];
        const row = rows.find((r) => (r.textContent || "").includes(name));
        if (!row) return false;
        const txt = row.textContent || "";
        return /抽取失败|抽取中|排队等待|等待抽取|就绪/.test(txt) && !!row.querySelector(".tag");
      },
      docName,
      { timeout: 10000 },
    );
    const docRowText = await page.locator("#docsList .doc-row", { hasText: docName }).innerText();
    assert.match(docRowText, /抽取失败|抽取中|排队等待|等待抽取|就绪/, `文档状态文本异常：${docRowText}`);

    await page.click("#btnCloseDocs");
    await page.waitForFunction(() => !document.getElementById("dlgDocs").open);
  });

  await step("7. 备份导出/导入接口：export_version=2、sessions>=1、import ok，且 #btnExport 存在", async () => {
    assert.equal(await page.locator("#btnExport").count(), 1, "#btnExport 应存在");

    const exp = await page.evaluate(async () => {
      const r = await fetch("/api/export");
      const text = await r.text();
      return { status: r.status, json: JSON.parse(text) };
    });
    assert.equal(exp.status, 200);
    assert.equal(exp.json.export_version, 2, `export_version 应为 2，实际：${exp.json.export_version}`);
    assert.ok(Array.isArray(exp.json.sessions) && exp.json.sessions.length >= 1, "导出应包含至少 1 条会话");

    const imp = await page.evaluate(async (payload) => {
      const r = await fetch("/api/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      let json = null;
      try {
        json = await r.json();
      } catch {
        json = null;
      }
      return { status: r.status, json };
    }, exp.json);
    assert.equal(imp.status, 200, `导入 HTTP 状态应为 200，实际：${imp.status} ${JSON.stringify(imp.json)}`);
    assert.equal(imp.json?.ok, true, `导入应返回 ok:true，实际：${JSON.stringify(imp.json)}`);
    assert.ok(
      imp.json?.imported && imp.json.imported.sessions >= 1,
      `imported.sessions 应 >= 1，实际：${JSON.stringify(imp.json?.imported)}`,
    );
    if (typeof imp.json?.backup === "string") backupRel = imp.json.backup;
  });

  await step("8. 语音库对话框可打开并关闭", async () => {
    await page.click("#btnVoices");
    await page.waitForFunction(() => !!document.getElementById("dlgVoices")?.open);
    await page.click("#btnCloseVoices");
    await page.waitForFunction(() => !document.getElementById("dlgVoices").open);
  });

  await step("9. 末尾断言：无 pageerror、无致命 console error、无静态资源 404", async () => {
    assert.equal(pageErrors.length, 0, `存在 pageerror：\n${pageErrors.join("\n---\n")}`);
    const fatalConsole = consoleErrors.filter((text) => !/favicon/i.test(text));
    assert.equal(fatalConsole.length, 0, `存在 console error：\n${fatalConsole.join("\n---\n")}`);
    const staticFailures = badResponses.filter((r) => {
      try {
        const p = new URL(r.url).pathname;
        return p === "/app.js" || p === "/styles.css" || /^\/js\/.*\.js$/.test(p);
      } catch {
        return false;
      }
    });
    assert.equal(
      staticFailures.length,
      0,
      `静态资源请求失败：${staticFailures.map((r) => `${r.status} ${r.url}`).join(", ")}`,
    );
  });

  console.log("BROWSER SMOKE OK");
} catch (err) {
  process.exitCode = 1;
  console.error(`FAIL ${failedStep || "setup"}: ${err?.stack || err}`);
  if (serverLog) {
    const tail = serverLog.slice(-4000);
    console.error("--- server log (tail) ---\n" + tail);
  }
  if (pageErrors.length) console.error("--- pageerrors ---\n" + pageErrors.join("\n"));
  if (consoleErrors.length) console.error("--- console errors ---\n" + consoleErrors.join("\n"));
  if (badResponses.length) {
    console.error("--- http >=400 ---\n" + badResponses.map((r) => `${r.status} ${r.url}`).join("\n"));
  }
} finally {
  try {
    if (browser) await browser.close();
  } catch {
    /* ignore */
  }
  if (child) {
    try {
      const exit = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await Promise.race([exit, sleep(3000)]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }
  if (backupRel) {
    try {
      const abs = path.resolve(ROOT, backupRel);
      const backupsRoot = path.join(ROOT, "data", "backups");
      if (abs.startsWith(backupsRoot) && fs.existsSync(abs)) fs.rmSync(abs, { force: true });
    } catch {
      /* ignore */
    }
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  console.log(`PASSED STEPS (${passed.length}): ${passed.join(" | ")}`);
}
