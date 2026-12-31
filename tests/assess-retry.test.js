import test from "node:test";
import assert from "node:assert/strict";

import { withRetries, isRetryableError } from "../server/assess.ts";

function httpError(status) {
  const err = new Error(`HTTP ${status}`);
  err.status = status;
  return err;
}

test("withRetries: retries status 500 then succeeds on second attempt", async () => {
  let calls = 0;
  const retries = [];
  const result = await withRetries(
    async (attempt) => {
      calls += 1;
      if (attempt === 1) throw httpError(500);
      return "ok";
    },
    { baseDelayMs: 5, maxDelayMs: 20, onRetry: (err, attempt, delay) => retries.push({ attempt, delay, status: err.status }) },
  );
  assert.equal(result, "ok");
  assert.equal(calls, 2);
  assert.equal(retries.length, 1);
  assert.equal(retries[0].attempt, 1);
  assert.equal(retries[0].status, 500);
});

test("withRetries: does not retry non-retryable status 400", async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      withRetries(
        async () => {
          calls += 1;
          throw httpError(400);
        },
        { baseDelayMs: 5, maxDelayMs: 20 },
      ),
    /HTTP 400/,
  );
  assert.equal(calls, 1);
});

test("withRetries: exhausts attempts and rethrows the last error", async () => {
  let calls = 0;
  const retries = [];
  await assert.rejects(
    () =>
      withRetries(
        async (attempt) => {
          calls += 1;
          throw httpError(500 + attempt);
        },
        {
          attempts: 4,
          baseDelayMs: 5,
          maxDelayMs: 20,
          onRetry: (err, attempt, delay) => retries.push({ attempt, delay, status: err.status }),
        },
      ),
    /HTTP 504/,
  );
  assert.equal(calls, 4);
  assert.equal(retries.length, 3);
  assert.deepEqual(retries.map((r) => r.attempt), [1, 2, 3]);
  for (const r of retries) {
    assert.ok(r.delay >= 0 && r.delay <= 20, `delay ${r.delay} within cap`);
  }
});

test("withRetries: default options succeed immediately when fn resolves", async () => {
  let calls = 0;
  const result = await withRetries(async () => {
    calls += 1;
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(calls, 1);
});

test("isRetryableError: network errors and transient statuses are retryable; 4xx are not", () => {
  assert.equal(isRetryableError(new TypeError("fetch failed")), true);
  assert.equal(isRetryableError(Object.assign(new Error("aborted"), { name: "AbortError" })), true);
  assert.equal(isRetryableError(Object.assign(new Error("timeout"), { name: "TimeoutError" })), true);
  for (const status of [408, 425, 429, 500, 502, 503, 504]) {
    assert.equal(isRetryableError(httpError(status)), true, `status ${status}`);
  }
  for (const status of [400, 401, 403, 404, 422]) {
    assert.equal(isRetryableError(httpError(status)), false, `status ${status}`);
  }
});

test("withRetries: plain TypeError is not retryable; network TypeError is", async () => {
  assert.equal(isRetryableError(new TypeError("x is not a function")), false);
  assert.equal(isRetryableError(new TypeError("fetch failed")), true);
  let calls = 0;
  await assert.rejects(
    () =>
      withRetries(
        async () => {
          calls += 1;
          throw new TypeError("x is not a function");
        },
        { baseDelayMs: 5, maxDelayMs: 20 },
      ),
    /x is not a function/,
  );
  assert.equal(calls, 1);
});

test("withRetries: respects retryAfterMs and sanitizes NaN attempts", async () => {
  const retries = [];
  let calls = 0;
  const err = httpError(429);
  err.retryAfterMs = 40;
  const out = await withRetries(
    async (attempt) => {
      calls += 1;
      if (attempt === 1) throw err;
      return "ok";
    },
    { attempts: Number.NaN, baseDelayMs: 1, maxDelayMs: 100, onRetry: (_e, attempt, delay) => retries.push({ attempt, delay }) },
  );
  assert.equal(out, "ok");
  assert.equal(calls, 2);
  assert.equal(retries.length, 1);
  assert.ok(retries[0].delay >= 40 && retries[0].delay <= 100, `delay=${retries[0].delay}`);

  await assert.rejects(() => withRetries(async () => { throw httpError(500); }, { attempts: Number.NaN, baseDelayMs: 1, maxDelayMs: 2 }), /HTTP 500/);
});
