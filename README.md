# WeatherNext ensemble

A small personal weather page showing the [Google DeepMind WeatherNext 2
ensemble](https://open-meteo.com/en/docs/ensemble-api) forecast via
[Open-Meteo](https://open-meteo.com/): temperature, 6-hourly precipitation and
10 m wind with uncertainty bands (median and 10–90 % interval across the 64
ensemble members), plus per-day precipitation totals.

Two more pages sit either side of the forecast, behind a small nav bar:

- **Past** (`historical.html`): ten days of past weather from Open-Meteo's
  [historical forecast API](https://open-meteo.com/en/docs/historical-forecast-api)
  — hourly temperature and wind, 6-hourly precipitation totals, a row per day.
  It opens on the last week plus the next three days, and steps back a week
  at a time; `?from=YYYY-MM-DD` picks any start.
- **Seasonal** (`seasonal.html`): the six-month ECMWF ensemble from the
  [seasonal API](https://open-meteo.com/en/docs/seasonal-forecast-api), as
  weekly means of the daily max/min temperature and weekly precipitation
  totals, with the same median and 10–90 % interval across its 51 members.

Live at <https://dev.purpureus.net/weather>.

## Layout

    index.html  historical.html  seasonal.html    the three pages: markup only
    css/style.css                                 shared styles
    js/<page>-page.js                             a page's wiring: specs for its charts, its table
    js/forecast.js  historical.js  seasonal.js    request parameters and processing, per API
    js/stats.js  time.js  plus-codes.js  api.js   percentiles, local time, share codes, fetch
    js/charts.js                                  the canvas charts (line + band, bars + whiskers)
    js/page.js                                    place search / location / share links, load cycle
    test/  testdata/                              tests, and the captured API responses they run on

The modules in the third and fourth rows are pure — no DOM, and `fetch` only
in `api.js` — which is what lets the tests import them as they are.

## Design notes

- Static pages and plain ES modules: no build step and no runtime
  dependencies (the tests need only a stock `node`). Network requests go to
  Open-Meteo (the data, place search, and the time zone of a bare coordinate)
  and to Nominatim (the name of a bare coordinate).
- The place is shared by the three pages (one `localStorage` entry), so
  switching page keeps the location; a `?at=` share link works on each.
- Fonts are self-hosted ([Inter](https://rsms.me/inter/), SIL OFL 1.1, see
  `fonts/OFL.txt`).
- All times are shown in the forecast location's local time. The IANA time
  zone comes from the geocoding result, from the browser for "use my location",
  or — for a shared link, which is routinely opened from a different zone than
  it points at — from a small `timezone=auto` request to the forecast API.
  That request is handed to `loadForecast` unresolved so it runs alongside the
  much larger ensemble download, which is the only thing that has to finish
  before the zone is needed. Per-timestamp offsets are computed with `Intl.DateTimeFormat` — the
  API's single `utc_offset_seconds` is not trusted, since it can be missing
  and is wrong across a DST change inside the forecast window.
- Coordinates get a name. "Use my location" and shared links are labelled with
  the coordinates (or the plus code) to start with, and relabelled once
  Nominatim's reverse geocoder answers. The forecast never waits on that
  request, and a lookup that fails just leaves the coordinates showing.
  Open-Meteo's own geocoding API is forward-only, so this is the one request
  the page makes to a service other than Open-Meteo
  ([open-meteo#698](https://github.com/open-meteo/open-meteo/discussions/698)).
- "Share this location" hands over a link like `?at=8FW4V75V`, carrying an
  [Open Location Code](https://github.com/google/open-location-code) ("plus
  code"). Opening one decodes the code, looks up the location's name and time
  zone, and stores it exactly like a place picked from the search box — then
  drops the parameter from the address bar, so a later reload shows whatever
  the visitor last chose rather than snapping back to the link. The `+`
  separator is left out of the URL, where it would have to be escaped as `%2B`
  to not mean a space; the decoder puts it back, and also takes full-length
  codes pasted from elsewhere.
- Plus codes are encoded and decoded in the page (~40 lines): the format is a
  published spec, and pulling in a library would be more code than the thing
  it does. The share precision is eight digits, 0.0025° ≈ 280 m. WeatherNext 2
  runs on a 0.25° grid, so the *forecast* alone would be happy with six digits
  (0.05° ≈ 5 km) — but rounding that coarsely still lands in a neighbouring
  grid cell about a fifth of the time, and it hands the reverse geocoder a
  point that can sit in the next town. Encoding scales the signed coordinate
  before shifting it positive, as the reference implementation does; the other
  order rounds a hair the wrong way at cell boundaries and drops codes a whole
  cell south. `test/` checks all of this against the official test vectors;
  both of those subtleties were found that way, and both are still caught if
  reintroduced.
- The forecast is requested with `timezone=GMT`, not `timezone=auto`: `auto`
  re-anchors the 6-hourly grid to local midnight and hands out the native
  values relabelled onto it, i.e. a few hours stale (see `testdata/`). With
  GMT the native grid is kept and only the *display* is converted to local
  time, so tick and tooltip hours land on the same instants (e.g. 02/08/14/20
  in CEST).
- Daily precipitation totals are computed member-wise first (sum each member's
  6-h values over the local day), then percentiles are taken across members.
- Wind is the 10 m wind, which is what matters on the ground and what the
  Beaufort scale and tropical-cyclone categories are defined on. WeatherNext 2
  outputs it as u/v components; Open-Meteo derives `wind_speed_10m` and
  `wind_direction_10m` from them, and has no gust field for this model, so
  none is shown. Speed gets the same median + 10–90 % band as temperature.
  Direction is one arrow per time step above the plot, pointing *downwind*
  like streamlines on a weather map, from the mean of the members' wind
  *vectors* — averaging the angles would turn 350° and 10° into south. Dashed
  reference lines mark Beaufort 8 (62 km/h, gale / tropical-storm strength)
  and 12 (118 km/h, hurricane force) once the scale reaches them. The values
  are 0.25° grid-cell averages, so a cyclone's eyewall winds and any gusts
  run higher than the chart shows; the footer says so.
- Hovering a chart picks the nearest time step for the instantaneous series
  (temperature, wind) and the containing interval for precipitation; the index
  is shared, so all three charts show the same instant. Precipitation
  intervals are labelled with the weekday of each end when they cross local
  midnight ("Fri 20:00 – Sat 02:00"), not just the end's.
- Axis labels adapt to the chart width: hour labels thin out (and disappear on
  phone-width screens), day labels shrink from "Tue 4 Aug" to "Tue 4" to "Tu".
- **Past weather** comes from the historical forecast API, which stitches
  together the first hours of each past model run: short-range forecasts, not
  station measurements, and one series from the default "best match" model
  mix rather than an ensemble — so a line without a band. Precipitation
  probability is deliberately not requested: it says little about a day that
  has happened, and an hourly probability has no honest 6-hourly aggregate.
- The past window is always ten days, starting 00:00 UTC of `?from=`, and
  drawn on the forecast page's axis. Hourly precipitation is summed into the
  same 00/06/12/18 UTC intervals the forecast shows; an hourly value covers
  the hour *ending* at its timestamp, so the request runs one day past the
  window to get the last hour (labelled 00:00 of the day after). The per-day
  table uses local days, and marks the ones the UTC window cuts into.
- The default window starts seven days ago and so reaches three days ahead;
  the API fills those from the current forecast. Later starts are not
  offered — that is the forecast page's job.
- That API misbehaves now and then (observed 2026-12-02): a request can be
  answered with HTTP 200 and a plain-text error instead of JSON, and a request
  can hang for minutes. `js/api.js` retries a body that does not parse, gives
  up on an attempt after 45 s, and reports either in the status line.
- **Seasonal** values are aggregated per member first (each member's weekly
  mean of the daily maxima and minima, its weekly precipitation total), and
  only then are percentiles taken across the 51 members. The other order
  describes a week made of each day's median, which no member forecasts — for
  precipitation it comes out far too dry, since the members put their rain on
  different days. Weeks are seven-day blocks from the first forecast day, not
  calendar weeks; leftover days at the end are dropped.
- The seasonal response is EC46 for the first 46 days and SEAS5 after that.
  A dashed line marks the hand-over (good to about a day: the docs don't say
  what the 46 days are counted from). Whether member 7 before it and member 7
  after it are one trajectory is not documented, and the values don't give it
  away (see `testdata/`); percentiles across members don't depend on it, only
  the one week that straddles the line mixes the two models per member.
- The seasonal page sets the outlook against **earlier years**: one past year,
  or the "30-year normal", from Open-Meteo's historical weather API (ERA5).
  The same seven-day blocks are cut from the same calendar dates of the
  earlier year and aggregated like a member's; the normal is the median of
  thirty such years — the median, not the customary mean, because it is read
  against the forecast's median (in a dry season the two differ a lot for
  rain). It is drawn into the forecast's charts as a dashed line and a tick
  per bar, without a band. The list of years is not checked against the API;
  a choice that returns nothing says so next to the dropdown. The choice is
  remembered (`localStorage`); until one is made there is no comparison.
- ERA5 and the seasonal models are different models on different grids, so
  an offset between forecast and normal can be a warm season (December 2026,
  an El Niño summer, has Maputo's forecast maxima about 2 °C above the
  normal) or a difference between the models; the page cannot tell which.
- In the weekly table a small bar beside each comparison value shows how far
  the forecast's median is from it: left of centre and blue for colder (tan
  for drier), right and red for warmer (blue-green for wetter). The two
  temperature columns share a scale; precipitation is scaled to the 90th
  percentile of its differences, so that one very wet week in a past year
  doesn't flatten the rest.
- **Call budget.** Open-Meteo charges a request by its days and variables and
  reports the charge in an `X-RateLimit-Cost` header. Most requests here are
  cheap (seasonal 1.3 calls, past weather 1.0, a comparison year 3.9, the
  ensemble forecast 25.6), but the thirty years behind the normal cost 231.
  `js/api.js` logs what the last hour's requests were charged
  (`localStorage`) and refuses a request that would take the total over 400,
  saying when to try again. So that the normal is not paid for on every
  reload, the last one worked out is kept in `localStorage` too; it stays
  valid for the same place and forecast start day.
- Seasonal days are UTC days (`timezone=GMT`, as everywhere). A day boundary
  a few hours off local midnight moves nothing that a weekly aggregate this
  far out could tell apart.
- The pages are an installable web app ("Add to Home screen" on Android):
  `manifest.webmanifest` + icons in `icons/` + a minimal network-first service
  worker (`sw.js`). The PNG icons are rendered from `icons/icon.svg` with
  headless Chromium (512/192 rounded, 512 full-bleed maskable, 180 square for
  `apple-touch-icon`).
- Deployed to GitHub Pages by `.github/workflows/deploy.yml` on every push to
  the default branch.

## Development

Serve the directory with any static file server, e.g.:

```sh
python3 -m http.server
```

then open <http://localhost:8000/>.

Note that the page registers a service worker (needed for Android install).
It fetches network-first, so a normal reload always picks up local edits; use
DevTools → Application → Service workers → Unregister if it gets in the way.

### Tests

```sh
node --test
```

The tests import the modules the pages load — there is no copy to drift. No
package.json, no network, nothing to install. (Node ≥ 22.12, which recognises
the `.js` files as ES modules from their syntax.)

- `test/plus-codes.test.mjs` runs the plus-code encoder and decoder against
  the encoding, decoding and validity vectors vendored into
  `test/open-location-code/`.
- `test/time.test.mjs` covers the local-time helpers: per-instant zone
  offsets (DST inside the window, half-hour zones), the local-midnight
  arithmetic on a 25-hour DST day, and the interval labels.
- `test/forecast.test.mjs` runs the forecast processing (percentiles, the
  mean wind vector, daily totals) over the captured API responses in
  `testdata/`, and pins down what those captures show about the API.

- `test/historical.test.mjs` runs the past-weather processing over a captured
  response (hourly series, 6-h precipitation totals, local-day rows, missing
  hours) and checks the `?from=` window arithmetic.
- `test/seasonal.test.mjs` runs the seasonal processing over a captured
  response: weeks, member-wise aggregation before percentiles, members with
  gaps, the EC46/SEAS5 marker; and the comparison over a captured archive
  response: which years are offered, the request range, a past year's weeks,
  the median across years, gaps and empty answers, the scale of the table's
  difference bars.
- `test/api.test.mjs` checks the fetch wrapper against a stubbed `fetch`: the
  200-with-an-error-body case, API errors, a request that hangs, and the
  hourly call budget.

Only this arithmetic is covered, because it is the part that is easy to get
subtly and invisibly wrong. The drawing was checked by driving the page in a
browser with the forecast request stubbed; that suite needs Playwright and a
CI runner to be worth keeping, so it is not committed.
