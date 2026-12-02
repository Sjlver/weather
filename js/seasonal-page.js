// seasonal.html: the six-month ECMWF ensemble outlook, as weekly values.

import { $, initPage } from "./page.js";
import { fetchJson } from "./api.js";
import { chartGroup, cssVar } from "./charts.js";
import { CI_LABEL } from "./stats.js";
import { SEASONAL_API, seasonalParams, processSeasonal } from "./seasonal.js";

let data = null;

// Daily values are over UTC days (see seasonal.js), so the axis is too.
const frame = () => ({
  t0: data.t0, t1: data.t1, tz: "UTC", axis: "weeks", now: false,
  marks: data.seam ? [{ t: data.seam, label: "SEAS5 →" }] : [],
});
const range = (s, i, digits) => `${s.lo[i].toFixed(digits)} … ${s.hi[i].toFixed(digits)}`;

const redraw = chartGroup([
  {
    canvas: $("temp-chart"),
    spec: () => data && {
      // Weekly means, drawn at the middle of their week.
      kind: "line", ...frame(), times: data.mids, suffix: data.tempUnit === "°C" ? "°" : data.tempUnit,
      series: [
        { ...data.tmax, colour: cssVar("--temp"), band: cssVar("--temp-band") },
        { ...data.tmin, colour: cssVar("--tmin"), band: cssVar("--tmin-band") },
      ],
      tooltip: (i) => Number.isFinite(data.tmax.p50[i]) ? [
        data.labels[i],
        `max ${data.tmax.p50[i].toFixed(1)} ${data.tempUnit} (${range(data.tmax, i, 1)})`,
        `min ${data.tmin.p50[i].toFixed(1)} ${data.tempUnit} (${range(data.tmin, i, 1)})`,
      ] : null,
    },
  },
  {
    canvas: $("precip-chart"),
    spec: () => data && {
      kind: "bar", ...frame(), starts: data.starts, ends: data.ends, ...data.prec,
      tooltip: (i) => Number.isFinite(data.prec.p50[i]) ? [
        data.labels[i],
        `median ${data.prec.p50[i].toFixed(0)} ${data.precUnit}`,
        `${CI_LABEL}: ${range(data.prec, i, 0)}`,
      ] : null,
    },
  },
]);

function renderWeeklyTable() {
  const tbody = $("weekly-table").querySelector("tbody");
  tbody.innerHTML = "";
  const cell = (s, i, digits) =>
    `<td>${s.p50[i].toFixed(digits)} <span class="spread">${s.lo[i].toFixed(digits)} – ${s.hi[i].toFixed(digits)}</span></td>`;
  for (let i = 0; i < data.nWeeks; i++) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${data.labels[i]}</td>` +
      cell(data.tmin, i, 1) + cell(data.tmax, i, 1) + cell(data.prec, i, 0);
    tbody.appendChild(tr);
  }
  $("weekly-panel").hidden = data.nWeeks === 0;
}

initPage({
  what: "seasonal outlook",
  info: () => `${data ? data.nMembers : 51} members · weekly`,
  fetch: (place) => fetchJson(SEASONAL_API + "?" + new URLSearchParams(seasonalParams(place))),
  show(json) {
    data = processSeasonal(json);
    if (!data.nWeeks) throw new Error("the response holds less than a week of data");
    $("temp-title").textContent = `Temperature (2 m, weekly mean of daily max and min)`;
    $("precip-title").textContent = `Precipitation (weekly totals, ${data.precUnit})`;
    $("th-tmin").textContent = `Min (${data.tempUnit})`;
    $("th-tmax").textContent = `Max (${data.tempUnit})`;
    $("th-prec").textContent = `Precipitation (${data.precUnit})`;
    redraw();
    renderWeeklyTable();
  },
});
