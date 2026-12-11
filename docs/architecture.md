# Architecture

This explains why RaceWorks is built the way it is. The README says where things are; this says why.

## Goals that shaped it

1. **Runs on shared cPanel hosting** (HostGator, next to ShopWorks): PHP and MySQL only, no long-running processes, no Node on the server, no build step.
2. **Readable by its owner.** A small, explicit framework instead of Laravel or Symfony, so following a request means reading a handful of files.
3. **Sellable to other teams later.** Multi-tenancy is built into the data access layer from the first table.
4. **Usable in a paddock.** Works on a phone, and the race-day screen (strategy) keeps working through bad signal.
5. **Correct by construction.** Totals are derived rather than stored, so they can't drift.

## The request pipeline

`public/index.php` is the only PHP file the web server runs directly. Everything else sits outside the web root or behind `Require all denied`. `App::handle()` (`src/Core/App.php`) does the checks in order:

```
config + app key? ─no→ setup instructions (shows a generated key)
database reachable? ─no→ connection help
any users yet? ─no→ first-run setup (protected by the setup code)
route matches? ─no→ 404
signed in? (unless the route is public) ─no→ sign-in page
POST has a valid form token? ─no→ 419 "form expired"
migrations pending? ─yes→ maintenance page / "Apply updates" for admins
role allows this route? ─no→ 403
→ controller → Response
```

ShopWorks pages each `require("security.php")` at the top. Here it happens once, so a new page can't forget it.

## Multi-tenancy: `scope()`

Every team-owned table has a `team_id`. All access to them goes through `Scope` (`src/Core/Scope.php`):

- `scope()->all/one/value/column($sql)` **throws if the SQL doesn't contain `:team_id`**, and always binds it to the signed-in user's current team. Even a `team_id` passed in by mistake is overwritten.
- `find()`, `update()`, `delete()` include `AND team_id = :team_id`, so another team's id behaves like a missing record (404).
- Select boxes are built from team-scoped queries, and `Form::parse()` only accepts values that were offered, so a crafted form can't attach another team's record.

`tests/run.php` checks each of these against a real database.

Accounts (`users`) are global and memberships (`team_members`) carry the role, so one login can be an owner on one team and a viewer on another.

## Signing in, sessions, CSRF

- On sign-in a random 256-bit token goes into the `rw_session` cookie (HttpOnly, SameSite=Lax, Secure on HTTPS). Only its SHA-256 hash is stored in `user_sessions`. This is the same scheme as ShopWorks.
- PHP's native sessions aren't used. On shared hosts their files can be garbage-collected by other sites' settings.
- **ShopWorks #418 lesson:** browsers can send several cookies with the same name. `Auth::cookieValues()` tries all of them, and the cookie is scoped to the app's own path so it never collides with ShopWorks' `sw_session`.
- **ShopWorks #434 lesson:** PHP and MySQL disagreed about the time zone on this host. Every connection runs `SET time_zone = '+00:00'`, and PHP's default zone is UTC, so the database clock never matters.
- Sign-in attempts are rate-limited (8 failures per email or 40 per address in 15 minutes).
- The form token is an HMAC of the session hash with the app key. It needs no storage, changes when the session does, and covers JSON requests via the `X-CSRF-Token` header.
- Passwords use `password_hash()`, and old hashes are upgraded automatically on sign-in.

## Roles

Defined in code (`src/Core/Perm.php`). The Settings → Members page shows the full matrix.

| Role | Typical person |
|---|---|
| Owner / Admin | You; can do everything, including members and settings |
| Team manager | Logistics, private crew data, imports |
| Engineer | Events, garage, strategy control |
| Crew | Garage work: installs, tread readings, sessions |
| Viewer | Read-only; watches the live strategy sheet |

## Forms: `Resources.php` + `Form`

Most screens edit one row of one table. Rather than hand-write 20 nearly identical forms, `src/Resources.php` lists each record type's fields once, and `ResourceController` handles add/edit/delete for all of them. A field definition says what it is (`distance`, `datetime`, `duration`, `select`...), and `Form` handles the rest:

- **display → database:** "2.279" miles becomes 3.6677 km; "10:00" at COTA becomes 16:00 UTC; "1:35.5" becomes 95500 ms
- **database → display** for editing
- validation messages, and only accepting offered select values

Adding a column to a form is one migration plus one line in `Resources.php`.

## Derived, not stored

The most important design rule:

- **Part mileage** = sessions on the same car between the part's install and removal times (`src/Garage.php`). Fix a session's lap count or a layout's length and every car, part and set total updates.
- **Session distance** = `distance_km_override`, or laps × the layout's length.
- **Where a part is** = its open installation. There is no `status` column to fall out of sync.
- **Strategy numbers** = computed in the browser from the plan inputs and the raw lap rows (`public/js/strategy-engine.js`). Viewers can't see different numbers than the editor.

## Time zones

The database stores UTC. Times are converted when shown or typed:

- anything at an event uses the **track's** zone (session start, schedule, travel, lodging)
- everything else uses the **team's** zone (installs at the shop, change log)

That's what lets a tire installed in North Carolina on Tuesday and run in Texas on Saturday sort correctly.

