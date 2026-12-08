# RaceWorks

Race team data management for people who'd rather be at the track than in a spreadsheet: events and mileage, serialized consumables (tires, brake discs, pads), crew logistics with a printable team doc, and a live fuel/stint strategy sheet. It works on a phone in the paddock as well as on the laptop in the trailer.

Plain PHP 8 and MySQL, no framework and no build step, so it runs on the same cPanel hosting as ShopWorks and every line is readable.

**Version 0.4.0** · see [CHANGELOG.md](CHANGELOG.md)

## What's in it

| Area | What it does |
|---|---|
| **Events** | Dates, track and layout, series, cars entered (class, number, garage), roster with positions and pit duties, track sessions, open-items ("TBD") list |
| **Garage** | Serial-numbered parts and sets; install/swap by corner; mileage, laps and heat cycles worked out from sessions; tread readings (inside/center/outside) with a wear chart and wear rate; flags for parts near end of life or worn to the limit |
| **Setups** | Setup sheets laid out by corner, built from a plain-text template you can edit. Every save is a new version, so **changes** (with deltas) are kept forever and any two versions can be compared; sessions record which setup they ran |
| **Jobs** | Job lists per event or car, reusable templates (pre-race prep, teardown), one-tap check-off with who and when, assignees, "my jobs" |
| **Logistics** | Links, travel legs, lodging and room assignments, day-by-day schedule, meal plan, reusable doc text (attire, safety gear), and the **team doc**: print to PDF, or share by unlisted link |
| **Strategy** | Fuel/stint plan plus live lap log, matching the race engineering spreadsheet. One person types laps, everyone else watches. Laps typed with no signal are kept on the device and sent later. Per-driver fuel rates with fuel-save laps. On jug events: jug weights per stop, jugs to full/end, and measured fuel per lap. It also logs the race as a session so the laps count toward mileage |
| **Telemetry** | Live lap times, Dash used and every logger channel from the car's RaceCapture logger via Podium, plus Race Monitor's official laps and flags, collected by the RaceWorks Data Bridge (podium-tap) on a server, filling the run sheet's lap log and Logger data as the car completes laps ([docs/telemetry.md](docs/telemetry.md)) |
| **People** | Crew, drivers, clients. Allergies, TSA number and loyalty numbers live in a separate, encrypted, permission-gated area |
| **Teams** | Multi-team from day one: each team's data is walled off, and users can belong to several teams with a different role on each |
| **Import** | CSV import of your existing tracks, crew and cars sheets, matched by column heading |

## Running it on your own computer

You need PHP 8.1+ with `pdo_mysql`, and MySQL or MariaDB.

1. Create a database and a user (any name), for example in MySQL:
   ```sql
   CREATE DATABASE raceworks CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   CREATE USER 'rw'@'localhost' IDENTIFIED BY 'choose-a-password';
   GRANT ALL ON raceworks.* TO 'rw'@'localhost';
   ```
2. Copy `config/config.example.php` to `config/config.php` and fill in the database details. Set `'debug' => true` on your own machine.
3. Start PHP's built-in server from the project folder:
   ```bash
   php -S localhost:8000 bin/dev-router.php
   ```
4. Open http://localhost:8000. With no `app_key` yet, the page shows a freshly generated one to paste into `config.php`. Reload, then the setup page creates the tables, your team and your owner account. The **setup code** it asks for is the last 6 characters of that `app_key`.

To put it on HostGator next to ShopWorks, see [docs/deploy.md](docs/deploy.md).

## Demo

`bin/demo` runs a replay of WRL @ COTA 2026 on your own computer: Red Mist's recorded field, the team's two run sheets, and
our car's telemetry if you have its pack. It needs PHP, MySQL and Node.

```bash
RW_DEMO_DB_HOST=127.0.0.1 RW_DEMO_DB_USER=root bin/demo up   # both races as they finished: http://localhost:8090
bin/demo sim --race 2 --at 45 --speed 4                       # Race 2 live from lap 45, 4x speed
RW_DEMO_TELEMETRY=~/Code/raceworks-demo-data bin/demo sim      # the same, with our car's telemetry (team members only)
bin/demo status                                               # the sign-in and each race's screen link
bin/demo down
```

- Sign in as `demo@demo.local` / `demo-race-979`. Every page shows a yellow DEMO bar.
- It uses its own database (`RW_DEMO_DB`, default `rw_demo`) and config (`demo/.run/<port>/config.php`). Your `config/config.php` is never read.
- The seed refuses unless `demo.enabled` is set, and refuses a database that holds another team.
- `config.example.php` ships `demo.enabled => false`. A real server never turns it on.
- Red Mist: the replay hub (`demo/hub.js`, port `RW_DEMO_HUB_PORT`, default 8091) stands in for Red Mist through `redmist.base_url`.
  Pit reports are fetched once from Red Mist's public API. Without them the demo has no pit report.
