// LingoPal · 浏览器语音识别（ES module）
import { state, srSupported } from "./core.js";
import { refreshMic } from "./audio.js";
import { ttsLang, stopTts, loadTtsVoices } from "./tts.js";
import { newDraft, appendUserBubble, updateLiveCaption } from "./chat.js";

export function stopRecog() {
  state.recogActive = false;
  state.recogInterim = "";
  state.userSpeaking = false;
  const r = state.recog;
  state.recog = null;
  if (r) { try { r.onresult = r.onend = r.onerror = null; r.stop(); } catch { /* ignore */ } }
  updateLiveCaption("");
  refreshMic();
}
export function startRecog() {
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
export function setupTextVoice() {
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
export function teardownTextVoice() {
  state.textVoice = false;
  stopTts();
  stopRecog();
  state.micReady = false;
  state.recogError = null;
}
export function sendSpokenText(text) {
  const t = String(text || "").trim();
  if (!t) return;
  if (state.ended || state.stopping) return;
  if (!state.ws || state.ws.readyState !== 1) return;
  const d = newDraft({ typed: true, userItemId: `speech-${Date.now()}`, userText: t, done: false });
  appendUserBubble(d, t);
  state.ws.send(JSON.stringify({ type: "user_text", text: t.slice(0, 500) }));
}
