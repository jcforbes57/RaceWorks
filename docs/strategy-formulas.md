# Strategy formulas

How each column of the IMS strategy spreadsheet maps to `public/js/strategy-engine.js`, and where the app deliberately does something different. I reverse-engineered the sheet from a screenshot, so **please check the rows marked "verify" against your real formulas.** If yours differ for a reason, the engine is one small file to adjust, and `tests/strategy-engine.test.js` is where to pin the expected numbers.

Units inside the engine: litres, milliseconds, km. Pages convert to your team's units.

## Plan inputs (the white cells at the top)

| Sheet | Plan field |
|---|---|
| Race Length | `race_length_ms` |
| Track Length | `track_length_km` (defaults from the event's layout) |
| Usable Capacity L | `tank_capacity_l` |
| Reserve L | `reserve_l` |
| Expected L/lap | `fuel_per_lap_l` (green) |
| (pace/yellow rates) | `fuel_per_lap_pace_l`, `fuel_per_lap_caution_l`; blank = fall back pace → caution → green |
| Target Lap Mins | `target_lap_ms` |
| BOP Fuel Time | `full_fill_seconds` |
| Req Stops | `required_stops` |
| Stop time | `min_stop_ms` |
| Pit In / Pit Out Time | `pit_lane_ms` (one number for the time loss) |
| MinDrvTm | `min_drive_ms` |
| Stint (mins) "40-60" | `stint_rule_text` (note) and `max_stint_ms` |
| Fuel In Car (first row) | `start_fuel_l`, or a fuel reading typed on any lap |

## Plan numbers (grey cells at the top)

| Sheet | Engine | Formula | Check |
|---|---|---|---|
| Est. Laps/Tank 39.7 | `lapsPerTank` | (capacity − reserve) ÷ green L/lap | matches |
| Est Time/Tank 1:03:15.6 | `timePerTankMs` | laps per tank × target lap | matches |
| Est Tot G Laps 75.4 | `totalLaps` | race length ÷ target lap | matches |
| Est TotFuel 147.0 | `totalFuel` | total laps × green L/lap | matches |
| Est Tot G Dist 295.9 | `totalKm` | total laps × track length | matches |
| Refuel l/s 1.530 | `refuelRate` | capacity ÷ BOP fuel time | matches (1.5288 shown rounded) |
| Min # of stops 0.8 | `extraTanks`, `fuelStops` | (total fuel − usable fuel at start) ÷ usable tank → round up | **differs**: the sheet appears to use total ÷ capacity − 1 (0.85); the app subtracts the reserve from both sides (0.90) and shows whole stops (1) |

## Per-lap columns

| Sheet column | App column | Formula | Check |
|---|---|---|---|
| Lap / Pace | Lap | race laps numbered 1, 2, 3; pace laps P1, P2 | |
| Driver | Driver | | |
| Since Stop | Since stop | laps since the last pit row; the pit row shows PIT (sheet: 0) | |
| G/Y/GY/YG | Flag | P, G, Y, GY, YG; GY/YG burn the average of green and yellow | verify |
| Lap Time | Lap time | | |
| Est Fuel Remain | Fuel left | previous − this lap's burn (by flag); a fuel reading resets it | **verify**: the sheet's first pace row appears to burn ~0 |
| Est Fuel Used | Used stint | fuel burned since the last stop | |
| Secs2Full | Secs to full | (capacity − fuel left) ÷ refuel rate | matches |
| Fuel Laps 2go | Laps to res. | (fuel left − reserve) ÷ green L/lap | matches |
| Dash FUsed | (input) Dash used | typed from the dash | |
| Dash Laps 2go | Dash laps | (fuel at stint start − dash used − reserve) ÷ green L/lap | sheet uses capacity instead of fuel at stint start: same after a full fill |
| Est Time2Res | Time to res. | laps to reserve × average green lap | **verify**: sheet seems to use ~100 s/lap |
| Fuel In Car | (input on pit row) | fuel after the stop | |
| Fuel Added / SecondsPlugged / EstLAdded | (inputs on pit row) | if no fuel-in-car reading: added litres, else seconds × refuel rate, else assume full | |
| Avg Green Lap | Avg green | running average of green laps, **excluding pit laps and out laps** | **differs**: the sheet includes every green lap |
| Avg Lap | (not shown; used for laps left) | elapsed ÷ race laps | **differs**: the sheet divides by lap + 1 (counts a pace row) |
| Elapsed Time | Elapsed | sum of race lap times; pace laps excluded | |
| Green Est ET | Time left | race length − elapsed | matches |
| MaxL2Go | (read-out "Laps left" uses avg lap) | time left ÷ avg green lap | matches |
| Lap2Go | Laps left | time left ÷ avg lap | **differs**: the sheet adds 1 |
| Stops2Go | Stops left (tanks) | (fuel to finish − (fuel left − reserve)) ÷ usable tank → round up; tanks shown in brackets | **differs**: the sheet adds 1 to the fraction |
| StintDriveTime | Stint | lap times since the driver changed at a stop; the pit lap counts for nobody | matches the sheet's reset to 0:00 on the pit row |
| S2Full-EstRem | (same as Secs to full) | | |
| EstS2Full-Dash | — | dash used ÷ refuel rate | not shown yet |
| FuelLiters2End / FuelS2End | Add now to finish / Fill time | laps left × green L/lap + reserve − fuel left; ÷ refuel rate for seconds | verify against the final-stint sheet |
| Notes | Notes | | |

## Added by the app

| Read-out | Meaning |
|---|---|
| Pit by lap | current lap + whole laps to reserve: the latest lap to stop |
| Window opens lap | for the final stop: the first lap where the tank has room for all the fuel needed to finish. At a steady pace the fuel needed to finish stays constant while the room grows by one lap's fuel each lap |
| Min drive left | minimum drive time − current stint (green "met" once done) |
| Dash L/lap | measured consumption from the latest dash reading ÷ laps since the stop |

Stint colors: orange within 5 minutes of the minimum drive time, green once met, red past the maximum stint.
