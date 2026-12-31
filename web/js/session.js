// LingoPal · 会话生命周期 / WebSocket / 消息分发 / 结束面板（ES module）
import {
  state, $, esc, showToast, showBanner, hideBanner, showView, fmtTime,
  langName, flagOf, updateUsagePill, collectSettings,
} from "./core.js";
import { setupAudio, teardownAudio, flushPlayback, sendInterrupt, refreshMic, playPcm, playPcmBytes, loadFillers } from "./audio.js";
import { stopTts, stopServerTts, speakText } from "./tts.js";
import {
  newDraft, findDraftByUserItem, findDraftByResponse, appendUserBubble, ensureAssistantBubble,
  updateLiveCaption, onCoach, onCoachError, onTurnSaved, renderFocusBar, updateDocCov,
  assessmentCardHtml, coverageHtml,
} from "./chat.js";
import { stopRecog, setupTextVoice, teardownTextVoice } from "./recognition.js";
import { renderSetup, stopSidecarPolling } from "./setup.js";
import { refreshMeta } from "./docs.js";
import { openDetail } from "./history.js";

/* ============================ 服务端消息 ============================ */
export function handleServerMessage(msg) {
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
      // 本地语音默认半双工（bargeIn=off）：不向前端发送会取消当前回复的打断；
      // 仅当开启严格自动打断（bargeIn=auto）或非本地模式（realtime / 浏览器朗读）才主动 cancel。
      // 本地 PTT 模式：pressed key 已由服务端 abortCurrent 处理，前端不再发 interrupt（避免取消新一轮回答）。
      const allowBarge = !state.pttMode && (state.provider !== "local" || state.settings?.bargeIn === "auto");
      if (allowBarge) sendInterrupt(aid, playedMs);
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
      state.currentAudioResponseId = msg.responseId;
      if (state.textVoice) stopTts();
      refreshMic();
      return;
    }
    case "timing": {
      onTiming(msg.data);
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
    case "budget_exceeded": {
      const today = Number(msg.todayCostUsd || 0).toFixed(2);
      const budget = Number(msg.dailyBudgetUsd || 0).toFixed(2);
      const text = `今日预算已用完（$${today} / $${budget}），对话将自动结束。`;
      showBanner(text, "error", true);
      showToast(text);
      return;
    }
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

function onUsage(msg) {
  state.costUsd = msg.costUsd || 0;
  const costEl = $("sessCost");
  if (costEl) {
    if (state.costUsd > 0) { costEl.textContent = `≈ $${state.costUsd.toFixed(4)}`; costEl.classList.remove("hidden"); }
    else { costEl.textContent = ""; costEl.classList.add("hidden"); }
  }
  updateUsagePill(msg.todayMinutes, msg.todayCostUsd, msg.budgetExceeded);
  if (msg.budgetExceeded) {
    const pill = $("usagePill");
    if (pill) pill.title = "今日预算已用完，建议结束本次练习";
    showBanner("已超过今日预算上限：建议结束本次练习。", "", true);
  }
}

function onTiming(d) {
  const pill = $("latencyPill");
  if (!pill || !d) return;
  const f = (v) => (typeof v === "number" ? `${(v / 1000).toFixed(2)}s` : "—");
  const first = typeof d.firstAudioMs === "number" ? d.firstAudioMs : d.totalMs;
  if (typeof first === "number") pill.textContent = `⏱ 首响 ${(first / 1000).toFixed(1)}s`;
  pill.title = `说话结束→首块语音 ${f(first)}｜识别 ${f(d.asrMs)}｜模型首字 ${f(d.ttftMs)}｜首句切分 ${f(d.firstChunkMs)}｜端到端 ${f(d.totalMs)}`;
  pill.classList.remove("hidden");
}

function onReady(msg) {
  if (msg.effectiveProvider && msg.effectiveProvider !== state.provider) {
    state.provider = msg.effectiveProvider;
    if (state.provider === "text") {
      // 本地 sidecar 不可用时后端已回退为文字模式：切到浏览器语音输入 + 朗读
      teardownAudio();
      state.pttMode = false;
      setupTextVoice();
    }
  }
  state.pttMode = state.provider === "local";
  state.limitSec = msg.sessionLimitSec || 900;
  state.startedAt = Date.now();
  state.mock = !!msg.mock;
  $("sessTitle").textContent = `${flagOf(msg.targetLang)}  ${langName(msg.targetLang)}`;
  $("sessSub").textContent = state.pttMode ? "本地语音 · 按住说话，松开即答" : state.provider === "text" ? "文字语音模式 · 浏览器识别与朗读" : state.provider === "openai" ? "实时语音" : "语音对话";
  const micBtn = $("btnMic");
  if (micBtn) {
    micBtn.title = state.pttMode ? "按住说话，松开即答" : state.provider === "text" ? "开启 / 关闭浏览器语音识别" : "静音 / 取消静音";
    micBtn.setAttribute("aria-pressed", state.pttMode ? "false" : String(!!state.recogActive));
  }
  state.focus = msg.focus || [];
  state.docCoverage = msg.docCoverage || null;
  renderFocusBar();
  updateDocCov();
  clearInterval(state.timerId);
  state.timerId = setInterval(tickTimer, 500);
  tickTimer();
  refreshMic();
  $("transcript").querySelector(".empty")?.remove();
  if (state.textVoice) {
    showBanner("文字语音模式：点麦克风按钮开启浏览器语音识别（也可打字），AI 回复会自动朗读。", "", true);
  } else if (state.provider === "local") {
    showBanner("本地语音：按住说话，松开即答（Qwen3-ASR 识别；松开后先播接话词，再播放完整回答）。", "", true);
    loadFillers(msg.targetLang || state.settings?.targetLang || "es").catch(() => {});
  } else if (state.provider === "mock") {
    showBanner("模拟模式：仅文字对话，不会朗读。", "", true);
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
  armEndFallback("time_up", 90000);
}
function onUpstreamClosed(msg) {
  if (state.ended) return;
  state.stopping = true;
  state.pendingEndReason = "upstream";
  showBanner(`语音连接已断开${msg.code ? ` (${msg.code})` : ""}${msg.reason ? "：" + msg.reason : ""}，正在生成评估并保存记录…`, "error", true);
  armEndFallback("upstream", 90000);
}

/* ============================ 会话生命周期 ============================ */
function resetSessionUI() {
  stopTts();
  stopServerTts();
  stopRecog();
  $("transcript").innerHTML = '<p class="empty">正在连接口语陪练…</p>';
  $("coachList").innerHTML = '<p class="empty">对话开始后，这里会出现逐轮纠错、中文翻译和生词。</p>';
  updateLiveCaption("");
  $("endPanel").classList.add("hidden");
  $("endPanel").innerHTML = "";
  $("controls").classList.remove("hidden");
  $("typeInput").disabled = false;
  $("sessCost").textContent = "";
  $("sessCost").classList.add("hidden");
  $("timer").textContent = fmtTime(state.limitSec || 900);
  state.drafts = [];
  state.draftSeq = 0;
  state.turnCount = 0;
  state.turnTexts.clear();
  state.costUsd = 0;
  state.assistantPlaying = false;
  state.userSpeaking = false;
  state.currentAudioItemId = null;
  state.currentAudioResponseId = null;
  state.pttMode = false;
  state.pttHeld = false;
  $("latencyPill")?.classList.add("hidden");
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

export async function startSession() {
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
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    state.wsOpen = true;
    try { ws.send(JSON.stringify({ type: "start" })); } catch { /* ignore */ }
  };
  ws.onmessage = (ev) => {
    if (state.ws !== ws) return;
    if (ev.data instanceof ArrayBuffer) {
      // A+B: server → browser audio is a raw binary PCM16 LE frame
      if (window.__lpPtt && !window.__lpPtt.firstFrameAt) window.__lpPtt.firstFrameAt = performance.now();
      if (!state.ended && !state.stopping) playPcmBytes(new Uint8Array(ev.data), state.currentAudioResponseId);
      return;
    }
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

export function stopByUser() {
  if (state.ended || state.stopping) return;
  state.stopping = true;
  if (state.textVoice) { stopTts(); stopRecog(); }
  state.pendingEndReason = "user";
  showBanner("正在生成水平评估并保存记录…", "", true);
  if (state.ws?.readyState === 1) {
    try { state.ws.send(JSON.stringify({ type: "stop" })); } catch { /* ignore */ }
  }
  armEndFallback("user", 90000);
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
  const title = reason === "budget"
    ? "已达到今日预算上限"
    : reason === "time_up" ? "练习时间到" : reason === "upstream" ? "语音连接已断开" : reason === "closed" ? "连接已关闭" : "本次练习已结束";
  const budgetNote = reason === "budget" ? `<p>已达到今日预算上限，本次练习已自动结束。</p>` : "";
  const assessHtml = state.assessment
    ? `<div class="end-assess"><h4>水平评估</h4>${assessmentCardHtml(state.assessment, state.docCoverage)}</div>`
    : `<div class="end-assess"><h4>水平评估</h4><div class="assess-note">${esc(state.assessmentNote || "本次未生成水平评估。")}</div>${state.docCoverage ? coverageHtml(state.docCoverage) : ""}</div>`;
  el.innerHTML = `
    <h3>${esc(title)}</h3>
    ${budgetNote}
    <p>时长约 ${mins.toFixed(1)} 分钟 · 已保存 ${state.turnCount} 轮${state.costUsd > 0 ? ` · 本次费用 ≈ $${state.costUsd.toFixed(4)}` : ""}</p>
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

export function backToSetup() {
  state.startSeq += 1;
  closeWs();
  teardownAudio();
  teardownTextVoice();
  stopServerTts();
  stopSidecarPolling();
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

export function refreshTodayUsageLater() {
  setTimeout(() => refreshMeta({ quiet: true }), 600);
}

/* ============================ 对话输入 ============================ */
export function sendTypedText(text) {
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
