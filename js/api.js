// One way to ask Open-Meteo for JSON, shared by the three pages.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// GET `url` and parse the answer, or throw an Error whose message can be
// shown to the visitor as is.
//
// Two things are handled here because the APIs really do them (observed on
// the historical forecast API, 2026-12-02):
//  - A request can be answered with HTTP 200 and a plain-text body
//    ("Unexpected error while streaming data: fileModifiedOrPrevalidationFailed")
//    instead of JSON. Asking again a moment later usually works, so a body
//    that does not parse is retried before it is reported.
//  - A request can simply hang, for minutes. Each attempt is given up on
//    after `timeout` ms.
//
// It also keeps the pages within a budget of API calls (see below): `cost` is
// what the caller expects the request to be charged, and a request that would
// take the last hour's total over the budget is refused without being sent.
export async function fetchJson(url, {
  timeout = 45000, retries = 2, retryDelay = 700, cost = 0, store = defaultStore(),
} = {}) {
  const wait = budgetWait(cost, Date.now(), store);
  if (wait > 0) {
    throw new Error(`that would exceed this app's budget of ${BUDGET} Open-Meteo calls an hour ` +
      `(${Math.round(spent(Date.now(), store))} used) — try again in ${Math.ceil(wait / 60000)} min`);
  }
  for (let attempt = 0; ; attempt++) {
    let res, text;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
      // Charged whatever the body turns out to be; the estimate stands in
      // where the header is missing.
      const charged = parseFloat(res.headers.get("x-ratelimit-cost"));
      record(Number.isFinite(charged) ? charged : Math.max(cost, 1), Date.now(), store);
      text = await res.text();
    } catch (e) {
      if (e.name === "TimeoutError") {
        throw new Error(`no answer within ${Math.round(timeout / 1000)} s — try again in a moment`);
      }
      throw e;
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      if (attempt < retries) { await sleep(retryDelay * (attempt + 1)); continue; }
      throw new Error(text.trim().slice(0, 160) || res.statusText || "empty response");
    }
    // API errors arrive as { error: true, reason } with a 4xx status.
    if (!res.ok || json.error) throw new Error(json.reason || res.statusText || `HTTP ${res.status}`);
    return json;
  }
}

/* ---------------- the call budget ---------------- */
// Open-Meteo's free tier allows 10 000 calls a day (5 000 an hour, 600 a
// minute) per address, and a request is not one call: it is charged by days
// and variables — days / 14 × variables / 10, by the look of it, with members
// counting as variables — and says how much in an `X-RateLimit-Cost` header
// that browsers may read. Observed 2026-12-02: the seasonal outlook 1.3, ten
// days of past weather 1.0, the ensemble forecast 25.6, a past year for the
// seasonal comparison 3.9, and the thirty years behind its normal 231.
//
// So the pages keep a log of what the last hour's requests were charged, in
// localStorage (shared by the three pages and every tab), and stop asking
// once it holds BUDGET calls: far below the tier's limits, and several times
// what a visitor reading the pages gets through.
export const BUDGET = 400;
const HOUR = 3600 * 1000;
const USAGE_KEY = "wn_usage";

// Without storage (private modes that refuse it, the tests) nothing is
// logged, and nothing refused.
function defaultStore() {
  try { return globalThis.localStorage ?? null; } catch (e) { return null; }
}

// The log: [[time in ms, calls charged], …] for the hour up to `now`.
function usage(now, store) {
  try {
    const log = JSON.parse(store?.getItem(USAGE_KEY) || "[]");
    return log.filter(([t, c]) => t > now - HOUR && t <= now && Number.isFinite(c));
  } catch (e) {
    return [];
  }
}

function record(calls, now, store) {
  try {
    store?.setItem(USAGE_KEY, JSON.stringify([...usage(now, store), [now, calls]]));
  } catch (e) { /* full, or refused: go without */ }
}

// Calls charged in the hour up to `now`.
export function spent(now, store = defaultStore()) {
  return usage(now, store).reduce((sum, [, c]) => sum + c, 0);
}

// How long (ms) until a request expected to cost `cost` calls fits into the
// budget; 0 if it does now. A request is only held back by what is already
// in the log — one that is larger than the whole budget would never fit, and
// is let through on an empty log.
export function budgetWait(cost, now, store = defaultStore()) {
  const log = usage(now, store).sort((a, b) => a[0] - b[0]);
  let total = log.reduce((sum, [, c]) => sum + c, 0);
  let wait = 0;
  for (const [t, c] of log) {
    if (total + cost <= BUDGET) break;
    total -= c;
    wait = t + HOUR - now;
  }
  return wait;
}
