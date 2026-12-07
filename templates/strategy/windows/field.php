<?php
/**
 * Field: the live field from Race Monitor (rmonitor.js, field-timing.js). $fieldTiming: its boot, or null.
 */
?>
<?php if (!empty($fieldTiming)): ?>
<!-- The field, live from Race Monitor (public/js/rmonitor.js + field-timing.js) -->
<section class="field-timing" id="field-timing" aria-live="polite" data-window="field">
	<div class="ft-head">
		<h2>Field</h2>
		<span class="ft-status muted small" id="ft-status">Looking for a live session on Race Monitor…</span>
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
