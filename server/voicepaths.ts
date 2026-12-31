import fs from "node:fs";
import path from "node:path";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const DATA_ROOT = process.env.LINGOPAL_DATA || path.join(PROJECT_ROOT, "data");

/** Windows file systems are case-insensitive; canonicalize for comparison. */
function norm(p: string): string {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

/** Allowed corpus roots: <project>/voice/corpora and <data>/corpora. */
export function corpusRoots(): string[] {
  return [
    path.resolve(PROJECT_ROOT, "voice", "corpora"),
    path.resolve(DATA_ROOT, "corpora"),
  ];
}

/**
 * True only when `dir` is an absolute, existing directory whose realpath sits
 * strictly inside one of the allowed corpus roots (symlink escapes rejected;
 * the root directory itself is rejected).
 */
export function isAllowedCorpusDir(dir: string): boolean {
  try {
    if (typeof dir !== "string") return false;
    const raw = dir.trim();
    if (!raw || !path.isAbsolute(raw)) return false;
    if (!fs.statSync(raw).isDirectory()) return false;
    const candidate = norm(fs.realpathSync.native(raw));
    for (const root of corpusRoots()) {
      let realRoot: string;
      try {
        if (!fs.statSync(root).isDirectory()) continue;
        realRoot = norm(fs.realpathSync.native(root));
      } catch {
        continue;
      }
      if (candidate.startsWith(realRoot + path.sep)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Chinese hint describing the allowed corpus directory locations. */
export function corpusDirHint(): string {
  const roots = corpusRoots();
  return `语料目录必须位于 voice/corpora 或 data/corpora 下的子目录（例如 ${path.join(roots[0], "<名称>")}，内含 metadata.csv 与 wavs/）`;
}
