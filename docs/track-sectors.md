# Track sectors and corners

A person defines them once per track (**Tracks → the track → Sectors and corners**); three things read them: the bridge's predicted-lap timer, the live overlay (both through the JSON below) and the run sheet's lap timeline (`public/js/lap-sectors.js`).

## Model

- `track_sector_marks`: a sector boundary, a point (lat/lon) on the track's outline with an optional name.
- `track_sector_marks.sector_name`: the optional name of the sector that mark closes; `tracks.last_sector_name`: the name of the last sector (closed by the start/finish line). A name stays with its stretch of track when other lines are added or moved.
- `track_corners`: number (unique per track), optional name, lat/lon, `confirmed`.
- The start/finish line is the implicit first boundary, so N marks make N+1 sectors. Order along the lap is worked out from the outline, never stored.
- A mark is snapped to the nearest point on the outline when it is placed (in the browser, and again on the server). Distances are metres from the line along the outline: the outline laid flat about its first point (x = (lon - lon0) x 111320 x cos(lat0), y = (lat - lat0) x 111320), lap length including the closing segment back to the line, the same sums as `public/js/track-map-core.js`.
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
  "corners": [{"id": "<uuid>", "number": 1, "name": null, "confirmed": true, "lat": 30.1302, "lon": -97.6371, "distance_m": 362.4, "frac": 0.066787}]
}
```

`outline`: at most 400 points, the first on the start/finish line, the loop closing back to it; null with `length_m` while the track has none. `boundaries` are in lap order (`n` from 1); `sectors` has one more entry than `boundaries` (empty without an outline); `sectors[].name` is the optional name of that sector (null when unset) and `sector_names` the same list as stored (may be longer than `sectors`); `corners` are the confirmed ones by distance. `frac` = `distance_m` / `length_m`. A track with no sector lines is served with `boundaries: []` and `sectors` of one entry: that means "none drawn", not a one-sector definition. Boundaries are at least 30 m (`MIN_GAP_M`) from the start/finish line and from each other; a save that breaks this is refused (422), the same minimum the bridge applies. The editor's own JSON (`/tracks/{id}/sectors.json`, not the API) carries a `version` that the editor sends back with Save; if someone else saved in between, the save is refused with 409 and nothing is written.

The run sheet's `/strategy/{id}/map.json` also carries `sectors: {length_m, boundaries: [{n, name, frac, distance_m}]}` (null when none), so the lap timeline needs no second request.

## Lap timeline on the run sheet

While the layout choice **Lap timeline sectors** is on (⋯ menu → Layout, default on) and the track has boundaries, `lap-sectors.js` reads `map.json` through `public/js/map-feed.js`, which makes one request a second for every script on the page that wants it (the Track map panel too), and none while the tab is hidden, the lap clock is hidden by the layout, or nobody wants it. The lap clock's bar is drawn by distance when the car's newest GPS fix is at most 10 s old and within 150 m of the outline; otherwise (no sectors, no outline, no fix, stale, off the track, choice off) the time-based bar is drawn as before. Crossing times come from interpolating between the two GPS fixes either side of each boundary, so a sector's split and the lap total are on one clock. A lap counts for comparison only when the whole lap was seen (joined at the line, every boundary crossed in order, no jump in position, and no gap of more than 5 s between GPS fixes: a hidden tab or a link hole spoils the lap in progress rather than being interpolated through). The reference is the stint's best lap (a stint ends at a pit stop); purple is faster than every earlier lap's time in that sector, green faster than the best lap's, yellow slower. The sums are in `public/js/lap-sectors-core.js` (`node tests/lap-sectors.test.js`).
