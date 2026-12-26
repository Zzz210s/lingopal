// LingoPal · AI 口语陪练 前端（零构建原生 ES module）
const $ = (id) => document.getElementById(id);

const state = {
  meta: null,
  settings: null,
  ws: null,
  session: null,
  provider: "mock",
  mock: false,
  starting: false,
  ended: false,
  stopping: false,
  pendingEndReason: null,
  endTimer: null,
  wsOpen: false,
  startedAt: 0,
  limitSec: 900,
  timerId: null,
  costUsd: 0,
  audio: null,
  audioReady: false,
  textVoice: false,
  recog: null,
  recogActive: false,
  recogInterim: "",
  recogError: null,
  ttsVoices: [],
  speakSeq: 0,
  micReady: false,
  audioError: null,
  micMuted: false,
  assistantPlaying: false,
  userSpeaking: false,
  bargeChunks: 0,
  bargeGuardAt: 0,
  drafts: [],
  draftSeq: 0,
  turnCount: 0,
  turnTexts: new Map(),
  currentAudioItemId: null,
  saveTimer: null,
  assessment: null,
  assessmentSystem: "",
  assessmentNote: null,
  docCoverage: null,
  focus: [],
  docsPollTimer: null,
  ttsPlayer: null,
  ttsAbort: null,
  startSeq: 0,
  liveDraftResponse: null,
  voiceProfiles: [],
  voicePollTimer: null,
};

const transcriptEl = $("transcript");
const coachListEl = $("coachList");
const liveCaptionEl = $("liveCaption");

/* ============================ 小工具 ============================ */
function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
function flagOf(lang) { return lang === "es" ? "ES" : "EN"; }
function langName(code) {
  const l = state.meta?.langs?.find((x) => x.code === code);
  return l ? (code === "es" ? "Español" : "English") : code;
}
function variantLabel(lang, code) {
  const l = state.meta?.langs?.find((x) => x.code === lang);
  return l?.variants?.find((v) => v.code === code)?.label || code;
}
function systemInfo(id) { return state.meta?.systems?.find((s) => s.id === id); }
function systemShort(id) { return systemInfo(id)?.name || id || ""; }
function systemLabel(sys) {
  if (!sys) return "";
  if (!sys.nameZh) return sys.name || "";
  return sys.nameZh.includes(sys.name || "") ? sys.nameZh : `${sys.nameZh}（${sys.name}）`;
}
function profileOf(code) { return state.meta?.levelProfiles?.[code]; }
function profileLabel(code) { return profileOf(code)?.labelZh || code; }
function scenarioLabel(id) {
  return state.meta?.scenarios?.find((s) => s.id === id)?.labelZh || id;
}
function modeLabel(m) { return m === "scaffold" ? "支架" : "沉浸"; }
function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
function fmtDate(iso) {
  try {
    return new Date(iso).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch { return iso; }
}
function showToast(text, ms = 2200) {
  const t = $("toast");
  t.textContent = text;
  t.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => t.classList.add("hidden"), ms);
}
function showBanner(text, kind = "", sticky = false) {
  const b = $("banner");
  if (!text) { b.classList.add("hidden"); return; }
  b.textContent = text;
  b.className = `banner ${kind || ""}`;
  clearTimeout(showBanner._t);
  if (!sticky && kind !== "error") showBanner._t = setTimeout(() => b.classList.add("hidden"), 7000);
}
function hideBanner() { $("banner").classList.add("hidden"); }
function showView(name) {
  $("viewSetup").classList.toggle("hidden", name !== "setup");
  $("viewSession").classList.toggle("hidden", name !== "session");
  $("btnSetup").classList.toggle("hidden", name !== "session");
}
function fillSelect(sel, items, value) {
  sel.innerHTML = items.map((it) => `<option value="${esc(it.value)}">${esc(it.label)}</option>`).join("");
  if (value !== undefined && items.some((i) => String(i.value) === String(value))) sel.value = String(value);
}

/* ============================ 音频：base64 / PCM ============================ */
function i16ToB64(i16) {
  const bytes = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}
function b64ToI16(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
}

function ensurePlaybackCtx() {
  if (state.audio) return state.audio;
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC({ sampleRate: 24000, latencyHint: "interactive" });
  state.audio = {
    ctx, stream: null, src: null, node: null, sink: null,
    sources: new Set(),
    chunks: [],
    respId: null,
    nextTime: 0,
    playing: false,
    pending: [],
    pendingTimer: null,
  };
  state.audioReady = true;
  ctx.resume().catch(() => {});
  return state.audio;
}

async function attachMic() {
  const a = ensurePlaybackCtx();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("浏览器不支持麦克风采集");
  if (!a.ctx.audioWorklet) throw new Error("浏览器不支持 AudioWorklet");
  await a.ctx.audioWorklet.addModule("/pcm-worklet.js");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const src = a.ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(a.ctx, "pcm-capture");
  const sink = a.ctx.createGain();
  sink.gain.value = 0;
  src.connect(node);
  node.connect(sink);
  sink.connect(a.ctx.destination);
  node.port.onmessage = (ev) => onMicBuffer(ev.data);
  a.stream = stream;
  a.src = src;
  a.node = node;
  a.sink = sink;
  await a.ctx.resume().catch(() => {});
  state.micReady = true;
  state.audioError = null;
  refreshMic();
}

/** 播放上下文与麦克风采集解耦：没有麦克风权限也能听 AI 回复（可打字）。 */
async function setupAudio() {
  ensurePlaybackCtx();
  try {
    await attachMic();
  } catch (err) {
    state.micReady = false;
    state.audioError = err?.message || String(err) || "麦克风不可用";
    refreshMic();
    throw err;
  }
}

function teardownAudio() {
  const a = state.audio;
  state.audio = null;
  state.audioReady = false;
  state.micReady = false;
  state.micMuted = false;
  state.assistantPlaying = false;
  state.bargeChunks = 0;
  if (!a) { refreshMic(); return; }
  try {
    if (a.pendingTimer) clearTimeout(a.pendingTimer);
    a.pending = [];
    a.chunks = [];
    if (a.node) { try { a.node.port.onmessage = null; } catch { /* ignore */ } }
    for (const s of a.sources) { try { s.onended = null; s.stop(); } catch { /* ignore */ } }
    a.sources.clear();
    a.node?.disconnect();
    a.src?.disconnect();
    a.sink?.disconnect();
    for (const tr of a.stream?.getTracks?.() || []) tr.stop();
    a.ctx?.close?.();
  } catch { /* ignore */ }
  refreshMic();
}

