/* Plus codes (Open Location Code). Pure: no fetch, no DOM.
   Share links carry the location as a plus code rather than raw coordinates:
   it is compact, URL-safe, and recognisable. The format is a public spec, and
   small enough to implement here rather than take on a dependency —
   https://github.com/google/open-location-code/blob/main/docs/olc_definition.adoc
   Encoding only needs the "pair" section (the first 10 digits); decoding also
   handles the optional grid digits, so a longer code pasted from elsewhere
   (Google Maps hands out 10- and 11-digit codes) is understood too. */
const OLC_ALPHABET = "23456789CFGHJMPQRVWX"; // 20 digits, base-20 positional
export const OLC_SEP = "+", OLC_SEP_POS = 8, OLC_PAD = "0";
const OLC_PAIR_DIGITS = 10;                  // digits before the grid section
const OLC_GRID_DIGITS = 5;                   // grid digits the format defines
const OLC_GRID_ROWS = 5, OLC_GRID_COLS = 4;  // grid section subdivision

// Digits put into a share link. Every pair of digits divides the cell by 20,
// so 8 digits = 0.0025° ≈ 280 m and 6 digits = 0.05° ≈ 5 km. WeatherNext 2
// runs on a 0.25° grid, so 6 would look like plenty — but rounding to a 5 km
// cell still crosses into a neighbouring 0.25° cell about a fifth of the time,
// and the code is also all the receiving browser has to look the place name up
// from, where 5 km readily lands in the next town over. 8 digits keeps both
// exact, and is the length a plus code normally comes in anyway.
export const SHARE_DIGITS = 8;

// Encode to `digits` significant digits (even, 2…10). Returns the canonical
// code: zero-padded to the separator, e.g. "8FW4V75V+" or "8FVC2200+".
export function olcEncode(lat, lng, digits) {
  // Work in integer units of the finest position the format can express:
  // 1/25 000 000° of latitude, 1/8 192 000° of longitude. Scaling the *signed*
  // coordinate and only then shifting it positive is what the spec's reference
  // implementation does, and the orders are not interchangeable: (91.2 × 8000)
  // lands a hair below 729 600 in binary floating point, which would drop the
  // code a whole cell to the south.
  const LAT_P = 25000000, LNG_P = 8192000;
  let latI = Math.floor(lat * LAT_P) + 90 * LAT_P;
  latI = Math.min(Math.max(latI, 0), 180 * LAT_P - 1); // 90° N sits in the last cell
  let lngI = (Math.floor(lng * LNG_P) + 180 * LNG_P) % (360 * LNG_P); // 180° E wraps to 180° W
  if (lngI < 0) lngI += 360 * LNG_P;
  let code = "";
  for (let i = 0, latRes = 20 * LAT_P, lngRes = 20 * LNG_P;
       i < OLC_PAIR_DIGITS / 2; i++, latRes /= 20, lngRes /= 20) {
    code += OLC_ALPHABET[Math.floor(latI / latRes) % 20];
    code += OLC_ALPHABET[Math.floor(lngI / lngRes) % 20];
  }
  code = code.slice(0, digits).padEnd(OLC_SEP_POS, OLC_PAD);
  return code.slice(0, OLC_SEP_POS) + OLC_SEP + code.slice(OLC_SEP_POS);
}

// Decode to the centre of the area the code names, or null if it isn't one.
// Case-insensitive, and the separator and padding may be left out — that is
// how share links carry a code, since "+" would need escaping in a query
// string. A separator that *is* there has to be in the right place: that is
// what rejects "short" codes such as "2345+G6", which name an area only
// relative to a reference location this page has no way to know.
export function olcDecode(code) {
  let s = String(code).toUpperCase();
  const sep = s.indexOf(OLC_SEP);
  if (sep !== -1) {
    if (sep !== OLC_SEP_POS || s.includes(OLC_SEP, sep + 1)) return null;
    s = s.slice(0, sep) + s.slice(sep + 1);
  }
  const all = s.replace(/0+$/, "");
  if (!all.length) return null;
  if (all.length < OLC_PAIR_DIGITS && all.length % 2) return null;
  if ([...all].some((ch) => !OLC_ALPHABET.includes(ch))) return null;
  if (OLC_ALPHABET.indexOf(all[0]) > 8) return null;  // first pair would put the
  if (OLC_ALPHABET.indexOf(all[1]) > 17) return null; // area past 90° N / 180° E
  // A code may carry more digits than the format defines. They still have to
  // be digits, but they name nothing, so they are dropped rather than
  // rejected — hence the truncation only after the checks above.
  const digits = all.slice(0, OLC_PAIR_DIGITS + OLC_GRID_DIGITS);

  // South-west corner of the area, refined digit pair by digit pair.
  let lat = -90, lng = -180, latRes = 20, lngRes = 20;
  const pairDigits = Math.min(digits.length, OLC_PAIR_DIGITS);
  for (let i = 0; i < pairDigits; i += 2) {
    if (i) { latRes /= 20; lngRes /= 20; }
    lat += OLC_ALPHABET.indexOf(digits[i]) * latRes;
    lng += OLC_ALPHABET.indexOf(digits[i + 1]) * lngRes;
  }
  // Grid section: each further digit splits the cell 4 columns × 5 rows,
  // numbered left to right, bottom to top.
  for (let i = OLC_PAIR_DIGITS; i < digits.length; i++) {
    latRes /= OLC_GRID_ROWS;
    lngRes /= OLC_GRID_COLS;
    const v = OLC_ALPHABET.indexOf(digits[i]);
    lat += Math.floor(v / OLC_GRID_COLS) * latRes;
    lng += (v % OLC_GRID_COLS) * lngRes;
  }
  return { latitude: lat + latRes / 2, longitude: lng + lngRes / 2 };
}
