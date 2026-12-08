# Track sectors and corners

A person defines them once per track (**Tracks → the track → Sectors and corners**); three things read them: the bridge's predicted-lap timer, the live overlay (both through the JSON below) and the run sheet's lap timeline (`public/js/lap-sectors.js`).

## Model

- `track_sector_marks`: a sector boundary, a point (lat/lon) on the track's outline with an optional name.
- `track_sector_marks.sector_name`: the optional name of the sector that mark closes; `tracks.last_sector_name`: the name of the last sector (closed by the start/finish line). A name stays with its stretch of track when other lines are added or moved.
- `track_corners`: number (unique per track), optional name, lat/lon, `confirmed`.
- The start/finish line is the implicit first boundary, so N marks make N+1 sectors. Order along the lap is worked out from the outline, never stored.
- A mark is snapped to the nearest point on the outline when it is placed (in the browser, and again on the server). Distances are metres from the line along the outline: the outline laid flat about its first point (x = (lon - lon0) x 111320 x cos(lat0), y = (lat - lat0) x 111320), lap length including the closing segment back to the line, the same sums as `public/js/track-map-core.js`.
- Corners nobody has placed are predicted from the outline (`src/TrackCorners.php`, below). Predictions are never stored: they are worked out each time from the outline, and stop being served the moment a track has any stored corner.
- The outline is the one the run sheet's track map uses (`TrackMap::outlineFor`): a bundled one (`src/tracks/*.json`) matching the track's name or short name, else the one built from our own telemetry. A track with neither can't have distances; marks are kept as placed.

## API

Header `X-Podium-Tap-Key: <rwt_ telemetry key>` (as `/api/telemetry`) or a signed-in session; only that team's tracks. Responses are `Cache-Control: no-store`. 401 without a key or sign-in, 404 for an unknown track or one of another team.

- `GET /api/tracks.json` lists `{"v":1,"tracks":[{"id","slug","name","boundaries","corners"}]}` (corners: confirmed only).
- `GET /api/tracks.json?event={event id}` or `?plan={run sheet id}` is the full document for that event's track (404 when it has none). `GET /api/bridge` also names each event's track: `events[].track = {"id","slug","name"}` or null.
- `GET /api/tracks/{id-or-slug}.json` (slug: the short name, else the name, lowercased with `-`: `cota`):

```json
{
  "v": 1, "id": "<uuid>", "slug": "cota", "name": "Circuit of the Americas", "short_name": "COTA",
  "outline": [[30.13195, -97.6399], "..."],
  "outline_source": "bundled",
  "length_m": 5426.2,
  "boundaries": [{"n": 1, "id": "<uuid>", "name": "Example S1/S2", "lat": 30.1351, "lon": -97.6336, "distance_m": 1750.0, "frac": 0.322515}],
  "sectors": [{"n": 1, "name": null, "start_m": 0.0, "end_m": 1750.0, "length_m": 1750.0, "share": 0.3225}, "..."],
  "sector_names": [],
  "corners": [{"id": "<uuid>", "number": 1, "name": null, "confirmed": true, "lat": 30.1302, "lon": -97.6371, "distance_m": 362.4, "frac": 0.066787}],
  "predicted_corners": []
}
```

`predicted_corners` is a separate list so `corners`, the one the bridge reads, keeps meaning "confirmed by a person". It is non-empty only while the track has no stored corner at all (confirmed or not) and has an outline: `[{"number": 1, "name": null, "predicted": true, "confirmed": false, "lat", "lon", "distance_m", "frac", "turn_deg"}]` in lap order (`turn_deg`: heading change through the corner, + left, - right; no `id`). Once a person saves any corner the stored ones replace the predictions (saving none brings the predictions back).

`outline`: at most 400 points, the first on the start/finish line, the loop closing back to it; null with `length_m` while the track has none. `boundaries` are in lap order (`n` from 1); `sectors` has one more entry than `boundaries` (empty without an outline); `sectors[].name` is the optional name of that sector (null when unset) and `sector_names` the same list as stored (may be longer than `sectors`); `corners` are the confirmed ones by distance. `frac` = `distance_m` / `length_m`. A track with no sector lines is served with `boundaries: []` and `sectors` of one entry: that means "none drawn", not a one-sector definition. Boundaries are at least 30 m (`MIN_GAP_M`) from the start/finish line and from each other; a save that breaks this is refused (422), the same minimum the bridge applies. The editor's own JSON (`/tracks/{id}/sectors.json`, not the API) carries a `version` that the editor sends back with Save; if someone else saved in between, the save is refused with 409 and nothing is written.

