// Canvas charts shared by the three pages. A chart is described by a plain
// "spec" object and drawn from scratch on every redraw:
//
//   common   t0, t1     x-range, unix seconds
//            tz         IANA zone the axis is labelled in
//            axis       "hours" (6-h ticks under local days, the default) or
//                       "weeks" (7-day ticks under months)
//            now        false to leave out the "now" line
//            marks      [{ t, label }] dashed vertical markers
//            tooltip    (i) => lines of text for item i, or null
//
//   line     times      instants the values belong to
//            series     [{ p50, lo?, hi?, colour, band?, dash?, width? }] — a
//                       line, with the lo…hi band behind it when there is
//                       one; `dash` (a canvas dash pattern) and `width` set
//                       apart a line that is not the forecast
//            zeroBased  y-axis from 0 up to at least `floor`; otherwise the
//                       axis hugs the data
//            suffix     appended to the y labels ("°")
//            arrows     wind directions, drawn in a strip above the plot
//            refLines   [[value, label]] dashed horizontal lines
//
//   bar      starts, ends   the interval (start, end] each bar covers
//            p50, lo?, hi?  bar height, and a whisker when lo/hi are given
//            prob?          0…1 step line against a right-hand % axis
//            ref?           a value per bar to compare it with, drawn as a
//                           dark tick across the bar's width
//
// The hovered position is a *time*, shared by every chart of a page, so
// charts of different resolution (hourly lines above 6-hourly bars) still
// point at the same moment.

import { tzOffset, fromLocal, localParts, DAYS, MONTHS } from "./time.js";

export const PAD = { l: 44, r: 44, t: 10, b: 38 };
const H6 = 6 * 3600, DAY = 24 * 3600, WEEK = 7 * DAY;
const FONT = "11px Inter, system-ui, sans-serif";
const FONT_SMALL = "10px Inter, system-ui, sans-serif";

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: rect.width, hgt: rect.height };
}

function niceStep(range, targetTicks) {
  const raw = range / targetTicks;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (m * mag >= raw) return m * mag;
  }
  return 10 * mag;
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// Shared x-axis: unix time <-> pixel.
function makeXScale(t0, t1, w) {
  return {
    t0, t1,
    x: (t) => PAD.l + ((t - t0) / (t1 - t0)) * (w - PAD.l - PAD.r),
    invert: (px) => t0 + ((px - PAD.l) / (w - PAD.l - PAD.r)) * (t1 - t0),
  };
}

function vLine(ctx, px, top, bottom, colour, width) {
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(px, top);
  ctx.lineTo(px, bottom);
  ctx.stroke();
}

