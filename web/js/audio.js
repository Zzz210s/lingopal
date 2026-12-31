// LingoPal · 音频采集 / PCM 播放（ES module）
import { state, $, srSupported } from "./core.js";

/* ============================ 音频：base64 / PCM ============================ */
export function b64ToI16(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
}

export function ensurePlaybackCtx() {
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
    cancelledRespId: null,
    queue: [], // 起播前的小块合并队列（抖动缓冲）
    queueSamples: 0,
    startTimer: null,
    underruns: 0,
    fillerSrc: null,
  };
  state.audioReady = true;
  ctx.resume().catch(() => {});
  return state.audio;
}

export async function attachMic() {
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
  state.micMuted = false;
  for (const tr of stream.getTracks?.() || []) {
    try { tr.enabled = true; } catch { /* ignore */ }
  }
  applyMicMute();
  await a.ctx.resume().catch(() => {});
  state.micReady = true;
  state.audioError = null;
  refreshMic();
}

/** 播放上下文与麦克风采集解耦：没有麦克风权限也能听 AI 回复（可打字）。 */
export async function setupAudio() {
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

export function teardownAudio() {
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
    if (a.startTimer) clearTimeout(a.startTimer);
    a.queue = [];
    a.queueSamples = 0;
    a.pending = [];
    a.chunks = [];
    if (a.node) { try { a.node.port.onmessage = null; } catch { /* ignore */ } }
    for (const s of a.sources) { try { s.onended = null; s.stop(); } catch { /* ignore */ } }
    a.sources.clear();
    a.node?.disconnect();
    a.src?.disconnect();
    a.sink?.disconnect();
    for (const tr of a.stream?.getTracks?.() || []) {
      try { tr.enabled = true; } catch { /* ignore */ }
      try { tr.stop(); } catch { /* ignore */ }
    }
    a.ctx?.close?.();
  } catch { /* ignore */ }
  refreshMic();
}

/* ============================ 麦克风静音 / 电平 ============================ */
export function applyMicMute() {
  const stream = state.audio?.stream;
  if (!stream?.getTracks) return;
  for (const tr of stream.getTracks()) {
    try { tr.enabled = !state.micMuted; } catch { /* ignore */ }
  }
}

export function onMicBuffer(ab) {
  if (state.micMuted || state.ended || state.stopping || !state.session) return;
  const i16 = new Int16Array(ab);
  let sum = 0;
  for (let i = 0; i < i16.length; i++) { const v = i16[i] / 32768; sum += v * v; }
  const rms = Math.sqrt(sum / i16.length);
  updateMicLevel(rms);
  if (state.pttMode && !state.pttHeld) return; // push-to-talk: only stream audio while the button is held
  if ((state.ws && state.ws.readyState === 1) && !state.micMuted) {
    // A+B: audio goes upstream as raw binary PCM16 LE frames (no base64/set JSON overhead)
    state.ws.send(new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength));
  }
  // 本地打断兜底（默认关闭，仅当设置“严格自动打断” bargeIn=auto 时生效）：
  // AI 播报中持续大声说话约 300ms 才触发，避免扬声器回声/噪声把语音误打断。
  const bargeOn = state.settings?.bargeIn === "auto";
  const thr = state.textVoice ? 0.085 : 0.12;
  const need = state.textVoice ? 12 : 15;
  if (bargeOn && rms > thr && (state.audio?.playing || (state.assistantPlaying && state.textVoice))) {
    state.bargeChunks += 1;
    if (state.bargeChunks >= need && Date.now() - state.bargeGuardAt > 800) triggerLocalInterrupt();
  } else {
    state.bargeChunks = 0;
  }
}

export function updateMicLevel(rms) {
  const lvl = Math.min(1, rms * 6);
  $("btnMic").style.setProperty("--level", lvl.toFixed(3));
}

export function playPcm(b64, rid) {
  playSamples(b64ToI16(b64), rid);
}

