// Checks js/api.js, the one fetch wrapper the pages share, against the ways
// the Open-Meteo APIs have been seen to answer. `fetch` is stubbed; nothing
// here touches the network.
//
//   node --test

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fetchJson, spent, budgetWait, BUDGET } from "../js/api.js";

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

/* ---------------- the call budget ---------------- */
function memoryStore() {
  const items = new Map();
  return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, String(v)); } };
}
// Answer every request with `{}` and the given X-RateLimit-Cost header.
function charge(cost) {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("{}", { headers: cost == null ? {} : { "X-RateLimit-Cost": String(cost) } });
  };
  return () => calls;
}
const MIN = 60 * 1000;

test("what the API says a request cost is logged for an hour", async () => {
  const store = memoryStore();
  charge(230.87143); // verbatim, for thirty years of three daily variables
  await fetchJson("https://example.invalid/", { store });
  const now = Date.now();
  assert.equal(spent(now, store), 230.87143);
  assert.equal(spent(now + 59 * MIN, store), 230.87143);
  assert.equal(spent(now + 61 * MIN, store), 0);
  // Without the header, the caller's estimate — or one call — is logged.
  charge(null);
  await fetchJson("https://example.invalid/", { store, cost: 3.9 });
  await fetchJson("https://example.invalid/", { store });
  assert.ok(Math.abs(spent(Date.now(), store) - 235.77143) < 1e-9);
});

test("a request that would go over the hourly budget is not sent", async () => {
  assert.equal(BUDGET, 400);
  const store = memoryStore();
  const calls = charge(231);
  await fetchJson("https://example.invalid/", { store, cost: 231 });
  // A second normal does not fit (462), a forecast does (257)…
  await assert.rejects(fetchJson("https://example.invalid/", { store, cost: 231 }),
    /budget of 400 Open-Meteo calls an hour \(231 used\) — try again in 60 min/);
  assert.equal(calls(), 1);
  charge(26);
  await fetchJson("https://example.invalid/", { store, cost: 26 });
  // …and requests of no stated cost go on until the budget is spent.
  charge(150);
  await fetchJson("https://example.invalid/", { store });
  const sent = charge(1);
  await assert.rejects(fetchJson("https://example.invalid/", { store }), /try again in/);
  assert.equal(sent(), 0);
});

test("the wait is until enough of the log has aged out", () => {
  const store = memoryStore(), now = 1e12;
  store.setItem("wn_usage", JSON.stringify([[now - 50 * MIN, 231], [now - 20 * MIN, 100], [now - 5 * MIN, 60]]));
  assert.equal(spent(now, store), 391);
  assert.equal(budgetWait(9, now, store), 0);
  assert.equal(budgetWait(10, now, store), 10 * MIN);  // once the 231 is an hour old
  assert.equal(budgetWait(231, now, store), 10 * MIN); // 160 + 231 fits
  assert.equal(budgetWait(300, now, store), 40 * MIN); // needs the 100 gone too
  // A request larger than the budget is held back only by what is logged.
  assert.equal(budgetWait(500, now, store), 55 * MIN);
  assert.equal(budgetWait(500, now, memoryStore()), 0);
  // A log that is not one is no log.
  store.setItem("wn_usage", "{oops");
  assert.equal(spent(now, store), 0);
});
