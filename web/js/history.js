// LingoPal · 练习记录 / 详情 / 生词本 / 搜索分页 / 备份导入导出（ES module）
import { state, $, esc, showToast, langName, variantLabel, profileLabel, scenarioLabel, systemShort, modeLabel, fmtDate } from "./core.js";
import { assessmentCardHtml, coverageHtml, coachCardHtml } from "./chat.js";
import { speakBtnHtml } from "./tts.js";
import { renderSetup } from "./setup.js";
import { refreshMeta } from "./docs.js";

const HIST_PAGE_SIZE = 30;
let histOffset = 0;
let histTotal = 0;
let histHasMore = false;
let histSeq = 0;

function historyItemHtml(s) {
  const title = `${langName(s.target_lang)} · ${variantLabel(s.target_lang, s.variant)} · ${profileLabel(s.level)}${s.eval_system ? "（" + systemShort(s.eval_system) + "）" : ""} · ${scenarioLabel(s.scenario)}`;
  const score = s.overall_score !== null && s.overall_score !== undefined
    ? ` · 评估 ${s.overall_score}${s.estimated_level ? "（" + s.estimated_level + "）" : ""}`
    : "";
  const meta = `${fmtDate(s.started_at)} · ${s.turn_count} 轮 · $${Number(s.cost_usd || 0).toFixed(4)}${score}${s.status === "ended" ? "" : " · " + esc(s.status)}`;
  return `<div class="hist-item" data-id="${esc(s.id)}">
    <div><div><b>${esc(title)}</b></div><div class="meta">${esc(meta)}</div><div class="prev">${esc(s.preview || "（无文字）")}</div></div>
    <div class="meta">${esc(modeLabel(s.mode))} ▸</div>
  </div>`;
}

async function loadHistoryPage({ append = false, offset = 0 } = {}) {
  const list = $("historyList");
  const more = $("histMore");
  const count = $("histCount");
  if (!list) return false;
  const q = ($("histSearch")?.value || "").trim();
  const seq = ++histSeq;
  if (!append) {
    histOffset = 0;
    histHasMore = false;
    histTotal = 0;
    list.innerHTML = '<p class="empty">加载中…</p>';
    if (more) more.classList.add("hidden");
    if (count) count.textContent = "";
  }
  try {
    const res = await fetch(`/api/sessions?limit=${HIST_PAGE_SIZE}&offset=${offset}&q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (seq !== histSeq) return false;
    const sessions = data.sessions || [];
    const total = typeof data.total === "number" ? data.total : (append ? histTotal : sessions.length);
    histTotal = total;
    histHasMore = data.hasMore !== undefined ? !!data.hasMore : (offset + sessions.length < total);
    histOffset = offset;
    const html = sessions.map(historyItemHtml).join("");
    if (append) {
      const emptyEl = list.querySelector(".empty");
      if (emptyEl && sessions.length) emptyEl.remove();
      list.insertAdjacentHTML("beforeend", html);
    } else if (!sessions.length) {
      list.innerHTML = `<p class="empty">${q ? "没有匹配的记录" : "还没有练习记录。"}</p>`;
    } else {
      list.innerHTML = html;
    }
    if (count) count.textContent = `共 ${histTotal} 条`;
    if (more) more.classList.toggle("hidden", !histHasMore);
    return true;
  } catch (e) {
    if (seq !== histSeq) return false;
    if (!append) {
      list.innerHTML = `<p class="empty">加载失败：${esc(e?.message || e)}</p>`;
      if (count) count.textContent = "";
    } else {
      showToast("加载更多失败：" + (e?.message || e));
    }
    if (more) more.classList.add("hidden");
    return false;
  }
}

export async function openHistory() {
  const dlg = $("dlgHistory");
  if (!dlg.open) dlg.showModal();
  await loadHistoryPage({ append: false, offset: 0 });
}
export async function searchHistory() {
  if (!$("dlgHistory").open) return;
  await loadHistoryPage({ append: false, offset: 0 });
}
export async function loadMoreHistory() {
  if (!histHasMore) return;
  await loadHistoryPage({ append: true, offset: histOffset + HIST_PAGE_SIZE });
}

export function exportBackup() {
  window.location.href = "/api/export";
}

export async function importBackupFile(file) {
  if (!file) return;
  let text;
  try {
    text = await file.text();
  } catch (e) {
    showToast("读取备份文件失败：" + (e?.message || e));
    return;
  }
  try {
    JSON.parse(text);
  } catch {
    showToast("备份文件不是有效 JSON");
    return;
  }
  if (!confirm("将合并导入备份（先自动备份当前数据库）。继续？")) return;
  try {
    const res = await fetch("/api/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: text,
    });
    let data = {};
    try { data = await res.json(); } catch { /* ignore */ }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const imported = data.imported || {};
    const parts = Object.entries(imported).map(([k, v]) => `${k} ${v}`);
    showToast(`已导入：${parts.join(" · ") || "完成"}`, 3500);
    try {
      const sres = await fetch("/api/settings");
      if (sres.ok) state.settings = await sres.json();
    } catch { /* ignore */ }
    await refreshMeta({ quiet: false });
    renderSetup();
    await openHistory();
  } catch (e) {
    showToast("导入失败：" + (e?.message || e), 3500);
  }
}

export async function openDetail(id) {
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

export async function openVocab() {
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
