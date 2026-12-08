<?php
/**
 * Flags & incidents: every flag from race control's flags (public/js/windows/sheet-panels.js).
 */
?>
<section class="flag-log" id="flag-log" hidden data-window="flags">
	<h2>Flags &amp; incidents</h2>
	<div class="flag-summary" id="flag-summary"></div>
	<div class="table-scroll">
		<table class="grid">
			<thead><tr><th class="num">Out at</th><th>Flag</th><th class="num">Length</th><th class="num">Laps</th></tr></thead>
			<tbody id="flag-rows"></tbody>
		</table>
	</div>
<?php help_begin(); ?><p class="hint">Every flag and incident race control sent, with when it started and how long it lasted.</p><ul>
	<li>Chips above: how many of each caution and their total time.</li>
	<li>Yellow, purple, red and black are track flags. Orange is a warning.</li>
	<li>Out at: the clock time the flag went out. Laps: the laps it covered.</li>
	<li>A pulsing red dot: still out, the length counting up.</li>
	<li>Flags from a station, a receiver or our car alone are labelled.</li>
	<li>Hidden until the first flag. Needs race control flags from the car's flag receiver.</li>
</ul><?php help_end('flags-help'); ?>
</section>
