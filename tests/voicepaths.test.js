import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { isAllowedCorpusDir } from "../server/voicepaths.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const vdir = path.join(ROOT, "voice", "corpora", "__vp_test__");
const ddir = path.join(ROOT, "data", "corpora", "__vp_test__");

test("voicepaths: corpus dir must sit strictly under allowed corpus roots", () => {
  fs.mkdirSync(path.join(vdir, "sub"), { recursive: true });
  fs.mkdirSync(ddir, { recursive: true });
  try {
    assert.equal(isAllowedCorpusDir(vdir), true);
    assert.equal(isAllowedCorpusDir(path.join(vdir, "sub")), true);
    assert.equal(isAllowedCorpusDir(ddir), true);
    if (process.platform === "win32") assert.equal(isAllowedCorpusDir(vdir.toLowerCase()), true);
    assert.equal(isAllowedCorpusDir(path.join(ROOT, "voice", "corpora")), false);
    assert.equal(isAllowedCorpusDir(path.join(ROOT, "voice", "models")), false);
    assert.equal(isAllowedCorpusDir("relative/path"), false);
    assert.equal(isAllowedCorpusDir(""), false);
    assert.equal(isAllowedCorpusDir(path.join(vdir, "..")), false);
  } finally {
    fs.rmSync(vdir, { recursive: true, force: true });
    fs.rmSync(ddir, { recursive: true, force: true });
  }
});
