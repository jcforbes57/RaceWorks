/*
 * field-race.js: the numbers behind the control screen's competitor windows
 * (public/js/windows/competitors.js): Battle, Gap evolution, Cars closing,
 * Pit ghost and the Driver report. Pure: a live session in (rmonitor.js's RMonitor.Session, or Red
 * Mist's, which keeps the same car records), plain objects out. Tested on two
 * real COTA fields by `node tests/field-race.test.js`.
 *
 * Laps and stops come from strategy-rivals.js's per-car history (one pass
 * over the field, cached): Red Mist marks each lap that went through the pit
 * lane, and those marks stand; with Race Monitor alone, stops are inferred
 * from lap times (sourceNote says which). Every pace, trend and projection
 * uses green racing laps only, by RWStrategy.greenLap (strategy-engine.js),
 * and says so in its footnote. Each lap's flag is Red Mist's track flag at
 * the line when it sends one, else a lap the whole field ran slow is a
 * caution lap (strategy-rivals.js lapFlag).
 *
 * Signs: a gap is the other car's race time minus ours at the same lap
 * count, so positive is behind us; a gain is how much that moved in our
 * favour over a lap (positive: we gained).
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./rmonitor.js'), require('./strategy-engine.js'), require('./strategy-rivals.js'), require('./track-map-core.js'));
	} else {
		root.RWFieldRace = factory(root.RMonitor, root.RWStrategy, root.RWRivals, root.TrackMapCore);
	}
})(typeof self !== 'undefined' ? self : this, function (R, S, RV, T) {
	'use strict';

	var DEFAULTS = {
		trendLaps: 5,          // trend: mean gain over this many laps green for both cars
		projectionLaps: 10,    // projection: least squares over this many
		closingS: 0.5,         // gaining or losing less than this per lap is holding station
		outOfReachS: 1.5,      // needing more than this per lap to catch is out of reach
		contactRedS: 10,       // cars closing: red under this many seconds to contact
		contactAmberS: 30,     // amber under this
		dueWithinLaps: 10,     // pit ghost: rivals due to stop within this many laps
		soonLaps: 10           // battle: catching (or being caught) within this many laps beats the picture after the stops
	};

	/** The callouts the Battle window gives a rival, in words. */
	var CALLOUTS = {
		push: { label: 'Push', level: 'good', why: 'Catching them before the flag at this rate' },
		'push-harder': { label: 'Push harder', level: 'warn', why: 'Not catching them in time at this rate; the target lap does it' },
		'out-of-reach': { label: 'Out of reach', level: 'muted', why: 'It would take lapping over 1.5 s quicker than we run now, or they are a lap or more ahead' },
		defend: { label: 'Defend', level: 'bad', why: 'Catching us before the flag at this rate' },
		safe: { label: 'Safe', level: 'good', why: 'Not catching us before the flag at this rate' },
		'pit-gain': { label: 'Gains in the pits', level: 'good', why: 'Ahead now, behind us at the flag once everyone has made their stops' },
		'net-rival': { label: 'Net rival', level: 'warn', why: 'Behind now, ahead of us at the flag once everyone has made their stops' }
	};

	var FLAG_ITEMS = ['Lap flags: Red Mist\u2019s track flag at the line, when it sends one.', 'Without it, a lap the whole field ran slow is a caution lap, and the laps either side are part-caution.'];

	function opt(o, k) { return o && typeof o[k] === 'number' && isFinite(o[k]) ? o[k] : DEFAULTS[k]; }
	function median(xs) { return S.median(xs); }

	/** Where the pit stops came from, for the window's note. */
	function sourceItems(source) {
		return source === 'redmist'
			? ['Stops and drivers come from Red Mist.']
			: ['Race Monitor sends no pit or driver data.', 'Stops are inferred from laps well over the field’s pace. Stops under a caution can be missed.'];
	}
	function sourceNote(source) { return sourceItems(source).join(' '); }

	var emptyHist = { laps: [], greenMs: null, stops: [], firstLap: null };
	function histOf(session, car) {
		return RV.histories(session, {}, session.updatedAt || 0)[car.id] || emptyHist;
	}

	/**
	 * One car's laps: { source, laps: [{lap, lapMs, endMs, pit, afterPit, slow, green, driver}],
	 * stops: [{lap, lastLap}], stopCount, sinceStop, sinceKnown, greenMs } or null.
	 */
	function laps(session, number) {
		var car = session && session.byNumber ? session.byNumber(number) : null;
		if (!car) { return null; }
		var h = histOf(session, car);
		var seen = h.laps.some(function (x) { return x.seen; });
		var drivers = {};
		(car.crossings || []).forEach(function (x) { if (x.lap !== null && x.driver) { drivers[x.lap] = x.driver; } });
		var out = h.laps.map(function (x) {
			return { lap: x.lap, lapMs: x.lapMs, endMs: x.endMs, pit: x.pit, afterPit: x.afterPit, slow: x.slow, flag: x.flag, green: x.green, driver: drivers[x.lap] || null };
		});
		var last = h.stops.length ? h.stops[h.stops.length - 1] : null;
		var known = h.firstLap !== null && h.firstLap <= 1;
		var count = typeof car.pitCount === 'number' && isFinite(car.pitCount) && seen ? car.pitCount : h.stops.length;
		return {
			source: seen || session.source === 'redmist' ? 'redmist' : 'inferred',
			laps: out, stops: h.stops.map(function (st) { return { lap: st.lap, lastLap: st.lastLap }; }),
			stopCount: count,
			sinceStop: car.laps === null ? null : Math.max(car.laps - (last ? last.lastLap : known ? 0 : (h.firstLap || 1) - 1), 0),
			sinceKnown: !!last || known,
			greenMs: h.greenMs
		};
	}

	/** Green pace: the median of the last 10 green racing laps (strategy-rivals.js works it out with the stops). */
	function greenPaceMs(L) { return L ? L.greenMs : null; }

	/** A car's race time when it completed n laps, from its gap history. */
	function totalAt(car, n) {
		if (car.laps === n && car.totalMs !== null) { return car.totalMs; }
		for (var i = car.history.length - 1; i >= 0; i--) { if (car.history[i].laps === n) { return car.history[i].totalMs; } }
		return null;
	}

	function fit(points) {
		var n = points.length;
		if (n < 2) { return null; }
		var mx = 0, my = 0;
		points.forEach(function (p) { mx += p.lap; my += p.gapMs; });
		mx /= n; my /= n;
		var sxy = 0, sxx = 0;
		points.forEach(function (p) { sxy += (p.lap - mx) * (p.gapMs - my); sxx += (p.lap - mx) * (p.lap - mx); });
		if (sxx === 0) { return null; }
		return { msPerLap: sxy / sxx, meanLap: mx, meanGapMs: my, laps: n };
	}

	/**
	 * The gap to another car at every lap count both have completed:
	 * { points: [{lap, gapMs, gainMs, green}], trendMsPerLap, projection: {msPerLap, laps, zeroLap} }.
	 * A lap is green when it was a green racing lap for both cars. Trend: the
	 * mean gain over the last 5 such laps; projection: a straight line through
	 * the last 10 (zeroLap: when the gap would close, null if it doesn't).
	 */
	function gapSeries(session, usNo, otherNo, o) {
		var out = { points: [], trendMsPerLap: null, projection: null };
		var us = session && session.byNumber ? session.byNumber(usNo) : null;
		var them = session && session.byNumber ? session.byNumber(otherNo) : null;
		if (!us || !them || us === them) { return out; }
		var greenOf = function (L) { var m = {}; (L ? L.laps : []).forEach(function (x) { m[x.lap] = x.green; }); return m; };
		var gu = greenOf(laps(session, usNo));
		var gt = greenOf(laps(session, otherNo));
		var prev = null;
		us.history.forEach(function (h) {
			var t = totalAt(them, h.laps);
			if (t === null || h.laps < 1) { prev = null; return; }
			var gap = t - h.totalMs;
			out.points.push({ lap: h.laps, gapMs: gap, gainMs: prev === null || prev.lap !== h.laps - 1 ? null : gap - prev.gapMs, green: !!(gu[h.laps] && gt[h.laps]) });
			prev = { lap: h.laps, gapMs: gap };
		});
		var greens = out.points.filter(function (p) { return p.green && p.gainMs !== null; });
		var nT = opt(o, 'trendLaps');
		if (greens.length >= nT) {
			var last = greens.slice(-nT);
			out.trendMsPerLap = last.reduce(function (a, p) { return a + p.gainMs; }, 0) / nT;
		}
		var nP = opt(o, 'projectionLaps');
		var f = greens.length >= nP ? fit(greens.slice(-nP)) : null;
		if (f) {
			var zero = f.msPerLap !== 0 ? f.meanLap - f.meanGapMs / f.msPerLap : null;
			var lastLap = out.points[out.points.length - 1].lap;
			out.projection = { msPerLap: f.msPerLap, laps: f.laps, meanLap: f.meanLap, meanGapMs: f.meanGapMs, zeroLap: zero !== null && zero > lastLap ? Math.ceil(zero) : null };
		}
		return out;
	}

	// A stint's fall-off needs this many green laps.
	var FALLOFF_MIN_LAPS = 5;

	/** The median of the slopes (ms per lap) between every pair of laps. */
	function medianSlope(xs) {
		var slopes = [];
		for (var i = 0; i < xs.length; i++) {
			for (var j = i + 1; j < xs.length; j++) {
				if (xs[j].lap !== xs[i].lap) { slopes.push((xs[j].lapMs - xs[i].lapMs) / (xs[j].lap - xs[i].lap)); }
			}
		}
		return slopes.length ? median(slopes) : null;
	}

	/**
	 * A car's stints from laps(): [{n, from, to, laps, driver, greenLaps,
	 * greenMs, falloffMsPerLap, complete}]. A stint ends on the lap holding its
	 * stop (lastLap: Red Mist marks some stops on two laps, the first ending in
	 * the pit lane; the run sheet's pit row is the second); the next starts on
	 * the lap after. driver: the one
	 * who drove most of its laps (Red Mist), else null. greenMs: the median
	 * green racing lap; falloffMsPerLap: how much slower each lap got across
	 * the stint, the median of the slopes between every pair of its green
	 * laps (one slow lap, a start or traffic, barely moves it; +: slowing),
	 * null under 5 green laps.
	 * complete: ended by a stop (the last stint is still running).
	 * lengthsOnly: skip the fall-off (null), for callers that only count laps
	 * (its pairwise slopes are most of the cost).
	 */
	function stints(L, lengthsOnly) {
		if (!L || !L.laps || !L.laps.length) { return []; }
		var first = L.laps[0].lap;
		var last = L.laps[L.laps.length - 1].lap;
		var bounds = [];
		var from = first;
		(L.stops || []).forEach(function (st) {
			if (st.lastLap < from) { return; }
			bounds.push([from, st.lastLap, true]);
			from = st.lastLap + 1;
		});
		if (from <= last) { bounds.push([from, last, false]); }
		return bounds.map(function (b, i) {
			var mine = L.laps.filter(function (x) { return x.lap >= b[0] && x.lap <= b[1]; });
			var count = {};
			var driver = null;
			mine.forEach(function (x) { if (x.driver) { count[x.driver] = (count[x.driver] || 0) + 1; if (!driver || count[x.driver] > count[driver]) { driver = x.driver; } } });
			var green = mine.filter(function (x) { return x.green; });
			var slope = !lengthsOnly && green.length >= FALLOFF_MIN_LAPS ? medianSlope(green) : null;
			return {
				n: i + 1, from: b[0], to: b[1], laps: b[1] - b[0] + 1, driver: driver, greenLaps: green.length,
				cautionLaps: mine.filter(function (x) { return !x.green && !x.pit; }).length,
				greenMs: green.length ? median(green.map(function (x) { return x.lapMs; })) : null,
				falloffMsPerLap: slope, complete: b[2]
			};
		});
	}

	/** Stints for our car and then each car of the set: [{car, cls, us, source, stints}], cars not in the session left out. */
	function stintTable(session, usNo, set) {
		var cars = [String(usNo)].concat((set || []).map(String).filter(function (n) { return n !== String(usNo); }));
		return cars.map(function (n) {
			var car = session && session.byNumber ? session.byNumber(n) : null;
			var L = car ? laps(session, n) : null;
			if (!L) { return null; }
			return { car: n, cls: session.classes ? session.classes[car.classId] || '' : '', us: n === String(usNo), source: L.source, stints: stints(L) };
		}).filter(Boolean);
	}

	/** A tank as laps run on it: a stint's laps less its pit laps, green or caution. */
	function tankLaps(st) { return st.greenLaps + st.cautionLaps; }
	function tanksOf(L) {
		return stints(L, true).filter(function (x) { return x.complete && x.laps >= MIN_TANK_LAPS; }).map(tankLaps);
	}
	/** The class's usual range: the median over its cars of each one's longest tank. */
	function classTank(session, car) {
		var all = [];
		session.order(car.classId).forEach(function (c) {
			var t = tanksOf(laps(session, c.number));
			if (t.length) { all.push(Math.max.apply(null, t)); }
		});
		return all.length ? median(all) : 0;
	}

	// A stint this short was a splash, a penalty or a repair, not a tank: it says nothing about range.
	var MIN_TANK_LAPS = 8;

	/**
	 * Where each car's next stop falls: for our car and each car of the set,
	 * { car, cls, us, laps, sinceStop, sinceKnown, open, close, basis, startMs,
	 * endMs }. open and close are laps of that car's own count.
	 * Ours come from the sheet's fuel model (ours: { earliest, latest }, the
	 * run sheet's next stop window); with none, ours too as below. Another car's close is where its longest
	 * tank so far runs out, counted in laps run on it (green or caution: a
	 * stint cut short by a stop under a caution understates the range, so the
	 * class's usual longest tank is the floor); open, where its shortest one
	 * ran out. No full tank seen yet: null, with why.
	 * startMs and endMs: the window in race time, at the car's green pace,
	 * for drawing every car on one timeline.
	 */
	function pitCycle(session, usNo, set, ours) {
		var cars = [String(usNo)].concat((set || []).map(String).filter(function (n) { return n !== String(usNo); }));
		var classTanks = {};   // classId -> classTank, once per class per call
		function tankOfClass(car) {
			if (!(car.classId in classTanks)) { classTanks[car.classId] = classTank(session, car); }
			return classTanks[car.classId];
		}
		return cars.map(function (n) {
			var car = session && session.byNumber ? session.byNumber(n) : null;
			var L = car ? laps(session, n) : null;
			if (!L || car.laps === null) { return null; }
			var row = { car: n, cls: session.classes ? session.classes[car.classId] || '' : '', us: n === String(usNo), laps: car.laps,
				sinceStop: L.sinceStop, sinceKnown: L.sinceKnown, open: null, close: null, basis: null, why: null, startMs: null, endMs: null };
			if (row.us && ours && ours.latest !== null && ours.latest !== undefined) {
				row.open = Math.max(ours.earliest === null || ours.earliest === undefined ? ours.latest : ours.earliest, car.laps);
				row.close = Math.max(ours.latest, car.laps);
				row.basis = 'fuel';
			} else {
				var st = stints(L, true);
				var tanks = tanksOf(L);
				if (!tanks.length) {
					row.why = 'No full tank seen yet.';
				} else {
					var last = st[st.length - 1];
					var cur = last && !last.complete ? tankLaps(last) : 0;
					var longest = Math.max(Math.max.apply(null, tanks), tankOfClass(car));
					row.close = car.laps + Math.max(longest - cur, 0);
					row.open = Math.min(car.laps + Math.max(Math.min.apply(null, tanks) - cur, 0), row.close);
					row.basis = 'stints';
					row.tankLaps = longest;
				}
			}
			var pace = L.greenMs;
			if (row.close !== null && pace && car.totalMs !== null) {
				row.startMs = car.totalMs + (row.open - car.laps) * pace;
				row.endMs = car.totalMs + (row.close - car.laps + 1) * pace;
			}
			return row;
		}).filter(Boolean);
	}

	/**
	 * Our car against one other, lap by lap: { source, rows: [{lap, us, them,
	 * deltaMs, gapMs}], greenLaps, meanGreenDeltaMs }. us and them: {lapMs,
	 * pit, green, flag, driver, stint}. deltaMs: their lap minus ours (+: we
	 * were quicker that lap); gapMs: their race time minus ours at that lap
	 * count (+: behind us). The mean delta is over laps green for both.
	 */
	function headToHead(session, usNo, otherNo) {
		var out = { source: 'inferred', rows: [], greenLaps: 0, meanGreenDeltaMs: null };
		var Lu = laps(session, usNo);
		var Lt = laps(session, otherNo);
		if (!Lu || !Lt || String(usNo) === String(otherNo)) { return out; }
		out.source = Lu.source === 'redmist' || Lt.source === 'redmist' ? 'redmist' : 'inferred';
		function side(L) {
			var byLap = {};
			stints(L).forEach(function (st) {
				L.laps.forEach(function (x) {
					if (x.lap >= st.from && x.lap <= st.to) { byLap[x.lap] = { lapMs: x.lapMs, pit: x.pit, green: x.green, flag: x.flag, driver: x.driver, stint: st.n }; }
				});
			});
			return byLap;
		}
		var a = side(Lu), b = side(Lt);
		var gaps = {};
		gapSeries(session, usNo, otherNo).points.forEach(function (p) { gaps[p.lap] = p.gapMs; });
		var sum = 0;
		Object.keys(a).map(Number).sort(function (x, y) { return x - y; }).forEach(function (n) {
			if (!b[n]) { return; }
			var row = { lap: n, us: a[n], them: b[n], deltaMs: b[n].lapMs - a[n].lapMs, gapMs: gaps[n] === undefined ? null : gaps[n] };
			if (a[n].green && b[n].green) { out.greenLaps++; sum += row.deltaMs; }
			out.rows.push(row);
		});
		out.meanGreenDeltaMs = out.greenLaps ? sum / out.greenLaps : null;
		return out;
	}

	/** The projected gap at a lap, on the projection's line. */
	function projectGap(series, lap) {
		var p = series && series.projection;
		return p ? p.meanGapMs + p.msPerLap * (lap - p.meanLap) : null;
	}

	/**
	 * What to do about one rival: { kind, label, level, why, targetS, tailLap }.
	 * c: { lap (ours), lapsLeft, gapS (+ behind), gapLaps (+ laps behind), trendS (our gain per lap, or null),
	 *      ourPaceS, theirPaceS, projDeltaS (+ behind us at the flag after everyone's stops, or null) }.
	 * targetS: the lap time to run (Push: our pace; Push harder: theirs less the gap over the laps left;
	 * Defend: theirs). tailLap: the lap the gap closes, at the trend (Push, Defend) or the target (Push harder).
	 */
	function callout(c, o) {
		var ahead = c.gapS < 0 || (c.gapLaps || 0) < 0;
		var d = Math.abs(c.gapS);
		var t = typeof c.trendS === 'number' && isFinite(c.trendS) ? c.trendS : null;
		var left = c.lapsLeft > 0 ? c.lapsLeft : null;
		var out = function (kind, targetS, tailLap) {
			var k = CALLOUTS[kind];
			return { kind: kind, label: k.label, level: k.level, why: k.why, targetS: targetS === undefined ? null : targetS, tailLap: tailLap === undefined ? null : tailLap };
		};
		var tail = t === null || Math.abs(t) < opt(o, 'closingS') ? null : d / Math.abs(t);
		var soon = tail !== null && tail <= opt(o, 'soonLaps') && (left === null || tail <= left) && (c.gapLaps || 0) === 0;
		if (soon && ahead && t > 0) { return out('push', c.ourPaceS, c.lap + Math.ceil(tail - 1e-9)); }
		if (soon && !ahead && t < 0) { return out('defend', c.theirPaceS, c.lap + Math.ceil(tail - 1e-9)); }
		if (typeof c.projDeltaS === 'number') {
			if (ahead && c.projDeltaS > 0) { return out('pit-gain'); }
			if (!ahead && c.projDeltaS < 0) { return out('net-rival'); }
		}
		if (ahead) {
			if ((c.gapLaps || 0) < 0) { return out('out-of-reach'); }
			if (t !== null && t >= opt(o, 'closingS') && (left === null || d / t <= left)) {
				return out('push', c.ourPaceS, c.lap + Math.ceil(d / t - 1e-9));
			}
			if (left === null) { return out('out-of-reach'); }
			var need = d / left;
			var target = c.theirPaceS !== null && c.theirPaceS !== undefined ? c.theirPaceS - need : null;
			// How much quicker than we run now that is: against our own pace when known, else the gap per lap.
			var harder = target !== null && c.ourPaceS ? c.ourPaceS - target : need;
			if (harder > opt(o, 'outOfReachS')) { return out('out-of-reach'); }
			return out('push-harder', target, c.lap + left);
		}
		if (t !== null && t <= -opt(o, 'closingS') && (left === null || d / -t <= left)) {
			return out('defend', c.theirPaceS, c.lap + Math.ceil(d / -t - 1e-9));
		}
		return out('safe');
	}

	/**
	 * How a rival's pace reads against ours: a classification each window draws its own way (paceChipText for the words).
	 * c: { ahead (the rival is ahead of us), edgeS (the rival's gain on us per lap: + they are quicker; Battle's trend negated),
	 *      recentEdgeS and longEdgeS (the same rate over the last few laps and over a longer fit, or null: their difference is the trend arrow),
	 *      catchLap (the lap the gap closes at this rate, or null) }.
	 * Returns null with no rate, else { kind, level, faster, edgeS (size, per lap), catchLap, trend }:
	 *   kind: 'closing' (behind and quicker: they catch us), 'pulling-away' (ahead and quicker), 'dropping-back' (behind and slower),
	 *         'closing-in' (ahead and slower: we catch them), 'even' (under closingS either way);
	 *   level: 'bad', 'warn', 'good' or 'calm'; trend: 'rising' or 'easing' when the short rate is 0.1 s/lap off the long one, else null.
	 *   catchLap only for 'closing' and 'closing-in'.
	 */
	function paceChip(c, o) {
		if (!c || typeof c.edgeS !== 'number' || !isFinite(c.edgeS)) { return null; }
		var e = c.edgeS, size = Math.abs(e);
		var trend = null;
		if (typeof c.longEdgeS === 'number' && isFinite(c.longEdgeS) && typeof c.recentEdgeS === 'number' && isFinite(c.recentEdgeS)) {
			var d = c.recentEdgeS - c.longEdgeS;
			trend = d > 0.1 ? 'rising' : d < -0.1 ? 'easing' : null;
		}
		if (size < opt(o, 'closingS')) { return { kind: 'even', level: 'calm', faster: null, edgeS: size, catchLap: null, trend: null }; }
		var faster = e > 0, kind, level;
		if (c.ahead) { kind = faster ? 'pulling-away' : 'closing-in'; level = faster ? 'warn' : 'good'; }
		else { kind = faster ? 'closing' : 'dropping-back'; level = faster ? 'bad' : 'good'; }
		var catches = kind === 'closing' || kind === 'closing-in';
		return { kind: kind, level: level, faster: faster, edgeS: size, catchLap: catches && typeof c.catchLap === 'number' ? c.catchLap : null, trend: trend };
	}

	/** The chip's words: "\u25b2 0.8 s/lap faster \u2197 \u00b7 catches us L74", "\u25bc 0.5 s/lap slower". */
	function paceChipText(chip) {
		if (!chip) { return ''; }
		if (chip.kind === 'even') { return '\u2248 same pace'; }
		var t = (chip.faster ? '\u25b2 ' : '\u25bc ') + chip.edgeS.toFixed(1) + ' s/lap ' + (chip.faster ? 'faster' : 'slower');
		if (chip.trend) { t += chip.trend === 'rising' ? ' \u2197' : ' \u2198'; }
		if (chip.catchLap !== null) { t += ' \u00b7 ' + (chip.kind === 'closing' ? 'catches us L' : 'we catch them L') + chip.catchLap; }
		return t;
	}

	/**
	 * The Battle window: the focus car and its comparison set as rows
	 * { car, us, name, cls, gapS, gapLaps, trendS, lastS, driver, stops, sinceStop, sinceKnown, paceS, callout }.
	 * ctx: { lapsLeft, rivals (RWRivals.analyse rows, for stops left and the finish after everyone's stops) }.
	 */
	function battle(session, usNo, set, ctx, o) {
		ctx = ctx || {};
		var us = session && session.byNumber ? session.byNumber(usNo) : null;
		if (!us) { return { rows: [], source: null, footnote: footnote(null) }; }
		var Lus = laps(session, usNo);
		var byCar = {};
		(ctx.rivals || []).forEach(function (r) { byCar[String(r.car)] = r; });
		var row = function (car) {
			var L = laps(session, car.number);
			var isUs = car === us;
			var g = isUs ? null : R.gap(us, car);
			var behindFirst = g && g.ms !== null && car.laps !== null && us.laps !== null && car.laps <= us.laps;
			if (!isUs && !behindFirst) { var g2 = R.gap(car, us); if (g2) { g = { ms: g2.ms === null ? null : -g2.ms, laps: -g2.laps }; } }
			var series = isUs ? null : gapSeries(session, usNo, car.number, o);
			var lastDriver = L && L.laps.length ? L.laps[L.laps.length - 1].driver : null;
			var r = {
				car: String(car.number), us: isUs, name: car.name || '', cls: session.classes ? session.classes[car.classId] || '' : '',
				gapS: isUs ? 0 : g && g.ms !== null ? g.ms / 1000 : null, gapLaps: isUs ? 0 : g ? g.laps : 0,
				trendS: series && series.trendMsPerLap !== null ? series.trendMsPerLap / 1000 : null,
				trendLongS: series && series.projection ? series.projection.msPerLap / 1000 : null,
				lastS: car.lastMs ? car.lastMs / 1000 : null,
				driver: car.driver || lastDriver || null,
				stops: L ? L.stopCount : null, sinceStop: L ? L.sinceStop : null, sinceKnown: L ? L.sinceKnown : false,
				paceS: L && L.greenMs ? L.greenMs / 1000 : null, callout: null, chip: null
			};
			if (!isUs && r.gapS !== null) {
				var rv = byCar[r.car];
				r.callout = callout({ lap: us.laps, lapsLeft: ctx.lapsLeft, gapS: r.gapS, gapLaps: r.gapLaps, trendS: r.trendS,
					ourPaceS: Lus && Lus.greenMs ? Lus.greenMs / 1000 : null, theirPaceS: r.paceS,
					projDeltaS: rv && typeof rv.projDeltaS === 'number' ? rv.projDeltaS : null }, o);
				// Pace chip: from the same trend and its longer fit; the catch lap is the callout's own when it is one of catching or being caught.
				if (r.trendS !== null) {
					var co = r.callout;
					r.chip = paceChip({ ahead: r.gapS < 0 || r.gapLaps < 0, edgeS: -r.trendS, recentEdgeS: -r.trendS, longEdgeS: r.trendLongS === null ? null : -r.trendLongS,
						catchLap: co && (co.kind === 'push' || co.kind === 'defend') ? co.tailLap : null }, o);
				}
			}
			return r;
		};
		var rows = [row(us)];
		(set || []).forEach(function (n) {
			var c = session.byNumber(n);
			if (c && c !== us) { rows.push(row(c)); }
		});
		return { rows: rows, source: Lus ? Lus.source : null, footnote: footnote(Lus ? Lus.source : null) };
	}

	/** The Battle window's explanation as lines: the lead, then the bullets. */
	function footnote(source) {
		return ['Each car in the comparison set against ours.',
			'Gap: their race time minus ours at the same lap count. + means they are behind.',
			'Trend: our gain per lap over the last 5 laps that were green racing laps for both cars.',
			'Push and Defend need a trend of ' + DEFAULTS.closingS + ' s a lap or more; under that the gap is holding.',
			'Out of reach: over ' + DEFAULTS.outOfReachS + ' s a lap quicker than we run now.',
			S.GREEN_LAPS_RULE].concat(FLAG_ITEMS, source ? sourceItems(source) : []);
	}

	/**
	 * How far behind us on the road a car is (ms), from the latest line
	 * crossings: one that crossed after us is that far behind; one that
	 * crossed before us is a lap less that far behind.
	 */
	function roadBehindMs(usTotalMs, theirTotalMs, theirLapMs) {
		return theirTotalMs >= usTotalMs ? theirTotalMs - usTotalMs : theirLapMs - (usTotalMs - theirTotalMs);
	}

	/**
	 * Cars closing: who catches us on the road within a lap, any class.
	 * { hidden, why, cars: [{car, cls, roadS, closingS (per lap), lapsToContact, contactS, level}] }, soonest first.
	 * nowRaceMs: race time now. Hidden under a caution (the session's flag,
	 * or our last lap run slow), when passing isn't racing.
	 */
	function closing(session, usNo, nowRaceMs, o) {
		var us = session && session.byNumber ? session.byNumber(usNo) : null;
		if (!us || us.totalMs === null) { return { hidden: true, why: 'Our car isn’t in the timing yet.', cars: [] }; }
		var Lus = laps(session, usNo);
		var lastUs = Lus && Lus.laps.length ? Lus.laps[Lus.laps.length - 1] : null;
		if (S.isCautionFlag(session.flag) || (lastUs && lastUs.slow)) {
			return { hidden: true, why: 'Caution: no racing to the line.', cars: [] };
		}
		var ourPace = Lus && Lus.greenMs;
		if (!ourPace) { return { hidden: false, why: 'Needs our green pace (a few green racing laps).', cars: [] }; }
		var cars = [];
		Object.keys(session.cars).forEach(function (id) {
			var c = session.cars[id];
			if (c === us || c.totalMs === null) { return; }
			var h = histOf(session, c);
			var pace = h.greenMs;
			if (!pace || pace >= ourPace) { return; }
			// Not seen at the line for over a lap and a half: in the garage or out, not on the road.
			if ((nowRaceMs || us.totalMs) - c.totalMs > pace * 1.5) { return; }
			var road = roadBehindMs(us.totalMs, c.totalMs, pace);
			var closingMs = ourPace - pace;
			var since = (nowRaceMs || us.totalMs) - Math.max(us.totalMs, c.totalMs);
			var now = road - closingMs * Math.max(since, 0) / ourPace;
			if (now < 0) { now += pace; }
			var lapsTo = now / closingMs;
			if (lapsTo > 1) { return; }
			var contactS = now / closingMs * ourPace / 1000;
			var series = gapSeries(session, usNo, c.number, o);
			var chip = paceChip({ ahead: false, edgeS: closingMs / 1000, recentEdgeS: series.trendMsPerLap === null ? null : -series.trendMsPerLap / 1000, longEdgeS: closingMs / 1000,
				catchLap: us.laps === null ? null : us.laps + Math.max(Math.ceil(lapsTo - 1e-9), 1) }, o);
			cars.push({ car: String(c.number), cls: session.classes ? session.classes[c.classId] || '' : '', roadS: now / 1000, closingS: closingMs / 1000,
				chip: chip, lapsToContact: lapsTo, contactS: contactS, level: contactS < opt(o, 'contactRedS') ? 'red' : contactS < opt(o, 'contactAmberS') ? 'amber' : null });
		});
		cars.sort(function (a, b) { return a.contactS - b.contactS; });
		return { hidden: false, why: '', cars: cars, ourPaceMs: ourPace, footnote: ['Paces: median of each car’s last 10 green racing laps.', S.GREEN_LAPS_RULE].concat(FLAG_ITEMS) };
	}

	/**
	 * Where on the lap each car closing on us (closing()) reaches us: our
	 * place on the lap now plus its seconds to contact at our green pace.
	 * ourFrac: our fraction of the lap from the line now, from our GPS fix;
	 * null to reckon it from timing (time since our last crossing over our
	 * pace). { hidden, why, ourFrac, from: 'gps'|'timing', points: [{car,
	 * level, contactS, frac}] }, soonest first.
	 */
	function catchPoints(session, usNo, nowRaceMs, ourFrac, o) {
		var c = closing(session, usNo, nowRaceMs, o);
		var out = { hidden: c.hidden, why: c.why, ourFrac: null, from: ourFrac === null || ourFrac === undefined ? 'timing' : 'gps', points: [] };
		if (c.hidden || !c.ourPaceMs) { return out; }
		var us = session.byNumber(usNo);
		out.ourFrac = out.from === 'gps' ? ourFrac : Math.min(Math.max((nowRaceMs - us.totalMs) / c.ourPaceMs, 0), 0.999);
		out.points = c.cars.map(function (x) {
			var f = out.ourFrac + x.contactS * 1000 / c.ourPaceMs;
			return { car: x.car, level: x.level, contactS: x.contactS, frac: f - Math.floor(f) };
		});
		return out;
	}

	/**
	 * Pit ghost: { now, afterDue }. now: where we'd rejoin our class if we
	 * stopped this lap, losing pitLossMs (rmonitor.js's pitGhost). afterDue:
	 * the same once the rivals due to stop within 10 laps have made their
	 * stops too ({ position, due: [car numbers], lossMs: { car: its stop loss } }), or null when none are due.
	 * rivals: RWRivals.analyse rows (stintLapsTypical, lapsSinceStop, stopsLeftEst, stopLossS).
	 */
	function ghost(session, usNo, pitLossMs, rivals, o) {
		var now = R.pitGhost(session, usNo, pitLossMs);
		if (!now) { return { now: null, afterDue: null }; }
		var within = opt(o, 'dueWithinLaps');
		var due = {};
		(rivals || []).forEach(function (r) {
			if (r.us || !(r.stopsLeftEst > 0) || !(r.stintLapsTypical > 0) || !(r.stopLossS > 0)) { return; }
			if (r.stintLapsTypical - r.lapsSinceStop <= within && session.byNumber(r.car)) { due[String(r.car)] = r.stopLossS * 1000; }
		});
		var nums = Object.keys(due);
		if (!nums.length) { return { now: now, afterDue: null }; }
		// The same sum on a view of the session where each due car has already lost its stop.
		var swap = function (c) {
			if (!c || due[String(c.number)] === undefined || c.totalMs === null) { return c; }
			var v = Object.create(c);
			v.totalMs = c.totalMs + due[String(c.number)];
			return v;
		};
		var view = {
			byNumber: function (n) { return swap(session.byNumber(n)); },
			order: function (cls) { return session.order(cls).map(swap); }
		};
		var after = R.pitGhost(view, usNo, pitLossMs);
		return { now: now, afterDue: after ? { position: after.position, due: nums, lossMs: due } : null };
	}

	// ── Crossing order ──────────────────────────────────────────────────────

	/**
	 * The last n line crossings across the field, newest first: { source, rows:
	 * [{car, cls, classId, role: 'us'|'set'|'other', lap, lapMs, totalMs, pit,
	 * source, position, classPosition, change, classChange}] }. A position is
	 * the car's as it crossed: 1 + the cars that had finished that lap before
	 * it. A change is the places gained on that lap (positive: up), null on lap
	 * 1. pit: the lap went through the pit lane (Red Mist's mark, or inferred
	 * from lap times with Race Monitor alone; source says which).
	 */
	function crossingOrder(session, usNo, set, n) {
		var inSet = {};
		(set || []).forEach(function (x) { inSet[String(x)] = true; });
		var cars = session.order().filter(function (c) { return c.number !== ''; });
		var at = {};   // car number -> { lap: race time it finished that lap }
		var all = [];
		cars.forEach(function (c) {
			var num = String(c.number);
			var m = at[num] = {};
			session.crossings(num).forEach(function (x) { m[x.lap] = x.totalMs; all.push({ c: c, x: x }); });
		});
		/** 1 + the cars (of classId, when given) that finished `lap` before race time T. */
		function place(num, lap, T, classId) {
			var p = 1;
			cars.forEach(function (c) {
				var other = String(c.number);
				if (other === num || (classId !== undefined && c.classId !== classId)) { return; }
				var m = at[other], t = m[lap];
				if (t === undefined) {
					// That lap not seen: ahead if a later lap was finished before T.
					t = Object.keys(m).filter(function (l) { return Number(l) > lap; }).reduce(function (lo, l) { return Math.min(lo, m[l]); }, Infinity);
				}
				if (t < T) { p++; }
			});
			return p;
		}
		all.sort(function (a, b) { return b.x.totalMs - a.x.totalMs; });
		var lapsOf = {};
		var sources = {};
		var rows = all.slice(0, n || 20).map(function (e) {
			var num = String(e.c.number), lap = e.x.lap;
			var L = lapsOf[num] || (lapsOf[num] = laps(session, num));
			var mine = L ? L.laps.filter(function (y) { return y.lap === lap; })[0] : null;
			var position = place(num, lap, e.x.totalMs), classPosition = place(num, lap, e.x.totalMs, e.c.classId);
			var before = lap > 1 ? at[num][lap - 1] : undefined;
			if (L) { sources[L.source] = true; }
			return { car: num, cls: session.classes ? session.classes[e.c.classId] || '' : '', classId: e.c.classId,
				role: num === String(usNo) ? 'us' : inSet[num] ? 'set' : 'other',
				lap: lap, lapMs: e.x.lapMs, totalMs: e.x.totalMs, pit: !!(mine && mine.pit), source: L ? L.source : null,
				position: position, classPosition: classPosition,
				change: before === undefined ? null : place(num, lap - 1, before) - position,
				classChange: before === undefined ? null : place(num, lap - 1, before, e.c.classId) - classPosition };
		});
		return { source: sources.redmist ? 'redmist' : sources.inferred ? 'inferred' : null, rows: rows };
	}

	// ── Field map ───────────────────────────────────────────────────────────

	var hasFix = T.hasFix, pitOf = T.pitOf;

	/**
	 * The whole field on the map, from Red Mist's GPS: { hidden, why, cars:
	 * [{car, classId, cls, classIndex, role: 'us'|'set'|'other', lat, lon,
	 * speedMph, pit, stale}] in drawing order (the rest, then the set, our car
	 * last), classes: [{id, name, index}] (ours first), pitLane: [{car, phase,
	 * role}], noGps: [numbers] }. Race Monitor sends no GPS: hidden.
	 */
	function fieldMap(session, usNo, set) {
		var all = session.order();
		var fixed = all.filter(hasFix);
		if (!fixed.length) {
			return { hidden: true, why: 'No GPS for the field: Race Monitor sends none (Red Mist does). The Track map window places cars from their line crossings.', cars: [], classes: [], pitLane: [], noGps: [] };
		}
		var us = session.byNumber(usNo);
		var ourClass = us ? us.classId : null;
		var ids = [];
		all.forEach(function (c) { if (ids.indexOf(c.classId) < 0) { ids.push(c.classId); } });
		ids = T.classOrder(ids, ourClass);
		var classes = ids.map(function (id, i) {
			return { id: id, name: session.classes && session.classes[id] || String(id), index: i, count: all.filter(function (c) { return c.classId === id; }).length };
		});
		var inSet = {};
		(set || []).forEach(function (n) { inSet[String(n)] = true; });
		var RANK = { other: 0, set: 1, us: 2 };
		var cars = fixed.map(function (c) {
			var n = String(c.number);
			return { car: n, classId: c.classId, cls: classes[ids.indexOf(c.classId)].name, classIndex: ids.indexOf(c.classId),
				role: n === String(usNo) ? 'us' : inSet[n] ? 'set' : 'other', lat: c.lat, lon: c.lon,
				speedMph: typeof c.speedMph === 'number' ? c.speedMph : null, pit: pitOf(c), stale: !!c.stale };
		});
		cars.sort(function (a, b) { return RANK[a.role] - RANK[b.role]; });
		var pitLane = all.filter(function (c) { return pitOf(c); }).map(function (c) {
			var n = String(c.number);
			return { car: n, phase: pitOf(c), role: n === String(usNo) ? 'us' : inSet[n] ? 'set' : 'other' };
		});
		return { hidden: false, why: '', cars: cars, classes: classes, pitLane: pitLane,
			noGps: all.filter(function (c) { return !hasFix(c); }).map(function (c) { return String(c.number); }) };
	}


	// ── Driver report ───────────────────────────────────────────────────────

	/** A car needs this many green laps for a pace the class reference can rank. */
	var CLASS_MIN_GREEN = 10;
	/** The class reference: the median over this many quickest cars. */
	var CLASS_TOP = 5;

	/** The q quantile of xs, interpolating between neighbours (as a spreadsheet's QUARTILE does). */
	function quantile(xs, q) {
		var v = xs.slice().sort(function (a, b) { return a - b; });
		var h = (v.length - 1) * q;
		var lo = Math.floor(h);
		return lo + 1 < v.length ? v[lo] + (h - lo) * (v[lo + 1] - v[lo]) : v[lo];
	}

	/** The quickest mean of 5 green laps in a row (consecutive lap numbers), or null. */
	function bestRunMs(ls) {
		var best = null;
		for (var i = 0; i + 4 < ls.length; i++) {
			var w = ls.slice(i, i + 5);
			if (w[4].lap - w[0].lap !== 4 || !w.every(function (x) { return x.green; })) { continue; }
			var m = w.reduce(function (a, x) { return a + x.lapMs; }, 0) / 5;
			if (best === null || m < best) { best = m; }
		}
		return best;
	}

	/**
	 * Pace figures for a run of laps (one driver's, or a whole car's), with the
	 * stints they drove and the car's stops: { laps, driveMs, stints, greenLaps,
	 * greenMs (median green lap), best5Ms, iqrMs (spread of the green laps, 4 at
	 * least), falloffMsPerLap (median over the stints of each one's fall-off),
	 * inLaps, inLapMs (median of the laps holding a stop: each stop's lastLap),
	 * outLaps, outLapMs (median of the laps after) }.
	 */
	function paceFigures(ls, sts, stops) {
		var green = ls.filter(function (x) { return x.green; }).map(function (x) { return x.lapMs; });
		var stopLap = {};
		(stops || []).forEach(function (st) { stopLap[st.lastLap] = true; });
		var ins = ls.filter(function (x) { return stopLap[x.lap]; }).map(function (x) { return x.lapMs; });
		var outs = ls.filter(function (x) { return x.afterPit && !x.pit; }).map(function (x) { return x.lapMs; });
		var fo = sts.filter(function (x) { return x.falloffMsPerLap !== null; }).map(function (x) { return x.falloffMsPerLap; });
		return {
			laps: ls.length, driveMs: ls.reduce(function (a, x) { return a + (x.lapMs || 0); }, 0), stints: sts.length,
			greenLaps: green.length, greenMs: green.length ? median(green) : null, best5Ms: bestRunMs(ls),
			iqrMs: green.length >= 4 ? quantile(green, 0.75) - quantile(green, 0.25) : null,
			falloffMsPerLap: fo.length ? median(fo) : null,
			inLaps: ins.length, inLapMs: ins.length ? median(ins) : null, outLaps: outs.length, outLapMs: outs.length ? median(outs) : null
		};
	}

	/**
	 * The run sheet's compute() rows as laps() records, for the driver report:
	 * { laps: [{lap, lapMs, pit, afterPit, flag, green, driver}], stops: [{lap, lastLap}] },
	 * driver being the person id. Pit rows in a row are one stop (lap the first,
	 * lastLap the last, as Red Mist marks a stop over two laps). Pace rows and laps not run yet are left out;
	 * green is RWStrategy.greenLap, as the sheet's own averages use it.
	 */
	function sheetLaps(rows) {
		var out = [];
		var stops = [];
		var prevPit = false;
		(rows || []).forEach(function (r) {
			var ms = r.lap_ms === null || r.lap_ms === undefined || r.lap_ms === '' ? null : Number(r.lap_ms);
			var afterPit = prevPit;
			prevPit = !!r.isPit;
			if (r.isPace || r.predicted || !(r.raceLap > 0) || !(ms > 0)) { return; }
			out.push({ lap: r.raceLap, lapMs: ms, pit: !!r.isPit, afterPit: afterPit, flag: r.flag, driver: r.driver_person_id || null,
				green: S.greenLap({ lap: r.raceLap, flag: r.flag, lapMs: ms, pit: !!r.isPit, afterPit: afterPit, excluded: !!r.excluded }) });
			if (r.isPit) {
				var prev = stops.length ? stops[stops.length - 1] : null;
				if (prev && prev.lastLap === r.raceLap - 1) { prev.lastLap = r.raceLap; } else { stops.push({ lap: r.raceLap, lastLap: r.raceLap }); }
			}
		});
		return { laps: out, stops: stops };
	}

	/**
	 * The Driver report: our car's laps (laps() or sheetLaps()) per driver, in
	 * order of first lap driven, plus the whole car, and a class reference from
	 * the live session: { drivers: [{driver, ...paceFigures}], car, classRef:
	 * {cls, cars, ...each figure's median over the CLASS_TOP cars with the
	 * quickest median green lap (CLASS_MIN_GREEN green laps at least)} | null,
	 * footnote }. A driver's stints are those they drove most of.
	 */
	function driverReport(L, session, usNo) {
		var ls = (L && L.laps) || [];
		var sts = stints(L);
		var order = [];
		ls.forEach(function (x) { if (x.driver && order.indexOf(x.driver) < 0) { order.push(x.driver); } });
		var drivers = order.map(function (d) {
			return Object.assign({ driver: d }, paceFigures(ls.filter(function (x) { return x.driver === d; }), sts.filter(function (x) { return x.driver === d; }), L.stops));
		});
		return { drivers: drivers, car: paceFigures(ls, sts, L ? L.stops : []), classRef: classRef(session, usNo),
			footnote: ['Green pace: the median green racing lap.', 'Best 5: the quickest 5 green laps in a row.', 'IQR: the middle half of the green laps spans this much. Smaller is steadier.',
				'Fall-off: how much slower each lap got over a stint (median over the stints).', 'In: the lap the stop is in. Out: the lap after. All flags.',
				S.GREEN_LAPS_RULE, 'Class: the median of the ' + CLASS_TOP + ' cars in our class with the quickest green pace.'] };
	}

	function classRef(session, usNo) {
		var us = session && session.byNumber ? session.byNumber(usNo) : null;
		if (!us) { return null; }
		var cars = session.order(us.classId).map(function (c) {
			var L = laps(session, c.number);
			if (!L || L.laps.filter(function (x) { return x.green; }).length < CLASS_MIN_GREEN) { return null; }
			return Object.assign({ car: String(c.number) }, paceFigures(L.laps, stints(L), L.stops));
		}).filter(Boolean).sort(function (a, b) { return a.greenMs - b.greenMs; }).slice(0, CLASS_TOP);
		if (!cars.length) { return null; }
		var ref = { cls: session.classes ? session.classes[us.classId] || '' : '', cars: cars.map(function (c) { return c.car; }) };
		['laps', 'driveMs', 'stints', 'greenLaps', 'greenMs', 'best5Ms', 'iqrMs', 'falloffMsPerLap', 'inLaps', 'inLapMs', 'outLaps', 'outLapMs'].forEach(function (k) {
			var v = cars.map(function (c) { return c[k]; }).filter(function (x) { return x !== null; });
			ref[k] = v.length ? median(v) : null;
		});
		return ref;
	}

	return {
		DEFAULTS: DEFAULTS, CALLOUTS: CALLOUTS, sourceNote: sourceNote, sourceItems: sourceItems, laps: laps, greenPaceMs: greenPaceMs, stints: stints, stintTable: stintTable, pitCycle: pitCycle, headToHead: headToHead,
		gapSeries: gapSeries, projectGap: projectGap, callout: callout, paceChip: paceChip, paceChipText: paceChipText, battle: battle,
		roadBehindMs: roadBehindMs, closing: closing, catchPoints: catchPoints, ghost: ghost, crossingOrder: crossingOrder, fieldMap: fieldMap,
		sheetLaps: sheetLaps, driverReport: driverReport
	};
});
