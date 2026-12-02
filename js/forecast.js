// The 10-day ensemble forecast (index.html): WeatherNext 2 via Open-Meteo's
// ensemble API. Pure — no fetch, no DOM — so a captured response (testdata/)
// can be run through it in a test.

import { CI_LO, CI_HI, quantile } from "./stats.js";
import { tzOffset, fromLocal, localParts, DAYS, MONTHS } from "./time.js";

export const FORECAST_API = "https://ensemble-api.open-meteo.com/v1/ensemble";

export function forecastParams(place) {
  return {
    latitude: place.latitude,
    longitude: place.longitude,
    // WeatherNext 2 carries 10 m wind as u/v components; Open-Meteo derives
    // speed and direction from them. It has no gust field, so none is asked for.
    hourly: "temperature_2m,precipitation,wind_speed_10m,wind_direction_10m",
    models: "google_weathernext2_ensemble",
    temporal_resolution: "native",
    timeformat: "unixtime",
    // GMT keeps the 6-hourly grid on the model's native steps (00/06/12/18
    // UTC). With timezone=auto the API re-anchors the grid to *local*
    // midnight (e.g. 22:00 UTC steps for Berlin) and relabels the native
    // values onto it — see testdata/.
    timezone: "GMT",
    forecast_days: "10",
  };
}

// Turn an ensemble response into what the page draws: per-step percentiles
// across the members, the mean wind vector, and member-wise daily totals in
// the location's zone `tz`.
export function processForecast(json, tz) {
  const h = json.hourly;
  const times = h.time; // unix seconds, UTC epoch
  // Collect ensemble members: "temperature_2m", "temperature_2m_member01", …
  const memberKeys = (base) =>
    Object.keys(h).filter((k) => k === base || k.startsWith(base + "_member"));

  const tKeys = memberKeys("temperature_2m");
  const pKeys = memberKeys("precipitation");
  const wKeys = memberKeys("wind_speed_10m");
  const dKeys = memberKeys("wind_direction_10m");

  const n = times.length;
  const temp = { lo: [], p50: [], hi: [] };
  const prec = { lo: [], p50: [], hi: [], prob: [] };
  const wind = { lo: [], p50: [], hi: [], dir: [] };

  for (let i = 0; i < n; i++) {
    const tv = tKeys.map((k) => h[k][i]).filter((v) => v != null).sort((a, b) => a - b);
    temp.lo.push(quantile(tv, CI_LO));
    temp.p50.push(quantile(tv, 0.50));
    temp.hi.push(quantile(tv, CI_HI));

    const pv = pKeys.map((k) => h[k][i]).filter((v) => v != null).sort((a, b) => a - b);
    prec.lo.push(quantile(pv, CI_LO));
    prec.p50.push(quantile(pv, 0.50));
    prec.hi.push(quantile(pv, CI_HI));
    prec.prob.push(pv.length ? pv.filter((v) => v > 0.1).length / pv.length : NaN);

    const wv = wKeys.map((k) => h[k][i]).filter((v) => v != null).sort((a, b) => a - b);
    wind.lo.push(quantile(wv, CI_LO));
    wind.p50.push(quantile(wv, 0.50));
    wind.hi.push(quantile(wv, CI_HI));
    // Direction: average the members' wind *vectors*, so 350° and 10° come
    // out as north rather than as their arithmetic mean, south. The API's
    // direction is meteorological (where the wind blows from), 0° = north.
    let u = 0, v = 0, got = 0;
    for (const k of dKeys) {
      const d = h[k][i], spd = h[k.replace("wind_direction_10m", "wind_speed_10m")]?.[i];
      if (d == null || spd == null) continue;
      u -= spd * Math.sin(d * Math.PI / 180);
      v -= spd * Math.cos(d * Math.PI / 180);
      got++;
    }
    wind.dir.push(got && (u || v) ? (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360 : NaN);
  }

  // ---- daily totals: sum per member first, then percentiles across members ----
  // Each 6-h interval (t-6h, t] is assigned to the local day of its midpoint.
  const dayKey = (t) => {
    const mid = t - 3 * 3600;
    return Math.floor((mid + tzOffset(mid, tz)) / 86400);
  };
  const dayMap = new Map(); // key -> { sums: Float64Array(members), count, key }
  for (let i = 0; i < n; i++) {
    if (h[pKeys[0]][i] == null) continue;
    const key = dayKey(times[i]);
    if (!dayMap.has(key)) {
      dayMap.set(key, { sums: new Float64Array(pKeys.length), count: 0, key });
    }
    const d = dayMap.get(key);
    d.count++;
    pKeys.forEach((k, m) => { d.sums[m] += h[k][i] ?? 0; });
  }
  const daily = [...dayMap.values()].sort((a, b) => a.key - b.key).map((d) => {
    const s = [...d.sums].sort((a, b) => a - b);
    const p = localParts(fromLocal(d.key * 86400 + 43200, tz), tz); // local noon of that day
    return {
      label: `${DAYS[p.day]} ${p.date} ${MONTHS[p.month]}`,
      lo: quantile(s, CI_LO),
      p50: quantile(s, 0.50),
      hi: quantile(s, CI_HI),
      prob: s.filter((v) => v > 0.1).length / s.length,
      partial: d.count < 4,
    };
  });

  return {
    times, tz, temp, prec, daily,
    // Wind stays out of the page (panel hidden) if the model didn't return any.
    wind: wind.p50.some(Number.isFinite) ? wind : null,
    nMembers: tKeys.length,
    tempUnit: json.hourly_units.temperature_2m || "°C",
    precUnit: json.hourly_units.precipitation || "mm",
    windUnit: json.hourly_units.wind_speed_10m || "km/h",
  };
}
// 16-point compass name for a direction in degrees (0 = N, clockwise).
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
                 "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const compass = (deg) => COMPASS[Math.round(deg / 22.5) % 16];
