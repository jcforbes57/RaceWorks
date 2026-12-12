# Data model

Tables by area, with the relationships that matter. Column-level comments live in the migration files (`migrations/*.sql`), which are the source of truth.

## Conventions

| Rule | Why |
|---|---|
| `id CHAR(36)` UUIDv7 | readable in phpMyAdmin, sortable by age, can be created offline |
| `team_id` on every team-owned table | multi-tenancy; enforced by `scope()` |
| `DATETIME` = UTC, `DATE` = calendar date | events cross time zones |
| km, litres, mm, ms | one unit per quantity; teams pick display units |
| `created_at`, `updated_at` | set by `scope()` |
| no stored totals | mileage, location and fuel are always derived |

## Core (001)

```
teams ─┬─ team_members ── users ── user_sessions
       │        └── people (optional link: a login ↔ a person record)
       ├─ people ── person_private (1:1, encrypted travel ID)
       │        └── person_loyalty (1:many, encrypted numbers)
       ├─ tracks ── track_layouts (length lives here)
       ├─ assets (car | truck | trailer | other)
       ├─ series
       ├─ events ── event_entries (car in event: class, number, garage)
       │        ├── event_assignments (person in event: position, pit duty, driver)
       │        └── track_sessions (car on track: laps, layout, start time)
       └─ audit_log (every change made through scope())
```

- **People ≠ users.** A person is a record; a user is a login. Crew who never sign in are still people.
- **Event entries** hold what changes per event (class, number, garage); the car keeps its usual number as a default.
- **Assignments** hold what someone does *at this event* ("Lollipop"); their usual role stays on the person.
- **Track sessions**: `distance = COALESCE(distance_km_override, laps × layout.length_km)`.

## Garage (002)

```
part_types ── parts ─┬─ installations (part on asset at position, installed_at → removed_at)
         │           ├─ part_set_members (part in set, joined_at → left_at)
         │           ├─ tire_mounts (tire_part_id, wheel_part_id, mounted_at, dismounted_at: which tire is on which wheel)
         │           └─ wear_readings (inside_mm, center_mm, outside_mm; pads: inner, single, outer; checklist_item_id)
         │           part_sets.axle front | rear for brake pad and disc sets (NULL = every corner)
         └── part_sets
```

- A part's **usage** = sessions where `session.asset = install.asset AND install.installed_at ≤ session.starts_at < install.removed_at` (open-ended while installed). It's calculated in `src/Garage.php`.
- **Heat cycles** = number of those sessions.
- **Location** = the open installation (`removed_at IS NULL`). **Set** = the open membership.
- Tires use all three wear columns. Discs and pads use `center_mm` as their thickness.
- Positions are free text from the part type (`FL,FR,RL,RR` by default), so a part type for something else (a gearbox, say) can use other positions.

## Logistics (003)

```
events ─┬─ event_links
        ├─ text_blocks (team default ← series ← event override, by block_key)
        ├─ travel_legs (is_tbd)
        ├─ lodgings (is_tbd) ── lodging_guests (person, room)
        ├─ event_days (one per date; title like "Race 1")
        ├─ schedule_items (starts_at UTC, is_internal, is_highlight)
        └─ meals (day_date, slot, is_tbd)
```

Text blocks resolve per section key: the event's own block if it has one, else the series' block, else the team default (`DocController::blocks()`).

## Strategy (004)

```
events ── strategy_plans (inputs + revision + timing writer lease) ── strategy_laps (seq, flag, lap_ms, pit fields)
           schedule_items.entry_id (blank = all cars), schedule_items.on_clock (pit clock); events.clock_token (unlisted pit clock link)
           schedule_items.session_kind (practice | qualifying | race | open; blank = not on track)
           strategy_plans.schedule_item_id ── schedule_items (the session the sheet is for; a fixed session writes its start and length into it)
           assets.odometer_unit km | mi; odometer_readings (asset_id, read_at, odometer_km, source manual | run_sheet | session | checklist, plan_id / session_id / checklist_item_id + which start | end)
             → src/Odometer.php: odometer at any moment = readings, with sessions sharing out the distance between them
           strategy_plans.session_id ── track_sessions (kept in step with the lap count on every lap save)
events ── event_notes (kind issue | suggestion | learned | note, reviewed_at; about a car asset_id and/or a run sheet plan_id)
           event_notes.lap_id ── strategy_laps (a lap's note, kept in step by RunSheetNotes::sync when notes are read)
           strategy_plans.summary_best_ms / summary_fuel_per_lap_l / summary_fuel_laps (from the page's Stats, for the car's history)
```

