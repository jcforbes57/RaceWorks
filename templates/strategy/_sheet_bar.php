<?php
/**
 * The run sheet's status strip and what hangs off it: the name, the official
 * flag, the forecast, the feed lights and their popovers, who is on the sheet,
 * the refuel buttons, the ⋯ menu, the problem chips, race control for our
 * cars and the error line. At the top of the long page and of the control
 * screen ($screen: true), whose ⋯ menu links back to the long page.
 */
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
		. '<span class="feed-dot" aria-hidden="true"></span><span class="feed-label">' . e($label) . '</span> <small class="feed-word">' . ($ready ? ($on ? 'on' : 'off') : 'not set up') . '</small></button>';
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
$carLink = $entry && can('core.edit') ? ' <a href="' . e(url('/garage/' . $entry['asset_id'] . '/edit')) . '">Edit car</a>' : '';
$fuelCmds = $telemetryReady && can('strategy.edit');
$stream = $stream ?? null;
?>
	<div class="strip" id="strip">
		<span class="name">
			<?= nav_up([[$event['name'], '/events/' . $event['id'] . '/schedule']], true) ?>
			<h1><?= e($plan['name']) ?></h1><span class="mode-tag mode-<?= e($mode) ?>"><?= e($modeName) ?></span>
			<?php if (!empty($screen)): ?><a class="btn btn-small page-switch" href="<?= e(url('/strategy/' . $plan['id'], ['view' => 'sheet'])) ?>" title="The whole run sheet as one long page">Sheet</a>
			<?php else: ?><a class="btn btn-small page-switch" href="<?= e(url('/strategy/' . $plan['id'] . '/screen')) ?>" title="The run sheet's panels as windows to dock, tab, float and pop out">Control screen</a><?php endif; ?>
			<?php if ($entry): ?><span class="car"><?= e(($entry['race_number'] ? '#' . $entry['race_number'] . ' · ' : '') . $entry['nickname']) ?></span><?php endif; ?>
		</span>
		<?php if (empty($screen)): ?>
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
		<?php else: ?>
		<?php /* The control screen's alert strip owns the flag, the forecast and the feed lights: they wait here and public/js/screen-alerts.js moves them into it. */ ?>
		<span class="alert-slots" id="alert-slots" hidden>
			<!-- Forecast, filled by public/js/run-weather.js -->
			<span class="strat-weather" id="strat-weather" data-url="<?= e(url('/strategy/' . $plan['id'] . '/weather')) ?>" aria-live="polite" hidden></span>
			<span class="dots2" id="feed-lights">
				<?= $light('light-telemetry', 'Telemetry', (bool) $plan['telemetry_fill'], $telemetryReady ? 'Telemetry' : 'not set up for this car', $telemetryReady) ?>
				<?= $light('light-timing', 'Live timing', (bool) $plan['timing_fill'], $timingReady ? 'Race Monitor' : 'no Race Monitor race on the event', $timingReady) ?>
				<?php if ($stream): ?>
				<button type="button" class="feed-light" id="light-stream" data-state="stale" data-on="0" data-pop="pop-light-stream" aria-haspopup="true" aria-expanded="false"><span class="feed-dot" aria-hidden="true"></span>Stream <small class="feed-word">…</small></button>
				<?php endif; ?>
			</span>
		</span>
		<?php endif; ?>
		<span class="control-state" id="control" aria-live="polite"></span>
		<span class="sp"></span>
		<?php if (empty($screen)): ?><button type="button" class="btn pin-btn" id="pinbtn" aria-pressed="false" title="Pin the whole header to the top of the window while the laps scroll under it">
			<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M5 1h6v1.5l-1 1v3.2l2.2 2.3V10H8.7V15H7.3V10H3.8V9l2.2-2.3V3.5l-1-1z" fill="currentColor"/></svg>
		</button>
		<?php endif; ?><span class="menu" id="menu">
			<button type="button" class="btn" id="menubtn" aria-label="More" aria-haspopup="true" aria-expanded="false">⋯</button>
			<div class="menu-pop" role="menu">
				<div class="info">
					<a href="<?= e(url('/events')) ?>">Events</a> / <a href="<?= e(url('/events/' . $event['id'] . '/schedule')) ?>"><?= e($event['name']) ?></a> / Schedule<br>
					<?= $entry ? e(($entry['race_number'] ? '#' . $entry['race_number'] . ' · ' : '') . $entry['nickname']) . '<span class="sep"> / </span>' : '' ?><?= e(fmt_ms((int) $plan['race_length_ms'], true, 0)) ?> <?= $mode === 'race' ? 'race' : 'session' ?>
					<?php if ($plan['race_start_at']): ?><span class="sep"> / </span>green <?= e(fmt_dt($plan['race_start_at'], $zone, 'D g:i A T')) ?><?php endif; ?>
					<?php if (!empty($plan['pregrid_at'])): ?><br>pre-grid closes <?= e(fmt_dt($plan['pregrid_at'], $zone, 'g:i A')) ?><?php endif; ?>
					<?php if ($plan['stint_rule_text']): ?><br>stints <?= e($plan['stint_rule_text']) ?><?php endif; ?>
					<?php foreach (entry_crew($plan['entry_id']) as $role => $who): ?><br><?= e($role) ?> <?= e($who) ?><?php endforeach; ?>
				</div>
				<hr>
				<?php if (empty($screen)): ?><details class="layout-menu" id="layout-menu">
					<summary role="menuitem">Layout</summary>
					<div id="layout-menu-body"></div>
				</details>
				<hr><?php endif; ?>
				<?php if ($fuelCmds): ?>
				<button type="button" class="mi fuel-cmd" role="menuitem" id="fuel-refuel" data-kind="refuel" data-card-label="Refuelled now" data-url="<?= e(url('/strategy/' . $plan['id'] . '/fuel-command')) ?>" title="Tell the bridge the car has just been refuelled.
