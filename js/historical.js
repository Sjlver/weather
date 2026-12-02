// Past weather (historical.html): Open-Meteo's historical forecast API, which
// stitches together the first hours of each past model run. It has no
// ensembles, so this is a single series from the default "best match" model
// mix — one line, no uncertainty band. Pure: no fetch, no DOM.

import { tzOffset, fromLocal, localParts, isoDay, parseIsoDay, DAYS, MONTHS } from "./time.js";

export const HISTORICAL_API = "https://historical-forecast-api.open-meteo.com/v1/forecast";

const HOUR = 3600, DAY = 24 * HOUR;
export const WINDOW_DAYS = 10;      // always ten days, like the forecast
export const STEP_DAYS = 7;         // "earlier" / "later" move by a week
export const DEFAULT_BACK_DAYS = 7; // the default window starts a week ago…
// …which leaves its last three days in the future. The API fills those from
// the current forecast, so the default view is a week of past with the next
// three days attached. Later starts are not offered: the forecast page does
// that job, with uncertainty.
// The earliest start the API accepts. Its docs say coverage "starts around
// 2022", which depends on the models behind a location (Maputo has values in
// 2021); a window from before a place's coverage comes back as nulls, and the
// page says there is no data.
export const EARLIEST = "2016-01-01";

const utcMidnight = (unixSec) => Math.floor(unixSec / DAY) * DAY;

// Latest window start on offer, as a unix time (00:00 UTC of a day).
export const latestFrom = (nowSec) => utcMidnight(nowSec) - DEFAULT_BACK_DAYS * DAY;

// The window start a `?from=YYYY-MM-DD` parameter asks for: the default when
// it is missing or not a date, and pulled into the range on offer otherwise.
export function resolveFrom(param, nowSec) {
  const latest = latestFrom(nowSec);
  const asked = param == null ? null : parseIsoDay(param);
  if (asked == null) return latest;
  return Math.min(Math.max(asked, parseIsoDay(EARLIEST)), latest);
}

// The neighbouring windows, or null where there is none to go to.
export function neighbours(from, nowSec) {
  const earlier = from - STEP_DAYS * DAY, later = from + STEP_DAYS * DAY;
  return {
    earlier: from > parseIsoDay(EARLIEST) ? Math.max(earlier, parseIsoDay(EARLIEST)) : null,
    later: from < latestFrom(nowSec) ? Math.min(later, latestFrom(nowSec)) : null,
  };
}

export function historicalParams(place, from, days = WINDOW_DAYS) {
  return {
    latitude: place.latitude,
    longitude: place.longitude,
    // One day more than the window: an hourly precipitation value is the sum
    // over the hour *ending* at its timestamp, so the window's last hour
    // arrives labelled 00:00 of the day after.
    start_date: isoDay(from),
    end_date: isoDay(from + days * DAY),
    hourly: "temperature_2m,precipitation,wind_speed_10m,wind_direction_10m",
    timeformat: "unixtime",
    // As on the forecast page: exact instants from the API, local time only
    // in the display.
    timezone: "GMT",
  };
}

const num = (v) => (v == null ? NaN : v);

// Turn a response into what the page draws, for the window of `days` days
// starting at `from` (00:00 UTC) and a location in zone `tz`:
//  - temperature and wind hourly, at the instants the API gives;
//  - precipitation summed into the same 6-h intervals the forecast page
//    shows, ending at 00/06/12/18 UTC;
//  - a row per local day with its temperature range and precipitation total.
// Hours the API has no value for (beyond the reach of the current forecast)
// come out as NaN, which the charts leave blank.
export function processHistorical(json, tz, from, days = WINDOW_DAYS) {
  const h = json.hourly;
  const index = new Map(h.time.map((t, i) => [t, i]));
  const at = (key, t) => num(h[key]?.[index.get(t)]);
  const t0 = from, t1 = from + days * DAY;

  const times = [];
  const temp = { p50: [] };
  const wind = { p50: [], dir: [] };
  for (let t = t0; t <= t1; t += HOUR) {
    times.push(t);
    temp.p50.push(at("temperature_2m", t));
    wind.p50.push(at("wind_speed_10m", t));
    wind.dir.push(at("wind_direction_10m", t));
  }

  // 6-h totals; an interval with an hour missing has no total.
  const prec = { starts: [], ends: [], p50: [] };
  for (let end = t0 + 6 * HOUR; end <= t1; end += 6 * HOUR) {
    let sum = 0;
    for (let t = end - 5 * HOUR; t <= end; t += HOUR) sum += at("precipitation", t);
    prec.starts.push(end - 6 * HOUR);
    prec.ends.push(end);
    prec.p50.push(sum);
  }

  // ---- local days ----
  // Each hour (t-1h, t] of precipitation goes to the local day of its
  // midpoint; each temperature to the local day of its instant.
  const dayOf = (t) => Math.floor((t + tzOffset(t, tz)) / DAY);
  const dayMap = new Map();
  const day = (key) => {
    if (!dayMap.has(key)) {
      dayMap.set(key, { key, tmin: Infinity, tmax: -Infinity, precip: 0, hours: 0, missing: 0 });
    }
    return dayMap.get(key);
  };
  for (let t = t0; t <= t1; t += HOUR) {
    const v = at("temperature_2m", t);
    // The closing instant is the first of the next day when that is local
    // midnight; don't open a row for a single value.
    if (Number.isFinite(v) && (t < t1 || dayMap.has(dayOf(t)))) {
      const d = day(dayOf(t));
      d.tmin = Math.min(d.tmin, v);
      d.tmax = Math.max(d.tmax, v);
    }
    if (t === t0) continue;
    const p = at("precipitation", t);
    const d = day(dayOf(t - HOUR / 2));
    if (Number.isFinite(p)) { d.precip += p; d.hours++; } else d.missing++;
  }
  const daily = [...dayMap.values()]
    // A day none of whose hours has a value yet says nothing.
    .filter((d) => d.hours > 0 || Number.isFinite(d.tmin))
    .sort((a, b) => a.key - b.key).map((d) => {
    const start = fromLocal(d.key * DAY, tz), end = fromLocal((d.key + 1) * DAY, tz);
    const p = localParts(fromLocal(d.key * DAY + DAY / 2, tz), tz); // local noon of that day
    return {
      label: `${DAYS[p.day]} ${p.date} ${MONTHS[p.month]}`,
      tmin: Number.isFinite(d.tmin) ? d.tmin : NaN,
      tmax: Number.isFinite(d.tmax) ? d.tmax : NaN,
      precip: d.hours ? d.precip : NaN,
      // Cut off by the window (a zone away from UTC always loses part of the
      // first and last day), or short of data.
      partial: start < t0 || end > t1 || d.missing > 0,
    };
  });

  return {
    times, tz, t0, t1, temp, prec, daily,
    wind: wind.p50.some(Number.isFinite) ? wind : null,
    empty: !temp.p50.some(Number.isFinite) && !prec.p50.some(Number.isFinite),
    tempUnit: json.hourly_units?.temperature_2m || "°C",
    precUnit: json.hourly_units?.precipitation || "mm",
    windUnit: json.hourly_units?.wind_speed_10m || "km/h",
  };
}

// "25 Nov – 5 Dec 2026": the window as its first and last UTC day.
export function windowLabel(from, days = WINDOW_DAYS) {
  const a = new Date(from * 1000), b = new Date((from + (days - 1) * DAY) * 1000);
  const dm = (d) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
  return `${dm(a)}${sameYear ? "" : " " + a.getUTCFullYear()} – ${dm(b)} ${b.getUTCFullYear()}`;
}