// `top` is where the plot area starts: PAD.t unless a chart reserves a strip
// above it (the wind chart's direction arrows).
function drawHourAxis(ctx, xs, w, hgt, tz, top) {
  ctx.font = FONT;
  ctx.textAlign = "center";
  const gridCol = cssVar("--grid"), muted = cssVar("--muted"), ink = cssVar("--ink");
  const pxPer6h = xs.x(xs.t0 + H6) - xs.x(xs.t0);
  const pxPerDay = pxPer6h * 4;

  // Ticks every six hours from the left edge, which every page puts on the
  // data's own grid. Anchor them there, not on 6-h multiples of UTC: the API
  // is free to shift the grid (with timezone=auto it anchors to local
  // midnight — see testdata/), and ticks that miss the data timestamps
  // disagree with the tooltips.
  // Label them with the *local* hour, whatever it is (e.g. 02/08/14/20 for UTC+2).
  // Label every 1st/2nd/4th tick — whichever first leaves room between labels.
  // On very narrow screens even one label per day collides with its neighbour
  // (and would repeat the same hour anyway), so drop the hour row entirely.
  const hourLabelW = ctx.measureText("00").width + 10;
  const labelEvery = [1, 2, 4].find((e) => e * pxPer6h >= hourLabelW) ?? 0;
  // Dense 6-h grid lines are noise on narrow screens; keep only midnight lines.
  const showHourGrid = pxPer6h >= 10;

  for (let t = xs.t0; t <= xs.t1; t += H6) {
    const px = xs.x(t);
    if (showHourGrid) vLine(ctx, px, top, hgt - PAD.b, gridCol, 0.6);
    // Anchor on absolute tick numbers so the labelled hours match across days
    // (rounded: with a shifted grid t is not an exact multiple of six hours).
    if (labelEvery && Math.round(t / H6) % labelEvery === 0) {
      ctx.fillStyle = muted;
      ctx.fillText(String(localParts(t, tz).h).padStart(2, "0"), px, hgt - PAD.b + 14);
    }
  }

  // Day labels: pick the widest format that fits into one day's width.
  const dayFmts = [
    (p) => `${DAYS[p.day]} ${p.date} ${MONTHS[p.month]}`,
    (p) => `${DAYS[p.day]} ${p.date}`,
    (p) => DAYS[p.day].slice(0, 2),
  ];
  const samples = ["Wed 30 Aug", "Wed 30", "We"];
  let fmtDay = dayFmts[samples.findIndex((s) => ctx.measureText(s).width + 4 <= pxPerDay)];
  let dayEvery = 1;
  if (!fmtDay) { fmtDay = dayFmts[2]; dayEvery = 2; } // last resort: every other day

  // Iterate local calendar days; midnight instants come from the time zone,
  // so odd offsets (e.g. UTC+5:30) and DST switches land in the right place.
  const firstDay = Math.floor((xs.t0 + tzOffset(xs.t0, tz)) / DAY);
  const lastDay = Math.floor((xs.t1 + tzOffset(xs.t1, tz)) / DAY);
  for (let dk = firstDay; dk <= lastDay; dk++) {
    const midnight = fromLocal(dk * DAY, tz);
    if (midnight >= xs.t0 && midnight <= xs.t1) {
      vLine(ctx, xs.x(midnight), top, hgt - PAD.b, gridCol, 1.6);
    }
    if (dk % dayEvery !== 0) continue;
    // Label centred on local noon (clamped into the visible day span); skip
    // days whose visible sliver is too narrow for their label.
    const noon = Math.min(Math.max(fromLocal(dk * DAY + DAY / 2, tz), xs.t0 + 2 * 3600), xs.t1 - 2 * 3600);
    if (noon < xs.t0 || noon > xs.t1) continue;
    const label = fmtDay(localParts(noon, tz));
    const visiblePx = xs.x(Math.min(fromLocal((dk + 1) * DAY, tz), xs.t1)) -
                      xs.x(Math.max(midnight, xs.t0));
    if (visiblePx < ctx.measureText(label).width + 4) continue;
    ctx.fillStyle = ink;
    ctx.fillText(label, xs.x(noon), hgt - PAD.b + 28);
  }
}

// The long-range axis: a tick per week, counted from the left edge (weeks run
// from the first forecast day, not from Mondays), labelled with the day of
// the month it starts on; months underneath.
function drawWeekAxis(ctx, xs, w, hgt, tz, top) {
  ctx.font = FONT;
  ctx.textAlign = "center";
  const gridCol = cssVar("--grid"), muted = cssVar("--muted"), ink = cssVar("--ink");
  const pxPerWeek = xs.x(xs.t0 + WEEK) - xs.x(xs.t0);
  const dateLabelW = ctx.measureText("30").width + 8;
  const labelEvery = [1, 2, 4].find((e) => e * pxPerWeek >= dateLabelW) ?? 0;

  for (let t = xs.t0, k = 0; t <= xs.t1; t += WEEK, k++) {
    const px = xs.x(t);
    if (pxPerWeek >= 10) vLine(ctx, px, top, hgt - PAD.b, gridCol, 0.6);
    if (labelEvery && k % labelEvery === 0) {
      ctx.fillStyle = muted;
      ctx.fillText(String(localParts(t, tz).date), px, hgt - PAD.b + 14);
    }
  }

  // Months: a heavier line at each first-of-month, the name centred in the
  // part of the month that is on the chart. January carries the year when
  // there is room, since a six-month outlook usually crosses one.
  const first = new Date((xs.t0 + tzOffset(xs.t0, tz)) * 1000);
  for (let y = first.getUTCFullYear(), m = first.getUTCMonth(); ; m++) {
    const start = fromLocal(Date.UTC(y, m, 1) / 1000, tz);
    if (start > xs.t1) break;
    const end = fromLocal(Date.UTC(y, m + 1, 1) / 1000, tz);
    if (start >= xs.t0) vLine(ctx, xs.x(start), top, hgt - PAD.b, gridCol, 1.6);
    const from = Math.max(start, xs.t0), to = Math.min(end, xs.t1);
    const p = localParts((start + end) / 2, tz);
    const room = xs.x(to) - xs.x(from) - 4;
    const year = new Date(Date.UTC(y, m, 15)).getUTCFullYear();
    const label = [p.month === 0 ? `${MONTHS[p.month]} ${year}` : null, MONTHS[p.month]]
      .find((l) => l && ctx.measureText(l).width <= room);
    if (!label) continue;
    ctx.fillStyle = ink;
    ctx.fillText(label, xs.x((from + to) / 2), hgt - PAD.b + 28);
  }
}

