# Live telemetry (Podium)

The car's RaceCapture logger streams to [Podium](https://podium.live) over its cellular modem. The **RaceWorks Data Bridge** (the program is named podium-tap), running around the clock on a server away from the track (nothing runs in the pit), follows that stream the same way Podium's web app does and sends it to RaceWorks in batches. RaceWorks keeps a record per lap and about one sample per second, fills the run sheet's lap log as laps complete, and adds every channel to the run sheet's Logger data.

```
logger ──cell──▶ Podium ──socket.io──▶ podium-tap (server) ──HTTPS POST──▶ /api/telemetry
```

RaceWorks never talks to Podium itself: shared hosting can't hold a live connection open, and Podium's sign-in needs a browser.

## Setting it up

1. **Settings → Telemetry → Create key.** Copy the key (it's shown once) and the RaceWorks address shown there into the bridge's config as `[raceworks] url` and `key`. The bridge then takes its cars and races from RaceWorks, and sends telemetry at 1 sample/s. It also follows each event's Race Monitor race and sends official laps, class bests and flags (below).
2. **The car's page → Edit:**
   - *Podium device*: the streaming key typed into the logger (or Podium's device id). Telemetry from it is matched to this car.
   - *Fuel used channel*, optional: a channel counting fuel used since the last fill, and its unit. On the 979 this is `calc_fuel_used_l`, which podium-tap works out from the injectors (`[fuel_flow]` in its config) and restarts when the tank level goes up. Nothing is mapped by default. Once the car has sent telemetry, the field suggests the logger's channel names.
   - *Refuel count* and *fuel count trusted* channels: blank uses podium-tap's `calc_fuel_refuels` and `calc_fuel_trusted`.
3. **Run sheet → click the Telemetry light** to switch it on (whoever is in control of the lap log, or anyone with run sheet access while nobody is), when the car goes out (any mode: practice, qualifying or race). Laps that ended earlier are left out, and the first lap goes to the row after the last one in the log. Only sheets whose event dates cover the lap (a day either side, in track time) are filled, so a sheet left switched on doesn't pick up next weekend's laps.

The line under the control bar shows whether telemetry is arriving: the car, its last lap and how long ago data came in (orange after a minute without any), and anything holding the fill back. A run sheet whose car has no Podium device and fill off doesn't show it.

## How laps fill the log

**Laps before the start are pace rows.** The lap off the grid, the formation lap and pace laps before the start fill the sheet as **pace rows** (flag P, labelled P1, P2, …) ahead of lap 1. They burned fuel and wore the car, so they count for Dash used, stint fuel and refuels, and for the car's mileage (the run sheet's track session counts every row). Like any pace row they don't count as race laps: not in the lap count, laps left, average green, race time or stint laps, and lap 1 is still numbered 1. The start is not the green flag (races often start under yellow behind the pace car and those laps count): it is where Race Monitor starts counting our car's laps. When the event has a Race Monitor race, the start is our car's **official lap 1** for the sheet's session (the session the sheet follows, `timing_session`; with none yet, the one whose lap 1 crossed nearest the scheduled start, within 3 hours and not more than 30 minutes before it, so a warmup's or qualifying's lap 1 isn't ours). The telemetry lap paired with it (same crossing, within the usual clock tolerance) is lap 1; laps that ended before it are pace rows. Until lap 1 arrives, telemetry laps ending from 30 minutes before the scheduled start are **held**, not filled (the telemetry line says "Waiting for official lap 1: N laps held"), so a pace lap can't take lap 1's place; when it arrives they fill in order, pace rows first. The wait ends by the schedule only when 20 minutes have passed since the scheduled start and Race Monitor has sent nothing for the race (flags, laps, the bridge's last line) for 10 minutes, or the sheet's session is over; a yellow start or long delay with Race Monitor alive keeps holding. Then the held laps are judged by the scheduled start: laps that ended before it are pace rows. Any telemetry batch (samples too) decides held laps, in order together with the batch's own laps, in one transaction under the sheet lock (the status poll only reads). A record that covers several laps (`laps_skipped`) is judged by its end: if it contains lap 1 it is lap 1, and its missed laps take blank rows, pace rows for those before the start. The wait also ends when the race has clearly started without us: the bridge reports the session's leader (any car) with 2 laps (`leader_laps` in the status report's `race_monitor` entries) and 10 minutes have passed since the scheduled start. That is a dead transponder or a wrong race number: laps then fill by the schedule and the Telemetry line says "No official lap for #979 yet: filling from telemetry". With no Race Monitor race on the event, the scheduled start is used directly (a lap that started more than 2 s before it is a pace row). With no start time known at all, laps fill as before. If the crew typed a race lap before a pre-start lap arrived, the pace row goes in ahead of it. A pace row is never a stop: a refuel on one (a top-off on the grid) keeps its readings and the note "refuel before the start (not a stop)" but isn't ticked, and the next lap's Dash used counts from the fill (the sheet's start fuel is taken as what was in the car after it). Pace rows are marked as telemetry's flag, so a browser's stale flag buttons don't turn one into G, and the lap form's **Complete lap** and a lap the crew adds never land on a pace row; the crew can still change a pace row's flag by editing it. After a known start a new row never takes the pace rows' flag. The telemetry line says when the latest lap was a pre-start lap ("Lap 2 is a pre-start lap (before the start at 9:01:12): a pace row.").

Each completed telemetry lap takes the first row after the last row telemetry filled.

- **Nobody has typed that lap yet:** telemetry adds the row with the lap time, Dash used and when the car crossed the line (the lap clock runs from there), with the flag of the row before. The entry form's button changes to **Complete lap (… from telemetry)**: pressing it puts flag, driver, pit details and notes on that row instead of adding another.
- **The lap was already typed:** telemetry links the row and fills what's blank, plus the lap time (below). Everything else typed is kept.
- **An older sheet adds the lap anyway** (it hadn't seen telemetry's row yet): the server merges the two.
- A save that sends a telemetry-filled value blank keeps the filled value; typing a different value over it still wins.
- **Missed laps** (the link dropped): a blank row is added for each, before the lap that arrived. The button reads **Fill in missed lap** while one is the earliest waiting row; "Add lap" always completes waiting rows in order.
- Laps podium-tap joined part-way through aren't used. Re-sent batches change nothing: laps are recognized by when they ended.
- Each fill also updates the run sheet's track session, so car and part mileage stay current.

**Lap time:** the logger's lap time (GPS timing) replaces a typed stopwatch time, on rows telemetry fills and when completing its rows. Editing a row afterwards can still change it. To keep typed times instead, set `Telemetry::TYPED_LAP_TIME_WINS` to true.

**Refuels:** podium-tap counts refuels (`calc_fuel_refuels`, kept across restarts; it only counts one while the car is stopped). A lap where that count went up since the car's previous lap (looked up by car, so a logger restart and a new Podium session don't matter) is the stop. It's ticked **Pit stop** with Fuel added left blank and *full tank* off: the sheet assumes a full fill until litres are typed. Dash used is the reading from before the fill: the highest count before it drops, or the previous lap's last reading if the fill registered right on the timing line. The note "refuel detected" is added if the notes are empty. The readings before and after the fill are kept on the row.

