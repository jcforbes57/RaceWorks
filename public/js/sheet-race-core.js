/*
 * sheet-race-core.js: the run sheet's lap clock rules, from the rows alone (sheet-race.js passes in the rest).
 *
 *   RWSheetRace.expectedLapMs(rows, flag, paceMs)  the next lap's expected time under a flag
 *   RWSheetRace.crossingMsOf(row, greenMs)          when a real lap ended
 *   RWSheetRace.lastCrossingMs(rows, greenMs)       when the last real lap ended
 *   RWSheetRace.FLAG_GROUP                          sheet flag letter → the group its laps are timed in
 *
 * Tested by `node tests/sheet-race-core.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWSheetRace = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var FLAG_GROUP = { G: 'green', Y: 'yellow', GY: 'yellow', YG: 'yellow', R: 'red', B: 'black', P: 'pace' };

	/**
	 * The last three timed laps under the flag's group, newest weighted most (3, 2, 1). Pit laps, out-laps, excluded and
	 * predicted rows don't count. With none, paceMs (the plan's pace), or null.
	 */
	function expectedLapMs(rows, flag, paceMs) {
		var group = FLAG_GROUP[flag] || 'green';
		var picks = [];
		for (var i = rows.length - 1; i >= 0 && picks.length < 3; i--) {
			var r = rows[i];
			var outLap = i > 0 && rows[i - 1].isPit;
			if (r.predicted || r.isPit || outLap || r.excluded || !r.lap_ms) { continue; }
			if ((FLAG_GROUP[r.flag] || 'green') === group) { picks.push(Number(r.lap_ms)); }
		}
		if (!picks.length) { return paceMs || null; }
		var weights = [3, 2, 1];
		var sum = 0, wsum = 0;
		picks.forEach(function (ms, k) { sum += ms * weights[k]; wsum += weights[k]; });
		return sum / wsum;
	}

	/**
	 * When a real lap ended. With the green flag time set, the lap times added up from it, when they come within a
	 * minute of when the lap was typed (or nothing was typed); otherwise when it was typed. A pace lap is always
	 * when it was typed.
	 */
	function crossingMsOf(row, greenMs) {
		var typed = row.entered_ms ? Number(row.entered_ms) : null;
		if (greenMs && !row.isPace) {
			var byTimes = greenMs + row.elapsedMs;
			if (!typed || Math.abs(byTimes - typed) < 60000) { return byTimes; }
		}
		return typed;
	}

	/** When the last real (not predicted) lap ended, or null before the first. */
	function lastCrossingMs(rows, greenMs) {
		var real = rows.filter(function (r) { return !r.predicted; });
		return real.length ? crossingMsOf(real[real.length - 1], greenMs) : null;
	}

	return { FLAG_GROUP: FLAG_GROUP, expectedLapMs: expectedLapMs, crossingMsOf: crossingMsOf, lastCrossingMs: lastCrossingMs };
});