function drawNowLine(ctx, xs, hgt, top) {
  const now = Date.now() / 1000;
  if (now < xs.t0 || now > xs.t1) return;
  const px = xs.x(now);
  ctx.save();
  ctx.setLineDash([4, 3]);
  vLine(ctx, px, top, hgt - PAD.b, cssVar("--now"), 1);
  ctx.setLineDash([]);
  ctx.fillStyle = cssVar("--now");
  ctx.font = FONT_SMALL;
  ctx.textAlign = "left";
  ctx.fillText("now", px + 4, top + 10);
  ctx.restore();
}

function drawMarks(ctx, xs, hgt, top, marks = []) {
  ctx.save();
  ctx.font = FONT_SMALL;
  for (const { t, label } of marks) {
    if (t <= xs.t0 || t >= xs.t1) continue;
    const px = xs.x(t);
    ctx.setLineDash([2, 3]);
    vLine(ctx, px, top, hgt - PAD.b, cssVar("--muted"), 1);
    ctx.setLineDash([]);
    ctx.fillStyle = cssVar("--muted");
    ctx.textAlign = "left";
    ctx.fillText(label, px + 4, top + 10);
  }
  ctx.restore();
}

// Horizontal grid lines and their labels, with as many decimals as the step
// needs: 0.25 steps on a dry week, not "0.3". `trim` drops the zeros a label
// doesn't need ("20°" between "17.5°" and "22.5°") — right next to a unit
// sign, where a column of amounts reads better padded ("0.00", "0.25").
function drawYAxis(ctx, w, y, y0, y1, suffix = "", trim = false) {
  ctx.font = FONT;
  const step = niceStep(y1 - y0, 5);
  let decimals = 0;
  while (decimals < 3 && Math.abs(step * 10 ** decimals - Math.round(step * 10 ** decimals)) > 1e-9) decimals++;
  for (let k = Math.ceil(y0 / step - 1e-9); k * step <= y1 + 1e-9; k++) {
    const v = k * step;
    ctx.strokeStyle = cssVar("--grid");
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.moveTo(PAD.l, y(v));
    ctx.lineTo(w - PAD.r, y(v));
    ctx.stroke();
    ctx.fillStyle = cssVar("--muted");
    ctx.textAlign = "right";
    const label = v.toFixed(decimals);
    ctx.fillText((trim ? String(Number(label)) : label) + suffix, PAD.l - 6, y(v) + 4);
  }
  return step;
}