/* ============================ 文本模型语音模式（浏览器朗读 + 语音识别） ============================ */
function ttsLang() {
  const lang = state.settings?.targetLang || "es";
  return state.settings?.variant || (lang === "es" ? "es-ES" : "en-US");
}
function loadTtsVoices() {
  if (!("speechSynthesis" in window)) return;
  try { state.ttsVoices = window.speechSynthesis.getVoices() || []; } catch { state.ttsVoices = []; }
}
function pickTtsVoice() {
  const lang = ttsLang().toLowerCase();
  const vs = state.ttsVoices.length ? state.ttsVoices : (window.speechSynthesis?.getVoices?.() || []);
  const exact = vs.find((v) => (v.lang || "").toLowerCase() === lang);
  if (exact) return exact;
  const base = lang.slice(0, 2);
  const same = vs.filter((v) => (v.lang || "").toLowerCase().startsWith(base));
  const natural = same.find((v) => /natural|online|neural/i.test(v.name || ""));
  return natural || same[0] || null;
}
function stopTts() {
  state.speakSeq += 1;
  if ("speechSynthesis" in window) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
  if (state.assistantPlaying) { state.assistantPlaying = false; refreshMic(); }
}
function speakText(text) {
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
function localVoiceMeta() { return state.meta?.localVoice || null; }
function speakBtnHtml(text) {
  const t = String(text || "").trim();
  if (!t) return "";
  return `<button class="speak-btn" type="button" data-speak="${esc(t)}" title="朗读">🔊</button>`;
}
function stopServerTts() {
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
async function speakViaServer(text, opts = {}) {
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
function renderVoiceControls() {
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
  const curLang = (s.variant || "es-ES").slice(0, 2);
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
  const mitems = models.length
    ? models.map((id) => ({ value: id, label: id }))
    : [{ value: m.coachModel || "", label: m.coachModel || "默认" }];
  if (s.llmModel && !mitems.some((x) => x.value === s.llmModel)) mitems.unshift({ value: s.llmModel, label: s.llmModel });
  const msel = $("selLlmModel");
  if (msel) fillSelect(msel, mitems, s.llmModel || m.coachModel || "");
  const fv = $("fieldVoiceOpenai");
  if (fv) fv.style.display = m.provider === "openai" ? "" : "none";
  const hint = $("ttsHint");
  if (hint) {
    if (m.provider === "local") {
      hint.textContent = lv?.available
        ? `本地语音就绪：Qwen3-ASR 识别 + ${engine} 合成；对话模型来自 OpenCode Go（${m.coachModel}）。`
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
async function refreshVoiceProfiles() {
  try {
    const res = await fetch("/api/voice-profiles");
    if (res.ok) {
      const data = await res.json();
      state.voiceProfiles = data.profiles || [];
    }
  } catch { /* ignore */ }
}
function renderVoicesDialog() {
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
async function openVoices() {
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
function readFileB64(file) {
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
async function uploadCloneVoice(file) {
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
async function addTrainedVoice() {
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
async function trainVoiceProfile(id) {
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
function srSupported() {
  return typeof window !== "undefined" && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}
function stopRecog() {
  state.recogActive = false;
  state.recogInterim = "";
  state.userSpeaking = false;
  const r = state.recog;
  state.recog = null;
  if (r) { try { r.onresult = r.onend = r.onerror = null; r.stop(); } catch { /* ignore */ } }
  updateLiveCaption("");
  refreshMic();
}
function startRecog() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { state.recogError = "此浏览器不支持语音识别（请用 Chrome / Edge，或直接打字）"; refreshMic(); return; }
  stopRecog();
  const r = new SR();
  r.lang = ttsLang();
  r.continuous = true;
  r.interimResults = true;
  r.maxAlternatives = 1;
  state.recog = r;
  state.recogActive = true;
  state.recogError = null;
  r.onresult = (ev) => {
    let interim = "";
    let finalText = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const res = ev.results[i];
      const txt = res[0]?.transcript || "";
      if (res.isFinal) finalText += txt; else interim += txt;
    }
    state.recogInterim = interim;
    if (interim.trim()) {
      state.userSpeaking = true;
      updateLiveCaption("你说：" + interim.trim());
      // 用户开口 → 立即打断 AI 朗读并通知后端取消当前生成
      if (state.assistantPlaying) {
        stopTts();
        if (state.ws?.readyState === 1) state.ws.send(JSON.stringify({ type: "interrupt" }));
        const d = state.drafts.find((x) => x.responseId && !x.done);
        if (d) d.interrupted = true;
      }
      refreshMic();
    }
    if (finalText.trim()) {
      state.userSpeaking = false;
      state.recogInterim = "";
      updateLiveCaption("");
      sendSpokenText(finalText.trim());
    }
  };
  r.onerror = (ev) => {
    const err = ev?.error || "unknown";
    if (err === "no-speech" || err === "aborted") return;
    if (err === "not-allowed" || err === "service-not-allowed") {
      state.recogError = "麦克风权限被拒绝：请在浏览器地址栏允许麦克风";
      state.recogActive = false;
    } else if (err === "network") {
      state.recogError = "浏览器语音识别服务不可用（网络受限）：请改用输入框打字，AI 回复仍会朗读";
      state.recogActive = false;
    } else {
      state.recogError = `语音识别出错（${err}），可改用输入框打字`;
    }
    refreshMic();
  };
  r.onend = () => {
    if (state.recogActive && !state.ended && state.recog === r) {
      try { r.start(); } catch { /* ignore */ }
    } else {
      refreshMic();
    }
  };
  try { r.start(); } catch { /* ignore */ }
  refreshMic();
}
function setupTextVoice() {
  state.textVoice = true;
  state.micReady = true;
  state.audioError = null;
  loadTtsVoices();
  if ("speechSynthesis" in window) {
    try { window.speechSynthesis.onvoiceschanged = () => loadTtsVoices(); } catch { /* ignore */ }
  }
  if (!srSupported()) state.recogError = "此浏览器不支持语音识别（请用 Chrome / Edge，或直接打字）";
  refreshMic();
}
function teardownTextVoice() {
  state.textVoice = false;
  stopTts();
  stopRecog();
  state.micReady = false;
  state.recogError = null;
}
function sendSpokenText(text) {
  const t = String(text || "").trim();
  if (!t) return;
  if (state.ended || state.stopping) return;
  if (!state.ws || state.ws.readyState !== 1) return;
  const d = newDraft({ typed: true, userItemId: `speech-${Date.now()}`, userText: t, done: false });
  appendUserBubble(d, t);
  state.ws.send(JSON.stringify({ type: "user_text", text: t.slice(0, 500) }));
}

function onMicBuffer(ab) {
  if (state.ended || state.stopping || !state.session) return;
  const i16 = new Int16Array(ab);
  let sum = 0;
  for (let i = 0; i < i16.length; i++) { const v = i16[i] / 32768; sum += v * v; }
  const rms = Math.sqrt(sum / i16.length);
  updateMicLevel(rms);
  if (state.ws && state.ws.readyState === 1 && !state.micMuted) {
    state.ws.send(JSON.stringify({ type: "audio", b64: i16ToB64(i16) }));
  }
  // 本地打断兜底：AI 还在播报时，检测到持续人声 → 主动取消并截断
  if (!state.micMuted && rms > 0.055 && (state.audio?.playing || (state.assistantPlaying && state.textVoice))) {
    state.bargeChunks += 1;
    if (state.bargeChunks >= 9 && Date.now() - state.bargeGuardAt > 600) triggerLocalInterrupt();
  } else {
    state.bargeChunks = 0;
  }
}

function updateMicLevel(rms) {
  const lvl = Math.min(1, rms * 6);
  $("btnMic").style.setProperty("--level", lvl.toFixed(3));
}

function playPcm(b64, rid) {
  const a = state.audio;
  if (!a) return;
  if (a.ctx.state !== "running") {
    a.pending.push([b64, rid]);
    a.ctx.resume().catch(() => {});
    if (!a.pendingTimer) {
      const tryFlush = () => {
        a.pendingTimer = null;
        if (a.ctx.state === "running" && a.pending.length) {
          const p = a.pending;
          a.pending = [];
          for (const [b, r] of p) playPcm(b, r);
        } else if (a.pending.length) {
          a.pendingTimer = setTimeout(tryFlush, 120);
        }
      };
      a.pendingTimer = setTimeout(tryFlush, 120);
    }
    return;
  }
  const i16 = b64ToI16(b64);
  if (!i16.length) return;
  if (rid && rid !== a.respId) { a.respId = rid; a.chunks = []; }
  const buf = a.ctx.createBuffer(1, i16.length, 24000);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
  const src = a.ctx.createBufferSource();
  src.buffer = buf;
  src.connect(a.ctx.destination);
  const now = a.ctx.currentTime;
  const at = Math.max(now + 0.02, a.nextTime || 0);
  a.playing = true;
  src.start(at);
  const dur = buf.duration;
  a.nextTime = at + dur;
  a.chunks.push({ start: at, end: at + dur });
  a.sources.add(src);
  src.onended = () => {
    a.sources.delete(src);
    if (a.sources.size === 0 && a.playing) {
      a.playing = false;
      a.nextTime = 0;
      state.assistantPlaying = false;
      refreshMic();
    }
  };
  state.assistantPlaying = true;
  refreshMic();
}

/** 停止所有已排程的播报，返回已播放的毫秒数（用于 conversation.item.truncate） */
function flushPlayback() {
  const a = state.audio;
  let playedMs = 0;
  if (a && a.playing) {
    const T = a.ctx.currentTime;
    for (const c of a.chunks) {
      const s = Math.max(0, Math.min(T, c.end) - c.start);
      if (s > 0) playedMs += s * 1000;
    }
    for (const s of a.sources) {
      s.onended = null;
      try { s.stop(); } catch { /* ignore */ }
    }
    a.sources.clear();
    a.chunks = [];
    a.playing = false;
    a.nextTime = 0;
  }
  state.assistantPlaying = false;
  refreshMic();
  return playedMs;
}

function sendInterrupt(itemId, playedMs) {
  if (state.ws?.readyState !== 1) return;
  const payload = { type: "interrupt" };
  if (itemId && playedMs > 0) payload.itemId = itemId;
  if (playedMs > 0) payload.audioEndMs = Math.max(1, Math.round(playedMs));
  state.ws.send(JSON.stringify(payload));
}

function triggerLocalInterrupt() {
  state.bargeGuardAt = Date.now();
  state.bargeChunks = 0;
  const a = state.audio;
  if (!a || !a.playing) return;
  const playedMs = flushPlayback();
  const itemId = state.currentAudioItemId || state.drafts.find((d) => d.assistantItemId)?.assistantItemId || undefined;
  sendInterrupt(itemId, playedMs);
  const d = state.drafts.find((x) => x.responseId && !x.done);
  if (d) d.interrupted = true;
}

/* ============================ 麦克风 / 状态 ============================ */
function refreshMic() {
  const btn = $("btnMic");
  const hint = $("micHint");
  btn.classList.toggle("muted", !!state.micMuted);
  btn.classList.toggle("speaking", !!state.assistantPlaying);
  btn.classList.toggle("listening", !!state.userSpeaking || (state.textVoice && state.recogActive));
  if (state.textVoice) {
    btn.disabled = !srSupported();
    if (!srSupported()) { hint.textContent = state.recogError || "此浏览器不支持语音识别 · 请用输入框打字（AI 回复会朗读）"; return; }
    if (state.recogError) { hint.textContent = state.recogError; return; }
    if (!state.recogActive) { hint.textContent = "点一下开启语音识别（AI 回复会自动朗读）"; return; }
    if (state.userSpeaking) hint.textContent = "正在听你说…";
    else if (state.assistantPlaying) hint.textContent = "AI 在说 · 直接开口可打断";
    else hint.textContent = "正在听你说…（点一下关闭）";
    return;
  }
  btn.disabled = !state.micReady || state.mock;
  if (state.mock) { hint.textContent = "模拟模式 · 请用输入框打字"; return; }
  if (!state.micReady) { hint.textContent = state.audioError ? "麦克风不可用（可打字）" : "正在准备麦克风…"; return; }
  if (state.micMuted) hint.textContent = "已静音 · 点击恢复";
  else if (state.userSpeaking) hint.textContent = "正在听你说…";
  else if (state.assistantPlaying) hint.textContent = "AI 在说 · 直接开口可打断";
  else hint.textContent = state.provider === "local" ? "点一下静音 · 直接开口说话（Qwen3-ASR 识别）" : "点一下静音 · 直接开口说话";
}

/* ============================ 草稿 / 气泡渲染 ============================ */
function newDraft(init = {}) {
  const d = {
    seq: ++state.draftSeq,
    userItemId: null,
    userText: "",
    userEl: null,
    userTextEl: null,
    responseId: null,
    assistantItemId: null,
    assistantText: "",
    assistantEl: null,
    assistantTextEl: null,
    done: false,
    saved: false,
    interrupted: false,
    typed: false,
    turnEl: null,
    ...init,
  };
  state.drafts.push(d);
  return d;
}
function findDraftByUserItem(itemId) {
  for (let i = state.drafts.length - 1; i >= 0; i--) if (state.drafts[i].userItemId === itemId) return state.drafts[i];
  return undefined;
}
function findDraftByResponse(rid) {
  for (let i = state.drafts.length - 1; i >= 0; i--) if (state.drafts[i].responseId === rid) return state.drafts[i];
  return undefined;
}
function clearEmptyHint() {
  transcriptEl.querySelector(".empty")?.remove();
}
function ensureTurnEl(d) {
  if (!d.turnEl) {
    clearEmptyHint();
    d.turnEl = document.createElement("div");
    d.turnEl.className = "turn";
    transcriptEl.appendChild(d.turnEl);
  }
  return d.turnEl;
}
function appendUserBubble(d, text) {
  ensureTurnEl(d);
  if (!d.userEl) {
    d.userEl = document.createElement("div");
    d.userEl.className = "bubble user partial";
    d.userEl.innerHTML = '<span class="who">你</span><span class="txt"></span>';
    d.turnEl.appendChild(d.userEl);
    d.userTextEl = d.userEl.querySelector(".txt");
  }
  d.userTextEl.textContent = text || "…";
  scrollTranscript();
}
function ensureAssistantBubble(d, text) {
  ensureTurnEl(d);
  if (!d.assistantEl) {
    d.assistantEl = document.createElement("div");
    d.assistantEl.className = "bubble assistant partial";
    d.assistantEl.innerHTML = '<span class="who">AI 陪练</span><span class="txt"></span>';
    d.turnEl.appendChild(d.assistantEl);
    d.assistantTextEl = d.assistantEl.querySelector(".txt");
  }
  d.assistantTextEl.textContent = text || "…";
  scrollTranscript();
}
function scrollTranscript() {
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}
function updateLiveCaption(text) {
  if (!text) { liveCaptionEl.classList.add("hidden"); liveCaptionEl.innerHTML = ""; return; }
  liveCaptionEl.classList.remove("hidden");
  liveCaptionEl.innerHTML = `<b>实时字幕</b> · ${esc(text)}`;
}

/* ============================ 教练卡片 ============================ */
const TYPE_LABEL = { grammar: "语法", vocab: "用词", word_order: "语序", pronunciation_hint: "读音" };
const SIGNAL_LABEL = { on: "符合所选水平", above: "略高于所选水平", below: "低于所选水平" };
function coachCardHtml(report, opts = {}) {
  const { youText, turnLabel, pending } = opts;
  const parts = [];
  if (turnLabel) {
    let right = pending ? "分析中…" : "教练";
    if (!pending && report?.level_signal && SIGNAL_LABEL[report.level_signal]) right += ` · ${SIGNAL_LABEL[report.level_signal]}`;
    parts.push(`<div class="head"><span>${esc(turnLabel)}</span><span>${esc(right)}</span></div>`);
  }
  if (youText) parts.push(`<div class="you">你说：${esc(youText)}</div>`);
  if (pending) { parts.push(`<div class="pending">教练正在批改这一轮…</div>`); return parts.join(""); }
  const corr = (report.corrections || []).slice(0, 2);
  if (corr.length === 0) {
    parts.push(`<div class="ok">✓ 这一轮表达清楚，没有需要纠正的地方。</div>`);
  } else {
    for (const c of corr) {
      parts.push(
        `<div class="corr"><div class="line"><span class="orig">${esc(c.original)}</span> → <span class="fix">${esc(c.corrected)}</span>${c.type ? `<span class="tag">${esc(TYPE_LABEL[c.type] || c.type)}</span>` : ""}${speakBtnHtml(c.corrected)}</div>${c.explanation_zh ? `<div class="zh">${esc(c.explanation_zh)}</div>` : ""}</div>`,
      );
    }
  }
  if (report.translation_zh) parts.push(`<div class="trans">中文意思：${esc(report.translation_zh)}</div>`);
  const vocab = (report.new_vocab || []).slice(0, 3);
  if (vocab.length) {
    parts.push(`<div class="vocab">${vocab.map((v) => `<span class="chip">${esc(v.term)}${v.pos ? " · " + esc(v.pos) : ""} · ${esc(v.meaning_zh)}${speakBtnHtml(v.term)}</span>`).join("")}</div>`);
  }
  if (report.next_hint_zh) parts.push(`<div class="hint-line">${esc(report.next_hint_zh)}</div>`);
  return parts.join("");
}
function coachCardEl(report, opts) {
  const el = document.createElement("article");
  el.className = "coach-card";
  el.innerHTML = coachCardHtml(report, opts);
  return el;
}

function onCoach(turnId, report) {
  coachListEl.querySelector(".empty")?.remove();
  const info = state.turnTexts.get(turnId);
  const el = coachCardEl(report, {
    turnLabel: info?.n ? `第 ${info.n} 轮反馈` : "反馈",
    youText: info?.userText,
  });
  el.dataset.turn = String(turnId ?? "");
  const pendingEl = coachListEl.querySelector(`.coach-card.pending[data-turn="${turnId}"]`);
  if (pendingEl) pendingEl.replaceWith(el);
  else coachListEl.prepend(el);
  while (coachListEl.querySelectorAll(".coach-card").length > 4) coachListEl.lastElementChild.remove();
}
function onCoachError(turnId, message) {
  const pendingEl = coachListEl.querySelector(`.coach-card.pending[data-turn="${turnId}"]`);
  const el = document.createElement("article");
  el.className = "coach-card";
  el.dataset.turn = String(turnId ?? "");
  el.innerHTML = `<div class="head"><span>教练</span></div><div class="pending">纠错暂不可用：${esc(message)}</div>`;
  if (pendingEl) pendingEl.replaceWith(el);
  else coachListEl.prepend(el);
}

/* ============================ 水平评估卡片 ============================ */
function confidenceLabel(c) {
  return c === "high" ? "高" : c === "low" ? "低" : "中";
}
function coverageHtml(c) {
  if (!c || !c.total) return `<div class="cov-block"><div class="cov-head"><b>文档知识点覆盖</b> 0 个知识点</div></div>`;
  const pct = Math.round(((c.mastered || 0) / c.total) * 100);
  return `<div class="cov-block"><div class="cov-head"><b>文档知识点覆盖</b> ${c.mastered}/${c.total} 已掌握（${pct}%）</div><div class="cov-bar"><span style="width:${pct}%"></span></div><div class="cov-sub">学习中 ${c.learning || 0} · 未接触 ${c.unseen || 0}</div></div>`;
}
function assessmentCardHtml(a, coverage) {
  if (!a) return "";
  const parts = [];
  const ov = a.overall || {};
  const pass = !!ov.pass;
  const sysId = a.system || state.assessmentSystem || "";
  const sys = systemInfo(sysId);
  const max = sys?.scaleMax ?? (sysId ? "" : "");
  parts.push(
    `<div class="assess-head"><div class="assess-score">${esc(String(ov.score ?? "—"))}${max ? `<small>/${esc(String(max))}</small>` : ""}</div>` +
      `<div class="assess-meta"><div class="assess-level">${esc(ov.label || "")}</div>` +
      `<div class="assess-sub">${esc(sys ? systemLabel(sys) : "")}${sys ? ` · 达标线 ${esc(String(sys.passThreshold))}` : ""}${a.estimated_level ? ` · 估计水平 ${esc(profileLabel(a.estimated_level))}` : ""}</div>` +
      `<div class="assess-badges"><span class="badge ${pass ? "pass" : "fail"}">${pass ? "达到所选水平" : "未达所选水平"}</span>` +
      `<span class="badge">可信度：${esc(confidenceLabel(a.confidence))}</span></div></div></div>`,
  );
  const crit = (a.criteria || []).map((c) => {
    const sc = c.score === null || c.score === undefined ? "—" : `${c.score}${max ? "/" + max : ""}`;
    const ev = Array.isArray(c.evidence) ? c.evidence.join(" / ") : (c.evidence || "");
    return `<div class="crit-row"><div class="crit-name">${esc(c.labelZh || c.key || "")}</div><div class="crit-score">${esc(String(sc))}</div>` +
      `<div class="crit-body">${ev ? `<div class="crit-ev">“${esc(ev)}”</div>` : ""}${c.comment_zh ? `<div class="crit-cm">${esc(c.comment_zh)}</div>` : ""}</div></div>`;
  }).join("");
  if (crit) parts.push(`<div class="crit-list">${crit}</div>`);
  if (a.tutor_compliance) {
    const tc = a.tutor_compliance;
    parts.push(`<div class="assess-line"><b>陪练表现</b> ${esc(String(tc.score ?? "—"))}/5 ${esc(tc.comment_zh || "")}${tc.violations?.length ? `<div class="crit-cm">偏离契约：${tc.violations.map((v) => esc(v)).join("；")}</div>` : ""}</div>`);
  }
  if (a.strengths_zh?.length) {
    parts.push(`<div class="assess-line"><b>优势</b> ${a.strengths_zh.map((s) => `<span class="chip good">${esc(s)}</span>`).join("")}</div>`);
  }
  if (a.next_steps_zh?.length) {
    parts.push(`<div class="assess-line"><b>下一步</b><ul>${a.next_steps_zh.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>`);
  }
  if (coverage) parts.push(coverageHtml(coverage));
  if (a.note_zh) parts.push(`<div class="assess-note">${esc(a.note_zh)}</div>`);
  return `<div class="assess-card">${parts.join("")}</div>`;
}

/* ============================ 文档 / 重点 ============================ */
function renderFocusBar() {
  const el = $("focusBar");
  const kps = state.focus || [];
  if (!kps.length) { el.classList.add("hidden"); el.innerHTML = ""; return; }
  el.classList.remove("hidden");
  el.innerHTML = `<b>本次重点</b>${kps.map((k) => `<span class="focus-chip ${k.status >= 3 ? "done" : ""}" title="${esc(k.meaning_zh || k.kind || "")}">${esc(k.term)}</span>`).join("")}`;
}
function updateDocCov() {
  const el = $("docCov");
  const c = state.docCoverage;
  if (!c || !c.total) { el.classList.add("hidden"); el.textContent = "文档覆盖 —"; return; }
  el.classList.remove("hidden");
  const pct = Math.round(((c.mastered || 0) / c.total) * 100);
  el.textContent = `文档覆盖 ${pct}% · ${c.mastered}/${c.total}`;
  el.title = `学习中 ${c.learning || 0} · 未接触 ${c.unseen || 0}`;
}
function docStatusLabel(d) {
  if (d.status === "ready") return `就绪 · ${d.kp_count} 个知识点`;
  if (d.status === "failed") return `抽取失败${d.error ? "：" + d.error : ""}`;
  if (d.status === "extracting") return `抽取中…（${d.progress_done}/${d.progress_total || "?"}）`;
  return "等待抽取…";
}
function renderDocsPicker() {
  const sel = $("selDoc");
  const hint = $("docHint");
  const docs = state.meta?.docs || [];
  const items = [{ value: "", label: "不使用文档（自由对话）" }];
  for (const d of docs) {
    let label = d.title;
    if (d.status === "ready") label += `（${d.kp_count} 个知识点）`;
    else if (d.status === "failed") label += "（抽取失败）";
    else label += "（处理中…）";
    items.push({ value: d.id, label });
  }
  fillSelect(sel, items, state.settings?.activeDocId || "");
  if (hint) {
    const cur = docs.find((d) => d.id === state.settings?.activeDocId);
    if (!docs.length) hint.textContent = "尚未上传文档。支持 PDF / DOCX / TXT / Markdown；上传后 AI 会抽取知识点并在对话中逐一巩固、结束时给出覆盖度。";
    else if (cur && cur.status === "ready") hint.textContent = `已选《${cur.title}》· ${cur.kp_count} 个知识点 · 已掌握 ${cur.coverage?.mastered || 0}/${cur.kp_count}。每轮最多带入 7 个未掌握知识点，AI 会自然融入对话。`;
    else if (cur && cur.status === "failed") hint.textContent = `《${cur.title}》抽取失败：${cur.error || "未知错误"}。可在“管理文档”中重试。`;
    else if (cur) hint.textContent = `《${cur.title}》知识点抽取中…完成后会自动变为可选。`;
    else hint.textContent = "未选择文档：将进行自由对话。可在上方选择或上传文档。";
  }
}

function startDocsPolling() {
  if (state.docsPollTimer) return;
  const tick = async () => {
    try {
      const res = await fetch("/api/docs");
      if (res.ok) {
        const data = await res.json();
        if (state.meta) state.meta.docs = data.docs || [];
        const busy = (data.docs || []).some((d) => d.status === "pending" || d.status === "extracting");
        renderDocsPicker();
        if ($("dlgDocs").open) renderDocsDialog();
        if (!busy) { clearInterval(state.docsPollTimer); state.docsPollTimer = null; refreshMeta({ quiet: true }); return; }
      }
    } catch { /* ignore */ }
  };
  state.docsPollTimer = setInterval(tick, 1200);
  tick();
}

async function setActiveDoc(id) {
  try {
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeDocId: id || "" }),
    });
    if (res.ok) {
      state.settings = await res.json();
      renderDocsPicker();
      if ($("dlgDocs").open) renderDocsDialog();
      showToast(id ? "已设为本次巩固文档" : "已取消文档选择");
    }
  } catch (e) { showToast("设置失败：" + (e?.message || e)); }
}

async function uploadDocFile(file) {
  if (!file) return;
  showToast(`正在上传 ${file.name}…`, 3000);
  try {
    const res = await fetch(`/api/docs?name=${encodeURIComponent(file.name)}&title=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream" },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    showToast(`已上传：${data.doc.title}（${data.chunk_count} 个分段），正在抽取知识点…`, 3500);
    await refreshMeta({ quiet: true });
    if (data.doc?.id) await setActiveDoc(data.doc.id);
    renderSetup();
    if ($("dlgDocs").open) renderDocsDialog();
    startDocsPolling();
  } catch (e) {
    showBanner("上传失败：" + (e?.message || e), "error", true);
  }
}

function renderDocsDialog() {
  const list = $("docsList");
  if (!list) return;
  const docs = state.meta?.docs || [];
  if (!docs.length) {
    list.innerHTML = '<p class="empty">还没有文档。点击右上角“上传文档”添加 PDF / DOCX / TXT / Markdown 文件。</p>';
    return;
  }
  const active = state.settings?.activeDocId || "";
  list.innerHTML = docs
    .map((d) => {
      const busy = d.status === "pending" || d.status === "extracting";
      const pct = d.progress_total ? Math.min(100, Math.round((d.progress_done / d.progress_total) * 100)) : 0;
      const isActive = d.id === active;
      const actions = [];
      if (d.status === "ready" && !isActive) actions.push(`<button class="ghost" data-act="use" data-id="${esc(d.id)}" type="button">设为巩固文档</button>`);
      if (isActive) actions.push(`<button class="ghost" data-act="unuse" data-id="${esc(d.id)}" type="button">取消选择</button>`);
      if (d.status === "failed") actions.push(`<button class="ghost" data-act="retry" data-id="${esc(d.id)}" type="button">重试抽取</button>`);
      actions.push(`<button class="ghost danger-text" data-act="del" data-id="${esc(d.id)}" type="button">删除</button>`);
      return `<div class="doc-row">
        <div class="doc-main">
          <div><b>${esc(d.title)}</b> <span class="tag">${esc(d.status === "ready" ? "就绪" : d.status === "failed" ? "失败" : "处理中")}</span></div>
          <div class="meta">${esc(docStatusLabel(d))} · ${Number(d.char_count || 0).toLocaleString()} 字 · 费用 ≈ $${Number(d.cost_usd || 0).toFixed(4)} · ${fmtDate(d.created_at)}</div>
          ${busy ? `<div class="cov-bar"><span style="width:${pct}%"></span></div>` : ""}
          ${d.status === "failed" && d.error ? `<div class="doc-err">${esc(d.error)}</div>` : ""}
        </div>
        <div class="doc-actions">${actions.join("")}</div>
      </div>`;
    })
    .join("");
  for (const b of list.querySelectorAll("button[data-act]")) {
    b.addEventListener("click", async () => {
      const id = b.dataset.id;
      const act = b.dataset.act;
      if (act === "use") return setActiveDoc(id);
      if (act === "unuse") return setActiveDoc("");
      if (act === "retry") {
        try {
          const res = await fetch(`/api/docs/${encodeURIComponent(id)}/retry`, { method: "POST" });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          showToast("已重新开始抽取");
          await refreshMeta({ quiet: true });
          renderDocsDialog();
          startDocsPolling();
        } catch (e) { showToast("重试失败：" + (e?.message || e)); }
        return;
      }
      if (act === "del") {
        if (!confirm("确定删除该文档及其知识点与掌握记录吗？（不可恢复）")) return;
        try {
          const res = await fetch(`/api/docs/${encodeURIComponent(id)}`, { method: "DELETE" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          showToast("已删除文档");
          await refreshMeta({ quiet: true });
          if (state.settings) state.settings.activeDocId = state.meta?.settings?.activeDocId || "";
          renderSetup();
          renderDocsDialog();
        } catch (e) { showToast("删除失败：" + (e?.message || e)); }
      }
    });
  }
}

async function openDocs() {
  const dlg = $("dlgDocs");
  if (!dlg.open) dlg.showModal();
  renderDocsDialog();
  try {
    const res = await fetch("/api/docs");
    if (res.ok) {
      const data = await res.json();
      if (state.meta) state.meta.docs = data.docs || [];
      renderDocsDialog();
      renderDocsPicker();
      if ((data.docs || []).some((d) => d.status === "pending" || d.status === "extracting")) startDocsPolling();
    }
  } catch { /* ignore */ }
}

/* ============================ 服务端消息 ============================ */
function handleServerMessage(msg) {
  if (state.ended || !state.session) return;
  switch (msg.type) {
    case "ready": return onReady(msg);
    case "notice": return showBanner(msg.message || "", "");
    case "focus": {
      state.focus = msg.kps || [];
      if (msg.coverage) state.docCoverage = msg.coverage;
      renderFocusBar();
      updateDocCov();
      return;
    }
    case "doc_progress": {
      state.docCoverage = msg.coverage || state.docCoverage;
      if (msg.focus) state.focus = msg.focus;
      renderFocusBar();
      updateDocCov();
      return;
    }
    case "assessment": {
      state.assessment = msg.data || null;
      state.assessmentSystem = msg.system || "";
      state.assessmentNote = null;
      if (msg.doc_coverage) state.docCoverage = msg.doc_coverage;
      return;
    }
    case "assessment_skipped": {
      state.assessment = null;
      state.assessmentNote = msg.reason || "本次未生成水平评估。";
      return;
    }
    case "assessment_error": {
      state.assessment = null;
      state.assessmentNote = `水平评估生成失败：${msg.message || "未知错误"}`;
      return;
    }
    case "session_ended": {
      state.stopping = false;
      if (state.textVoice) { stopTts(); stopRecog(); }
      if (msg.doc_coverage) state.docCoverage = msg.doc_coverage;
      if (!state.ended) finalizeEnd(state.pendingEndReason || msg.reason || "user");
      return;
    }
    case "speech_started": {
      state.userSpeaking = true;
      const playedMs = flushPlayback();
      const aid = playedMs > 0
        ? state.currentAudioItemId || state.drafts.find((x) => x.assistantItemId)?.assistantItemId
        : undefined;
      sendInterrupt(aid, playedMs);
      const d = findDraftByUserItem(msg.itemId) || newDraft({ userItemId: msg.itemId });
      appendUserBubble(d, "");
      updateLiveCaption("正在听你说…");
      state.bargeGuardAt = Date.now();
      refreshMic();
      return;
    }
    case "speech_stopped": {
      state.userSpeaking = false;
      refreshMic();
      return;
    }
    case "user_transcript_delta": {
      const d = findDraftByUserItem(msg.itemId);
      if (d) { d.userText = (d.userText || "") + msg.delta; appendUserBubble(d, d.userText); updateLiveCaption(d.userText); }
      return;
    }
    case "user_transcript": {
      const d = findDraftByUserItem(msg.itemId);
      if (d) { d.userText = msg.text; appendUserBubble(d, msg.text); updateLiveCaption(msg.text || ""); }
      return;
    }
    case "transcript_failed": {
      const d = findDraftByUserItem(msg.itemId);
      if (d) { d.userText = "（未能识别）"; appendUserBubble(d, d.userText); }
      updateLiveCaption("");
      return;
    }
    case "response_started": {
      let d = findDraftByResponse(msg.responseId);
      if (!d) {
        d = state.drafts.find((x) => !x.done && !x.responseId && (x.userItemId || x.typed)) || newDraft();
        d.responseId = msg.responseId;
      }
      state.userSpeaking = false;
      updateLiveCaption("");
      ensureAssistantBubble(d, "");
      state.liveDraftResponse = d;
      if (state.textVoice) stopTts();
      refreshMic();
      return;
    }
    case "audio.delta": {
      const d = findDraftByResponse(msg.responseId);
      if (d) d.assistantItemId = msg.itemId;
      state.currentAudioItemId = msg.itemId;
      playPcm(msg.b64, msg.responseId);
      return;
    }
    case "assistant_transcript_delta": {
      let d = findDraftByResponse(msg.responseId);
      if (!d) d = newDraft({ responseId: msg.responseId });
      d.assistantText = (d.assistantText || "") + msg.delta;
      ensureAssistantBubble(d, d.assistantText);
      return;
    }
    case "assistant_transcript_done": {
      const d = findDraftByResponse(msg.responseId);
      if (d && msg.text) { d.assistantText = msg.text; ensureAssistantBubble(d, msg.text); }
      if (state.textVoice && msg.text && !(d && d.interrupted)) speakText(msg.text);
      return;
    }
    case "response_done": {
      const d = findDraftByResponse(msg.responseId);
      if (d) {
        d.done = true;
        if (msg.interrupted) d.interrupted = true;
        if (d.assistantEl) {
          d.assistantEl.classList.remove("partial");
          if (d.interrupted) d.assistantEl.classList.add("interrupted");
        }
        if (msg.status !== "completed" && !d.assistantText && d.assistantEl) {
          d.assistantEl.remove();
          d.assistantEl = null;
        }
      }
      if (state.textVoice && msg.status !== "completed") stopTts();
      return;
    }
    case "turn_saved": return onTurnSaved(msg);
    case "coach": return onCoach(msg.turnId, msg.data);
    case "coach_error": return onCoachError(msg.turnId, msg.message);
    case "usage": return onUsage(msg);
    case "time_up": return onTimeUp();
    case "upstream_closed": return onUpstreamClosed(msg);
    case "error": {
      showBanner((msg.message || "发生错误") + (msg.code ? ` (${msg.code})` : ""), "error", true);
      showToast(msg.message || "发生错误");
      return;
    }
    default: return;
  }
}

function onTurnSaved(msg) {
  let d = state.drafts.find((x) => !x.saved && x.done);
  if (!d) d = state.drafts.find((x) => !x.saved);
  if (!d) d = newDraft();
  d.saved = true;
  ensureTurnEl(d);
  if (msg.userText) {
    if (d.userEl) { d.userTextEl.textContent = msg.userText; d.userEl.classList.remove("partial"); }
    else appendUserBubble(d, msg.userText), d.userEl?.classList.remove("partial");
    d.userText = msg.userText;
  }
  if (msg.assistantText) {
    ensureAssistantBubble(d, msg.assistantText);
    d.assistantEl.classList.remove("partial");
    if (d.interrupted || msg.interrupted) d.assistantEl.classList.add("interrupted");
    d.assistantText = msg.assistantText;
  } else if (d.assistantEl && !d.assistantText) {
    d.assistantEl.remove();
    d.assistantEl = null;
  }
  const tid = msg.userTurnId ?? msg.assistantTurnId;
  if (tid && d.turnEl) d.turnEl.dataset.turn = String(tid);
  if (msg.userTurnId) state.turnCount += 1;
  if (tid) {
    state.turnTexts.set(tid, {
      userText: msg.userText,
      assistantText: msg.assistantText,
      n: msg.userTurnId ? state.turnCount : null,
    });
  }
  if (msg.userText && msg.userText !== "（未能识别）" && tid && !state.mock) {
    coachListEl.querySelector(".empty")?.remove();
    const holder = document.createElement("article");
    holder.className = "coach-card pending";
    holder.dataset.turn = String(tid);
    holder.innerHTML = coachCardHtml(null, { turnLabel: `第 ${state.turnCount} 轮反馈`, youText: msg.userText, pending: true });
    coachListEl.prepend(holder);
    while (coachListEl.querySelectorAll(".coach-card").length > 5) coachListEl.lastElementChild.remove();
  }
  scrollTranscript();
  if (state.drafts.length > 24) state.drafts.splice(0, state.drafts.length - 24);
}

function updateUsagePill(minutes, costUsd, budgetExceeded) {
  const pill = $("usagePill");
  pill.textContent = `今日 ${Number(minutes || 0).toFixed(1)} 分钟 · ≈ $${Number(costUsd || 0).toFixed(4)}`;
  pill.classList.toggle("warn", !!budgetExceeded);
  pill.classList.toggle("bad", !!budgetExceeded);
}
function onUsage(msg) {
  state.costUsd = msg.costUsd || 0;
  $("sessCost").textContent = `≈ $${state.costUsd.toFixed(4)}`;
  updateUsagePill(msg.todayMinutes, msg.todayCostUsd, msg.budgetExceeded);
  if (msg.budgetExceeded) showBanner("已超过今日预算上限：建议结束本次练习（可在记录里查看费用）。", "", true);
}

function onReady(msg) {
  state.limitSec = msg.sessionLimitSec || 900;
  state.startedAt = Date.now();
  state.mock = !!msg.mock;
  const sysShort = systemShort(msg.evalSystem);
  const title = `${langName(msg.targetLang)} · ${scenarioLabel(msg.scenario)} · ${profileLabel(msg.level)}${sysShort ? "（" + sysShort + "）" : ""} · ${modeLabel(msg.mode)}`;
  $("sessTitle").textContent = `${flagOf(msg.targetLang)}  ${title}`;
  $("sessSub").textContent = `${variantLabel(msg.targetLang, msg.variant)} · ${msg.voice === "browser" ? "浏览器朗读" : (state.provider === "local" ? "本地语音 " : "音色 ") + msg.voice} · 模型 ${msg.model}`;
  state.focus = msg.focus || [];
  state.docCoverage = msg.docCoverage || null;
  renderFocusBar();
  updateDocCov();
  clearInterval(state.timerId);
  state.timerId = setInterval(tickTimer, 500);
  tickTimer();
  refreshMic();
  transcriptEl.querySelector(".empty")?.remove();
  if (state.textVoice) {
    showBanner("AI 语音模式：对话由文字模型生成，AI 回复会自动朗读；点麦克风按钮开启浏览器语音识别（也可直接打字）。", "", true);
  }
  if (state.provider === "local") {
    showBanner(`本地语音模式：Qwen3-ASR 识别 + ${state.settings?.ttsEngine || "kokoro"} 朗读；对话由 ${msg.model} 生成，直接开口说话即可。`, "", true);
  }
  if (msg.mock) {
    if (state.meta?.hasKey) {
      showBanner("语音为模拟模式：未配置实时语音 Key（OPENAI_API_KEY / REALTIME_API_KEY），当前仅文字对话；文字教练、评估与文档抽取已启用。", "", true);
    } else {
      showBanner("模拟模式：未配置 OPENAI_API_KEY，当前仅文字对话演示（无语音、无纠错）。在项目根 .env 填入 Key 并重启即可启用完整功能。", "", true);
    }
  }
}
function tickTimer() {
  const elapsed = (Date.now() - state.startedAt) / 1000;
  const remain = state.limitSec - elapsed;
  $("timer").textContent = fmtTime(remain);
  $("timer").classList.toggle("warn", remain < 60);
}

function armEndFallback(reason, ms) {
  clearTimeout(state.endTimer);
  state.endTimer = setTimeout(() => {
    state.endTimer = null;
    if (!state.ended) finalizeEnd(reason);
  }, ms);
}
function onTimeUp() {
  if (state.ended) return;
  state.stopping = true;
  state.pendingEndReason = "time_up";
  showBanner("本次练习时间到，正在生成水平评估并保存记录…", "ok", true);
  armEndFallback("time_up", 25000);
}
function onUpstreamClosed(msg) {
  if (state.ended) return;
  state.stopping = true;
  state.pendingEndReason = "upstream";
  showBanner(`语音连接已断开${msg.code ? ` (${msg.code})` : ""}${msg.reason ? "：" + msg.reason : ""}，正在生成评估并保存记录…`, "error", true);
  armEndFallback("upstream", 25000);
}

/* ============================ 会话生命周期 ============================ */
function resetSessionUI() {
  stopTts();
  stopServerTts();
  stopRecog();
  transcriptEl.innerHTML = '<p class="empty">正在连接口语陪练…</p>';
  coachListEl.innerHTML = '<p class="empty">对话开始后，这里会出现逐轮纠错、中文翻译和生词。</p>';
  updateLiveCaption("");
  $("endPanel").classList.add("hidden");
  $("endPanel").innerHTML = "";
  $("controls").classList.remove("hidden");
  $("typeInput").disabled = false;
  $("sessCost").textContent = "≈ $0.0000";
  $("timer").textContent = fmtTime(state.limitSec || 900);
  state.drafts = [];
  state.draftSeq = 0;
  state.turnCount = 0;
  state.turnTexts.clear();
  state.costUsd = 0;
  state.assistantPlaying = false;
  state.userSpeaking = false;
  state.currentAudioItemId = null;
  state.bargeChunks = 0;
  state.bargeGuardAt = 0;
  state.micMuted = false;
  state.assessment = null;
  state.assessmentSystem = "";
  state.assessmentNote = null;
  state.docCoverage = null;
  state.focus = [];
  state.stopping = false;
  state.pendingEndReason = null;
  clearTimeout(state.endTimer);
  state.endTimer = null;
  renderFocusBar();
  updateDocCov();
  refreshMic();
}

async function startSession() {
  if (state.starting) return;
  state.starting = true;
  const seq = ++state.startSeq;
  const btn = $("btnStart");
  btn.disabled = true;
  btn.textContent = "准备中…";
  hideBanner();
  closeWs();
  try {
    const payload = collectSettings();
    const res = await fetch("/api/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (seq !== state.startSeq) return;
    let data = {};
    try { data = await res.json(); } catch { /* ignore */ }
    if (!res.ok) throw new Error(data.error || `创建会话失败（${res.status}）`);
    if (!data.session?.id) throw new Error("创建会话失败：响应缺少会话 ID");
    state.session = data.session;
    state.provider = data.provider;
    state.mock = data.mock;
    state.ended = false;
    state.limitSec = Number(payload.sessionMinutes) * 60;
    resetSessionUI();
    showView("session");

    // 先准备好本地音频（实时语音 / 本地语音模式）或浏览器语音（文字模型语音模式），再连 WS。
    if (data.provider === "openai" || data.provider === "local") {
      state.audioError = null;
      try {
        await setupAudio();
      } catch (err) {
        state.audioError = err?.message || String(err);
        state.micReady = false;
        refreshMic();
        showBanner(`麦克风不可用：${state.audioError}。仍可在下方用输入框打字练习。`, "error", true);
      }
      if (seq !== state.startSeq) { teardownAudio(); return; }
    } else if (data.provider === "text") {
      setupTextVoice();
    } else {
      refreshMic();
    }
    connectWs(data.session.id);
  } catch (e) {
    if (seq === state.startSeq) showBanner("启动失败：" + (e?.message || e), "error", true);
  } finally {
    state.starting = false;
    btn.disabled = false;
    btn.textContent = "开始对话";
  }
}

function connectWs(sessionId) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  let ws;
  try {
    ws = new WebSocket(`${proto}://${location.host}/ws/voice?sessionId=${encodeURIComponent(sessionId)}`);
  } catch (e) {
    showBanner("无法建立连接：" + (e?.message || e), "error", true);
    return;
  }
  state.ws = ws;
  ws.onopen = () => {
    state.wsOpen = true;
    try { ws.send(JSON.stringify({ type: "start" })); } catch { /* ignore */ }
  };
  ws.onmessage = (ev) => {
    if (state.ws !== ws) return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg && typeof msg === "object") handleServerMessage(msg);
  };
  ws.onerror = () => {
    if (state.ws !== ws) return;
    if (!state.ended) showBanner("与本地后端的 WebSocket 连接出错（后端是否已停止？）", "error", true);
  };
  ws.onclose = () => {
    if (state.ws !== ws) return;
    state.wsOpen = false;
    state.ws = null;
    if (!state.ended && state.session) {
      if (state.pendingEndReason) {
        finalizeEnd(state.pendingEndReason);
      } else {
        showBanner("与后端的连接已关闭。", "error", true);
        finalizeEnd("closed");
      }
    }
  };
}

function closeWs() {
  const ws = state.ws;
  state.ws = null;
  state.wsOpen = false;
  if (ws) {
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    try { ws.close(); } catch { /* ignore */ }
  }
}

function stopByUser() {
  if (state.ended || state.stopping) return;
  state.stopping = true;
  if (state.textVoice) { stopTts(); stopRecog(); }
  state.pendingEndReason = "user";
  showBanner("正在生成水平评估并保存记录…", "", true);
  if (state.ws?.readyState === 1) {
    try { state.ws.send(JSON.stringify({ type: "stop" })); } catch { /* ignore */ }
  }
  armEndFallback("user", 25000);
}

function finalizeEnd(reason) {
  if (state.ended) return;
  state.ended = true;
  state.stopping = false;
  clearTimeout(state.endTimer);
  state.endTimer = null;
  clearInterval(state.timerId);
  state.timerId = null;
  closeWs();
  teardownAudio();
  teardownTextVoice();
  stopServerTts();
  updateLiveCaption("");
  showEndPanel(reason);
  refreshTodayUsageLater();
}

function showEndPanel(reason) {
  const el = $("endPanel");
  const mins = state.startedAt ? Math.max(0.1, (Date.now() - state.startedAt) / 60000) : 0;
  const title = reason === "time_up" ? "练习时间到" : reason === "upstream" ? "语音连接已断开" : reason === "closed" ? "连接已关闭" : "本次练习已结束";
  const assessHtml = state.assessment
    ? `<div class="end-assess"><h4>水平评估</h4>${assessmentCardHtml(state.assessment, state.docCoverage)}</div>`
    : `<div class="end-assess"><h4>水平评估</h4><div class="assess-note">${esc(state.assessmentNote || "本次未生成水平评估。")}</div>${state.docCoverage ? coverageHtml(state.docCoverage) : ""}</div>`;
  el.innerHTML = `
    <h3>${esc(title)}</h3>
    <p>时长约 ${mins.toFixed(1)} 分钟 · 已保存 ${state.turnCount} 轮 · 本次费用 ≈ $${state.costUsd.toFixed(4)}</p>
    <p>对话记录与纠错已保存到本机，可在“练习记录”中回看。</p>
    ${assessHtml}
    <div class="actions">
      <button class="primary" id="btnEndHome" type="button">返回设置</button>
      <button class="ghost" id="btnEndHistory" type="button">查看本次记录</button>
    </div>`;
  el.classList.remove("hidden");
  $("controls").classList.add("hidden");
  $("btnEndHome").addEventListener("click", backToSetup);
  $("btnEndHistory").addEventListener("click", async () => {
    if (state.session) await openDetail(state.session.id);
  });
}

function backToSetup() {
  state.startSeq += 1;
  closeWs();
  teardownAudio();
  teardownTextVoice();
  stopServerTts();
  clearInterval(state.timerId);
  state.timerId = null;
  state.session = null;
  state.ended = false;
  state.stopping = false;
  state.pendingEndReason = null;
  clearTimeout(state.endTimer);
  state.endTimer = null;
  hideBanner();
  showView("setup");
  refreshMeta({ quiet: true }).then(() => renderSetup());
}

async function refreshMeta(opts = {}) {
  try {
    const res = await fetch("/api/meta");
    if (!res.ok) return;
    const meta = await res.json();
    state.meta = meta;
    state.voiceProfiles = meta.voiceProfiles || [];
    updateUsagePill(meta.today.minutes, meta.today.costUsd, false);
    renderProviderInfo();
    if ((meta.docs || []).some((d) => d.status === "pending" || d.status === "extracting")) startDocsPolling();
    if (!opts.quiet) renderSetup();
    else renderDocsPicker();
  } catch { /* ignore */ }
}
function refreshTodayUsageLater() {
  setTimeout(() => refreshMeta({ quiet: true }), 600);
}

/* ============================ 设置页 ============================ */
function renderProviderInfo() {
  const el = $("providerInfo");
  const m = state.meta;
  if (!m) return;
  const lv = m.localVoice || {};
  if (m.provider === "mock") {
    el.innerHTML = '引擎：<b>模拟模式</b>（未检测到 API Key；在 <code>.env</code> 填入 OPENAI_API_KEY 或运行 <code>voice\\start_voice.cmd</code> 后重启）';
  } else if (m.provider === "local") {
    const asr = lv.available ? "Qwen3-ASR 就绪" : "语音 sidecar 未启动（将回退文字模式）";
    el.innerHTML = `引擎：<b>本地语音</b> · ${esc(asr)} · TTS ${esc(lv.ttsEngine || "kokoro")} · 对话模型 ${esc(m.coachModel)} · 评估 ${esc(m.assessModel)} · <span style="color:var(--accent)">任一 Go 模型 → 语音</span>`;
  } else if (m.provider === "text") {
    el.innerHTML = `引擎：<b>文字模型语音</b>（浏览器识别 + 浏览器朗读）· 模型 ${esc(m.coachModel)} · 评估 ${esc(m.assessModel)}`;
  } else {
    el.innerHTML = `引擎：<b>OpenAI Realtime</b> · 模型 ${esc(m.model)} · 转写 ${esc(m.transcribeModel)} · 教练 ${esc(m.coachModel)} · 评估 ${esc(m.assessModel)} · <span style="color:var(--accent)">轮到才说，不打断</span>`;
  }
}
function renderSystems(lang, current) {
  const ids = state.meta.langs.find((x) => x.code === lang)?.systems || [];
  const items = ids.map((id) => {
    const s = systemInfo(id);
    return { value: id, label: s ? systemLabel(s) : id };
  });
  fillSelect($("selSystem"), items, current);
}
function renderLevels(systemId, current) {
  const sys = systemInfo(systemId);
  const items = (sys?.levels || []).map((code) => ({ value: code, label: profileLabel(code) }));
  const val = items.some((i) => i.value === current) ? current : items[0]?.value || current;
  fillSelect($("selLevel"), items, val);
}
function renderLevelCard() {
  const el = $("levelCard");
  const s = state.settings;
  const prof = profileOf(s.level);
  const sys = systemInfo(s.evalSystem);
  if (!prof || !sys) { el.innerHTML = ""; return; }
  const c = prof.contract || {};
  const contractItems = [];
  if (Array.isArray(c.sentenceWords) && c.sentenceWords.length >= 2) contractItems.push(`句长：每句约 ${esc(String(c.sentenceWords[0]))}–${esc(String(c.sentenceWords[1]))} 个词`);
  if (Array.isArray(c.grammarCeiling) && c.grammarCeiling.length) contractItems.push(`语法上限：${c.grammarCeiling.map((x) => esc(String(x))).join("；")}`);
  if (Array.isArray(c.grammarTargets) && c.grammarTargets.length) contractItems.push(`重点语法：${c.grammarTargets.map((x) => esc(String(x))).join("；")}`);
  if (c.vocabBand) contractItems.push(`词汇范围：${esc(String(c.vocabBand))}`);
  if (c.pace) contractItems.push(`语速节奏：${esc(String(c.pace))}`);
  if (c.questionStyle) contractItems.push(`提问方式：${esc(String(c.questionStyle))}`);
  if (c.idiomUse) contractItems.push(`习语使用：${esc(String(c.idiomUse))}`);
  if (!contractItems.length) contractItems.push(esc(JSON.stringify(c)));
  const rubricSrc = prof.rubric && prof.rubric.length ? prof.rubric : (sys.criteria || []).map((x) => ({ labelZh: x.labelZh }));
  const rubric = rubricSrc.map((r) => {
    if (typeof r === "string") return `<li>${esc(r)}</li>`;
    const head = r.labelZh ? `<b>${esc(r.labelZh)}</b>` : esc(String(r.key || ""));
    return `<li>${head}${r.descriptorZh ? `：${esc(r.descriptorZh)}` : ""}</li>`;
  }).join("");
  const pr = prof.passRule || {};
  const passText = `达标线：${pr.threshold ?? sys.passThreshold} 分（满分 ${pr.scaleMax ?? sys.scaleMax}${pr.step ? `，步长 ${pr.step}` : ""}）${sys.noteZh ? ` · ${sys.noteZh}` : ""}`;
  el.innerHTML = `
    <div class="lv-head"><b>${esc(prof.labelZh)}</b><span class="tag">${esc(sys.name)}</span><span class="tag">${esc(prof.cefr)}</span></div>
    <div class="lv-grid">
      <div><div class="lv-title">AI 陪练必须遵守的${esc(prof.cefr)}水平契约</div><ul>${contractItems.map((x) => `<li>${x}</li>`).join("")}</ul></div>
      <div><div class="lv-title">评估标准（${esc(systemLabel(sys))} 口试）</div><ul>${rubric}</ul><div class="lv-pass">${esc(passText)}</div></div>
    </div>`;
}
function renderSetup() {
  const m = state.meta;
  const s = state.settings;
  if (!m || !s) return;
  renderProviderInfo();
  for (const b of $("segLang").querySelectorAll("button")) b.classList.toggle("active", b.dataset.lang === s.targetLang);
  renderVariants(s.targetLang, s.variant);
  renderSystems(s.targetLang, s.evalSystem);
  renderLevels(s.evalSystem, s.level);
  renderLevelCard();
  fillSelect($("selScenario"), m.scenarios.map((x) => ({ value: x.id, label: x.labelZh })), s.scenario);
  fillSelect($("selMode"), [{ value: "immersion", label: "沉浸（全目标语）" }, { value: "scaffold", label: "支架（少量中文提示）" }], s.mode);
  fillSelect($("selVoice"), m.voices.map((v) => ({ value: v.id, label: v.label })), s.voice);
  fillSelect($("selMinutes"), [5, 10, 15, 20, 30].map((n) => ({ value: String(n), label: `${n} 分钟` })), String(s.sessionMinutes));
  $("rngSpeed").value = String(s.speed);
  $("speedVal").textContent = `${Number(s.speed).toFixed(2).replace(/0$/, "")}×`;
  renderVoiceControls();
  renderDocsPicker();
  updateScenarioHint();
}
function renderVariants(lang, preferred) {
  const l = state.meta.langs.find((x) => x.code === lang);
  const items = (l?.variants || []).map((v) => ({ value: v.code, label: v.label }));
  const val = items.some((i) => i.value === preferred) ? preferred : l?.defaultVariant;
  fillSelect($("selVariant"), items, val);
}
function updateScenarioHint() {
  const sc = state.meta?.scenarios?.find((x) => x.id === $("selScenario").value);
  $("scenarioHint").textContent = sc ? `${sc.openerZh}（${sc.hintEn}）` : "";
}
function collectSettings() {
  return {
    targetLang: state.settings.targetLang,
    variant: $("selVariant").value,
    evalSystem: $("selSystem").value,
    level: $("selLevel").value,
    scenario: $("selScenario").value,
    mode: $("selMode").value,
    voice: $("selVoice").value,
    speed: Number($("rngSpeed").value),
    sessionMinutes: Number($("selMinutes").value),
    dailyMinutes: state.settings.dailyMinutes,
    dailyBudgetUsd: state.settings.dailyBudgetUsd,
    activeDocId: state.settings.activeDocId || "",
    ttsEngine: $("selTtsEngine")?.value || state.settings.ttsEngine || "kokoro",
    ttsVoice: $("selTtsVoice")?.value || state.settings.ttsVoice || "",
    llmModel: $("selLlmModel")?.value || state.settings.llmModel || "",
    voiceProfileId: state.settings.voiceProfileId || "",
  };
}
function persistSettingsDebounced() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    const payload = collectSettings();
    state.settings = { ...state.settings, ...payload };
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) state.settings = await res.json();
    } catch { /* ignore */ }
  }, 400);
}
function onLangChange(lang) {
  state.settings.targetLang = lang;
  const ids = state.meta.langs.find((x) => x.code === lang)?.systems || [];
  if (!ids.includes(state.settings.evalSystem) && ids.length) {
    state.settings.evalSystem = ids[0];
    const cur = profileOf(state.settings.level);
    const sys = systemInfo(ids[0]);
    const match = sys?.levels?.find((code) => profileOf(code)?.cefr === cur?.cefr);
    state.settings.level = match || sys?.levels?.[0] || state.settings.level;
  }
  const def = state.meta.langs.find((x) => x.code === lang)?.defaultVariant;
  renderVariants(lang, def);
  renderSetup();
  persistSettingsDebounced();
}
function onSystemChange(systemId) {
  state.settings.evalSystem = systemId;
  const sys = systemInfo(systemId);
  if (sys && !sys.levels.includes(state.settings.level)) {
    const cur = profileOf(state.settings.level);
    const match = sys.levels.find((code) => profileOf(code)?.cefr === cur?.cefr);
    state.settings.level = match || sys.levels[0];
  }
  renderSetup();
  persistSettingsDebounced();
}
function onLevelChange(code) {
  state.settings.level = code;
  const prof = profileOf(code);
  if (prof?.system && prof.system !== state.settings.evalSystem) state.settings.evalSystem = prof.system;
  renderSetup();
  persistSettingsDebounced();
}

/* ============================ 对话输入 ============================ */
function sendTypedText(text) {
  const t = String(text || "").trim();
  if (!t) return;
  if (state.ended || state.stopping) { showToast("会话已结束或正在结束"); return; }
  if (!state.ws || state.ws.readyState !== 1) { showToast("连接尚未就绪，请稍候"); return; }
  const playedMs = flushPlayback();
  const aid = playedMs > 0
    ? state.currentAudioItemId || state.drafts.find((x) => x.assistantItemId)?.assistantItemId
    : undefined;
  if (state.textVoice) { stopTts(); if (state.ws?.readyState === 1) state.ws.send(JSON.stringify({ type: "interrupt" })); }
  else sendInterrupt(aid, playedMs);
  const d = newDraft({ typed: true, userItemId: `typed-${Date.now()}`, userText: t, done: false });
  appendUserBubble(d, t);
  state.ws.send(JSON.stringify({ type: "user_text", text: t.slice(0, 500) }));
}

/* ============================ 记录 / 生词本 ============================ */
async function openHistory() {
  const dlg = $("dlgHistory");
  const list = $("historyList");
  list.innerHTML = '<p class="empty">加载中…</p>';
  if (!dlg.open) dlg.showModal();
  try {
    const res = await fetch("/api/sessions?limit=100");
    const { sessions } = await res.json();
    if (!sessions.length) { list.innerHTML = '<p class="empty">还没有练习记录。</p>'; return; }
    list.innerHTML = sessions
      .map((s) => {
        const title = `${langName(s.target_lang)} · ${variantLabel(s.target_lang, s.variant)} · ${profileLabel(s.level)}${s.eval_system ? "（" + systemShort(s.eval_system) + "）" : ""} · ${scenarioLabel(s.scenario)}`;
        const score = s.overall_score !== null && s.overall_score !== undefined
          ? ` · 评估 ${s.overall_score}${s.estimated_level ? "（" + s.estimated_level + "）" : ""}`
          : "";
        const meta = `${fmtDate(s.started_at)} · ${s.turn_count} 轮 · $${Number(s.cost_usd || 0).toFixed(4)}${score}${s.status === "ended" ? "" : " · " + esc(s.status)}`;
        return `<div class="hist-item" data-id="${esc(s.id)}">
          <div><div><b>${esc(title)}</b></div><div class="meta">${esc(meta)}</div><div class="prev">${esc(s.preview || "（无文字）")}</div></div>
          <div class="meta">${esc(modeLabel(s.mode))} ▸</div>
        </div>`;
      })
      .join("");
    for (const el of list.querySelectorAll(".hist-item")) {
      el.addEventListener("click", () => openDetail(el.dataset.id));
    }
  } catch (e) {
    list.innerHTML = `<p class="empty">加载失败：${esc(e?.message || e)}</p>`;
  }
}

async function openDetail(id) {
  const dlg = $("dlgDetail");
  const body = $("detailBody");
  $("detailTitle").textContent = "会话详情";
  body.innerHTML = '<p class="empty">加载中…</p>';
  if (!dlg.open) dlg.showModal();
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    $("detailTitle").textContent = `${langName(d.target_lang)} · ${variantLabel(d.target_lang, d.variant)} · ${profileLabel(d.level)}${d.eval_system ? "（" + systemShort(d.eval_system) + "）" : ""} · ${scenarioLabel(d.scenario)} · ${fmtDate(d.started_at)}`;
    const blocks = [];
    let cur = null;
    for (const t of d.turns || []) {
      if (t.role === "user") {
        cur = { user: t, assistant: null, coach: t.coach || null };
        blocks.push(cur);
      } else if (cur && !cur.assistant) {
        cur.assistant = t;
      } else {
        cur = { user: null, assistant: t, coach: null };
        blocks.push(cur);
      }
    }
    const head = `<p class="hint">费用 ≈ $${Number(d.cost_usd || 0).toFixed(4)} · 状态 ${esc(d.status)} · 模型 ${esc(d.model)} · 音色 ${esc(d.voice)}</p>`;
    const assessHtml = d.assessment
      ? `<div class="detail-assess"><h4>水平评估</h4>${assessmentCardHtml(d.assessment, d.doc_coverage)}</div>`
      : d.doc_coverage
        ? `<div class="detail-assess"><h4>文档知识点覆盖</h4>${coverageHtml(d.doc_coverage)}</div>`
        : "";
    if (!blocks.length) { body.innerHTML = head + assessHtml + '<p class="empty">该会话没有文字记录。</p>'; return; }
    body.innerHTML =
      head +
      assessHtml +
      blocks
        .map((b) => {
          const parts = [];
          if (b.user) parts.push(`<div class="d-user"><span class="who">你${b.user.interrupted ? " · 被打断" : ""}${speakBtnHtml(b.user.text)}</span>${esc(b.user.text)}</div>`);
          if (b.assistant) parts.push(`<div class="d-assistant"><span class="who">AI 陪练${b.assistant.interrupted ? " · 被打断" : ""}${speakBtnHtml(b.assistant.text)}</span>${esc(b.assistant.text || "（无文字）")}</div>`);
          if (b.coach) parts.push(`<div class="d-coach">${coachCardHtml(b.coach, { youText: b.user?.text, turnLabel: "教练反馈" })}</div>`);
          return `<div class="detail-turn">${parts.join("")}</div>`;
        })
        .join("");
  } catch (e) {
    body.innerHTML = `<p class="empty">加载失败：${esc(e?.message || e)}</p>`;
  }
}

