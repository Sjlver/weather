# Test data

Captured Open-Meteo API responses. The tests run the pages' processing over
them, and they document API behaviour that the pages rely on. The three
ensemble captures were taken on 2026-09-04, minutes apart, from the 00 UTC
run; the historical and seasonal ones on 2026-12-02.

## ensemble-maputo-gmt-2026-09-04.json

The request the page makes, with `forecast_days=2` to keep it small:

    https://ensemble-api.open-meteo.com/v1/ensemble?latitude=-25.9692&longitude=32.5732&hourly=temperature_2m,precipitation,wind_speed_10m,wind_direction_10m&models=google_weathernext2_ensemble&temporal_resolution=native&timeformat=unixtime&timezone=GMT&forecast_days=2

What it shows: 64 series per variable (`temperature_2m` plus
`temperature_2m_member01` … `_member63`, likewise for the others), units
°C / mm / km/h / °, timestamps on the model's native 00/06/12/18 UTC steps,
and the coordinate snapped to its 0.25° grid cell (−26.0, 32.5). At the first
step the members' wind directions run from 306° through north to 14° — the
case the mean-vector direction in `js/forecast.js` exists for: the arithmetic mean
of those angles is 312°, the vector mean 347°.

## munich-tz-auto-2026-09-04.json, munich-tz-gmt-2026-09-04.json

The same request for Munich (48.1374, 11.5755) with `hourly=temperature_2m`
and `forecast_days=1`, once with `timezone=auto` and once with `timezone=GMT`.

With GMT the timestamps are the native steps, 00/06/12/18 UTC. With auto they
are 22/04/10/16 UTC — local midnight in CEST, then 6-hour steps — despite
`temporal_resolution=native`. And the values are not interpolated onto that
grid: every member's value labelled 04:00 UTC is exactly its 00:00 UTC value
from the GMT response, 10:00 is 06:00, and so on. Each labelled time carries
the last native value at or before it, which in a UTC+2 zone is four hours
stale. (An earlier capture here, with `auto` alone, was read as the values
being resampled; the side-by-side pair shows they are relabelled.)

This is why `index.html` requests `timezone=GMT`, keeps the native grid, and
converts only the *display* to local time from the location's IANA zone —
and why the chart anchors its axis ticks on the actual data timestamps.

## historical-maputo-gmt-2026-11-16.json

The request `historical.html` makes, with three days instead of eleven:

    https://historical-forecast-api.open-meteo.com/v1/forecast?latitude=-25.9692&longitude=32.5732&start_date=2026-11-16&end_date=2026-11-18&hourly=temperature_2m,precipitation,wind_speed_10m,wind_direction_10m&timeformat=unixtime&timezone=GMT

What it shows: one series per variable (no members), hourly from 00:00 UTC of
the start date to 23:00 of the end date, coordinate snapped to the best-match
model's grid. The first precipitation value, 0.3 mm labelled 00:00, is the
hour *before* the window — the reason `test/historical.test.mjs` expects the
first 6-h total to be 1.0 mm (01:00 + 02:00) and not 1.3.

Not kept, but observed the same day:

- The same request answered with HTTP 200 and the body
  `Unexpected error while streaming data: fileModifiedOrPrevalidationFailed`
  — twice out of about ten requests, for past-only ranges as well as ranges
  reaching into the future; the next attempt worked. And one request that
  took over two minutes to answer.
- A range ending ten days after today came back fully populated, so the API
  does append the current forecast to the past.
- `start_date=2010-01-01` is refused with HTTP 400 and
  `{"reason":"Parameter 'start_date' is out of allowed range from 2016-01-01 to 2026-12-17","error":true}`.
  Maputo has values in December 2021, before the "around 2022" the docs give.

## seasonal-maputo-gmt-2026-12-02.json

The request `seasonal.html` makes, with `forecast_days=51` (the page takes the
default, 183 days) to keep it small while still crossing day 46:

    https://seasonal-api.open-meteo.com/v1/seasonal?latitude=-25.9692&longitude=32.5732&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&timeformat=unixtime&timezone=GMT&forecast_days=51

What it shows: 51 series per variable — the bare name plus `_member01` …
`_member50` — one value per UTC day starting today, no nulls. The bare name
is a member like the others (the control run), not the ensemble mean. 51 days
are seven whole weeks and two days over, which is the remainder
`processSeasonal` drops.

The docs say the default model uses EC46 for the first 46 days and SEAS5
afterwards. Nothing in the values gives the hand-over away: the correlation
across members between one day and the next (which would collapse where
member N stops being the same run) is no lower at day 46 than around it, in
this capture or the full 183-day one.

## archive-maputo-gmt-2023-12-02.json

The request `seasonal.html` makes for a comparison, over a range that holds
the seasonal capture's seven weeks in each of the three years before it
(taken 2026-12-02):

    https://archive-api.open-meteo.com/v1/archive?latitude=-25.9692&longitude=32.5732&start_date=2023-12-02&end_date=2026-01-21&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&timeformat=unixtime&timezone=GMT

What it shows: one series per variable, one value per UTC day, no nulls, the
same units as the seasonal response. Observed the same day, not kept: thirty
years in one request (1996-01-01 to 2025-12-31) came back in under two
seconds, about 300 kB, also without nulls. The historical *forecast* API, by
contrast, returned null temperatures for Maputo from December 2017 — which is
why the comparison uses the archive.

## Wind gusts

Requesting `wind_gusts_10m` for this model does not produce an error: the
response carries `undefined` as the unit and `null` for every value (observed
2026-09-04, not kept). The page doesn't ask for gusts — WeatherNext 2 has no
gust output — but that is the shape an unsupported variable would arrive in,
which is why an empty wind series hides the wind panel instead of failing
the whole forecast.