- Laps have browser-made ids. Saving is an upsert by id, and `deleted_at` is a soft delete so offline devices can sync deletions.
- `revision` increments on every save; viewers poll with the last revision they saw.
- `session_id` links the plan to the track session created by "Log as session".

## Jobs (005)

```
job_lists (event_id?, asset_id?, is_template) ── jobs (status, assignee, due, done_at, done_by)
```

Templates are job lists with `is_template = 1`. "Use template" copies the list and its jobs. Ticking a job records `done_at` and `done_by`.

## Setups (006)

```
setup_templates (definition: plain text) ── setups (asset, values_json, based_on_id → setups)
track_sessions.setup_id → setups
```

- Setups are immutable. A change is a new row with `based_on_id`, so the version tree is the history.
- `values_json` is keyed by field (`section.label`), with corner fields as `{FL, FR, RL, RR}` and axle fields as `{F, R}`.

## Fuel jugs and driver fuel (007, 008)

```
teams.weight_unit, teams.fuel_density_kg_l (default 0.72495 = 6.05 lb/gal)
events.fueling (rig | jugs), events.fuel_density_kg_l (NULL = team default)
fuel_jugs (label, serial, capacity_l, empty_kg)
strategy_plans ── fuel_stops (stop_no) ── fuel_stop_jugs (jug, before_kg, after_kg)
event_assignments.fuel_green_l / fuel_caution_l / fuel_save_l   (driver rates at this event)
strategy_plans.fuel_per_lap_save_l, strategy_plans.jug_fill_l
strategy_laps.fuel_save
```

- Fuel used at a stop = Σ (before − after) ÷ density. Nothing is stored except the weights.
- Fuel stop N applies to the Nth pit lap in the lap log, so weights can be entered before the car pits. Deleting a stop renumbers the later ones.
- Weights are kg and density kg/L in the database. The team's weight unit picks lb + gal + lb/gal or kg + L + kg/L for display.

## Run sheets: modes, tires, stops (009–011)

Strategy plans are shown as **run sheets** (URLs and tables keep the strategy name).

```
strategy_plans.mode            practice | qualifying | race
strategy_plans.start_tires     JSON {set_id, tires: {FL: part id, ...}}
strategy_laps.full_tank        pit stop: car left full (added litres are information)
strategy_laps.stop_data        JSON on a pit lap: {tire_set_id, tires, readings {pos: {kpa, in_c, mid_c, out_c}}, setup}
strategy_tire_laps             (plan_id, part_id, position, laps), rebuilt from the laps on every save
teams.pressure_unit, temp_unit tire readings are stored as kPa and °C
```

strategy_laps.excluded         "Include" off: out of best / average times and stats
strategy_laps.entered_ms       when the lap was typed (server clock, ms): starts the lap clock
strategy_runs                  practice run records, keyed by the pit lap before the run (NULL = run 1):
                               start {cold, target, weather, setup}, end {hot, brakes, driver, engineer}

Runs are not stored: they're the laps between pit stops (engine `runsOf`, PHP `RunSheetTires::pressureHistory`).

Tires fitted at a stop run from the next lap. Garage mileage (`Garage::usage`) counts a tire's laps on a run sheet from `strategy_tire_laps` once the sheet is logged as a session, and leaves that session out of the installation-based count for tires, so nothing is counted twice. Discs and pads still use installations.

## Rules, checklists, logger data (015)

