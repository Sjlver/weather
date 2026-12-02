// Checks js/api.js, the one fetch wrapper the pages share, against the ways
// the Open-Meteo APIs have been seen to answer. `fetch` is stubbed; nothing
// here touches the network.
//
//   node --test

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fetchJson } from "../js/api.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// Answer successive requests with the given [status, body] pairs.
function answer(...responses) {
  let calls = 0;
  globalThis.fetch = async () => {
    const [status, body] = responses[Math.min(calls++, responses.length - 1)];
    return new Response(body, { status });
  };
  return () => calls;
}
const FAST = { retryDelay: 1 };

// Verbatim from the historical forecast API on 2026-12-02, sent with HTTP 200.
const STREAM_ERROR = "Unexpected error while streaming data: fileModifiedOrPrevalidationFailed";

test("a JSON answer is returned parsed", async () => {
  const calls = answer([200, '{"hourly":{"time":[1]}}']);
  assert.deepEqual(await fetchJson("https://example.invalid/", FAST), { hourly: { time: [1] } });
  assert.equal(calls(), 1);
});

test("a 200 that is not JSON is asked for again", async () => {
  const calls = answer([200, STREAM_ERROR], [200, '{"ok":1}']);
  assert.deepEqual(await fetchJson("https://example.invalid/", FAST), { ok: 1 });
  assert.equal(calls(), 2);
});

test("…and reported in the server's words once the retries are used up", async () => {
  const calls = answer([200, STREAM_ERROR]);
  await assert.rejects(fetchJson("https://example.invalid/", FAST), { message: STREAM_ERROR });
  assert.equal(calls(), 3);
});

test("an API error is reported with its reason, and not retried", async () => {
  // Verbatim, for start_date=2010-01-01 on 2026-12-02.
  const reason = "Parameter 'start_date' is out of allowed range from 2016-01-01 to 2026-12-17";
  const calls = answer([400, JSON.stringify({ error: true, reason })]);
  await assert.rejects(fetchJson("https://example.invalid/", FAST), { message: reason });
  assert.equal(calls(), 1);
});

test("a request that hangs is given up on", async () => {
  globalThis.fetch = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });
  await assert.rejects(fetchJson("https://example.invalid/", { timeout: 20 }), /no answer within/);
});
