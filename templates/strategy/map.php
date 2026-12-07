<?php
/**
 * The track map on its own (the run sheet's Pop out): the same panel, full
 * size, with the field from live timing (Red Mist or Race Monitor) read here too (field-timing.js,
 * hidden), since the map places the other cars from it. This page never
 * sends laps to the server (the run sheet does).
 */
?>
<?= partial('strategy/_track_map', ['plan' => $plan, 'event' => $event, 'full' => true, 'car' => $fieldTiming['car'] ?? $car]) ?>
<?php if (!empty($fieldTiming)): ?>
<section class="field-timing" id="field-timing" hidden>
	<span id="ft-status"></span>
	<div id="ft-us"></div>
	<table id="ft-table" hidden><tbody id="ft-rows"></tbody></table>
	<script type="application/json" id="field-timing-boot"><?= json_encode($fieldTiming, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?></script>
</section>
<script src="<?= e(asset('js/strategy-engine.js')) ?>" defer></script>
<script src="<?= e(asset('js/rmonitor.js')) ?>" defer></script>
<script src="<?= e(asset('js/msgpack.js')) ?>" defer></script>
<script src="<?= e(asset('js/redmist.js')) ?>" defer></script>
<script src="<?= e(asset('js/timing-source.js')) ?>" defer></script>
<script src="<?= e(asset('js/field-timing.js')) ?>" defer></script>
<?php endif; ?>
