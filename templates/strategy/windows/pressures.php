<?php
/**
 * Tire pressures: the baseline method (strategy.js).
 */
?>
<section class="tire-pressures" id="tire-pressures" aria-label="Tire pressures" data-window="pressures"></section>
<?php help_begin(); ?><p class="hint">Cold start pressures, hot readings at each stop, and a suggested new baseline for every corner.</p><ul>
	<li>Start: tire, track and air temperatures, then baseline, actual cold and hot target per corner.</li>
	<li>Corrected: the baseline moved for the tire and track temperature.</li>
	<li>New: the suggested baseline, worked out from the last hot reading and its target.</li>
	<li>Hot-equivalent adds back what was bled at earlier stops. Growth is hot minus baseline.</li>
	<li>Red: under the legal minimum (cold, hot or suggested). Limits come from Settings.</li>
	<li>Stops: log hot, bled-to and average temperature per corner, at a stop or now.</li>
	<li>A corner with new tires starts over at the next stop.</li>
</ul><?php help_end('pressures-help', 'pressures'); ?>