// A line with its band behind it, for series that are instantaneous at the
// tick (temperature, wind): points sit at the timestamps, and a gap in the
// data breaks the line rather than bridging it. Without lo/hi it is just the
// line.
function drawBandAndLine(ctx, xs, times, series, y) {
  const hasBand = series.lo && series.hi && series.band;
  const seg = [];
  const flush = () => {
    if (seg.length < 2) { seg.length = 0; return; }
    if (hasBand) {
      ctx.beginPath();
      seg.forEach(([px, hiY], i) => i ? ctx.lineTo(px, hiY) : ctx.moveTo(px, hiY));
      for (let i = seg.length - 1; i >= 0; i--) ctx.lineTo(seg[i][0], seg[i][2]);
      ctx.closePath();
      ctx.fillStyle = series.band;
      ctx.fill();
    }
    ctx.beginPath();
    seg.forEach(([px, , , p50], i) => i ? ctx.lineTo(px, p50) : ctx.moveTo(px, p50));
    ctx.strokeStyle = series.colour;
    ctx.lineWidth = series.width ?? 2;
    ctx.lineJoin = "round";
    ctx.setLineDash(series.dash || []);
    ctx.stroke();
    ctx.setLineDash([]);
    seg.length = 0;
  };
  for (let i = 0; i < times.length; i++) {
    if (Number.isFinite(series.p50[i])) {
      seg.push([xs.x(times[i]), hasBand ? y(series.hi[i]) : 0, hasBand ? y(series.lo[i]) : 0, y(series.p50[i])]);
    } else flush();
  }
  flush();
}

// Height of the strip above the wind plot that carries the direction arrows.
const ARROW_STRIP = 22;

// Direction arrows on the 6-h ticks (thinned like the hour labels so they
// line up with them). They point *downwind*, the way streamlines do on a
// weather map; the tooltip spells out where the wind comes from.
function drawArrows(ctx, xs, times, dir) {
  const pxPer6h = xs.x(xs.t0 + H6) - xs.x(xs.t0);
  const every = [1, 2, 4].find((e) => e * pxPer6h >= 16);
  if (!every) return;
  const cy = PAD.t + ARROW_STRIP / 2, len = 11, head = 3.5;
  ctx.save();
  ctx.strokeStyle = cssVar("--ink");
  ctx.lineWidth = 1.2;
  ctx.lineCap = "round";
  for (let i = 0; i < times.length; i++) {
    if (!Number.isFinite(dir[i])) continue;
    // Hourly series carry a direction per hour; only the ones on a tick are drawn.
    if ((times[i] - xs.t0) % H6 || Math.round(times[i] / H6) % every) continue;
    const r = dir[i] * Math.PI / 180;
    // Screen y grows downwards, so "towards" = (-sin θ, +cos θ).
    const dx = -Math.sin(r), dy = Math.cos(r);
    const cx = xs.x(times[i]);
    const x0 = cx - dx * len / 2, y0 = cy - dy * len / 2;
    const x1 = cx + dx * len / 2, y1 = cy + dy * len / 2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.moveTo(x1 - dx * head - dy * head, y1 - dy * head + dx * head);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x1 - dx * head + dy * head, y1 - dy * head - dx * head);
    ctx.stroke();
  }
  ctx.restore();
}

