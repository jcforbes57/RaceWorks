<?php
/**
 * The live strategy sheet. The page is a shell: public/js/strategy.js draws
 * the read-out and the lap table from the JSON in #strategy-boot, then keeps
 * them current by polling.
 */
$fuel = fuel_unit();
$mode = $plan['mode'] ?? 'race';
$modeName = ['practice' => 'Practice / testing', 'qualifying' => 'Qualifying', 'race' => 'Race'][$mode];
?>
<div class="flag-banner" id="flag-banner" role="status" aria-live="assertive" hidden></div>

<?php
// Feed lights, in the run sheet's status strip: one per source of lap times.
// The dot's colour is the connection (strategy.js colours telemetry,
// field-timing.js live timing) and it is hollow while the sheet doesn't use
// the source. Clicking it opens the source's popover: the full status text
// and, for people who can edit, the switch that turns the source on or off
// for the sheet, on every screen. A source that isn't set up shows grey and
// says what to set.
$light = function (string $id, string $label, bool $on, string $detail, bool $ready = true): string {
	// Not set up: hollow and grey, whatever the switch says (data-unset: strategy.js leaves it alone).
	$on = $on && $ready;
	return '<button type="button" class="feed-light" id="' . e($id) . '" data-state="idle" data-on="' . ($on ? '1' : '0') . '" data-label="' . e($label) . '" data-detail="' . e($detail) . '" data-pop="pop-' . e($id) . '"' . ($ready ? '' : ' data-unset="1"') . ' aria-haspopup="true" aria-expanded="false">'
		. '<span class="feed-dot" aria-hidden="true"></span>' . e($label) . ' <small class="feed-word">' . ($ready ? ($on ? 'on' : 'off') : 'not set up') . '</small></button>';
};
// The popover's ON/OFF row (people who can edit, source set up).
$feedSwitch = function (string $lightId, ?string $url, bool $on, bool $ready) use ($plan): string {
	if ($url === null || !$ready || !can('strategy.edit')) {
		return '';
	}
	return '<div class="pop-row"><span class="feed-dot" aria-hidden="true"></span><span>Feed is <b class="feed-onoff">' . ($on ? 'ON' : 'OFF') . '</b> for this run sheet</span>'
		. '<button type="button" class="btn btn-small feed-switch" data-light="' . e($lightId) . '" data-url="' . e('/strategy/' . $plan['id'] . '/' . $url) . '">' . ($on ? 'Turn off' : 'Turn on') . '</button></div>';
};
$telemetryReady = empty($telemetry['hidden']);
$timingReady = !empty($fieldTiming);
// Red Mist first, Race Monitor as the backup (public/js/timing-source.js); the light names the one in use once it's live.
$timingName = !$timingReady ? '' : (!empty($fieldTiming['redmist']) ? (!empty($fieldTiming['race']) ? 'Red Mist (Race Monitor as backup)' : 'Red Mist') : 'Race Monitor');
$editEvent = can('core.edit') ? ' <a href="' . e(url('/events/' . $event['id'] . '/edit')) . '">Edit event</a>' : '';
$carLink = $entry && can('core.edit') ? ' <a href="' . e(url('/assets/' . $entry['asset_id'] . '/edit')) . '">Edit car</a>' : '';
$fuelCmds = $telemetryReady && can('strategy.edit');
?>

<!-- The slim line that stays at the top of the screen once the header has scrolled away (strategy.js fills it) -->
<div class="pinned" id="pinned" aria-label="Race summary" hidden></div>

