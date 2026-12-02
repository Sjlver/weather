// index.html: the 10-day WeatherNext 2 ensemble forecast.

import { $, initPage } from "./page.js";
import { fetchJson } from "./api.js";
import { chartGroup, cssVar } from "./charts.js";
import { CI_HI, CI_LABEL } from "./stats.js";
import { localParts, rangeLabel, hhmm, DAYS } from "./time.js";
import { FORECAST_API, forecastParams, processForecast, compass } from "./forecast.js";

const H6 = 6 * 3600;
let data = null; // processed forecast

// Every chart spans the data, extended left by one interval so the first
// precipitation bar has room.
const frame = () => ({ t0: data.times[0] - H6, t1: data.times[data.times.length - 1], tz: data.tz });
const when = (t) => { const p = localParts(t, data.tz); return `${DAYS[p.day]} ${hhmm(p)}`; };

const redraw = chartGroup([
  {
    canvas: $("temp-chart"),
    spec: () => data && {
      kind: "line", ...frame(), times: data.times, suffix: data.tempUnit === "°C" ? "°" : data.tempUnit,
      series: [{ ...data.temp, colour: cssVar("--temp"), band: cssVar("--temp-band") }],
      tooltip: (i) => Number.isFinite(data.temp.p50[i]) ? [
        when(data.times[i]),
        `median ${data.temp.p50[i].toFixed(1)} ${data.tempUnit}`,
        `${CI_LABEL}: ${data.temp.lo[i].toFixed(1)} … ${data.temp.hi[i].toFixed(1)}`,
      ] : null,
    },
  },
  {
    canvas: $("precip-chart"),
    spec: () => data && {
      // Bars: the interval (t-6h, t], right edge at the labelled tick.
      kind: "bar", ...frame(), starts: data.times.map((t) => t - H6), ends: data.times, ...data.prec,
      tooltip: (i) => Number.isFinite(data.prec.p50[i]) ? [
        rangeLabel(data.times[i] - H6, data.times[i], data.tz),
        `median ${data.prec.p50[i].toFixed(1)} ${data.precUnit}, P${Math.round(CI_HI * 100)}: ${data.prec.hi[i].toFixed(1)}`,
        `P(rain) ${(data.prec.prob[i] * 100).toFixed(0)} %`,
      ] : null,
    },
  },
  {
    canvas: $("wind-chart"),
    spec: () => data?.wind && {
      kind: "line", ...frame(), times: data.times, zeroBased: true,
      floor: data.windUnit === "km/h" ? 30 : 8,
      series: [{ ...data.wind, colour: cssVar("--wind"), band: cssVar("--wind-band") }],
      arrows: data.wind.dir,
      // Beaufort 8 (gale, also the tropical-storm threshold) and Beaufort 12
      // (hurricane force). Both are defined for 10 m sustained wind, which is
      // what this series is.
      refLines: data.windUnit === "km/h" ? [[62, "gale (Bft 8)"], [118, "hurricane force (Bft 12)"]] : null,
      tooltip: (i) => Number.isFinite(data.wind.p50[i]) ? [
        when(data.times[i]),
        `median ${Math.round(data.wind.p50[i])} ${data.windUnit}`,
        `${CI_LABEL}: ${Math.round(data.wind.lo[i])} … ${Math.round(data.wind.hi[i])}`,
        ...(Number.isFinite(data.wind.dir[i])
          ? [`from ${compass(data.wind.dir[i])} (${Math.round(data.wind.dir[i])}°)`] : []),
      ] : null,
    },
  },
]);

function renderDailyTable() {
  const { daily, precUnit } = data;
  const tbody = $("daily-table").querySelector("tbody");
  tbody.innerHTML = "";
  daily.forEach((d) => {
    const tr = document.createElement("tr");
    const fmt = (v) => v.toFixed(1);
    tr.innerHTML =
      `<td>${d.label}${d.partial ? ' <span class="partial">(partial)</span>' : ""}</td>` +
      `<td>${fmt(d.p50)} ${precUnit}</td>` +
      `<td>${fmt(d.lo)} – ${fmt(d.hi)} ${precUnit}</td>` +
      `<td><span class="probcell">` +
      `<span class="probtrack"><span class="probbar" style="width:${(d.prob * 100).toFixed(0)}%"></span></span>` +
      `<span class="probnum">${Math.round(d.prob * 100)} %</span></span></td>`;
    tbody.appendChild(tr);
  });
  $("daily-panel").hidden = daily.length === 0;
}

initPage({
  what: "forecast",
  info: () => `${data ? data.nMembers : 64} members · 6-hourly`,
  fetch: (place) => fetchJson(FORECAST_API + "?" + new URLSearchParams(forecastParams(place))),
  show(json, tz) {
    data = processForecast(json, tz);
    $("wind-panel").hidden = !data.wind;
    // Units go in the titles: "0.25 mm" and "100 km/h" are too wide for the
    // axis gutter, which is sized for the temperature chart's "27.5°".
    $("precip-title").textContent = `Precipitation (6 h totals, ${data.precUnit})`;
    $("wind-title").textContent = `Wind (10 m, ${data.windUnit})`;
    redraw();
    renderDailyTable();
  },
});