function drawTooltip(ctx, px, lines, w, hgt, top) {
  ctx.save();
  vLine(ctx, px, top, hgt - PAD.b, "rgba(34,48,58,0.4)", 1);
  ctx.font = FONT;
  const wBox = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 14;
  const hBox = lines.length * 15 + 8;
  let bx = px + 8;
  if (bx + wBox > w - PAD.r) bx = px - 8 - wBox;
  bx = Math.max(2, Math.min(bx, w - wBox - 2)); // keep the box on the canvas
  const by = top + 4;
  ctx.fillStyle = "rgba(255,255,255,0.94)";
  ctx.strokeStyle = cssVar("--grid");
  ctx.beginPath();
  ctx.roundRect(bx, by, wBox, hBox, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = cssVar("--ink");
  ctx.textAlign = "left";
  lines.forEach((l, k) => ctx.fillText(l, bx + 7, by + 16 + k * 15));
  ctx.restore();
}

// Which item a hovered time `t` points at. Lines: the nearest timestamp —
// and on a tie the earlier one, which is what makes a bar's right edge (see
// attachHover) select that bar's own midpoint on a chart of interval means.
// Bars: the interval (start, end] that contains it.
function hoverIndex(spec, t) {
  if (t == null) return -1;
  if (spec.kind === "bar") {
    return spec.ends.findIndex((end, i) => t > spec.starts[i] && t <= end);
  }
  let best = -1, bestD = Infinity;
  for (let i = 0; i < spec.times.length; i++) {
    const d = Math.abs(spec.times[i] - t);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

function drawFrame(ctx, xs, w, hgt, spec, top) {
  (spec.axis === "weeks" ? drawWeekAxis : drawHourAxis)(ctx, xs, w, hgt, spec.tz, top);
}

function drawOverlays(ctx, xs, w, hgt, spec, top, px) {
  drawMarks(ctx, xs, hgt, top, spec.marks);
  if (spec.now !== false) drawNowLine(ctx, xs, hgt, top);
  const i = hoverIndex(spec, spec.hover);
  const lines = i >= 0 && spec.tooltip ? spec.tooltip(i) : null;
  if (lines) drawTooltip(ctx, px(i), lines, w, hgt, top);
}

function drawLineChart(canvas, spec) {
  const { ctx, w, hgt } = setupCanvas(canvas);
  const xs = makeXScale(spec.t0, spec.t1, w);
  const top = PAD.t + (spec.arrows ? ARROW_STRIP : 0);

  const finite = spec.series.flatMap((s) => [s.p50, s.lo, s.hi].filter(Boolean)).flat().filter(Number.isFinite);
  let y0, y1;
  if (spec.zeroBased) {
    // From zero, and floored so a calm week isn't stretched into drama.
    y0 = 0;
    y1 = Math.max(spec.floor ?? 1, ...finite) * 1.1;
  } else {
    const lo = Math.min(...finite), hi = Math.max(...finite);
    const padY = (hi - lo) * 0.08 || 1;
    y0 = lo - padY;
    y1 = hi + padY;
  }
  const y = (v) => hgt - PAD.b - ((v - y0) / (y1 - y0)) * (hgt - top - PAD.b);

  drawFrame(ctx, xs, w, hgt, spec, top);
  const step = drawYAxis(ctx, w, y, y0, y1, spec.suffix, true);

  if (spec.refLines) {
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.textAlign = "right";
    ctx.font = FONT_SMALL;
    for (const [v, label] of spec.refLines) {
      if (v > y1 - step * 0.3) continue; // only once the scale reaches them
      ctx.strokeStyle = cssVar("--muted");
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD.l, y(v));
      ctx.lineTo(w - PAD.r, y(v));
      ctx.stroke();
      ctx.fillStyle = cssVar("--muted");
      ctx.fillText(label, w - PAD.r - 4, y(v) - 4);
    }
    ctx.restore();
  }

  for (const s of spec.series) drawBandAndLine(ctx, xs, spec.times, s, y);
  if (spec.arrows) drawArrows(ctx, xs, spec.times, spec.arrows);
  drawOverlays(ctx, xs, w, hgt, spec, top, (i) => xs.x(spec.times[i]));
}

function drawBarChart(canvas, spec) {
  const { ctx, w, hgt } = setupCanvas(canvas);
  const xs = makeXScale(spec.t0, spec.t1, w);
  const top = PAD.t;
  const { starts, ends, p50, lo, hi, prob, ref } = spec;

  const y0 = 0, y1 = Math.max(1, ...[...(hi || p50), ...(ref || [])].filter(Number.isFinite)) * 1.1;
  const y = (v) => hgt - PAD.b - ((v - y0) / (y1 - y0)) * (hgt - top - PAD.b);
  // right axis: probability 0..1
  const yp = (v) => hgt - PAD.b - v * (hgt - top - PAD.b);

  drawFrame(ctx, xs, w, hgt, spec, top);
  drawYAxis(ctx, w, y, y0, y1); // the unit is in the panel title
  if (prob) {
    ctx.textAlign = "left";
    ctx.fillStyle = cssVar("--prob");
    for (let v = 0; v <= 1.001; v += 0.25) {
      ctx.fillText(Math.round(v * 100) + " %", w - PAD.r + 6, yp(v) + 4);
    }
  }

  const gap = 1.5;
  for (let i = 0; i < ends.length; i++) {
    if (!Number.isFinite(p50[i])) continue;
    const xL = xs.x(starts[i]), xR = xs.x(ends[i]);
    ctx.fillStyle = cssVar("--rain-band");
    ctx.fillRect(xL + gap, y(p50[i]), xR - xL - 2 * gap, y(0) - y(p50[i]));
    if (!lo || !hi) continue;
    // whisker: central interval across the ensemble
    const cx = (xL + xR) / 2;
    ctx.strokeStyle = cssVar("--rain");
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx, y(lo[i]));
    ctx.lineTo(cx, y(hi[i]));
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 3.5, y(hi[i]));
    ctx.lineTo(cx + 3.5, y(hi[i]));
    ctx.stroke();
  }

  if (ref) {
    ctx.strokeStyle = cssVar("--past");
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < ends.length; i++) {
      if (!Number.isFinite(ref[i])) continue;
      ctx.moveTo(xs.x(starts[i]) + gap, y(ref[i]));
      ctx.lineTo(xs.x(ends[i]) - gap, y(ref[i]));
    }
    ctx.stroke();
  }

  if (prob) {
    // probability step line: constant over each interval
    ctx.strokeStyle = cssVar("--prob");
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < ends.length; i++) {
      if (!Number.isFinite(prob[i])) { started = false; continue; }
      const xL = xs.x(starts[i]), xR = xs.x(ends[i]);
      const py = yp(prob[i]);
      if (!started) { ctx.moveTo(xL, py); started = true; } else ctx.lineTo(xL, py);
      ctx.lineTo(xR, py);
    }
    ctx.stroke();
  }

  drawOverlays(ctx, xs, w, hgt, spec, top, (i) => (xs.x(starts[i]) + xs.x(ends[i])) / 2);
}

