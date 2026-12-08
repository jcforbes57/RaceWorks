/*
 * stop-records-core.js: one record per completed pit stop, for the Stops
 * window (public/js/windows/sheet-panels.js). No page, no network.
 *
 *   StopRecords.stopRecords(rows, runs, opts) -> newest first:
 *     { kind: 'stop', no, lap, lapId, driverIn, driverOut,
 *       flag: { caution, raw }, totalS, totalWhy, stationaryS, stationaryWhy,
 *       fuel: { litres, basis } | null, tires: { corners, all, setId, fitted, before } | null,
 *       end, cold, setup, notes }
 *     { kind: 'end', lap, end }          the open run's readings, only when it has some
 *
 *   rows  RWStrategy.forecast/compute rows (predicted rows are skipped)
 *   runs  summary.runs of the same result
 *   opts.records  the saved run records ([{after_lap_id, data}], the sheet view's "runs")
 *   opts.official Red Mist's pit report for our car: [{ lap, endLap, inMs, outMs, durationMs }] (pit lane time)
 *
 * fuel.basis: 'typed' (typed or weighed), 'reading' (from the fuel in the car),
 * 'plugged' (estimated from seconds plugged in), 'assumed' (a full tank assumed).
 * A missing time has a why: 'no telemetry', 'no official pit in/out times'.
 *
 * Tested by `node tests/stop-records.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(require('./strategy-engine.js')); } else { root.StopRecords = factory(root.RWStrategy); }
})(typeof self !== 'undefined' ? self : this, function (S) {
	'use strict';

	var MACHINE_NOTES = /^(refuel detected|pit stop at .* waits: .*)$/i;

	function num(x) { return x === null || x === undefined || x === '' || isNaN(Number(x)) ? null : Number(x); }

	/** The saved record of the run that starts after the lap `afterLapId` (null: run 1). */
	function runRecord(records, afterLapId) {
		var key = afterLapId || null;
		for (var i = 0; i < (records || []).length; i++) {
			if ((records[i].after_lap_id || null) === key) { return records[i].data || {}; }
		}
		return null;
	}

	/** True when the end-of-run record holds any hot, bled or brake reading. */
	function hasEndReadings(end) {
		return !!end && ['hot', 'bled', 'brakes'].some(function (k) { return end[k] && Object.keys(end[k]).length > 0; });
	}

	/** The corners a stop changed, in the order of `positions`, or null when no tires were fitted. */
	function tiresFitted(st, positions, before) {
		if (!st || !st.tires) { return null; }
		var corners = positions.filter(function (pos) { return st.tires[pos]; });
		if (!corners.length) { return null; }
		return { corners: corners, all: corners.length === positions.length, setId: st.tire_set_id || null, fitted: st.tires, before: before || {} };
	}

	function fuelOf(row) {
		var litres = num(row.fuelAdded);
		if (litres === null) { return null; }
		var basis = row.fuelMeasured ? 'typed' : row.fuelSource === 'reading' ? 'reading' : row.fuelSource === 'plugged' ? 'plugged' : 'assumed';
		return { litres: litres, basis: basis };
	}

	/**
	 * Pit lane time in seconds for the stop on race lap `lap` from Red Mist's pit report (opts.official:
	 * [{lap, endLap, inMs, outMs, durationMs}]): the longest of the entries spanning the lap, since the
	 * in-lap's own entry can be a crossing of the pit lane line of a second or two. Its duration, else out minus in.
	 */
	function officialTotalS(official, lap) {
		var best = null;
		(official || []).forEach(function (o) {
			if (!(o.lap <= lap && lap <= (o.endLap === undefined || o.endLap === null ? o.lap : o.endLap))) { return; }
			var ms = num(o.durationMs);
			if (ms === null && num(o.inMs) !== null && num(o.outMs) !== null && o.outMs >= o.inMs) { ms = o.outMs - o.inMs; }
			if (ms !== null && ms > 0 && (best === null || ms > best)) { best = ms; }
		});
		return best === null ? null : best / 1000;
	}

	function stopRecords(rows, runs, opts) {
		opts = opts || {};
		var positions = opts.positions || ['FL', 'FR', 'RL', 'RR'];
		var real = (rows || []).filter(function (r) { return !r.predicted; });
		var endingAt = {};
		var open = null;
		(runs || []).forEach(function (run) { if (run.endLapId) { endingAt[run.endLapId] = run; } else { open = run; } });
		var out = [];
		real.forEach(function (r, i) {
			if (!r.isPit) { return; }
			var run = endingAt[r.id];
			var rec = run ? runRecord(opts.records, run.afterLapId) : null;
			var end = rec && hasEndReadings(rec.end) ? rec.end : null;
			var st = r.stop_data || {};
			// A pit row belongs to the driver coming out of the stop (src/LapDriver.php); the driver going in drove the lap before.
			var before = null;
			for (var k = i - 1; k >= 0 && !before; k--) { if (!real[k].isPace) { before = real[k]; } }
			var stopMs = num(r.stop_ms);
			var totalS = officialTotalS(opts.official, r.raceLap);
			var notes = String(r.notes || '').split('\n').map(function (x) { return x.trim(); }).filter(function (x) { return x && !MACHINE_NOTES.test(x); });
			out.push({
				kind: 'stop', no: r.stopNo, lap: r.label, lapId: r.id,
				driverIn: before ? before.driver_person_id || null : null, driverOut: r.driver_person_id || null,
				flag: { caution: S.flagBand(r.flag) !== null, raw: r.flag || 'G' },
				totalS: totalS, totalWhy: totalS === null ? 'no official pit in/out times' : null,
				stationaryS: stopMs !== null && stopMs > 0 ? stopMs / 1000 : null,
				stationaryWhy: stopMs !== null && stopMs > 0 ? null : 'no telemetry',
				fuel: fuelOf(r), tires: tiresFitted(st, positions, r.tires),
				end: end, cold: st.readings || null, setup: st.setup || null, notes: notes
			});
		});
		out.reverse();
		if (open) {
			var orec = runRecord(opts.records, open.afterLapId);
			if (orec && hasEndReadings(orec.end)) { out.unshift({ kind: 'end', lap: open.lastLabel || null, end: orec.end }); }
		}
		return out;
	}

	return { stopRecords: stopRecords, hasEndReadings: hasEndReadings, runRecord: runRecord };
});
