<?php
/**
 * Timeline: race time to the flag, flags, stops and stop windows (strategy.js).
 */
?>
<div class="tl race-bar" id="race-bar" aria-label="Race progress and fuel stop windows" data-window="timeline"></div>
<?php help_begin(); ?><p class="hint">The whole race on a time axis, from the start to the projected flag.</p><ul>
	<li>White line: now. Green fill: race run so far.</li>
	<li>Yellow and red bands: caution and red-flag laps. Striped: the lap in progress.</li>
	<li>Orange tick: a stop made. Orange box: a stop window, brighter for the next one.</li>
	<li>A red outline on a window: the driver hits max drive time before that stop.</li>
	<li>Thin lines mark each hour of race time.</li>
	<li>Text below: lap, run time, time left and fuel burn per lap.</li>
</ul><?php help_end('timeline-help', 'timeline'); ?>
