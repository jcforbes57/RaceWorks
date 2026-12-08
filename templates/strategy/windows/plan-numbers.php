<?php
/**
 * Plan numbers (race sheets): the plan before the race (public/js/windows/sheet-panels.js).
 */
?>
<?php if ($mode === 'race'): ?>
<details class="plan-details" data-window="plan-numbers">
	<summary>Plan numbers (before the race)</summary>
	<div class="readout" id="plan-summary"></div>
	<?php help_begin(); ?><p class="hint">What the plan settings add up to before the race starts.</p><ul>
		<li>Laps and time per tank: usable fuel over the plan's green L/lap.</li>
		<li>Est. total laps, fuel and distance: for the whole race.</li>
		<li>Fuel stops: whole tanks needed beyond the start fill, with the exact tanks in brackets.</li>
		<li>Planned stops: the fuel stops or the rules' required stops, whichever is more.</li>
		<li>Full fill: seconds on the rig to fill an empty tank. Blank without a fill time in the plan.</li>
		<li>Jugs events add fuel per jug and where that figure came from.</li>
		<li>"set by" links open the setting a figure comes from. Change the numbers there.</li>
	</ul><?php help_end('plan-numbers-help', 'plan-numbers'); ?>
</details>
<?php endif; ?>
