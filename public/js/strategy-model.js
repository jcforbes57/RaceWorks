/*
 * strategy-model.js — the Strategy panel's numbers: who should drive the
 * rest of the race, whether to change tires at a stop, and whether saving
 * fuel to skip a stop pays.
 *
 * Pure functions, no page access: `node tests/strategy-model.test.js`.
 * Times in seconds unless a name ends in Ms. Green pace only: the laps
 * RWStrategy.greenLap counts (strategy-engine.js, loaded first), less
 * outliers, and the projection assumes green running to the flag.
 *
 * Pace model, fitted by least squares over every driver's green laps:
 *
 *     lap time = driver offset + a × laps since the fill + b × laps on the tires
 *
 * a is the fuel effect (negative: the car gets quicker as fuel burns off),
 * b the tire wear. A driver's offset is their pace on fresh tires and a full
 * tank. With too few laps the defaults stand in (see DEFAULTS).
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./strategy-engine.js'));
	} else {
		root.RWStrategyModel = factory(root.RWStrategy);
	}
})(typeof self !== 'undefined' ? self : this, function (S) {
	'use strict';

	// Measured on WRL Race1 (car #979): fuel −0.0545 s per lap since the
	// fill, no tire wear once fuel is taken out, offsets by first name.
	var DEFAULTS = {
		a: -0.0545,
		b: 0,
		offsets: { cody: 150.4, max: 151.9, preston: 153.6 },
		minLapsPerDriver: 5,
		minLapsForFit: 20,
		outlierS: 5,
		tireChangeS: 30,
		saveCostS: 0.4      // lap time lost per 0.1 L/lap saved
	};

	function num(v) {
		if (v === null || v === undefined || v === '') { return null; }
		var n = Number(v);
		return isFinite(n) ? n : null;
	}
	function firstName(name) { return String(name || '').trim().split(/\s+/)[0].toLowerCase(); }

	/**
	 * Green laps from the engine's computed rows.
	 * rows: RWStrategy.compute(...).rows; driverAt: row index → driver id.
	 * Each lap: { driverId, lapS, fuelLaps (laps since the fill, this one
	 * included), tireAge (laps on the tires, this one included), index,
	 * stint (0 from the start, +1 after each pit row), tireSetId, label (the lap's name) }.
	 * Out-laps, in-laps, pace and caution laps, excluded laps and laps more
	 * than outlierS over the driver's average are left out.
	 */
	function greenLaps(rows, driverAt, opts) {
		opts = opts || {};
		var outlier = num(opts.outlierS) !== null ? num(opts.outlierS) : DEFAULTS.outlierS;
		var out = [];
		var sinceFill = 0;
		var stint = 0;
		var prevPit = false;
		(rows || []).forEach(function (r, i) {
			if (r.predicted) { return; }
			if (!r.isPace) { sinceFill += 1; }
			var ms = num(r.lap_ms);
			var id = driverAt ? driverAt[i] : r.driver_person_id;
			var ok = S.greenLap({ lap: r.raceLap, flag: r.flag, lapMs: ms, pit: r.isPit, afterPit: prevPit, pace: r.isPace, excluded: r.excluded }) && id;
			if (ok) {
				out.push({ driverId: id, lapS: ms / 1000, fuelLaps: sinceFill, tireAge: num(r.lapsOnTires) !== null ? num(r.lapsOnTires) : sinceFill,
					index: i, stint: stint, tireSetId: r.tireSetId || null, label: r.label !== undefined && r.label !== null ? String(r.label) : String(i + 1) });
			}
			if (r.isPit) { sinceFill = 0; stint += 1; }
			prevPit = !!r.isPit;
		});
		// Outliers: slower than the driver's own average by more than outlierS.
		var sum = {};
		out.forEach(function (l) { var s = sum[l.driverId] || (sum[l.driverId] = { t: 0, n: 0 }); s.t += l.lapS; s.n += 1; });
		return out.filter(function (l) { var s = sum[l.driverId]; return l.lapS <= s.t / s.n + outlier; });
	}

	/** Solve A x = y (Gaussian elimination, partial pivoting); null when singular. */
	function solve(A, y) {
		var n = y.length;
		var M = A.map(function (row, i) { return row.concat([y[i]]); });
		for (var c = 0; c < n; c++) {
			var p = c;
			for (var r = c + 1; r < n; r++) { if (Math.abs(M[r][c]) > Math.abs(M[p][c])) { p = r; } }
			if (Math.abs(M[p][c]) < 1e-9) { return null; }
			var t = M[c]; M[c] = M[p]; M[p] = t;
			for (r = 0; r < n; r++) {
				if (r === c) { continue; }
				var f = M[r][c] / M[c][c];
				for (var k = c; k <= n; k++) { M[r][k] -= f * M[c][k]; }
			}
		}
		return M.map(function (row, i) { return row[n] / row[i]; });
	}

	/** Least squares for columns X (rows of numbers) against y. */
	function leastSquares(X, y) {
		var m = X[0].length;
		var A = [];
		var b = [];
		for (var i = 0; i < m; i++) {
			A.push(new Array(m).fill(0));
			b.push(0);
		}
		X.forEach(function (x, r) {
			for (var i = 0; i < m; i++) {
				b[i] += x[i] * y[r];
				for (var j = 0; j < m; j++) { A[i][j] += x[i] * x[j]; }
			}
		});
		var x = solve(A, b);
		if (x) { x.normal = A; }
		return x;
	}

	function corr(xs, ys) {
		var n = xs.length;
		var mx = 0, my = 0;
		for (var i = 0; i < n; i++) { mx += xs[i] / n; my += ys[i] / n; }
		var sxy = 0, sxx = 0, syy = 0;
		for (i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) * (xs[i] - mx); syy += (ys[i] - my) * (ys[i] - my); }
		return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
	}

	/**
	 * Fit lap = offset[driver] + a·fuelLaps + b·tireAge.
	 *
	 * drivers: [{ id, name }] (names pick the default offsets).
	 * Returns { a, b, wear, source: { fuel, tire }, drivers: { id: { offset,
	 * laps, source: 'fit' | 'default' | 'none', se } }, rmse, n, laps, note }.
	 * b is what the projection uses (never below 0); wear is the tire term as
	 * fitted, unclamped: { b, se, zero (within 2 standard errors of 0) }, or
	 * null when it couldn't be fitted.
	 *
	 * The tire term is fitted only when tire age moves apart from laps
	 * since the fill (tires not changed at every fuel stop); otherwise b
	 * keeps its default and the note says why. A driver with fewer than
	 * minLapsPerDriver green laps takes the default offset for their name,
	 * moved by how far the fitted drivers sit from their own defaults.
	 */
	function fit(laps, drivers, opts) {
		opts = opts || {};
		var d = {
			a: num(opts.a) !== null ? num(opts.a) : DEFAULTS.a,
			b: num(opts.b) !== null ? num(opts.b) : DEFAULTS.b,
			offsets: opts.offsets || DEFAULTS.offsets,
			minLaps: num(opts.minLapsPerDriver) || DEFAULTS.minLapsPerDriver,
			minFit: num(opts.minLapsForFit) || DEFAULTS.minLapsForFit
		};
		laps = laps || [];
		drivers = drivers || [];
		var count = {};
		laps.forEach(function (l) { count[l.driverId] = (count[l.driverId] || 0) + 1; });
		var fitted = drivers.filter(function (dr) { return (count[dr.id] || 0) >= d.minLaps; });
		var use = laps.filter(function (l) { return fitted.some(function (dr) { return dr.id === l.driverId; }); });
		var out = { a: d.a, b: d.b, wear: null, source: { fuel: 'default', tire: 'default' }, drivers: {}, rmse: null, n: use.length, laps: laps, note: '' };
		var notes = [];
		var sol = null;
		var tireFree = false;
		if (use.length >= d.minFit && fitted.length) {
			var r = corr(use.map(function (l) { return l.fuelLaps; }), use.map(function (l) { return l.tireAge; }));
			tireFree = r !== null && Math.abs(r) < 0.9;
			var solveWith = function (tire) {
				var X = use.map(function (l) {
					var row = fitted.map(function (dr) { return dr.id === l.driverId ? 1 : 0; });
					row.push(l.fuelLaps);
					if (tire) { row.push(l.tireAge); }
					return row;
				});
				return leastSquares(X, use.map(function (l) { return l.lapS - (tire ? 0 : d.b * l.tireAge); }));
			};
			sol = tireFree ? solveWith(true) : null;
			if (sol) {
				// The wear term as fitted, before any clamping, with its standard error.
				var k = fitted.length + 1;
				var sse = 0;
				use.forEach(function (l) {
					var i = fitted.findIndex(function (dr) { return dr.id === l.driverId; });
					var e = l.lapS - (sol[i] + sol[k - 1] * l.fuelLaps + sol[k] * l.tireAge);
					sse += e * e;
				});
				var unit = sol.map(function (v, j) { return j === k ? 1 : 0; });
				var inv = solve(sol.normal, unit);
				var s2 = sse / Math.max(use.length - sol.length, 1);
				out.wear = { b: sol[k], se: inv ? Math.sqrt(Math.max(inv[k], 0) * s2) : null };
				out.wear.zero = out.wear.se === null || Math.abs(out.wear.b) < 2 * out.wear.se;
			}
			// Tire age that tracks a driver (each always on old or new tires) can't be fitted either.
			if (!sol) { tireFree = false; sol = solveWith(false); }
			// Tires don't get quicker with age: a negative wear term is noise, so it is taken as 0.
			if (tireFree && sol[fitted.length + 1] < 0) {
				tireFree = false;
				d.b = 0;
				sol = solveWith(false);
				notes.push('no measurable tire wear (the fit came out below 0), taken as 0');
				out.source.tire = 'fit ≤ 0, taken as 0';
			}
			if (!tireFree && out.source.tire === 'default') { notes.push('tire wear can’t be told apart from fuel burn or driver (tires changed at every fill, or always with the same driver): wear ' + (d.b === 0 ? 'taken as 0' : 'from the default')); }
		} else {
			notes.push('needs ' + d.minFit + ' green laps across drivers with ' + d.minLaps + '+ each to fit; using the Race1 defaults');
		}
		var shift = 0;
		var shiftN = 0;
		if (sol) {
			out.a = sol[fitted.length];
			out.source.fuel = 'fit';
			if (tireFree) { out.b = sol[fitted.length + 1]; out.source.tire = 'fit'; }
			var sq = 0;
			use.forEach(function (l) {
				var i = fitted.findIndex(function (dr) { return dr.id === l.driverId; });
				var e = l.lapS - (sol[i] + out.a * l.fuelLaps + out.b * l.tireAge);
				sq += e * e;
			});
			out.rmse = Math.sqrt(sq / Math.max(use.length - sol.length, 1));
			fitted.forEach(function (dr, i) {
				out.drivers[dr.id] = { offset: sol[i], laps: count[dr.id], source: 'fit', se: out.rmse / Math.sqrt(count[dr.id]) };
				var def = d.offsets[firstName(dr.name)];
				if (def !== undefined) { shift += sol[i] - def; shiftN += 1; }
			});
		}
		var move = shiftN ? shift / shiftN : 0;
		drivers.forEach(function (dr) {
			if (out.drivers[dr.id]) { return; }
			var def = d.offsets[firstName(dr.name)];
			out.drivers[dr.id] = def !== undefined
				? { offset: def + move, laps: count[dr.id] || 0, source: 'default', se: 1.0 }
				: { offset: null, laps: count[dr.id] || 0, source: 'none', se: null };
		});
		out.note = notes.join('; ');
		return out;
	}

	/**
	 * Can driver pace be told apart from tire wear? Only if some driver ran
	 * both new-ish tires (under newLaps) and old ones (over oldLaps).
	 * Returns { ok, note, by: { id: { fresh, old, name } } }.
	 */
	function confound(laps, drivers, newLaps, oldLaps) {
		newLaps = newLaps || 30;
		oldLaps = oldLaps || 60;
		var by = {};
		(drivers || []).forEach(function (d) { by[d.id] = { fresh: 0, old: 0, name: d.name }; });
		(laps || []).forEach(function (l) {
			var b = by[l.driverId];
			if (!b) { return; }
			if (l.tireAge < newLaps) { b.fresh += 1; }
			if (l.tireAge > oldLaps) { b.old += 1; }
		});
		var ids = Object.keys(by).filter(function (id) { return by[id].fresh + by[id].old > 0; });
		var ok = ids.some(function (id) { return by[id].fresh > 0 && by[id].old > 0; });
		var only = ids.map(function (id) {
			var b = by[id];
			return b.fresh && !b.old ? b.name + ' only ran new ones' : (!b.fresh && b.old ? b.name + ' only ran old ones' : null);
		}).filter(Boolean);
		return { ok: ok, by: by, note: ok ? '' : 'Can’t separate driver pace from tire wear yet: no driver has run both new (under ' + newLaps + ' laps) and old (over ' + oldLaps + ' laps) tires' + (only.length ? ' (' + only.join('; ') + ')' : '') };
	}

	/**
	 * Green laps grouped by stint for the chart: x = laps on the tires,
	 * y = lap time with the fuel effect a taken out, and a 3-lap rolling
	 * median through them. The stint's driver is whoever drove most of it.
	 * Returns [{ stint, driverId, tireSetId (the set most of it ran on), from, to, points: [{ x, y, rawS, label,
	 * fuelLaps, driverId }], median: [{ x, y }] }].
	 */
	function stints(laps, a) {
		var by = {};
		var order = [];
		(laps || []).forEach(function (l) {
			if (!by[l.stint]) { by[l.stint] = []; order.push(l.stint); }
			by[l.stint].push(l);
		});
		return order.map(function (k) {
			var ls = by[k].slice().sort(function (p, q) { return p.tireAge - q.tireAge; });
			var count = {};
			ls.forEach(function (l) { count[l.driverId] = (count[l.driverId] || 0) + 1; });
			var driverId = Object.keys(count).sort(function (p, q) { return count[q] - count[p]; })[0];
			var sets = {};
			ls.forEach(function (l) { if (l.tireSetId) { sets[l.tireSetId] = (sets[l.tireSetId] || 0) + 1; } });
			var tireSetId = Object.keys(sets).sort(function (p, q) { return sets[q] - sets[p]; })[0] || null;
			var points = ls.map(function (l) { return { x: l.tireAge, y: l.lapS - a * l.fuelLaps, rawS: l.lapS, label: l.label, fuelLaps: l.fuelLaps, driverId: l.driverId }; });
			var median = points.map(function (p, i) {
				var w = points.slice(Math.max(i - 1, 0), i + 2).map(function (q) { return q.y; }).sort(function (u, v) { return u - v; });
				return { x: p.x, y: w.length === 2 ? (w[0] + w[1]) / 2 : w[Math.floor(w.length / 2)] };
			});
			return { stint: k, driverId: driverId, tireSetId: tireSetId, from: points[0].x, to: points[points.length - 1].x, points: points, median: median };
		});
	}

	/** Predicted green lap (s) for a driver at a fuel and tire age. */
	function lapAt(f, driverId, fuelLaps, tireAge) {
		var dr = f.drivers[driverId];
		if (!dr || dr.offset === null) { return null; }
		return dr.offset + f.a * fuelLaps + f.b * tireAge;
	}

	/**
	 * Laps run (fractional) in `seconds` of green running, from a car state
	 * { fuelLaps, tireAge }, by a list of drivers in turn [{ driverId, maxS }]
	 * (maxS: the most that driver may still drive). Stops come every
	 * `stintLaps` laps after `toStop` laps (fuel and tires reset to 0), each
	 * costing stopS. A driver change is made at a stop: if the next driver
	 * is due mid-stint, an extra stop is spent.
	 * Returns { laps, stops, byDriver: { id: seconds } } or null when a
	 * driver has no pace.
	 */
	function runFor(f, seconds, st, order, pit) {
		var fuel = st.fuelLaps;
		var tire = st.tireAge;
		var left = seconds;
		var laps = 0;
		var stops = 0;
		var by = {};
		var k = 0;
		var driveLeft = order[0].maxS;
		var toStop = pit.toStop;
		var guard = 0;
		while (left > 0 && guard++ < 2000) {
			var dId = order[k].driverId;
			var t = lapAt(f, dId, fuel + 1, tire + 1);
			if (t === null) { return null; }
			if (toStop !== null && toStop <= 0) {
				left -= pit.stopS; stops += 1; fuel = 0; tire = pit.tiresAtStop ? 0 : tire;
				toStop = pit.stintLaps;
				if (order[k + 1] && by[dId] && driveLeft < pit.stintLaps * t) { k += 1; driveLeft = order[k].maxS; }
				continue;
			}
			if (driveLeft < t && order[k + 1]) {
				// Driver out of time mid-stint: change now, at the cost of a stop.
				left -= pit.stopS; stops += 1; fuel = 0; tire = pit.tiresAtStop ? 0 : tire;
				toStop = pit.stintLaps; k += 1; driveLeft = order[k].maxS;
				continue;
			}
			var part = Math.min(1, left / t);
			laps += part; left -= t; driveLeft -= t;
			by[dId] = (by[dId] || 0) + part * t;
			fuel += 1; tire += 1;
			if (toStop !== null) { toStop -= 1; }
		}
		return { laps: laps, stops: stops, byDriver: by };
	}

	/**
	 * Projected class finish per driver choice for the rest of the race.
	 *
	 * input:
	 *   fit           from fit()
	 *   drivers       [{ id, name }]
	 *   currentId     the driver in the car now
	 *   currentStretchS  how long they have been in the car without getting out
	 *   maxDriveS     the most a driver may stay in the car at a time (null: none)
	 *   timeLeftS     race time to the flag from our last crossing
	 *   car           { lapsDone, fuelLaps, tireAge }
	 *   pit           { toStop (laps to the next fuel stop, null: none left),
	 *                   stintLaps (laps per tank), stopS (pit loss), tiresAtStop }
	 *   rivals        [{ car, laps, toFlagS (race time from its last crossing
	 *                   to the flag), paceS, stopsLeft, confidence }]
	 *
	 * A choice is who drives from the next stop to the flag; the current
	 * driver keeps going until then. A driver short of time to the flag is
	 * paired with the quickest other driver with time left ("X + Y").
	 * Returns { rows: [{ ids, label, laps, position, deltaPos, paceS,
	 * paceDeltaS, aheadS, behindS, ahead, behind, confidence, note }],
	 * baseline, why } — why is set (and rows empty) when it can't be done.
	 */
	function project(input) {
		var f = input.fit;
		var drivers = (input.drivers || []).filter(function (d) { return f && f.drivers[d.id] && f.drivers[d.id].offset !== null; });
		if (!f || !drivers.length) { return { rows: [], why: 'needs ' + DEFAULTS.minLapsPerDriver + ' green laps per driver' }; }
		if (!(input.timeLeftS > 0)) { return { rows: [], why: 'the race is over (no time left to the flag)' }; }
		if (input.timeLeftS < Math.min.apply(null, drivers.map(function (d) { return f.drivers[d.id].offset; }))) { return { rows: [], why: 'less than a lap to the flag: nothing left to choose' }; }
		var maxS = num(input.maxDriveS);
		// The limit is on consecutive time in the car: the driver in it has max − their current stretch, everyone else a fresh max.
		var leftOf = function (d) { return maxS ? Math.max(maxS - (d.id === input.currentId ? (num(input.currentStretchS) || 0) : 0), 0) : Infinity; };
		var cur = drivers.filter(function (d) { return d.id === input.currentId; })[0] || null;
		var pit = input.pit || { toStop: null, stintLaps: null, stopS: 0 };
		var nameOf = function (id) { return (drivers.filter(function (d) { return d.id === id; })[0] || {}).name || 'Driver'; };

		// Time the current driver runs before the change (to the next stop).
		var firstS = 0;
		if (cur && pit.toStop !== null && pit.toStop > 0) {
			var t0 = lapAt(f, cur.id, input.car.fuelLaps + 1, input.car.tireAge + 1);
			firstS = Math.min(pit.toStop * t0, input.timeLeftS);
		}
		var afterS = input.timeLeftS - firstS;

		function plan(d) {
			var order = [];
			if (cur && d.id !== cur.id && firstS > 0) { order.push({ driverId: cur.id, maxS: Math.min(leftOf(cur), firstS) }); }
			order.push({ driverId: d.id, maxS: leftOf(d) });
			var label = d.name;
			var ids = [d.id];
			if (leftOf(d) < (d.id === (cur && cur.id) ? input.timeLeftS : afterS)) {
				// Can't reach the flag alone: pair with the quickest other driver who can cover the rest.
				var others = drivers.filter(function (o) { return o.id !== d.id; })
					.sort(function (x, y) { return f.drivers[x.id].offset - f.drivers[y.id].offset; });
				var need = (d.id === (cur && cur.id) ? input.timeLeftS : afterS) - leftOf(d);
				var mate = others.filter(function (o) { return leftOf(o) >= need; })[0];
				if (!mate) { return { ids: ids, label: label, impossible: true }; }
				order.push({ driverId: mate.id, maxS: leftOf(mate) });
				label = d.name + ' + ' + mate.name;
				ids.push(mate.id);
			}
			var p = { toStop: pit.toStop, stintLaps: pit.stintLaps || 9999, stopS: pit.stopS || 0, tiresAtStop: !!pit.tiresAtStop };
			// Swapping drivers with no stop left still costs one.
			var extra = 0;
			if (cur && d.id !== cur.id && pit.toStop === null) { extra = pit.stopS || 0; }
			var r = runFor(f, input.timeLeftS - extra, input.car, order, p);
			if (!r) { return { ids: ids, label: label, impossible: true }; }
			return { ids: ids, label: label, laps: input.car.lapsDone + r.laps, stops: r.stops + (extra ? 1 : 0), runS: input.timeLeftS, extraStop: !!extra };
		}

		var rivals = (input.rivals || []).filter(function (r) { return num(r.paceS) > 0 && num(r.laps) !== null && num(r.toFlagS) !== null; }).map(function (r) {
			var lapsAt = r.laps + Math.max(r.toFlagS - (r.stopsLeft || 0) * (pit.stopS || 0), 0) / r.paceS;
			return { car: String(r.car), lapsAt: lapsAt, paceS: r.paceS, confidence: r.confidence || null };
		});

		var rows = drivers.map(function (d) {
			var p = plan(d);
			if (p.impossible) {
				return { ids: p.ids, label: p.label, position: null, note: maxS ? 'not enough drive time left to reach the flag' : 'no pace' };
			}
			var ourPace = p.laps > input.car.lapsDone ? (p.runS - p.stops * (pit.stopS || 0)) / (p.laps - input.car.lapsDone) : null;
			var ahead = null, behind = null;
			rivals.forEach(function (r) {
				// Gap at the flag in seconds: laps apart × the car behind's pace.
				var gapS = (r.lapsAt - p.laps) * (r.lapsAt > p.laps ? (ourPace || r.paceS) : r.paceS);
				if (r.lapsAt > p.laps) { if (!ahead || gapS < ahead.gapS) { ahead = { car: r.car, gapS: gapS }; } }
				else if (!behind || -gapS < behind.gapS) { behind = { car: r.car, gapS: -gapS }; }
			});
			var pos = 1 + rivals.filter(function (r) { return r.lapsAt > p.laps; }).length;
			return { ids: p.ids, label: p.label, laps: p.laps, stops: p.stops, extraStop: p.extraStop, position: pos, paceS: ourPace,
				ahead: ahead, behind: behind, aheadS: ahead ? ahead.gapS : null, behindS: behind ? behind.gapS : null };
		});

		var ok = rows.filter(function (r) { return r.position !== null; });
		var base = ok.filter(function (r) { return cur && r.ids[0] === cur.id; })[0] || null;
		var bestPace = ok.reduce(function (m, r) { return r.paceS !== null && (m === null || r.paceS < m) ? r.paceS : m; }, null);
		// Uncertainty of a driver's offset, grown over the laps they'd drive.
		rows.forEach(function (r) {
			if (r.position === null) { return; }
			r.deltaPos = base ? base.position - r.position : null;
			r.paceDeltaS = bestPace !== null && r.paceS !== null ? r.paceS - bestPace : null;
			var se = f.drivers[r.ids[0]] ? f.drivers[r.ids[0]].se : null;
			var sigma = se !== null ? se * (r.laps - input.car.lapsDone) : null;
			var margin = Math.min(r.aheadS !== null ? r.aheadS : Infinity, r.behindS !== null ? r.behindS : Infinity);
			if (!rivals.length) { r.confidence = 'no field data'; }
			else if (sigma === null || !isFinite(margin)) { r.confidence = 'low'; }
			else { r.confidence = margin > 2 * sigma ? 'likely' : (margin > sigma ? 'lean' : 'toss-up'); }
			r.sigmaS = sigma;
			if (f.drivers[r.ids[0]] && f.drivers[r.ids[0]].source === 'default') { r.note = 'pace from the Race1 default (too few green laps)'; }
		});
		return { rows: rows.sort(function (x, y) { return (x.position || 99) - (y.position || 99) || (y.laps || 0) - (x.laps || 0); }), baseline: base, rivals: rivals, why: rivals.length ? '' : 'no live timing: laps at the flag only, no positions' };
	}

	/**
	 * Tires now or not, at a stop: the pace gained over the laps after it
	 * from the tire-age term, against the extra time in the pits.
	 * Returns { gainS, costS, netS (positive: worth it), worth, breakEvenB }.
	 */
	function tiresNow(f, tireAgeAtStop, lapsAfter, changeS) {
		var cost = num(changeS) !== null ? num(changeS) : DEFAULTS.tireChangeS;
		if (!f || !(lapsAfter > 0) || !(tireAgeAtStop > 0)) { return null; }
		// New tires run every later lap tireAgeAtStop laps younger.
		var gain = f.b * tireAgeAtStop * lapsAfter;
		return { gainS: gain, costS: cost, netS: gain - cost, worth: gain > cost, breakEvenB: cost / (tireAgeAtStop * lapsAfter), b: f.b, source: f.source.tire };
	}

	/**
	 * Fuel save to skip a stop: the L/lap saving that reaches the flag on
	 * one stop fewer, its lap-time cost, against the stop it saves.
	 * input: { lapsToGo, fuelLeftL, reserveL, capacityL, rateL, stopsLeft,
	 *          stopS, costPerTenthS }
	 * Returns { saveL, newRateL, costS, gainS, netS, worth, pct } or { why }.
	 */
	function fuelSave(input) {
		var L = num(input.lapsToGo), rate = num(input.rateL), k = num(input.stopsLeft);
		if (!(L > 0) || !(rate > 0) || k === null || num(input.fuelLeftL) === null) { return { why: 'needs the fuel forecast (rate, laps to go, stops left)' }; }
		if (k <= 0) { return { why: 'no fuel stops left: nothing to skip' }; }
		var usable = Math.max(num(input.capacityL) - num(input.reserveL), 0);
		var have = Math.max(num(input.fuelLeftL) - num(input.reserveL), 0) + (k - 1) * usable;
		var newRate = have / L;
		var save = Math.max(rate - newRate, 0);
		var per = num(input.costPerTenthS) !== null ? num(input.costPerTenthS) : DEFAULTS.saveCostS;
		var cost = save / 0.1 * per * L;
		var gain = num(input.stopS) || 0;
		return { saveL: save, newRateL: newRate, costS: cost, gainS: gain, netS: gain - cost, worth: gain > cost, pct: save / rate * 100 };
	}

	return {
		DEFAULTS: DEFAULTS,
		greenLaps: greenLaps,
		fit: fit,
		lapAt: lapAt,
		confound: confound,
		stints: stints,
		runFor: runFor,
		project: project,
		tiresNow: tiresNow,
		fuelSave: fuelSave
	};
});