<div class="hdr" id="hdr">
	<div class="strip" id="strip">
		<span class="name">
			<?= nav_up([[$event['name'], '/events/' . $event['id'] . '/strategy']], true) ?>
			<h1><?= e($plan['name']) ?></h1><span class="mode-tag mode-<?= e($mode) ?>"><?= e($modeName) ?></span>
			<?php if ($entry): ?><span class="car"><?= e(($entry['race_number'] ? '#' . $entry['race_number'] . ' · ' : '') . $entry['nickname']) ?></span><?php endif; ?>
		</span>
		<?php if ($timingReady): ?><span class="rm-flag" id="rm-flag" role="status" aria-live="polite" hidden></span><?php endif; ?>
		<span class="vsep"></span>
		<!-- Forecast, filled by public/js/run-weather.js -->
		<span class="strat-weather" id="strat-weather" data-url="<?= e(url('/strategy/' . $plan['id'] . '/weather')) ?>" aria-live="polite" hidden></span>
		<span class="vsep"></span>
		<span class="dots2" id="feed-lights">
			<?= $light('light-telemetry', 'Telemetry', (bool) $plan['telemetry_fill'], $telemetryReady ? 'Telemetry' : 'not set up for this car', $telemetryReady) ?>
			<?= $light('light-timing', 'Live timing', (bool) $plan['timing_fill'], $timingReady ? $timingName : 'no Red Mist event or Race Monitor race on the event', $timingReady) ?>
			<?php if ($stream): ?>
			<button type="button" class="feed-light" id="light-stream" data-state="stale" data-on="0" data-pop="pop-light-stream" aria-haspopup="true" aria-expanded="false"><span class="feed-dot" aria-hidden="true"></span>Stream <small class="feed-word">…</small></button>
			<?php endif; ?>
		</span>
		<span class="vsep"></span>
		<span class="control-state" id="control" aria-live="polite"></span>
		<span class="sp"></span>
		<?php if ($fuelCmds): ?>
		<span class="acts">
			<button type="button" class="btn btn-s fuel-cmd" id="fuel-refuel" data-kind="refuel" data-url="<?= e(url('/strategy/' . $plan['id'] . '/fuel-command')) ?>" title="Tell the bridge the car has just been refuelled: Dash used restarts at 0 and the stop is ticked on the next lap">Refuelled now</button>
			<button type="button" class="btn btn-s fuel-cmd" id="fuel-undo" data-kind="undo" data-url="<?= e(url('/strategy/' . $plan['id'] . '/fuel-command')) ?>" title="Undo last refuel: take back the last refuel the bridge counted (the wheel button, the tank level or Refuelled now). Dash used goes back and its stop is unticked">Undo</button>
		</span>
		<?php endif; ?>
		<button type="button" class="btn pin-btn" id="pinbtn" aria-pressed="false" title="Pin the whole header to the top of the window while the laps scroll under it">
			<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M5 1h6v1.5l-1 1v3.2l2.2 2.3V10H8.7V15H7.3V10H3.8V9l2.2-2.3V3.5l-1-1z" fill="currentColor"/></svg>
		</button>
		<span class="menu" id="menu">
			<button type="button" class="btn" id="menubtn" aria-label="More" aria-haspopup="true" aria-expanded="false">⋯</button>
			<div class="menu-pop" role="menu">
				<div class="info">
					<a href="<?= e(url('/events')) ?>">Events</a> / <a href="<?= e(url('/events/' . $event['id'] . '/strategy')) ?>"><?= e($event['name']) ?></a> / Run sheets<br>
					<?= $entry ? e(($entry['race_number'] ? '#' . $entry['race_number'] . ' · ' : '') . $entry['nickname']) . '<span class="sep"> / </span>' : '' ?><?= e(fmt_ms((int) $plan['race_length_ms'], true, 0)) ?> <?= $mode === 'race' ? 'race' : 'session' ?>
					<?php if ($plan['race_start_at']): ?><span class="sep"> / </span>green <?= e(fmt_dt($plan['race_start_at'], $zone, 'D g:i A T')) ?><?php endif; ?>
					<?php if (!empty($plan['pregrid_at'])): ?><br>pre-grid closes <?= e(fmt_dt($plan['pregrid_at'], $zone, 'g:i A')) ?><?php endif; ?>
					<?php if ($plan['stint_rule_text']): ?><br>stints <?= e($plan['stint_rule_text']) ?><?php endif; ?>
					<?php foreach (entry_crew($plan['entry_id']) as $role => $who): ?><br><?= e($role) ?> <?= e($who) ?><?php endforeach; ?>
				</div>
				<hr>
				<details class="layout-menu" id="layout-menu">
					<summary role="menuitem">Layout</summary>
					<div id="layout-menu-body"></div>
				</details>
				<hr>
				<?php if (can('strategy.edit')): ?><a role="menuitem" href="<?= e(url('/plans/' . $plan['id'] . '/edit')) ?>">Settings</a><?php endif; ?>
				<?php if ($event['fueling'] === 'jugs'): ?><a role="menuitem" href="<?= e(url('/strategy/' . $plan['id'] . '/fuel')) ?>">Jug weights</a><?php endif; ?>
				<?php if (can('notes.add')): ?><a role="menuitem" href="<?= e(url('/events/' . $event['id'] . '/notes', ['plan' => $plan['id']])) ?>" target="_blank" rel="noopener" title="Write an event note about this session (opens in a new tab, so this sheet keeps running)">Note</a><?php endif; ?>
				<a role="menuitem" href="<?= e(url('/checklists', ['plan_id' => $plan['id']])) ?>">Checklists</a>
				<a role="menuitem" href="<?= e(url('/strategy/' . $plan['id'] . '/logger')) ?>">Logger data</a>
				<hr>
				<button type="button" class="mi" role="menuitem" id="menu-pin" data-phone-note="Pin header (not on a phone: no room left for the laps)">Pin header</button>
				<button type="button" class="mi" role="menuitem" id="menu-tires">Starting tires…</button>
				<?php if (can('strategy.edit') && $mode === 'race'): ?><button type="button" class="mi" role="menuitem" id="menu-retire" title="The car is out of the race: the sheet shows Retired in place of the clock, the stop call and the forecast">Mark car retired…</button><?php endif; ?>
				<button type="button" class="mi" role="menuitem" id="download-csv">Download CSV</button>
				<a role="menuitem" href="<?= e(url('/strategy/' . $plan['id'] . '/export')) ?>" title="Each lap's time from official timing, telemetry and typing, and how official and telemetry compare">Timing CSV</a>
			</div>
		</span>
	</div>

	<!-- Problems only: a chip per thing that needs a look; a click opens the full text (strategy.js) -->
	<div class="problems" id="problems" hidden></div>

	<div class="feed-pop" id="pop-light-telemetry" role="dialog" aria-label="Telemetry" hidden>
		<h4>Telemetry</h4>
		<p id="telemetry-status"><?= $telemetryReady ? '' : ($entry ? 'Telemetry: set the Podium device on ' . e($entry['nickname']) . ' to use it.' . $carLink : 'Telemetry: choose the car for this run sheet (Settings) to use it.') ?></p>
		<?= $feedSwitch('light-telemetry', 'telemetry', (bool) $plan['telemetry_fill'], $telemetryReady) ?>
	</div>
	<div class="feed-pop" id="pop-light-timing" role="dialog" aria-label="Live timing" hidden>
		<h4>Live timing</h4>
		<p id="timing-status"><?php if (!$timingReady): ?>Live timing: paste the event's Red Mist or Race Monitor link on the event to use it.<?= $editEvent ?><?php elseif (empty($fieldTiming['car'])): ?>Live timing: give this car its race number on the event roster to fill laps from it.<?php else: ?><?= e($plan['timing_fill'] ? 'Official timing (' . $timingName . ') fills the lap log first; telemetry, then typed times, only where it has no lap.' : 'Live timing: off for this run sheet.') ?><?php endif; ?></p>
		<?= $feedSwitch('light-timing', 'timing-fill', (bool) $plan['timing_fill'], $timingReady) ?>
	</div>
	<?php if ($stream): ?>
	<div class="feed-pop" id="pop-light-stream" role="dialog" aria-label="Stream" hidden>
		<h4>Stream · <?= e($stream['car']) ?> · <?= e($stream['host']) ?></h4>
		<div class="stream-panel" data-stream="<?= e(json_encode($stream)) ?>"<?= can('strategy.edit') ? ' data-can-edit="1"' : '' ?>></div>
		<p class="sp-link"><a href="<?= e(url($stream['page'])) ?>">Stream page</a>: the action log and the host key</p>
	</div>
	<?php endif; ?>
	<span id="fuel-command-status" class="fuel-cmd-status" aria-live="polite" hidden></span>

	<!-- Race control for our cars, from the series' sheet (public/js/race-control.js) -->
	<div class="rc-ours" id="rc-ours" aria-live="polite" hidden></div>

	<p class="field-error" id="sheet-error" hidden></p>

	<div class="readout mode-<?= e($mode) ?><?= $mode === 'race' ? ' panels' : '' ?>" id="readout" aria-live="polite"></div>
	<p class="live-fuel-note" id="live-fuel-note" hidden></p>

	<div class="tl race-bar" id="race-bar" aria-label="Race progress and fuel stop windows"></div>
	<div class="lap-clock" id="lap-clock" data-map-url="<?= e('/strategy/' . $plan['id'] . '/map.json') ?>" aria-label="Where the car should be on this lap"></div>
