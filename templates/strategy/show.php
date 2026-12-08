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
// Each panel is a window partial (templates/strategy/windows/), shared with the control screen.
$window = fn (string $id): string => partial('strategy/windows/' . $id, ['plan' => $plan, 'mode' => $mode, 'fuel' => $fuel, 'event' => $event, 'entry' => $entry, 'fieldTiming' => $fieldTiming, 'rateRows' => $rateRows, 'screen' => false]);
?>

<!-- The slim line that stays at the top of the screen once the header has scrolled away (strategy.js fills it) -->
<div class="pinned" id="pinned" aria-label="Race summary" hidden></div>

<div class="hdr" id="hdr">
	<?= partial('strategy/_sheet_bar', ['plan' => $plan, 'mode' => $mode, 'modeName' => $modeName, 'event' => $event, 'entry' => $entry, 'telemetry' => $telemetry, 'fieldTiming' => $fieldTiming, 'zone' => $zone, 'stream' => $stream, 'screen' => false]) ?>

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
<?php if (!empty($fieldTiming)): ?>
<script src="<?= e(asset('js/rmonitor.js')) ?>" defer></script>
<script src="<?= e(asset('js/keep-view.js')) ?>" defer></script>
<script src="<?= e(asset('js/field-timing.js')) ?>" defer></script>
<?php endif; ?>
<?php if ($mode === 'race'): ?>
<script src="<?= e(asset('js/strategy-model.js')) ?>" defer></script>
<script src="<?= e(asset('js/strategy-panel.js')) ?>" defer></script>
<?php endif; ?>
<script src="<?= e(asset('js/windows/adapters.js')) ?>" defer></script>
<script src="<?= e(asset('js/sheet-page.js')) ?>" defer></script>
