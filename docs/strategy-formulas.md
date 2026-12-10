# Strategy formulas

How the race engineering spreadsheet maps to `public/js/strategy-engine.js`, checked against the real workbooks:

- **Latest:** `BHA_BFR_Race_Engineering_Sheet.xlsx`, sheet *2026 IMPC IMS* (per-driver fuel table, no jugs)
- **Jug era:** `BFR_WRL_Race_Engineering_2023.xlsx`, sheets *IMPC VIR* and *Fuel Jug Weights*

Each row is marked **Same** (identical formula), **Fixed** (the sheet has a bug, the app does the intended thing) or **Changed** (deliberately different, with the reason). `tests/strategy-engine.test.js` replays IMS rows 6–9 and the jug sheet's weights to keep this honest.

Units inside the engine are litres, milliseconds and km. Pages convert to the team's units.

## Plan inputs (the white cells at the top)

| Sheet | App | |
|---|---|---|
| I1 Usable Capacity L | `tank_capacity_l` | Same |
| I2 Reserve L | `reserve_l` | Same |
| I3 Expected L/lap | `fuel_per_lap_l` (green) | Same |
| K1 Target Lap | `target_lap_ms` | Same |
| F2 Race Length | `race_length_ms` | Same |
| F1 Track Length | `track_length_km` (defaults from the layout) | Same |
| M1 BOP Fuel Time | `full_fill_seconds` | Same |
| M4 Refuel l:s (typed 1.53) | capacity ÷ BOP fuel time = 1.529 | Changed: worked out, so it can't drift from the BOP time |
| B3 Req Stops, D3 Stop time, D4 MinDrvTm, B4 Stint | `required_stops`, `min_stop_ms`, `min_drive_ms`, `stint_rule_text` + `max_stint_ms` | Same |
| Driver table A191:C201 (Lance 1.95, LanceY 1.6, LanceFS 1.8…) | Strategy page → **Driver fuel rates**: green, yellow, fuel save per driver (stored on the driver's roster entry, shared by every plan at the event) | Changed: the "Y" and "FS" rows become the lap's flag and a **Fuel save** toggle instead of separate driver names |
| Blank driver → I3 | Driver without rates → the plan's rates | Same |

## Per-lap columns (2026 IMS layout)

| Col | Sheet | App | |
|---|---|---|---|
| C | L Since Stop: 0 typed on the pit row, then +1 | `sinceStop`; the pit row is the row with **Pit stop** ticked | Same |
| F | Est Fuel Remain = M if typed, else F(prev) − driver L/lap | Same, with the lap's flag and fuel-save mode choosing which of the driver's rates | Same (rate choice Changed as above) |
| G | Est Fuel Used: running total, reset by typing 0 | Used stint: resets itself at every stop | Changed |
| H | Secs2Full = (I1 − F) ÷ M4 | Secs to full | Same |
| I | Fuel Laps 2go = (F − I2) ÷ driver L/lap | Laps to res. | Same (uses the driver's racing rate: green, or fuel save when on) |
| J | Dash FUsed (typed) | Dash used: typed, or filled from telemetry (see telemetry.md) | Same |
| K | Dash Laps 2go = (I1 − I2 − J) ÷ L/lap | Dash laps = (fuel at the last fill − dash used − reserve) ÷ L/lap | Changed: uses the fuel actually put in at the last stop, not a full tank |
| L | Est Time2Res = K × 100 ÷ 60 (minutes) | Time to res. = laps to reserve × average green lap | **Fixed**: the sheet assumes every lap takes exactly 100 s |
| M | Fuel In Car (typed; rows 136+: full tank if N is typed) | Fuel in car: fuel left at the end of that row, no burn (F = M) | Same |
| N | Fuel Added (typed) | Added: typed, or the weighed jug total for that stop | Same, plus jugs |
| O, P | SecondsPlugged, EstLAdded = M4 × O | Seconds plugged → litres | Same |
| Q | Avg Green Lap = AVERAGEIF(flag = "G") | Avg green, leaving out pit laps and out laps | Changed: in/out laps drag the average and every projection |
| R | Avg Lap = AVERAGE(E7:E…) | elapsed ÷ race laps | **Fixed**: E7 is the second pace row (0:00), so every average was too low and Lap2Go too high |
| S | Elapsed = Σ lap times | Elapsed | Same |
| T | MaxL2Go = time left ÷ avg green | Max laps | Same |
| U | Lap2Go = time left ÷ avg lap **+ 1** | Laps to go (+1 for the lap in progress when the clock runs out) | Same (U8 in the sheet points at E7 instead of E8, harmless) |
| V | Stops2Go = Lap2Go ÷ laps per tank | Stops left = whole stops still needed after the fuel aboard; tanks in brackets | Changed: the sheet's figure ignores the fuel already in the car |
| W | Green Est ET = race length − elapsed | Time left | Same |
| X | StintDriveTime: resets when Since Stop = 0 | Stint: resets at every pit stop | Same |
| Y | jugs2End = Lap2Go × I3 ÷ 22 | Jugs to end = laps to go × L/lap ÷ fuel per jug | Same, with the 22 L made a setting |
| AA | S2Full-EstRem | same number as Secs to full | Same |
| AB | EstS2Full-Dash = J × 0.66 | not shown | the 0.66 s/L is a fixed guess at 1 ÷ refuel rate |
| AC | FuelLiters2End = (T × I3 + I3) − F + I2 | Add now to finish | Same |
| AD | FuelS2End = AC ÷ M4 | Fill time (rig) / Jugs to finish (jugs) | Same |

## Plan numbers (grey cells at the top)

| Sheet | Formula | |
|---|---|---|
| K2 Est. Laps/Tank | (I1 − I2) ÷ I3 | Same |
| M2 Est Time/Tank | K2 × K1 | Same |
| K3 Est Tot G Laps | F2 ÷ K1 | Same |
| M3 Est TotFuel | I3 × K3 | Same |
| K4 Est Tot G Dist | K3 × F1 | Same |
| I4 Min # of stops | M3 ÷ I1 − 1 | Changed: the app subtracts the reserve and the starting fuel and rounds up to whole stops (shown with the fraction) |

## Fuel jugs

The 2023 *Fuel Jug Weights* sheet, replaced by **Jug weights** on the strategy page (events set to *Fuel jugs*):

| Sheet | App | |
|---|---|---|
| Jug #, Empty Jug, Jug Size | Parts → **Fuel jugs**: number, serial, size, dry weight | Same, kept once instead of per sheet |
| Before Gal = (Before − Empty) ÷ 6 | In jug = (before − dry weight) ÷ density | **Fixed**: the sheet uses 6.0 here but 6.05 below |
| Gal Used = (Before − After) ÷ 6.05 | Used = (before − after) ÷ density | **Fixed**: jug 1 divides by 6 instead of 6.05 |
| L Used = (Before − After) ÷ 1.598 | the same, in litres | Same (1.598 lb/L = 6.05 lb/gal) |
| Totals = SUM(C:J) | every jug | **Fixed**: jug 9 (column K) was left out of every total except Before |
| "All jugs need a before AND after" | A jug with no after weight is flagged and keeps the stop off the sheet until it's weighed; **Unused** copies before into after | Changed: a missing number can't silently count as an empty jug |
| "Copy the green number into Fuel Added at the last pit stop" | Automatic: stop 1 applies to the 1st pit lap, stop 2 to the 2nd… | Changed |
| VIR H Jugs2Full = fuel used since the stop ÷ 22 | Jugs to full = (capacity − fuel left) ÷ fuel per jug | Changed: same answer after a full fill, right after a partial one |
| 22 L per jug (constant) | Plan → *Fuel per jug*, else the average measured at the latest weighed stop, else 22 | Changed |
| — | **Measured L/lap**: litres put in at a stop ÷ laps since the last full fill | Added: what weighing the jugs was for |

When the weighed litres are more than the estimate said would fit, the sheet shows them as measured and marks the stop **!**: the car used more than its per-lap rate, and the measured L/lap shows by how much.

Density is a team setting (6.05 lb/gal) with a per-event override, since it depends on the fuel.

## Added by the app

| Read-out | Meaning |
|---|---|
| Pit by lap | current lap + whole laps to reserve: the latest lap to stop |
| Window opens lap | for the final stop, the first lap where the tank has room for all the fuel to finish |
| Min drive left | minimum drive time − current stint ("met" once done) |
| Dash L/lap | dash fuel used ÷ laps since the stop |

Stint colors: orange within 5 minutes of the minimum drive time, green once met, red past the maximum stint.

## Forecast and stop windows (0.3.0)

Not in the workbooks; added so the sheet shows the whole race.

- **Finish lap:** current lap + ceil((time left − stops still to make × stop cost) ÷ average green lap). Stop cost = pit lane time + the longer of the minimum stop time and a full fill. The stop count depends on the finish lap, so this is settled in a few passes.
- **Per tank:** (tank capacity − reserve) ÷ current burn rate, i.e. laps one fill covers before reserve.
- **Stops needed (S):** laps from now to the finish not covered by the fuel aboard (laps to reserve), divided by per tank, rounded up.
- **Stop k latest:** lap + floor(laps to reserve + (k − 1) × per tank), never before the current lap. Leave it later and we hit reserve. Stop 1's latest is "Pit by lap": once that lap is run, PIT IN reads BOX NOW.
- **Stop k earliest:** ceil(finish lap − (S − k + 1) × per tank), never before the next lap. Stop earlier and the remaining stops can't cover the distance to the flag.
- **Forecast rows:** one row per lap to the finish at the average green lap and the current burn rate (driver and fuel-save mode carried forward). A predicted stop is placed on each window's latest lap (a stop already due, on the next lap), filling to full, with pit lane time and the minimum stop time added to that lap. It shows as a planned stop ("stop?", dashed), not as a pit lap.
- **Full tank (pit stops):** ticked, fuel after the stop = usable capacity from the plan; litres added (typed or from jug weights) are information only, but still give the measured L/lap. Unticked, the old order applies: fuel in car if typed, else remaining + litres added (typed, jugs, or seconds plugged × fill rate), else assumed full (?). This is the old sheet's "Fuel in car" column, typed as the full value or as remaining + added. Forecast stops are full fills.
- **Dash readings:** "Dash used" is litres used since the last fill. When entered, fuel left = fuel at the last fill − dash, and used this stint = dash; later laps subtract the per-lap rate from there. A "fuel in car" reading on the same (non-pit) lap wins. On a pit lap the dash is read on the in-lap, so it sets the fuel before the stop. Used est keeps showing the rate estimate so the two can be compared. With telemetry fill on and a fuel used channel mapped on the car, Dash used arrives by itself each lap (the channel's value at the line; on a lap with a refuel, its highest value, i.e. before the fill).
- **Colour bands:** green above the warn value, yellow down to the danger value, then a straight blend from yellow to red at 0. Defaults: fuel 20 / 10 L, laps to reserve 10 / 5. Set per plan in Plan settings.
- **Stops left (table and read-out):** ceil of the full tanks still needed, the same sum as the windows: ((finish lap − lap) − laps to reserve) ÷ laps per tank, at the current burn rate. This replaces the sheet's FuelLiters2End-based count (plan rate, max laps + 1, no pit time), which could show one stop more than the bar.

## Time until the next stop

Not in the workbooks. Uses the stop window above; one function, `stopTime` in `strategy-engine.js`.

- **Laps ahead:** earliest and latest lap of stop 1, as the read-out's "Next stop window" shows them. A stop on lap L happens at the end of lap L. The big figure is the time to the latest lap ("Pit by"); the time to the earliest lap is the small "window opens in" line, dropped once the window is open.
- **Time:** (lap time − time already run on the lap in progress, never below 0) + the laps after it, each at its lap time. The clock time is now + that.
- **Green lap time:** median of the last 5 green laps of the current stint (not in-laps, out-laps, pace laps or excluded laps; at least 3), else the sheet's average green lap, else the plan's target lap.
- **Caution:** live flag (Race Monitor, not stale) is a caution in the flag table (`config/flags.json`: yellow / FCY / caution / full course / debris, Code 35 or purple, Code 60, red); with no fresh live flag, the latest lap is a caution lap: Y, GY, YG or R (a black flag lap is not). A live green flag wins over a yellow latest lap, so the estimate returns to green pace as soon as the caution ends.
  - Lap time under caution: median of the sheet's last 5 Y laps (at least 2), else green lap time × the plan's caution lap factor (default 1.4).
  - Fuel per caution lap: median burn of those Y laps when the plan (or a driver) has a yellow rate; without enough Y laps, the plan's yellow rate if it has one, else green burn × the caution fuel factor (default 0.5).
  - Duration: the caution is assumed to last the plan's caution laps (default 3) more laps from now, then green. If it has already run longer (consecutive caution laps, Y, GY, YG or R, at the end of the sheet, plus one for the lap in progress when the live flag says caution), 1 more lap. Those laps take caution lap time and fuel, the rest green.
  - Latest lap = current lap + the laps the fuel above reserve covers (caution laps at the caution burn, then green laps at the green burn); earliest lap is the window's, never after the latest.
- **Status:** "Stop now" when the latest lap is the next one; "Pit by" with no "opens in" line when the earliest is; "No stop needed" when, at green pace, the latest stop time is at or after the time left (Race Monitor's time to go when live, else the sheet's). A caution assumption never produces "No stop needed".

## Stats (0.3.0)

- **Laps:** race laps per driver (pace laps not counted).
- **Best lap / Avg green:** avg green uses the same rule as the sheet: green flag, not an in-lap or out-lap.
- **L/lap:** measurements only. Per stint, the most complete measurement wins: litres put back in at a full-to-full stop (covers the whole stint), else the latest dash reading (covers the laps up to it). That litres-per-lap is credited to whoever drove each covered lap, pace laps included since they burn fuel. Overall = all measured litres ÷ all measured laps.

## Tire pressures: the baseline method (0.3.0)

From the team's tire workbooks (2024 GMG PSCNA Tire Data, 32 Kyle COTA Runsheet V7, Tires sheet). Constants are psi and °F; RaceWorks stores kPa and °C and converts.

| Name | Formula |
|---|---|
| Corrected start | baseline + (tire temp − baseline tire temp) × 0.06 − (track temp − base track temp) / 20 |
| Δ at a stop | bled to − hot |
| Hot equivalent | last hot reading + (hot − bled to) at every stop before it |
| Total growth | hot equivalent − baseline. The workbook's sum(hots) − sum(bled-to, stops 1–4) − baseline, which is the same thing when every stop has a hot reading; it ignores a bleed after the last reading (end of session) |
| Total bleed | sum of (hot − bled to) at every stop, end of session included |
| Suggested new baseline | ((target − growth) − baseline) × baseline / (baseline + growth) + baseline, i.e. baseline + (target − hot equivalent) × baseline / hot equivalent ("adjust baselines by the ratio of base:hot instead of 1:1") |

Checked against the workbook: R02 UMC T1 (FL baseline 18.18, hot 25.37, target 26) gives 18.6315, the baseline T2 starts from. The next run sheet for the same car offers the previous sheet's suggestion as its baseline. A corner whose tire is changed at a stop starts over from the run after it. Legal minimums: actual start under the cold minimum (front / rear), any hot under the hot minimum, or a suggestion under the cold minimum show red.

Where it's stored: start values on run 1's record (start.baseline, start.cold = actual start, start.target, start.weather.tire_c / track_c); each stop on that run's end (end.hot.{pos}.kpa, end.bled, end.hot.{pos}.avg_c, end.weather). The results are saved on the plan (tire_summary) for the next sheet and the tire set page.

## Fuel plan: sessions without fuel stops (0.3.0)

From the run sheet workbook's Fuel tab (and Data tab: regular lap, desired reserve, fuel kg/L). Engine `fuelPlan`.

| Name | Formula |
|---|---|
| Est. max laps | session length ÷ regular lap (plan target lap) |
| Max required | est. L/lap × est. max laps + desired reserve + transit/warm-up |
| Required | est. L/lap × intended laps + desired reserve + transit/warm-up |
| Intended laps, blank | the session maximum, rounded up (session ÷ regular lap → 13.5 becomes 14): the lap under way when time runs out is still run, and rounding up errs toward carrying fuel |
| Fuel per distance (car history) | final session's measured L/lap ÷ that run sheet's track length; a new event's first run sheet starts its fuel per green lap from the car's latest figure × the new track's length |
| By weight | litres × fuel density (event, else team) |
| Pump used | installed (fuel in car at start) − pumped out |
| Pump L/lap | pump used ÷ laps run (pace laps not counted) |
| Dash used / L/lap | dash level at start − at end; ÷ laps run |

"Max required" and "Required" turn red above the tank capacity. The next run sheet for the same car offers the previous session's measured L/lap (pumped out, else dash) as its estimate. As in the workbook, the per-lap figures include the transit fuel spread over the laps.