</div>

<section class="tires-panel" id="tires-panel" aria-label="Tires" hidden></section>



<div class="sheet-wrap">
	<table class="sheet" id="sheet">
		<thead><tr id="sheet-head"></tr></thead>
		<tbody id="sheet-body"></tbody>
	</table>
</div>
<form class="lap-entry" id="lap-entry" hidden autocomplete="off">
	<div class="field">
		<label>Flag</label>
		<div class="flag-picker" role="group" aria-label="Flag">
			<?php foreach (['G' => 'Green (key g)', 'Y' => 'Yellow (key y)', 'GY' => 'Green, then yellow', 'YG' => 'Yellow, then green', 'R' => 'Red flag: session stopped (key r)', 'B' => 'Black flag: every car to the pits (key b)', 'P' => 'Pace lap (key p)'] as $flag => $title): ?>
				<button type="button" data-flag="<?= e($flag) ?>" title="<?= e($title) ?>" aria-pressed="<?= $flag === 'G' ? 'true' : 'false' ?>"><?= e($flag) ?></button>
			<?php endforeach; ?>
		</div>
	</div>
	<div class="field">
		<label>Mode</label>
		<div class="flag-picker">
			<button type="button" id="f-fs" class="fs-toggle" aria-pressed="false" title="Fuel save: uses the driver's fuel-save rate. Stays on until switched off. Key: f">FS</button>
		</div>
	</div>
	<div class="field">
		<label for="f-driver">Driver</label>
		<select id="f-driver" name="driver"></select>
	</div>
	<div class="field f-time">
		<label for="f-lap">Lap time</label>
		<input id="f-lap" name="lap" inputmode="decimal" placeholder="1:35.500" title="1:35.500, or on a phone 1.35.500 (dots stand in for the colon). Type g, y or p here to switch the flag">
	</div>
	<div class="field">
		<label class="check"><input type="checkbox" id="f-pit" name="pit"> Pit stop</label>
	</div>
	<div class="field pit-only" hidden>
		<label class="check" title="The car left with a full tank: fuel added is kept for information and the sheet runs from the plan's usable capacity"><input type="checkbox" id="f-full" name="full" checked> Full tank</label>
	</div>
	<div class="field f-num pit-only" hidden>
		<label for="f-incar">In car after (<?= e($fuel) ?>)</label>
		<input id="f-incar" name="incar" inputmode="decimal">
	</div>
	<div class="field f-num pit-only" hidden>
		<label for="f-added">Added (<?= e($fuel) ?>)</label>
		<input id="f-added" name="added" inputmode="decimal">
	</div>
	<div class="field f-num pit-only" hidden>
		<label for="f-plugged">Plugged (s)</label>
		<input id="f-plugged" name="plugged" inputmode="decimal">
	</div>
	<div class="field pit-only f-tireset" hidden>
		<label for="f-tireset">Tires</label>
		<select id="f-tireset"></select>
	</div>
	<div class="field pit-only f-corners" id="f-corners" hidden></div>
	<div class="field f-num">
		<label for="f-dash" title="The number on the car's dash: as the dash shows, since the driver's reset">Dash used (<?= e($fuel) ?>)</label>
		<input id="f-dash" name="dash" inputmode="decimal" placeholder="dash" aria-describedby="f-dash-hint" title="The number on the car's dash: as the dash shows, since the driver's reset. The sheet's Used dash column shows it from the line after the fill, so the two differ.">
		<span id="f-dash-hint" hidden>As the dash shows, since the driver's reset.</span>
	</div>
	<div class="field f-notes">
		<label for="f-notes">Notes</label>
		<input id="f-notes" name="notes" maxlength="255">
	</div>
	<div class="field">
		<button type="submit" class="btn btn-primary" id="f-submit">Add lap</button>
		<button type="button" class="btn btn-danger" id="f-delete" hidden>Delete</button>
		<button type="button" class="btn" id="f-cancel" hidden>Cancel</button>
	</div>
	<p class="field-error" id="f-error" hidden></p>
