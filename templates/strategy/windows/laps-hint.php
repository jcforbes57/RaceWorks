<?php
/**
 * The lap list's legend: what the columns and marks mean. Part of the Lap list window.
 */
?>
<?php if ($mode === 'race'): ?>
<?php help_begin(); ?><p class="hint">One row per lap, oldest at the top. New laps go at the bottom.</p><ul>
	<li>Italic grey rows: the forecast to the flag at the current burn rate.</li>
	<li>The forecast stops at the latest lap of each stop window.</li>
	<li>Stop window: earliest lap that still reaches the flag, to the last lap before reserve.</li>
	<li>Fuel figures are estimates until a dash reading corrects them.</li>
	<li>Used est: what the rates said.</li>
	<li>Used dash: the reading. Orange when 1 L or more apart.</li>
	<li>Fuel left, laps to reserve and the forecast count down from the dash figure.</li>
	<li>Added F: full tank ticked, so the figure is for information.</li>
	<li data-fuel="jugs"<?= ($event['fueling'] ?? 'rig') === 'jugs' ? '' : ' hidden' ?>>Added J: from jug weights.</li>
	<li data-fuel="rig"<?= ($event['fueling'] ?? 'rig') === 'rig' ? '' : ' hidden' ?>>Added s: from seconds plugged.</li>
	<li>Added ?: assumed filled up. !: more went in than the car's rate expected.</li>
	<li>Untick Incl. to leave a lap out of best and average lap times.</li>
	<li>⚑ on a flag: it came from the car's flag receiver.</li>
	<li>The line under the progress bar is the lap clock.</li>
	<li>Its dot is where the car should be now.</li>
</ul><?php help_end('laps-legend', 'laps'); ?>
<?php else: ?>
<?php help_begin(); ?><p class="hint">One row per lap, oldest at the top. New laps go at the bottom.</p><ul>
	<li>Fuel figures are estimates from per-lap rates until a reading corrects them.</li>
	<li>A dash reading is taken as fact.</li>
	<li>Tires fitted at a stop count from the next lap.</li>
	<?php if ($mode === 'practice'): ?>
	<li>Laps are grouped into runs. A pit stop ends a run.</li>
	<li>Click a run to collapse it.</li>
	<li>Details opens a run's start and end record.</li>
	<li>It holds weather, setup changes, temperatures and comments.</li>
	<li>Pressures are in Tire pressures.</li>
	<?php endif; ?>
	<li>Untick Incl. to leave a lap out of best and average lap times.</li>
</ul><?php help_end('laps-legend-practice', 'laps'); ?>
<?php endif; ?>
