// Local-time helpers. Pure: needs only Intl.
//
// All drawing is done in the *location's* local time, derived from its IANA
// time zone via Intl rather than the API's utc_offset_seconds: a single fixed
// offset is wrong across a DST change inside the forecast window, and an
// offset of 0 silently falls back to UTC.
const tzFormatterCache = new Map();
function tzFormatter(tz) {
  let f = tzFormatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", second: "numeric",
    });
    tzFormatterCache.set(tz, f);
  }
  return f;
}

// Offset (seconds east of UTC) of `tz` at a given instant, cached per 15 min.
const tzOffsetCache = new Map();
export function tzOffset(unixSec, tz) {
  const key = tz + ":" + Math.floor(unixSec / 900);
  let off = tzOffsetCache.get(key);
  if (off === undefined) {
    const p = {};
    for (const part of tzFormatter(tz).formatToParts(new Date(unixSec * 1000))) {
      p[part.type] = part.value;
    }
    off = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - unixSec;
    tzOffsetCache.set(key, off);
  }
  return off;
}

// "Local epoch" (seconds since 1970 as read on a local wall clock) -> instant.
export function fromLocal(localSec, tz) {
  const guess = localSec - tzOffset(localSec, tz);
  return localSec - tzOffset(guess, tz); // second pass fixes DST edges
}

export function localParts(unixSec, tz) {
  const d = new Date((unixSec + tzOffset(unixSec, tz)) * 1000);
  return {
    h: d.getUTCHours(),
    min: d.getUTCMinutes(),
    day: d.getUTCDay(),
    date: d.getUTCDate(),
    month: d.getUTCMonth(),
  };
}

// The place's own zone (from geocoding, or the browser for geolocation),
// falling back to the browser's zone. The forecast response can't help here:
// it is requested with timezone=GMT, so its `timezone` field is always "GMT".
export function pickTimeZone(place) {
  if (place.timezone) {
    try { tzFormatter(place.timezone); return place.timezone; } catch (e) { /* unknown zone name */ }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

// "20:00" — minutes matter in half-hour zones such as India's.
export const hhmm = (p) => `${String(p.h).padStart(2, "0")}:${String(p.min).padStart(2, "0")}`;

// Label for the interval (from, to]: "Sat 02:00–08:00", or, when it crosses
// local midnight, "Fri 20:00 – Sat 02:00" — the weekday belongs to each end,
// and the end's day alone would put the evening on the wrong day.
export function rangeLabel(from, to, tz) {
  const a = localParts(from, tz), b = localParts(to, tz);
  return a.date === b.date
    ? `${DAYS[b.day]} ${hhmm(a)}–${hhmm(b)}`
    : `${DAYS[a.day]} ${hhmm(a)} – ${DAYS[b.day]} ${hhmm(b)}`;
}

// "2026-11-25" <-> the unix time of that day's 00:00 UTC. Parsing returns
// null for anything that is not a real calendar date (the round trip is what
// rejects "2026-02-30", which Date would happily roll into March).
export const isoDay = (unixSec) => new Date(unixSec * 1000).toISOString().slice(0, 10);
export function parseIsoDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return null;
  const ms = Date.parse(s + "T00:00:00Z");
  return Number.isNaN(ms) || isoDay(ms / 1000) !== s ? null : ms / 1000;
}
