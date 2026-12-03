# Changelog

Version numbers follow [semantic versioning](https://semver.org): 0.x while things are still moving. The number shown in the footer comes from the `VERSION` file.

## Unreleased

- **Race control messages on the run sheet**, read from the series' public Google Sheet (WRL keeps one, one tab per race day). Paste the sheet's link on the series; each event day uses the tab named for its weekday, year and track (e.g. "WGI SATURDAY 2026"), or the one picked on the event (Edit event → Race control tab per day; "Automatic" shows what it picked). The run sheet shows a strip for our cars (penalties in red, warning count, the latest call) under the header, and the day's log newest first, filterable to our cars or to warnings and penalties, with new messages highlighted. Read every 20 s and shared by every screen. Migration 026.
- **Reordering jobs on a phone or tablet** needs a tap on **Reorder** first (it becomes **Done**): until then the drag handles are hidden, so scrolling the list with a finger can't move a job. With a mouse the handles show as before.

## 0.6.0 — 2026-12-02

Wheels, and sets that match how parts really travel.

- **Sets list filters** (Garage → Sets): by part type and by in use / retired / all, like the Parts list. A **Paired with** column shows the wheel set a tire set is mounted on (and the reverse), and members are listed FL, FR, RL, RR.
- **Wheels** are their own kind of part (part type kind "Wheel"; every team gets a Wheel type to start from). Add them like tires, singly or as sets from a pattern.
- **Tires mount on wheels:** on a tire set, "Mount on wheel set" pairs it with a wheel set corner by corner (the FL tire on the FL wheel); a single tire or wheel can be mounted or moved from its own page. Mounting is kept as a history with dates, and moving a tire to another wheel ends its old pairing at the same moment.
- **Mounted tires and wheels go on and off the car together:** installing either one installs the other at the same corner; removing one removes the other. Mounting tires that are already on a car puts their wheels on with them.
- **Wheel mileage** follows its tire: sessions while installed, and in run-sheet sessions the laps of whichever tire was mounted on it (so tire changes at a stop move the laps to the right wheels). Wheels have no wear readings.
- **Brake pads and discs come in axle sets:** a pad or disc set is for the front axle (FL, FR) or the rear (RL, RR). The set form asks for the axle and refuses a pad or disc set without one; "Add parts as a set" makes two parts per set; a set only takes parts in its axle's slots; the install form labels sets with their axle. Existing brake sets take the axle of their parts; one holding both front and rear parts is flagged to be split.
- **Odometer is the truth for distance.** Each car logs odometer readings (car page → Odometer; run sheet fuel plan → Odometer start / end; a session's Odometer start / end; the checklist's "Odometer on dash"). A part's distance is the odometer when it came off (or now) minus when it went on, so test drives, dyno runs, the paddock and car shows count toward its life. Between readings the distance is shared out over the sessions run (by time when there were none); after the last reading sessions add an estimate until the next one. A car with no readings counts exactly as before. Tires and wheels in run-sheet sessions still get their own laps (scaled the same way). A reading lower than an earlier one, or higher than a later one, is flagged.
- **Odometer unit per car** (km or miles; blank = the team's distance unit), for typing and showing that car's readings. The car page's top figure is now its odometer.
- **The car's unit everywhere for that car:** a car's starting distance and a session's distance override are typed in the car's odometer unit (labelled), and the car page, Fleet list, dashboard and Sessions tab show each car's distances in its unit. Before, a km car's starting distance was read as miles, so a km value came out 1.6× too high.
- **Uploads instead of links** for the team logo, series logos and rule books (PDF), track logos, track and paddock maps, layout maps, car photos and hotel photos, so they can't break when another site moves them. Files are checked by their contents (PNG, JPEG, GIF, WebP, SVG; PDF for rule books), kept on the server outside the web folder, and served at an unguessable /f/… link that needs no sign-in (the shared team doc and the pit clock show them). The same file uploaded twice is stored once; SVGs are served so any script in them can't run. A field still holding a link to another site keeps working and says to upload a copy. Uploads can be up to 20 MB (the limit `public/.user.ini` already sets).
- **Weather** from Open-Meteo (free, no key; 16 days ahead), by the track's position: tracks have latitude and longitude, looked up once from the city (in the track's time zone) when blank. Forecasts are cached 30 minutes and shared by every page; when Open-Meteo can't be reached the last one is used.
- **Run sheet forecast** between the title and the buttons: condition icon and text, chance of rain, temperature, wind (arrow, compass point, speed, gusts when strong) and rain spells during the session ("Rain 8:00 AM – 1:00 PM"). At green before the session, now during and after; refreshed every 10 minutes.
- **Team doc weather** fills itself: one row per event day with icon, forecast, high / low, chance of rain, wind and sunrise–sunset, above the written weather notes. Days beyond the forecast say when theirs appears.
- **Lap times on a phone's number pad**, which has no colon: dots or commas stand in for colons when there are two or more (1.35.500 or 1,35,500 = 1:35.500); a single one is still the decimal point (95.5 or 95,5 seconds). The last separator is always the decimal point, so a session length typed with dots needs one after the seconds (0.30.00.0) — or colons.
- **Dropped connections mid-session:** the device entering laps now carries on by itself when the connection comes back, however long it was gone. Before, after more than a minute offline the server freed the lock and refused that device's waiting laps until someone clicked Take control, even though nobody else had. A lapsed lock is still free for someone else to take, and if they do, the first device stops and keeps its unsent laps rather than sending them over the new editor's.
- **Sub-jobs:** a job can have sub-jobs (one level), added on its edit page below Details the same way as on the list (one per line). A job with sub-jobs ticks itself when they're all done and unticks when one isn't; ticking it ticks them all. Progress counts the work items (jobs without sub-jobs, and sub-jobs), and My jobs shows the job a sub-job belongs to. A job can be moved under another one (or back to the top) with "Under". Lists typed with "-" lines under a heading get a "Make "-" lines sub-jobs" button. Templates copy with their sub-jobs.
- **Run sheet fuel plan:** Dash level start sits in Before with Installed and Odometer start; Dash level end sits in After with Odometer end, so the start and end readings face each other.
- Fixed: a run sheet's session form saved its odometer end reading one second after the start, while the fuel plan saved it at the planned finish, so the reading moved depending on where it was last saved. Both now use the same times.
- **Save a job list as a template** (on any list: Save as template): the same jobs and sub-jobs, all to do, not tied to an event or car; the name is suggested without the list's " — event · car" part. The list itself stays as it is.
- **Drag to reorder jobs** by the ⠿ handle, with a mouse or a finger (or the arrow keys on a focused handle). Jobs move within their own level: top-level jobs among themselves, sub-jobs within their job. The Order number field is gone from the job form.
- Migrations 021_wheels to 025 (021_telemetry_flags from 0.5.0 is separate: they run by name, so both apply): run "Apply updates" after deploying.

## 0.5.0 — 2026-12-01

Race-control flags from a Flagtronics FT200 flag receiver, through telemetry.

- **Lap flags filled from race control:** laps telemetry fills get G, Y, GY or YG from the full-track flags over the lap (full course yellow, code 35, red and black count as caution), so the forecast's caution burn and average green lap use what race control actually showed. Marked ⚑. Pace laps the crew marked stay pace; the crew changing a flag telemetry set is final.
- **Flag banner** pinned to the top of the run sheet while a caution, red, black or checkered flag, or a flag for our car (black, meatball, pit-in, emergency), is out, with how long it has been out. Each looks like its flag; green shows for 30 s when a caution ends; receiver warnings (no signal, pit-lane or code 35 speeding, low battery) show smaller. Greys out when telemetry goes quiet.
- **Flags & incidents** log under Stops: when each came out, how long it lasted and which laps it covered, with totals per kind of caution.
- **`POST /api/telemetry`** takes `flag` items from podium-tap (the start of each flag period).
- Migration 021: run "Apply updates" after deploying.

## 0.4.0 — 2026-11-30

Live telemetry from the car, through Podium.

- **Telemetry keys** (Settings → Telemetry): keys for podium-tap, the program on the pit laptop that follows the car's Podium stream. Shown once after creating (a refresh doesn't make another), revocable, with last-used time.
- **Car → Podium device** (the logger's streaming key, or Podium's device id), an optional **fuel used channel** (L or gal) for Dash used, and the **refuel count** and **fuel count trusted** channels (blank = podium-tap's `calc_fuel_refuels` / `calc_fuel_trusted`), with the logger's channel names suggested. podium-tap's `calc_fuel_used_l` (injector fuel since the last refuel) is the one to use on the 979.
- **`POST /api/telemetry`** stores podium-tap's batches: one record per lap with average / min / max of every channel, and about one sample per second. Re-sent batches change nothing.
- **Fill from telemetry** on a run sheet (any mode; needs control of the lap log): each lap the car completes fills the next lap row, or adds it: the logger's lap time (it replaces a typed stopwatch time), Dash used at the line, and when the car crossed the line (so the lap clock is exact). Rows telemetry adds take the flag of the row before. Only sheets whose event dates cover the lap are filled. Each fill keeps the car's track session (mileage) current.
- **Refuels:** a lap where podium-tap's refuel count went up is ticked as the pit stop (Fuel added blank, full tank off) with Dash used from before the fill and the note "refuel detected". If the crew ticked the row before it (pit box past the timing line), whether before or after the telemetry lap arrived, the stop moves to their row with the reading before the fill, and the refuel lap keeps the reading after it. The crew's own tick or untick on telemetry's stop is final.
- **Fuel count trusted:** Dash used is filled only for laps where podium-tap's `calc_fuel_trusted` stayed 1 (no outage, restart or fresh laptop since a refuel it saw); the telemetry line says when it's waiting for the next refuel.
- **Two laptops:** fuel follows the first podium-tap install seen on a Podium session; another one fills lap times only, and the telemetry line says so. If the other laptop's copy of a lap arrives first, the fuel laptop's copy replaces it and brings the fuel.
- **Crew stops are kept:** a refuel lap the crew already ticked stays their stop; a save from a sheet that hadn't caught up with telemetry doesn't untick its stop; a refuel during missed laps is noted on the arriving lap rather than ticked on a guess.
- **Missed laps** get blank rows to type into, before the lap that arrived. **"Add lap" completes waiting rows** in order ("Fill in missed lap", "Complete lap (1:41.110 from telemetry)") instead of adding a second row for the same lap; an older sheet that adds the lap anyway is merged on the server.
- **Logger data, live:** with no CSV import, the Logger data page offers every telemetry channel's lap average, "min" and "max" as lap table columns. Values are read from the stored telemetry laps, and open sheets get only the chosen columns and only new laps. A CSV import takes precedence; **Delete the import** switches back to live.
- A status line under the control bar: the car, its last lap, how fresh the data is (orange after a minute), and whether the log is filling. Hidden for a car with no Podium device while fill is off. Lap times from telemetry are underlined with dots.
- Saving a lap, the tires, a run or the fuel plan no longer hides a change that landed in between (a telemetry lap): the sheet re-reads when the revision moved by more than its own save.
- Migration 020: run "Apply updates" after deploying.

## 0.3.0 — 2026-11-29

The strategy sheet now forecasts the rest of the race.

- **Race progress bar** at the top: laps run against the projected finish lap, stops already made, and an orange window for each stop still to make.
- **Stop windows** are worked both ways: the latest lap for each stop comes forward from now (before reaching reserve), the earliest comes back from the flag (the latest lap that still lets the remaining stops reach the end). The read-out shows "Next stop window" in place of "Window opens lap".
- **Whole race in the table:** laps run oldest first, new laps at the bottom, and the rest of the race filled in as a forecast (italics on grey) at the current burn rate and average green lap, with stops placed at the latest lap of each window. The lap entry form sits below the table.
- **Colour bands:** every read-out cell has a coloured 3px border; Fuel left and Laps to reserve (in the read-out and the table) go green, then yellow, then shade to red towards 0. Thresholds are in Plan settings (defaults 20 / 10 L and 10 / 5 laps).
- **Full tank** tick on pit stops (on by default): the car leaves with the plan's usable capacity and the litres added are kept for information (marked F) and for the measured L/lap, like typing the full-tank value into the old sheet's "Fuel in car" column. Untick it for a short fill: fuel in car if typed, else remaining + added. Migration 010: run "Apply updates" after deploying.
- Progress bar shows each window's earliest lap to its left and latest lap to its right.
- Progress bar on long races: odd stops in a top lane and even stops in a bottom lane so overlapping windows and their lap numbers stay readable; the next stop's window is highlighted; the summary line lists the next three windows. On phones only the next window is numbered.
- **Projected finish lap counts pit time:** each stop still to make costs pit lane time plus the longer of the minimum stop time and a full fill, so long races no longer over-project laps (and stops). The forecast now ends at the flag.
- **Stops left** (table column and read-out) now uses the same sum as the progress bar's windows (burn rate, finish net of pit time) instead of the spreadsheet's plan-rate formula, so the three always agree.
- **Stats** under the sheet: per driver and overall laps, best lap, average green lap, and measured L/lap (full-to-full stops and dash readings only, credited to whoever drove each lap).
- **Checklists** (Jobs → Checklists, or Checklists on a run sheet): templates written as text, seeded with the GMG IMPC 718RS between-session work list and the Porsche pre-running checklist. Start one for a run sheet (the session the car is being readied for): OK / NOT OK / N/A per item, numbers (pad thickness FA 1–RA 4, KM, litres), text, choices (Save / Discard) and a comment. Every save records the signed-in user and time and goes in the change log; several people can work one list at once. Linked items fill the run sheets: pump-out → the previous session's fuel plan, fuel in → the next session's installed fuel, tires and pressures → its starting tires and actual start pressures. NOT OK items become jobs on the event's "checklist issues" list.
- **Plan the weekend** (event → Run sheets): one row per session (name, mode, day, start, pre-grid close, length, tire set) makes all the run sheets, copying the car's settings from the event's latest sheet, and adds them to the schedule. Run sheets show the pre-grid close time.
- **Series rules**: minimum weights, camber limits, ride height minimums, tire pressure minimums and tire allocation notes. Run sheets use the series tire minimums unless they set their own and show the tire notes; setups list values outside the camber and ride height limits.
- **Logger data** (run sheet → Logger data): import a per-lap CSV export (WinDarab, MoTeC, AiM), pick the session in a multi-session file, and show up to 12 channels as lap table columns. A fuel-per-lap channel's average shows in the fuel plan.
- **Setups**: a kind (setup, tech check, setdown, baseline) and "measured with" conditions (default from the sheet template), shown on the setup, its history and the print.
- **Crew per car** at an event: engineer, data engineer, #1 mechanic, shown on run sheets, checklists and setup prints.
- Migration 015.
- **Pit clock** (event → Pit clock, or Logistics → Schedule): a full-screen page for the pit box TV with the time of day in track time, the team logo (Settings → team logo) and two countdowns, each to the next item in its column: Sessions (each session's start, then its end) and Deadlines (grid closed, tugger transit…). The columns come from the event schedule: each schedule item has a "Pit clock" setting (Sessions / Deadlines / not shown). Series schedule items start on Sessions, the team's own items start hidden, and the weekend planner adds a "grid closed" deadline for each session with a pre-grid time (migration 018 makes them for existing run sheets). Any number of screens can show it: each counts on the server's clock, not the TV's, and checks the schedule every 30 s, so schedule edits reach every screen by themselves. "Make a link for screens without an account" gives an unlisted link for a TV that isn't signed in. Several cars on the same session share one countdown ("#979 R1 / #980 R1"). The last 5 minutes show in yellow, the last minute in red.
- **Pit clock, series beside team:** the clock shows the series schedule on one side and the team's own items (Internal ticked: grid closed, tugger transit, lunch) on the other, each split per car only when the cars' schedules differ, and the labels drop "Time to".
- **Pit clock per car** (replaces the Sessions / Deadlines columns above): one car gets one countdown to its next item, whatever it is (grid closed, session start, session end, lunch). With several cars, those on the same schedule share one countdown and cars on different schedules (classes running at different times) get one each, labelled with the car number. Only upcoming items are compared, so a session one car runs alone splits the clock only until it's over. Schedule items now have a Car (blank = all cars) and a "Pit clock" tick in place of the column choice; the weekend planner fills in both. Migration 019 ties existing "#979 …" items to their car.
- **Sessions tab fills itself:** a run sheet with laps is the car's track session for it. Every lap save updates the session's laps (and its name, mode and start when the run sheet's settings change), so car and part mileage is up to date without logging it twice. The "Log as session" button is gone; opening the Sessions tab catches up run sheets from before.
- **Intended laps** left blank means the most laps the session allows (length ÷ regular lap, rounded up); the fuel plan shows it as "Required for 14 laps (session max)".
- **Practice run panel** in three columns: start conditions and setup changes; one end-of-run table with, per corner, hot pressure and bled-to (the same fields as Tire pressures), tire in / mid / out and brake disc / caliper temperatures; driver and engineer comments. Saving it updates the tire set's pressure history too.
- **Car history** (the car's Events list): best lap of each event, the fuel per lap from its final session, and that as fuel per distance (e.g. L/mi). A new event's first run sheet starts its fuel per green lap from the car's latest fuel per distance × the new track's length. Run sheets keep their best lap and measured fuel per lap (migration 017).
- Fixed: readings typed into a run with no readings yet (run panel or Tire pressures) could be dropped on save, because an empty record came back from the server as a list instead of an object.
- Fixed: the Stats table no longer makes the run sheet scroll sideways on phones.
- **Plan the weekend** starts with one row and adds a blank row as each session is named (or with "+ Add session"); × removes a row. The mode is guessed from the name (Q… → qualifying, R1 / Race → race) until picked by hand, and a new row starts on the day above it.
- **Pad wear from the checklist:** "Record pad thickness" now writes a wear reading for each corner's pads in the garage. The 8 fields read across each axle left to right (FA 1 LF outer, FA 2 LF inner, FA 3 RF inner, FA 4 RF outer; RA the same at the rear); the inner pad goes under Inside and the outer under Outside, against the previous session. Saving the item again updates the same readings. The garage wear form takes inner and outer for pads too, the part page charts both and flags more than 1 mm of taper. Migration 016 (adds the link to existing lists).
- **Fuel plan** on every run sheet, for sessions without fuel stops (sprint races, practice, qualifying; in race mode it's the start fill), from the run sheet workbook's Fuel tab: est. max laps = session ÷ regular lap; max required and required for the intended laps = L/lap × laps + reserve + transit/warm-up, in fuel and by weight at the event's fuel density, red if more than the tank holds. After the session: pumped out (by volume or weight) gives pump used and pump L/lap; dash level start/end gives dash L/lap; each compared with the estimate. The next run sheet for the same car offers the measured L/lap as its estimate. Settings: transit + warm-up fuel, intended laps. Migration 014.
- **Tire pressures (the baseline method from the team's tire workbooks)** on every run sheet: baseline cold pressures defined at a baseline tire temperature and base track temperature (Settings); corrected start = baseline + 0.06 psi per °F of tire temperature − 1 psi per 20 °F of track temperature; actual start and hot targets; at each stop and the end of the session, hot, bled-to, Δ and average temperature; results: hot with bleeds added back, growth, total bleed and the **suggested new baseline** = baseline + (target − hot) × baseline / hot. The next run sheet for the same car offers that suggestion as its baseline. Legal minimums (cold front / rear, hot) in Settings show red. A corner whose tire is changed at a stop starts over from the next run. Replaces the earlier "target − last gain" suggestion.
- Tire set pressure history (Garage → set) now lists each session's baseline → hot and suggested next baseline.
- Pressures show to 0.01 psi (0.001 bar, 0.1 kPa).
- Migration 013: run "Apply updates" after deploying.
- **Practice runs:** a pit stop ends a run, so runs come from the stops with nothing extra to enter. Laps are grouped under a header per run (driver, tires, best, average, fuel used; click to collapse). Details opens the run's record: start (cold pressures and hot targets, weather, setup changes before the run) and end (hot pressures with inside/middle/outside temps, brake disc and caliper temps, driver and engineer comments). Anyone who can edit run sheets or the garage can fill it in without taking control of the lap log.
- **Cold pressure suggestion:** hot target minus the gain from the latest earlier run on the sheet, or the tire's average gain from past run sheets.
- **Tire set pressure history** (Garage → set): every practice run on the set's tires with cold → hot pressures, gain, air/track temp and the driver's comment.
- **Lap clock:** a thin line under the progress bar with a dot showing where the car should be on the current lap; orange and "overdue" once it's due. Expected lap = last three laps under the current flag, weighted 3-2-1 toward the newest (else average green, else target). Starts from the green flag time plus lap times when those agree with when the lap was typed, otherwise from when it was typed; all screens use the server's clock.
- **Include tick** on every lap: untick to leave a lap out of best and average lap times and stats (it still counts for fuel and time).
- **Bulk add parts from a pattern** (Garage → Add parts): e.g. 18-R08-{S}{P} in sets named 18-R08-S{S}; {N}/{NN} running numbers, {S} set, {P} position number, {POS} position.
- Migration 012: run "Apply updates" after deploying.
- **Run sheet modes** (Settings → Mode, or chosen when creating one): *Practice / testing* logs laps and fuel burn without the race strategy; pit stops record setup changes (one per line) and tire pressures and temperatures (inside / middle / outside) per corner, listed under Stops. *Qualifying* puts the best lap first and biggest, with fuel left, laps of fuel and session time left, and Δ to best per lap. *Race* is the full strategy sheet. Existing sheets are race.
- **Tires on run sheets** (every mode): choose the starting set in the Tires panel (any corner can be changed to any tire), and change tires at a pit stop (a whole set, or single tires, e.g. a failed tire). Tires fitted at a stop count from the next lap. The Tires column shows the set each lap ran on (* = a tire from outside the set). Once logged as a session, those laps count toward each tire's mileage in Garage.
- Team settings: tire pressure (psi / kPa / bar) and temperature (°F / °C) units.
- Migration 011: run "Apply updates" after deploying.
- **Strategy is now Run Sheets** in the menu, event tabs and page titles (links under /strategy still work).
- Progress bar: windows share one lane and only split into two offset lanes when neighbours would touch; a thin line marks every hour of the race clock.
- Stats: total drive time per driver (race laps, pace laps not counted).
- The page draws each part separately, so one part failing can't hide the lap entry form; a message says what failed.
- Used dash cells have a tooltip with the average L/lap since the fill.
- Lap table headers and values are centred (notes stay left-aligned).
- **Dash readings are fact:** a "Dash used" value replaces the estimated fuel used for the stint, so fuel left, laps to reserve, stops, windows and the forecast all follow it. On a pit lap it sets the fuel before the fill.
- "Used stint" is split into **Used est** (what the per-lap rates say) and **Used dash** (the reading, orange when 1 L or more off the estimate). The "Dash laps" column is gone; Laps to res. now covers it.
- Fuel left / Laps to reserve colours are darker (deep green and red with white text, yellow with dark text) so the numbers stay readable.
- Read-out "Lap / ~N" uses the live projection once laps are in, so it matches the bar.
- Migration 009 adds the threshold columns: run "Apply updates" after deploying.

## 0.2.1 — 2026-11-29

- **Strategy** is in the main menu: every race engineering sheet by event, with "New plan" per event.
- **Logins:** a person's page has "Create login" (role and email, temporary password shown once); a Settings link sits in the top bar for owners and admins.
- Removed the "Enter tread" button from the dashboard.

## 0.2.0 — 2026-11-28

Fuel jugs, and the strategy sheet lined up with the real race engineering workbooks.

- **Fueling per event:** fuel rig or fuel jugs (Edit event), with a fuel density per event (team default 6.05 lb/gal).
- **Fuel jug register** (Garage → Fuel jugs): number, serial, size and dry weight for each jug.
- **Jug weights** per stop (strategy page): before/after weights, fuel in each jug and fuel used, totals, flags for a missing after weight or an after heavier than before, "Unused" button, values kept on the device until saved. Stop N feeds the Nth pit lap automatically. Crew with garage access can weigh without taking control of the lap log.
- **Jugs to full, jugs to end, jugs to finish** on jug events; fuel per jug from the plan, else measured at the latest stop, else 22 L.
- **Measured L/lap** from the fuel that went in at a stop, and a "!" when more went in than the estimate said would fit.
- **Per-driver fuel rates** (green / yellow / fuel save) and a **Fuel save** toggle on laps (key f), replacing the sheet's "LanceY" / "LanceFS" rows.
- Strategy formulas now follow the latest sheet: fuel-in-car readings set that row's fuel, laps to go includes the lap in progress (+1), max laps, fuel to end includes one more lap, stint time resets at every stop. See docs/strategy-formulas.md for each column, including the spreadsheet bugs not copied.
- Fix: routes with camelCase parameters (removing a loyalty number, taking a part out of a set) never matched.

## 0.1.0 — 2026-11-28

First build.

- **Core:** front controller, router, team-scoped data access with an automatic change log, database-backed sessions, CSRF protection, setup wizard, roles, members and temporary passwords.
- **Events:** cars entered, roster with quick add, track sessions with derived distance, open-items list.
- **Garage:** part types, serialized parts, bulk add, sets, install/swap by corner, mileage and heat cycles from sessions, tread readings (inside/center/outside), wear chart and rate, end-of-life and wear flags.
- **Logistics:** links, travel, lodging and rooms, schedule by day, meals, reusable doc text with per-event overrides, team doc with print to PDF and an unlisted share link.
- **Strategy:** fuel and stint plan, live lap log with one editor and many viewers, offline outbox, pit window and fuel-to-finish, log the race as a session, CSV export.
- **Setups:** plain-text sheet templates, setups by corner and axle, immutable versions with change deltas, compare any two versions, print, sessions linked to the setup they ran.
- **Jobs:** job lists per event or car, reusable templates, one-tap check-off, assignees and due dates, my jobs.
- **People:** contact details and preferences; allergies and travel/loyalty numbers encrypted and permission-gated.
- **Import:** CSV import for tracks, crew and cars matching the existing spreadsheets.
