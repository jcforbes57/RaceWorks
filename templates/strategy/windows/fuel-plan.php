<?php
/**
 * Fuel plan: the start fill and the after-run figures for sessions without fuel stops.
 */
?>
<section class="fuel-plan" id="fuel-plan" aria-label="Fuel plan" data-window="fuel-plan"></section>
<?php help_begin(); ?><p class="hint">Works out the fuel to load for a session with no fuel stops, then checks it against what was used.</p><ul>
	<li>Before: est. L/lap, transit and warm-up fuel, intended laps. Blank laps means the session maximum.</li>
	<li>Max required: L/lap times the most laps the session allows, plus reserve and transit.</li>
	<li>Red: more than the tank holds. Plan a stop or fewer laps.</li>
	<li>After: pumped-out fuel and the dash level at the end give the real L/lap.</li>
	<li>Pump used: installed minus pumped out. Dash used: dash start minus dash end.</li>
	<li>Needs the session length and regular lap time in the plan.</li>
	<li>Fuel and weight boxes fill each other, using the event's fuel density.</li>
</ul><?php help_end('fuel-plan-help', 'fuel-plan'); ?>