</form>

<!-- Everything below the lap list slides up over it as the page scrolls (rw.css: .sheet-below) -->
<div class="sheet-below">
<?php if ($mode === 'practice'): ?>
<section class="run-panel" id="run-panel" aria-live="polite"></section>
<?php endif; ?>

<section class="fuel-plan" id="fuel-plan" aria-label="Fuel plan"></section>

<?php if ($mode === 'race'): ?>
<!-- Strategy: driver choice, tire wear, tires now?, fuel save?, rivals (public/js/strategy-model.js + strategy-panel.js), collapsed by default -->
<details class="plan-details strategy-panel" id="strategy-panel">
	<summary>Strategy <span class="muted small" id="sp-status"></span></summary>
	<h3>Driver choice</h3>
	<div id="sp-drivers"></div>
	<h3>Tire degradation</h3>
	<div class="sp-chart" id="sp-chart"></div>
	<h3>Tires now?</h3>
	<div id="sp-tires-now"></div>
	<h3>Fuel save to skip a stop?</h3>
	<div id="sp-fuel-save"></div>
	<h3 id="strategy-rivals-h">Rivals</h3>
	<div id="strategy-rivals"><p class="empty">Rivals analysis appears here when it is available.</p></div>
</details>
<?php endif; ?>

<section class="tire-pressures" id="tire-pressures" aria-label="Tire pressures"></section>

