<?php
/**
 * Stops: what was done and read at each stop (public/js/windows/sheet-panels.js).
 */
?>
<section class="stops-log" id="stops-log" hidden data-window="stops">
	<h2>Stops</h2>
	<div id="stops-list"></div>
<?php help_begin(); ?><p class="hint">One row per pit stop, newest first.</p><ul>
	<li>Lap and Driver (in to out) link to the Lap list and the Driver report.</li>
	<li>Flag: Caution or Green on the pit lap.</li>
	<li>Total: pit lane in to out, from Red Mist. Blank without official pit times.</li>
	<li>Stationary: time stood still, from telemetry. Blank without a logged stop.</li>
	<li>Fuel: litres added. ~ means assumed or estimated from seconds plugged.</li>
	<li>Tires: the corners changed, with the set. A dash means none changed.</li>
	<li>Click a row for readings, setup changes and notes.</li>
</ul><?php help_end('stops-help'); ?>
</section>