/** A+B: play binary PCM16 LE bytes received from the server (lowest latency path) */
export function playPcmBytes(bytes, rid) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!u8.length) return;
  const copy = u8.slice();
  playSamples(new Int16Array(copy.buffer, 0, Math.floor(copy.length / 2)), rid);
}

/* —— E: 本地接话词（预合成短词 wav）——在用户松开按键的瞬间给首声反馈 —— */
export async function loadFillers(lang) {
  const list = state.meta?.fillers?.[lang] || [];
  const a = ensurePlaybackCtx();
  const out = [];
  for (const url of list) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const buf = await res.arrayBuffer();
      out.push(await a.ctx.decodeAudioData(buf));
    } catch { /* ignore individual filler */ }
  }
  state.fillers = state.fillers || {};
  state.fillers[lang] = out;
  return out.length;
}

export function playFiller(lang) {
  const a = state.audio;
  const list = state.fillers?.[lang] || [];
  if (!a || !list.length || a.ctx.state !== "running") return;
  if (a.fillerSrc) { try { a.fillerSrc.stop(); } catch { /* ignore */ } a.fillerSrc = null; }
  const buf = list[Math.floor(Math.random() * list.length)];
  const src = a.ctx.createBufferSource();
  src.buffer = buf;
  src.connect(a.ctx.destination);
  try { src.start(a.ctx.currentTime + 0.005); } catch { return; }
  a.fillerSrc = src;
  src.onended = () => { if (a.fillerSrc === src) a.fillerSrc = null; };
}

/* —— 播放调度（P+Q）：首包预缓冲 + 小碎块合并 + 晚到重锚，避免欠载/卡顿 —— */
const PREBUFFER_SEC = 0.12; // 首包不足 120ms 时先攒一小会儿再起播（大首包立即起播，不增延迟）
const MAX_PREBUFFER_WAIT_MS = 90;
const START_LEAD_SEC = 0.03; // 起播提前量
const MIN_LEAD_SEC = 0.015; // 相邻块至少要有 15ms 提前量，否则视为晚到
const GAP_CUSHION_SEC = 0.045; // 晚到块重锚时的缓冲垫

function mergeI16(list) {
  let total = 0;
  for (const x of list) total += x.length;
  const out = new Int16Array(total);
  let off = 0;
  for (const x of list) { out.set(x, off); off += x.length; }
  return out;
}

function stopSources(a) {
  if (a.fillerSrc) { try { a.fillerSrc.stop(); } catch { /* ignore */ } a.fillerSrc = null; }
  for (const s of a.sources) {
    s.onended = null;
    try { s.stop(); } catch { /* ignore */ }
  }
  a.sources.clear();
  a.chunks = [];
}

function scheduleChunk(a, i16, fresh) {
  const buf = a.ctx.createBuffer(1, i16.length, 24000);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
  const src = a.ctx.createBufferSource();
  src.buffer = buf;
  src.connect(a.ctx.destination);
  const now = a.ctx.currentTime;
  let at;
  if (fresh || !a.nextTime) {
    at = now + START_LEAD_SEC;
  } else if (a.nextTime >= now + MIN_LEAD_SEC) {
    at = a.nextTime;
  } else {
    // 晚到：立即从当前时刻+缓冲垫起播，而不是无缝撞在 now 上造成断裂/爆音
    a.underruns += 1;
    at = now + GAP_CUSHION_SEC;
  }
  const dur = buf.duration;
  a.nextTime = at + dur;
  a.playing = true;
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
  src.start(at);
  state.assistantPlaying = true;
  refreshMic();
}

function startQueued(a) {
  if (a.startTimer) { clearTimeout(a.startTimer); a.startTimer = null; }
  if (!a.queue.length) return;
  const merged = mergeI16(a.queue);
  a.queue = [];
  a.queueSamples = 0;
  scheduleChunk(a, merged, true);
}