async function openVocab() {
  const dlg = $("dlgVocab");
  const list = $("vocabList");
  list.innerHTML = '<p class="empty">加载中…</p>';
  if (!dlg.open) dlg.showModal();
  try {
    const res = await fetch("/api/vocab");
    const { vocab } = await res.json();
    if (!vocab.length) { list.innerHTML = '<p class="empty">生词本还是空的。对话中出现的新词会自动收集到这里。</p>'; return; }
    list.innerHTML = vocab
      .map(
        (v) => `<div class="vocab-row"><span class="term">${esc(v.term)}</span><span class="pos">${esc(v.pos || "")} · ${esc(v.lang)}</span><span>${esc(v.meaning_zh || "")}</span>${speakBtnHtml(v.term)}${v.example ? `<span class="ex">例：${esc(v.example)}</span>` : ""}</div>`,
      )
      .join("");
  } catch (e) {
    list.innerHTML = `<p class="empty">加载失败：${esc(e?.message || e)}</p>`;
  }
}

/* ============================ 事件绑定 / 初始化 ============================ */
function bindSetupControls() {
  $("segLang").addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-lang]");
    if (!b) return;
    onLangChange(b.dataset.lang);
  });
  $("selVariant").addEventListener("change", persistSettingsDebounced);
  $("selSystem").addEventListener("change", () => onSystemChange($("selSystem").value));
  $("selLevel").addEventListener("change", () => onLevelChange($("selLevel").value));
  $("selScenario").addEventListener("change", () => { updateScenarioHint(); persistSettingsDebounced(); });
  $("selMode").addEventListener("change", persistSettingsDebounced);
  $("selVoice").addEventListener("change", persistSettingsDebounced);
  $("selTtsEngine").addEventListener("change", () => { state.settings.ttsEngine = $("selTtsEngine").value; renderVoiceControls(); persistSettingsDebounced(); });
  $("selTtsVoice").addEventListener("change", () => {
    const engine = $("selTtsEngine").value;
    if (engine === "xtts") state.settings.voiceProfileId = $("selTtsVoice").value;
    else state.settings.ttsVoice = $("selTtsVoice").value;
    persistSettingsDebounced();
  });
  $("selLlmModel").addEventListener("change", () => { state.settings.llmModel = $("selLlmModel").value; persistSettingsDebounced(); });
  $("btnTestTts").addEventListener("click", () => {
    const sample = (state.settings?.targetLang || "es") === "es"
      ? "Hola, ¿cómo estás hoy? Vamos a practicar español."
      : "Hello! How are you today? Let's practice English.";
    speakViaServer(sample, { lang: ttsLang() });
  });
  $("btnVoices").addEventListener("click", openVoices);
  $("btnVoices2").addEventListener("click", openVoices);
  $("btnCloseVoices").addEventListener("click", () => $("dlgVoices").close());
  $("btnRefreshVoices").addEventListener("click", async () => { await refreshVoiceProfiles(); renderVoicesDialog(); });
  $("btnPickRef").addEventListener("click", () => $("fileRef").click());
  $("fileRef").addEventListener("change", () => {
    const f = $("fileRef").files?.[0];
    $("fileRef").value = "";
    if (f) uploadCloneVoice(f);
  });
  $("btnAddTrained").addEventListener("click", addTrainedVoice);
  document.addEventListener("click", (ev) => {
    const sp = ev.target.closest?.("[data-speak]");
    if (sp) { ev.preventDefault(); speakViaServer(sp.dataset.speak); return; }
    const tr = ev.target.closest?.("[data-vp-train]");
    if (tr) { trainVoiceProfile(tr.dataset.vpTrain); return; }
    const del = ev.target.closest?.("[data-vp-del]");
    if (del) {
      const id = del.dataset.vpDel;
      if (!confirm("确定删除这个音色吗？")) return;
      fetch(`/api/voice-profiles/${encodeURIComponent(id)}`, { method: "DELETE" }).then(async () => {
        if (state.settings.voiceProfileId === id) state.settings.voiceProfileId = "";
        await refreshVoiceProfiles();
        renderVoicesDialog();
        renderVoiceControls();
        showToast("已删除音色");
      }).catch(() => showToast("删除失败"));
      return;
    }
    const use = ev.target.closest?.("[data-vp-use]");
    if (use) {
      state.settings.voiceProfileId = use.dataset.vpUse;
      state.settings.ttsEngine = "xtts";
      $("selTtsEngine").value = "xtts";
      persistSettingsDebounced();
      renderVoiceControls();
      showToast("已选中该音色（XTTS）");
    }
  });
  $("selMinutes").addEventListener("change", persistSettingsDebounced);
  $("selDoc").addEventListener("change", () => setActiveDoc($("selDoc").value));
  $("rngSpeed").addEventListener("input", () => {
    $("speedVal").textContent = `${Number($("rngSpeed").value).toFixed(2).replace(/0$/, "")}×`;
    persistSettingsDebounced();
  });
  $("btnUploadDoc").addEventListener("click", () => $("fileDoc").click());
  $("btnUploadDoc2").addEventListener("click", () => $("fileDoc").click());
  $("btnManageDocs").addEventListener("click", openDocs);
  $("btnDocs").addEventListener("click", openDocs);
  $("btnCloseDocs").addEventListener("click", () => $("dlgDocs").close());
  $("fileDoc").addEventListener("change", () => {
    const f = $("fileDoc").files?.[0];
    $("fileDoc").value = "";
    if (f) uploadDocFile(f);
  });
  $("btnStart").addEventListener("click", startSession);
}

