import * as db from "./db.ts";
import { loadConfig, textHeaders, type AppConfig } from "./config.ts";
import type { KpWithState } from "./db.ts";

const BM25_K1 = 1.5;
const BM25_B = 0.75;
const DEFAULT_FOCUS_LIMIT = 7;
const EMBED_BATCH_SIZE = 64;

/** Tokenize text: lowercase Latin words (with accents) + CJK unigrams/bigrams. */
export function tokenize(text: string): string[] {
  const lower = String(text ?? "").toLowerCase();
  const out: string[] = [];
  const re = /[a-z0-9à-ÿ']+|[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]+/g;
  for (const m of lower.matchAll(re)) {
    const tok = m[0];
    if (!tok) continue;
    if (/^[a-z0-9à-ÿ']+$/.test(tok)) {
      if (tok.length > 0) out.push(tok);
    } else {
      const chars = Array.from(tok);
      for (let i = 0; i < chars.length; i++) {
        out.push(chars[i]);
        if (i + 1 < chars.length) out.push(chars[i] + chars[i + 1]);
      }
    }
  }
  return out.filter((t) => t.length > 0);
}

function masteryBucket(kp: KpWithState): number {
  const status = Number(kp.status ?? 0);
  const exposures = Number(kp.exposures ?? 0);
  if (status === 0 || exposures === 0) return 0; // 未掌握 / 未接触
  if (status < 3) return 1; // 学习中
  return 2; // 已掌握（复习）
}

function masteryWeight(bucket: number): number {
  if (bucket <= 0) return 1;
  if (bucket === 1) return 0.6;
  return 0.2;
}

function dedupeKps(kps: KpWithState[]): KpWithState[] {
  const out: KpWithState[] = [];
  const seen = new Set<number>();
  for (const kp of kps) {
    if (!kp) continue;
    if (typeof kp.id === "number") {
      if (seen.has(kp.id)) continue;
      seen.add(kp.id);
    }
    out.push(kp);
  }
  return out;
}

function buildDocs(
  kps: KpWithState[],
  chunks: { idx: number; text: string }[],
): { kp: KpWithState; tf: Map<string, number>; len: number }[] {
  const chunkMap = new Map<number, string>();
  for (const c of chunks || []) {
    if (!c) continue;
    const idx = Number(c.idx);
    if (Number.isFinite(idx)) chunkMap.set(idx, String(c.text ?? ""));
  }
  return kps.map((kp) => {
    const chunkText =
      kp.source_chunk_idx !== null && kp.source_chunk_idx !== undefined
        ? chunkMap.get(Number(kp.source_chunk_idx)) || ""
        : "";
    const docText = [kp.term, kp.meaning_zh, kp.example, kp.note, kp.source_quote, chunkText]
      .filter((x) => typeof x === "string" && x.length > 0)
      .join(" ");
    const tokens = tokenize(docText);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    return { kp, tf, len: tokens.length };
  });
}

function bm25Scores(
  docs: { tf: Map<string, number>; len: number }[],
  queryTokens: string[],
): number[] {
  if (docs.length === 0) return [];
  if (queryTokens.length === 0) return docs.map(() => 0);
  const N = docs.length;
  const avgdl = docs.reduce((sum, d) => sum + d.len, 0) / N || 1;
  const df = new Map<string, number>();
  for (const d of docs) {
    for (const term of d.tf.keys()) df.set(term, (df.get(term) || 0) + 1);
  }
  return docs.map((doc) => {
    let score = 0;
    const norm = BM25_K1 * (1 - BM25_B + (BM25_B * doc.len) / avgdl);
    for (const term of queryTokens) {
      const f = doc.tf.get(term) || 0;
      if (f <= 0) continue;
      const n = df.get(term) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (BM25_K1 + 1)) / (f + norm));
    }
    return score;
  });
}

/** Pure lexical BM25 ranking over knowledge points, mastery bucket first. */
export function rankKpsLexical(
  kps: KpWithState[],
  chunks: { idx: number; text: string }[],
  recentText: string,
  limit: number,
): KpWithState[] {
  const lim =
    typeof limit === "number" && Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : DEFAULT_FOCUS_LIMIT;
  if (lim === 0 || !Array.isArray(kps) || kps.length === 0) return [];
  const unique = dedupeKps(kps);
  if (unique.length === 0) return [];
  const queryTokens = tokenize(recentText || "");
  const docs = buildDocs(unique, chunks);
  const scores = bm25Scores(docs, queryTokens);
  const ranked = unique.map((kp, i) => ({
    kp,
    score: scores[i] || 0,
    bucket: masteryBucket(kp),
    seq: Number(kp.seq ?? 0),
    id: Number(kp.id ?? 0),
  }));
  ranked.sort((a, b) => {
    if (a.bucket !== b.bucket) return a.bucket - b.bucket;
    if (queryTokens.length > 0 && b.score !== a.score) return b.score - a.score;
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.id - b.id;
  });
  return ranked.slice(0, lim).map((r) => r.kp);
}