## The strategy sheet and offline use

`public/js/strategy.js` keeps two sets of laps: `server` (confirmed) and `outbox` (typed here, not yet confirmed). The outbox is mirrored to `localStorage`, so it survives a reload or a dead battery. Every 5 seconds the outbox is sent.

The browser creates each lap's id (UUIDv7), so sending the same lap twice updates the same row instead of duplicating it. That is why UUIDs were chosen over auto-increment.

**Several editors, one merge:** everyone with `strategy.edit` types at once; there is no lock. Every editable record carries `edit_rev`, `edited_by` and `edited_at` (a lap, the plan's fields, a run's readings, a planned note, a driver's rates). A save sends the values it started from (`base`: the record as the editor opened it, `{}` for a lap the page creates) and the server always merges field by field (`src/Concurrency.php`): a field this person didn't change keeps what is stored; a change to a field nobody else touched lands; two different values for one field refuse that record and answer with a conflict object (who changed it, when, theirs and mine for each field, the record as stored). One record saves answer 409; the lap batch answers 200 with `conflicts`, one per refused lap, and the rest land. The page asks "Use mine" / "Keep theirs" in the window (`public/js/conflict-core.js`, `conflict-ui.js`, the one path every save takes). A lap typed offline is judged the same way when it is sent: it merges, or waits in the outbox, unsent, until someone answers. Two new laps on one lap number are the same lap: the second merges into the first. Telemetry and timing fills don't move `edit_rev` and never raise a conflict: the fields they own are settled by `Telemetry\LapRows::keepFilled` as before, and the automatic text they write in a lap's notes ("refuel detected") is set apart, so a person's note merges over it and keeps it after their own. A lap edited again while its save is out is rebased leaf by leaf on the row that save made (`RWConflict.settleLaps`), so a tab never clashes with itself and still clashes with anyone else. What the server derives from the lap sequence (carried drivers, jug stops, tire laps, the session's lap count) is rebuilt from committed rows under the plan row lock, so it never mixes versions; the summary a page posts carries the revision it was worked out from and is kept only while that is current.

**Presence, advisory:** each tab polls `/state?rev=N&client=<id>` every 4 s, adding `editing=<window>[:<lap>]` while it types. The reply lists who is on the sheet ("Preston (you), Cody viewing") and who is typing where ("Cody editing" on the window); it never blocks a save. Typing lapses after 60 s, on blur and on a save; a tab not heard from for 15 s has left (`src/SheetPresence.php`).

**One timing writer:** official laps come from the bridge while its status report (under 90 s old) shows the event's race live on Race Monitor or Red Mist. Otherwise one browser tab with a live feed holds a lease on the plan row (`writer_client_id`), claimed or renewed with its poll and lapsing after 20 s (`src/TimingWriter.php`). Other tabs' `/timing` posts get 409 `not_writer`.

Each save bumps `revision`, so an unchanged poll costs almost nothing. Polling instead of websockets is intentional, because shared hosting can't hold open connections.

## Front-end modules

Every file in `public/js/` is one of three kinds.

- **Core:** a UMD factory with no DOM, so `node tests/<name>.test.js` can load it. It holds the numbers and the rules.
- **Page or window:** an IIFE that wires the DOM to a core. It reads other modules from `window` and is not loaded by Node.
- **Run sheet part:** one piece of the run sheet page, `window.RWSheetParts.<name> = function (P) { … }` (below).

A core opens with this header, and a page module is the same without the `module.exports` branch:

```js
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./other-core.js'));
	} else {
		root.RWName = factory(root.RWOther);
	}
}(typeof self !== 'undefined' ? self : this, function (O) {
	'use strict';
	// constants first, then helpers, then the public functions
	return { /* the public names */ };
}));
```

A module reads an optional dependency when it uses it, never when it loads, because script order is not part of its contract. A page script that gives up for want of a global calls `RW.needs(script, names)` (`rw.js`), which logs one timestamped warning naming what is missing.

**Short names for modules**

| Name | Module |
|---|---|
| `S` | `RWStrategy` (`strategy-engine.js`) |
| `M` | `RWStrategyModel` |
| `T` | `TrackMapCore` |
| `D` | `TrackMapDraw` |
| `R` | `RMonitor` |
| `C` | `StreamCore` |

A name that is in this table means that module in every file. A summary object is `sum`, never `S`.

**The run sheet's parts.** `strategy.js` holds the page's state, its render, the window registrations and the timers.
Everything else is a part in its own file. strategy.js builds the page context `P` and creates each part in page order
(`Object.assign(P, RWSheetParts.<name>(P))`). `P` holds the constants, `state`, `view` (what the last redraw drew) and
the core functions. A part's first lines are its imports (`var state = P.state;`), and its last line returns what it
exports, which is added to `P`.
- A part does nothing when its file loads. What it wires up (listeners, `window.RWLapClockMarks`, `RW.feedLightTitle`)
  runs when strategy.js creates it.
- A part reads only from `P`: the core and the parts created before it. A call to a later part is a late-bound
  one-liner (`function sync() { return P.sync.apply(null, arguments); }`), named in `HOOKS` in
  `tests/lint/sheet-parts.test.js`. The lint fails on any other upward read.
