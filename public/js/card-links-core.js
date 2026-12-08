/*
 * card-links-core.js: where each figure on the Summary cards links to. A window id is a window of the control
 * screen (screen-layouts.js lists them all); a field is a field of the plan's settings form.
 *
 *   CardLinks.window.raceLap -> 'laps'
 *
 * Tested by `node tests/card-links.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.CardLinks = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';
	return {
		window: {
			raceLap: 'laps', raceNote: 'race-control',
			stopsHeadline: 'stops', stopsWindow: 'pit-cycle',
			fuelRates: 'driver-rates',
			driverName: 'driver-report',
			paceLast: 'laps', paceAvg: 'stats', paceBest: 'laps', paceStint: 'stints',
			tiresLaps: 'stints', tiresSet: 'pressures',
			gapsPosition: 'field', gapsCar: 'battle'
		},
		field: { jugSize: 'jug_fill_l', maxDrive: 'max_drive_ms' }
	};
});
