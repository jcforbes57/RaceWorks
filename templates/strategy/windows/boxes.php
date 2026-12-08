<?php
/**
 * Summary (the header boxes): Race, Stops, Fuel, Driver, Pace, Gaps (race) or the session read-out (strategy.js and sheet-layout.js draw them).
 */
?>
<div class="readout mode-<?= e($mode) ?><?= $mode === 'race' ? ' panels' : '' ?>" id="readout" aria-live="polite" data-window="boxes"></div>
<?php help_begin(); ?><p class="hint">The race at a glance: clock, next stop, fuel, driver time, pace, tires and class gaps.</p><ul>
	<li>Race: time to go from live timing; "our clock" when there is none.</li>
	<li>Stops: laps to the last lap of the next pit window, with its clock time. Orange assumes a caution.</li>
	<li>Fuel: litres left and laps to reserve, green, yellow or red by the plan's limits.</li>
	<li>Driver: time in the car against the max, red once over. Only with a max drive time set.</li>
	<li>Pace: last lap, average green lap, best lap and the stint clock.</li>
	<li>Tires: laps on the set now.</li>
	<li>Gaps: class place, the car ahead (▲) and behind (▼). Green is good for us, red is bad. Needs live timing.</li>
	<li>Figures link to their window or setting. Click one to open it.</li>
	<li>Refuelled now: tells the bridge the car was just refuelled. Dash used restarts at 0 on the next lap.</li>
	<li>Undo refuel: takes back the last refuel. Dash used goes back and its stop is unticked.</li>
	<li>Refuelled now and Undo refuel sit in the Fuel card and the ⋯ menu, with telemetry and edit rights.</li>
	<li>Practice and qualifying show lap and fuel figures instead. Cards... hides or reorders them.</li>
</ul><?php help_end('boxes-help', 'boxes'); ?>
