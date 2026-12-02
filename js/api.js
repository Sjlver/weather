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
export async function fetchJson(url, { timeout = 45000, retries = 2, retryDelay = 700 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res, text;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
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