Dash used restarts at 0, and the stop is ticked on the next lap.">Refuelled now</button>
				<button type="button" class="mi fuel-cmd" role="menuitem" id="fuel-undo" data-kind="undo" data-card-label="Undo refuel" data-url="<?= e(url('/strategy/' . $plan['id'] . '/fuel-command')) ?>" title="Take back the last refuel the bridge counted (wheel button, tank level or Refuelled now).
Dash used goes back, and its stop is unticked.">Undo refuel</button>
				<hr>
				<?php endif; ?>
				<?php if (can('strategy.edit')): ?><a role="menuitem" href="<?= e(url('/plans/' . $plan['id'] . '/edit')) ?>">Settings</a><?php endif; ?>
				<a role="menuitem" data-fuel="jugs"<?= $event['fueling'] === 'jugs' ? '' : ' hidden' ?> href="<?= e(url('/strategy/' . $plan['id'] . '/fuel')) ?>">Jug weights</a>
				<?php if (can('notes.add')): ?><a role="menuitem" href="<?= e(url('/events/' . $event['id'] . '/notes', ['plan' => $plan['id']])) ?>" target="_blank" rel="noopener" title="Write an event note about this session (opens in a new tab, so this sheet keeps running)">Note</a><?php endif; ?>
				<a role="menuitem" href="<?= e(url('/checklists', ['plan_id' => $plan['id']])) ?>">Checklists</a>
				<a role="menuitem" href="<?= e(url('/strategy/' . $plan['id'] . '/logger')) ?>">Logger data</a>
				<a role="menuitem" href="<?= e(url('/strategy/' . $plan['id'] . '/report')) ?>">Data report</a>
				<hr>
				<?php if (empty($screen)): ?><button type="button" class="mi" role="menuitem" id="menu-pin" data-phone-note="Pin header (not on a phone: no room left for the laps)">Pin header</button><?php endif; ?>

				<button type="button" class="mi" role="menuitem" id="menu-tires">Starting tires…</button>
				<?php if (can('strategy.edit') && $mode === 'race'): ?><button type="button" class="mi" role="menuitem" id="menu-retire" title="The car is out of the race.
The sheet shows Retired in place of the clock, the stop call and the forecast.">Mark car retired…</button><?php endif; ?>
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
		<p id="timing-status"><?php if (!$timingReady): ?>Live timing: paste the event's Red Mist or Race Monitor link on the event to use it.<?= $editEvent ?><?php elseif (empty($fieldTiming['car'])): ?>Live timing: give this car its race number on the event roster to fill laps from it.<?php else: ?><?= $plan['timing_fill'] ? 'Live timing fills the lap log first; telemetry, then typed times, only where it has no lap.' : 'Live timing: off for this run sheet.' ?><?php endif; ?></p>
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