export function drawChart(canvas, spec) {
  (spec.kind === "bar" ? drawBarChart : drawLineChart)(canvas, spec);
}

// Report the time under the cursor, snapped to the chart's own items: a line
// chart reports the nearest timestamp, a bar chart the *end* of the interval
// the cursor is in — so the instantaneous charts answer with the value at the
// close of that interval, and the bar chart finds its way back to the same bar.
function attachHover(canvas, getSpec, setHover) {
  const move = (ev) => {
    const spec = getSpec();
    if (!spec) return;
    const rect = canvas.getBoundingClientRect();
    const px = (ev.touches ? ev.touches[0].clientX : ev.clientX) - rect.left;
    const t = makeXScale(spec.t0, spec.t1, rect.width).invert(px);
    if (spec.kind === "bar") {
      let best = 0, bestD = Infinity;
      spec.ends.forEach((end, i) => {
        const d = Math.abs((spec.starts[i] + end) / 2 - t);
        if (d < bestD) { bestD = d; best = i; }
      });
      setHover(spec.ends[best]);
    } else {
      const i = hoverIndex(spec, t);
      setHover(i < 0 ? null : spec.times[i]);
    }
  };
  canvas.addEventListener("mousemove", move);
  canvas.addEventListener("touchmove", move, { passive: true });
  canvas.addEventListener("mouseleave", () => setHover(null));
}

// Tie a page's charts together: `defs` is [{ canvas, spec }] where spec()
// returns the chart's current spec, or null while there is nothing to draw
// (no data yet, or a panel that is hidden). Returns the redraw function.
export function chartGroup(defs) {
  let hover = null;
  const redraw = () => {
    for (const d of defs) {
      const spec = d.spec();
      if (spec) drawChart(d.canvas, { ...spec, hover });
    }
  };
  for (const d of defs) attachHover(d.canvas, d.spec, (t) => { hover = t; redraw(); });
  window.addEventListener("resize", redraw);
  // redraw once the self-hosted font is ready so canvas text uses it
  if (document.fonts?.ready) document.fonts.ready.then(redraw);
  // keep the "now" line moving
  setInterval(redraw, 60 * 1000);
  return redraw;
}

export { cssVar };
