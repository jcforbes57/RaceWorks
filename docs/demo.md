# Demo mode

`bin/demo` runs RaceWorks on your own computer against a replay of WRL @ COTA 2026 (Red Mist event 540): the whole field as Red Mist recorded it, the team's two real run sheets, and our car's telemetry when you have its pack. Nothing in it is made up; every lap, stop and sample is from the race weekend.

What it's for:

- **Showing the app** with a race in progress, without a race on.
- **Trying a PR** end to end: live timing, laps filling, the retired state, the screen's windows.
- **Screenshots:** a second login (`shots@demo.local`) keeps screenshot scripts from changing the demo login's saved layout.

```
                         ┌───────────── demo/run.js (one clock) ─────────────┐
                         │                                                   │
 browser ◀── :8091 ──── demo/hub.js       demo/feed.js ── POST /api/telemetry ──▶ php -S :8090
  (page) ── :8090 ──▶ RaceWorks           retire timer ── POST /strategy/{id}/retired ─▶ (same app)
                          │
                          └── PHP pit report ──▶ :8091 (redmist.base_url)
```

## Quick start

```bash
RW_DEMO_DB_HOST=127.0.0.1 RW_DEMO_DB_USER=root bin/demo up   # both races as they finished: http://localhost:8090
bin/demo sim --race 2 --at 45 --speed 4                       # Race 2 live from lap 45, 4x speed
RW_DEMO_TELEMETRY=~/Code/raceworks-demo-data bin/demo sim      # the same, with our car's telemetry (team members only)
bin/demo status
bin/demo down
```

Sign in as `demo@demo.local` / `demo-race-979`. It needs PHP 8.1+ with `pdo_mysql`, MySQL or MariaDB, Node 20+ and `curl`.

**PHP in Docker:** point `RW_DEMO_PHP` at a php command. `--init` is required (see Troubleshooting); `--network host` lets PHP reach the hub and the database.

```bash
export RW_DEMO_PHP="docker run --rm -i --init --network host -v $PWD:$PWD -w $PWD -e RW_CONFIG rw-php php"
```

## Commands

| Command | What it does |
|---|---|
| `bin/demo up` | Both run sheets as they finished. The hub replays Race 1 with car 979's laps 58 to 72 on a loop. Seeds only when the last run wasn't `up`; otherwise brings the database up to the app's migrations and keeps it. Telemetry, if given, goes in with its recorded times, both races, as fast as the app takes it. |
| `bin/demo sim [--race 1\|2] [--at LAP] [--speed N]` | One race live. Reseeds with that race cut back to lap `LAP`, its clocks moved so car 979 crosses `LAP` 20 s from now. Defaults: race 2, lap 45 (race 1: lap 28), speed 4. |
| `bin/demo status` | The app's HTTP status, whether the replay runs, the mode, and each race's screen link. |
| `bin/demo down` | Stops the replay and the app, then checks the app's port closed. |
| `bin/demo seed` | Reseeds both sheets as they finished, without starting anything. |

- **A sim runs once, to the real finish.** It doesn't loop. Run `bin/demo sim` again to restart it.
- **Race 2 ends retired.** Car 979's last timed lap is 119. 30 s of race time later the replay marks the car retired on its last lap, through the sheet's own *Mark car retired*.
- **Laps reach the sheet only while a sheet or screen page is open:** the page sends the laps it reads from live timing, as it does at a real race.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `RW_DEMO_PORT` | `8090` | The app's port (`php -S 127.0.0.1:PORT`). Each port keeps its own config, pids and logs in `demo/.run/<port>/`. |
| `RW_DEMO_HUB_PORT` | `8091` | The Red Mist stand-in's port. |
| `RW_DEMO_DB` | `rw_demo` | The demo's database. Created if missing. |
| `RW_DEMO_DB_HOST` | `127.0.0.1` | MySQL host. |
| `RW_DEMO_DB_PORT` | `3306` | MySQL port. |
| `RW_DEMO_DB_USER` | `root` | MySQL user. It needs to create the database. |
| `RW_DEMO_DB_PASS` | empty | MySQL password. Written only to the demo's own config (mode 600). |
| `RW_DEMO_TELEMETRY` | unset | Directory holding `telemetry-race1.json.gz` and `telemetry-race2.json.gz`. Unset: no telemetry. |
| `RW_DEMO_PHP` | `php` | The php command, for PHP in Docker. |

