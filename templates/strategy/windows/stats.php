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
	<?php help_begin(); ?><p class="hint">Drive time is the driver's race lap times added up (pace laps not counted). Longest stretch is the most time in the car without getting out, and In car now the current driver's: fuel stops where the driver stays in don't break a stretch, and pace laps count (the max drive time rule, as the Driver time card). A pit row is the driver getting in; when the stop's time is known the lap is split at it, the part before the stop going to the driver getting out. Avg green leaves out yellow, pace, in- and out-laps. <?= e($fuel) ?>/lap is measured, never the planned rate: from fuel put back in at a full-to-full stop, or the latest dash reading in a stint, shared across the laps driven in it (pace laps included, since they burn fuel). Laps measured is how many laps that covers. The suggested columns in the driver fuel rates table are measured from pairs of dash readings in a stint with the same flag on every lap between (at least 2 pairs and 8 laps in total; one more than 20% from the measured figure is marked "check"); they are suggestions only: Use puts one in the driver's rate box, and Save rates applies it.</p><?php help_end('stats-help'); ?>
</section>
