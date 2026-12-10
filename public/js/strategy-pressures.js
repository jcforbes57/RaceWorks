/*
 * strategy-pressures.js: tire pressure logging for the strategy engine (strategy-engine.js re-exports these as RWStrategy).
 *
 * Whether a stint end has a reading, which run a new reading belongs to, and the cold-pressure method.
 * Pure: node tests/strategy-engine.test.js.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./strategy-util.js'));
	} else {
		root.RWStrategyPressures = factory(root.RWStrategyUtil);
	}
})(typeof self !== 'undefined' ? self : this, function (Util) {
	'use strict';
	var num = Util.num;

	/**
	 * Whether a run's end record has pressure readings taken at its stop: hot,
	 * bled-to or average temperature at any corner, or air / track temperature.
	 */
	function hasPressureReading(end, positions) {
		end = end || {};
		var has = function (v) { return v !== undefined && v !== null && v !== ''; };
		var w = end.weather || {};
		if (has(w.air_c) || has(w.track_c)) { return true; }
		return positions.some(function (pos) {
			var h = (end.hot || {})[pos] || {};
			return has(h.kpa) || has(h.avg_c) || has((end.bled || {})[pos]);
		});
	}
	/**
	 * Which stops the Tire pressures panel lists and what "Log pressures" offers.
	 * runs: [{ afterLapId, endLapId, ... }]; hasReading(run) says a run has a
	 * saved measurement; open: {key: true} for forms opened for editing or logging.
	 * Returns { saved: runs with a measurement, forms: runs whose entry form is open
	 * (saved or new), choices: runs without a measurement and no form open,
	 * defaultKey: the latest such stop, else the run still out, else null }.
	 */
	function runKeyOf(run) { return run.afterLapId || 'first'; }
	function pressureLogChoices(runs, hasReading, open) {
		open = open || {};
		var saved = [], forms = [], choices = [];
		runs.forEach(function (run) {
			var has = hasReading(run);
			if (has) { saved.push(run); }
			if (open[runKeyOf(run)]) { forms.push(run); } else if (!has) { choices.push(run); }
		});
		var stops = choices.filter(function (r) { return r.endLapId; });
		var pick = stops.length ? stops[stops.length - 1] : choices[choices.length - 1];
		return { saved: saved, forms: forms, choices: choices, defaultKey: pick ? runKeyOf(pick) : null };
	}
	/**
	 * The baseline tire pressure method (from the team's tire workbooks).
	 *
	 * Pressures in kPa, temperatures in °C; the method's two constants are
	 * defined in psi and °F and converted here:
	 *   0.06 psi per °F of tire temperature   (tires warmer than the baseline
	 *                                          tire temp need more pressure)
	 *   1 psi per 20 °F of track temperature  (a hotter track adds growth,
	 *                                          so start lower)
	 *
	 * corrected start = baseline + 0.06 × (tire − base tire) − (track − base track) / 20
	 * hot equivalent  = last hot reading + every bleed before it (the air let
	 *                   out at earlier stops is added back)
	 * growth          = hot equivalent − baseline
	 * suggested new baseline
	 *                 = baseline + (hot target − hot equivalent) × baseline / hot equivalent
	 *                   (the workbook's ((target − growth) − baseline) × baseline / (baseline + growth) + baseline:
	 *                   the error scaled by base:hot instead of 1:1)
	 *
	 * A corner whose tire is changed at a stop starts over from the next run:
	 * readings before the change were on the old tire.
	 *
	 * opts: { positions, baseTireC, baseTrackC, coldMinFront, coldMinRear, hotMin,
	 *         start: { baseline, target, actual: {pos: kPa}, tire_c, track_c },
	 *         stops: [{ label, hot: {pos: kPa}, bled: {pos: kPa}, changed: {pos: true} }] }
	 */
	var KPA_PER_PSI = 6.894757293;
	var TIRE_KPA_PER_C = 0.06 * KPA_PER_PSI * 9 / 5;
	var TRACK_KPA_PER_C = KPA_PER_PSI * 9 / 5 / 20;
	function pressureMethod(opts) {
		var st = opts.start || {};
		var out = {};
		(opts.positions || []).forEach(function (pos) {
			var front = pos.charAt(0) === 'F';
			var baseline = num(st.baseline && st.baseline[pos]);
			var target = num(st.target && st.target[pos]);
			var actual = num(st.actual && st.actual[pos]);
			var c = { baseline: baseline, target: target, actual: actual, corrected: null, stops: [],
				lastHot: null, bleed: 0, hotEq: null, growth: null, suggested: null, warnings: [] };
			if (baseline !== null) {
				var corr = baseline;
				if (num(st.tire_c) !== null && num(opts.baseTireC) !== null) { corr += TIRE_KPA_PER_C * (num(st.tire_c) - num(opts.baseTireC)); }
				if (num(st.track_c) !== null && num(opts.baseTrackC) !== null) { corr -= TRACK_KPA_PER_C * (num(st.track_c) - num(opts.baseTrackC)); }
				c.corrected = corr;
			}
			// Walk the stops: only those since this corner's last tire change count.
			var chain = [];
			(opts.stops || []).forEach(function (stop, i) {
				var hot = num(stop.hot && stop.hot[pos]);
				var bled = num(stop.bled && stop.bled[pos]);
				c.stops.push({ hot: hot, bled: bled, delta: hot !== null && bled !== null ? bled - hot : null });
				chain.push({ hot: hot, bled: bled });
				if (stop.changed && stop.changed[pos]) {
					chain = [];   // a new tire from here on
					c.restartedAfter = i;
				}
			});
			var lastIdx = -1;
			chain.forEach(function (x, i) { if (x.hot !== null) { lastIdx = i; } });
			if (lastIdx >= 0) {
				var addedBack = 0;
				chain.forEach(function (x, i) {
					var d = x.hot !== null && x.bled !== null ? x.hot - x.bled : 0;
					if (i < lastIdx) { addedBack += d; }
					c.bleed += d;
				});
				c.lastHot = chain[lastIdx].hot;
				c.hotEq = c.lastHot + addedBack;
				if (baseline !== null) {
					c.growth = c.hotEq - baseline;
					if (target !== null && c.hotEq > 0) {
						c.suggested = baseline + (target - c.hotEq) * baseline / c.hotEq;
					}
				}
			}
			var coldMin = num(front ? opts.coldMinFront : opts.coldMinRear);
			if (coldMin !== null && actual !== null && actual < coldMin - 1e-9) { c.warnings.push('cold'); }
			if (coldMin !== null && c.suggested !== null && c.suggested < coldMin - 1e-9) { c.warnings.push('suggested'); }
			var hotMin = num(opts.hotMin);
			if (hotMin !== null && c.stops.some(function (x) { return x.hot !== null && x.hot < hotMin - 1e-9; })) { c.warnings.push('hot'); }
			out[pos] = c;
		});
		return out;
	}

	return {
		hasPressureReading: hasPressureReading,
		pressureLogChoices: pressureLogChoices,
		pressureMethod: pressureMethod
	};
});