function kpEmbeddingText(kp: KpWithState): string {
  return [kp.term, kp.meaning_zh, kp.example].filter((x) => typeof x === "string" && x.length > 0).join(" ");
}

async function fetchEmbeddings(cfg: AppConfig, inputs: string[]): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for (let i = 0; i < inputs.length; i += EMBED_BATCH_SIZE) {
    const batch = inputs.slice(i, i + EMBED_BATCH_SIZE);
    const res = await fetch(`${cfg.openaiBaseUrl}/embeddings`, {
      method: "POST",
      headers: textHeaders(cfg),
      body: JSON.stringify({ model: cfg.embedModel, input: batch }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`embeddings request failed: HTTP ${res.status}`);
    const json = (await res.json()) as { data?: { embedding?: unknown; index?: unknown }[] };
    const data = json?.data;
    if (!Array.isArray(data) || data.length !== batch.length) {
      throw new Error("embeddings response invalid");
    }
    const sorted = [...data].sort((a, b) => Number(a?.index ?? 0) - Number(b?.index ?? 0));
    for (let j = 0; j < batch.length; j++) {
      const arr = sorted[j]?.embedding;
      if (!Array.isArray(arr)) throw new Error("embeddings response missing vector");
      out.push(Float32Array.from(arr.map((x) => Number(x) || 0)));
    }
  }
  return out;
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (!a || !b || a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

/** Focus ranking: mastery bucket + lexical BM25, optionally fused with embedding cosine similarity. */
export async function rankFocusKps(
  docId: string,
  opts: { limit?: number; recentText?: string } = {},
): Promise<KpWithState[]> {
  const rawLimit = opts?.limit;
  const limit =
    typeof rawLimit === "number" && Number.isFinite(rawLimit)
      ? Math.max(0, Math.min(100, Math.floor(rawLimit)))
      : DEFAULT_FOCUS_LIMIT;
  if (limit === 0) return [];
  const allKps = db.listKps(docId);
  if (!Array.isArray(allKps) || allKps.length === 0) return [];
  const kps = dedupeKps(allKps);
  if (kps.length === 0) return [];
  let chunks: { idx: number; text: string }[] = [];
  try {
    chunks = db.listDocChunks(docId) || [];
  } catch {
    chunks = [];
  }
  const recentText = typeof opts?.recentText === "string" ? opts.recentText : "";
  const fallback = () => rankKpsLexical(kps, chunks, recentText, limit);

  let cfg: AppConfig;
  try {
    cfg = loadConfig();
  } catch {
    return fallback();
  }
  const embedModel = (cfg.embedModel || "").trim();
  const apiKey = (cfg.openaiApiKey || "").trim();
  if (!embedModel || !apiKey || !recentText.trim()) return fallback();

  let queryVec: Float32Array;
  let vecById = new Map<number, Float32Array>();
  try {
    const cached = db.getKpEmbeddings(docId, embedModel);
    for (const row of cached) {
      if (row && typeof row.kp_id === "number" && row.vec && row.vec.length > 0) {
        vecById.set(row.kp_id, row.vec);
      }
    }
    const missing = kps.filter((kp) => {
      const v = vecById.get(kp.id);
      return !v || v.length === 0;
    });
    const inputs = [recentText, ...missing.map(kpEmbeddingText)];
    const vectors = await fetchEmbeddings(cfg, inputs);
    queryVec = vectors[0];
    if (!queryVec || queryVec.length === 0) return fallback();
    const newRows: { kp_id: number; vec: Float32Array }[] = [];
    missing.forEach((kp, i) => {
      const vec = vectors[i + 1];
      if (vec && vec.length > 0) {
        vecById.set(kp.id, vec);
        newRows.push({ kp_id: kp.id, vec });
      }
    });
    if (newRows.length > 0) {
      try {
        db.upsertKpEmbeddings(docId, embedModel, newRows);
      } catch {
        /* cache write failure is non-fatal */
      }
    }
  } catch {
    return fallback();
  }

  const ranked = kps.map((kp) => {
    const vec = vecById.get(kp.id);
    const cos = vec ? cosineSimilarity(queryVec, vec) : 0;
    const normalizedCosine = vec ? Math.max(0, Math.min(1, (cos + 1) / 2)) : 0;
    const bucket = masteryBucket(kp);
    const score = 0.55 * normalizedCosine + 0.45 * masteryWeight(bucket);
    return {
      kp,
      score,
      bucket,
      seq: Number(kp.seq ?? 0),
      id: Number(kp.id ?? 0),
    };
  });
  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.bucket !== b.bucket) return a.bucket - b.bucket;
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.id - b.id;
  });
  return ranked.slice(0, limit).map((r) => r.kp);
}
