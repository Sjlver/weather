// Percentiles across ensemble members. Pure: no fetch, no DOM.

// Central interval shown everywhere. 0.10/0.90 = 80 % CI; use 0.25/0.75 for IQR.
export const CI_LO = 0.10, CI_HI = 0.90;
export const CI_LABEL = `${Math.round(CI_LO * 100)}–${Math.round(CI_HI * 100)} %`;

// Linear interpolation between order statistics (numpy default).
export function quantile(sortedArr, q) {
  const n = sortedArr.length;
  if (n === 0) return NaN;
  const pos = q * (n - 1);
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return sortedArr[lo];
  return sortedArr[lo] + (sortedArr[hi] - sortedArr[lo]) * (pos - lo);
}

// The series of one variable in an ensemble response: the control run under
// the bare name, then "<name>_member01", "<name>_member02", …
export const memberKeys = (obj, base) =>
  Object.keys(obj).filter((k) => k === base || k.startsWith(base + "_member"));

// Sorted finite values -> the three numbers every chart and table shows.
export function spread(values) {
  const s = values.filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  return { lo: quantile(s, CI_LO), p50: quantile(s, 0.50), hi: quantile(s, CI_HI), n: s.length };
}
