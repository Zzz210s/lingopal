// LingoPal · 浏览器朗读 / 本地 TTS / 语音库（ES module）
import { state, $, esc, showToast, fillSelect, persistSettingsDebounced } from "./core.js";
import { refreshMic } from "./audio.js";

/* ============================ 文本模型语音模式（浏览器朗读） ============================ */
const TTS_LANG_FALLBACK = { en: "en-US", es: "es-ES", fr: "fr-FR", ja: "ja-JP" };
export function ttsLang() {
  const lang = state.settings?.targetLang || "es";
  return state.settings?.variant || TTS_LANG_FALLBACK[lang] || lang;
}
export function loadTtsVoices() {
  if (!("speechSynthesis" in window)) return;
  try { state.ttsVoices = window.speechSynthesis.getVoices() || []; } catch { state.ttsVoices = []; }
}
export function pickTtsVoice() {
  const lang = ttsLang().toLowerCase();
  const vs = state.ttsVoices.length ? state.ttsVoices : (window.speechSynthesis?.getVoices?.() || []);
  const exact = vs.find((v) => (v.lang || "").toLowerCase() === lang);
  if (exact) return exact;
  const base = lang.slice(0, 2);
  const same = vs.filter((v) => (v.lang || "").toLowerCase().startsWith(base));
  const natural = same.find((v) => /natural|online|neural/i.test(v.name || ""));
  return natural || same[0] || null;
}
export function stopTts() {
  state.speakSeq += 1;
  if ("speechSynthesis" in window) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
  if (state.assistantPlaying) { state.assistantPlaying = false; refreshMic(); }
}
export function speakText(text) {
  const t = String(text || "").trim();
  if (!t || !("speechSynthesis" in window)) return;
  stopTts();
  const seq = ++state.speakSeq;
  const u = new SpeechSynthesisUtterance(t);
  u.lang = ttsLang();
  const v = pickTtsVoice();
  if (v) u.voice = v;
  u.rate = Math.min(1.5, Math.max(0.5, Number(state.settings?.speed || 1) * 0.95));
  u.onstart = () => { if (seq === state.speakSeq) { state.assistantPlaying = true; refreshMic(); } };
  const finish = () => { if (seq === state.speakSeq) { state.assistantPlaying = false; refreshMic(); } };
  u.onend = finish;
  u.onerror = finish;
  try { window.speechSynthesis.speak(u); } catch { finish(); }
}