## How it works

**`bin/demo`** writes `demo/.run/<port>/config.php`, the demo's own config. It sets the database, a generated `app_key`, `debug`, `redmist.base_url` = `http://localhost:<hub port>/status` and `demo.enabled` = true. Then it fetches the pit reports, seeds, starts `php -S … bin/dev-router.php` and starts `demo/run.js`. Every php it runs gets `RW_CONFIG` naming that file, so `config/config.php` is never read.

**`RW_CONFIG`** (src/bootstrap.php): a path to load instead of `config/config.php`. Unset everywhere but the demo.

**`demo/hub.js`**, the Red Mist stand-in. It serves plain HTTP and WS on one port (127.0.0.1) from the recorded field (`tests/fixtures/field-cota-race<N>.json`):

| Endpoint | Serves |
|---|---|
| `GET /status/v2/Events/LoadLiveAndRecentEvents` | Event 540, live, dated today. |
| `GET /status/v2/Events/GetCurrentSessionState` | The snapshot at the replay's race time, in MessagePack, every car's GPS fix included. |
| `GET /status/Events/LoadSessionLaps` | Every crossing up to the replay's race time, as Red Mist's stored lap rows. A page fills each car's history from it. |
| `GET /status/Exports/GetPitStops`, `GetAvailability` | The pit report, if it was fetched; otherwise 404, as for a series without one. In a sim, only the stops done by the replay clock, their times moved onto it. |
| `WS /status/event-status` | SignalR over MessagePack: handshake, ping, `SubscribeToEventV2`, then `ReceiveSessionPatch` (clock, time to go, flag) and `ReceiveCarPatches`. |

- **The replay clock:** race time = start + (now − epoch) × speed.
  - In a sim, the start is car 979's crossing of `--at` and the clock stops at the finish. On subscribe, every earlier crossing is sent first, so each car's stops and history are known.
  - In `up`, laps 58 to 72 loop. When the loop wraps, the hub closes the socket so the page subscribes afresh.
- **Between crossings**, each car runs round the COTA outline on the track maps' corner model at its own lap time. A car on a pit lap sits at its own spot in the pit lane.
- **The track flag** is yellow when most cars' latest crossing in the last 5 minutes was a yellow lap.

**`demo/feed.js`**, our car's telemetry. It sends the pack the way the bridge does: gzip JSON batches of session, sample, lap and flag items to `/api/telemetry`, with `X-Podium-Tap-Key`.
- Batches hold up to 2000 items, flushed every second and retried until accepted.
- In a sim, each item's times move onto the replay clock and it is sent when its moment comes. Items from before the start go at once; those more than 30 min before the green are dropped. One sample is kept every `speed` seconds.

**`demo/run.js`** runs the hub, the feed and the retire on one clock (one epoch, one speed). The retire signs in as `demo@demo.local` and posts `POST /strategy/{id}/retired` with a high lap, which the app clamps to the last lap run. That is the same request the sheet's menu sends.

**`demo/seed.php`** builds the demo team:
- the two logins, COTA, the series, the car, the drivers and their fuel rates;
- the tire inventory, with brands by use: sets fitted on Race 1 are Yokohama, on Race 2 Bridgestone;
- both run sheets, with live timing on and a timing start far ahead, so a finished sheet never fills.

How it runs:
- It runs the app's migrations first.
- Ids are fixed: the sheets, people and tires keep their production ids, and the demo's own rows get ids hashed from their names. Seeding twice leaves the same rows.
- A reseed deletes the demo team's rows from every table with `team_id`, its logins, and `feed_cache`, then writes them again.
- In a sim, the race's laps after `--at` are dropped and its times move so `--at` crosses at `--start-ms`. Timing fills from 30 s before that, telemetry from 20 s after.

