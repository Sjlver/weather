// Seasonal outlook (seasonal.html): Open-Meteo's seasonal API, by default the
// "ECMWF seasonal seamless" ensemble — 51 members, EC46 for the first 46 days
// and SEAS5 after that, about six months of daily values in all.
// Pure: no fetch, no DOM.

import { memberKeys, spread } from "./stats.js";
import { MONTHS } from "./time.js";

export const SEASONAL_API = "https://seasonal-api.open-meteo.com/v1/seasonal";

const DAY = 24 * 3600, WEEK = 7 * DAY;
// Lead time at which the response switches from EC46 to SEAS5, counted from
// the first day returned. The docs give "the first 46 days"; whether that is
// counted from today or from the run's start a day earlier is not stated, so
// the marker on the charts is good to about a day.
export const EC46_DAYS = 46;

export function seasonalParams(place) {
  return {
    latitude: place.latitude,
    longitude: place.longitude,
    daily: "temperature_2m_max,temperature_2m_min,precipitation_sum",
    timeformat: "unixtime",
    // Daily values are then over UTC days rather than local ones. Averaged
    // into weeks, a day boundary a few hours off moves nothing that this
    // far out could be told apart.
    timezone: "GMT",
  };
}

// "2–8 Dec", "30 Dec – 5 Jan": a week by its first and last (UTC) day.
export function weekLabel(start, end) {
  const a = new Date(start * 1000), b = new Date((end - DAY) * 1000);
  return a.getUTCMonth() === b.getUTCMonth()
    ? `${a.getUTCDate()}–${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]}`
    : `${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]} – ${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]}`;
}

// 180-odd daily values are too many to read, and too noisy to mean anything
// individually this far ahead, so the page shows weeks: seven-day blocks
// counted from the first day of the forecast (not calendar weeks — the first
// block is the one with the most skill, and it should be a whole one).
//
// The aggregate is taken per member first — each member's weekly mean of the
// daily maxima and minima, and its weekly precipitation total — and only then
// the percentiles across members. The other order would describe a week made
// of each day's median, which no member forecasts.
//
// Days left over after the last whole week are dropped (`droppedDays`). A
// member that lacks a day in some week sits that week out.
export function processSeasonal(json) {
  const d = json.daily;
  const days = d.time;
  const nWeeks = Math.floor(days.length / 7);
  const keys = {
    tmax: memberKeys(d, "temperature_2m_max"),
    tmin: memberKeys(d, "temperature_2m_min"),
    prec: memberKeys(d, "precipitation_sum"),
  };

  const out = {
    starts: [], ends: [], mids: [], labels: [],
    tmax: { lo: [], p50: [], hi: [] },
    tmin: { lo: [], p50: [], hi: [] },
    prec: { lo: [], p50: [], hi: [] },
  };
  // One member's aggregate over week w, or null if it lacks a day.
  const weekly = (key, w, mean) => {
    let sum = 0;
    for (let i = w * 7; i < w * 7 + 7; i++) {
      const v = d[key][i];
      if (v == null) return null;
      sum += v;
    }
    return mean ? sum / 7 : sum;
  };
  for (let w = 0; w < nWeeks; w++) {
    const start = days[w * 7], end = start + WEEK;
    out.starts.push(start);
    out.ends.push(end);
    out.mids.push(start + WEEK / 2);
    out.labels.push(weekLabel(start, end));
    for (const [name, mean] of [["tmax", true], ["tmin", true], ["prec", false]]) {
      const s = spread(keys[name].map((k) => weekly(k, w, mean)));
      out[name].lo.push(s.lo);
      out[name].p50.push(s.p50);
      out[name].hi.push(s.hi);
    }
  }

  const t0 = days[0], t1 = t0 + nWeeks * WEEK;
  const seam = t0 + EC46_DAYS * DAY;
  return {
    ...out,
    t0, t1, nWeeks,
    nMembers: keys.tmax.length,
    droppedDays: days.length - nWeeks * 7,
    seam: seam < t1 ? seam : null,
    tempUnit: json.daily_units?.temperature_2m_max || "°C",
    precUnit: json.daily_units?.precipitation_sum || "mm",
  };
}
