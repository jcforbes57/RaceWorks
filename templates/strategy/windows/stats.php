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
		<li>Drive time: their race lap times added up. Pace laps are not counted.</li>
		<li>Longest stretch: most time in the car without getting out. Pace laps count.</li>
		<li>A fuel stop where the driver stays in does not break a stretch.</li>
		<li>In car now: the current driver's stretch, under the max drive time rule (as the Driver time card).</li>
		<li>A pit row is the driver getting in. A known stop time splits the lap there.</li>
		<li>The part of a split lap before the stop goes to the driver getting out.</li>
		<li>Avg green: leaves out yellow, pace, in- and out-laps.</li>
		<li><?= e($fuel) ?>/lap: measured, never the planned rate.</li>
		<li>It comes from fuel put back at a full-to-full stop, or the latest dash reading in a stint.</li>
		<li>That rate is shared across the laps driven in the stint, pace laps too.</li>
		<li>Laps measured: how many laps that covers.</li>
		<li>Suggested columns (driver fuel rates): measured from pairs of dash readings in a stint under one flag.</li>
		<li>A suggestion needs 2 pairs and 8 laps.</li>
		<li>More than 20% from the measured figure: marked "check".</li>
		<li>Suggestions only: Use puts one in the driver's rate box, and Save rates applies it.</li>
	</ul><?php help_end('stats-help'); ?>
</section>
