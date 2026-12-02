// What the three pages have in common: the place — searched for, located,
// or handed over in a share link, and remembered across pages and visits —
// plus the status line and the load cycle around each page's own request.
//
// A page calls initPage({ what, info, fetch, show }):
//   what          what is being loaded, for status messages ("forecast")
//   info()        the header's sub-line, without the place name
//   fetch(place)  resolves to the API response for a place, or throws
//   show(json, tz)  process and draw it; tz is the place's IANA zone

import { olcEncode, olcDecode, SHARE_DIGITS, OLC_SEP } from "./plus-codes.js";
import { pickTimeZone } from "./time.js";
import { CI_LABEL } from "./stats.js";

export const $ = (id) => document.getElementById(id);

let page = null;
// {name, latitude, longitude, timezone} the displayed data belongs to — set
// once it has loaded, so a request that fails leaves the page describing what
// is still on screen.
let current = null;
// Counts load() calls, so an answer that arrives after the visitor has moved
// on to another place is dropped instead of drawn over the newer one.
let loadSeq = 0;

export function setStatus(msg, isError = false) {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("error", isError);
}

function showPlaceName() {
  $("model-info").textContent = `${page.info()} · ${current ? current.name : "via Open-Meteo"}`;
}

// The place is stored under one key for all three pages: pick a place on one,
// and the others open on it.
function rememberPlace(place) {
  try { localStorage.setItem("wn_place", JSON.stringify(place)); } catch (e) {}
}

// Placeholder name while (or instead of) a reverse-geocoded one.
const coordName = (lat, lon) => `${lat.toFixed(3)}, ${lon.toFixed(3)}`;

/* ---------------- load ---------------- */
// `pendingTimeZone`, when given, is a promise for the place's IANA zone that
// the caller has already started. The zone isn't needed until the data is in
// hand, so handing it over unresolved lets the two requests overlap instead
// of queueing behind each other.
async function load(place, pendingTimeZone) {
  const seq = ++loadSeq;
  setStatus(`Loading ${page.what} for ${place.name}…`);
  let json;
  try {
    json = await page.fetch(place);
  } catch (e) {
    if (seq === loadSeq) setStatus(`Could not load ${page.what}: ${e.message}`, true);
    return;
  }
  // Settle the zone onto the place before anything reads or stores it.
  if (pendingTimeZone) place.timezone = await pendingTimeZone;
  if (seq !== loadSeq) return;
  try {
    page.show(json, pickTimeZone(place));
  } catch (e) {
    setStatus(`Could not show ${page.what}: ${e.message}`, true);
    return;
  }
  // Remember the place once something actually loaded for it.
  current = place;
  $("share").disabled = false;
  showPlaceName();
  rememberPlace(place);
  // show() may have left a note of its own; only clear our "Loading…".
  if ($("status").textContent.startsWith("Loading ")) setStatus("");
}

/* ---------------- coordinates -> place ---------------- */
// Open-Meteo's geocoding API is forward-only (open-meteo/open-meteo#698), so
// this is the one request the pages make to a service other than Open-Meteo.
// Nominatim is free and needs no key; its usage policy caps clients at one
// request a second, which is far above what a single visitor here does (one
// lookup per location change).
async function reverseGeocode(lat, lon) {
  try {
    const res = await fetch("https://nominatim.openstreetmap.org/reverse?" +
      new URLSearchParams({
        format: "jsonv2", lat, lon,
        zoom: "12",           // town level: no house numbers, no bare county
        addressdetails: "1",
        "accept-language": "en",
      }));
    if (!res.ok) return null;
    const a = (await res.json()).address;
    if (!a) return null;
    const local = a.city || a.town || a.village || a.municipality ||
                  a.hamlet || a.suburb || a.county;
    // Dedupe so city states don't come out as "Berlin, Berlin, Germany".
    const parts = [...new Set([local, a.state, a.country].filter(Boolean))];
    return parts.length ? parts.join(", ") : null;
  } catch (e) {
    return null;
  }
}

// The IANA zone a coordinate sits in. Needed for shared links, which are
// routinely opened from a different zone than the one they point at, so the
// browser's zone is no help. The data requests can't answer this: they stay
// on timezone=GMT (see forecast.js), which echoes back "GMT".
async function lookupTimeZone(lat, lon) {
  try {
    const res = await fetch("https://api.open-meteo.com/v1/forecast?" +
      new URLSearchParams({
        latitude: lat, longitude: lon, timezone: "auto",
        forecast_days: "1", current: "temperature_2m", // smallest valid payload
      }));
    if (!res.ok) return null;
    return (await res.json()).timezone || null;
  } catch (e) {
    return null;
  }
}

// Replace a coordinate-derived name with a real one, in the background: the
// data doesn't depend on it, so nobody waits on the reverse geocoder.
async function nameFromCoords(place) {
  const name = await reverseGeocode(place.latitude, place.longitude);
  if (!name || place.name === name) return;
  place.name = name;
  // If the data is still in flight it will pick the name up on its own when
  // it lands; if it has already been superseded, this place is history.
  if (current === place) { showPlaceName(); rememberPlace(place); }
}

