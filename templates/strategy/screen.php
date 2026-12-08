<?php
/**
 * The control screen: the run sheet's panels as windows in a dock
 * (public/js/screen.js, dockview-core in public/vendor/dockview). The same
 * panels as the long page (templates/strategy/windows/), rendered into a
 * hidden park; the dock moves a panel into a window when it opens. The same
 * scripts draw them, on the same hub. Phones get the windows stacked instead.
 */
$fuel = fuel_unit();
$mode = $plan['mode'] ?? 'race';
$modeName = ['practice' => 'Practice / testing', 'qualifying' => 'Qualifying', 'race' => 'Race'][$mode];
$window = fn (string $id): string => partial('strategy/windows/' . $id, ['plan' => $plan, 'mode' => $mode, 'fuel' => $fuel, 'event' => $event, 'entry' => $entry, 'fieldTiming' => $fieldTiming, 'rateRows' => $rateRows, 'screen' => true]);
?>
<link rel="stylesheet" href="<?= e(asset('vendor/dockview/dockview.css')) ?>">
<link rel="stylesheet" href="<?= e(asset('css/screen.css')) ?>">
<?php /* A link to a place on the long page (#anchor) reaches this page first: pass it on. */ ?>
<script>if (location.hash.length > 1) { location.replace(<?= json_encode(url('/strategy/' . $plan['id'], ['view' => 'sheet'])) ?> + location.hash); }</script>

<div class="flag-banner" id="flag-banner" role="status" aria-live="assertive" hidden></div>

<header class="hdr screen-head" id="hdr">
	<?= partial('strategy/_sheet_bar', ['plan' => $plan, 'mode' => $mode, 'modeName' => $modeName, 'event' => $event, 'entry' => $entry, 'telemetry' => $telemetry, 'fieldTiming' => $fieldTiming, 'zone' => $zone, 'stream' => $stream, 'screen' => true]) ?>
	<div class="screen-bar" id="screen-bar">
		<span class="focus-pick" id="focus-pick" role="group" aria-label="Focus car and comparison">
			<label>Focus <select id="focus-car" title="The car the competitor windows are about"><option value="">Our car</option></select></label>
			<label>vs <select id="focus-set" title="Which cars the focus car is compared with">
				<option value="near">2 ahead + 2 behind in class</option>
				<option value="class">Its class</option>
				<option value="field">The whole field</option>
				<option value="list">Watch list…</option>
				<option value="none">None</option>
			</select></label>
			<input id="focus-list" class="focus-list" placeholder="Cars: 12, 44, 7" title="The cars to compare with, by number" hidden>
		</span>
		<span class="sp"></span>
		<label class="screen-preset">Layout <select id="screen-preset"></select></label><span class="layout-dirty" id="screen-dirty" hidden title="This arrangement differs from the saved layout">modified</span>
		<span class="preset-note" id="screen-note" role="status" hidden><span id="screen-note-text"></span><button type="button" class="preset-note-x" id="screen-note-x" aria-label="Dismiss" title="Dismiss">×</button></span>
		<button type="button" class="btn btn-s" id="screen-reset" title="Put this layout back as the preset has it">Reset</button>
		<button type="button" class="btn btn-s" id="screen-add" title="Find, show or open a window: every window with where it is (Ctrl-K)" aria-haspopup="dialog">Windows <kbd>Ctrl K</kbd></button>
	</div>
</header>

<!-- Always there: flag, pit call, fuel, feeds, penalties (public/js/screen-alerts.js). Shrinks to icons, never closes. -->
<div class="alert-strip" id="alert-strip" role="status" aria-live="polite"></div>

<div class="screen-dock" id="screen-dock" data-dock data-popout="<?= e(url('/popout.html')) ?>"></div>
<div class="screen-phone" id="screen-phone" data-dock hidden></div>

