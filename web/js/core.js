// LingoPal · 核心状态与通用工具（ES module）
export const $ = (id) => document.getElementById(id);

export const state = {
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
  currentAudioResponseId: null,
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

export const transcriptEl = $("transcript");
export const coachListEl = $("coachList");
export const liveCaptionEl = $("liveCaption");

/* ============================ 小工具 ============================ */
export function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
const LANG_FLAG_FALLBACK = { en: "EN", es: "ES", fr: "FR", ja: "JA" };
const LANG_NAME_FALLBACK = { en: "English", es: "Español", fr: "Français", ja: "日本語" };
export function flagOf(lang) {
  const l = state.meta?.langs?.find((x) => x.code === lang);
  return l?.flag || LANG_FLAG_FALLBACK[lang] || (l?.code ? String(l.code).toUpperCase() : String(lang || "").toUpperCase());
}
export function langName(code) {
  const l = state.meta?.langs?.find((x) => x.code === code);
  return l ? (l.native || l.name || LANG_NAME_FALLBACK[code] || code) : (LANG_NAME_FALLBACK[code] || code);
}
export function variantLabel(lang, code) {
  const l = state.meta?.langs?.find((x) => x.code === lang);
  return l?.variants?.find((v) => v.code === code)?.label || code;
}
export function systemInfo(id) { return state.meta?.systems?.find((s) => s.id === id); }
export function systemShort(id) { return systemInfo(id)?.name || id || ""; }
export function systemLabel(sys) {
  if (!sys) return "";
  if (!sys.nameZh) return sys.name || "";
  return sys.nameZh.includes(sys.name || "") ? sys.nameZh : `${sys.nameZh}（${sys.name}）`;
}
export function profileOf(code) { return state.meta?.levelProfiles?.[code]; }
export function profileLabel(code) { return profileOf(code)?.labelZh || code; }
export function scenarioLabel(id) {
  return state.meta?.scenarios?.find((s) => s.id === id)?.labelZh || id;
}
export function modeLabel(m) { return m === "scaffold" ? "支架" : "沉浸"; }
export function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
export function fmtDate(iso) {
  try {
    return new Date(iso).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch { return iso; }
}
export function showToast(text, ms = 2200) {
  const t = $("toast");
  t.textContent = text;
  t.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => t.classList.add("hidden"), ms);
}
export function showBanner(text, kind = "", sticky = false) {
  const b = $("banner");
  if (!text) { b.classList.add("hidden"); return; }
  b.textContent = text;
  b.className = `banner ${kind || ""}`;
  clearTimeout(showBanner._t);
  if (!sticky && kind !== "error") showBanner._t = setTimeout(() => b.classList.add("hidden"), 7000);
}
export function hideBanner() { $("banner").classList.add("hidden"); }
export function showView(name) {
  $("viewSetup").classList.toggle("hidden", name !== "setup");
  $("viewSession").classList.toggle("hidden", name !== "session");
  $("btnSetup").classList.toggle("hidden", name !== "session");
}
export function fillSelect(sel, items, value) {
  sel.innerHTML = items.map((it) => `<option value="${esc(it.value)}">${esc(it.label)}</option>`).join("");
  if (value !== undefined && items.some((i) => String(i.value) === String(value))) sel.value = String(value);
}
export function srSupported() {
  return typeof window !== "undefined" && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}
export function updateUsagePill(minutes, costUsd, budgetExceeded) {
  const pill = $("usagePill");
  if (!pill) return;
  pill.textContent = `今日 ${Number(minutes || 0).toFixed(1)} 分钟 · ≈ $${Number(costUsd || 0).toFixed(4)}`;
  pill.classList.toggle("warn", !!budgetExceeded);
  pill.classList.toggle("bad", !!budgetExceeded);
  pill.title = budgetExceeded
    ? "今日预算已用完，建议结束本次练习（可在设置中调高每日预算）"
    : "今日已用时长 / 费用估算";
}

/* ============================ 设置收集 / 保存 ============================ */
export function collectSettings() {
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
    ttsMode: $("selTtsMode")?.value || state.settings.ttsMode || "whole",
    bargeIn: $("selBarge")?.value || state.settings.bargeIn || "off",
  };
}
export function persistSettingsDebounced() {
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
