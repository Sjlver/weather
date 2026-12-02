// seasonal.html: the six-month ECMWF ensemble outlook, as weekly values, with
// the same weeks of an earlier year (or the 30-year normal) to set it against.

import { $, initPage } from "./page.js";
import { fetchJson } from "./api.js";
import { chartGroup, cssVar } from "./charts.js";
import { CI_LABEL } from "./stats.js";
import {
  SEASONAL_API, ARCHIVE_API, seasonalParams, processSeasonal,
  comparisons, pastParams, pastCost, processPast, differences,
} from "./seasonal.js";

let data = null;
let place = null;     // the place `data` belongs to
// The comparison on screen: { label, tmax, tmin, prec } with a value per
// week, or null — none chosen, still loading, or nothing came.
let past = null;

// Daily values are over UTC days (see seasonal.js), so the axis is too.
const frame = () => ({
  t0: data.t0, t1: data.t1, tz: "UTC", axis: "weeks", now: false,
  marks: data.seam ? [{ t: data.seam, label: "SEAS5 →" }] : [],
});
const range = (s, i, digits) => `${s.lo[i].toFixed(digits)} … ${s.hi[i].toFixed(digits)}`;
const fixed = (v, digits) => Number.isFinite(v) ? v.toFixed(digits) : "–";
// The comparison is a single dashed line per series: no band, since one year
// has no spread, and the forecast's own band is what it is read against.
const pastLine = (values) => ({ p50: values, colour: cssVar("--past"), dash: [5, 4], width: 1.5 });

const redraw = chartGroup([
  {
    canvas: $("temp-chart"),
    spec: () => data && {
      // Weekly means, drawn at the middle of their week.
      kind: "line", ...frame(), times: data.mids, suffix: data.tempUnit === "°C" ? "°" : data.tempUnit,
      series: [
        { ...data.tmax, colour: cssVar("--temp"), band: cssVar("--temp-band") },
        { ...data.tmin, colour: cssVar("--tmin"), band: cssVar("--tmin-band") },
        ...(past ? [pastLine(past.tmax), pastLine(past.tmin)] : []),
      ],
      tooltip: (i) => Number.isFinite(data.tmax.p50[i]) ? [
        data.labels[i],
        `max ${data.tmax.p50[i].toFixed(1)} ${data.tempUnit} (${range(data.tmax, i, 1)})`,
        `min ${data.tmin.p50[i].toFixed(1)} ${data.tempUnit} (${range(data.tmin, i, 1)})`,
        ...(past && (Number.isFinite(past.tmax[i]) || Number.isFinite(past.tmin[i]))
          ? [`${past.label}: max ${fixed(past.tmax[i], 1)}, min ${fixed(past.tmin[i], 1)} ${data.tempUnit}`] : []),
      ] : null,
    },
  },
  {
    canvas: $("precip-chart"),
    spec: () => data && {
      kind: "bar", ...frame(), starts: data.starts, ends: data.ends, ...data.prec,
      ref: past?.prec,
      tooltip: (i) => Number.isFinite(data.prec.p50[i]) ? [
        data.labels[i],
        `median ${data.prec.p50[i].toFixed(0)} ${data.precUnit}`,
        `${CI_LABEL}: ${range(data.prec, i, 0)}`,
        ...(past && Number.isFinite(past.prec[i])
          ? [`${past.label}: ${past.prec[i].toFixed(0)} ${data.precUnit}`] : []),
      ] : null,
    },
  },
]);

