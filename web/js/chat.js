// LingoPal · 对话草稿 / 气泡 / 教练卡片 / 评估卡片 / 重点与覆盖度（ES module）
import { state, $, esc, transcriptEl, coachListEl, liveCaptionEl, systemInfo, systemLabel, profileLabel } from "./core.js";
import { speakBtnHtml } from "./tts.js";

/* ============================ 草稿 / 气泡渲染 ============================ */
export function newDraft(init = {}) {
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
export function findDraftByUserItem(itemId) {
  for (let i = state.drafts.length - 1; i >= 0; i--) if (state.drafts[i].userItemId === itemId) return state.drafts[i];
  return undefined;
}
export function findDraftByResponse(rid) {
  for (let i = state.drafts.length - 1; i >= 0; i--) if (state.drafts[i].responseId === rid) return state.drafts[i];
  return undefined;
}
export function clearEmptyHint() {
  transcriptEl.querySelector(".empty")?.remove();
}
export function ensureTurnEl(d) {
  if (!d.turnEl) {
    clearEmptyHint();
    d.turnEl = document.createElement("div");
    d.turnEl.className = "turn";
    transcriptEl.appendChild(d.turnEl);
  }
  return d.turnEl;
}
export function appendUserBubble(d, text) {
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
export function ensureAssistantBubble(d, text) {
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
export function scrollTranscript() {
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}
export function updateLiveCaption(text) {
  if (!text) { liveCaptionEl.classList.add("hidden"); liveCaptionEl.innerHTML = ""; return; }
  liveCaptionEl.classList.remove("hidden");
  liveCaptionEl.innerHTML = `<b>实时字幕</b> · ${esc(text)}`;
}

/* ============================ 教练卡片 ============================ */
export const TYPE_LABEL = { grammar: "语法", vocab: "用词", word_order: "语序", pronunciation_hint: "读音" };
export const SIGNAL_LABEL = { on: "符合目标水平", above: "略高于目标水平", below: "低于目标水平" };
export function coachCardHtml(report, opts = {}) {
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
export function coachCardEl(report, opts) {
  const el = document.createElement("article");
  el.className = "coach-card";
  el.innerHTML = coachCardHtml(report, opts);
  return el;
}

export function onCoach(turnId, report) {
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
export function onCoachError(turnId, message) {
  const pendingEl = coachListEl.querySelector(`.coach-card.pending[data-turn="${turnId}"]`);
  const el = document.createElement("article");
  el.className = "coach-card";
  el.dataset.turn = String(turnId ?? "");
  el.innerHTML = `<div class="head"><span>教练</span></div><div class="pending">纠错暂不可用：${esc(message)}</div>`;
  if (pendingEl) pendingEl.replaceWith(el);
  else coachListEl.prepend(el);
}

/* ============================ 水平评估卡片 ============================ */
export function confidenceLabel(c) {
  return c === "high" ? "高" : c === "low" ? "低" : "中";
}
export function coverageHtml(c) {
  if (!c || !c.total) return `<div class="cov-block"><div class="cov-head"><b>文档知识点覆盖</b> 0 个知识点</div></div>`;
  const pct = Math.round(((c.mastered || 0) / c.total) * 100);
  return `<div class="cov-block"><div class="cov-head"><b>文档知识点覆盖</b> ${c.mastered}/${c.total} 已掌握（${pct}%）</div><div class="cov-bar"><span style="width:${pct}%"></span></div><div class="cov-sub">学习中 ${c.learning || 0} · 未接触 ${c.unseen || 0}</div></div>`;
}
export function assessmentCardHtml(a, coverage) {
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
      `<div class="assess-badges"><span class="badge ${pass ? "pass" : "fail"}">${pass ? "达到目标水平" : "未达目标水平"}</span>` +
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

/* ============================ 文档重点 / 覆盖度 ============================ */
export function renderFocusBar() {
  const el = $("focusBar");
  const kps = state.focus || [];
  if (!kps.length) { el.classList.add("hidden"); el.innerHTML = ""; return; }
  el.classList.remove("hidden");
  el.innerHTML = `<b>本次重点</b>${kps.map((k) => `<span class="focus-chip ${k.status >= 3 ? "done" : ""}" title="${esc(k.meaning_zh || k.kind || "")}">${esc(k.term)}</span>`).join("")}`;
}
export function updateDocCov() {
  const el = $("docCov");
  const c = state.docCoverage;
  if (!c || !c.total) { el.classList.add("hidden"); el.textContent = "文档覆盖 —"; return; }
  el.classList.remove("hidden");
  const pct = Math.round(((c.mastered || 0) / c.total) * 100);
  el.textContent = `文档覆盖 ${pct}% · ${c.mastered}/${c.total}`;
  el.title = `学习中 ${c.learning || 0} · 未接触 ${c.unseen || 0}`;
}

/* ============================ 轮次保存 ============================ */
export function onTurnSaved(msg) {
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