<section class="stops-log" id="stops-log" hidden>
	<h2>Stops</h2>
	<div id="stops-list"></div>
</section>

<?= partial('strategy/_track_map', ['plan' => $plan, 'car' => $entry['race_number'] ?? null]) ?>

<?php if (!empty($fieldTiming)): ?>
<!-- The field, live from Red Mist or Race Monitor (public/js/field-timing.js) -->
<section class="field-timing" id="field-timing" aria-live="polite">
	<div class="ft-head">
		<h2>Field</h2>
		<span class="ft-status muted small" id="ft-status">Looking for a live session…</span>
	</div>
	<div class="ft-us" id="ft-us"></div>
	<div class="table-scroll">
		<table class="grid ft-table" id="ft-table" hidden>
			<thead><tr><th class="num">Pos</th><th>Car</th><th class="hide-sm">Driver</th><th class="num">Laps</th><th class="num">Gap</th><th class="num">Last</th><th class="num">Best</th></tr></thead>
			<tbody id="ft-rows"></tbody>
		</table>
	</div>
	<script type="application/json" id="field-timing-boot"><?= json_encode($fieldTiming, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?></script>
</section>
<?php endif; ?>

<section class="race-control" id="race-control" data-url="<?= e(url('/strategy/' . $plan['id'] . '/race-control')) ?>" hidden>
	<div class="rc-head">
		<h2>Race control</h2>
		<span class="rc-source muted small" id="rc-source"></span>
		<span class="rc-filter" role="group" aria-label="Show">
			<button type="button" class="btn btn-small" data-rc-filter="all" aria-pressed="true">All</button>
			<button type="button" class="btn btn-small" data-rc-filter="ours" aria-pressed="false">Our cars</button>
			<button type="button" class="btn btn-small" data-rc-filter="calls" aria-pressed="false">Warnings &amp; penalties</button>
		</span>
	</div>
	<div class="table-scroll">
		<table class="grid rc-table">
			<thead><tr><th>Time</th><th>Turn</th><th>Car</th><th>What</th><th>Action</th></tr></thead>
			<tbody id="rc-rows"></tbody>
		</table>
	</div>
	<p class="empty" id="rc-empty" hidden></p>
</section>

<section class="flag-log" id="flag-log" hidden>
	<h2>Flags &amp; incidents</h2>
	<div class="flag-summary" id="flag-summary"></div>
	<div class="table-scroll">
		<table class="grid">
			<thead><tr><th class="num">Out at</th><th>Flag</th><th class="num">Length</th><th class="num">Laps</th></tr></thead>
			<tbody id="flag-rows"></tbody>
		</table>
	</div>
</section>

<?php if ($mode === 'race'): ?>
<p class="hint">Laps run top to bottom; new laps go at the bottom. Rows in italics on grey are the forecast to the flag at the current burn rate and average green lap, with stops at the latest lap of each window. Each stop window runs from the earliest lap that still lets us reach the flag on the remaining stops to the last lap before we reach reserve. Fuel figures are estimates from the per-lap rates until a reading corrects them. A dash reading (litres used since the last fill) is taken as fact: Used est shows what the rates said, Used dash the reading (orange when they differ by 1 L or more), and fuel left, laps to reserve and the forecast count down from the dash figure. Added: F = full tank ticked (the added figure is for information), J = from jug weights, s = from seconds plugged, ? = assumed filled up, ! = more went in than the estimate said would fit (the car used more than its per-lap rate). Untick Incl. to leave a lap out of best and average lap times. A flag marked ⚑ came from race control's flags (a flag receiver in the car). The thin line under the progress bar is the lap clock: the dot is where the car should be on this lap, from the last lap entered and the average of the last three laps under the same flag. <span id="sheet-count"></span></p>
<?php else: ?>
<p class="hint">Laps run top to bottom; new laps go at the bottom. Fuel figures are estimates from the per-lap rates until a reading corrects them (a dash reading is taken as fact). Tires fitted at a stop count from the next lap.<?= $mode === 'practice' ? ' Laps are grouped into runs (a pit stop ends a run). Click a run to collapse it; Details opens its start and end record: weather, setup changes, tire and brake temperatures and comments. Pressures are in Tire pressures.' : '' ?> Untick Incl. to leave a lap out of best and average lap times. <span id="sheet-count"></span></p>
<?php endif; ?>

<section class="race-stats">
	<h2>Stats</h2>
	<div class="table-scroll">
	<table class="grid stats-grid">
		<thead><tr><th>Driver</th><th class="num">Laps</th><th class="num">Drive time</th><th class="num">Longest stretch</th><th class="num">In car now</th><th class="num">Best lap</th><th class="num">Avg green</th><th class="num"><?= e($fuel) ?>/lap</th><th class="num">Laps measured</th></tr></thead>
		<tbody id="stats-body"></tbody>
	</table>
	</div>
	<p class="empty" id="stats-empty">No laps yet.</p>
	<p class="hint">Drive time is the driver's race lap times added up (pace laps not counted). Longest stretch is the most time in the car without getting out, and In car now the current driver's: fuel stops where the driver stays in don't break a stretch, and pace laps count (the max drive time rule, as the Driver time card). A pit row is the driver getting in; when the stop's time is known the lap is split at it, the part before the stop going to the driver getting out. Avg green leaves out yellow, pace, in- and out-laps. <?= e($fuel) ?>/lap is measured, never the planned rate: from fuel put back in at a full-to-full stop, or the latest dash reading in a stint, shared across the laps driven in it (pace laps included, since they burn fuel). Laps measured is how many laps that covers. The suggested columns in the driver fuel rates table are measured from pairs of dash readings in a stint with the same flag on every lap between (at least 2 pairs and 8 laps in total; one more than 20% from the measured figure is marked "check"); they are suggestions only: Use puts one in the driver's rate box, and Save rates applies it.</p>
</section>

<?php if ($mode === 'race'): ?>
<details class="plan-details">
	<summary>Plan numbers (before the race)</summary>
	<div class="readout" id="plan-summary"></div>
</details>
<?php endif; ?>

<details class="plan-details" id="driver-rates"<?= $rateRows && array_filter($rateRows, fn ($r) => $r['fuel_green_l'] !== null) ? '' : ' open' ?>>
	<summary>Driver fuel rates (<?= e(fuel_unit()) ?>/lap)</summary>
	<p class="hint">Like the driver table at the bottom of the spreadsheet (Lance / LanceY / LanceFS). Blank uses the plan's rate. Pace laps use the yellow rate. Drivers come from the event roster (marked as driving).</p>
	<?php if (!$rateRows): ?>
		<p class="empty">No drivers on this event's roster yet. Add them on the Roster tab with "Driving at this event" ticked.</p>
	<?php else: ?>
		<form method="post" action="<?= e(url('/strategy/' . $plan['id'] . '/drivers')) ?>">
			<?= csrf_field() ?>
			<div class="table-scroll">
			<table class="grid rates-grid">
				<thead><tr><th>Driver</th><th class="num">Green</th><th class="num">Sugg.</th><th class="num">Yellow</th><th class="num">Sugg.</th><th class="num">Fuel save</th></tr></thead>
				<tbody>
				<?php foreach ($rateRows as $r): ?>
					<tr data-rates-key="<?= e($r['id']) ?>">
						<td><?= e(person_name($r, true)) ?></td>
						<?php foreach (['green', 'caution', 'save'] as $k): ?>
							<?php $v = $r['fuel_' . $k . '_l'] !== null ? rtrim(rtrim(number_format((float) \RaceWorks\Core\Units::litresTo((float) $r['fuel_' . $k . '_l'], fuel_unit()), 3, '.', ''), '0'), '.') : ''; ?>
							<td class="num">
								<?php if (can('strategy.edit')): ?>
									<input name="rate[<?= e($r['id']) ?>][<?= $k ?>]" value="<?= e($v) ?>" inputmode="decimal" autocomplete="off" aria-label="<?= e(person_name($r) . ' ' . $k) ?>">
								<?php else: ?>
									<?= e($v) ?>
								<?php endif; ?>
							</td>
							<?php if ($k !== 'save'): ?><td class="num suggest" data-suggest="<?= $k ?>">&mdash;</td><?php endif; ?>
						<?php endforeach; ?>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
			</div>
			<p class="hint">Sugg. is <?= e(fuel_unit()) ?>/lap from dash readings: suggestions only, nothing changes until you save the rates.</p>
			<?php if (can('strategy.edit')): ?><div class="form-actions"><button type="submit" class="btn">Save rates</button></div><?php endif; ?>
		</form>
	<?php endif; ?>
</details>
</div>

<script type="application/json" id="strategy-boot"><?= json_encode($boot, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE) ?></script>
<script src="<?= e(asset('js/fuel-anchor.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy-engine.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy-rivals.js')) ?>" defer></script>
<script src="<?= e(asset('js/inline-edit.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-layout.js')) ?>" defer></script>
<script src="<?= e(asset('js/map-feed.js')) ?>" defer></script>
<script src="<?= e(asset('js/track-map-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/lap-sectors-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/lap-sectors.js')) ?>" defer></script>
<?php if ($stream): ?>
<script src="<?= e(asset('js/stream-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/stream.js')) ?>" defer></script>
<?php endif; ?>
<script src="<?= e(asset('js/strategy.js')) ?>" defer></script>
<script src="<?= e(asset('js/run-weather.js')) ?>" defer></script>
<script src="<?= e(asset('js/race-control.js')) ?>" defer></script>
<?php if (!empty($fieldTiming)): ?>
<script src="<?= e(asset('js/rmonitor.js')) ?>" defer></script>
<script src="<?= e(asset('js/msgpack.js')) ?>" defer></script>
<script src="<?= e(asset('js/redmist.js')) ?>" defer></script>
<script src="<?= e(asset('js/timing-source.js')) ?>" defer></script>
<script src="<?= e(asset('js/field-timing.js')) ?>" defer></script>
<?php endif; ?>
<?php if ($mode === 'race'): ?>
<script src="<?= e(asset('js/strategy-model.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy-panel.js')) ?>" defer></script>
<?php endif; ?>
