/*
 * rw-units.js: a stored figure in the team's units, as text. Fuel is stored in litres, pressure in kPa
 * and temperature in °C; boot.units says what the team reads them in.
 *
 *   var Units = RWUnits.create(boot.units, density);   // density: kg per litre, for weights
 *   Units.fuel(37.85) → '10.0' (gal); Units.weight(10) → '16.42'; Units.pressure(206.84) → '30.00' (psi)
 *
 * The run sheet (sheet-kit.js), the checklist and the fuel plan window write with it.
 * Tested by `node tests/rw-units.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWUnits = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	// Pressures to the gauge's resolution: psi 0.01 (the baseline method works in hundredths), bar 0.001, kPa 0.1.
	var P_DECIMALS = { psi: 2, bar: 3, kPa: 1 };

	function blank(v) { return v === null || v === undefined || !isFinite(v); }

	function create(U, density) {
		return {
			/** Litres in the team's fuel unit, to 0.1. */
			fuel: function (litres) { return blank(litres) ? '' : (litres / U.litresPerUnit).toFixed(1); },
			/** The weight of that many litres in the team's weight unit, to 0.01. */
			weight: function (litres) { return blank(litres) || blank(density) ? '' : (litres * density / U.kgPerUnit).toFixed(2); },
			/** kPa in the team's pressure unit, to the gauge's resolution. */
			pressure: function (kpa) { return blank(kpa) ? '' : (kpa / U.kpaPerUnit).toFixed(P_DECIMALS[U.pressure] === undefined ? 2 : P_DECIMALS[U.pressure]); }
		};
	}

	return { P_DECIMALS: P_DECIMALS, create: create };
});
