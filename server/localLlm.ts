import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { localLlmFilesPresent, type AppConfig } from "./config.ts";

/**
 * Local llama.cpp dialogue model manager (ultra-low-latency "小脑", plan D+E).
 * llama-server exposes an OpenAI-compatible /v1/responses endpoint with prompt caching,
 * so the existing LocalVoiceAdapter SSE path works unchanged.
 */

let llmProc: ChildProcess | null = null;
let ensureInFlight: Promise<boolean> | null = null;
let lastError = "";
let cacheWarmed = false;

export interface LocalLlmStatus {
  available: boolean;
  files: boolean;
  url: string;
  model: string;
  error: string;
}

function originOf(cfg: AppConfig): string {
  try {
    const u = new URL(cfg.localLlmUrl);
    return `${u.protocol}//${u.host}`;
  } catch {
    return "http://127.0.0.1:8081";
  }
}

export async function localLlmHealthy(cfg: AppConfig, timeoutMs = 1200): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${originOf(cfg)}/health`, { signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Warm the llama-server prompt cache with the compact tutor instructions (one-time). */
async function warmPromptCache(cfg: AppConfig): Promise<void> {
  if (cacheWarmed) return;
  cacheWarmed = true;
  try {
    const { buildCompactInstructions } = await import("./prompt.ts");
    // Warm English first, Spanish last: the last prefix stays hot in the single slot (es is the default).
    for (const lang of ["en", "es"] as const) {
      try {
        await fetch(`${cfg.localLlmUrl.replace(/\/$/, "")}/responses`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: cfg.localLlmModel,
            instructions: buildCompactInstructions(lang),
            input: "Hola",
            max_output_tokens: 1,
            stream: false,
          }),
          signal: AbortSignal.timeout(30000),
        }).then((r) => r.text());
      } catch {
        /* warm-up is best effort */
      }
    }
    console.log("[llm] prompt cache warmed");
  } catch {
    cacheWarmed = false;
  }
}

export async function localLlmStatus(cfg: AppConfig): Promise<LocalLlmStatus> {
  const files = localLlmFilesPresent(cfg);
  const up = await localLlmHealthy(cfg);
  return { available: up, files, url: cfg.localLlmUrl, model: cfg.localLlmModel, error: lastError };
}

/**
 * Make sure the local llama-server is running. Starts it once (if autostart) and waits up
 * to ~60 s for the model to load (Vulkan/CUDA cold start measured ~13 s on RTX 3060).
 */
export async function ensureLocalLlm(cfg: AppConfig): Promise<boolean> {
  if (!localLlmFilesPresent(cfg)) return false;
  if (await localLlmHealthy(cfg, 800)) {
    void warmPromptCache(cfg);
    return true;
  }
  if (!cfg.localLlmAutostart) return false;
  if (ensureInFlight) return ensureInFlight;
  ensureInFlight = (async () => {
    try {
      if (!llmProc || llmProc.exitCode !== null || llmProc.killed) {
        const u = new URL(cfg.localLlmUrl);
        const port = u.port || (u.protocol === "https:" ? "443" : "80");
        const host = u.hostname;
        const args = [
          "-m",
          cfg.localLlmGguf,
          "--host",
          host,
          "--port",
          port,
          "-c",
          String(cfg.localLlmCtx),
          "-ngl",
          "99",
          "--parallel",
          "1",
          "--no-webui",
        ];
        console.log(`[llm] starting local llama-server (${cfg.localLlmModel}) on ${host}:${port} ...`);
        llmProc = spawn(cfg.localLlmExe, args, {
          cwd: new URL(".", `file://${cfg.localLlmExe}`).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
          windowsHide: true,
          stdio: ["ignore", "ignore", "pipe"],
          detached: false,
        });
        llmProc.stderr?.on("data", (d: Buffer) => {
          const line = d.toString().trim();
          if (line && /error|failed|listening/i.test(line)) console.log(`[llm] ${line.slice(0, 200)}`);
        });
        llmProc.on("exit", (code) => {
          if (code !== null && code !== 0) lastError = `llama-server exited with code ${code}`;
          llmProc = null;
        });
        llmProc.on("error", (err) => {
          lastError = err.message;
        });
      }
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        if (await localLlmHealthy(cfg, 900)) {
          lastError = "";
          console.log("[llm] local llama-server ready");
          void warmPromptCache(cfg);
          return true;
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      lastError = "本地对话模型启动超时（60s）";
      return false;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      ensureInFlight = null;
    }
  })();
  return ensureInFlight;
}

export function stopLocalLlm(): void {
  if (!llmProc) return;
  try {
    llmProc.kill();
  } catch {
    /* ignore */
  }
  llmProc = null;
}
