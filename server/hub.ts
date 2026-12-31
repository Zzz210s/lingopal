import type { WebSocket } from "ws";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import * as db from "./db.ts";
import {
  type AppConfig,
  estimateRealtimeCost,
  estimateTranscribeCost,
  resolveProvider,
} from "./config.ts";
import { buildInstructions, buildCompactInstructions, resolveLevelProfile, LANGS, type LangCode } from "./prompt.ts";
import { ensureLocalLlm } from "./localLlm.ts";
import { log, logError } from "./logger.ts";
import { isBudgetExceeded } from "./budget.ts";
import { rankFocusKps } from "./retrieval.ts";
import { OpenAIRealtimeAdapter } from "./adapters/openai.ts";
import { MockAdapter } from "./adapters/mock.ts";
import { TextChatAdapter } from "./adapters/textchat.ts";
import { LocalVoiceAdapter } from "./adapters/local.ts";
import { sidecarHealth, sidecarReady } from "./tts.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const SIDECAR_WAIT_MS = 150000;
import { runCoach, type CoachResult } from "./coach.ts";
import { mockAssessment, runAssessment } from "./assess.ts";
import type { AdapterEvent, VoiceAdapter } from "./adapters/types.ts";

interface Draft {
  seq: number;
  userItemId?: string;
  userText?: string;
  typedText?: string;
  assistantText: string;
  responseId?: string;
  assistantItemId?: string;
  done: boolean;
  interrupted: boolean;
  responseStatus?: string;
  audioMs: number;
  finalized?: boolean;
  waitTimer?: NodeJS.Timeout;
  speechStartedAt?: number;
  speechStoppedAt?: number;
  createdAt: number;
}

const MOCK_COACH: CoachResult = {
  report: {
    corrections: [],
    translation_zh: "（模拟模式：配置 OPENAI_API_KEY 后启用文字教练层）",
    new_vocab: [],
    next_hint_zh: "在 .env 填入 OPENAI_API_KEY 并重启，即可启用真实语音与纠错。",
  },
  costUsd: 0,
};

const activeHandlers = new Map<string, (reason: string) => void>();
const activeSockets = new Map<string, WebSocket>();
const pendingFinish = new Set<Promise<void>>();

export function isVoiceActive(sessionId: string): boolean {
  return activeHandlers.has(sessionId);
}

export function endVoiceSession(sessionId: string, reason = "user"): boolean {
  const h = activeHandlers.get(sessionId);
  if (!h) return false;
  h(reason);
  return true;
}

export function closeAllVoiceSessions(): void {
  for (const ws of activeSockets.values()) {
    try {
      ws.close(1001, "server shutting down");
    } catch {
      /* ignore */
    }
  }
  activeSockets.clear();
}

export function activeVoiceCount(): number {
  return activeHandlers.size;
}

export async function waitForPendingSessions(timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (pendingFinish.size) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([...pendingFinish]).then(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, remaining);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (Date.now() >= deadline) return pendingFinish.size === 0;
  }
  return true;
}

export async function closeAllVoiceSessionsGracefully(timeoutMs = 6000): Promise<void> {
  for (const id of [...activeHandlers.keys()]) {
    try {
      endVoiceSession(id, "shutdown");
    } catch (err) {
      logError("hub", err, { sessionId: id, stage: "shutdown" });
    }
  }
  const drained = await waitForPendingSessions(timeoutMs);
  if (!drained) {
    log("warn", "hub", "等待会话保存超时，将强制关闭连接", { timeoutMs });
    closeAllVoiceSessions();
  }
}