**Missed laps with a refuel:** if the refuel count went up across laps telemetry missed, there's no telling which of them was the stop: nothing is ticked, and the lap that arrived gets the note "refuel during missed laps". Tick the stop on the right blank row.

**The crew's in-lap:** a refuel lap whose row the crew already ticked stays the crew's stop. When the crew ticked the row just before telemetry's stop (the pit box is past the timing line, so the fill shows up on the out-lap), the stop is theirs. Their row gets the reading before the fill (if its Dash used is blank); telemetry's row is unticked and gets the reading after it. This is worked out again after every telemetry lap and every lap save, so it doesn't matter which came first, and it moves back if the crew unticks their row (taking back the reading it put there, if nobody changed it). A save from a sheet that hadn't seen telemetry's change yet doesn't undo it: only changing the Pit stop tick in the form counts. Ticking or unticking telemetry's stop row yourself is final: telemetry never changes it again. For a drive-through followed by a fuel stop, tick both.

**Refuel and undo (the crew's buttons):** podium-tap also counts a refuel when the crew holds the MRK button on the wheel (about 1.5 s, moving or not), and a refuel from the tank level and the button within 10 minutes is the same fill, counted once. The run sheet's telemetry area has two buttons for people who can edit the sheet:

- **Refuelled now** tells the bridge the car has been refuelled, as if it had detected it (same merge rule). Dash used restarts at 0 and the next lap ticks the stop.
- **Undo last refuel** takes back the most recent refuel the bridge counted, from whichever source: its Dash used goes back to what it was before that refuel plus everything burned since, and `calc_fuel_trusted` back to its earlier value. It goes one refuel deep.

Each press stores a command (`fuel_commands`: car, kind, who, when, state `pending` then `applied` or `failed`, the bridge's message). Pending ones are listed per car in `GET /api/bridge` (`cars[].commands`: `id`, `kind`, `created_utc`); the bridge applies each once and acks the `id` in `commands` of its status report (`status` `applied` or `failed`, `message`, `applied_utc`). It repeats the ack until a report gets through. A repeat of the newest pending press is the same command, so a double click or two screens refuel once; refuel, undo, refuel is three commands, applied in that order. Commands are offered only to the bridge that is the car's fuel bridge (the one that first sent for its current Podium session; `GET /api/bridge?bridge_id=…`), and only its report can ack them, so a second podium-tap never takes one. A refuel is applied as of the moment it was pressed, so burn since the press is kept, and one for a fill the bridge already counted changes nothing. An undo carries `target`, the refuel count the bridge's last report gave (null when it gave none or commands are pending ahead of it); the bridge undoes only that refuel, so a repeated press whose first ack was lost can't undo a newer one. `GET /api/bridge` carries `server_utc`, the clock the bridge judges command ages by. A command nobody applied within 5 minutes fails ("Expired, press again"); the bridge itself refuses one older than 3 minutes. The sheet's line shows the latest command and its state.

`calc_fuel_refuels` never goes down (a decrease reads as another podium-tap's counter). The bridge counts undos in `calc_fuel_undone` instead. For each lap, refuels since the car's previous lap minus undos since it is what the lap shows:

- more refuels than undos: the lap is the stop, as above (a refuel and its undo within one lap leave no stop);
- more undos than refuels: the undone refuel's stop is unticked. Its row is the one telemetry ticked (`telemetry_pit` and not the crew's) from the same bridge as this lap, whose lap ended on the refuel count this lap started with. A stop the crew ticked or unticked is theirs and stays, and a refuel with no stop on the sheet (it came during missed laps) matches nothing, so no earlier stop is touched. The unticked row loses its "refuel detected" note and before/after readings;
- Dash used of that row and the laps after it, up to this lap, is refilled from the restored count: where a row still holds exactly what telemetry put there (its lap's reading at the line), (for the stop's own row, its reading from before the fill) the new figure is the line reading plus the stop's reading from before the fill.
- A refuel or undo that falls in a partial lap (which never fills a row) is seen from the next full lap of the same Podium session within six hours (the first lap of each session is partial, so a fill between sessions is never a stop on the next session's first row; across sessions or a longer gap the lap is compared with the car's latest lap): refuel and undone counts are compared with the last full lap, and the fill's "before" reading also looks at the partial laps between. The undone channel name is fixed (`calc_fuel_undone`); a car whose refuels channel is renamed has no undo netting. With no trusted reading from before the fill the readings are cleared instead, and `calc_fuel_trusted` is 0 until the next refuel. This lap's own Dash used is the bridge's restored count.

**When the fuel count can't be trusted:** podium-tap sends `calc_fuel_trusted` = 1 while its fuel count has run without a break since a refuel it saw happen. After an outage longer than 30 s, on a fresh install with no saved state, or after a restart across a refuel, it's 0 until the next refuel it sees. Dash used is filled only for laps where it stayed 1 the whole lap, and the telemetry line says "Fuel count not trusted … Dash used waits for the next refuel" while it's 0. A refuel count that goes down (a different install's count) isn't trusted either.

**Two podium-taps on one car:** fuel follows the first podium-tap install that sends for a Podium session (each install has its own `bridge_id`; batches without one count as one more install). Another one's batches still store samples and fill lap times, but never fill Dash used or tick stops, and its refuel count is never compared with the fuel install's. If its copy of a lap arrives first, the fuel install's copy replaces it when it comes, and the lap's fuel is added to the row then. The telemetry line says "A second podium-tap is sending for this car: ignored for fuel."

## Race-control flags

With a Flagtronics FT200 flag receiver on the car's CAN bus, mapped into the logger (see podium-tap's `[flags]` settings), podium-tap sends the start of every flag period: the full-track state (green, full course yellow, code 35, red, checkered …), any flag for this car (black, meatball, pit, emergency), and the receiver's own warnings (no signal, pit-lane or code 35 speeding). A period lasts until the next one of the same kind starts. Nothing changes for a car without one.