```
series.min_weight_kg, min_weight_driver_kg, camber_front_min, camber_rear_min,
       rh_front_min_mm, rh_rear_min_mm, cold_min_front_kpa, cold_min_rear_kpa, hot_min_kpa, tire_rules
event_entries.engineer_person_id, data_engineer_person_id, mechanic_person_id
setups.kind (setup | tech | setdown | baseline), setups.conditions, setup_templates.conditions
strategy_plans.pregrid_at, strategy_plans.data_columns (logger channels shown)
strategy_logger   one per run sheet: columns_json {columns, block, lap_column}, rows_json [blocks of {lap, label, values}]
checklists        is_template + definition (text, see src/Checklist.php), or an instance for event / entry / plan
checklist_items   section, label, spec (JSON), status ok | not_ok | na, value_json, comment, checked_by (user), checked_at, job_id
```

Checklist links write into run sheets: pumpout → previous run sheet of the same car (`pumpout_l`), fuel_next → this run sheet's `start_fuel_l`, tires_next → `start_tires`, pressures_next → run 1's `start.cold` in `strategy_runs`.

## Session data reports (065, 066)

```
report_layouts    name, lap_time_channel, channels_json [{name, columns[], unit, group, show, corner, decimals}]
assets.report_layout_id   the layout the car's reports use (none: one is guessed from the export's columns)
report_uploads    plan_id, seq (order in the session: stint files), source_name (a same-name upload replaces in place), columns_json {columns, use: runs used (none = all), lap_column}, rows_json (every run in the file)
```

