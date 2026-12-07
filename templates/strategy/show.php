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
$editEvent = can('core.edit') ? ' <a href="' . e(url('/events/' . $event['id'] . '/edit')) . '">Edit event</a>' : '';
$carLink = $entry && can('core.edit') ? ' <a href="' . e(url('/assets/' . $entry['asset_id'] . '/edit')) . '">Edit car</a>' : '';
$fuelCmds = $telemetryReady && can('strategy.edit');
// Each panel is a window partial (templates/strategy/windows/), shared with the control screen.
$window = fn (string $id): string => partial('strategy/windows/' . $id, ['plan' => $plan, 'mode' => $mode, 'fuel' => $fuel, 'event' => $event, 'entry' => $entry, 'fieldTiming' => $fieldTiming, 'rateRows' => $rateRows]);
?>

<!-- The slim line that stays at the top of the screen once the header has scrolled away (strategy.js fills it) -->
<div class="pinned" id="pinned" aria-label="Race summary" hidden></div>

<div class="hdr" id="hdr">
	<div class="strip" id="strip">
		<span class="name">
			<span class="crumb"><a href="<?= e(url('/events/' . $event['id'] . '/strategy')) ?>" title="Events / <?= e($event['name']) ?> / Run sheets"><?= e($event['name']) ?></a> /</span>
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
			<?= $light('light-timing', 'Live timing', (bool) $plan['timing_fill'], $timingReady ? 'Race Monitor' : 'no Race Monitor race on the event', $timingReady) ?>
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
		<p id="timing-status"><?php if (!$timingReady): ?>Live timing: paste the event's Race Monitor link on the event to use it.<?= $editEvent ?><?php elseif (empty($fieldTiming['car'])): ?>Race Monitor: give this car its race number on the event roster to fill laps from it.<?php else: ?><?= $plan['timing_fill'] ? 'Race Monitor fills the lap log first; telemetry, then typed times, only where it has no lap.' : 'Race Monitor: off for this run sheet.' ?><?php endif; ?></p>
		<?= $feedSwitch('light-timing', 'timing-fill', (bool) $plan['timing_fill'], $timingReady) ?>
	</div>
	<span id="fuel-command-status" class="fuel-cmd-status" aria-live="polite" hidden></span>

	<!-- Race control for our cars, from the series' sheet (public/js/race-control.js) -->
	<div class="rc-ours" id="rc-ours" aria-live="polite" hidden></div>

	<p class="field-error" id="sheet-error" hidden></p>

	<?= $window('boxes') ?>
	<p class="live-fuel-note" id="live-fuel-note" hidden></p>

	<?= $window('timeline') ?>
	<?= $window('lap-clock') ?>
</div>

<?= $window('tires') ?>



<?= $window('laps') ?>

<!-- Everything below the lap list slides up over it as the page scrolls (rw.css: .sheet-below) -->
<div class="sheet-below">
<?= $window('runs') ?>

<?= $window('fuel-plan') ?>

<?= $window('strategy') ?>

<?= $window('pressures') ?>

<?= $window('stops') ?>

<?= $window('track-map') ?>

<?= $window('field') ?>

<?= $window('race-control') ?>

<?= $window('flags') ?>

<?= $window('laps-hint') ?>

<?= $window('stats') ?>

<?= $window('plan-numbers') ?>

<?= $window('driver-rates') ?>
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
<script src="<?= e(asset('js/sheet-hub.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-windows.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-kit.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy.js')) ?>" defer></script>
<script src="<?= e(asset('js/windows/sheet-panels.js')) ?>" defer></script>
<script src="<?= e(asset('js/run-weather.js')) ?>" defer></script>
<script src="<?= e(asset('js/race-control.js')) ?>" defer></script>
<?php if (!empty($fieldTiming)): ?>
<script src="<?= e(asset('js/rmonitor.js')) ?>" defer></script>
<script src="<?= e(asset('js/field-timing.js')) ?>" defer></script>
<?php endif; ?>
<?php if ($mode === 'race'): ?>
<script src="<?= e(asset('js/strategy-model.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy-panel.js')) ?>" defer></script>
<?php endif; ?>
<script src="<?= e(asset('js/windows/adapters.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-page.js')) ?>" defer></script>