function bindSessionControls() {
  $("btnStop").addEventListener("click", stopByUser);
  $("btnSetup").addEventListener("click", () => {
    if (!state.ended && state.session) stopByUser();
    else backToSetup();
  });
  $("btnMic").addEventListener("click", () => {
    if (state.textVoice) {
      if (!srSupported()) { showToast(state.recogError || "此浏览器不支持语音识别，请用输入框打字"); return; }
      if (state.recogActive) stopRecog(); else startRecog();
      return;
    }
    if (!state.micReady || state.mock) return;
    state.micMuted = !state.micMuted;
    if (state.micMuted) { state.bargeChunks = 0; }
    refreshMic();
  });
  $("typeForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const input = $("typeInput");
    const text = input.value;
    sendTypedText(text);
    input.value = "";
    input.focus();
  });
  $("btnHistory").addEventListener("click", openHistory);
  $("btnVocab").addEventListener("click", openVocab);
  $("btnCloseHistory").addEventListener("click", () => $("dlgHistory").close());
  $("btnCloseVocab").addEventListener("click", () => $("dlgVocab").close());
  $("btnCloseDetail").addEventListener("click", () => $("dlgDetail").close());
  $("btnClearSessions").addEventListener("click", async () => {
    if (!confirm("确定清空所有会话、对话与纠错记录吗？（生词本、文档与设置保留，不可恢复）")) return;
    try {
      await fetch("/api/data/clear", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "sessions" }),
      });
      showToast("已清空会话记录");
      refreshTodayUsageLater();
      openHistory();
    } catch (e) { showToast("清空失败：" + (e?.message || e)); }
  });
  window.addEventListener("beforeunload", () => {
    try {
      if (state.ws?.readyState === 1) state.ws.send(JSON.stringify({ type: "stop" }));
    } catch { /* ignore */ }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      const open = document.querySelector("dialog[open]");
      if (open) open.close();
    }
  });
}