A report reads its own uploads (`report_uploads`, in seq order, each file's used runs, laps renumbered on through the session; each run a stint/band), which the run sheet never reads; with none, the run sheet's Logger data import (`strategy_logger`). `src/Reports/` has the layout (`Layout`), the report as data (`Builder`), the SVG charts (`Chart`) and the queries (`Source`). docs/plan-session-reports.md has the design.

## Shared tracks (067)

```
tracks.is_shared      1: every team sees it (and its layouts, outline, sector marks, corners); only a RaceWorks admin (users.is_site_admin) changes it
tracks.copied_from    a team's own copy of a shared track: the shared track it came from (it hides that one from the team's pickers)
team_tracks           team_id + track_id: a team's distance_from_base_km, drive_minutes_from_base and notes for a shared track
```

A shared track keeps the team_id of the team it was made in, and so do its child rows. Reading code goes through `src/Tracks.php`: `Tracks::visible()` / `childVisible()` in SQL, `Tracks::find()` (which lays the team's own distance, drive time and notes over a shared row), `Tracks::layout()`. On a team's own track those three fields stay on the `tracks` row; sharing moves them to `team_tracks`, unsharing moves them back. `Tracks::copy()` and `Tracks::switchTo()` move a team's events and sessions between a shared track and its own copy.

## Telemetry (020)

```
telemetry_keys (name, key_hash, last_used_at, revoked_at)
bridge_reports (bridge_id, version, podium_state, cookie_saved_at, report_json, reported_at; one per team and bridge install)
bridge_cookies (value_enc, pasted_at; the pending Podium sign-in, one per team)
fuel_commands (asset_id, kind refuel|undo, status pending|applied|failed, message, created_by, applied_at; "Refuelled now" / "Undo last refuel" for the bridge)
car_streams (asset_id, host_name, key_hash, mode hold|arm|auto|live|idle, arm_at_utc, seq, set_by, set_at, config_seq, youtube_key_enc, youtube_key_set_by, youtube_key_set_at, status_json, status_at; one per car, see docs/stream.md)
car_stream_feeds (stream_id, name, for_whom, path_enc (NULL once revoked), created_by, link_replaced_at, revoked_at, revoked_by; a car stream's pull feeds)
sentinel_status (asset_id, bridge_id, status_json, received_at; the bridge's latest Sentinel read per car, see docs/stream.md)
sentinel_commands (asset_id, kind sentinel_check|sentinel_apply, confirm_stream_risk, status pending|applied|failed, message, created_by, applied_at)
timing_flags (race, session_key, flag, started_at)
assets.podium_device, podium_fuel_used_channel + _unit, podium_fuel_refuels_channel, podium_fuel_trusted_channel
telemetry_sessions (podium_event_device_id, asset_id?, channels_json, fuel_bridge_id, other_bridge_at, last_seen_at)
  ├─ telemetry_laps (asset_id, bridge_id, lap_no, lap_ms, end_at, partial, laps_skipped, fuel_json, stats_json)
  └─ telemetry_samples (at, data_json)   ~1 per second
strategy_plans.telemetry_fill, telemetry_from_at, telemetry_seq_base
strategy_laps.telemetry_lap_id → telemetry_laps, telemetry_placeholder, telemetry_pit, telemetry_pit_crew,
              telemetry_fuel_before_l, telemetry_fuel_after_l, telemetry_fuel_used_l, telemetry_fuel_done, dash_fuel_source   (created_by NULL = added by telemetry, not yet saved by the editor)
```

- A session is one Podium "event device" (one car in one Podium event). It's matched to a car when the car's `podium_device` equals the Podium device id (preferred) or streaming key.
- Telemetry laps are keyed by `(session_id, end_at)`: the logger's lap counter restarts with the logger, so lap numbers can repeat.
- A filled lap writes `lap_ms` (the logger's wins: `Telemetry\Fill::TYPED_LAP_TIME_WINS`), and where blank `dash_fuel_used_l`, `entered_ms` and (on a refuel) `notes`; a refuel lap is also ticked `is_pit` / `full_tank`. Every filled lap also keeps the counter at the line in `telemetry_fuel_used_l`, typed Used dash or not, and `dash_fuel_source` says who wrote Used dash (`telemetry` / `typed`, set by `Telemetry\LapRows::dashSource()` on every write; NULL on rows from before 043); the sheet anchors later telemetry readings to a typed one and calibrates the counter against typed readings (`public/js/fuel-anchor.js`). Missed laps get placeholder rows (`telemetry_placeholder = 1`).
- Live Logger data isn't stored: it's read from `telemetry_laps.stats_json` through `strategy_laps.telemetry_lap_id` when a sheet asks, for its chosen `data_columns` only. `strategy_logger` holds CSV imports only.
- Whether a lap is a refuel, and whether its fuel count is trusted, is worked out from the lap's own stats and the car's previous telemetry lap (`telemetry_laps.asset_id`), so nothing about it is stored on the car. `telemetry_pit` marks a stop telemetry ticked; `telemetry_pit_crew` that the crew set its tick themselves.
- Channel values stay JSON keyed by the logger's channel names, because that list is whatever the logger is configured with.
- Telemetry writes skip the change log (they're machine writes); creating or revoking a key and switching fill on or off are logged.

See [telemetry.md](telemetry.md).

## Where the spreadsheets went

| Spreadsheet column | Now |
|---|---|
| Tracks: Length (Miles) | `track_layouts.length_km` (one per layout) |
| Tracks: G.Maps Dist. BFR | `tracks.distance_from_base_km` |
| Crew: Primary / Secondary Role | `people.primary_role`, `secondary_role` |
| Crew: Fav Driver, Hotel Roommate | `people.fav_driver_id`, `roommate_id` (links to people) |
| Crew: Alergies, Dietary | `person_private` |
| Crew: TSA #, AAdvantage #, Delta #… | `person_private.known_traveler_enc`, `person_loyalty` rows (encrypted) |
| Cars: Number | `assets.default_number`; per event `event_entries.race_number` |
| Cars: Owner, Preferred Mech/Engineer | `assets.owner_person_id` / `owner_text`, `preferred_*_id` |
| Team doc: Position / Pit Duty | `event_assignments.position`, `pit_duty` |
| Team doc: Class / Number / Garage | `event_entries` |
| Strategy sheet: white input cells | `strategy_plans` and `strategy_laps` |
| Strategy sheet: driver table (Lance / LanceY / LanceFS) | `event_assignments.fuel_*_l`, plus `strategy_laps.fuel_save` |
| Fuel Jug Weights sheet | `fuel_jugs`, `fuel_stops`, `fuel_stop_jugs` |
| Strategy sheet: grey calculated cells | `public/js/strategy-engine.js` (never stored) |

jobs.parent_id → jobs (one level of sub-jobs; a job with sub-jobs is done exactly when they all are; src/Jobs.php)