<!-- Every window's panel, until the dock opens it -->
<div class="window-park" id="window-park" hidden>
	<?= $window('boxes') ?>
	<p class="live-fuel-note" id="live-fuel-note" data-window-part="boxes" hidden></p>
	<?= $window('timeline') ?>
	<?= $window('lap-clock') ?>
	<?= $window('tires') ?>
	<?= $window('laps') ?>
	<?= $window('laps-hint') ?>
	<?= $window('runs') ?>
	<?= $window('fuel-plan') ?>
	<?= $window('strategy') ?>
	<?= $window('pressures') ?>
	<?= $window('stops') ?>
	<?= $window('track-map') ?>
	<?= $window('field') ?>
	<?= $window('race-control') ?>
	<?= $window('flags') ?>
	<?= $window('stats') ?>
	<?= $window('plan-numbers') ?>
	<?= $window('driver-rates') ?>
	<?php if ($mode === 'race'): ?>
	<?= $window('battle') ?>
	<?= $window('gap-evolution') ?>
	<?= $window('head-to-head') ?>
	<?= $window('stints') ?>
	<?= $window('pit-cycle') ?>
	<?= $window('cars-closing') ?>
	<?= $window('pit-ghost') ?>
	<?= $window('field-map') ?>
	<?= $window('crossing-order') ?>
	<?= $window('driver-report') ?>
	<?php endif; ?>
</div>

<div class="palette" id="palette" role="dialog" aria-label="Windows" hidden>
	<input id="palette-q" placeholder="Windows: show or open one…" autocomplete="off" aria-controls="palette-list">
	<ul id="palette-list" role="listbox"></ul>
</div>
<div class="ctx-menu" id="ctx-menu" role="menu" hidden></div>

<script type="application/json" id="strategy-boot"><?= json_encode($boot, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE) ?></script>
<script src="<?= e(asset('js/fuel-anchor.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy-engine.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy-rivals.js')) ?>" defer></script>
<script src="<?= e(asset('js/inline-edit.js')) ?>" defer></script>
<script src="<?= e(asset('js/rw-menu.js')) ?>" defer></script>
<script src="<?= e(asset('js/rw-help.js')) ?>" defer></script>
<script src="<?= e(asset('js/scroll-keep.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-layout.js')) ?>" defer></script>
<script src="<?= e(asset('js/map-feed.js')) ?>" defer></script>
<script src="<?= e(asset('js/track-map-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/lap-sectors-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/lap-sectors.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-hub.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-windows.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-kit.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-outbox.js')) ?>" defer></script>
<script src="<?= e(asset('js/conflict-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/conflict-ui.js')) ?>" defer></script>
<script src="<?= e(asset('js/presence-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/fuel-press.js')) ?>" defer></script>
<script src="<?= e(asset('js/save-button.js')) ?>" defer></script>
<?php if ($stream): ?>
<script src="<?= e(asset('js/stream-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/stream.js')) ?>" defer></script>
<?php endif; ?>
<script src="<?= e(asset('js/tire-car-outline.js')) ?>" defer></script>
<script src="<?= e(asset('js/fuel-cmd.js')) ?>" defer></script>
<script src="<?= e(asset('js/window-goto.js')) ?>" defer></script>
<script src="<?= e(asset('js/card-links-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy.js')) ?>" defer></script>
<script src="<?= e(asset('js/stop-records-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/plan-inputs-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/windows/sheet-panels.js')) ?>" defer></script>
<script src="<?= e(asset('js/run-weather.js')) ?>" defer></script>
<script src="<?= e(asset('js/race-control.js')) ?>" defer></script>
<script src="<?= e(asset('js/keep-view.js')) ?>" defer></script>
<script src="<?= e(asset('js/extra-picks.js')) ?>" defer></script>
<?php if (!empty($fieldTiming)): ?>
<script src="<?= e(asset('js/rmonitor.js')) ?>" defer></script>
<script src="<?= e(asset('js/field-timing.js')) ?>" defer></script>
<?php endif; ?>
<?php if ($mode === 'race'): ?>
<script src="<?= e(asset('js/strategy-model.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy-panel.js')) ?>" defer></script>
<?php endif; ?>
<script src="<?= e(asset('js/windows/adapters.js')) ?>" defer></script>
<script src="<?= e(asset('js/screen-focus.js')) ?>" defer></script>
<script src="<?= e(asset('js/window-vs.js')) ?>" defer></script>
<?php if ($mode === 'race'): ?>
<script src="<?= e(asset('js/field-race.js')) ?>" defer></script>
<script src="<?= e(asset('js/pit-ghost-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/windows/competitors.js')) ?>" defer></script>
<?php endif; ?>
<script src="<?= e(asset('vendor/dockview/dockview-core.min.js')) ?>" defer></script>
<script src="<?= e(asset('js/screen-layouts.js')) ?>" defer></script>
<script src="<?= e(asset('js/screen-alerts.js')) ?>" defer></script>
<script src="<?= e(asset('js/screen-drag.js')) ?>" defer></script>
<script src="<?= e(asset('js/screen.js')) ?>" defer></script>