/* ============================ 本地 TTS（sidecar）/ 音色库 ============================ */
export function localVoiceMeta() { return state.meta?.localVoice || null; }
export function speakBtnHtml(text) {
  const t = String(text || "").trim();
  if (!t) return "";
  return `<button class="speak-btn" type="button" data-speak="${esc(t)}" title="朗读">🔊</button>`;
}
export function stopServerTts() {
  const p = state.ttsPlayer;
  if (!p) return;
  for (const s of p.sources) { s.onended = null; try { s.stop(); } catch { /* ignore */ } }
  p.sources.clear();
  p.playing = false;
  if (p.timer) { clearTimeout(p.timer); p.timer = null; }
  p.abort = p.abort || null;
  if (state.ttsAbort) {
    try { state.ttsAbort.abort(); } catch { /* ignore */ }
    state.ttsAbort = null;
  }
}
export async function speakViaServer(text, opts = {}) {
  const t = String(text || "").trim().slice(0, 800);
  if (!t) return;
  const lv = localVoiceMeta();
  if (!lv || state.meta?.provider === "mock") { speakText(t); return; }
  const s = state.settings || {};
  const engine = opts.engine || s.ttsEngine || lv.ttsEngine || "kokoro";
  const payload = {
    text: t,
    engine,
    voice: opts.voice ?? s.ttsVoice ?? lv.ttsVoice ?? "",
    lang: opts.lang || ttsLang(),
    speed: opts.speed || Number(s.speed || 1),
    voiceProfileId: engine === "xtts" ? s.voiceProfileId || "" : "",
  };
  const ctrl = new AbortController();
  state.ttsAbort = ctrl;
  try {
    stopServerTts();
    if ("speechSynthesis" in window) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    const ab = await res.arrayBuffer();
    if (!ab.byteLength) throw new Error("空音频");
    if (ctrl.signal.aborted || state.ttsAbort !== ctrl) return;
    let p = state.ttsPlayer;
    if (!p) { p = state.ttsPlayer = { ctx: null, sources: new Set(), playing: false }; }
    if (!p.ctx || p.ctx.state === "closed") p.ctx = new AudioContext({ sampleRate: 24000 });
    const ctx = p.ctx;
    await ctx.resume().catch(() => {});
    const i16 = new Int16Array(ab, 0, Math.floor(ab.byteLength / 2));
    const buf = ctx.createBuffer(1, i16.length, 24000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    p.sources.add(src);
    p.playing = true;
    src.onended = () => { p.sources.delete(src); if (p.sources.size === 0) p.playing = false; };
    src.start();
  } catch (e) {
    if (ctrl.signal.aborted || state.ttsAbort !== ctrl) return;
    showToast("朗读失败：" + (e?.message || e));
    try { speakText(t); } catch { /* ignore */ }
  } finally {
    if (state.ttsAbort === ctrl) state.ttsAbort = null;
  }
}
export function renderVoiceControls() {
  const m = state.meta;
  const s = state.settings;
  if (!m || !s) return;
  const lv = localVoiceMeta();
  const engineSel = $("selTtsEngine");
  if (engineSel) {
    const curEngine = s.ttsEngine || lv?.ttsEngine || "kokoro";
    if (engineSel.value !== curEngine) engineSel.value = curEngine;
  }
  const engine = engineSel ? engineSel.value : "kokoro";
  const voices = lv?.voices || {};
  const curLang = (s.variant || ttsLang() || "es-ES").slice(0, 2);
  let items = [];
  if (engine === "xtts") {
    items = (state.voiceProfiles || []).map((p) => ({
      value: p.id,
      label: `${p.name}（${p.kind === "trained" ? "训练" : "克隆"} · ${p.status}）`,
    }));
    if (!items.length) items = [{ value: "", label: "（尚未创建音色 · 点“音色库”上传参考音频）" }];
  } else if (engine === "edge") {
    const list = voices.edge?.[curLang] || voices.edge?.en || [];
    items = list.map((id) => ({ value: id, label: id }));
  } else {
    const list = voices.kokoro?.[curLang] || voices.kokoro?.en || [];
    items = list.map((id) => ({ value: id, label: id }));
  }
  const sel = $("selTtsVoice");
  if (sel) {
    const cur = engine === "xtts" ? s.voiceProfileId || "" : s.ttsVoice || "";
    fillSelect(sel, items, cur);
    sel.disabled = !items.length;
  }
  const models = lv?.llmModels || [];
  const defaultModel = lv?.llmModelDefault || m.coachModel || "";
  const mitems = models.length
    ? models.map((id) => ({ value: id, label: id }))
    : [{ value: defaultModel, label: defaultModel || "默认" }];
  if (s.llmModel && !mitems.some((x) => x.value === s.llmModel)) mitems.unshift({ value: s.llmModel, label: s.llmModel });
  const msel = $("selLlmModel");
  if (msel) fillSelect(msel, mitems, s.llmModel || defaultModel || "");
  const fv = $("fieldVoiceOpenai");
  if (fv) fv.style.display = m.provider === "openai" ? "" : "none";
  const hint = $("ttsHint");
  if (hint) {
    if (m.provider === "local") {
      hint.textContent = lv?.available
        ? `本地语音就绪：Qwen3-ASR 识别 + ${engine} 合成；对话模型来自 OpenCode Go（${s.llmModel || defaultModel}）。`
        : "本地语音 sidecar 未启动（运行 voice\\start_voice.cmd）。未启动时将自动回退为文字模式（浏览器朗读）。";
    } else if (m.provider === "text") {
      hint.textContent = "文字模型语音模式：浏览器语音识别 + 浏览器朗读。运行 voice\\start_voice.cmd 后可升级为本地 ASR + TTS。";
    } else if (m.provider === "openai") {
      hint.textContent = "OpenAI Realtime 语音模式：上方 OpenAI 音色生效；本地 TTS 设置用于朗读与回退。";
    } else {
      hint.textContent = "模拟模式：请配置 OPENAI_API_KEY 或运行 voice\\start_voice.cmd 后使用本地语音。";
    }
  }
}
export async function refreshVoiceProfiles() {
  try {
    const res = await fetch("/api/voice-profiles");
    if (res.ok) {
      const data = await res.json();
      state.voiceProfiles = data.profiles || [];
    }
  } catch { /* ignore */ }
}
export function renderVoicesDialog() {
  const list = $("voicesList");
  if (!list) return;
  const ps = state.voiceProfiles || [];
  if (!ps.length) {
    list.innerHTML = '<p class="empty">还没有自定义音色。上传一段参考音频即可零样本克隆；或登记语料目录进行 XTTS 微调训练。</p>';
    return;
  }
  list.innerHTML = ps
    .map((p) => {
      const kind = p.kind === "trained" ? "语料训练" : "零样本克隆";
      const st = p.status === "training" || p.status === "queued" ? `<span class="tag">训练中…</span>` : p.status === "failed" ? `<span class="tag">失败</span>` : `<span class="tag">${esc(p.status)}</span>`;
      const err = p.error ? `<div class="meta">${esc(p.error)}</div>` : "";
      const corpus = p.corpus_dir ? `<div class="meta">语料：${esc(p.corpus_dir)}</div>` : "";
      const actions = [];
      if (p.kind === "trained" && p.status !== "training" && p.status !== "queued") actions.push(`<button class="ghost" data-vp-train="${esc(p.id)}" type="button">${p.status === "ready" ? "重新训练" : "开始训练"}</button>`);
      if (p.status === "ready") actions.push(`<button class="ghost" data-vp-use="${esc(p.id)}" type="button">使用此音色</button>`);
      actions.push(`<button class="ghost" data-vp-del="${esc(p.id)}" type="button">删除</button>`);
      return `<div class="voice-row"><div><b>${esc(p.name)}</b> <span class="meta">${kind} · ${esc(p.id)}</span> ${st}${corpus}${err}</div><div class="row" style="gap:8px">${actions.join("")}</div></div>`;
    })
    .join("");
}
export async function openVoices() {
  const dlg = $("dlgVoices");
  if (!dlg.open) dlg.showModal();
  await refreshVoiceProfiles();
  renderVoicesDialog();
  if (state.voicePollTimer) clearInterval(state.voicePollTimer);
  state.voicePollTimer = setInterval(async () => {
    if (!dlg.open) { clearInterval(state.voicePollTimer); state.voicePollTimer = null; return; }
    await refreshVoiceProfiles();
    renderVoicesDialog();
    if ((state.voiceProfiles || []).every((p) => p.status !== "training" && p.status !== "queued")) {
      clearInterval(state.voicePollTimer);
      state.voicePollTimer = null;
    }
  }, 2500);
}
export function readFileB64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result || "");
      resolve(s.includes(",") ? s.slice(s.indexOf(",") + 1) : s);
    };
    r.onerror = () => reject(r.error || new Error("读取文件失败"));
    r.readAsDataURL(file);
  });
}
export async function uploadCloneVoice(file) {
  if (!file) return;
  const name = ($("voiceName").value || "").trim() || file.name.replace(/\.[^.]+$/, "").slice(0, 30) || "我的音色";
  if (file.size > 50_000_000) { showToast("参考音频过大（最大 50MB）"); return; }
  try {
    showToast("正在上传参考音频…");
    const b64 = await readFileB64(file);
    const ext = (file.name.split(".").pop() || "wav").toLowerCase();
    const res = await fetch("/api/voice-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, kind: "clone", audio_b64: b64, ext }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    state.settings.voiceProfileId = data.profile.id;
    state.settings.ttsEngine = "xtts";
    $("selTtsEngine").value = "xtts";
    persistSettingsDebounced();
    await refreshVoiceProfiles();
    renderVoicesDialog();
    renderVoiceControls();
    showToast("音色已创建并选中：" + data.profile.name);
  } catch (e) {
    showToast("上传失败：" + (e?.message || e));
  }
}
export async function addTrainedVoice() {
  const corpus = ($("voiceCorpus").value || "").trim();
  if (!corpus) { showToast("请填写语料目录（本机绝对路径）"); return; }
  const name = ($("voiceName").value || "").trim() || "训练音色";
  try {
    const res = await fetch("/api/voice-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, kind: "trained", corpus_dir: corpus }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    await refreshVoiceProfiles();
    renderVoicesDialog();
    showToast("已登记语料训练，点击“开始训练”启动微调");
  } catch (e) {
    showToast("登记失败：" + (e?.message || e));
  }
}
export async function trainVoiceProfile(id) {
  try {
    showToast("正在启动 XTTS 语料训练…");
    const res = await fetch(`/api/voice-profiles/${encodeURIComponent(id)}/train`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ epochs: 4 }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    await refreshVoiceProfiles();
    renderVoicesDialog();
    openVoices();
    showToast("训练任务已启动（可能需要数十分钟，取决于语料量）");
  } catch (e) {
    showToast("训练启动失败：" + (e?.message || e));
  }
}
