import { unzipSync } from "fflate";
import { DOC_LIMITS, coachPrice, textHeaders, type AppConfig } from "./config.ts";
import * as db from "./db.ts";
import { EXTRACT_INSTRUCTIONS, EXTRACT_SCHEMA } from "./prompt.ts";
import { extractOutputText } from "./coach.ts";

export type DocKind = "pdf" | "docx" | "text";

export function detectKind(filename: string, mime: string): DocKind | null {
  const ext = (filename.split(".").pop() || "").toLowerCase();
  const m = (mime || "").toLowerCase();
  if (ext === "pdf" || m === "application/pdf") return "pdf";
  if (ext === "docx" || m === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  if (["txt", "md", "markdown", "text"].includes(ext) || m.startsWith("text/")) return "text";
  return null;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Extract plain text from a DOCX (word/document.xml) without extra dependencies. */
export function docxToText(buf: Uint8Array): string {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(buf);
  } catch {
    throw new Error("无法解析 Word 文件（不是有效的 .docx）");
  }
  const xmlBytes = files["word/document.xml"];
  if (!xmlBytes) throw new Error("Word 文件中缺少正文（word/document.xml）");
  let xml = new TextDecoder("utf-8").decode(xmlBytes);
  xml = xml
    .replace(/<w:tab[^>]*\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<\/w:tr>/g, "\n")
    .replace(/<\/w:tc>/g, "\t");
  const text = xml.replace(/<[^>]+>/g, "");
  return decodeXmlEntities(text);
}

export async function parseDocument(filename: string, mime: string, buffer: Buffer): Promise<{ text: string; kind: DocKind }> {
  const kind = detectKind(filename, mime);
  if (!kind) throw new Error("不支持的文件类型：请上传 PDF、DOCX、TXT 或 Markdown 文件");
  let text = "";
  if (kind === "pdf") {
    try {
      const { extractText } = await import("unpdf");
      const res = await extractText(new Uint8Array(buffer), { mergePages: true });
      text = Array.isArray(res.text) ? res.text.join("\n") : String(res.text || "");
    } catch (err) {
      throw new Error(`PDF 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (kind === "docx") {
    text = docxToText(new Uint8Array(buffer));
  } else {
    text = buffer.toString("utf8");
  }
  text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.replace(/\s/g, "").length < 100) {
    throw new Error("文档文字太少（可能是扫描版 PDF 或图片文档）：请上传带文字层的 PDF、Word 或文本文件");
  }
  if (text.length > DOC_LIMITS.maxChars) {
    throw new Error(`文档过长（${text.length} 字符，上限 ${DOC_LIMITS.maxChars} 字符）：请拆分后再上传`);
  }
  return { text, kind };
}

export function chunkText(text: string, chunkChars = DOC_LIMITS.chunkChars, overlap = DOC_LIMITS.chunkOverlap): string[] {
  const chunks: string[] = [];
  if (!text) return chunks;
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + chunkChars);
    if (end < text.length) {
      // try to break on a paragraph/sentence boundary near the end
      const window = text.slice(Math.max(start + chunkChars - 400, start), end);
      const nl = window.lastIndexOf("\n");
      const dot = Math.max(window.lastIndexOf(". "), window.lastIndexOf("。"), window.lastIndexOf("! "), window.lastIndexOf("? "));
      const cut = Math.max(nl, dot);
      if (cut > 0) end = Math.max(start + chunkChars - 400, start) + cut + 1;
    }
    chunks.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks.filter(Boolean);
}

const KIND_PRIORITY: Record<string, number> = { grammar: 0, pattern: 0, phrase: 1, vocab: 2, topic: 2 };
const ALLOWED_KINDS = new Set(["vocab", "phrase", "grammar", "pattern", "topic"]);

export interface ExtractedKp {
  kind: string;
  term: string;
  meaning_zh: string;
  example: string;
  note: string;
  level_hint: string;
  source_chunk_idx: number;
  source_quote: string;
}

export function parseExtractResult(raw: unknown): { language: string; points: Omit<ExtractedKp, "source_chunk_idx" | "source_quote">[] } | null {
  let obj: any = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      const m = raw.match(/\{[\s\S]*\}/);
      if (!m) return null;
      try { obj = JSON.parse(m[0]); } catch { return null; }
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const rawPts: any[] = Array.isArray(obj.knowledge_points) ? obj.knowledge_points : [];
  const points: Omit<ExtractedKp, "source_chunk_idx" | "source_quote">[] = [];
  for (const p of rawPts) {
    if (!p || typeof p !== "object") continue;
    const term = str(p.term);
    if (!term) continue;
    const kind = ALLOWED_KINDS.has(str(p.kind)) ? str(p.kind) : "vocab";
    points.push({
      kind,
      term: term.slice(0, 120),
      meaning_zh: str(p.meaning_zh).slice(0, 160),
      example: str(p.example).slice(0, 240),
      note: str(p.note).slice(0, 200),
      level_hint: str(p.level_hint).slice(0, 8),
    });
  }
  return { language: str(obj.language) || "other", points };
}

export function mergeKps(points: ExtractedKp[], maxKps = DOC_LIMITS.maxKps): ExtractedKp[] {
  const seen = new Map<string, ExtractedKp>();
  const order: string[] = [];
  for (const p of points) {
    const key = `${p.kind}:${p.term.toLowerCase().replace(/\s+/g, " ").trim()}`;
    const existing = seen.get(key);
    if (existing) {
      if (!existing.example && p.example) existing.example = p.example;
      if (p.note && !existing.note.includes(p.note)) existing.note = existing.note ? `${existing.note}；${p.note}` : p.note;
      if (!existing.meaning_zh && p.meaning_zh) existing.meaning_zh = p.meaning_zh;
      continue;
    }
    seen.set(key, { ...p });
    order.push(key);
  }
  const merged = order.map((k) => seen.get(k)!);
  if (merged.length <= maxKps) return merged;
  // Truncate by kind priority, keeping original order within each priority.
  const indexed = merged.map((p, i) => ({ p, i, prio: KIND_PRIORITY[p.kind] ?? 2 }));
  indexed.sort((a, b) => a.prio - b.prio || a.i - b.i);
  const kept = indexed.slice(0, maxKps);
  kept.sort((a, b) => a.i - b.i);
  return kept.map((x) => x.p);
}

async function callExtract(
  chunk: string,
  chunkIdx: number,
  totalChunks: number,
  knownTerms: string[],
  cfg: AppConfig,
): Promise<{ language: string; points: Omit<ExtractedKp, "source_chunk_idx" | "source_quote">[]; costUsd: number; model: string }> {
  const payload = {
    chunk_index: chunkIdx + 1,
    total_chunks: totalChunks,
    already_known: knownTerms.slice(-200),
    chunk_text: chunk,
  };
  const tryModel = async (model: string) => {
    const body = {
      model,
      instructions: EXTRACT_INSTRUCTIONS,
      input: JSON.stringify(payload),
      text: { format: { type: "json_schema", name: "doc_extract", strict: true, schema: EXTRACT_SCHEMA } },
      max_output_tokens: 2500,
    };
    const res = await fetch(`${cfg.openaiBaseUrl}/responses`, {
      method: "POST",
      headers: textHeaders(cfg),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const err = new Error(`extract HTTP ${res.status}: ${errText.slice(0, 300)}`) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    const data = (await res.json()) as any;
    const parsed = parseExtractResult(extractOutputText(data));
    if (!parsed) throw new Error("extract returned unparsable JSON");
    const p = coachPrice(model);
    const usage = data?.usage || {};
    const costUsd = ((usage.input_tokens || 0) * p.in + (usage.output_tokens || 0) * p.out) / 1_000_000;
    return { ...parsed, costUsd, model };
  };
  try {
    return await tryModel(cfg.extractModel);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (cfg.extractModel !== cfg.coachModel && (status === 404 || status === 400)) {
      return await tryModel(cfg.coachModel);
    }
    throw err;
  }
}

const running = new Set<string>();

/** Kick off background extraction for a stored document (chunks already saved in DB). */
export function startExtraction(docId: string, cfg: AppConfig): void {
  if (running.has(docId)) return;
  running.add(docId);
  void processDoc(docId, cfg).finally(() => running.delete(docId));
}

async function processDoc(docId: string, cfg: AppConfig): Promise<void> {
  const doc = db.getDocRow(docId);
  if (!doc) return;
  try {
    if (!cfg.openaiApiKey) throw new Error("未配置 OPENAI_API_KEY：无法抽取知识点，请在 .env 填入 Key 后重启");
    const chunks = db.listDocChunks(docId);
    if (!chunks.length) throw new Error("文档没有可用的文本块");
    db.updateDoc(docId, { status: "extracting", progress_done: 0, progress_total: chunks.length, error: null });
    const results: ExtractedKp[] = [];
    const knownTerms: string[] = [];
    let lang = doc.lang;
    let cost = 0;
    let done = 0;
    let failed: unknown = null;
    const CONCURRENCY = 2;
    let next = 0;
    const worker = async () => {
      while (true) {
        if (failed) return;
        const i = next++;
        if (i >= chunks.length) return;
        const ch = chunks[i];
        try {
          const r = await callExtract(ch.text, ch.idx, chunks.length, knownTerms, cfg);
          if (r.language === "en" || r.language === "es") lang = r.language;
          for (const p of r.points) {
            knownTerms.push(p.term);
            results.push({ ...p, source_chunk_idx: ch.idx, source_quote: ch.text.slice(0, 160) });
          }
          cost += r.costUsd;
          done += 1;
          db.updateDoc(docId, { progress_done: done, progress_total: chunks.length, cost_usd: cost });
        } catch (err) {
          failed = err;
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, () => worker()));
    if (failed) throw failed;
    if (!db.getDocRow(docId)) return; // 文档在抽取期间被删除
    const merged = mergeKps(results).slice(0, 80);
    db.addKps(docId, merged);
    db.updateDoc(docId, {
      status: "ready",
      lang,
      progress_done: chunks.length,
      progress_total: chunks.length,
      kp_count: merged.length,
      cost_usd: cost,
      error: null,
    });
  } catch (err) {
    if (!db.getDocRow(docId)) return; // 文档已删除，无需回写失败状态
    const already = db.getDocRow(docId);
    if (already && already.status === "ready") return; // 已有新结果，不覆盖
    db.updateDoc(docId, {
      status: "failed",
      error: err instanceof Error ? err.message.slice(0, 400) : String(err).slice(0, 400),
    });
  }
}