**`redmist.base_url`** (src/RedMistApi.php) is where Red Mist's API is: the real one unless set. It is used by:
- PHP's pit report and availability (src/RedMistPitStops.php);
- the pages, through `<meta name="rw-redmist-api">`. public/js/redmist.js takes its REST base from the meta and the hub from the same host (`https` → `wss`, `http` → `ws`, plus `/event-status`).

**`demo.enabled`** puts the DEMO bar (templates/_demo_bar.php) on every page, signed in or not.

## The data

| What | Where | In the repo? |
|---|---|---|
| The field: every car's laps, pit marks, flags and driver index, both races | `tests/fixtures/field-cota-race1.json`, `-race2.json` (Red Mist `LoadSessionLaps`, driver names replaced) | Yes, shared with the tests |
| The team's two run sheets: plan, laps, tires, drivers and their rates | `demo/data/sheet-race1.json`, `sheet-race2.json` | Yes. Driver names kept, by the team owner's choice |
| Race facts: event, sessions, length, green time, default start lap | `demo/races.json` | Yes |
| Red Mist's pit reports, sessions 34 and 35 | `demo/.run/cache/pitstops-<session>.json` | No. Fetched once from Red Mist's public API |
| Our car's telemetry, both races | `telemetry-race<N>.json.gz` in `RW_DEMO_TELEMETRY` | No. The team's own; ask for it |

**Telemetry pack.** Made from the bridge's CSVs (`samples-*.csv`, `laps-*.csv`, `flags-*.csv`), one race per pack:

```bash
node demo/pack-telemetry.js --out ~/Code/raceworks-demo-data/telemetry-race1.json.gz ~/Code/raceworks-demo-data/bridge-csv/race1
node demo/pack-telemetry.js --out ~/Code/raceworks-demo-data/telemetry-race2.json.gz ~/Code/raceworks-demo-data/bridge-csv/race2
```

- Samples are kept one a second. The replay never sends faster.
- Each lap's fuel-channel stats (first, last, count, min, max) are worked out from every sample, so packed laps match full-rate ones.
- About 4 MB for both races, from 126 MB of CSVs.

## Safety

- **Off by default.** `config.example.php` ships `demo.enabled => false`. Only `bin/demo`'s own config turns it on.
- **The seed refuses** (exit 1, and writes nothing):
  - without `demo.enabled`;
  - on a database holding any team but the demo's.
- **It never drops a database.** A reseed deletes only the demo team's rows, its two logins, and the Red Mist cache.
- **No credentials to a stand-in.** The Red Mist token is minted only when `redmist.base_url` is Red Mist's own. The demo's config has no credentials anyway.
- **Local only.** The app and the hub bind 127.0.0.1.

## Troubleshooting

- **Port in use:** another demo or app holds `RW_DEMO_PORT` or `RW_DEMO_HUB_PORT`. Run `bin/demo down` with the same settings, or pick other ports; each port keeps its own `demo/.run/<port>/`.
- **`down` says something still answers:** a php in Docker without `--init` ignores the stop signal (it runs as PID 1). Remove that container (`docker ps`, `docker rm -f`), and add `--init` to `RW_DEMO_PHP`.
- **"No telemetry" at start:** `RW_DEMO_TELEMETRY` is unset or misses a pack. The demo runs on the run sheets and Red Mist only. The run log names the missing file.
- **"database '…' holds N other team(s)":** the database isn't the demo's. An old hand-made demo database counts too. Use another `RW_DEMO_DB`.
- **"config 'demo.enabled' is not true":** the seed was run without `bin/demo`'s config. Use `bin/demo seed`.
- **No pit report:** the pit report fetch failed (offline). Delete `demo/.run/cache/pitstops-*.json` if one is broken; the next run fetches again.
- **The sim stopped:** it reached the finish (Race 2: retired after lap 119). `bin/demo sim` starts it again and reseeds that race.
- **No laps arriving:** open the race's sheet or screen. Laps reach the sheet through an open page.
- **Logs:** `demo/.run/<port>/app.log` and `replay.log`. Every replay line starts with an ISO timestamp.