- Parts: `sheet-race.js` (what the race is doing now), `sheet-figures.js` (shared read-out figures), `sheet-pinned.js`,
  `sheet-run-records.js`, `sheet-flags.js`, `sheet-bar.js` (telemetry line, lights, menu, chips), `sheet-inline.js`,
  `lap-entry.js`, `sheet-sync.js`, and the windows `windows/summary.js`, `tires.js`, `timeline.js`, `runs.js`,
  `fuel-plan.js`, `pressures.js`, `lap-clock.js`, `laps.js`. Their pure rules are cores with node tests:
  `sheet-columns.js`, `sheet-race-core.js`, `sheet-figures-core.js`.

**Which scripts a page loads.** `templates/strategy/_scripts.php` is the one list, for the run sheet and the track map page. A file is one line there: its name, the pages it is on and its condition. The order of the list is the load order. Its stylesheets go in `<head>` through the controller's `head` value. A page template or partial never carries its own script tags for these modules.

**Flag words.** `config/flags.json` is the one table: each kind (green, yellow, code35, code60, red, black, white, checkered) with its words, labels, FT200 level and the properties callers decide from. PHP reads it through `src/Flags.php`, pages through `public/js/rw-flags.js` (the table is inlined as `#rw-flags-table` by `_scripts.php` and the overlay pages). A caller never matches a flag name itself: it asks for the kind (`Flags::kind`, `RWFlags.kind`) or the one precedence (`decide`: the official flag when fresh (`LapFlags::GRACE_MS` after the bridge's last word), else the FT200's track flag; an official flag gives way to what its `yieldsTo` names: Code 35 over green, white and yellow, red over black). `caution` means a yellow-family flag a stop under is cheap, `neutral` also includes red (the pits are closed, so no caller treats red as a cheap stop). Debris and meatball are not flag words. `bin/rejudge-flags.php` reaches laps stored G that the table now calls another flag. `tests/fixtures/flag-vectors.json` holds the answers every reader must give.

**Times and DOM helpers.** `public/js/rw-time.js` (`RWTime`) writes and reads every time: laps (`lap`, always m:ss.d, rounded before it is split), countdowns (`clock`), `hm`, signed seconds and gaps (`signed`, `gap`, `gapText`: bare signed seconds under a minute, zero is `0.0`), sector `split`, `parse`, `hms` and `utcMs` for server datetimes. `public/js/rw-dom.js` (`RWDom`) has `el`, `svg`, `clear` and `throttle`. Both are standalone and load from the layouts (the clock page and the live and overlay pages carry their own tags). A new `m:ss`, `toFixed` time, `padStart` clock, `replace(' ', 'T')` parse or `createElement` helper elsewhere is a copy. The server twin is `Core\Time`, and `tests/fixtures/durations.json` holds the answers both give.

## Security notes

- All output goes through `e()` (HTML escaping). The strategy page builds its table with `textContent`, never `innerHTML`.
- All SQL uses prepared statements. Table and column names (which can't be parameters) are checked against `^[a-z_][a-z0-9_]*$`.
- `safe_next()` blocks open redirects after sign-in.
- Private data (TSA and loyalty numbers) is AES-256-GCM encrypted with a key derived from `app_key`, masked by default, and every "Show numbers" click is logged.
- The shared doc link is a 128-bit random token. It can be turned off (which kills the old link) and never includes private data.
- Setup can only be completed by someone who can read `config.php` (the setup code).
- `.cpanel.yml` deploys named folders only, so `.git` never lands in `public_html`. The root `.htaccess` also refuses any dotfile path.

## Setups: immutable versions

A setup is never edited. "Make a change" saves a new row pointing at the one it came from (`based_on_id`). That makes history free and trustworthy: what ran in Saturday's race can't be changed by Sunday's tweaks, and "what did we change?" is just a comparison of two rows (`SetupSheet::diff()`).

The sheet's fields come from a plain-text template (`## Section`, then `Label | unit | corners/axle/front/rear`), stored in `setup_templates.definition`. A car's new setup starts on the template its last setup used. The printed sheet (`SetupSheet::onCar`) draws the car from above with each corner's corner fields beside its wheel, axle fields and fields placed `front`/`rear` above and below it, and the other one-value fields by section underneath. An event's **Setups** tab lays a car's setups there side by side; `SetupSheet::changesAlong` marks a value changed when it differs from the last setup's or baseline's value for that cell (a setdown is compared but never compared against; a tech check is neither; blanks aren't changes), and `SetupSheet::merge` lines up setups made from different templates by field key. Values are saved as JSON keyed by field (`alignment.camber` → `{FL, FR, RL, RR}`), so editing the template never needs a database migration. If a field is renamed, old setups keep their values and show them under "values no longer on the sheet".

## What's deliberately not here (yet)

- **Photo uploads:** images are URLs for now. `storage/uploads` exists for later.
- **Email:** not needed yet. Temporary passwords are shown once on screen.
- **Offline for the whole app:** only the strategy sheet has an outbox. The Garage forms are the next candidate.
