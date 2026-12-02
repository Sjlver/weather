// Runs the seasonal processing (js/seasonal.js) over a captured response of
// the seasonal API, and pins down what the capture shows about the API.
//
//   node --test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { processSeasonal, seasonalParams, weekLabel, EC46_DAYS } from "../js/seasonal.js";
import { quantile, CI_LO, CI_HI } from "../js/stats.js";
import { isoDay, parseIsoDay } from "../js/time.js";

const HERE = new URL(".", import.meta.url);
const capture = JSON.parse(readFileSync(
  new URL("../testdata/seasonal-maputo-gmt-2026-12-02.json", HERE), "utf8"));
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
