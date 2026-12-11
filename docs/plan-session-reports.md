# Session data reports

The engineer's after-session report: fast lap, tire pressures, temperatures, top speed… drawn from the
logger's per-lap export, for one session or for a car's whole event.

## Where the data comes from

The logger's per-lap export, uploaded **for the report** (`report_uploads`, migration 066; parsed by
`LoggerImport`). That export is already "lap statistics": one row per lap, one column per channel, each
channel already reduced to a per-lap figure by the data system (`ecu_tmot (°C)mean`, `VehicleSpeed max`).
So a report never aggregates; it maps and draws.

The report's upload is its own: the run sheet never reads it, so uploading after the session doesn't change
the sheet's lap table. Upload it on the session's report page or on the event's **Data** tab, which lists
every session (run sheet) at the event with an upload for each. A session with no upload of its own uses the
run sheet's **Logger data** import (`strategy_logger`) if it has one, and the report says which it is reading.
A session can have several uploads: a race comes off the logger a stint at a time, and any session splits
where the engine was off. They're ordered by `seq` (name order on upload, then moved by hand). Each file's
runs (the logger's `block`s, where its lap count restarted) are used unless unticked, so a file that also
holds another session's run can leave it out. The runs are read in order as one session: a run whose laps
restart is renumbered to carry on from the last (`Source::renumber`, label too: "1 (Out Lap)" becomes
"13 (Out Lap)"); one the logger kept counting is left alone. With two or more runs each is a band ("Stint k")
on the charts, with its own fast lap. A row with no lap number in a run that numbers its laps (engine on to the first
line crossing) isn't a lap: `Source` leaves it out and counts it (`unnumbered`); one labelled as an out or in lap
stays. The Builder never lets x run back, so a row with no number comes next. Every lap time channel (`Layout::isLapTime`)
has its glitch laps set aside, not just the layout's main one. On the event report a session stays one band, and the Builder's `breaks`
(each session's and each stint's first lap) start a new line, so none is drawn across a stop.

## Layouts: the mapping, per car

A **report layout** (Settings → Reports) is a list of channels. Each channel row says:

| Field | Meaning |
|---|---|
| Name | What the report calls it ("FL pressure") |
| CSV columns | The export's header for it. Several, comma-separated, when exports differ ("FL_PSI, tpms_press_FL (bar)") |
| Unit | Shown on the axis. Charts are split by unit: pressures and temperatures never share one |
| Group | The report section it appears in ("Tires"). Sections come in the order their first channel is listed |
| Show as | Line, dashed line, steps (its own small chart, for settings like ABS or TC), a tile (highest, lowest, last with change), table only, or not shown |
| Corner | FL/FR/RL/RR: fixed colours on every chart, and a corner grid ("on fast lap", "peak") |
| Valid range | min/max: a reading outside is no reading (a TPMS sensor not reading sends 6+ bar). Blank: a corner tire channel defaults by unit (`Layout::TIRE_MAX`: 75 psi, 5.2 bar, 520 kPa, 150 °C, 300 °F), a speed by unit (`SPEED_MAX`: 400 kph, 250 mph), others no limit. The Builder drops those readings and lists them (`no_reading`) |

A layout is assigned to one or more cars (`assets.report_layout_id`): cars that share a data system share a
layout, which is what "groupable" means here. A car with no layout gets one guessed from the import's column
names (lap time, speed, pressures, temperatures, fuel…), which can be saved as a layout and edited.

The layout names its **lap time** channel. That gives the fast lap (out, in and pit laps, and laps under half
the session's median, are left out), the running best line, and the fast-lap marker on every chart.

## Reports

- **Session** (`/strategy/{id}/report`): the header (car, drivers, date, session, fast lap and its lap number,
  the class best), then each group: tiles, charts, corner grids, small multiples, and a lap table.
- **Event** (`/events/{id}/report`): the car's sessions end to end, laps counted through the weekend, each
  session a labelled band. Same groups; tiles span the event (the odometer tile shows the event's distance).

Markers: the fast lap, and the laps the export labels as in-laps or pit laps ("Box").

## Charts

Drawn on the server as SVG (`Reports\Chart`): no library, prints as it looks, tested in PHP. A small script
adds the hover readout. **No second y-axis**: two units in a group become two charts stacked on the same lap
axis, which reads the same lap off both without the guesswork of matching a line to its axis.
