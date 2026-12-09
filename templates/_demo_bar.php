<?php
/** The demo's mark on every page (config 'demo.enabled', set only by bin/demo): this is a replay, not a live race. */
if (config('demo.enabled', false) === true): ?>
	<div class="demo-bar" role="note"><b>DEMO</b> A replay of WRL @ COTA 2026 (Red Mist timing and our car's telemetry as recorded), not a live race.</div>
<?php endif; ?>
