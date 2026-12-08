<?php
/**
 * Lap clock: where the car should be on this lap (strategy.js, lap-sectors.js).
 */
?>
<div class="lap-clock" id="lap-clock" data-map-url="<?= e('/strategy/' . $plan['id'] . '/map.json') ?>" aria-label="Where the car should be on this lap" data-window="lap-clock"></div>
<?php help_begin(); ?><p class="hint">Where the car should be on this lap. Each sector is coloured as it completes.</p><ul>
	<li>Purple: our best this race for that sector.</li>
	<li>Green: within 1.5% of our usual, the median of our green laps.</li>
	<li>Amber: slower than that.</li>
	<li>The bar's fill: green on pace, amber behind, purple heading for our best lap.</li>
	<li>Sector times come from the logger's GPS crossing the turn marks on the track.</li>
	<li>No colours without a track outline, sector marks and a fresh GPS fix.</li>
	<li>Green laps only: a caution, an out-lap or a lap over 10% slow sets no best and is left uncoloured.</li>
	<li>Colours start after two green laps. Laps are counted from when this page opened.</li>
</ul><?php help_end('lap-clock-help', 'lap-clock'); ?>