function playSamples(i16, rid) {
  const a = state.audio;
  if (!a) return;
  if (a.ctx.state !== "running") {
    a.pending.push([i16, rid]);
    a.ctx.resume().catch(() => {});
    if (!a.pendingTimer) {
      const tryFlush = () => {
        a.pendingTimer = null;
        if (a.ctx.state === "running" && a.pending.length) {
          const p = a.pending;
          a.pending = [];
          for (const [s, r] of p) playSamples(s, r);
        } else if (a.pending.length) {
          a.pendingTimer = setTimeout(tryFlush, 120);
        }
      };
      a.pendingTimer = setTimeout(tryFlush, 120);
    }
    return;
  }
  if (!i16.length) return;
  if (rid && rid === a.cancelledRespId) return;
  if (rid && rid !== a.respId) {
    // 新的回复：停掉上一段尚在排程的残留音频，避免两段语音叠在一起
    a.cancelledRespId = null;
    if (a.playing || a.sources.size) stopSources(a);
    if (a.startTimer) { clearTimeout(a.startTimer); a.startTimer = null; }
    a.respId = rid;
    a.queue = [];
    a.queueSamples = 0;
    a.nextTime = 0;
    a.playing = false;
  }
  if (a.playing) {
    scheduleChunk(a, i16, false);
    return;
  }
  // 尚未起播：先攒到足够首缓冲或超时再起播
  a.queue.push(i16);
  a.queueSamples += i16.length;
  if (a.queueSamples / 24000 >= PREBUFFER_SEC) {
    startQueued(a);
    return;
  }
  if (!a.startTimer) {
    a.startTimer = setTimeout(() => { a.startTimer = null; startQueued(a); }, MAX_PREBUFFER_WAIT_MS);
  }
}

/** 停止所有已排程的播报，返回已播放的毫秒数（用于 conversation.item.truncate） */
export function flushPlayback() {
  const a = state.audio;
  let playedMs = 0;
  if (a) {
    if (a.startTimer) { clearTimeout(a.startTimer); a.startTimer = null; }
    if (a.pendingTimer) { clearTimeout(a.pendingTimer); a.pendingTimer = null; }
    a.queue = [];
    a.queueSamples = 0;
    a.pending = [];
    // 记住被取消的 responseId：服务端晚到的同一回复音频帧必须丢弃
    if (a.respId) a.cancelledRespId = a.respId;
    a.respId = null;
    a.nextTime = 0;
  }
  if (a && a.playing) {
    const T = a.ctx.currentTime;
    for (const c of a.chunks) {
      const s = Math.max(0, Math.min(T, c.end) - c.start);
      if (s > 0) playedMs += s * 1000;
    }
    stopSources(a);
    a.playing = false;
    a.nextTime = 0;
  }
  state.assistantPlaying = false;
  refreshMic();
  return playedMs;
}

export function sendInterrupt(itemId, playedMs) {
  if (state.ws?.readyState !== 1) return;
  const payload = { type: "interrupt" };
  if (itemId && playedMs > 0) payload.itemId = itemId;
  if (playedMs > 0) payload.audioEndMs = Math.max(1, Math.round(playedMs));
  state.ws.send(JSON.stringify(payload));
}

export function triggerLocalInterrupt() {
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

/* ============================ 麦克风状态 UI ============================ */
export function refreshMic() {
  applyMicMute();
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
  btn.classList.toggle("holding", !!state.pttHeld);
  if (state.pttMode) {
    if (state.pttHeld) hint.textContent = "正在听你说…松开立刻回答";
    else if (state.assistantPlaying) hint.textContent = "AI 在回答 · 按住说话可随时打断";
    else hint.textContent = "按住说话 · 松开立刻回答（也可在下方打字）";
    return;
  }
  if (state.micMuted) hint.textContent = "已静音 · 点击恢复";
  else if (state.userSpeaking) hint.textContent = "正在听你说…";
  else if (state.assistantPlaying) hint.textContent = "AI 在说 · 直接开口可打断";
  else hint.textContent = state.provider === "local" ? "点一下静音 · 直接开口说话（Qwen3-ASR 识别）" : "点一下静音 · 直接开口说话";
}
