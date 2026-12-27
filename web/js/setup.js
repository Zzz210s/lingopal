// LingoPal · 设置页渲染 / 评分体系与等级 / 语言切换 / 文档选择 / sidecar 就绪轮询（ES module）
import { state, $, esc, fillSelect, showBanner, updateUsagePill, persistSettingsDebounced, profileOf, systemInfo, systemLabel, profileLabel } from "./core.js";
import { renderVoiceControls, refreshVoiceProfiles } from "./tts.js";

export function renderProviderInfo() {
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
export function renderSystems(lang, current) {
  const ids = state.meta.langs.find((x) => x.code === lang)?.systems || [];
  const items = ids.map((id) => {
    const s = systemInfo(id);
    return { value: id, label: s ? systemLabel(s) : id };
  });
  fillSelect($("selSystem"), items, current);
}
export function renderLevels(systemId, current) {
  const sys = systemInfo(systemId);
  const items = (sys?.levels || []).map((code) => ({ value: code, label: profileLabel(code) }));
  const val = items.some((i) => i.value === current) ? current : items[0]?.value || current;
  fillSelect($("selLevel"), items, val);
}
export function renderLevelCard() {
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
export function renderLangSeg() {
  const seg = $("segLang");
  if (!seg) return;
  const langs = state.meta?.langs || [];
  if (langs.length) {
    seg.innerHTML = langs
      .map((l) => `<button type="button" data-lang="${esc(l.code)}">${esc(l.native || l.name || l.code)}</button>`)
      .join("");
  }
  const cur = state.settings?.targetLang || "";
  for (const b of seg.querySelectorAll("button[data-lang]")) {
    b.classList.toggle("active", b.dataset.lang === cur);
  }
}
export function renderSetup() {
  const m = state.meta;
  const s = state.settings;
  if (!m || !s) return;
  renderProviderInfo();
  renderLangSeg();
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
  const vad = $("selVad");
  if (vad) {
    const v = String(s.vadSilenceMs || 350);
    if (![...vad.options].some((o) => o.value === v)) vad.add(new Option(`${v} 毫秒`, v));
    vad.value = v;
  }
  const tm = $("selTtsMode");
  if (tm) tm.value = s.ttsMode === "stream" ? "stream" : "whole";
  const bg = $("selBarge");
  if (bg) bg.value = s.bargeIn === "auto" ? "auto" : "off";
  renderVoiceControls();
  renderDocsPicker();
  updateScenarioHint();
}
export function renderVariants(lang, preferred) {
  const l = state.meta.langs.find((x) => x.code === lang);
  const items = (l?.variants || []).map((v) => ({ value: v.code, label: v.label }));
  const val = items.some((i) => i.value === preferred) ? preferred : l?.defaultVariant;
  fillSelect($("selVariant"), items, val);
}
export function updateScenarioHint() {
  const sc = state.meta?.scenarios?.find((x) => x.id === $("selScenario").value);
  $("scenarioHint").textContent = sc ? `${sc.openerZh}（${sc.hintEn}）` : "";
}
export function renderDocsPicker() {
  const sel = $("selDoc");
  const hint = $("docHint");
  const docs = state.meta?.docs || [];
  const items = [{ value: "", label: "不使用文档（自由对话）" }];
  for (const d of docs) {
    let label = d.title;
    if (d.status === "ready") label += `（${d.kp_count} 个知识点）`;
    else if (d.status === "failed") label += "（抽取失败）";
    else if (d.status === "queued") label += "（等待中…）";
    else label += "（处理中…）";
    items.push({ value: d.id, label });
  }
  fillSelect(sel, items, state.settings?.activeDocId || "");
  if (hint) {
    const cur = docs.find((d) => d.id === state.settings?.activeDocId);
    if (!docs.length) hint.textContent = "尚未上传文档。支持 PDF / DOCX / EPUB / PPTX / TXT / Markdown / SRT / VTT；音频 WAV/MP3/M4A/OGG/FLAC 需本地语音 sidecar 运行。上传后 AI 会抽取知识点并在对话中逐一巩固、结束时给出覆盖度。";
    else if (cur && cur.status === "ready") hint.textContent = `已选《${cur.title}》· ${cur.kp_count} 个知识点 · 已掌握 ${cur.coverage?.mastered || 0}/${cur.kp_count}。每轮最多带入 7 个未掌握知识点，AI 会自然融入对话。`;
    else if (cur && cur.status === "failed") hint.textContent = `《${cur.title}》抽取失败：${cur.error || "未知错误"}。可在“管理文档”中重试。`;
    else if (cur) hint.textContent = cur.status === "queued" ? `《${cur.title}》排队等待抽取…完成后会自动变为可选。` : `《${cur.title}》知识点抽取中…完成后会自动变为可选。`;
    else hint.textContent = "未选择文档：将进行自由对话。可在上方选择或上传文档。";
  }
}
export function onLangChange(lang) {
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
export function onSystemChange(systemId) {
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
export function onLevelChange(code) {
  state.settings.level = code;
  const prof = profileOf(code);
  if (prof?.system && prof.system !== state.settings.evalSystem) state.settings.evalSystem = prof.system;
  renderSetup();
  persistSettingsDebounced();
}

/* ============================ 本地语音 sidecar 自动就绪提示 ============================ */
let sidecarPollTimer = null;
let sidecarPollCount = 0;
export function stopSidecarPolling() {
  if (sidecarPollTimer) { clearInterval(sidecarPollTimer); sidecarPollTimer = null; }
  sidecarPollCount = 0;
}
export function startSidecarPolling() {
  stopSidecarPolling();
  sidecarPollTimer = setInterval(async () => {
    if (sidecarPollCount >= 24) { stopSidecarPolling(); return; }
    sidecarPollCount += 1;
    try {
      const res = await fetch("/api/meta");
      if (res.ok) {
        const meta = await res.json();
        state.meta = meta;
        state.voiceProfiles = meta.voiceProfiles || [];
        updateUsagePill(meta.today.minutes, meta.today.costUsd, !!meta.today.budgetExceeded);
        renderProviderInfo();
        if (meta.localVoice?.available) {
          stopSidecarPolling();
          try { await refreshVoiceProfiles(); } catch { /* ignore */ }
          renderSetup();
          showBanner(`本地语音已就绪：Qwen3-ASR 识别 + ${meta.localVoice?.ttsEngine || "kokoro"} 合成，对话模型 ${meta.coachModel}。`, "ok", true);
          return;
        }
      }
    } catch { /* ignore */ }
    if (sidecarPollCount >= 24) stopSidecarPolling();
  }, 5000);
}