- **Lap flags:** Race Monitor's official flags come first, the FT200's where Race Monitor has none (see *Official flags first* below). Each lap telemetry fills gets G, Y, GY, YG, R or B from the full-track flags over it: R when a red flag was out at any time in the lap, B for a black flag to every car (red wins if both); otherwise Y for a full course yellow or code 35 throughout; GY when it started green and saw any caution (even one that came and went within the lap); YG when it started under caution and went green. The sheet's forecast already treats those laps as caution laps (caution burn, and left out of the average green lap). The flag cell shows a small ⚑. A lap the crew marked pace (P) stays pace, and changing a flag telemetry set is final; a save from a sheet that hadn't seen telemetry's flag yet doesn't undo it. "Add lap" over a waiting telemetry row takes the row's race-control flag, not the one the flag buttons were on.
- **Banner:** a caution, a red or black flag, the checkered flag, or a flag for our car shows in a banner pinned to the top of the run sheet, with how long it has been out. Green shows for 30 s after a caution ends. Receiver warnings show in a smaller orange line. When telemetry has been silent for over a minute the banner greys out and says the flags are as last seen.
- **Flags & incidents** (under Stops): every caution, flag for our car and receiver warning, newest first, with the time it came out, how long it lasted (counting while it lasts) and the sheet's laps it covered, plus a count and total time for each kind of caution.

