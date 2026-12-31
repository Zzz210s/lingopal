// LingoPal · 入口：事件绑定与初始化（ES module）
import { $, state, showBanner, showToast, updateUsagePill, srSupported, persistSettingsDebounced } from "./core.js";
import { refreshMic, flushPlayback, playFiller } from "./audio.js";
import {
  renderVoiceControls, refreshVoiceProfiles, renderVoicesDialog, openVoices,
  uploadCloneVoice, addTrainedVoice, trainVoiceProfile, speakViaServer, ttsLang, applyVoicePick,
} from "./tts.js";
import { startRecog, stopRecog } from "./recognition.js";
import {
  renderSetup, renderLangSeg, onLangChange,
  startSidecarPolling, stopSidecarPolling, sidecarBanner,
} from "./setup.js";
import { openDocs, uploadDocFile, setActiveDoc, startDocsPolling } from "./docs.js";
import {
  openHistory, openDetail, openVocab, searchHistory, loadMoreHistory, exportBackup, importBackupFile,
} from "./history.js";
import { startSession, stopByUser, backToSetup, sendTypedText, refreshTodayUsageLater } from "./session.js";

/* ============================ 事件绑定 ============================ */
function bindSetupControls() {
  $("segLang").addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-lang]");
    if (!b) return;
    onLangChange(b.dataset.lang);
  });
  $("selTtsVoice").addEventListener("change", () => {
    applyVoicePick($("selTtsVoice").value);
    renderVoiceControls();
    persistSettingsDebounced();
  });
  $("btnTestTts").addEventListener("click", () => {
    applyVoicePick($("selTtsVoice")?.value || "");
    renderVoiceControls();
    const lang = state.settings?.targetLang || "es";
    const sample = lang === "es"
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
        if (state.settings.voiceProfileId === id) {
          state.settings.voiceProfileId = "";
          if (state.settings.ttsEngine === "xtts") state.settings.ttsEngine = "piper";
          persistSettingsDebounced();
        }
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
      persistSettingsDebounced();
      renderVoiceControls();
      showToast("已选中该音色（XTTS）");
    }
  });
  $("selDoc").addEventListener("change", () => setActiveDoc($("selDoc").value));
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
  // Push-to-talk (local voice mode): hold to talk, release to finish (0 ms endpoint).
  const micBtn = $("btnMic");
  const pttDown = (ev) => {
    if (!state.pttMode || state.ended || state.stopping) return;
    if (!state.micReady || state.mock) return;
    ev.preventDefault();
    if (ev.pointerId !== undefined) { try { micBtn.setPointerCapture(ev.pointerId); } catch { /* ignore */ } }
    if (state.pttHeld) return;
    micBtn.setAttribute("aria-pressed", "true");
    state.pttHeld = true;
    state.micMuted = false;
    state.pttHeldClean = false;
    window.__lpPtt = { downAt: performance.now() };
    flushPlayback();
    if (state.ws?.readyState === 1) {
      try { state.ws.send(JSON.stringify({ type: "ptt_start" })); } catch { /* ignore */ }
    }
    refreshMic();
  };
  const pttUp = (ev) => {
    if (!state.pttMode || !state.pttHeld) return;
    ev.preventDefault();
    state.pttHeld = false;
    micBtn.setAttribute("aria-pressed", "false");
    const tUp = performance.now();
    if (state.ws?.readyState === 1) {
      try { state.ws.send(JSON.stringify({ type: "ptt_end" })); } catch { /* ignore */ }
    }
    // E: play a cached short filler immediately so the learner hears a response within ~0.1 s.
    playFiller(state.settings?.targetLang || state.meta?.settings?.targetLang || "es");
    const tFiller = performance.now();
    window.__lpPtt = { ...(window.__lpPtt || {}), upAt: tUp, fillerAt: tFiller, fillerDelayMs: tFiller - tUp };
    refreshMic();
  };
  // 键盘支持：Space / Enter 按住说话（忽略输入框与其它按钮）
  const isPttKey = (e) => e.code === "Space" || e.key === " " || e.key === "Enter";
  window.addEventListener("keydown", (e) => {
    if (!isPttKey(e) || e.repeat) return;
    if (!state.pttMode || state.ended || state.stopping) return;
    const tag = (e.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (tag === "button" && e.target !== micBtn) return;
    e.preventDefault();
    pttDown({ preventDefault: () => e.preventDefault(), pointerId: undefined });
  });
  window.addEventListener("keyup", (e) => {
    if (!isPttKey(e) || !state.pttHeld) return;
    e.preventDefault();
    pttUp({ preventDefault: () => e.preventDefault(), pointerId: undefined });
  });
  micBtn.addEventListener("pointerdown", pttDown);
  micBtn.addEventListener("pointerup", pttUp);
  micBtn.addEventListener("pointercancel", pttUp);
  micBtn.addEventListener("lostpointercapture", pttUp);
  micBtn.addEventListener("contextmenu", (ev) => { if (state.pttMode) ev.preventDefault(); });
  micBtn.addEventListener("click", () => {
    if (state.pttMode) return;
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
  $("historyList").addEventListener("click", (ev) => {
    const el = ev.target.closest?.(".hist-item[data-id]");
    if (el) openDetail(el.dataset.id);
  });
  let histSearchTimer = null;
  $("histSearch").addEventListener("input", () => {
    clearTimeout(histSearchTimer);
    histSearchTimer = setTimeout(() => { searchHistory(); }, 250);
  });
  $("btnExport").addEventListener("click", exportBackup);
  $("btnImport").addEventListener("click", () => $("fileImport").click());
  $("fileImport").addEventListener("change", () => {
    const f = $("fileImport").files?.[0];
    $("fileImport").value = "";
    if (f) importBackupFile(f);
  });
  $("histMore").addEventListener("click", loadMoreHistory);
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
    stopSidecarPolling();
    try {
      if (state.ws?.readyState === 1) state.ws.send(JSON.stringify({ type: "stop" }));
    } catch { /* ignore */ }
  });
  window.addEventListener("pagehide", stopSidecarPolling);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      const open = document.querySelector("dialog[open]");
      if (open) open.close();
    }
  });
}

/* ============================ 初始化 ============================ */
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
  renderLangSeg();
  renderSetup();
  updateUsagePill(state.meta.today.minutes, state.meta.today.costUsd, !!state.meta.today.budgetExceeded);
  if ((state.meta.docs || []).some((d) => d.status === "pending" || d.status === "queued" || d.status === "extracting")) startDocsPolling();
  if (state.meta.provider === "mock") {
    showBanner("未检测到可用的对话/语音引擎：请确认 voice\\start_voice.cmd 能启动（本地模式），或在 .env 配置 OPENAI_API_KEY 后重启。当前为模拟模式，仅可体验文字对话流程。", "", true);
  } else if (state.meta.provider === "local") {
    const b = sidecarBanner(state.meta);
    if (b) showBanner(b.message, b.tone, true);
    if (!state.meta.localVoice?.ready) startSidecarPolling();
  }
}

init();
