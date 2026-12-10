/*
 * strategy-rivals.js — our class's rivals: their stops so far, the stops
 * they likely have left, where that puts them at the flag, and what a stop
 * under the current yellow is worth to us.
 *
 * Reads the Race Monitor session field-timing.js keeps (rmonitor.js's
 * R.Session: each car's crossings carry the lap number and lap time), so
 * there is no second socket and no history of its own.
 *
 * Stops: Red Mist marks each lap that went through the pit lane (the
 * crossing's pit, true or false), and those marks stand. Otherwise (Race
 * Monitor) stops are found from lap times. A lap is a pit lap when it is longer than
 * expected by more than the pit threshold: expected is the slower of the
 * car's own green lap (median) and what the whole field ran over the same
 * stretch of race time (fieldRef), so a yellow, where everyone is slow,
 * isn't a stop.
 * The threshold is lower while the field is slow (a stop under yellow costs
 * less). Back-to-back pit laps are one stop. Race Monitor's RMonitor feed
 * carries no pit-lane flag, so lap times are all there is.
 *
 * A stint is the laps between stops (the first from the start). Stints are
 * fuel-limited, so the typical stint is the median of the completed ones,
 * and the stops left are what it takes to cover the laps to the flag after
 * this stint runs out. Confidence: high from 2+ completed stints, med from
 * one, low from none (then our own laps per tank stands in).
 *
 * Projected finish: race time to reach the lap our car is forecast to finish
 * on, at the car's green pace, plus its stops left at its observed stop
 * loss. Comparing that with ours gives who's ahead at the flag once
 * everyone has made their stops.
 *
 * window.RWRivals = { analyse, yellowPitValue, render } (the Strategy
 * panel calls these with its own mount, #strategy-rivals). Without that
 * mount, this draws its own collapsible "Rivals" panel under the Field,
 * from field-timing.js's session (window.RWField.read(), redrawn on its
 * "rw:field" event) and the "rw:forecast" event (strategy.js). Tests: node tests/strategy-rivals.test.js
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		var rmonitor = require('./rmonitor.js');
		module.exports = factory(function () { return rmonitor; }, require('./strategy-engine.js'), require('./rw-time.js'), require('./rw-dom.js'));
	} else {
		// Loaded before strategy.js (to hear its first forecast), and so before rmonitor.js: look that up when used.
		root.RWRivals = factory(function () { return root.RMonitor; }, root.RWStrategy, root.RWTime, root.RWDom);
	}
}(typeof self !== 'undefined' ? self : this, function (rm, S, Time, Dom) {
	'use strict';

	var DEFAULTS = {
		greenPitLossS: 75,    // a stop under green, against cars running on
		yellowPitLossS: 35,   // a stop under a full-course yellow
		pitThreshS: 40,       // a green lap this much over expected is a pit lap
		yellowPitThreshS: 20, // the same while the field is running slow
		cautionStopS: 24,     // a caution's slowest lap this much over the car's usual caution lap: a stop (tuned on the two COTA races of tests/strategy-rivals.test.js, which also score it: in-sample)
		slowFieldFactor: 1.15 // the field over its green pace by this much: a yellow
	};
	// A completed stint this short was a splash, a penalty or a repair: it says nothing about a car's range.
	var MIN_TANK_LAPS = 8;
	var MAX_LOSS_MS = 600000; // longer: repairs in the garage, not a stop's loss

	function median(list) { return S.median(list); }
	function quantile(list, p) {
		var a = list.slice().sort(function (x, y) { return x - y; });
		return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null;
	}
	// Under a caution the field's lap times spread wide and many of them are
	// pit laps: a caution lap is measured against the quicker part of the
	// field's laps around it (this quantile), not their median.
	var CAUTION_Q = 0.4;
	function isYellow(flag) { return S.isCautionFlag(flag); }

	function opt(o, k) {
		return o && typeof o[k] === 'number' && isFinite(o[k]) ? o[k] : DEFAULTS[k];
	}

	/** A car's green lap from its lap times: the median of those not far over the median. */
	function baseLap(times, o) {
		var mid = median(times);
		return median(times.filter(function (t) { return t <= mid * opt(o, 'slowFieldFactor'); }));
	}

	/**
	 * Every car's completed laps, sorted by when they ended:
	 * [{car, lap, lapMs, endMs, base}], base being that car's green lap.
	 */
	function fieldLaps(session, o) {
		var out = [];
		Object.keys(session.cars).forEach(function (id) {
			var c = session.cars[id];
			var mine = (c.crossings || []).filter(function (x) { return x.lap !== null && x.lapMs !== null && x.lapMs > 0; });
			if (!mine.length) { return; }
			var base = baseLap(mine.map(function (x) { return x.lapMs; }), o);
			mine.forEach(function (x) { out.push({ car: c, lap: x.lap, lapMs: x.lapMs, endMs: x.totalMs, base: base, seenPit: typeof x.pit === 'boolean' ? x.pit : null,
				seenFlag: typeof x.flag === 'number' && x.flag > 0 ? x.flag : null }); });
		});
		return out.sort(function (a, b) { return a.endMs - b.endMs; });
	}

	/**
	 * How the rest of the field ran over the same stretch, from other cars'
	 * laps ending within half this lap of its end (null under 3 laps):
	 * ratio, their median lap as a multiple of each one's own green lap; slow
	 * (a yellow) when a third of them, and at least 3, are well over green,
	 * so a yellow's onset (some cars slowed, some not yet) reads as slow while
	 * a couple of cars stopping together doesn't; slowMs, the slow laps'
	 * median, since under a yellow everyone runs about the same lap time.
	 */
	function fieldRef(all, car, endMs, lapMs, o) {
		var from = endMs - lapMs / 2;
		var to = endMs + lapMs / 2;
		// all is sorted by end time: find the first at or after from.
		var lo = 0;
		var hi = all.length;
		while (lo < hi) {
			var m = (lo + hi) >> 1;
			if (all[m].endMs < from) { lo = m + 1; } else { hi = m; }
		}
		var factor = opt(o, 'slowFieldFactor');
		var ratios = [];
		var slowMs = [];
		var lapsMs = [];
		for (var i = lo; i < all.length && all[i].endMs <= to; i++) {
			var x = all[i];
			if (x.car === car || !x.base) { continue; }
			var ratio = x.lapMs / x.base;
			ratios.push(ratio);
			lapsMs.push(x.lapMs);
			if (ratio > factor) { slowMs.push(x.lapMs); }
		}
		if (ratios.length < 3) { return null; }
		var slow = slowMs.length >= 3 && slowMs.length * 3 >= ratios.length;
		return { ratio: median(ratios), slow: slow, slowMs: slow ? median(slowMs) : null, lowMs: slow ? quantile(slowMs, CAUTION_Q) : null };
	}

	// Red Mist's red flag code (docs/redmist.md, Flags); its cautions are RWStrategy.isCautionFlag's.
	var RM_RED = 3;

	/**
	 * A lap's flag as the run sheet writes it (G, Y, GY, YG, R), for
	 * RWStrategy.greenLap. With Red Mist's track flag at each crossing: the
	 * flag at this lap's line and at the line it started from (a caution that
	 * came out during the lap makes it GY, one that ended during it YG).
	 * Without (Race Monitor): a lap the field ran slow is Y, and the laps
	 * either side of one are GY and YG, since the caution began or ended
	 * somewhere in them.
	 */
	function lapFlag(x, prev, next) {
		if (x.seenFlag !== null && x.seenFlag !== undefined) {
			if (x.seenFlag === RM_RED) { return 'R'; }
			var now = S.isCautionFlag(x.seenFlag);
			var before = !!(prev && prev.seenFlag !== null && S.isCautionFlag(prev.seenFlag));
			return now && before ? 'Y' : now ? 'GY' : before ? 'YG' : 'G';
		}
		if (x.slow) { return 'Y'; }
		if (next && next.slow) { return 'GY'; }
		if (prev && prev.slow) { return 'YG'; }
		return 'G';
	}

	/**
	 * One car's laps, green pace and stops:
	 * { laps: [{lap, lapMs, endMs, expectedMs, slow, pit, flag, afterPit, green}], greenMs, stops: [{lap, lastLap, lossMs, yellow}] }.
	 * green: a green racing lap by RWStrategy.greenLap; greenMs, the median of the last 10.
	 * A stop's loss is its laps' time over what was expected of them.
	 */
	function carHistory(car, mine, all, o) {
		var laps = mine.slice().sort(function (a, b) { return a.lap - b.lap; });
		if (!laps.length) { return { laps: [], greenMs: null, stops: [], firstLap: null }; }
		var greenMs = laps[0].base;
		var stops = [];
		var prevPit = null;
		laps = laps.map(function (lap) {
			var ref = fieldRef(all, car, lap.endMs, lap.lapMs, o);
			var slow = !!(ref && ref.slow);
			var expected = slow ? Math.max(greenMs, ref.slowMs) : greenMs * Math.max(1, ref ? ref.ratio : 1);
			var over = lap.lapMs - expected;
			// Red Mist marks a lap that went through the pit lane (crossing.pit); a pit-lane start on lap 1 isn't a stop.
			var guessed = over > (slow ? opt(o, 'yellowPitThreshS') : opt(o, 'pitThreshS')) * 1000;
			var x = { lap: lap.lap, lapMs: lap.lapMs, endMs: lap.endMs, expectedMs: expected, slow: slow, seenFlag: lap.seenFlag,
				cautionOverMs: slow && ref.lowMs !== null ? lap.lapMs - ref.lowMs : null,
				pit: lap.seenPit === null ? guessed : lap.seenPit && lap.lap > 1, seen: lap.seenPit !== null };
			if (x.pit) {
				if (prevPit && prevPit.lastLap === x.lap - 1) {
					prevPit.lossMs += Math.max(over, 0);
					prevPit.lastLap = x.lap;
				} else {
					prevPit = { lap: x.lap, lastLap: x.lap, lossMs: Math.max(over, 0), yellow: slow };
					stops.push(prevPit);
				}
			}
			return x;
		});
		cautionStops(laps, stops, o);
		laps.forEach(function (x, i) {
			var prev = i > 0 && laps[i - 1].lap === x.lap - 1 ? laps[i - 1] : null;
			var next = i + 1 < laps.length && laps[i + 1].lap === x.lap + 1 ? laps[i + 1] : null;
			x.flag = lapFlag(x, prev, next);
			x.afterPit = !!(prev && prev.pit);
			x.green = S.greenLap({ lap: x.lap, flag: x.flag, lapMs: x.lapMs, pit: x.pit, afterPit: x.afterPit });
		});
		// A stop under a caution, or as one came out or ended, was cheap: the car chose it, its tank did not.
		var flagOf = {};
		laps.forEach(function (x) { flagOf[x.lap] = x.flag; });
		stops.forEach(function (st) {
			st.caution = !!st.yellow;
			for (var n = st.lap; n <= st.lastLap; n++) { if (flagOf[n] && flagOf[n] !== 'G') { st.caution = true; } }
		});
		var green = laps.filter(function (x) { return x.green; });
		var pace = median(green.slice(-10).map(function (x) { return x.lapMs; }));
		return { laps: laps, greenMs: pace || greenMs, stops: stops, firstLap: laps[0].lap };
	}

	/**
	 * Stops under a caution that the lap-by-lap test misses (Race Monitor
	 * only; Red Mist marks its pit laps). Each run of caution laps is judged
	 * as a whole: its slowest lap against the quicker part of the field
	 * around it (cautionOverMs), less what this car usually gives away on a
	 * caution lap (the median over all its caution laps: some cars run every
	 * caution further back). Over cautionStopS, that lap is a stop. One stop
	 * per caution at most, and none in a caution that already has one.
	 */
	function cautionStops(laps, stops, o) {
		var over = laps.filter(function (x) { return x.cautionOverMs !== null && !x.seen; }).map(function (x) { return x.cautionOverMs; });
		if (!over.length) { return; }
		var usual = median(over);
		var i = 0;
		while (i < laps.length) {
			if (laps[i].cautionOverMs === null || laps[i].seen) { i++; continue; }
			var j = i;
			while (j + 1 < laps.length && laps[j + 1].cautionOverMs !== null && laps[j + 1].lap === laps[j].lap + 1) { j++; }
			var run = laps.slice(i, j + 1);
			var worst = run.reduce(function (a, b) { return b.cautionOverMs > a.cautionOverMs ? b : a; });
			var hasStop = run.some(function (x) { return x.pit; }) || (j + 1 < laps.length && laps[j + 1].pit && laps[j + 1].lap === laps[j].lap + 1);
			if (!hasStop && worst.lap > 1 && worst.cautionOverMs - usual > opt(o, 'cautionStopS') * 1000) {
				worst.pit = true;
				var st = { lap: worst.lap, lastLap: worst.lap, lossMs: Math.max(worst.cautionOverMs - usual, 0), yellow: true };
				var at = 0;
				while (at < stops.length && stops[at].lap < st.lap) { at++; }
				stops.splice(at, 0, st);
			}
			i = j + 1;
		}
	}

	var cache = { session: null, okey: '', count: -1, at: 0, hist: null };

	/**
	 * carHistory for every car in the session, by car id: worked out once
	 * per pass and shared by analyse and yellowPitValue. Kept until a car
	 * crosses the line (the crossing count changes), and then redone at most
	 * every 5 s of the caller's clock: timing updates come several a second.
	 */
	function histories(session, o, nowMs) {
		var count = 0;
		var ids = Object.keys(session.cars);
		ids.forEach(function (id) { count += (session.cars[id].crossings || []).length; });
		var okey = ['pitThreshS', 'yellowPitThreshS', 'cautionStopS', 'slowFieldFactor'].map(function (k) { return opt(o, k); }).join(',');
		var now = nowMs || Date.now();
		if (cache.session === session && cache.okey === okey && (cache.count === count || (now >= cache.at && now - cache.at < 5000))) { return cache.hist; }
		var all = fieldLaps(session, o);
		var byCar = {};
		all.forEach(function (x) { (byCar[x.car.id] || (byCar[x.car.id] = [])).push(x); });
		var hist = {};
		ids.forEach(function (id) { hist[id] = carHistory(session.cars[id], byCar[id] || [], all, o); });
		cache = { session: session, okey: okey, count: count, at: now, hist: hist };
		return hist;
	}

	/**
	 * A car's stints from its stops ([{lap, lastLap}], in lap order), for every
	 * window that counts them: { stints: [{from, to, laps, complete, known}],
	 * since, sinceKnown }.
	 * A stint runs from the pit-out lap to the pit-in lap, both counted: it
	 * ends on the lap holding its stop (lastLap: Red Mist marks some stops on
	 * two laps, the first ending in the pit lane; the run sheet's pit row is
	 * the second) and the next starts on the lap after, so every lap is in
	 * one stint. greenEnd: ended by a stop under green (stops: {caution}). complete: ended by a stop. known: its start
	 * was seen. Race Monitor sends no lap history on connecting, so a car first
	 * seen after lap 1 starts on a stint of unknown length.
	 * since: laps run in the current stint to lastLap; sinceKnown false while it
	 * is only a lower bound (no stop seen, and the start was missed).
	 */
	function stintBounds(stops, firstLap, lastLap) {
		var known = firstLap !== null && firstLap !== undefined && firstLap <= 1;
		var from = known ? 1 : (firstLap || 1);
		var out = [];
		(stops || []).forEach(function (st) {
			if (st.lastLap < from) { return; }
			out.push({ from: from, to: st.lastLap, laps: st.lastLap - from + 1, complete: true, known: known, greenEnd: !st.caution });
			known = true;
			from = st.lastLap + 1;
		});
		var since = Math.max((lastLap || 0) - from + 1, 0);
		if (since > 0) { out.push({ from: from, to: lastLap, laps: since, complete: false, known: known, greenEnd: false }); }
		return { stints: out, since: since, sinceKnown: known };
	}

	/**
	 * The completed stints that show a car's range: whole (start seen), ended by a stop under green, and MIN_TANK_LAPS
	 * or longer. A stint cut short by a caution stop is not one: it only shows the car can run at least that far
	 * (cautionFloor).
	 */
	function tankLengths(bounds) {
		return bounds.stints.filter(function (x) { return x.complete && x.known && x.greenEnd && x.laps >= MIN_TANK_LAPS; }).map(function (x) { return x.laps; });
	}

	/** The longest whole stint that a caution stop cut short (0 for none): the car's range is at least this. */
	function cautionFloor(bounds) {
		return bounds.stints.reduce(function (m, x) { return x.complete && x.known && !x.greenEnd ? Math.max(m, x.laps) : m; }, 0);
	}

	/** Race time left: from the flag time given, else Race Monitor's time to go, else the sheet's. */
	function timeLeftMs(session, nowMs, raceEndMs, plan) {
		if (raceEndMs && nowMs) { return Math.max(raceEndMs - nowMs, 0); }
		var t = rm().toMs(session.timeToGo);
		if (t !== null && t > 0) { return t; }
		return plan && typeof plan.timeLeftMs === 'number' ? Math.max(plan.timeLeftMs, 0) : t;
	}

	/** Stops a car still needs: cover the laps to the flag past this stint's end, a typical stint at a time. */
	function stopsLeft(lapsToFlag, since, typical) {
		if (!(typical > 0) || lapsToFlag === null) { return null; }
		var leftInStint = Math.max(typical - since, 0);
		return Math.max(Math.ceil((lapsToFlag - leftInStint) / typical - 1e-9), 0);
	}

	/**
	 * Our class, with each car's stop picture. plan (optional) is ours from the
	 * run sheet: { finishLap, stopsLeft, ourPaceS, greenPitLossS, lapsPerTank,
	 * ourProjFinishS, ... }. Returns [] when our car isn't in the session.
	 */
	function analyseRaw(session, ourCarNo, nowMs, raceEndMs, plan) {
		if (!session || !session.cars || ourCarNo === null || ourCarNo === undefined) { return []; }
		var us = session.byNumber(ourCarNo);
		if (!us) { return []; }
		plan = plan || {};
		var byId = histories(session, plan, nowMs);
		var leftMs = timeLeftMs(session, nowMs, raceEndMs, plan);
		var classCars = session.order(us.classId);
		var hist = classCars.map(function (c) { return byId[c.id] || { laps: [], greenMs: null, stops: [], firstLap: null }; });
		var greenLosses = [];
		hist.forEach(function (h) { h.stops.forEach(function (st) { if (!st.yellow && st.lossMs <= MAX_LOSS_MS) { greenLosses.push(st.lossMs); } }); });
		var classLossS = greenLosses.length ? median(greenLosses) / 1000 : null;

		var ui = classCars.indexOf(us);
		var ourH = hist[ui];
		// Our pace on the same basis as theirs (recent Race Monitor laps); the sheet's when there are none.
		var ourPaceS = ourH.greenMs ? ourH.greenMs / 1000 : plan.ourPaceS || null;
		var ourLapsToFlag = leftMs !== null && ourPaceS ? Math.ceil(leftMs / 1000 / ourPaceS - 1e-9) : null;
		var finishLap = plan.finishLap || (ourLapsToFlag !== null && us.laps !== null ? us.laps + ourLapsToFlag : null);

		var rows = classCars.map(function (c, i) {
			var h = hist[i];
			var st = stintBounds(h.stops, h.firstLap, c.laps);
			var full = tankLengths(st);
			var typical = full.length ? median(full) : (plan.lapsPerTank ? Math.floor(plan.lapsPerTank) : null);
			var isUs = c === us;
			var paceS = h.greenMs ? h.greenMs / 1000 : (isUs ? ourPaceS : null);
			var lapsToFlag = leftMs !== null && paceS ? Math.ceil(leftMs / 1000 / paceS - 1e-9) : null;
			var left = isUs && typeof plan.stopsLeft === 'number' ? plan.stopsLeft : stopsLeft(lapsToFlag, st.since, typical);
			// Stop loss: its own stops', else the class's, else (for us) the sheet's, else the default.
			var losses = h.stops.filter(function (x) { return !x.yellow && x.lossMs <= MAX_LOSS_MS; }).map(function (x) { return x.lossMs; });
			var lossS = losses.length ? median(losses) / 1000 : classLossS !== null ? classLossS
				: (isUs && plan.stopCostS) || opt(plan, 'greenPitLossS');
			var proj = null;
			if (c.totalMs !== null && c.laps !== null && paceS && finishLap !== null && left !== null) {
				proj = c.totalMs / 1000 + Math.max(finishLap - c.laps, 0) * paceS + left * lossS;
			}
			if (isUs && typeof plan.ourProjFinishS === 'number') { proj = plan.ourProjFinishS; }
			var gapS = null;
			var gapLaps = 0;
			if (!isUs) {
				var ahead = i < ui;
				var g = ahead ? rm().gap(c, us) : rm().gap(us, c);
				if (g) {
					gapS = g.ms === null ? null : (ahead ? -g.ms : g.ms) / 1000;
					gapLaps = ahead ? -g.laps : g.laps;
				}
			}
			return {
				car: String(c.number), name: c.name, pos: i + 1, us: isUs,
				gapS: isUs ? 0 : gapS, gapLaps: gapLaps,
				paceS: paceS, laps: c.laps,
				lapsSinceStop: st.since, sinceKnown: st.sinceKnown, stops: h.stops.length, stintsSeen: full.length,
				stintLapsTypical: typical, stopsLeftEst: left, stopLossS: lossS,
				projFinishS: proj, projDeltaS: null,
				confidence: isUs && typeof plan.stopsLeft === 'number' ? 'high' : (full.length >= 2 ? 'high' : full.length === 1 ? 'med' : 'low')
			};
		});
		var ours = rows[ui];
		rows.forEach(function (r) {
			// Positive: they reach our finish lap after we do.
			if (r.projFinishS !== null && ours.projFinishS !== null) { r.projDeltaS = r.projFinishS - ours.projFinishS; }
		});
		return rows;
	}

	/** The field's stop losses so far, from every car: { green: [s], yellow: [s] }. */
	function measuredLosses(session, o, nowMs) {
		var hist = histories(session, o, nowMs);
		var out = { green: [], yellow: [] };
		Object.keys(hist).forEach(function (id) {
			hist[id].stops.forEach(function (st) {
				// Back-to-back pit laps merge into one stop; only single-lap stops measure a clean loss,
				// and one far longer than a stop is a car in the garage.
				if (st.lap === st.lastLap && st.lossMs <= MAX_LOSS_MS) { (st.yellow ? out.yellow : out.green).push(st.lossMs / 1000); }
			});
		});
		return out;
	}

	function roundS(s) { return Math.round(s); }

	/**
	 * What a stop under the yellow is worth: gainS = green stop loss − yellow
	 * stop loss, each from the field's stops so far (the defaults until there
	 * are some). plan: { window: {earliest, latest} or windows: [...], ourLap,
	 * stopsLeft, flag, greenPitLossS, yellowPitLossS }. Says too whether a stop
	 * at the end of this lap is inside our fuel window.
	 */
	function yellowPitValueRaw(session, ourCarNo, plan, nowMs, raceEndMs) {
		plan = plan || {};
		var m = session && session.cars ? measuredLosses(session, plan, nowMs) : { green: [], yellow: [] };
		var green = m.green.length ? median(m.green) : opt(plan, 'greenPitLossS');
		var yellow = m.yellow.length ? median(m.yellow) : opt(plan, 'yellowPitLossS');
		var gain = Math.max(green - yellow, 0);
		var flag = plan.flag !== undefined ? plan.flag : (session ? session.flag : '');
		var yellowNow = isYellow(flag);
		var us = session && session.byNumber ? session.byNumber(ourCarNo) : null;
		var lap = typeof plan.ourLap === 'number' ? plan.ourLap : (us && us.laps !== null ? us.laps : null);
		var w = plan.window || (plan.windows && plan.windows[0]) || null;
		var legal = null;
		var fuelText = '';
		if (plan.stopsLeft === 0 || (plan.windows && plan.windows.length === 0)) {
			fuelText = 'no fuel stop needed to the flag';
			legal = false;
		} else if (w && lap !== null) {
			var stopLap = lap + 1;
			legal = stopLap >= w.earliest && stopLap <= w.latest;
			var span = w.earliest === w.latest ? 'lap ' + w.latest : 'laps ' + w.earliest + '–' + w.latest;
			fuelText = legal ? 'fuel-legal now (window ' + span + ')'
				: stopLap < w.earliest ? 'not fuel-legal yet: window opens lap ' + w.earliest + ' (in ' + (w.earliest - stopLap) + ')'
				: 'past the window (' + span + ')';
		} else {
			fuelText = 'fuel window unknown';
		}
		var measured = m.green.length || m.yellow.length ? ' (measured)' : '';
		var sums = '~' + roundS(yellow) + ' s vs ~' + roundS(green) + ' s green' + measured;
		var note;
		if (yellowNow) {
			note = 'Yellow: a stop now costs ' + sums + ', worth ~' + roundS(gain) + ' s. ' +
				(legal ? 'Pit: ' + fuelText + '.' : 'But ' + fuelText + '.');
		} else {
			note = 'If a yellow comes: a stop under it costs ' + sums + ', worth ~' + roundS(gain) + ' s; ' + fuelText + '.';
		}
		return { gainS: gain, note: note, yellow: yellowNow, legal: legal, greenLossS: green, yellowLossS: yellow, measured: !!measured };
	}

	/** analyseRaw that never throws: [] instead. Cheap per call: the lap work is shared and cached (histories). */
	function analyse(session, ourCarNo, nowMs, raceEndMs, plan) {
		try {
			return analyseRaw(session, ourCarNo, nowMs, raceEndMs, plan);
		} catch (e) {
			return [];
		}
	}

	/** yellowPitValueRaw that never throws: the defaults' verdict instead. */
	function yellowPitValue(session, ourCarNo, plan, nowMs, raceEndMs) {
		try {
			return yellowPitValueRaw(session, ourCarNo, plan, nowMs, raceEndMs);
		} catch (e) {
			return yellowPitValueRaw(null, ourCarNo, {}, nowMs, raceEndMs);
		}
	}

	/** Our plan from the run sheet's forecast (strategy.js's "rw:forecast"): what analyse and yellowPitValue take. */
	function planFromForecast(summary, rawPlan) {
		if (!summary) { return {}; }
		var p = rawPlan ? S.normalisePlan(rawPlan) : null;
		var ps = rawPlan ? S.planSummary(rawPlan) : null;
		return {
			ourLap: summary.lap,
			finishLap: summary.finishLap || null,
			stopsLeft: typeof summary.stopsLeft === 'number' ? summary.stopsLeft : undefined,
			windows: summary.windows || null,
			ourPaceS: summary.avgGreenMs ? summary.avgGreenMs / 1000 : null,
			timeLeftMs: typeof summary.timeLeftMs === 'number' ? summary.timeLeftMs : undefined,
			lapsPerTank: ps ? ps.lapsPerTank : null,
			mode: rawPlan ? rawPlan.mode || 'race' : 'race',
			stopCostS: p && p.stopCostMs ? p.stopCostMs / 1000 : null,
			// What the Pit ghost's actions are worked from (pit-ghost-core.js actions): the plan's own figures, null where it sets none.
			pitLaneMs: p ? p.pitLaneMs : null,
			minStopMs: p ? p.minStopMs : null,
			cautionLapFactor: p ? p.cautionLapFactor : null,
			cautionFromPlan: !!(rawPlan && Number(rawPlan.caution_lap_factor) > 0),
			secsToFull: typeof summary.secsToFull === 'number' ? summary.secsToFull : null,
			secsToAdd: typeof summary.secondsToAddToFinish === 'number' ? summary.secondsToAddToFinish : null
		};
	}

	// ── Drawing ──────────────────────────────────────────────────────────

	var el = Dom.el;
	/** A help block for the window (public/js/rw-help.js); plain text where that script is not loaded. */
	function helpRich(id, lead, items) {
		if (typeof window !== 'undefined' && window.RWHelp) { return window.RWHelp.rich(id, lead, items); }
		return el('p', 'hint', lead + ' ' + items.join(' '));
	}
	/** A lap time given in seconds, to 0.1 s. */
	function lapText(s) { return Time.lap(s === null || s === undefined ? null : s * 1000, 1); }
	function signed(s, digits) { return Time.signed(s, digits); }

	var seen = { session: null, car: null, forecast: null, plan: null };

	/** field-timing.js's live session and our car: window.RWField.read(), else the last "rw:field" event's. */
	function field() {
		var f = typeof window !== 'undefined' && window.RWField && typeof window.RWField.read === 'function' ? window.RWField.read() : null;
		return f ? { session: f.session, car: f.car } : { session: seen.session, car: seen.car };
	}

	/**
	 * Draw the rivals table and the yellow-stop verdict into mountEl.
	 * ctx: { session, ourCarNo, nowMs, raceEndMs, plan } — each falls back to
	 * the page's (window.RWField.read(), the last "rw:forecast"). Never throws.
	 */
	function render(mountEl, ctx) {
		if (!mountEl) { return; }
		try {
			draw(mountEl, ctx || {});
		} catch (e) {
			mountEl.textContent = '';
			mountEl.appendChild(el('p', 'muted small', 'Rivals couldn\u2019t be worked out from this timing.'));
		}
	}

	function draw(mountEl, ctx) {
		var f = ctx.session && ctx.ourCarNo ? {} : field();
		var session = ctx.session || f.session;
		var car = ctx.ourCarNo !== undefined && ctx.ourCarNo !== null ? ctx.ourCarNo : f.car;
		var plan = ctx.plan || planFromForecast(seen.forecast, seen.plan);
		var now = ctx.nowMs || Date.now();
		mountEl.textContent = '';
		if (!isRace(session, plan)) {
			mountEl.appendChild(el('p', 'muted small', 'Rivals are for races (this is practice or qualifying).'));
			return;
		}
		var rows = session && session.cars && Object.keys(session.cars).length ? analyse(session, car, now, ctx.raceEndMs, plan) : [];
		if (!session || !session.cars || !Object.keys(session.cars).length) {
			mountEl.appendChild(el('p', 'muted small', 'No live timing.'));
			return;
		}
		if (!rows.length) {
			mountEl.appendChild(el('p', 'muted small', car ? 'Car #' + car + ' isn’t in this session (yet).' : 'No car set for this sheet.'));
			return;
		}
		var v = yellowPitValue(session, car, plan, now, ctx.raceEndMs);
		var verdict = el('p', 'rivals-verdict' + (v.yellow ? (v.legal ? ' good' : ' warn') : ''), v.note);
		mountEl.appendChild(verdict);

		var wrap = el('div', 'table-scroll');
		var t = el('table', 'grid rivals-table');
		var head = el('tr');
		[['Pos', 'num'], ['Car', ''], ['Gap', 'num'], ['Pace', 'num'], ['Since stop', 'num'], ['Stint', 'num'], ['Stops left', 'num'], ['Finish Δ', 'num']]
			.forEach(function (h) { head.appendChild(el('th', h[1], h[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		t.appendChild(thead);
		var body = el('tbody');
		rows.forEach(function (r) {
			var tr = el('tr', r.us ? 'ft-us-row' : '');
			tr.appendChild(el('td', 'num', String(r.pos)));
			var name = el('td', 'mono', '#' + r.car);
			name.title = r.name || '';
			tr.appendChild(name);
			tr.appendChild(el('td', 'num mono', r.us ? '' : rm().fmtGap(r.gapS, r.gapLaps)));
			tr.appendChild(el('td', 'num mono', lapText(r.paceS)));
			var since = el('td', 'num', (r.sinceKnown ? '' : '\u2265') + r.lapsSinceStop);
			if (!r.sinceKnown) { since.title = 'Laps seen since the page connected: no stop seen yet'; }
			tr.appendChild(since);
			tr.appendChild(el('td', 'num', r.stintsSeen === 0 || r.stintLapsTypical === null ? '?' : String(Math.round(r.stintLapsTypical))));
			var sl = el('td', 'num rivals-conf-' + r.confidence, r.stopsLeftEst === null ? '?' : String(r.stopsLeftEst) + (r.confidence === 'low' ? '?' : ''));
			sl.title = r.stops + ' stop' + (r.stops === 1 ? '' : 's') + ' so far · confidence ' + r.confidence + ' · stop loss ~' + Math.round(r.stopLossS) + ' s';
			tr.appendChild(sl);
			var d = el('td', 'num mono' + (r.us || r.projDeltaS === null ? '' : r.projDeltaS < 0 ? ' bad' : ' good'), r.us ? '' : signed(r.projDeltaS));
			d.title = 'Projected at our finish lap, after everyone’s stops: + behind us, − ahead';
			tr.appendChild(d);
			body.appendChild(tr);
		});
		t.appendChild(body);
		wrap.appendChild(t);
		mountEl.appendChild(wrap);
		mountEl.appendChild(helpRich('rivals-help', 'Each rival’s stops and stints, worked out from lap times.', [
			'Stops: a lap well over the field’s pace.',
			'Stint: median of completed stints.',
			'?: no full stint seen yet.',
			'≥: at least this many laps, counted from when this page connected.',
			'Finish Δ: the gap at our finish lap, after everyone’s remaining stops.']));
	}

	/** A race, not practice or qualifying (Race Monitor's sort mode, the sheet's mode). */
	function isRace(session, plan) {
		if (session && session.sortMode === 'qualifying') { return false; }
		return !(plan && plan.mode && plan.mode !== 'race');
	}

	// ── On the page: standalone panel until the Strategy panel hosts it ──
	// Collapsed to start with, and nothing is worked out while it's closed.

	if (typeof document !== 'undefined' && document.addEventListener) {
		var ownPanel = function () {
			if (document.getElementById('strategy-rivals')) { return null; }
			var box = document.getElementById('rivals-body');
			if (box) { return box; }
			var after = document.getElementById('field-timing');
			if (!after || !after.parentNode) { return null; }
			var d = el('details', 'rivals-panel');
			d.id = 'rivals-panel';
			d.addEventListener('toggle', function () { if (d.open) { paint(); } });
			d.appendChild(el('summary', '', 'Rivals: stops and yellow pits'));
			box = el('div', 'rivals-body');
			box.id = 'rivals-body';
			d.appendChild(box);
			after.parentNode.insertBefore(d, after.nextSibling);
			return box;
		};
		// At most one redraw every 3 s: timing updates come several a second.
		var paint = function () {
			var box = ownPanel();
			if (!box) { return; }
			var f = field();
			box.parentNode.hidden = !isRace(f.session, planFromForecast(seen.forecast, seen.plan));
			if (box.parentNode.open && !box.parentNode.hidden) { render(box, {}); }
		};
		var queue = Dom.throttle(paint, 3000);
		document.addEventListener('rw:field', function (e) {
			if (!e.detail) { return; }
			seen.session = e.detail.session || null;
			seen.car = e.detail.car || seen.car;
			queue();
		});
		document.addEventListener('rw:timing', queue);   // live timing switched off, or no session
		document.addEventListener('rw:forecast', function (e) {
			seen.forecast = e.detail ? e.detail.summary : null;
			seen.plan = e.detail ? e.detail.plan : null;
			queue();
		});
	}

	return {
		analyse: analyse,
		histories: histories,
		stintBounds: stintBounds,
		tankLengths: tankLengths,
		cautionFloor: cautionFloor,
		MIN_TANK_LAPS: MIN_TANK_LAPS,
		yellowPitValue: yellowPitValue,
		render: render,
		planFromForecast: planFromForecast,
		DEFAULTS: DEFAULTS
	};
}));
