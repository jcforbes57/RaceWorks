/*
 * strategy-util.js: the strategy engine's small shared helpers (strategy-engine.js and its parts).
 *
 * num reads a typed value as a number (blank: null); fmtMs and parseMs write and read lap times;
 * median is the middle of a list and mostOf its commonest value; FUEL_BANDS are the default colour bands for fuel
 * left and laps to reserve (a plan's own thresholds replace them). Pure: node tests/strategy-engine.test.js covers them through RWStrategy.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./rw-time.js'));
	} else {
		root.RWStrategyUtil = factory(root.RWTime);
	}
})(typeof self !== 'undefined' ? self : this, function (Time) {
	'use strict';

	function num(v) {
		if (v === null || v === undefined || v === '') {
			return null;
		}
		var n = Number(v);
		return isFinite(n) ? n : null;
	}

	/** Milliseconds as a lap time ("1:35.500", "0:01:35.500" with withHours): RWTime.lap. */
	function fmtMs(ms, withHours, decimals) {
		return Time.lap(ms, decimals, withHours);
	}

	/** A typed time ("1:35.500", "95.5", phone-pad "1.35.500") as milliseconds, or null: RWTime.parse. Server twin: Time::parseDuration. */
	function parseMs(text) {
		return Time.parse(text);
	}

	/** The value that comes up most often in a list (a stint's driver, its tire set), blanks skipped; a tie goes to the one that reached the count first. null for none. */
	function mostOf(list) {
		var count = {}, best = null;
		(list || []).forEach(function (v) {
			if (v === null || v === undefined || v === '') { return; }
			var k = String(v);
			count[k] = (count[k] || 0) + 1;
			if (best === null || count[k] > count[String(best)]) { best = v; }
		});
		return best;
	}

	/** Median of a list of numbers (null for an empty list). */
	function median(list) {
		if (!list.length) {
			return null;
		}
		var a = list.slice().sort(function (x, y) { return x - y; });
		var m = a.length >> 1;
		return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
	}

	/** Fuel left (litres) and laps to reserve at or under which a figure turns amber (warn) and red (danger). */
	var FUEL_BANDS = { fuelWarn: 20, fuelDanger: 10, lapsWarn: 10, lapsDanger: 5 };

	return {
		FUEL_BANDS: FUEL_BANDS,
		num: num,
		fmtMs: fmtMs,
		parseMs: parseMs,
		median: median,
		mostOf: mostOf
	};
});
