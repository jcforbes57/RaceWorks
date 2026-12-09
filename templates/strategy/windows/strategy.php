<?php
/**
 * Strategy (race sheets): driver choice, tire wear, tires now?, fuel save?, and Rivals, which is its own window on the control screen.
 */
?>
<?php if ($mode === 'race'): ?>
<!-- Strategy: driver choice, tire wear, tires now?, fuel save?, rivals (public/js/strategy-model.js + strategy-panel.js), collapsed by default -->
<details class="plan-details strategy-panel" id="strategy-panel" data-window="strategy">
	<summary>Strategy <span class="muted small" id="sp-status"></span></summary>
	<h3>Driver choice</h3>
	<div id="sp-drivers"></div>
	<h3>Tire degradation</h3>
	<div class="sp-chart" id="sp-chart"></div>
	<h3>Tires now?</h3>
	<div id="sp-tires-now"></div>
	<h3>Fuel save to skip a stop?</h3>
	<div id="sp-fuel-save"></div>
	<h3 id="strategy-rivals-h" data-window-part="rivals">Rivals</h3>
	<div id="strategy-rivals" data-window="rivals"><p class="empty">Rivals analysis appears here when it is available.</p></div>
</details>
<?php endif; ?>