## Logger data

With no CSV import on the run sheet, Logger data comes live from telemetry (**Podium live**): every channel in the car's session, as each lap's average plus "*channel* min" and "*channel* max". Pick up to 12 as lap table columns on the Logger data page. Nothing is stored for it: the values are read from the telemetry laps the sheet's rows were filled from, so a row keeps its values when an earlier one becomes a pace lap or is deleted. Open sheets receive only the chosen columns, and only laps they don't have yet.

A CSV import takes precedence. The Logger data page has **Delete the import** to switch the sheet to live data; the telemetry line mentions an import while there is one.

## The endpoint

`POST /api/telemetry`, body JSON (optionally gzip with `Content-Encoding: gzip`), header `X-Podium-Tap-Key`.

```json
{"v": 1, "batch_id": "…", "sent_utc": 1796080454978, "event_device_id": "…",
 "items": [
   {"kind": "session", "device": {"id": "…", "name": "…", "streamingKey": "…"}, "event": {"id": "…", "name": "…"},
    "start_time": "2026-11-30T18:21:04+00:00", "channels": [{"name": "dash_fuel_l", "units": "", "sample_rate": 10}]},
   {"kind": "sample", "utc": 1796080454978, "data": {"Utc": 1796080454978, "dash_fuel_l": 44, "calc_fuel_used_l": 12.6}},
   {"kind": "flag", "scope": "track", "state": "fcy", "label": "Full Course Yellow", "level": "yellow", "code": 91, "start_utc": 1796080450100},
   {"kind": "lap", "lap": 12, "lap_time_s": 100.4, "lap_time_source": "logger", "start_utc": …, "end_utc": …,
    "partial": false, "laps_skipped": 0, "fuel": {"dash_fuel_l": {"at_line": 44, "used": 2}},
    "stats": {"calc_fuel_used_l": {"min": 10.0, "max": 12.6, "avg": 11.3, "first": 10.0, "last": 12.6, "n": 1004}}}
 ]}
```

| Reply | Meaning | podium-tap does |
|---|---|---|
| 200 with counts | stored | moves on |
| 401 | unknown or revoked key | sets the batch aside |
| 400 / 413 | the batch can never be accepted (not JSON, over 10 MB unzipped, no event_device_id, too many items) | sets the batch aside |
| 5xx, no answer | try again | keeps it and re-sends |

A flag item's `scope` is `track`, `car`, `device` or `local`; `level` is one of green, yellow, purple, red, black, white, checkered, blue, warn, info, none, and an item with anything else is ignored. The same start sent twice is stored once.

Unknown item kinds and unusable items are skipped and counted as `ignored`, so a newer podium-tap can send things this version doesn't know yet. Times are milliseconds since 1970 UTC. Samples closer than 0.9 s to the last one kept are dropped, whatever rate podium-tap sends.

