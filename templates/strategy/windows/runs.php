<?php
/**
 * Practice runs: the run record (practice sheets only).
 */
?>
<?php if ($mode === 'practice'): ?>
<section class="run-panel" id="run-panel" aria-live="polite" data-window="runs"></section>
<?php help_begin(); ?><p class="hint">Notes and readings for the run selected in the Lap list.</p><ul>
	<li>A run is the laps between two pit stops.</li>
	<li>Start: weather and set-up changes. End: hot pressures, bleeds, temperatures and brake temperatures per corner.</li>
	<li>Comments: free text for the run.</li>
	<li>Cold pressures and the baseline method are in Tire pressures.</li>
	<li>Save run N keeps it.</li>
	<li>A run with notes shows "notes ✓" in the Lap list.</li>
</ul><?php help_end('runs-help', 'runs'); ?>
<?php endif; ?>