export function handleVoiceConnection(ws: WebSocket, sessionId: string, cfg: AppConfig): void {
  const session = db.getSessionRow(sessionId);
  if (!session) {
    ws.send(JSON.stringify({ type: "error", message: "会话不存在" }));
    ws.close(4404, "session not found");
    return;
  }
  if (session.status === "ended" || session.ended_at) {
    ws.send(JSON.stringify({ type: "error", message: "会话已结束，请开始新会话", code: "session_ended" }));
    ws.close(4409, "session ended");
    return;
  }
  if (activeHandlers.has(sessionId)) {
    ws.send(JSON.stringify({ type: "error", message: "该会话已有活动连接", code: "session_busy" }));
    ws.close(4409, "session busy");
    return;
  }
  const settings = db.getSettings(db.defaultSettings(cfg.voice, cfg.speed));
  let adapter: VoiceAdapter | null = null;
  let effectiveProvider: "mock" | "text" | "local" | "openai" = "text";
  let started = false;
  let closed = false;
  let finishing = false;
  let budgetTriggered = false;
  let focusGen = 0;
  const pendingCoach = new Set<Promise<void>>();
  const queuedMessages: Record<string, unknown>[] = [];
  const provider: "mock" | "text" | "local" | "openai" =
    session.provider === "openai" || session.provider === "text" || session.provider === "local" || session.provider === "mock"
      ? session.provider
      : resolveProvider(cfg);
  const sessionLimitMs = Math.max(1, settings.sessionMinutes) * 60 * 1000;
  const lang = (session.target_lang in LANGS ? session.target_lang : "en") as LangCode;
  const docId = session.doc_id || "";
  const profile = resolveLevelProfile(lang, session.level, session.eval_system || undefined);
  let readyAt = 0;
  let timer: NodeJS.Timeout | null = null;
  let draftSeq = 0;
  const drafts: Draft[] = [];
  const pendingUserTexts = new Map<string, string>();
  const recentTurns: { role: string; text: string }[] = [];
  let costUsd = 0;
  let speechAudioMs = 0;
  let speechStartedAtMs = 0;
  let transcribeDisabled = false;
  let anyTranscript = false;
  const levelSignals = { on: 0, above: 0, below: 0 };
  let focusKps = docId ? db.getKpWindow(docId, 7) : [];
  let focusIds = focusKps.map((k) => k.id);

  const send = (obj: Record<string, unknown>): void => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
  };

  function instructionsForWindow(): string {
    return buildInstructions({
      targetLang: lang,
      variant: session.variant,
      level: session.level,
      scenario: session.scenario,
      mode: session.mode as "immersion" | "scaffold",
      focusKps: focusKps.map((k) => ({
        id: k.id,
        term: k.term,
        kind: k.kind,
        meaningZh: k.meaning_zh,
        example: k.example,
      })),
    });
  }

  function focusPayload(): { id: number; term: string; kind: string; meaning_zh: string; status: number }[] {
    return focusKps.map((k) => ({ id: k.id, term: k.term, kind: k.kind, meaning_zh: k.meaning_zh, status: k.status }));
  }

  function trackPending(p: Promise<void>): Promise<void> {
    const tracked = p.then(
      () => {
        pendingFinish.delete(tracked);
      },
      (err: unknown) => {
        pendingFinish.delete(tracked);
        logError("hub", err, { sessionId, stage: "pending" });
      },
    );
    pendingFinish.add(tracked);
    return tracked;
  }

  async function refreshFocusWindow(): Promise<void> {
    if (!docId || closed) return;
    const gen = ++focusGen;
    const recentText = recentTurns
      .filter((t) => t.role === "user")
      .slice(-3)
      .map((t) => t.text)
      .join("\n");
    let next: Awaited<ReturnType<typeof rankFocusKps>>;
    try {
      next = await rankFocusKps(docId, { limit: 7, recentText });
    } catch (err) {
      logError("hub", err, { sessionId, stage: "refreshFocusWindow" });
      next = db.getKpWindow(docId, 7);
    }
    if (gen !== focusGen || closed) return;
    const nextIds = next.map((k) => k.id);
    const changed = nextIds.length !== focusIds.length || nextIds.some((id, i) => id !== focusIds[i]);
    if (!changed) return;
    const fresh = next.filter((k) => k.status === 0 || k.exposures === 0);
    const freshIds = new Set(fresh.map((k) => k.id));
    if (fresh.length) db.markKpIntroduced(fresh.map((k) => k.id));
    focusKps = next.map((k) =>
      freshIds.has(k.id) ? { ...k, status: Math.max(k.status, 1), exposures: k.exposures + 1 } : k,
    );
    focusIds = nextIds;
    try {
      adapter?.updateInstructions(instructionsForWindow());
    } catch (err) {
      logError("hub", err, { sessionId, stage: "updateInstructions" });
    }
    send({ type: "focus", kps: focusPayload(), coverage: db.getDocCoverage(docId) });
  }

  function sendDocProgress(): void {
    if (!docId) return;
    send({ type: "doc_progress", coverage: db.getDocCoverage(docId), focus: focusPayload() });
  }

  function checkBudgetExceeded(today = db.todayUsage()): void {
    if (budgetTriggered || closed || finishing) return;
    if (!activeHandlers.has(sessionId)) return;
    if (!isBudgetExceeded(today.costUsd, settings.dailyBudgetUsd)) return;
    budgetTriggered = true;
    const todayCostUsd = Math.round(today.costUsd * 1e4) / 1e4;
    send({ type: "budget_exceeded", dailyBudgetUsd: settings.dailyBudgetUsd, todayCostUsd });
    log("info", "hub", "今日预算已超限，结束会话", {
      sessionId,
      todayCostUsd,
      dailyBudgetUsd: settings.dailyBudgetUsd,
    });
    queueMicrotask(() => {
      if (!closed && !finishing) void finishSession("budget");
    });
  }

  function sendUsage(): void {
    const today = db.todayUsage();
    send({
      type: "usage",
      costUsd: Math.round(costUsd * 1e6) / 1e6,
      todayMinutes: Math.round(today.minutes * 10) / 10,
      todayCostUsd: Math.round(today.costUsd * 1e4) / 1e4,
      dailyBudgetUsd: settings.dailyBudgetUsd,
      dailyMinutes: settings.dailyMinutes,
      budgetExceeded: isBudgetExceeded(today.costUsd, settings.dailyBudgetUsd),
    });
    checkBudgetExceeded(today);
  }

  function newDraft(init: Partial<Draft> = {}): Draft {
    const d: Draft = {
      seq: ++draftSeq,
      assistantText: "",
      done: false,
      interrupted: false,
      audioMs: 0,
      createdAt: Date.now(),
      ...init,
    };
    drafts.push(d);
    if (drafts.length > 80) {
      let removed = 0;
      for (let i = 0; i < drafts.length && removed < 20; ) {
        if (drafts[i].finalized && i < drafts.length - 40) {
          drafts.splice(i, 1);
          removed++;
        } else {
          i++;
        }
      }
    }
    return d;
  }

  function findDraftByUser(itemId: string): Draft | undefined {
    for (let i = drafts.length - 1; i >= 0; i--) {
      const d = drafts[i];
      if (d.userItemId === itemId) return d;
    }
    return undefined;
  }

  function findDraftByResponse(responseId: string): Draft | undefined {
    for (let i = drafts.length - 1; i >= 0; i--) {
      const d = drafts[i];
      if (d.responseId === responseId) return d;
    }
    return undefined;
  }

  function latestOpenDraft(): Draft | undefined {
    for (let i = drafts.length - 1; i >= 0; i--) {
      const d = drafts[i];
      if (!d.finalized && !d.done) return d;
    }
    return undefined;
  }

  function addCost(usd: number): void {
    if (!Number.isFinite(usd) || usd <= 0) return;
    costUsd += usd;
    db.addCost(sessionId, usd);
    checkBudgetExceeded();
  }

  function maybeFinalize(d: Draft): void {
    if (d.finalized || !d.done) return;
    const hasUser = d.typedText !== undefined || d.userItemId !== undefined;
    if (hasUser && d.userText === undefined && d.typedText === undefined) {
      if (transcribeDisabled) {
        finalize(d);
        return;
      }
      if (!d.waitTimer) {
        d.waitTimer = setTimeout(() => {
          finalize(d);
        }, 12000);
      }
      return;
    }
    finalize(d);
  }

  function finalize(d: Draft): void {
    if (d.finalized) return;
    d.finalized = true;
    if (d.waitTimer) clearTimeout(d.waitTimer);

    const userText =
      d.typedText ??
      d.userText ??
      (d.userItemId && !transcribeDisabled ? "（未能识别）" : undefined);
    const assistantText = (d.assistantText || "").trim();
    // An opening/greeting draft cancelled before any text arrived (and with no
    // learner input) is not a real turn — don't persist an empty assistant row.
    if (userText === undefined && !assistantText) return;
    const idx = db.nextTurnIdx(sessionId);
    let userTurnId: number | undefined;
    let assistantTurnId: number | undefined;
    let curIdx = idx;
    if (userText !== undefined) {
      userTurnId = db.addTurn(sessionId, curIdx++, "user", userText, false, d.audioMs);
      recentTurns.push({ role: "user", text: userText });
    }
    if (assistantText || userText === undefined) {
      assistantTurnId = db.addTurn(sessionId, curIdx++, "assistant", assistantText, d.interrupted, 0);
      if (assistantText) recentTurns.push({ role: "assistant", text: assistantText });
    }
    while (recentTurns.length > 8) recentTurns.shift();

    if (session.provider === "openai" && d.audioMs > 0) {
      addCost(estimateTranscribeCost(d.audioMs));
    }

    send({
      type: "turn_saved",
      turnId: userTurnId ?? assistantTurnId ?? null,
      userTurnId: userTurnId ?? null,
      assistantTurnId: assistantTurnId ?? null,
      userText: userText ?? null,
      assistantText,
      interrupted: d.interrupted,
    });
    sendUsage();

    const turnId = userTurnId ?? assistantTurnId;
    if (userText !== undefined && userText !== "（未能识别）" && turnId) {
      const ctx = recentTurns.slice(-6, -2);
      const focusSnapshot = focusKps.map((k) => ({
        id: k.id,
        term: k.term,
        kind: k.kind,
        meaningZh: k.meaning_zh,
        example: k.example,
      }));
      if (!cfg.openaiApiKey) {
        db.addCoach(sessionId, turnId, userText, MOCK_COACH.report);
        setTimeout(() => {
          if (!closed) send({ type: "coach", turnId: turnId!, data: MOCK_COACH.report });
        }, 300);
      } else {
        const task = runCoach(
          {
            targetLang: lang,
            variant: session.variant,
            level: session.level,
            evalSystem: session.eval_system || profile.system,
            scenario: session.scenario,
            mode: session.mode,
            learnerText: userText,
            assistantText,
            history: ctx,
            focusKps: focusSnapshot,
          },
          cfg,
        )
          .then((res) => {
            db.addCoach(sessionId, turnId, userText, res.report);
            for (const v of res.report.new_vocab) {
              db.addVocab(v.term, session.target_lang, v.pos, v.meaning_zh, v.example);
            }
            addCost(res.costUsd);
            if (res.report.level_signal && res.report.level_signal in levelSignals) {
              levelSignals[res.report.level_signal] += 1;
            }
            if (docId && res.report.kp_used && res.report.kp_used.length) {
              db.recordKpUsage(docId, sessionId, res.report.kp_used);
              void refreshFocusWindow();
            }
            if (!closed) {
              send({ type: "coach", turnId, data: res.report });
              sendUsage();
              sendDocProgress();
            }
          })
          .catch((err: unknown) => {
            logError("hub", err, { sessionId, stage: "coach" });
            if (!closed) send({ type: "coach_error", turnId, message: err instanceof Error ? err.message : String(err) });
          });
        pendingCoach.add(task);
        void task.finally(() => pendingCoach.delete(task));
      }
    }
    if (docId) void refreshFocusWindow();
  }

  async function assessAndSave(): Promise<{ data: db.AssessmentPayload | null; skipped?: string }> {
    const detail = db.getSessionDetail(sessionId);
    if (!detail) return { data: null, skipped: "会话不存在" };
    const userTurns = detail.turns.filter((t) => t.role === "user" && t.text && t.text !== "（未能识别）").length;
    if (!userTurns) return { data: null, skipped: "本会话没有可评估的学习者发言" };
    if (!cfg.openaiApiKey) {
      const payload = mockAssessment(profile, levelSignals, userTurns);
      db.addAssessment(sessionId, profile.system, profile.code, payload);
      return { data: payload };
    }
    try {
      const res = await runAssessment(sessionId, cfg);
      addCost(res.costUsd);
      return { data: res.payload };
    } catch (err) {
      // The model call may have been billed even though parsing failed.
      const billed = (err as { costUsd?: number })?.costUsd;
      if (typeof billed === "number" && billed > 0) addCost(billed);
      throw err;
    }
  }

  async function doFinish(reason: string): Promise<void> {
    finishing = true;
    if (timer) clearTimeout(timer);
    timer = null;
    try { adapter?.close(); } catch (err) { logError("hub", err, { sessionId, stage: "close_adapter" }); }
    for (const d of drafts) {
      if (!d.finalized) {
        d.done = true;
        finalize(d);
      }
    }
    db.endSession(sessionId, "ended");
    try {
      if (pendingCoach.size) await Promise.allSettled([...pendingCoach]);
      const { data, skipped } = await assessAndSave();
      if (data) {
        send({
          type: "assessment",
          data,
          system: profile.system,
          level: profile.code,
          doc_coverage: docId ? db.getDocCoverage(docId) : null,
        });
      } else {
        send({ type: "assessment_skipped", reason: skipped || "未生成评估" });
      }
    } catch (err) {
      logError("hub", err, { sessionId, stage: "assessment" });
      send({ type: "assessment_error", message: err instanceof Error ? err.message : String(err) });
    }
    sendUsage();
    send({ type: "session_ended", reason, doc_coverage: docId ? db.getDocCoverage(docId) : null });
    try { ws.close(1000, "session ended"); } catch { /* ignore */ }
  }

  function finishSession(reason: string): Promise<void> {
    if (finishing) return Promise.resolve();
    return trackPending(doFinish(reason));
  }

  function onAdapterEvent(ev: AdapterEvent): void {
    if (closed) return;
    switch (ev.type) {
      case "ready": {
        readyAt = Date.now();
        send({
          type: "ready",
          mock: ev.mock,
          model: ev.model,
          voice: ev.voice,
          sessionId,
          targetLang: session.target_lang,
          effectiveProvider,
          voiceMode: effectiveProvider === "local" ? "ptt" : effectiveProvider === "openai" ? "realtime" : "browser",
          sessionLimitSec: Math.round(sessionLimitMs / 1000),
          docId: docId || null,
          focus: focusPayload(),
          docCoverage: docId ? db.getDocCoverage(docId) : null,
        });
        timer = setTimeout(() => {
          if (closed || finishing) return;
          send({ type: "time_up" });
          void finishSession("time_up");
        }, sessionLimitMs);
        sendUsage();
        if (budgetTriggered && !finishing) {
          void finishSession("budget");
          return;
        }
        if (finishing) return;
        try { adapter?.begin(); } catch (err) { logError("hub", err, { sessionId, stage: "begin" }); }
        deliverQueued();
        return;
      }
      case "speech_started": {
        for (const old of drafts) {
          if (old.finalized || old.done || old.responseId) continue;
          if (old.userItemId && old.userItemId !== ev.itemId && old.speechStoppedAt) {
            old.done = true;
            finalize(old);
          }
        }
        for (const x of drafts) {
          if (x.responseId && !x.done && !x.finalized) x.interrupted = true;
        }
        let d = ev.itemId ? findDraftByUser(ev.itemId) : undefined;
        if (!d || d.finalized) {
          d = newDraft({ userItemId: ev.itemId || undefined, speechStartedAt: Date.now() });
        }
        d.speechStartedAt = Date.now();
        if (ev.itemId && pendingUserTexts.has(ev.itemId)) {
          d.userText = pendingUserTexts.get(ev.itemId);
          pendingUserTexts.delete(ev.itemId);
        }
        speechStartedAtMs = Date.now();
        speechAudioMs = 0;
        send({ type: "speech_started", itemId: ev.itemId });
        return;
      }
      case "speech_stopped": {
        let d = ev.itemId ? findDraftByUser(ev.itemId) : undefined;
        if (d && d.finalized) {
          speechStartedAtMs = 0;
          speechAudioMs = 0;
          send({ type: "speech_stopped", itemId: ev.itemId });
          return;
        }
        if (!d) d = newDraft({ userItemId: ev.itemId || undefined });
        if (ev.itemId && pendingUserTexts.has(ev.itemId)) {
          d.userText = pendingUserTexts.get(ev.itemId);
          pendingUserTexts.delete(ev.itemId);
        }
        d.audioMs = speechAudioMs;
        d.speechStoppedAt = Date.now();
        speechAudioMs = 0;
        speechStartedAtMs = 0;
        send({ type: "speech_stopped", itemId: ev.itemId });
        maybeFinalize(d);
        return;
      }
      case "user_transcript_delta": {
        const d = findDraftByUser(ev.itemId);
        if (d) anyTranscript = true;
        send({ type: "user_transcript_delta", itemId: ev.itemId, delta: ev.delta });
        return;
      }
      case "user_transcript": {
        anyTranscript = true;
        let d = findDraftByUser(ev.itemId);
        if (!d) {
          d = newDraft({ userItemId: ev.itemId });
        }
        d.userText = ev.text;
        send({ type: "user_transcript", itemId: ev.itemId, text: ev.text });
        maybeFinalize(d);
        return;
      }
      case "transcript_failed": {
        send({ type: "transcript_failed", itemId: ev.itemId, message: ev.message });
        const d = findDraftByUser(ev.itemId);
        if (d) {
          d.userText = "（未能识别）";
          maybeFinalize(d);
        }
        return;
      }
      case "response_started": {
        let d = ev.responseId ? findDraftByResponse(ev.responseId) : undefined;
        if (!d) {
          for (let i = drafts.length - 1; i >= 0; i--) {
            const x = drafts[i];
            if (!x.finalized && !x.done && !x.responseId && (x.userItemId || x.typedText !== undefined)) {
              d = x;
              break;
            }
          }
          if (!d) d = latestOpenDraft() || newDraft();
          if (ev.responseId) d.responseId = ev.responseId;
        }
        send({ type: "response_started", responseId: ev.responseId });
        return;
      }
      case "audio_delta": {
        let d = findDraftByResponse(ev.responseId);
        if (d && !d.assistantItemId) d.assistantItemId = ev.itemId;
        // Binary frame: raw 24 kHz PCM16 little-endian (A+B latency: no base64 inflation).
        if (ws.readyState === ws.OPEN) {
          if (ev.pcm && ev.pcm.length) ws.send(ev.pcm);
          else if (ev.b64) ws.send(Buffer.from(ev.b64, "base64"));
        }
        return;
      }
      case "timing": {
        send({ type: "timing", data: ev.data });
        console.log(`[timing] ${JSON.stringify(ev.data)}`);
        return;
      }
      case "assistant_transcript_delta": {
        let d = findDraftByResponse(ev.responseId);
        if (!d) {
          d = newDraft({ responseId: ev.responseId });
        }
        d.assistantText += ev.delta;
        if (!d.assistantItemId) d.assistantItemId = ev.itemId;
        send({
          type: "assistant_transcript_delta",
          responseId: ev.responseId,
          itemId: ev.itemId,
          delta: ev.delta,
        });
        return;
      }
      case "assistant_transcript_done": {
        let d = findDraftByResponse(ev.responseId);
        if (!d) d = newDraft({ responseId: ev.responseId });
        if (ev.text && ev.text.trim()) d.assistantText = ev.text;
        send({ type: "assistant_transcript_done", responseId: ev.responseId, itemId: ev.itemId, text: ev.text });
        return;
      }
      case "response_done": {
        let d = findDraftByResponse(ev.responseId);
        if (!d) {
          d = latestOpenDraft();
          if (d) d.responseId = ev.responseId;
          else d = newDraft({ responseId: ev.responseId });
          d.responseId = ev.responseId;
        }
        d.done = true;
        d.responseStatus = ev.status;
        if (ev.transcript && ev.transcript.trim().length > d.assistantText.length) {
          d.assistantText = ev.transcript;
        }
        if (ev.status === "completed") d.interrupted = false;
        else d.interrupted = true;
        if (session.provider === "openai") {
          addCost(estimateRealtimeCost(session.model, ev.usage as any));
        }
        send({
          type: "response_done",
          responseId: ev.responseId,
          status: ev.status,
          interrupted: d.interrupted,
        });
        sendUsage();
        maybeFinalize(d);
        return;
      }
      case "transcription_disabled": {
        transcribeDisabled = true;
        for (const d of drafts) {
          if (d.done && !d.finalized) maybeFinalize(d);
        }
        return;
      }
      case "notice": {
        send({ type: "notice", message: ev.message });
        return;
      }
      case "cost": {
        addCost(ev.usd);
        sendUsage();
        return;
      }
      case "error": {
        send({ type: "error", message: ev.message, code: ev.code });
        return;
      }
      case "closed": {
        if (closed) return;
        send({ type: "upstream_closed", code: ev.code, reason: ev.reason });
        void finishSession("upstream");
        return;
      }
    }
  }

  async function startUpstream(): Promise<void> {
    if (started || closed || finishing) return;
    started = true;
    effectiveProvider = provider;
    if (docId && focusKps.length) {
      db.markKpIntroduced(focusKps.map((k) => k.id));
    }
    const instructions = instructionsForWindow();
    const opts = {
      settings: {
        ...settings,
        targetLang: lang,
        evalSystem: profile.system,
        activeDocId: docId,
      },
      instructions,
      model: session.model,
      voice: session.voice,
      speed: session.speed,
      transcribeModel: cfg.transcribeModel,
      transcribeLanguages: cfg.transcribeLanguages,
      onEvent: onAdapterEvent,
    };
    const llmModel = (session.model || settings.llmModel || cfg.llmModel || cfg.coachModel).trim();
    if (provider === "mock") {
      adapter = new MockAdapter(opts);
      send({
        type: "notice",
        message: cfg.openaiApiKey
          ? "未配置实时语音 Key：语音为模拟模式（仅文字对话）；文字教练、评估、文档抽取已启用。"
          : "未配置 OPENAI_API_KEY：当前为模拟模式（仅文字可用，无真实语音与纠错）。",
      });
    } else if (provider === "text") {
      adapter = new TextChatAdapter({
        ...opts,
        apiKey: cfg.openaiApiKey,
        baseUrl: cfg.openaiBaseUrl,
        chatModel: llmModel,
      });
    } else if (provider === "local") {
      let health = await sidecarHealth(cfg.voiceSidecarUrl, 2500);
      // Sidecar is reachable but its models may still be warming up (cold start 1–2 min).
      // Keep the mic open and wait in the background rather than falling back to text.
      if (health?.ok && !sidecarReady(health)) {
        send({ type: "notice", message: "本地语音引擎正在预热（首次启动约 1–2 分钟），就绪后会立即开始对话…" });
        const deadline = Date.now() + SIDECAR_WAIT_MS;
        while (!closed && !finishing && health?.ok && !sidecarReady(health) && Date.now() < deadline) {
          await sleep(1500);
          health = await sidecarHealth(cfg.voiceSidecarUrl, 2500);
        }
        if (closed || finishing) return;
      }
      if (!health || !health.ok || !health.asr?.present || health.asr?.error || !sidecarReady(health)) {
        const reason = !health || !health.ok
          ? `本地语音服务未启动（${cfg.voiceSidecarUrl}）`
          : health.asr?.error
            ? `语音识别模型错误：${health.asr.error}`
            : !health.asr?.present
              ? `语音识别模型未下载（${health.asr?.model || "Qwen3-ASR"}）`
              : "本地语音引擎预热超时";
        send({ type: "notice", message: `${reason}，已回退为文字模式（浏览器朗读）。运行 voice\\start_voice.cmd 可启用本地语音。` });
        effectiveProvider = "text";
        adapter = new TextChatAdapter({
          ...opts,
          apiKey: cfg.openaiApiKey,
          baseUrl: cfg.openaiBaseUrl,
          chatModel: llmModel,
        });
      } else {
        // Ultra-low-latency plan D: local llama.cpp dialogue model (小脑) first, cloud Go as fallback.
        const localLlmOk = await ensureLocalLlm(cfg);
        let chatModel = llmModel;
        let chatBaseUrl = cfg.openaiBaseUrl;
        let chatApiKey = cfg.openaiApiKey;
        if (localLlmOk) {
          chatModel = cfg.localLlmModel;
          chatBaseUrl = cfg.localLlmUrl;
          chatApiKey = "local";
          opts.instructions = buildCompactInstructions(lang);
        } else if (!cfg.openaiApiKey) {
          send({ type: "notice", message: "本地对话模型未就绪，且未配置 OPENAI_API_KEY：无法生成回复。" });
        }
        const ttsEngine = (settings.ttsEngine || cfg.ttsEngine || "piper").toLowerCase();
        const ttsVoice = (settings.ttsVoice || cfg.ttsVoice || "").trim();
        let refWav: string | undefined;
        let modelDir: string | undefined;
        if (settings.voiceProfileId) {
          const vp = db.getVoiceProfile(settings.voiceProfileId);
          if (vp) {
            if (vp.ref_wav) refWav = vp.ref_wav;
            if (vp.model_dir) modelDir = vp.model_dir;
            if (vp.kind === "trained" && !refWav && vp.corpus_dir) {
              for (const sub of ["wavs", ""]) {
                try {
                  const dir = sub ? join(vp.corpus_dir, sub) : vp.corpus_dir;
                  const wavs = (await readdir(dir)).filter((f) => /\.(wav|flac|mp3)$/i.test(f)).sort();
                  if (wavs.length) { refWav = join(dir, wavs[0]); break; }
                } catch {
                  /* try next location */
                }
              }
            }
          }
        }
        adapter = new LocalVoiceAdapter({
          ...opts,
          apiKey: chatApiKey,
          baseUrl: chatBaseUrl,
          chatModel,
          chatLocal: localLlmOk,
          ptt: true,
          sidecarUrl: cfg.voiceSidecarUrl,
          ttsEngine,
          ttsVoice,
          langCode: lang,
          variant: session.variant,
          vadSilenceMs: Number(settings.vadSilenceMs) || 350,
          ttsMode: settings.ttsMode === "stream" ? "stream" : "whole",
          bargeIn: settings.bargeIn === "auto",
          refWav,
          modelDir,
        });
      }
    } else {
      adapter = new OpenAIRealtimeAdapter({ ...opts, apiKey: cfg.realtimeApiKey, realtimeUrl: cfg.realtimeUrl });
    }
    if (closed || finishing) return;
    adapter.connect();
  }

  function deliverQueued(): void {
    if (!adapter) return;
    while (queuedMessages.length && adapter) {
      const m = queuedMessages.shift()!;
      if (m.type === "audio" && typeof m.b64 === "string") adapter.sendAudio(m.b64);
      else if (m.type === "ptt_start" && typeof (adapter as any).pttStart === "function") (adapter as any).pttStart();
      else if (m.type === "ptt_end" && typeof (adapter as any).pttEnd === "function") (adapter as any).pttEnd();
      else if (m.type === "user_text" && typeof m.text === "string") adapter.sendUserText(m.text);
      else if (m.type === "interrupt") {
        adapter.interrupt({
          itemId: typeof m.itemId === "string" ? m.itemId : undefined,
          audioEndMs: typeof m.audioEndMs === "number" ? m.audioEndMs : undefined,
        });
      }
    }
  }

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      // Binary frame from the browser: raw 24 kHz PCM16 LE audio of the learner speaking.
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (!buf.length) return;
      if (closed) return;
      if (finishing) return;
      if (!started) void startUpstream();
      if (speechStartedAtMs) speechAudioMs += (buf.length / 48000) * 1000;
      const b64 = buf.toString("base64");
      if (!adapter) {
        if (queuedMessages.length < 200) queuedMessages.push({ type: "audio", b64 });
        return;
      }
      adapter.sendAudio(b64);
      return;
    }
    let msg: any;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (closed) return;
    if (finishing && msg.type !== "ping") return;
    switch (msg.type) {
      case "start":
        void startUpstream();
        return;
      case "audio": {
        if (typeof msg.b64 !== "string" || !msg.b64) return;
        if (!started) void startUpstream();
        const bytes = Math.floor((msg.b64.length * 3) / 4);
        const ms = (bytes / 48000) * 1000;
        if (speechStartedAtMs) speechAudioMs += ms;
        if (!adapter) {
          if (queuedMessages.length < 200) queuedMessages.push({ type: "audio", b64: msg.b64 });
          return;
        }
        adapter.sendAudio(msg.b64);
        return;
      }
      case "user_text": {
        const text = String(msg.text || "").trim().slice(0, 1000);
        if (!text) return;
        if (!started) void startUpstream();
        newDraft({ typedText: text, userText: text });
        send({ type: "user_text_ack", text });
        if (!adapter) {
          if (queuedMessages.length < 200) queuedMessages.push({ type: "user_text", text });
          return;
        }
        adapter.sendUserText(text);
        return;
      }
      case "interrupt": {
        let open: Draft | undefined;
        for (let i = drafts.length - 1; i >= 0; i--) {
          const d = drafts[i];
          if (!d.done && !d.finalized && (d.responseId || d.assistantItemId)) {
            open = d;
            break;
          }
        }
        const itemId = typeof msg.itemId === "string" ? msg.itemId : open?.assistantItemId;
        const audioEndMs = typeof msg.audioEndMs === "number" ? msg.audioEndMs : undefined;
        if (open && !open.done) open.interrupted = true;
        if (!adapter) {
          if (queuedMessages.length < 200) queuedMessages.push({ type: "interrupt", itemId, audioEndMs });
          return;
        }
        adapter.interrupt({ itemId, audioEndMs });
        return;
      }
      case "end_utterance": {
        // "Done speaking" button: end the utterance without waiting for the silence timer.
        if (adapter && typeof (adapter as any).forceEndUtterance === "function") (adapter as any).forceEndUtterance();
        return;
      }
      case "ptt_start":
      case "ptt_end": {
        if (!started) void startUpstream();
        if (!adapter) {
          if (queuedMessages.length < 200) queuedMessages.push({ type: msg.type });
          return;
        }
        if (msg.type === "ptt_start" && typeof (adapter as any).pttStart === "function") (adapter as any).pttStart();
        if (msg.type === "ptt_end" && typeof (adapter as any).pttEnd === "function") (adapter as any).pttEnd();
        return;
      }
      case "stop": {
        void finishSession("user");
        return;
      }
      case "ping":
        send({ type: "pong" });
        return;
      default:
        return;
    }
  });

  ws.on("close", () => {
    closed = true;
    if (activeSockets.get(sessionId) === ws) activeSockets.delete(sessionId);
    activeHandlers.delete(sessionId);
    if (timer) clearTimeout(timer);
    for (const d of drafts) if (d.waitTimer) clearTimeout(d.waitTimer);
    pendingUserTexts.clear();
    queuedMessages.length = 0;
    if (!finishing) {
      finishing = true;
      try { adapter?.close(); } catch { /* ignore */ }
      for (const d of drafts) {
        if (!d.finalized) {
          d.done = true;
          finalize(d);
        }
      }
      db.endSession(sessionId, "ended");
      // Best-effort: still produce and store the assessment even though nobody is listening.
      void trackPending(
        (async () => {
          if (pendingCoach.size) await Promise.allSettled([...pendingCoach]);
          await assessAndSave();
        })(),
      );
    }
    void readyAt;
    void anyTranscript;
  });
  ws.on("error", () => {
    /* close handler cleans up */
  });

  activeHandlers.set(sessionId, (reason: string) => {
    void finishSession(reason || "user");
  });
  activeSockets.set(sessionId, ws);
  void refreshFocusWindow();
}
