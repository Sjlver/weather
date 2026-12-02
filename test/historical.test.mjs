// Runs the past-weather processing (js/historical.js) over a captured
// response of the historical forecast API, and checks the arithmetic around
// the ?from= window.
//
//   node --test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  processHistorical, historicalParams, resolveFrom, neighbours, latestFrom, windowLabel, EARLIEST,
} from "../js/historical.js";
import { isoDay, parseIsoDay } from "../js/time.js";

const HERE = new URL(".", import.meta.url);
const capture = JSON.parse(readFileSync(
  new URL("../testdata/historical-maputo-gmt-2026-11-16.json", HERE), "utf8"));
const TZ = "Africa/Maputo"; // UTC+2, no DST
const FROM = parseIsoDay("2026-11-16");
const H = 3600, DAY = 24 * H;
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} vs ${b}`);

test("the request covers the window plus the day its last hour is labelled with", () => {
  const p = historicalParams({ latitude: -25.9692, longitude: 32.5732 }, FROM);
  assert.equal(p.start_date, "2026-11-16");
  assert.equal(p.end_date, "2026-11-26"); // ten days, and 00:00 of the eleventh
  assert.equal(p.timezone, "GMT");
  assert.equal(p.timeformat, "unixtime");
  // No precipitation_probability: it is a forecast quantity, and an hourly
  // probability has no honest 6-hourly aggregate.
  assert.ok(!p.hourly.includes("probability"));
  // The capture is this request, cut down to two days.
  assert.deepEqual(Object.keys(capture.hourly), ["time", ...p.hourly.split(",")]);
  assert.equal(capture.hourly.time[0], FROM);
  assert.equal(capture.hourly.time[1] - capture.hourly.time[0], H);
});

test("temperature and wind stay hourly, from the first instant of the window to its last", () => {
  const d = processHistorical(capture, TZ, FROM, 2);
  assert.equal(d.times.length, 49); // 48 hours, both ends included
  assert.equal(d.times[0], FROM);
  assert.equal(d.times.at(-1), FROM + 2 * DAY);
  assert.deepEqual([d.t0, d.t1], [FROM, FROM + 2 * DAY]);
  assert.deepEqual(d.temp.p50, capture.hourly.temperature_2m.slice(0, 49));
  assert.deepEqual(d.wind.p50, capture.hourly.wind_speed_10m.slice(0, 49));
  assert.deepEqual(d.wind.dir, capture.hourly.wind_direction_10m.slice(0, 49));
  // A single series: there is nothing to draw a band from.
  assert.equal(d.temp.lo, undefined);
  assert.equal(d.empty, false);
  assert.deepEqual([d.tempUnit, d.precUnit, d.windUnit], ["°C", "mm", "km/h"]);
});

test("precipitation is summed into 6-h intervals ending at 06/12/18/00 UTC", () => {
  const d = processHistorical(capture, TZ, FROM, 2);
  assert.equal(d.prec.ends.length, 8);
  assert.deepEqual(d.prec.ends.map((t) => (t / H) % 24), [6, 12, 18, 0, 6, 12, 18, 0]);
  d.prec.ends.forEach((end, i) => assert.equal(end - d.prec.starts[i], 6 * H));
  assert.equal(d.prec.starts[0], FROM);
  // An hourly value covers the hour *ending* at its timestamp. The capture
  // opens with 0.3 mm labelled 00:00 — rain that fell before the window —
  // and has 0.5 mm at 01:00 and 02:00: the first interval is 1.0, not 1.3.
  assert.deepEqual(capture.hourly.precipitation.slice(0, 3), [0.3, 0.5, 0.5]);
  near(d.prec.p50[0], 1.0, "first interval");
  // …and 0.5 mm at 16:00, in the interval that ends 18:00.
  near(d.prec.p50[2], 0.5, "third interval");
  const total = capture.hourly.precipitation.slice(1, 49).reduce((a, b) => a + b);
  near(d.prec.p50.reduce((a, b) => a + b), total, "sum of the intervals");
});

test("days are local days; the ones the UTC window cuts into are marked partial", () => {
  const d = processHistorical(capture, TZ, FROM, 2);
  // The window opens at 02:00 local on Monday and closes at 02:00 on Wednesday.
  assert.deepEqual(d.daily.map((x) => [x.label, x.partial]),
    [["Mon 16 Nov", true], ["Tue 17 Nov", false], ["Wed 18 Nov", true]]);
  // Tuesday local is 22:00 UTC Monday to 22:00 UTC Tuesday: instants 22…45
  // for the temperature range, hours ending 23…46 for the precipitation.
  const tue = capture.hourly.temperature_2m.slice(22, 46);
  assert.equal(d.daily[1].tmin, Math.min(...tue));
  assert.equal(d.daily[1].tmax, Math.max(...tue));
  near(d.daily[1].precip, capture.hourly.precipitation.slice(23, 47).reduce((a, b) => a + b), "Tuesday");
  near(d.daily[0].precip, 1.5, "Monday"); // 0.5 + 0.5 + 0.5, without the 0.3 from before the window
});

test("hours the response does not have come out blank, not as zero", () => {
  // Ask for a third day of a two-and-a-bit-day capture: the response ends at
  // 23:00 on the 18th, one hour short of the window.
  const d = processHistorical(capture, TZ, FROM, 3);
  assert.ok(Number.isNaN(d.temp.p50.at(-1)));
  assert.equal(d.temp.p50.at(-2), capture.hourly.temperature_2m.at(-1));
  assert.ok(Number.isNaN(d.prec.p50.at(-1)), "an interval missing an hour has no total");
  assert.ok(Number.isFinite(d.prec.p50.at(-2)));
  assert.equal(d.daily.at(-1).partial, true);

  // The shape values beyond the forecast's reach arrive in: null.
  const nulled = structuredClone(capture);
  for (const k of Object.keys(nulled.hourly)) {
    if (k !== "time") nulled.hourly[k] = nulled.hourly[k].map(() => null);
  }
  const e = processHistorical(nulled, TZ, FROM, 2);
  assert.equal(e.empty, true);
  assert.equal(e.wind, null);
  assert.deepEqual(e.daily, [], "days without a single value get no row");
});

test("the default window starts a week ago; ?from= is clamped to what is on offer", () => {
  const now = Date.UTC(2026, 11, 2, 9, 30) / 1000;
  assert.equal(isoDay(latestFrom(now)), "2026-11-25");
  for (const missing of [null, "", "last-week", "2026-02-30"]) {
    assert.equal(isoDay(resolveFrom(missing, now)), "2026-11-25", String(missing));
  }
  assert.equal(isoDay(resolveFrom("2026-06-01", now)), "2026-06-01");
  assert.equal(isoDay(resolveFrom("2026-12-01", now)), "2026-11-25", "later than the default");
  assert.equal(isoDay(resolveFrom("2031-01-01", now)), "2026-11-25", "the future");
  assert.equal(isoDay(resolveFrom("1999-01-01", now)), EARLIEST);
});

test("earlier and later step by a week, and stop at the ends", () => {
  const now = Date.UTC(2026, 11, 2, 9, 30) / 1000;
  const iso = (n) => ({ earlier: n.earlier && isoDay(n.earlier), later: n.later && isoDay(n.later) });
  assert.deepEqual(iso(neighbours(latestFrom(now), now)), { earlier: "2026-11-18", later: null });
  assert.deepEqual(iso(neighbours(parseIsoDay("2026-11-11"), now)), { earlier: "2026-11-04", later: "2026-11-18" });
  // Less than a week from an end: go to the end rather than past it.
  assert.deepEqual(iso(neighbours(parseIsoDay("2026-11-22"), now)), { earlier: "2026-11-15", later: "2026-11-25" });
  assert.deepEqual(iso(neighbours(parseIsoDay("2016-01-03"), now)), { earlier: "2016-01-01", later: "2016-01-10" });
  assert.deepEqual(iso(neighbours(parseIsoDay(EARLIEST), now)), { earlier: null, later: "2016-01-08" });
});

test("the window is labelled by its first and last day", () => {
  assert.equal(windowLabel(FROM), "16 Nov – 25 Nov 2026");
  assert.equal(windowLabel(parseIsoDay("2026-12-28")), "28 Dec 2026 – 6 Jan 2027");
});
