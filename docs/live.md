# The public live page and stream overlay

Each car can have a public link: a live page (the YouTube stream and the car's timing), the JSON behind it, and a transparent overlay page for OBS's browser source. None needs a sign-in. Everything is off until someone turns it on, from the car's own page.

```
Race Monitor ─▶ podium-tap ─▶ /api/timing (standing, laps, class best, flag) ┐
RaceCapture  ─▶ Podium ─▶ podium-tap ─▶ /api/telemetry (GPS, speed, RPM, FT200 flags) ├─▶ GET /api/live/{key}.json ─▶ /live/{key}   (viewers)
Run sheet (current driver) ┘                                                           └─▶ /live/{token}/overlay (OBS)
```

## Turning it on and off

**Fleet → the car → Public live page** (needs `core.edit`).

- **Make a public link** creates the car's token (32 random hex characters) and, if the car's race number isn't another car's live page name, claims it, so `/live/979` works straight away.
- **New overlay link** makes a new token. The old one stops working at once (its overlay, its JSON and its cached copy); the friendly name stays.
- **Turn off** clears the token. The live page, the friendly name, the overlay and the JSON all answer 404 from that moment. Turning it on again makes a different token.
- **Edit** has the **YouTube live URL** and the **Live page name**.

## Addresses

| Address | What | Key |
|---|---|---|
| `/live/{key}` | the live page: stream, timing, flags, driver, map; refreshes every 3 s | token or live page name |
| `/live/{token}/overlay` | the 1920×1080 transparent page for OBS; refreshes every 1 s | token only |
| `/api/live/{key}.json` | the data (below) | token or live page name |

**Why a live page name, not a team and number.** RaceWorks holds many teams and two can both run a #979, so a bare number could belong to either. The *live page name* (`/live/979`) is a per-car field that must be unique across every team (first to claim it keeps it; the form refuses a taken one, and turning the link on never takes a name another car has). It is the permanent link: it never changes while the stream URL behind it does. It can't look like a token, so the two never collide. It opens only the live page and the JSON; the overlay always needs the token, so guessing a car number reaches no more than the public page does.

**The stream.** The car's *YouTube live URL* is embedded on the live page. A watch, `/live/…` or `youtu.be` link shows that video; a `/channel/UC…` link shows whatever that channel is streaming now, so it needn't be changed for every stream. Anything that isn't a YouTube link isn't embedded.

## What is public

Whoever has the link sees: the team's name, the car's number and class, the current driver's name (whoever drove the run sheet's latest lap, for 3 hours after it was entered), the session's name, kind and time left, the official flag and the FT200's local flag and Code 35, the car's position overall and in class with the counts, laps, last and best official lap, the class best and who holds it, gaps in class, the car's latest GPS position, speed (mph) and RPM, the track's outline, and the stream.

**Never public**: fuel (level, used, plan), pit windows and stops, tire data, the run sheet and strategy, notes, every other telemetry channel, the Podium device, anything about other cars beyond the numbers of the cars ahead, behind and the class best. The JSON is built from a fixed list of fields in `src/Live.php`; reading a telemetry sample takes out only the latitude, longitude, speed and RPM channels, so a new channel on the logger can't reach it.

Data older than it can be trusted for is left out: a telemetry sample over 30 s old (position, speed, RPM), a standing over 30 minutes old (a finished session's position, laps, flag).

## The JSON (v1)

`GET /api/live/{key}.json`, unknown or absent values `null`:

```json
{"v": 1, "updated_utc": 1796483135196,
 "car": {"number": "979", "name": "Black Forest Racing", "class": "GTO"},
 "driver": "Preston Brown",
 "session": {"name": "Saturday - 8 hour", "kind": "race", "time_left_s": 28430, "laps_to_go": null},
 "flag": {"official": "Green", "local": null, "code35": false},
 "position": {"overall": 12, "overall_of": 78, "class": 3, "class_of": 14},
 "lap": {"number": 12, "last_ms": 146203, "best_ms": 141003, "class_best_ms": 139800, "class_best_car": "12"},
 "gap": {"ahead": {"car": "91", "ms": 2300}, "behind": {"car": "77", "ms": 1500}},
 "map": {"track": "cota", "outline": [[30.1319, -97.6398], "…"], "car": {"lat": 30.1323, "lon": -97.6403, "utc": 1796483135000}},
 "telemetry": {"speed_mph": 112.4, "rpm": 7450, "utc": 1796483135000},
 "video": {"youtube_url": "https://www.youtube.com/live/8aOSqT4Tcws", "embed_url": "https://www.youtube.com/embed/8aOSqT4Tcws?autoplay=1&mute=1"}}
```

Differences from the draft contract: `video.embed_url` is added (what the page embeds); `car.name` is the team's name. The rest is as drafted.

Where each value comes from:

- **car, session, position, gap, laps to go**: the latest `standing` item from the bridge for the car (`timing_standings`, one per car and timing session; an older item never replaces a newer). `session.kind` is read from the session's name (qualifying / practice / race, else null).
- **lap.last_ms, best_ms**: the car's official laps (`timing_laps`) in the standing's session. **class best**: `timing_class_bests` for the standing's class.
- **flag.official**: the latest official flag (`timing_flags`) of the standing's session. **flag.local, code35**: the latest FT200 flag periods of the car's newest telemetry session (`local` scope; `track` scope level purple).
- **driver**: `strategy_laps.driver_person_id` of the car's newest lap on any run sheet entered in the last 3 hours (a run sheet stores a driver per lap, not a stint).
- **map.car, telemetry**: the car's newest telemetry sample. The channels are found in the session's stored channel list: latitude (`Latitude`, `Lat`, `GPS_Latitude`…), longitude, speed (`Speed`; km/h, m/s and knots are converted to mph; no unit means mph) and RPM. 
- **map.outline**: see below.

### The track outline

Tracks have no geometry stored, so the first time a car at an event on a track is asked for, RaceWorks builds it: it takes the fastest whole telemetry lap (not partial, none skipped, at least 20 s) of the team's cars at events on that track, reads its GPS fixes, and simplifies them (Ramer–Douglas–Peucker, tolerance raised until at most 400 points, 5 decimals). The outline is kept in `track_outlines`, one per track. If no lap qualifies yet, that is remembered and tried again after 5 minutes. To redo one, delete its row.

### Caching

The answer for a car is rebuilt at most once a second whatever the number of viewers: it is kept in `storage/cache/live-{car id}.json` with the time it was built. The key is looked up every request (so revoking works at once), and the response carries `Cache-Control: public, max-age=1`. A request costs one indexed lookup, plus about a dozen small indexed queries once a second.

## The standing item

`POST /api/timing` accepts `{"kind": "standing", …}` from podium-tap (see its docs/raceworks-api.md §3): position, counts, laps, gaps, time left, `at_utc`. It is stored for the car whose race number matches an entry of an event of that Race Monitor race (like `official_lap`); otherwise it is ignored. Migration 033.

## The overlay page

`templates/live/overlay.php` plus `public/css/overlay.css` and `public/js/overlay.js`, with `public/js/live-data.js` shared with the live page. The template is markup with `data-bind="position.overall"` style attributes (see the header of `live-data.js` for `data-fmt`, `data-show`, `data-hide-null`, `data-class-from` and the `<svg data-map>`); the look is the template and the CSS, and the script needn't change. The page is transparent, 1920×1080, polls every second, keeps the last data when a fetch fails and hides itself after 20 s without an answer. In OBS: Browser source, the overlay address, width 1920, height 1080.
