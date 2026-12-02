// Seasonal outlook (seasonal.html): Open-Meteo's seasonal API, by default the
// "ECMWF seasonal seamless" ensemble — 51 members, EC46 for the first 46 days
// and SEAS5 after that, about six months of daily values in all.
//
// For comparison, the same weeks of earlier years from the historical weather
// API (the ERA5 reanalysis): one past year, or the median of thirty.
// Pure: no fetch, no DOM.

import { memberKeys, spread, quantile } from "./stats.js";
import { MONTHS, isoDay, parseIsoDay } from "./time.js";

export const SEASONAL_API = "https://seasonal-api.open-meteo.com/v1/seasonal";
export const ARCHIVE_API = "https://archive-api.open-meteo.com/v1/archive";

const DAILY = "temperature_2m_max,temperature_2m_min,precipitation_sum";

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
    daily: DAILY,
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

// One series' aggregate over the seven days from index i — the mean, or the
// sum — or null if it lacks one of them.
function weekAgg(values, i, mean) {
  let sum = 0;
  for (let j = i; j < i + 7; j++) {
    const v = values?.[j];
    if (v == null) return null;
    sum += v;
  }
  return mean ? sum / 7 : sum;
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
  for (let w = 0; w < nWeeks; w++) {
    const start = days[w * 7], end = start + WEEK;
    out.starts.push(start);
    out.ends.push(end);
    out.mids.push(start + WEEK / 2);
    out.labels.push(weekLabel(start, end));
    for (const [name, mean] of [["tmax", true], ["tmin", true], ["prec", false]]) {
      const s = spread(keys[name].map((k) => weekAgg(d[k], w * 7, mean)));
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

/* ---------------- comparison with earlier years ---------------- */
// How many years the normal is taken over, and how many single years are on
// offer: thirty, the span climate normals are conventionally given for.
export const NORMAL_YEARS = 30;

// 00:00 UTC of the same calendar date `years` earlier (29 Feb lands on 1 Mar).
export function yearsBefore(t, years) {
  const d = new Date(t * 1000);
  return Date.UTC(d.getUTCFullYear() - years, d.getUTCMonth(), d.getUTCDate()) / 1000;
}

// What the forecast window t0…t1 can be compared with: the normal, then each
// of the last NORMAL_YEARS years, latest first. `back` lists how many years
// before the forecast the comparison's windows start. A window that crosses
// New Year is named for both years ("2025/26"); `id` is its first year, which
// still means the same window when the page is opened a year later.
export function comparisons(t0, t1) {
  const y0 = new Date(t0 * 1000).getUTCFullYear();
  const y1 = new Date((t1 - DAY) * 1000).getUTCFullYear();
  const name = (n) => y0 === y1 ? String(y0 - n)
    : `${y0 - n}/${String((y1 - n) % 100).padStart(2, "0")}`;
  const all = Array.from({ length: NORMAL_YEARS }, (_, i) => i + 1);
  return [
    {
      id: "normal", label: `${NORMAL_YEARS}-year normal`,
      option: `${NORMAL_YEARS}-year normal (${name(NORMAL_YEARS)} – ${name(1)})`, back: all,
    },
    ...all.map((n) => ({ id: String(y0 - n), label: name(n), option: name(n), back: [n] })),
  ];
}

// The request for a comparison: one range from the start of its earliest
// window to the end of its latest. For the normal that is thirty years of
// daily values in one answer (about 300 kB), half of them outside the windows
// — the API takes one range per request, and one request beats thirty.
export function pastParams(place, t0, t1, back) {
  return {
    latitude: place.latitude,
    longitude: place.longitude,
    start_date: isoDay(yearsBefore(t0, Math.max(...back))),
    end_date: isoDay(yearsBefore(t0, Math.min(...back)) + (t1 - t0) - DAY),
    daily: DAILY,
    timeformat: "unixtime",
    timezone: "GMT", // UTC days, like the forecast's
  };
}

// What Open-Meteo charges for that request, in API calls (see api.js):
// 3.9 for a single year, 231 for the normal.
export function pastCost(params) {
  const days = (parseIsoDay(params.end_date) - parseIsoDay(params.start_date)) / DAY + 1;
  return days / 14 * params.daily.split(",").length / 10;
}

// The forecast's weeks in earlier years: for each year in `back` the same
// seven-day blocks, counted from the forecast's first calendar date in that
// year and aggregated the way a member's are; then the median across the
// years. For a single year that is the year's own value. The median rather
// than the mean a climate normal usually is, because it is set against the
// forecast's median — in a dry season the median week has no rain while the
// mean week has some, and a forecast would look drier than normal for
// nothing but the choice of statistic.
// A week some year lacks a day of is left out of that year; a week no year
// has comes out as NaN.
export function processPast(json, t0, nWeeks, back) {
  const d = json.daily || {};
  const index = new Map((d.time || []).map((t, i) => [t, i]));
  const out = { tmax: [], tmin: [], prec: [] };
  for (let w = 0; w < nWeeks; w++) {
    for (const [name, key, mean] of [
      ["tmax", "temperature_2m_max", true],
      ["tmin", "temperature_2m_min", true],
      ["prec", "precipitation_sum", false],
    ]) {
      out[name].push(spread(back.map((n) => {
        const i = index.get(yearsBefore(t0, n) + w * WEEK);
        return i == null ? null : weekAgg(d[key], i, mean);
      })).p50);
    }
  }
  return {
    ...out,
    empty: ![...out.tmax, ...out.tmin, ...out.prec].some(Number.isFinite),
  };
}

// How far the forecast's median is from the comparison, week by week, and the
// difference a full-length bar in the table stands for (`scale`).
// The two temperature columns share a scale — the largest difference in
// either, and at least TEMP_SCALE_MIN so that a forecast a few tenths off the
// normal doesn't fill the table with full bars. Precipitation takes the 90th
// percentile of its differences instead: one week of 300 mm in the past year
// would otherwise shrink every other bar to nothing. Bars beyond the scale
// are drawn full.
export const TEMP_SCALE_MIN = 2, PREC_SCALE_MIN = 10;
export function differences(data, past) {
  const diff = (name) => data[name].p50.map((v, i) => v - past[name][i]);
  const sizes = (ds) => ds.map(Math.abs).filter(Number.isFinite).sort((a, b) => a - b);
  const tmin = diff("tmin"), tmax = diff("tmax"), prec = diff("prec");
  const tScale = Math.max(TEMP_SCALE_MIN, ...sizes([...tmin, ...tmax]));
  const pScale = Math.max(PREC_SCALE_MIN, quantile(sizes(prec), 0.9) || 0);
  return {
    tmin: { diff: tmin, scale: tScale },
    tmax: { diff: tmax, scale: tScale },
    prec: { diff: prec, scale: pScale },
  };
}