The run sheet's `/strategy/{id}/map.json` also carries `sectors: {length_m, boundaries: [{n, name, frac, distance_m}]}` (null when none) and `corners: [{number, name, frac, distance_m, confirmed, predicted}]` (the stored corners, else the predicted ones; `[]` without an outline), so the lap timeline needs no second request.

## Predicted corners

`TrackCorners::detect($outline)` is the one implementation; the editor, the API and the run sheet all get its answer from the server. The outline is laid flat and resampled every 5 m round the loop. The heading at a sample is the direction of the chord 30 m either side; curvature is the turn of that heading per metre, smoothed over 35 m. A corner starts where curvature passes 0.15 deg/m and lasts while it stays above 0.07 deg/m on the same side (hysteresis), so a long sweeper is one corner and a chicane, whose curvature changes sign, is two. It must turn at least 25 degrees. The apex is where half of that turn has happened. Numbers run from 1 in lap order from the start/finish line. Gentle kinks fall under the thresholds and are not found; people add them in the editor. On the bundled COTA outline it finds 16 (the official layout has 20 numbered turns). `tests/fixtures/cota-corners.json` is its answer there, which `tests/run.php` and `tests/lap-sectors.test.js` both check.

In the editor, suggested corners are drawn dim and dotted with a side-panel list; **Accept** (or a click on the ring) makes one a stored corner of ours with its suggested number, **Accept all** does every one. Accepted corners are not confirmed: they stay off the air until each one's **ok** tick is set. A corner placed by hand while suggestions show is numbered after the highest suggested number, and accepting never renumbers. Nothing is stored until Save, and Save keeps only the corners accepted or placed.

## Lap timeline on the run sheet

While the layout choice **Lap timeline sectors** is on (⋯ menu → Layout, default on) and the track has boundaries or corners (with corners and no boundaries the bar is one sector, S1, spanning the lap, with the corner ticks), `lap-sectors.js` reads `map.json` through `public/js/map-feed.js`, which makes one request a second for every script on the page that wants it (the Track map panel too), and none while the tab is hidden, the lap clock is hidden by the layout, or nobody wants it. The lap clock's bar is drawn by distance when the car's newest GPS fix is at most 10 s old and within 150 m of the outline; otherwise (no sectors, no outline, no fix, stale, off the track, choice off) the time-based bar is drawn as before. Crossing times come from interpolating between the two GPS fixes either side of each boundary, so a sector's split and the lap total are on one clock. A lap counts for comparison only when the whole lap was seen (joined at the line, every boundary crossed in order, no jump in position, and no gap of more than 5 s between GPS fixes: a hidden tab or a link hole spoils the lap in progress rather than being interpolated through). The reference is the stint's best lap (a stint ends at a pit stop); purple is faster than every earlier lap's time in that sector, green faster than the best lap's, yellow slower. Corners are ticked under the lap clock's line at their place in the lap, on the sector bar or, for a track with corners and no sector lines, on the ordinary time-based line (its text and dot unchanged, and map.json is then asked only every 30 s) (solid when confirmed, dim and dotted when suggested or unconfirmed) with `T<number>`; a number is left out where it would sit closer than its width to the last one written (the tick and its hover title with the full number and name stay). A reload rebuilds the reference: the page fetches the car's stored fixes (`/strategy/{id}/fixes.json`, up to 3 hours and 12,000 of them, `TrackMap::fixHistory`) and replays them through the same tracker (`LapSectors.replay`), each fix with the flag its lap's row on the sheet ran under and whether it was an out-lap. Live fixes wait for the replay, so the colours after a reload match those of a page that stayed open; if the fetch fails the page learns laps from now on. The sums are in `public/js/lap-sectors-core.js` (`node tests/lap-sectors.test.js`).