function renderWeeklyTable() {
  const tbody = $("weekly-table").querySelector("tbody");
  tbody.innerHTML = "";
  const diffs = past && differences(data, past);
  // The bar beside a comparison value: from the middle of its track to the
  // right when the forecast is above it, to the left when below, as long as
  // the difference is large (see differences()).
  const bar = (name, i, digits) => {
    const { diff, scale } = diffs[name];
    if (!Number.isFinite(diff[i])) return "";
    const [unit, more, less] = name === "prec"
      ? [data.precUnit, "wetter", "drier"] : [data.tempUnit, "warmer", "colder"];
    const side = diff[i] >= 0 ? more : less;
    const width = Math.min(Math.abs(diff[i]) / scale, 1) * 50;
    return `<span class="diffbar" title="${Math.abs(diff[i]).toFixed(digits)} ${unit} ${side} than ${past.label}">` +
      `<span class="${side}" style="width:${width.toFixed(1)}%"></span></span>`;
  };
  const cell = (name, i, digits) => {
    const s = data[name];
    return `<td><span>${s.p50[i].toFixed(digits)}</span>` +
      `<span class="spread">${s.lo[i].toFixed(digits)} – ${s.hi[i].toFixed(digits)}</span>` +
      (past ? `<span class="past">${bar(name, i, digits)}<span class="num">${fixed(past[name][i], digits)}</span></span>` : "") + `</td>`;
  };
  for (let i = 0; i < data.nWeeks; i++) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${data.labels[i]}</td>` +
      cell("tmin", i, 1) + cell("tmax", i, 1) + cell("prec", i, 0);
    tbody.appendChild(tr);
  }
  $("weekly-panel").hidden = data.nWeeks === 0;
}

function render() {
  document.querySelectorAll(".past-legend").forEach((el) => { el.hidden = !past; });
  document.querySelectorAll(".past-label").forEach((el) => { el.textContent = past ? past.label : ""; });
  redraw();
  renderWeeklyTable();
}

/* ---------------- comparison ---------------- */
// The choice is kept across visits, as "normal" or a window's first year;
// until one is made there is no comparison, and no request for one.
const CHOICE_KEY = "wn_compare";
function storedChoice() {
  try { return localStorage.getItem(CHOICE_KEY) ?? ""; } catch (e) { return ""; }
}

function setNote(msg, isError = false) {
  const el = $("compare-note");
  el.textContent = msg;
  el.classList.toggle("error", isError);
}

// The years on offer follow from the forecast's dates, so the list is filled
// once a forecast is there. Nothing is asked of the API to fill it: a year
// the archive has nothing for says so when it is picked.
function fillChoices() {
  const select = $("compare");
  const options = comparisons(data.t0, data.t1);
  const wanted = select.disabled ? storedChoice() : select.value;
  select.innerHTML = "";
  select.add(new Option("nothing", ""));
  for (const c of options) select.add(new Option(c.option, c.id));
  select.value = options.some((c) => c.id === wanted) ? wanted : "";
  select.disabled = false;
}

// Comparisons already worked out, by the address they were asked at: going
// back and forth between two years asks only once.
const pastCache = new Map();
// The normal is charged as 231 API calls, more than half the hourly budget
// (see api.js), so the last one is also kept across reloads and visits: 78
// numbers, good for as long as the place and the forecast's first day stay.
const NORMAL_KEY = "wn_normal";
function storedNormal(url) {
  try {
    const kept = JSON.parse(localStorage.getItem(NORMAL_KEY));
    // JSON has no NaN: a week without a value was stored as null.
    const back = (values) => values.map((v) => v ?? NaN);
    return kept?.url === url
      ? { tmax: back(kept.tmax), tmin: back(kept.tmin), prec: back(kept.prec), empty: false } : null;
  } catch (e) {
    return null;
  }
}
// Counts loadPast() calls, so a late answer for a choice (or a place) that has
// been left is dropped.
let pastSeq = 0;

// Load the chosen comparison for the forecast on screen. The forecast is drawn
// without it meanwhile, and stays that way if nothing comes.
async function loadPast() {
  const seq = ++pastSeq;
  past = null;
  const choice = comparisons(data.t0, data.t1).find((c) => c.id === $("compare").value);
  setNote(choice ? `Loading ${choice.label}…` : "");
  render();
  if (!choice) return;
  const params = pastParams(place, data.t0, data.t1, choice.back);
  const url = ARCHIVE_API + "?" + new URLSearchParams(params);
  const isNormal = choice.id === "normal";
  let p = pastCache.get(url) || (isNormal && storedNormal(url));
  if (!p) {
    const t0 = data.t0, nWeeks = data.nWeeks;
    try {
      p = processPast(await fetchJson(url, { cost: pastCost(params) }), t0, nWeeks, choice.back);
    } catch (e) {
      if (seq === pastSeq) setNote(`Could not load ${choice.label}: ${e.message}`, true);
      return;
    }
    pastCache.set(url, p);
    if (isNormal && !p.empty) {
      try {
        localStorage.setItem(NORMAL_KEY, JSON.stringify({ url, tmax: p.tmax, tmin: p.tmin, prec: p.prec }));
      } catch (e) {}
    }
  }
  if (seq !== pastSeq) return;
  if (p.empty) {
    setNote(`No data for ${choice.label} at this location.`, true);
    return;
  }
  past = { ...p, label: choice.label };
  setNote("");
  render();
}

$("compare").addEventListener("change", () => {
  try { localStorage.setItem(CHOICE_KEY, $("compare").value); } catch (e) {}
  loadPast();
});

initPage({
  what: "seasonal outlook",
  info: () => `${data ? data.nMembers : 51} members · weekly`,
  // The place travels with its answer: show() gets no other word of which
  // place the data it is handed belongs to.
  fetch: async (p) => ({
    place: p,
    json: await fetchJson(SEASONAL_API + "?" + new URLSearchParams(seasonalParams(p))),
  }),
  show(answer) {
    const d = processSeasonal(answer.json);
    if (!d.nWeeks) throw new Error("the response holds less than a week of data");
    data = d;
    place = answer.place;
    $("temp-title").textContent = `Temperature (2 m, weekly mean of daily max and min)`;
    $("precip-title").textContent = `Precipitation (weekly totals, ${data.precUnit})`;
    $("th-tmin").textContent = `Min (${data.tempUnit})`;
    $("th-tmax").textContent = `Max (${data.tempUnit})`;
    $("th-prec").textContent = `Precipitation (${data.precUnit})`;
    fillChoices();
    loadPast();
  },
});
