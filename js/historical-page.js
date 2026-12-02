// historical.html: ten days of past weather, starting at ?from=YYYY-MM-DD.

import { $, initPage, setStatus } from "./page.js";
import { fetchJson } from "./api.js";
import { chartGroup, cssVar } from "./charts.js";
import { localParts, rangeLabel, hhmm, isoDay, DAYS, MONTHS } from "./time.js";
import { compass } from "./forecast.js";
import {
  HISTORICAL_API, EARLIEST, WINDOW_DAYS,
  historicalParams, processHistorical, resolveFrom, neighbours, latestFrom, windowLabel,
} from "./historical.js";

const now = Date.now() / 1000;
// The window is part of the address, so "earlier" and "later" are ordinary
// links, the back button works, and a view can be bookmarked or shared.
const from = resolveFrom(new URLSearchParams(location.search).get("from"), now);
let data = null;

/* ---------------- window navigation ---------------- */
function urlFor(start) {
  const url = new URL(location.href);
  // The default window goes without a parameter, so that link keeps meaning
  // "the last week" on whatever day it is opened.
  if (start === latestFrom(now)) url.searchParams.delete("from");
  else url.searchParams.set("from", isoDay(start));
  url.searchParams.delete("at");
  return url.pathname + url.search;
}

function initWindowNav() {
  const { earlier, later } = neighbours(from, now);
  for (const [id, target] of [["earlier", earlier], ["later", later]]) {
    const a = $(id);
    if (target == null) a.setAttribute("aria-disabled", "true");
    else a.href = urlFor(target);
  }
  $("window-label").textContent = windowLabel(from);
  const picker = $("from");
  picker.min = EARLIEST;
  picker.max = isoDay(latestFrom(now));
  picker.value = isoDay(from);
  picker.addEventListener("change", () => {
    // Cleared, or still being typed: not a date yet.
    if (!picker.value) return;
    location.assign(urlFor(resolveFrom(picker.value, now)));
  });
}

/* ---------------- charts ---------------- */
const frame = () => ({ t0: data.t0, t1: data.t1, tz: data.tz });
// Ten days hold most weekdays twice, so the date is part of the label.
const when = (t) => {
  const p = localParts(t, data.tz);
  return `${DAYS[p.day]} ${p.date} ${MONTHS[p.month]} ${hhmm(p)}`;
};

const redraw = chartGroup([
  {
    canvas: $("temp-chart"),
    spec: () => data && {
      kind: "line", ...frame(), times: data.times, suffix: data.tempUnit === "°C" ? "°" : data.tempUnit,
      series: [{ ...data.temp, colour: cssVar("--temp") }],
      tooltip: (i) => Number.isFinite(data.temp.p50[i])
        ? [when(data.times[i]), `${data.temp.p50[i].toFixed(1)} ${data.tempUnit}`] : null,
    },
  },
  {
    canvas: $("precip-chart"),
    spec: () => data && {
      kind: "bar", ...frame(), ...data.prec,
      tooltip: (i) => Number.isFinite(data.prec.p50[i]) ? [
        `${localParts(data.prec.ends[i], data.tz).date} ${MONTHS[localParts(data.prec.ends[i], data.tz).month]}`,
        rangeLabel(data.prec.starts[i], data.prec.ends[i], data.tz),
        `${data.prec.p50[i].toFixed(1)} ${data.precUnit}`,
      ] : null,
    },
  },
  {
    canvas: $("wind-chart"),
    spec: () => data?.wind && {
      kind: "line", ...frame(), times: data.times, zeroBased: true,
      floor: data.windUnit === "km/h" ? 30 : 8,
      series: [{ ...data.wind, colour: cssVar("--wind") }],
      arrows: data.wind.dir,
      refLines: data.windUnit === "km/h" ? [[62, "gale (Bft 8)"], [118, "hurricane force (Bft 12)"]] : null,
      tooltip: (i) => Number.isFinite(data.wind.p50[i]) ? [
        when(data.times[i]),
        `${Math.round(data.wind.p50[i])} ${data.windUnit}`,
        ...(Number.isFinite(data.wind.dir[i])
          ? [`from ${compass(data.wind.dir[i])} (${Math.round(data.wind.dir[i])}°)`] : []),
      ] : null,
    },
  },
]);

function renderDailyTable() {
  const tbody = $("daily-table").querySelector("tbody");
  tbody.innerHTML = "";
  const deg = (v) => Number.isFinite(v) ? `${v.toFixed(1)} ${data.tempUnit}` : "–";
  for (const d of data.daily) {
    const tr = document.createElement("tr");
    tr.innerHTML =
      `<td>${d.label}${d.partial ? ' <span class="partial">(partial)</span>' : ""}</td>` +
      `<td>${deg(d.tmin)}</td><td>${deg(d.tmax)}</td>` +
      `<td>${Number.isFinite(d.precip) ? `${d.precip.toFixed(1)} ${data.precUnit}` : "–"}</td>`;
    tbody.appendChild(tr);
  }
  $("daily-panel").hidden = data.daily.length === 0;
}

initWindowNav();
initPage({
  what: "past weather",
  info: () => "Best-match models · hourly",
  fetch: (place) => fetchJson(HISTORICAL_API + "?" + new URLSearchParams(historicalParams(place, from))),
  show(json, tz) {
    data = processHistorical(json, tz, from);
    $("wind-panel").hidden = !data.wind;
    $("precip-title").textContent = `Precipitation (6 h totals, ${data.precUnit})`;
    $("wind-title").textContent = `Wind (10 m, ${data.windUnit})`;
    redraw();
    renderDailyTable();
    if (data.empty) setStatus(`No data for these ${WINDOW_DAYS} days at this location.`, true);
  },
});
