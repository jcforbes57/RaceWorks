<?php
/**
 * Summary (the header boxes): Race, Stops, Fuel, Driver, Pace, Gaps (race) or the session read-out (strategy.js and sheet-layout.js draw them).
 */
?>
<div class="readout mode-<?= e($mode) ?><?= $mode === 'race' ? ' panels' : '' ?>" id="readout" aria-live="polite" data-window="boxes"></div>
