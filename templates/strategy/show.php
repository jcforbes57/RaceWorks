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
<?= partial('strategy/_scripts', ['part' => 'body', 'page' => 'sheet', 'mode' => $mode, 'stream' => $stream, 'fieldTiming' => $fieldTiming]) ?>