- Telemetry: our own data, kept out of the repository. Set `RW_DEMO_TELEMETRY` to the directory holding
  `telemetry-race1.json.gz` and `telemetry-race2.json.gz` (made by `demo/pack-telemetry.js` from the bridge's CSVs).
  Without it the demo runs on the run sheets and Red Mist only, and says so at start.
- PHP in Docker: `RW_DEMO_PHP="docker run --rm -i --init --network host -v $PWD:$PWD -w $PWD -e RW_CONFIG <php image> php"`.
- Other ports: `RW_DEMO_PORT` and `RW_DEMO_HUB_PORT`; each port keeps its own config and logs.

## Tests

```bash
RW_TEST_STRICT=1 node tests/run.js     # every tests/*.test.js, then the lint checks in tests/lint/
RW_TEST_STRICT=1 php tests/run.php     # tests/php/unit/ (no database), then the database tests
```

- **A gate run sets `RW_TEST_STRICT=1`.** Then a test that prints SKIP (no database, no browser) fails the run.
  The result to report is the last line, `N passed, 0 failed`, from each runner.
- `node tests/run.js` finds every `*.test.js` file itself: a new test file needs no list.
  - `--only <module>`: the test files that load `public/js/<module>.js`.
  - `--lint`: the lint checks only. `--fast`: leaves out the slow files.
  - `editor-browser.test.js` needs Chrome: `RW_CHROME=/path/to/chrome` and `playwright-core` on `NODE_PATH`.
- `run.php` needs a MySQL user that can create and drop a scratch database (`RW_TEST_DB_HOST`, `RW_TEST_DB_USER`,
  `RW_TEST_DB_PASS`). The database has a random name and is dropped when the run ends, also after a timeout
  (`RW_TEST_TIMEOUT_S`, default 480).
  - A pure rule's test goes in `tests/php/unit/<area>.php`, with `check()` from `tests/php/_check.php`.
- `tests/browser/` holds the Playwright tests; run them before a release.
- `python3 tests/mutate.py` breaks the lines a branch changed, one at a time, and runs that file's tests: a mutant that
  survives is a line no test guards. Dev machine only; run it once per PR before review. See its header for options.
- Where each fixture came from: `tests/fixtures/README.md`.

## How the code is laid out

```
public/            the only folder a browser can reach
	index.php      front controller: every page request starts here
	css/rw.css     the one stylesheet (same rule as ShopWorks' sw.css)
	js/            rw.js (small helpers), strategy-engine.js (math), strategy.js (live sheet)
src/
	bootstrap.php  loads config, autoloader, helpers
	routes.php     every URL → which controller method runs it
	Resources.php  every add/edit form, defined as a list of fields
	helpers.php    e(), url(), scope(), dist(), fmt_dt()... used in templates
	Garage.php     mileage/location/wear calculations for parts
	SetupSheet.php setup template format, and comparing two setups
	Core/          the small framework: App, Router, Db, Scope, Auth, Csrf, Form, Time, Units...
	Controllers/   one class per area (Events, Garage, Strategy, Doc, Import, Settings...)
templates/         HTML (plain PHP), one folder per area; layout.php is the page frame
migrations/        numbered .sql files that build and change the database
config/            config.example.php (your real config.php is never committed)
storage/           logs and uploads (not web-reachable)
bin/               dev-router.php for local use, migrate.php for the command line
docs/              architecture, data model, deploy steps, strategy formulas, telemetry, public live page
tests/             run.js (Node runner), run.php (PHP), php/unit/, lint/, fixtures/, browser/, mutate.py
```

### Following one request

A visit to `/events/abc...` goes like this:

1. `public/.htaccess` sends it to `public/index.php`, which calls `App::run()` (`src/Core/App.php`).
2. `App` checks config, database and sign-in, verifies the form token on POSTs, and checks the user's role.
3. `Router` matches the path against `src/routes.php` and calls `EventsController::show()`.
4. The controller queries through `scope()`, which adds the team filter automatically, and returns `view('events/page', [...])`.
5. `View` renders `templates/events/page.php` inside `templates/layout.php`.

### Where to start reading

If you want to understand the whole thing, read in this order: `src/Core/App.php` → `src/routes.php` → `src/Core/Scope.php` → `src/Resources.php` with `src/Core/Form.php` → `src/Garage.php` → `public/js/strategy-engine.js`. [docs/architecture.md](docs/architecture.md) explains the reasoning behind each piece.

## Conventions

- **Single tab indents** everywhere except YAML (enforced by `.editorconfig`).
- **All CSS in `public/css/rw.css`**: no per-page styles unless there's a specific reason (the only inline style is a percentage bar width that comes from data).
- **Team data goes through `scope()`**, which refuses SQL without `:team_id`. That one rule keeps teams' data apart.
- **Ids are UUIDv7** (`CHAR(36)`), readable in phpMyAdmin and safe to create on a phone while offline.
- **The database stores one unit per quantity**: km, litres, millimetres, milliseconds, UTC times. Teams choose display units in Settings.
- **Derived numbers are never stored.** Mileage, a part's location and fuel remaining are all calculated from the records they come from, so fixing a record fixes every total.
- **Database changes are new migration files**, never edits to applied ones.
- **Every change is logged.** Inserts, updates and deletes through `scope()` land in `audit_log` (Settings → Change log).
