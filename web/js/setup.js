// LingoPal · 设置页渲染：语言切换 / 音色 / 文档选择 / sidecar 就绪轮询（ES module）
import { state, $, esc, fillSelect, showBanner, updateUsagePill, persistSettingsDebounced } from "./core.js";
import { renderVoiceControls, refreshVoiceProfiles, ensureVoiceForLang } from "./tts.js";

/** 与后端 LANG_DEFAULTS 保持一致：每个语言固定的默认评价体系与水平（不再对外配置）。 */
const LANG_DEFAULTS = {
  en: { variant: "en-US", evalSystem: "ielts", level: "ielts-6.0" },
  es: { variant: "es-ES", evalSystem: "dele", level: "dele-a2" },
};

export function renderProviderInfo() {
  const el = $("providerInfo");
  const m = state.meta;
  if (!m) return;
  const lv = m.localVoice || {};
  if (m.provider === "mock") {
    el.innerHTML = '引擎：<b>不可用</b>（未检测到本地语音或 API Key，请确认 voice\\start_voice.cmd 能启动并检查 .env）';
  } else if (m.provider === "local") {
    const st = sidecarStateOf(lv);
    const statusText = st === "ready" ? "就绪" : st === "warming" ? "模型预热中…" : st === "starting" ? "正在启动…" : st === "error" ? "启动失败（将回退文字模式）" : "未启动（将回退文字模式）";
    const llm = lv.localLlm?.available ? `本地 ${lv.localLlm.model || m.model}` : `云端 ${m.model}`;
    el.innerHTML = `本地语音 · ${esc(statusText)} · 对话 ${esc(llm)} · 按住说话，松开即答`;
  } else if (m.provider === "text") {
    el.innerHTML = "文字语音模式（浏览器识别 + 浏览器朗读）";
  } else {
    el.innerHTML = `OpenAI Realtime 语音 · 模型 ${esc(m.model)}`;
  }
}

export function renderLangSeg() {
  const seg = $("segLang");
  if (!seg) return;
  const langs = state.meta?.langs || [];
  if (langs.length) {
    seg.innerHTML = langs
      .map((l) => `<button type="button" data-lang="${esc(l.code)}">${esc(l.native || l.name || l.code)}</button>`)
      .join("");
  }
  const cur = state.settings?.targetLang || "";
  for (const b of seg.querySelectorAll("button[data-lang]")) {
    b.classList.toggle("active", b.dataset.lang === cur);
  }
}

export function renderSetup() {
  const m = state.meta;
  const s = state.settings;
  if (!m || !s) return;
  renderProviderInfo();
  renderLangSeg();
  renderVoiceControls();
  renderDocsPicker();
}

export function renderDocsPicker() {
  const sel = $("selDoc");
  const hint = $("docHint");
  if (!sel) return;
  const docs = state.meta?.docs || [];
  const items = [{ value: "", label: "不使用文档（自由对话）" }];
  for (const d of docs) {
    let label = d.title;
    if (d.status === "ready") label += `（${d.kp_count} 个知识点）`;
    else if (d.status === "failed") label += "（抽取失败）";
    else if (d.status === "queued") label += "（等待中…）";
    else label += "（处理中…）";
    items.push({ value: d.id, label });
  }
  fillSelect(sel, items, state.settings?.activeDocId || "");
  if (hint) {
    const cur = docs.find((d) => d.id === state.settings?.activeDocId);
    if (!docs.length) hint.textContent = "尚未上传文档。支持 PDF / DOCX / EPUB / PPTX / TXT / Markdown / SRT / VTT；音频 WAV/MP3/M4A/OGG/FLAC 需本地语音 sidecar 运行。上传后 AI 会抽取知识点并在对话中逐一巩固、结束时给出覆盖度。";
    else if (cur && cur.status === "ready") hint.textContent = `已选《${cur.title}》· ${cur.kp_count} 个知识点 · 已掌握 ${cur.coverage?.mastered || 0}/${cur.kp_count}。每轮最多带入 7 个未掌握知识点，AI 会自然融入对话。`;
    else if (cur && cur.status === "failed") hint.textContent = `《${cur.title}》抽取失败：${cur.error || "未知错误"}。可在“管理文档”中重试。`;
    else if (cur) hint.textContent = cur.status === "queued" ? `《${cur.title}》排队等待抽取…完成后会自动变为可选。` : `《${cur.title}》知识点抽取中…完成后会自动变为可选。`;
    else hint.textContent = "未选择文档：将进行自由对话。可在上方选择或上传文档。";
  }
}