// Load the place a share link points at. Returns false if the code is junk.
async function loadFromCode(code) {
  const cell = olcDecode(code);
  if (!cell) { setStatus(`“${code}” is not a valid plus code.`, true); return false; }
  setStatus("Loading shared location…");
  const place = {
    // Show the code until the reverse geocoder comes back with a name.
    name: olcEncode(cell.latitude, cell.longitude, SHARE_DIGITS),
    latitude: cell.latitude,
    longitude: cell.longitude,
    timezone: null,
  };
  // Name and zone are both looked up alongside the data, which is by far the
  // largest of the three downloads, so neither delays the page.
  nameFromCoords(place);
  await load(place, lookupTimeZone(cell.latitude, cell.longitude));
  return true;
}

// A link to this page for this place. Whatever else the address carries (the
// history page's ?from=) stays, so the link shows the recipient the same view.
function shareUrl(place) {
  const url = new URL(location.href);
  // The separator would have to be percent-escaped in a query string, and it
  // carries no information; olcDecode puts it back.
  url.searchParams.set("at",
    olcEncode(place.latitude, place.longitude, SHARE_DIGITS).replace(OLC_SEP, ""));
  url.hash = "";
  return url.href;
}

async function share() {
  if (!current) return;
  const url = shareUrl(current);
  if (navigator.share) {
    try {
      await navigator.share({ title: document.title, url });
      return;
    } catch (e) {
      if (e.name === "AbortError") return; // share sheet dismissed
      // anything else: fall through to the clipboard
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    setStatus("Link copied: " + url);
  } catch (e) {
    setStatus("Link to this location: " + url);
  }
}

/* ---------------- geocoding ---------------- */
function initSearch() {
  const searchEl = $("search");
  const sugEl = $("suggestions");
  let debounce = null;
  let activeIdx = -1;

  searchEl.addEventListener("input", () => {
    clearTimeout(debounce);
    activeIdx = -1;
    const q = searchEl.value.trim();
    if (q.length < 2) { sugEl.innerHTML = ""; return; }
    debounce = setTimeout(async () => {
      try {
        const res = await fetch(
          "https://geocoding-api.open-meteo.com/v1/search?" +
          new URLSearchParams({ name: q, count: 6, language: "en", format: "json" })
        );
        const json = await res.json();
        sugEl.innerHTML = "";
        (json.results || []).forEach((r) => {
          const div = document.createElement("div");
          const meta = [r.admin1, r.country].filter(Boolean).join(", ");
          const metaEl = document.createElement("span");
          metaEl.className = "meta";
          metaEl.textContent = meta;
          div.append(r.name + " ", metaEl);
          div.addEventListener("click", () => {
            sugEl.innerHTML = "";
            searchEl.value = r.name;
            load({ name: `${r.name}${meta ? ", " + meta : ""}`,
                   latitude: r.latitude, longitude: r.longitude,
                   timezone: r.timezone });
          });
          sugEl.appendChild(div);
        });
        if (!(json.results || []).length) setStatus("No places found.", false);
      } catch (e) {
        setStatus("Geocoding failed: " + e.message, true);
      }
    }, 300);
  });
  searchEl.addEventListener("keydown", (ev) => {
    const items = [...sugEl.children];
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      if (!items.length) return;
      ev.preventDefault();
      activeIdx = ev.key === "ArrowDown"
        ? (activeIdx + 1) % items.length
        : (activeIdx - 1 + items.length) % items.length;
      items.forEach((el, i) => el.classList.toggle("active", i === activeIdx));
      items[activeIdx].scrollIntoView({ block: "nearest" });
    } else if (ev.key === "Enter") {
      const target = items[activeIdx] || items[0];
      if (target) target.click();
    } else if (ev.key === "Escape") {
      sugEl.innerHTML = "";
    }
  });
  document.addEventListener("click", (ev) => {
    if (!ev.target.closest(".search-wrap")) sugEl.innerHTML = "";
  });
}

function locate() {
  if (!navigator.geolocation) { setStatus("Geolocation not available.", true); return; }
  setStatus("Locating…");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const place = {
        name: coordName(pos.coords.latitude, pos.coords.longitude),
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        // The user is at this location, so the browser's zone is the right one.
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
      // Swap the coordinates for a place name as soon as one is available.
      nameFromCoords(place);
      load(place);
    },
    (err) => setStatus("Geolocation failed: " + err.message, true),
    { timeout: 10000 }
  );
}

/* ---------------- init ---------------- */
function loadSavedPlace() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem("wn_place")); } catch (e) { /* corrupt */ }
  if (saved) load(saved);
  // Don't talk over a complaint about the link that got us here.
  else if (!$("status").textContent) setStatus("Search for a place or use your location to start.");
}

export function initPage(def) {
  page = def;
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  document.querySelectorAll(".ci-label").forEach((el) => { el.textContent = CI_LABEL; });
  initSearch();
  $("geoloc").addEventListener("click", locate);
  $("share").addEventListener("click", share);

  const params = new URLSearchParams(location.search);
  const sharedCode = params.get("at");
  if (sharedCode) {
    // Drop the parameter once it has been taken in. The shared place is stored
    // like any other from here on, so a later reload should show whatever the
    // visitor last picked rather than snapping back to the link's location.
    params.delete("at");
    const rest = params.toString();
    history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
    loadFromCode(sharedCode).then((ok) => { if (!ok) loadSavedPlace(); });
  } else {
    loadSavedPlace();
  }
}
