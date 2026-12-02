// Runs the seasonal processing (js/seasonal.js) over a captured response of
// the seasonal API, and pins down what the capture shows about the API.
//
//   node --test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  processSeasonal, seasonalParams, weekLabel, EC46_DAYS,
  NORMAL_YEARS, yearsBefore, comparisons, pastParams, pastCost, processPast,
  differences, TEMP_SCALE_MIN, PREC_SCALE_MIN,
} from "../js/seasonal.js";
import { quantile, CI_LO, CI_HI } from "../js/stats.js";
import { isoDay, parseIsoDay } from "../js/time.js";

const HERE = new URL(".", import.meta.url);
const capture = JSON.parse(readFileSync(
  new URL("../testdata/seasonal-maputo-gmt-2026-12-02.json", HERE), "utf8"));
const archive = JSON.parse(readFileSync(
  new URL("../testdata/archive-maputo-gmt-2023-12-02.json", HERE), "utf8"));
const DAY = 24 * 3600;
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} vs ${b}`);
const members = (base) =>
  Object.keys(capture.daily).filter((k) => k === base || k.startsWith(base + "_member"));

test("the request comes back as 51 members per variable, one value per UTC day", () => {
  const p = seasonalParams({ latitude: -25.9692, longitude: 32.5732 });
  assert.equal(p.timezone, "GMT");
  for (const v of p.daily.split(",")) assert.equal(members(v).length, 51, v);
  const t = capture.daily.time;
  assert.equal(isoDay(t[0]), "2026-12-02");
  assert.ok(t.every((x, i) => x % DAY === 0 && (i === 0 || x - t[i - 1] === DAY)));
  // The bare name is one more member (the control run), not the ensemble
  // mean: on the last day it sits well away from the mean of the other 50.
  const last = t.length - 1;
  const others = members("temperature_2m_max").slice(1).map((k) => capture.daily[k][last]);
  const mean = others.reduce((a, b) => a + b) / others.length;
  assert.ok(Math.abs(capture.daily.temperature_2m_max[last] - mean) > 0.5,
    "the capture no longer tells control and mean apart on its last day");
});

test("days are grouped into weeks from the first day; the remainder is dropped", () => {
  const d = processSeasonal(capture);
  assert.equal(capture.daily.time.length, 51);
  assert.equal(d.nWeeks, 7);
  assert.equal(d.droppedDays, 2);
  assert.equal(d.nMembers, 51);
  assert.deepEqual(d.labels, ["2–8 Dec", "9–15 Dec", "16–22 Dec", "23–29 Dec",
    "30 Dec – 5 Jan", "6–12 Jan", "13–19 Jan"]);
  assert.deepEqual([isoDay(d.t0), isoDay(d.t1)], ["2026-12-02", "2027-01-20"]);
  d.starts.forEach((s, i) => {
    assert.equal(d.ends[i] - s, 7 * DAY);
    assert.equal(d.mids[i], s + 3.5 * DAY);
    if (i) assert.equal(s, d.ends[i - 1]);
  });
  assert.deepEqual([d.tempUnit, d.precUnit], ["°C", "mm"]);
});

test("each member's week is aggregated first, then percentiles across members", () => {
  const d = processSeasonal(capture);
  const w = 3, days = [21, 22, 23, 24, 25, 26, 27];
  const perMember = (base, mean) => members(base)
    .map((k) => days.reduce((sum, i) => sum + capture.daily[k][i], 0) / (mean ? 7 : 1))
    .sort((a, b) => a - b);

  const sums = perMember("precipitation_sum", false);
  near(d.prec.p50[w], quantile(sums, 0.5), "precipitation median");
  near(d.prec.lo[w], quantile(sums, CI_LO), "precipitation low");
  near(d.prec.hi[w], quantile(sums, CI_HI), "precipitation high");
  const maxima = perMember("temperature_2m_max", true);
  near(d.tmax.p50[w], quantile(maxima, 0.5), "max median");
  near(d.tmin.hi[w], quantile(perMember("temperature_2m_min", true), CI_HI), "min high");

  // The order matters, which is the point: summing each day's median gives a
  // different (here much drier) week than the median of the members' sums,
  // because the members put their rain on different days.
  const medianOfDays = days.reduce((sum, i) => sum + quantile(
    members("precipitation_sum").map((k) => capture.daily[k][i]).sort((a, b) => a - b), 0.5), 0);
  assert.ok(medianOfDays < d.prec.p50[w] * 0.8,
    `sum of daily medians ${medianOfDays} vs median of weekly sums ${d.prec.p50[w]}`);

  for (let i = 0; i < d.nWeeks; i++) {
    for (const s of [d.tmax, d.tmin, d.prec]) assert.ok(s.lo[i] <= s.p50[i] && s.p50[i] <= s.hi[i]);
    assert.ok(d.tmin.p50[i] < d.tmax.p50[i]);
    assert.ok(d.prec.lo[i] >= 0);
  }
});

test("a member that lacks a day sits that week out", () => {
  const holed = structuredClone(capture);
  holed.daily.precipitation_sum_member07[23] = null;
  const d = processSeasonal(holed), full = processSeasonal(capture);
  const sums = members("precipitation_sum").filter((k) => k !== "precipitation_sum_member07")
    .map((k) => [21, 22, 23, 24, 25, 26, 27].reduce((sum, i) => sum + capture.daily[k][i], 0))
    .sort((a, b) => a - b);
  near(d.prec.p50[3], quantile(sums, 0.5), "median over the remaining 50");
  assert.deepEqual(d.prec.p50.slice(0, 3), full.prec.p50.slice(0, 3));
  assert.deepEqual(d.tmax, full.tmax);
});

test("the EC46 → SEAS5 hand-over is marked when the data reaches it", () => {
  const d = processSeasonal(capture);
  assert.equal(EC46_DAYS, 46);
  assert.equal(isoDay(d.seam), "2027-01-17"); // 2 Dec + 46 days, inside the seventh week
  assert.ok(d.seam > d.starts[6] && d.seam < d.ends[6]);
  // Six weeks of data end before it.
  const short = structuredClone(capture);
  for (const k of Object.keys(short.daily)) short.daily[k] = short.daily[k].slice(0, 42);
  const s = processSeasonal(short);
  assert.equal(s.nWeeks, 6);
  assert.equal(s.droppedDays, 0);
  assert.equal(s.seam, null);
});

test("weeks are labelled by their first and last day", () => {
  const week = (iso) => { const s = parseIsoDay(iso); return weekLabel(s, s + 7 * DAY); };
  assert.equal(week("2026-12-02"), "2–8 Dec");
  assert.equal(week("2026-12-30"), "30 Dec – 5 Jan");
  assert.equal(week("2027-02-24"), "24 Feb – 2 Mar");
});

test("the comparisons on offer: the normal, then thirty years, latest first", () => {
  const d = processSeasonal(capture);
  const list = comparisons(d.t0, d.t1);
  assert.equal(NORMAL_YEARS, 30);
  assert.equal(list.length, 31);
  assert.deepEqual(list[0].back, Array.from({ length: 30 }, (_, i) => i + 1));
  assert.equal(list[0].option, "30-year normal (1996/97 – 2025/26)");
  // The window runs from December into January, so a year is named for both.
  assert.deepEqual(list.slice(1, 3).map((c) => [c.id, c.label, c.back]),
    [["2025", "2025/26", [1]], ["2024", "2024/25", [2]]]);
  assert.deepEqual([list[4].label, list[27].label, list[30].label], ["2022/23", "1999/00", "1996/97"]);
  // One that stays inside a calendar year is just that year.
  const t0 = parseIsoDay("2027-02-01");
  assert.equal(comparisons(t0, t0 + 70 * DAY)[1].label, "2026");
  // The window's last day is its end minus one: ending on 1 Jan 00:00 is no crossing.
  assert.equal(comparisons(parseIsoDay("2026-12-18"), parseIsoDay("2027-01-01"))[1].label, "2025");
});

test("the same calendar date in an earlier year", () => {
  const back = (iso, n) => isoDay(yearsBefore(parseIsoDay(iso), n));
  assert.equal(back("2026-12-02", 1), "2025-12-02");
  assert.equal(back("2026-12-02", 30), "1996-12-02");
  assert.equal(back("2028-02-29", 4), "2024-02-29");
  assert.equal(back("2028-02-29", 1), "2027-03-01");
});

test("a comparison is requested as one range, first window's start to last window's end", () => {
  const d = processSeasonal(capture);
  const place = { latitude: -25.9692, longitude: 32.5732 };
  const one = pastParams(place, d.t0, d.t1, [1]);
  // Seven weeks from 2 Dec: the last day is 19 Jan.
  assert.deepEqual([one.start_date, one.end_date], ["2025-12-02", "2026-01-19"]);
  assert.equal(one.daily, seasonalParams(place).daily);
  assert.equal(one.timezone, "GMT");
  const normal = pastParams(place, d.t0, d.t1, comparisons(d.t0, d.t1)[0].back);
  assert.deepEqual([normal.start_date, normal.end_date], ["1996-12-02", "2026-01-19"]);
  // The charge follows days and variables. Verbatim X-RateLimit-Cost values
  // from 2026-12-02: 3.9 for 2025-12-02…2026-06-01, 230.87143 for 1996-12-02…2026-06-01.
  const cost = (start_date, end_date) => pastCost({ ...one, start_date, end_date });
  near(cost("2025-12-02", "2026-06-01"), 3.9, "a year");
  assert.ok(Math.abs(cost("1996-12-02", "2026-06-01") - 230.87143) < 1e-4);
});

test("a past year is cut into the forecast's weeks and aggregated like a member", () => {
  const d = processSeasonal(capture);
  const a = archive.daily;
  assert.equal(isoDay(a.time[0]), "2023-12-02");
  assert.ok(a.time.every((x, i) => x % DAY === 0 && (i === 0 || x - a.time[i - 1] === DAY)));
  const p = processPast(archive, d.t0, d.nWeeks, [1]);
  assert.equal(p.empty, false);
  for (const s of [p.tmax, p.tmin, p.prec]) assert.equal(s.length, d.nWeeks);
  // Week 3 of the forecast is 23–29 Dec 2026; a year back that is 23–29 Dec 2025.
  const i0 = a.time.indexOf(parseIsoDay("2025-12-23"));
  const week = (key) => a[key].slice(i0, i0 + 7).reduce((x, y) => x + y, 0);
  near(p.prec[3], week("precipitation_sum"), "precipitation total");
  near(p.tmax[3], week("temperature_2m_max") / 7, "mean of the maxima");
  near(p.tmin[3], week("temperature_2m_min") / 7, "mean of the minima");
  for (let w = 0; w < d.nWeeks; w++) assert.ok(p.tmin[w] < p.tmax[w] && p.prec[w] >= 0);
});

test("the normal is the median across the years, week by week", () => {
  const d = processSeasonal(capture);
  const years = [1, 2, 3].map((n) => processPast(archive, d.t0, d.nWeeks, [n]));
  const normal = processPast(archive, d.t0, d.nWeeks, [1, 2, 3]);
  for (const name of ["tmax", "tmin", "prec"]) {
    for (let w = 0; w < d.nWeeks; w++) {
      const sorted = years.map((y) => y[name][w]).sort((x, y) => x - y);
      near(normal[name][w], sorted[1], `${name}, week ${w}`);
    }
  }
  // The capture holds three years: a fourth, which it lacks, is left out
  // rather than dragging the others to NaN.
  assert.deepEqual(processPast(archive, d.t0, d.nWeeks, [1, 2, 3, 4]), normal);
});

test("a comparison with gaps, or with nothing", () => {
  const d = processSeasonal(capture);
  const full = processPast(archive, d.t0, d.nWeeks, [1]);
  // A missing day costs its week, for that variable only.
  const holed = structuredClone(archive);
  holed.daily.precipitation_sum[holed.daily.time.indexOf(parseIsoDay("2025-12-24"))] = null;
  const p = processPast(holed, d.t0, d.nWeeks, [1]);
  assert.ok(Number.isNaN(p.prec[3]));
  assert.deepEqual(p.prec.filter((_, w) => w !== 3), full.prec.filter((_, w) => w !== 3));
  assert.deepEqual(p.tmax, full.tmax);
  assert.equal(p.empty, false);
  // A year outside the answer, an answer of nulls, an answer without the
  // variables: all "no data", none of them an error.
  assert.equal(processPast(archive, d.t0, d.nWeeks, [10]).empty, true);
  const nulls = structuredClone(archive);
  for (const k of Object.keys(nulls.daily)) if (k !== "time") nulls.daily[k] = nulls.daily[k].map(() => null);
  assert.equal(processPast(nulls, d.t0, d.nWeeks, [1]).empty, true);
  assert.equal(processPast({ daily: { time: archive.daily.time } }, d.t0, d.nWeeks, [1]).empty, true);
  assert.equal(processPast({}, d.t0, d.nWeeks, [1]).empty, true);
});

test("the table's bars: forecast minus comparison, on a scale that survives an outlier", () => {
  const series = (...p50) => ({ p50 });
  const data = { tmin: series(20, 21, 22), tmax: series(30, 31, 32), prec: series(5, 5, 5) };
  const d = differences(data, { tmin: [21, 21, NaN], tmax: [27, 31.5, 32], prec: [2, 9, 5] });
  assert.deepEqual(d.tmin.diff, [-1, 0, NaN]);
  assert.deepEqual(d.tmax.diff, [3, -0.5, 0]);
  assert.deepEqual(d.prec.diff, [3, -4, 0]);
  // Minima and maxima share the largest difference in either…
  assert.deepEqual([d.tmin.scale, d.tmax.scale], [3, 3]);
  // …and small differences don't get stretched to full bars.
  assert.equal(d.prec.scale, PREC_SCALE_MIN);
  const close = differences(data, { tmin: [20.2, 21, 22], tmax: [30, 31, 31.9], prec: [5, 5, 5] });
  assert.equal(close.tmin.scale, TEMP_SCALE_MIN);
  // One week of 300 mm among twenty ordinary ones doesn't set the scale.
  const wet = { ...data, prec: series(...Array(21).fill(10)) };
  const pastPrec = Array.from({ length: 21 }, (_, i) => i === 7 ? 300 : 10 + i);
  const w = differences(wet, { tmin: [], tmax: [], prec: pastPrec });
  assert.equal(w.prec.diff[7], -290);
  assert.ok(w.prec.scale >= 10 && w.prec.scale <= 20, `scale ${w.prec.scale}`);
  // Nothing to compare: the floors, not NaN.
  const none = differences(data, { tmin: [NaN, NaN, NaN], tmax: [NaN, NaN, NaN], prec: [NaN, NaN, NaN] });
  assert.deepEqual([none.tmin.scale, none.prec.scale], [TEMP_SCALE_MIN, PREC_SCALE_MIN]);
});