async function init() {
  bindSetupControls();
  bindSessionControls();
  try {
    const res = await fetch("/api/meta");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.meta = await res.json();
    state.settings = { ...state.meta.settings };
    state.voiceProfiles = state.meta.voiceProfiles || [];
  } catch (e) {
    showBanner("无法连接本机后端（" + (e?.message || e) + "）。请确认 `npm start` 正在运行，并用 http://127.0.0.1:8787 打开。", "error", true);
    return;
  }
  renderSetup();
  updateUsagePill(state.meta.today.minutes, state.meta.today.costUsd, false);
  if ((state.meta.docs || []).some((d) => d.status === "pending" || d.status === "extracting")) startDocsPolling();
  if (state.meta.provider === "mock") {
    if (state.meta.hasKey) {
      showBanner("未检测到实时语音 Key：语音为模拟模式（仅文字对话）；文字教练、评估、文档抽取已启用。在 .env 填入 OPENAI_API_KEY（或 REALTIME_API_KEY）并重启即可启用真实语音。", "", true);
    } else {
      showBanner("未检测到 OPENAI_API_KEY：当前为「模拟模式」，可体验文字对话流程；在项目根目录 .env 填入 OPENAI_API_KEY 并重启后，即可启用真实语音与逐轮纠错。", "", true);
    }
  } else if (state.meta.provider === "local" && !state.meta.localVoice?.available) {
    showBanner("本地语音 sidecar 未启动：运行 voice\\start_voice.cmd 后刷新即可启用 Qwen3-ASR + 本地 TTS；当前将回退为文字模式（浏览器朗读）。", "", true);
  } else if (state.meta.provider === "local") {
    showBanner(`本地语音已就绪：Qwen3-ASR 识别 + ${state.meta.localVoice?.ttsEngine || "kokoro"} 合成，对话模型 ${state.meta.coachModel}。`, "", true);
  }
}

init();