A batch is stored in one transaction (READ COMMITTED, or REPEATABLE READ when the MySQL binary log is on in STATEMENT format, which refuses READ COMMITTED writes). Then each lap fills its run sheet in its own transaction whose first statement locks the sheet's plan row. Saving laps from the sheet takes the same lock first, so a fill and a save never interleave and each sees everything the other committed. Nothing else is locked, so two cars of one team never wait on each other. The track session is updated under the same lock.

## The bridge's control panel

Besides `/api/telemetry`, podium-tap uses three more endpoints with the same `X-Podium-Tap-Key`, gzip bodies and status codes (2xx stored; 4xx never retry; anything else try again).

- **`GET /api/bridge`** is what to follow, polled every `poll_s` (60) seconds: the team's cars with a Podium device (`asset_id`, `name`, `number`, `podium_device`); the events whose dates, in the event's own time zone, include today, the day before or the day after (`race_monitor_race` is the Race Monitor race ID stored on the event, `entries` give each car's race number for the event, falling back to the car's usual number); and `podium_cookie`, the sign-in pasted in Settings → Telemetry that no bridge has collected yet (`{id, value, pasted_at}`, else `null`).
- **`GET /api/bridge`** also lists each car's pending fuel `commands` (see "Refuel and undo" above); **`POST /api/bridge/status`** acks them in `commands`.
- **`POST /api/bridge/status`** is the bridge's health, sent every ~30 s: its `bridge_id`, version, Podium state (`ok`, `no_cookie`, `refused`, `error`) and when the cookie was saved, each car's state, event, last lap and `alarm`, and each Race Monitor race's state. RaceWorks keeps the latest report per bridge install and shows it under Settings → Telemetry; a car's alarm turns the run sheet's Telemetry light amber while the report is under 10 minutes old. `cookie_taken` names the cookie id the bridge has stored: that is when the pending cookie is deleted here, so a lost reply doesn't lose it. The Podium sign-in expires 7 days after `cookie_saved_utc`; the panel warns from 2 days out.
- **`POST /api/timing`** is official timing from Race Monitor, as `items`: `standing` (our car's position overall and in class, laps, gaps in class, time left; kept as the latest per car and session, shown on the car's public live page, see docs/live.md), `official_lap` (`race`, `session_key`, `car`, `lap`, `lap_ms`, `total_ms`, `crossed_utc`), `class_best` (`class`, `ms`, `car`, `name`) and `official_flag` (`flag`, `start_utc`). The race names the team's event(s), `car` is the race number of an entry in one. A lap is kept for the car, and fills the car's run sheet if its live timing light is on, through the same code as the run sheet's browser; the `session_key` (`rm:<race>:<session>`) is the same one the browser builds, so a lap the browser also sends is stored once. A race, car or item kind we don't know is ignored. Reply `{"ok": true, "batch_id", "laps", "filled", "ignored", "flags"}`. Official flags are stored (`timing_flags`) but do not yet set lap flags.

### Official flags first

Lap flags (G, Y, GY, YG, R, B) are judged from the track flags over the lap. Where the bridge has sent Race Monitor's flags for the event's race (`official_flag` items, stored in `timing_flags`), those are used; the FT200's track flags (telemetry) fill the time official flags don't cover. Official laps and telemetry laps both get their flag this way.

- **Covered:** an official flag lasts from its start to the next flag of the same session. The session's last flag lasts until the last official flag or lap seen for it plus 2 minutes. The bridge only sends a flag when it changes, so silence doesn't prove the flag held; 2 minutes is about a lap, enough to keep a car lapping under a steady flag covered, short enough that a dead bridge doesn't hide the FT200 for the rest of the day. Before the first official flag the FT200 is used.
- **Code 35:** the FT200's Code 35 (purple) overrides an official green, since Race Monitor doesn't show it: that stretch counts as caution. Any other FT200 state never overrides an official flag.
- **Names:** Green, Yellow, Red, White, Black and Finish/Checkered, as the run sheet's flag chip knows them. Any other name says nothing (and ends the flag before it).
- **Re-judged:** when an official flag arrives for a race, rows race control flagged (the ones telemetry or official timing set) are judged again for laps from 15 minutes before it, so a lap filled from the FT200 becomes the official one. A pace lap and a flag the crew changed stay as they are.
- **Only the bridge's flags count.** The run sheet's chip (the browser's Race Monitor feed) is not stored anywhere.
- **Flag station (local) flags** from the FT200 never make a caution lap (they'd mark nearly every lap). They show in the banner while a caution and in Flags & incidents, marked "flag station".

