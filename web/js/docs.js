// LingoPal · 文档库 / 文档选择 / 上传 / 抽取轮询 / meta 刷新（ES module）
import { state, $, esc, showToast, showBanner, fmtDate, updateUsagePill } from "./core.js";
import { renderSetup, renderProviderInfo, renderDocsPicker } from "./setup.js";

export function docStatusLabel(d) {
  if (d.status === "ready") return `就绪 · ${d.kp_count} 个知识点`;
  if (d.status === "failed") return `抽取失败${d.error ? "：" + d.error : ""}`;
  if (d.status === "queued") return "排队等待抽取…";
  if (d.status === "extracting") return `抽取中…（${d.progress_done}/${d.progress_total || "?"}）`;
  return "等待抽取…";
}
export function startDocsPolling() {
  if (state.docsPollTimer) return;
  const tick = async () => {
    try {
      const res = await fetch("/api/docs");
      if (res.ok) {
        const data = await res.json();
        if (state.meta) state.meta.docs = data.docs || [];
        const busy = (data.docs || []).some((d) => d.status === "pending" || d.status === "queued" || d.status === "extracting");
        renderDocsPicker();
        if ($("dlgDocs").open) renderDocsDialog();
        if (!busy) { clearInterval(state.docsPollTimer); state.docsPollTimer = null; refreshMeta({ quiet: true }); return; }
      }
    } catch { /* ignore */ }
  };
  state.docsPollTimer = setInterval(tick, 1200);
  tick();
}

export async function setActiveDoc(id) {
  const seq = (state.saveSeq = (state.saveSeq || 0) + 1);
  try {
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeDocId: id || "" }),
    });
    if (!res.ok) { showToast("设置保存失败"); return; }
    const data = await res.json();
    if (seq !== state.saveSeq) return;
    state.settings = data;
    renderDocsPicker();
    if ($("dlgDocs").open) renderDocsDialog();
    showToast(id ? "已设为本次巩固文档" : "已取消文档选择");
  } catch (e) { showToast("设置失败：" + (e?.message || e)); }
}

export async function uploadDocFile(file) {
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
    if (data.doc?.id && data.doc.status === "ready") await setActiveDoc(data.doc.id);
    else showToast("文档正在解析知识点，完成后可在上方下拉框选择", 3000);
    renderSetup();
    if ($("dlgDocs").open) renderDocsDialog();
    startDocsPolling();
  } catch (e) {
    showBanner("上传失败：" + (e?.message || e), "error", true);
  }
}

export function renderDocsDialog() {
  const list = $("docsList");
  if (!list) return;
  const docs = state.meta?.docs || [];
  if (!docs.length) {
    list.innerHTML = '<p class="empty">还没有文档。支持 PDF / DOCX / EPUB / PPTX / TXT / Markdown / SRT / VTT；音频 WAV/MP3/M4A/OGG/FLAC 需本地语音 sidecar 运行。</p>';
    return;
  }
  const active = state.settings?.activeDocId || "";
  list.innerHTML = docs
    .map((d) => {
      const busy = d.status === "pending" || d.status === "queued" || d.status === "extracting";
      const pct = d.progress_total ? Math.min(100, Math.round((d.progress_done / d.progress_total) * 100)) : 0;
      const isActive = d.id === active;
      const actions = [];
      if (d.status === "ready" && !isActive) actions.push(`<button class="ghost" data-act="use" data-id="${esc(d.id)}" type="button">设为巩固文档</button>`);
      if (isActive) actions.push(`<button class="ghost" data-act="unuse" data-id="${esc(d.id)}" type="button">取消选择</button>`);
      if (d.status === "failed") actions.push(`<button class="ghost" data-act="retry" data-id="${esc(d.id)}" type="button">重试抽取</button>`);
      actions.push(`<button class="ghost danger-text" data-act="del" data-id="${esc(d.id)}" type="button">删除</button>`);
      const statusText = d.status === "ready" ? "就绪" : d.status === "failed" ? "失败" : d.status === "queued" ? "等待中" : "处理中";
      const tagClass = d.status === "queued" ? "tag queued" : "tag";
      return `<div class="doc-row">
        <div class="doc-main">
          <div><b>${esc(d.title)}</b> <span class="${tagClass}">${esc(statusText)}</span></div>
          <div class="meta">${esc(docStatusLabel(d))} · ${Number(d.char_count || 0).toLocaleString()} 字 · 费用 ≈ $${Number(d.cost_usd || 0).toFixed(4)} · ${fmtDate(d.created_at)}</div>
          ${busy ? `<div class="cov-bar${d.status === "queued" ? " queued" : ""}"><span style="width:${pct}%"></span></div>` : ""}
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

export async function openDocs() {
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
      if ((data.docs || []).some((d) => d.status === "pending" || d.status === "queued" || d.status === "extracting")) startDocsPolling();
    }
  } catch { /* ignore */ }
}

export async function refreshMeta(opts = {}) {
  try {
    const res = await fetch("/api/meta");
    if (!res.ok) return;
    const meta = await res.json();
    state.meta = meta;
    state.voiceProfiles = meta.voiceProfiles || [];
    updateUsagePill(meta.today.minutes, meta.today.costUsd, !!meta.today.budgetExceeded);
    renderProviderInfo();
    if ((meta.docs || []).some((d) => d.status === "pending" || d.status === "queued" || d.status === "extracting")) startDocsPolling();
    if (!opts.quiet) renderSetup();
    else renderDocsPicker();
  } catch { /* ignore */ }
}
