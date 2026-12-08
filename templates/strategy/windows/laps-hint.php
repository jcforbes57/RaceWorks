<?php
/**
 * The lap list's legend: what the columns and marks mean. Part of the Lap list window.
 */
?>
<?php if ($mode === 'race'): ?>
<?php help_begin(); ?><p class="hint">One row per lap, oldest at the top. New laps go at the bottom.</p><ul>
	<li>Italic rows on grey: the forecast to the flag, at the current burn rate and average green lap.</li>
	<li>The forecast stops at the latest lap of each stop window.</li>
	<li>Stop window: from the earliest lap that still reaches the flag to the last lap before reserve.</li>
	<li>Fuel figures are estimates from per-lap rates, until a reading corrects them.</li>
	<li>A dash reading (litres used since the last fill) is taken as fact.</li>
	<li>Used est: what the rates said.</li>
	<li>Used dash: the reading. Orange when it differs by 1 L or more.</li>
	<li>Fuel left, laps to reserve and the forecast count down from the dash figure.</li>
	<li>Added: F means full tank ticked. The added figure is then for information.</li>
	<li data-fuel="jugs"<?= ($event['fueling'] ?? 'rig') === 'jugs' ? '' : ' hidden' ?>>Added: J means from jug weights.</li>
	<li data-fuel="rig"<?= ($event['fueling'] ?? 'rig') === 'rig' ? '' : ' hidden' ?>>Added: s means from seconds plugged.</li>
	<li>Added: ? means assumed filled up.</li>
	<li>Added: ! means more went in than expected. The car used more than its per-lap rate.</li>
	<li>Untick Incl. to leave a lap out of best and average lap times.</li>
	<li>⚑ on a flag: it came from race control's flags (a flag receiver in the car).</li>
	<li>The thin line under the progress bar is the lap clock.</li>
	<li>Its dot is where the car should be on this lap.</li>
	<li>Worked out from the last lap entered and the last three laps' average under the same flag.</li>
</ul><?php help_end('laps-legend', 'laps'); ?>
<?php else: ?>
<?php help_begin(); ?><p class="hint">One row per lap, oldest at the top. New laps go at the bottom.</p><ul>
	<li>Fuel figures are estimates from per-lap rates until a reading corrects them.</li>
	<li>A dash reading is taken as fact.</li>
	<li>Tires fitted at a stop count from the next lap.</li>
	<?php if ($mode === 'practice'): ?>
	<li>Laps are grouped into runs. A pit stop ends a run.</li>
	<li>Click a run to collapse it.</li>
	<li>Details opens a run's start and end record: weather, setup changes, tire and brake temperatures, comments.</li>
	<li>Pressures are in Tire pressures.</li>
	<?php endif; ?>
	<li>Untick Incl. to leave a lap out of best and average lap times.</li>
</ul><?php help_end('laps-legend-practice', 'laps'); ?>
<?php endif; ?>
