<?php
/**
 * Stats: per driver and overall, from laps actually run (public/js/windows/sheet-panels.js).
 */
?>
<section class="race-stats" data-window="stats">
	<h2>Stats</h2>
	<div class="table-scroll">
	<table class="grid stats-grid">
		<thead><tr><th>Driver</th><th class="num">Laps</th><th class="num">Drive time</th><th class="num">Longest stretch</th><th class="num">In car now</th><th class="num">Best lap</th><th class="num">Avg green</th><th class="num"><?= e($fuel) ?>/lap</th><th class="num">Laps measured</th></tr></thead>
		<tbody id="stats-body"></tbody>
	</table>
	</div>
	<p class="empty" id="stats-empty">No laps yet.</p>
	<?php help_begin(); ?><p class="hint">Each driver's totals, from the laps actually run.</p><ul>
		<li>Drive time: their lap times added up. Pace laps are not counted.</li>
		<li>Longest stretch: most time in the car without getting out. Pace laps count.</li>
		<li>In car now: the current driver's stretch, against the max drive time.</li>
		<li>A stop where the driver stays in does not break a stretch.</li>
		<li>A known stop time splits the pit lap.</li>
		<li>The part before the stop goes to the driver getting out.</li>
		<li>Avg green: leaves out yellow, pace, in and out laps.</li>
		<li><?= e($fuel) ?>/lap: measured from a full-to-full stop or the dash, never the plan.</li>
		<li>Laps measured: how many laps that rate covers.</li>
		<li>Suggested columns need 2 dash pairs and 8 laps under one flag.</li>
		<li>"check": more than 20% from the measured figure.</li>
		<li>Suggestions only: Use fills the box, Save rates applies it.</li>
	</ul><?php help_end('stats-help'); ?>
</section>
