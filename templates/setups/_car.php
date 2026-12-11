<?php
/**
 * A generic car seen from above, nose up, for the printed setup sheet: body, cockpit, wheels, splitter and wing.
 * Deliberately no make or model: the sheet is for any car.
 */
?>
<svg class="setup-car" viewBox="0 0 200 420" preserveAspectRatio="xMidYMid meet" role="img" aria-label="The car from above, front at the top">
	<g class="setup-car-wheels">
		<rect x="14" y="62" width="30" height="68" rx="7"/>
		<rect x="156" y="62" width="30" height="68" rx="7"/>
		<rect x="12" y="282" width="32" height="74" rx="7"/>
		<rect x="156" y="282" width="32" height="74" rx="7"/>
	</g>
	<path class="setup-car-body" d="M100 14 C 136 14 160 26 164 54 L 168 140 C 172 170 172 250 168 280 L 166 370 C 164 396 140 404 100 404 C 60 404 36 396 34 370 L 32 280 C 28 250 28 170 32 140 L 36 54 C 40 26 64 14 100 14 Z"/>
	<path class="setup-car-line" d="M48 30 C 70 22 130 22 152 30"/>
	<path class="setup-car-glass" d="M60 150 C 80 138 120 138 140 150 L 134 196 C 112 190 88 190 66 196 Z"/>
	<path class="setup-car-glass" d="M70 290 C 90 296 110 296 130 290 L 136 320 C 112 326 88 326 64 320 Z"/>
	<rect class="setup-car-line" x="70" y="204" width="60" height="78" rx="10"/>
	<circle class="setup-car-line" cx="100" cy="232" r="11"/>
	<rect class="setup-car-wing" x="26" y="382" width="148" height="14" rx="3"/>
	<path class="setup-car-line" d="M70 382 L 74 360 M130 382 L 126 360"/>
	<text class="setup-car-dir" x="100" y="52" text-anchor="middle">FRONT</text>
</svg>