export function onLangChange(lang) {
  state.settings.targetLang = lang;
  const d = LANG_DEFAULTS[lang] || LANG_DEFAULTS.es;
  const m = state.meta?.langs?.find((x) => x.code === lang);
  state.settings.variant = m?.defaultVariant || d.variant;
  state.settings.evalSystem = d.evalSystem;
  state.settings.level = d.level;
  ensureVoiceForLang(lang);
  renderSetup();
  persistSettingsDebounced();
}

/* ============================ 本地语音 sidecar 自动就绪提示 ============================ */
// 四态：starting（未监听，服务端正在自动拉起）→ warming（已监听，模型预热中）→ ready（可用）｜error/down
// ready 之前持续轮询（每 3 秒，不受模型预热耗时的限制），状态变化时更新横幅，就绪后自动停止。
export function sidecarStateOf(lv) {
  if (!lv) return "down";
  if (lv.ready) return "ready";
  if (lv.available) return "warming";
  if (lv.starting) return "starting";
  if (lv.spawnError) return "error";
  return "down";
}

export function sidecarBanner(meta) {
  if (!meta || meta.provider !== "local") return null;
  const lv = meta.localVoice || {};
  const st = sidecarStateOf(lv);
  if (st === "ready") {
    return { state: st, tone: "ok", message: "本地语音已就绪：按住说话，松开即答。" };
  }
  if (st === "warming") {
    return { state: st, tone: "", message: "本地语音引擎预热中：正在加载 Qwen3-ASR 与 TTS 模型（首次启动约 1–2 分钟）… 就绪后会自动启用语音对话。" };
  }
  if (st === "starting") {
    return { state: st, tone: "", message: "正在启动本地语音服务（Qwen3-ASR + TTS，首次启动约 1–2 分钟）… 就绪后会自动启用语音对话。" };
  }
  if (st === "error") {
    return { state: st, tone: "error", message: `本地语音 sidecar 未能自动启动${lv.spawnError ? "（" + lv.spawnError + "）" : ""}。请运行 voice\\start_voice.cmd 后刷新页面，或直接重启 LingoPal。` };
  }
  return { state: st, tone: "", message: "本地语音 sidecar 尚未就绪：正在尝试自动启动，就绪后会自动启用 Qwen3-ASR + 本地 TTS；期间将回退为文字模式（浏览器朗读）。" };
}

let sidecarPollTimer = null;
let sidecarPollBusy = false;
let lastSidecarState = "";
export function stopSidecarPolling() {
  if (sidecarPollTimer) { clearInterval(sidecarPollTimer); sidecarPollTimer = null; }
  sidecarPollBusy = false;
}
export function startSidecarPolling() {
  stopSidecarPolling();
  lastSidecarState = sidecarStateOf(state.meta?.localVoice);
  const tick = async () => {
    if (sidecarPollBusy) return;
    sidecarPollBusy = true;
    try {
      const res = await fetch("/api/meta");
      if (res.ok) {
        const meta = await res.json();
        state.meta = meta;
        state.voiceProfiles = meta.voiceProfiles || [];
        updateUsagePill(meta.today.minutes, meta.today.costUsd, !!meta.today.budgetExceeded);
        renderProviderInfo();
        const st = sidecarStateOf(meta.localVoice);
        if (st !== lastSidecarState) {
          lastSidecarState = st;
          const b = sidecarBanner(meta);
          if (b) showBanner(b.message, b.tone, true);
        }
        if (st === "ready") {
          stopSidecarPolling();
          try { await refreshVoiceProfiles(); } catch { /* ignore */ }
          renderSetup();
        }
      }
    } catch { /* 临时失败（模型预热时 sidecar 可能短暂卡顿）继续轮询 */ }
    finally { sidecarPollBusy = false; }
  };
  sidecarPollTimer = setInterval(tick, 3000);
  void tick();
}
