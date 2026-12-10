/*
 * field-race.js: the numbers behind the control screen's competitor windows
 * (public/js/windows/competitors-*.js): Battle, Gap evolution, Cars closing,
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
		paceWindowFrac: 0.1,   // pace: each car's mean is over this share of the race's laps...
		paceWindowMin: 3,      // ...but not under this many green laps (also what settling waits for)
		paceWindowMax: 10,     // ...nor over this many
		paceSigma: 2,          // pace: an edge under this many standard errors is noise
		contactRedS: 10,       // cars closing: red under this many seconds to contact
		contactAmberS: 30,     // amber under this
		dueWithinLaps: 10      // pit ghost: rivals due to stop within this many laps
	};

	/**
	 * Pace-chip and call kinds, in words and colours. A call is what to do about the pace: Push (catch them),
	 * Defend (they catch us), Out of reach, Safe; Gains in the pits and Net rival are the second pass after everyone's stops.
	 */
	var CALLOUTS = {
		push: { label: 'Push', level: 'good', why: 'Catching them before the horizon at this pace' },
		'out-of-reach': { label: 'Out of reach', level: 'muted', why: 'Not catching them before the horizon at this pace' },
		defend: { label: 'Defend', level: 'bad', why: 'Catching us before the horizon at this pace' },
		safe: { label: 'Safe', level: 'good', why: 'Not catching us before the horizon at this pace' },
		'pit-gain': { label: 'Gains in the pits', level: 'good', why: 'Ahead now, behind us at the flag once everyone has made their stops' },
		'net-rival': { label: 'Net rival', level: 'warn', why: 'Behind now, ahead of us at the flag once everyone has made their stops' }
	};

	var FLAG_ITEMS = ['Lap flags: Red Mist\u2019s track flag at the line, when it sends one.', 'Without a flag, a field-wide slow lap is caution and its neighbours part-caution.'];

	function opt(o, k) { return o && typeof o[k] === 'number' && isFinite(o[k]) ? o[k] : DEFAULTS[k]; }
	function median(xs) { return S.median(xs); }

	/** Where the pit stops came from, for the window's note. */
	function sourceItems(source) {
		return source === 'redmist'
			? ['Stops and drivers come from Red Mist.']
			: ['Race Monitor sends no pit or driver data.', 'Stops are inferred from laps well over the field’s pace.', 'Stops under a caution can be missed.'];
	}
	function sourceNote(source) { return sourceItems(source).join(' '); }

	var emptyHist = { laps: [], greenMs: null, stops: [], firstLap: null };
	function histOf(session, car) {
		return RV.histories(session, {}, session.updatedAt || 0)[car.id] || emptyHist;
	}

	/**
	 * One car's laps: { source, laps: [{lap, lapMs, endMs, pit, afterPit, slow, green, driver}],
	 * stops: [{lap, lastLap, caution}], stopCount, sinceStop, sinceKnown, greenMs } or null. caution: the stop was under
	 * a caution, or as one came out or ended.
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
		var since = car.laps === null ? null : RV.stintBounds(h.stops, h.firstLap, car.laps);
		var count = typeof car.pitCount === 'number' && isFinite(car.pitCount) && seen ? car.pitCount : h.stops.length;
		return {
			source: seen || session.source === 'redmist' ? 'redmist' : 'inferred',
			laps: out, stops: h.stops.map(function (st) { return { lap: st.lap, lastLap: st.lastLap, caution: !!st.caution }; }),
			stopCount: count,
			sinceStop: since ? since.since : null,
			sinceKnown: since ? since.sinceKnown : h.stops.length > 0 || (h.firstLap !== null && h.firstLap <= 1),
			greenMs: h.greenMs
		};
	}

	/** Green pace: the median of the last 10 green racing laps (strategy-rivals.js works it out with the stops). */
	function greenPaceMs(L) { return L ? L.greenMs : null; }

	/**
	 * Every other car in our class, nearest first: [{ car, pos, gapMs }]. pos is its place in the class; gapMs its race
	 * time minus ours when we last completed a lap (positive: it is behind us), null when its history does not reach
	 * that lap. Nearest is the smaller gap, and the closer place for a car with none.
	 */
	function classChoices(session, usNo) {
		var us = session && session.byNumber ? session.byNumber(usNo) : null;
		if (!us) { return []; }
		var cls = session.order(us.classId);
		var at = cls.indexOf(us);
		var out = [];
		cls.forEach(function (car, i) {
			if (car === us) { return; }
			var t = us.laps > 0 && us.totalMs !== null ? totalAt(car, us.laps) : null;
			out.push({ car: String(car.number), pos: i + 1, gapMs: t === null ? null : t - us.totalMs, apart: Math.abs(i - at) });
		});
		out.sort(function (a, b) {
			if ((a.gapMs === null) !== (b.gapMs === null)) { return a.gapMs === null ? 1 : -1; }
			return a.gapMs !== null ? Math.abs(a.gapMs) - Math.abs(b.gapMs) : a.apart - b.apart;
		});
		return out.map(function (x) { return { car: x.car, pos: x.pos, gapMs: x.gapMs }; });
	}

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
	 * A car's stints from laps(): [{n, from, to, laps, known, greenEnd, driver, greenLaps,
	 * greenMs, falloffMsPerLap, complete}]. Where a stint starts and ends, and
	 * known (its start was seen), are RWRivals.stintBounds'. driver: the one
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
		var bounds = RV.stintBounds(L.stops, L.laps[0].lap, L.laps[L.laps.length - 1].lap).stints;
		return bounds.map(function (b, i) {
			var mine = L.laps.filter(function (x) { return x.lap >= b.from && x.lap <= b.to; });
			var driver = S.mostOf(mine.map(function (x) { return x.driver; }));
			var green = mine.filter(function (x) { return x.green; });
			var slope = !lengthsOnly && green.length >= FALLOFF_MIN_LAPS ? medianSlope(green) : null;
			return {
				n: i + 1, from: b.from, to: b.to, laps: b.laps, known: b.known, greenEnd: b.greenEnd, driver: driver, greenLaps: green.length,
				cautionLaps: mine.filter(function (x) { return !x.green && !x.pit; }).length,
				greenMs: green.length ? median(green.map(function (x) { return x.lapMs; })) : null,
				falloffMsPerLap: slope, complete: b.complete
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

	/** A car's whole tanks, as laps (RWRivals.tankLengths). */
	function tanksOf(L) {
		return L && L.laps.length ? RV.tankLengths({ stints: stints(L, true) }) : [];
	}
	/**
	 * Where the class's tanks usually start to run out, a window's open for a car with no tank of its own: the median
	 * over its cars of each one's shortest whole stint of RWRivals.MIN_TANK_LAPS or more, whichever flag ended it.
	 */
	function classShort(session, car) {
		var all = [];
		session.order(car.classId).forEach(function (c) {
			var L = laps(session, c.number);
			if (!L || !L.laps.length) { return; }
			var t = stints(L, true).filter(function (x) { return x.complete && x.known && x.laps >= RV.MIN_TANK_LAPS; }).map(function (x) { return x.laps; });
			if (t.length) { all.push(Math.min.apply(null, t)); }
		});
		return all.length ? Math.floor(median(all)) : 0;
	}

	/**
	 * The class's usual range, a floor for every car's: the median over its cars of each one's longest whole stint
	 * of RWRivals.MIN_TANK_LAPS or more, whichever flag ended it (a stint a caution stop cut short still shows the
	 * car ran that far). 0 until some car of the class has a tank: caution stops alone show no one's range.
	 */
	function classTank(session, car) {
		var all = [];
		var anyTank = false;
		session.order(car.classId).forEach(function (c) {
			var L = laps(session, c.number);
			if (!L || !L.laps.length) { return; }
			var tanks = tanksOf(L);
			if (tanks.length) { anyTank = true; }
			var longest = Math.max.apply(null, tanks.concat([RV.cautionFloor({ stints: stints(L, true) })]));
			if (longest >= RV.MIN_TANK_LAPS) { all.push(longest); }
		});
		return anyTank && all.length ? Math.floor(median(all)) : 0;   // whole laps: a window is drawn in laps
	}

	/**
	 * Where each car's next stop falls: for our car and each car of the set,
	 * { car, cls, us, laps, sinceStop, sinceKnown, open, close, basis, startMs,
	 * endMs }. open and close are laps of that car's own count.
	 * Ours come from the sheet's fuel model (ours: { earliest, latest }, the
	 * run sheet's next stop window); with none, ours too as below. Another car's
	 * tanks are its whole stints ended by a stop under green (RWRivals.tankLengths).
	 * Its close is where the longest runs out, never sooner than the floor: the
	 * class's usual longest tank, its longest stint a caution stop cut short,
	 * and its current stint so far. Its open is where its shortest tank ran out.
	 * With no tank of its own (basis 'class'), the window runs from the class's
	 * usual shortest whole stint (classShort) to the floor. Neither: null, with why.
	 * tankLaps is the range the close uses, and closeBy what set it: 'tank' (its
	 * own longest), 'class', 'caution' (its longest caution-ended stint) or
	 * 'stint' (the current stint so far).
	 * startMs and endMs: the window in race time, at the car's green pace,
	 * for drawing every car on one timeline.
	 */
	function pitCycle(session, usNo, set, ours) {
		var cars = [String(usNo)].concat((set || []).map(String).filter(function (n) { return n !== String(usNo); }));
		var classTanks = {}, classShorts = {};   // classId -> classTank / classShort, once per class per call
		function tankOfClass(car) {
			if (!(car.classId in classTanks)) { classTanks[car.classId] = classTank(session, car); }
			return classTanks[car.classId];
		}
		function shortOfClass(car) {
			if (!(car.classId in classShorts)) { classShorts[car.classId] = classShort(session, car); }
			return classShorts[car.classId];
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
				var classTankLaps = tankOfClass(car);
				if (!tanks.length && !classTankLaps) {
					row.why = 'No full tank seen yet.';
				} else {
					var last = st[st.length - 1];
					var cur = last && !last.complete ? last.laps : 0;
					var ownTank = tanks.length ? Math.max.apply(null, tanks) : 0;
					var cautionLaps = RV.cautionFloor({ stints: st });
					var longest = Math.max(ownTank, classTankLaps, cautionLaps, cur);
					row.close = car.laps + Math.max(longest - cur, 0);
					var shortest = tanks.length ? Math.min.apply(null, tanks) : shortOfClass(car);
					row.open = Math.min(car.laps + Math.max(shortest - cur, 0), row.close);
					row.basis = tanks.length ? 'stints' : 'class';
					row.tankLaps = longest;
					row.closeBy = longest === ownTank ? 'tank' : longest === classTankLaps ? 'class' : longest === cautionLaps ? 'caution' : 'stint';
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

	function finite(x) { return typeof x === 'number' && isFinite(x); }
	function meanOf(xs) { var s = 0; xs.forEach(function (x) { s += x; }); return s / xs.length; }
	/** The sample variance of xs (0 for fewer than 2). */
	function varianceOf(xs) {
		if (xs.length < 2) { return 0; }
		var m = meanOf(xs), s = 0;
		xs.forEach(function (x) { s += (x - m) * (x - m); });
		return s / (xs.length - 1);
	}

	/** A car's green laps in its current stint (after its last stop), oldest first, in seconds. */
	function stintGreenS(L) {
		if (!L) { return []; }
		var from = L.stops.length ? L.stops[L.stops.length - 1].lastLap : 0;
		return L.laps.filter(function (x) { return x.green && x.lapMs && x.lap > from; }).map(function (x) { return x.lapMs / 1000; });
	}

	/**
	 * How many green laps each car's mean is taken over: a tenth of the race, from 3 to 10 laps.
	 * raceLaps: the laps the race is expected to run (null: not known, the longest window).
	 */
	function paceWindow(raceLaps, o) {
		if (!(raceLaps > 0)) { return opt(o, 'paceWindowMax'); }
		return Math.min(Math.max(Math.round(raceLaps * opt(o, 'paceWindowFrac')), opt(o, 'paceWindowMin')), opt(o, 'paceWindowMax'));
	}

	/**
	 * The one decision about a rival's pace: what it is doing against ours, and what to do about it. Battle and the
	 * pace chips (Cars closing too) draw from this and decide nothing themselves.
	 * c: { gapS (+ they are behind us), gapLaps (laps apart, 0 on the lead lap; negative: they are laps ahead),
	 *      ourLaps (laps we have completed), ourGreenS and theirGreenS (each car's green laps this stint, oldest first, in seconds),
	 *      raceLaps (expected laps the whole race runs, or null), lapsLeft (laps to the flag, or null),
	 *      ourStopIn and theirStopIn (laps until the next stop window opens, or null if not known) }.
	 * Returns { kind, call, level, rateS (size of the edge per lap), seS (its standard error), z, nOurs, nTheirs, window,
	 *   catchLaps, catchLap, horizon: { laps, source } or null, reasons: [text] }.
	 *   kind: 'unknown' (no gap), 'settling' (under 3 green laps this stint for either car), 'holding' (edge under 2 standard errors),
	 *         'closing' (behind, quicker), 'dropping-back' (behind, slower), 'pulling-away' (ahead, quicker), 'closing-in' (ahead, slower),
	 *         'lapped' (a lap or more apart).
	 *   call: null, 'push', 'defend', 'out-of-reach' or 'safe'. Push or Defend when the catch comes before the horizon (inclusive).
	 * The edge is our mean lap less theirs, + when they are quicker; its error is sqrt(sa^2/na + sb^2/nb) over the two cars' own laps.
	 * The horizon is the soonest of our next stop, theirs and the finish (ties: finish, ours, theirs); with none known the catch alone decides.
	 */
	function paceCall(c, o) {
		var out = { kind: 'unknown', call: null, level: 'calm', rateS: null, seS: null, z: null, nOurs: 0, nTheirs: 0, window: null,
			catchLaps: null, catchLap: null, horizon: null, reasons: [] };
		if (!c || !finite(c.gapS)) { out.reasons.push('No gap to them yet.'); return out; }
		if ((c.gapLaps || 0) !== 0) {
			out.kind = 'lapped';
			out.reasons.push((c.gapLaps < 0 ? 'They are ' : 'We are ') + Math.abs(c.gapLaps) + ' lap' + (Math.abs(c.gapLaps) === 1 ? '' : 's') + ' ahead: no call.');
			return out;
		}
		var ahead = c.gapS < 0;
		var win = paceWindow(c.raceLaps, o);
		var ours = (c.ourGreenS || []).filter(finite).slice(-win), theirs = (c.theirGreenS || []).filter(finite).slice(-win);
		out.window = win;
		out.nOurs = ours.length; out.nTheirs = theirs.length;
		var winText = 'last ' + win + ' green laps of this stint' + (finite(c.raceLaps) && c.raceLaps > 0 ? ' (' + (win < opt(o, 'paceWindowMax') ? 'short race, ' : '') + 'about ' + Math.round(c.raceLaps) + ' laps)' : ' (race length not known)');
		var need = opt(o, 'paceWindowMin');
		if (ours.length < need || theirs.length < need) {
			out.kind = 'settling';
			out.reasons.push('Settling: ' + (ours.length < need ? 'we have ' + ours.length : 'they have ' + theirs.length) + ' green lap' + ((ours.length < need ? ours.length : theirs.length) === 1 ? '' : 's') + ' this stint, ' + need + ' needed.');
			out.reasons.push('Pace is the mean of the ' + winText + '.');
			return out;
		}
		var edge = meanOf(ours) - meanOf(theirs);
		var se = Math.sqrt(varianceOf(ours) / ours.length + varianceOf(theirs) / theirs.length);
		var sigma = opt(o, 'paceSigma');
		out.rateS = Math.abs(edge); out.seS = se; out.z = se > 0 ? edge / se : (edge === 0 ? 0 : Infinity * Math.sign(edge));
		var real = edge !== 0 && Math.abs(edge) >= sigma * se;
		out.reasons.push('Mean of the ' + winText + '.');
		if (!real) {
			out.kind = 'holding';
			out.call = ahead ? null : 'safe';
			out.reasons.unshift('Same pace: ' + Math.abs(edge).toFixed(1) + ' s/lap ± ' + se.toFixed(1) + ' is inside the noise (under ' + sigma + ' × ±).');
			return out;
		}
		var faster = edge > 0;
		out.kind = ahead ? (faster ? 'pulling-away' : 'closing-in') : (faster ? 'closing' : 'dropping-back');
		out.level = out.kind === 'closing' ? 'bad' : out.kind === 'pulling-away' ? 'warn' : 'good';
		var gains = (ahead && !faster) || (!ahead && faster);   // the gap is shrinking
		var rate = Math.abs(edge).toFixed(1) + ' s/lap ± ' + se.toFixed(1);
		out.reasons.unshift((faster ? 'They are ' + rate + ' quicker' : 'They are ' + rate + ' slower') + '.');
		if (!gains) {
			out.call = ahead ? 'out-of-reach' : 'safe';
			out.reasons.push(ahead ? 'The gap is growing: out of reach at this pace.' : 'The gap is growing: safe at this pace.');
			return out;
		}
		out.catchLaps = Math.abs(c.gapS) / Math.abs(edge);
		if (finite(c.ourLaps)) { out.catchLap = c.ourLaps + Math.ceil(out.catchLaps - 1e-9); }
		// The horizon: finish, then our stop, then theirs win ties.
		var hs = [['finish', c.lapsLeft], ['our stop', c.ourStopIn], ['their stop', c.theirStopIn]];
		hs.forEach(function (h) {
			if (finite(h[1]) && (out.horizon === null || h[1] < out.horizon.laps)) { out.horizon = { laps: Math.max(h[1], 0), source: h[0] }; }
		});
		var catchText = 'Gap ' + Math.abs(c.gapS).toFixed(1) + ' s: ' + (ahead ? 'we catch them' : 'they catch us') + ' in ' + (out.catchLaps < 10 ? out.catchLaps.toFixed(1) : Math.round(out.catchLaps)) + ' laps';
		if (out.horizon === null) {
			out.call = ahead ? 'push' : 'defend';
			out.reasons.push(catchText + '.');
			out.reasons.push('No stop or finish known, so the catch alone decides.');
			return out;
		}
		var inTime = out.catchLaps <= out.horizon.laps;
		out.call = ahead ? (inTime ? 'push' : 'out-of-reach') : (inTime ? 'defend' : 'safe');
		out.reasons.push(catchText + (inTime ? ', before ' : ', after ') + (out.horizon.source === 'finish' ? 'the flag' : out.horizon.source) + ' in ' + out.horizon.laps + '.');
		return out;
	}

	/** The chip's words: "▲ 0.8 s/lap faster · catches us L74", "▼ 0.5 s/lap slower", "≈ same pace". */
	function paceCallText(pc) {
		if (!pc || pc.kind === 'unknown' || pc.kind === 'lapped') { return ''; }
		if (pc.kind === 'settling') { return 'settling'; }
		if (pc.kind === 'holding') { return '≈ same pace'; }
		var faster = pc.kind === 'closing' || pc.kind === 'pulling-away';
		var t = (faster ? '▲ ' : '▼ ') + pc.rateS.toFixed(1) + ' s/lap ' + (faster ? 'faster' : 'slower');
		if (pc.catchLap !== null && (pc.kind === 'closing' || pc.kind === 'closing-in')) { t += ' · ' + (pc.kind === 'closing' ? 'catches us L' : 'we catch them L') + pc.catchLap; }
		return t;
	}

	/** What the Call column says: the pace call, else the second pass after everyone's stops (projDeltaS: + behind us at the flag). */
	function callOf(pc, projDeltaS, ahead) {
		var kind = pc && (pc.call === 'push' || pc.call === 'defend') ? pc.call : null;
		if (!kind && finite(projDeltaS) && pc && pc.kind !== 'lapped') {
			if (ahead && projDeltaS > 0) { kind = 'pit-gain'; } else if (!ahead && projDeltaS < 0) { kind = 'net-rival'; }
		}
		if (!kind && pc) { kind = pc.call; }
		if (!kind) { return null; }
		var k = CALLOUTS[kind];
		return { kind: kind, label: k.label, level: k.level, why: k.why };
	}

	/**
	 * Laps until a car's next stop, from its pitCycle row: to the window's opening, or once it is open to its close
	 * (the latest the stop can come). null with no window, or when the close has gone by (overdue: no horizon from it).
	 */
	function stopHorizon(p) {
		if (p.open === null || p.close === null) { return null; }
		if (p.open > p.laps) { return p.open - p.laps; }
		return p.close > p.laps ? p.close - p.laps : null;
	}

	/**
	 * The Battle window: the focus car and its comparison set as rows
	 * { car, us, name, cls, gapS, gapLaps, lastS, driver, stops, sinceStop, sinceKnown, paceS, pace (paceCall), callout (callOf) }.
	 * ctx: { lapsLeft, raceLaps, ourWindow ({earliest, latest} of our next stop), rivals (RWRivals.analyse rows, for stops left and the finish after everyone's stops) }.
	 */
	function battle(session, usNo, set, ctx, o) {
		ctx = ctx || {};
		var us = session && session.byNumber ? session.byNumber(usNo) : null;
		if (!us) { return { rows: [], source: null, footnote: footnote(null) }; }
		var Lus = laps(session, usNo);
		var byCar = {};
		(ctx.rivals || []).forEach(function (r) { byCar[String(r.car)] = r; });
		var stopIn = {};   // car -> laps until its next stop window opens
		pitCycle(session, usNo, set, ctx.ourWindow || null).forEach(function (p) {
			var n = stopHorizon(p);
			if (n !== null) { stopIn[p.car] = n; }
		});
		var raceLaps = finite(ctx.raceLaps) ? ctx.raceLaps : finite(ctx.lapsLeft) && us.laps !== null ? us.laps + ctx.lapsLeft : null;
		var row = function (car) {
			var L = laps(session, car.number);
			var isUs = car === us;
			var g = isUs ? null : R.gap(us, car);
			var behindFirst = g && g.ms !== null && car.laps !== null && us.laps !== null && car.laps <= us.laps;
			if (!isUs && !behindFirst) { var g2 = R.gap(car, us); if (g2) { g = { ms: g2.ms === null ? null : -g2.ms, laps: -g2.laps }; } }
			var lastDriver = L && L.laps.length ? L.laps[L.laps.length - 1].driver : null;
			var r = {
				car: String(car.number), us: isUs, name: car.name || '', cls: session.classes ? session.classes[car.classId] || '' : '',
				gapS: isUs ? 0 : g && g.ms !== null ? g.ms / 1000 : null, gapLaps: isUs ? 0 : g ? g.laps : 0,
				lastS: car.lastMs ? car.lastMs / 1000 : null,
				driver: car.driver || lastDriver || null,
				stops: L ? L.stopCount : null, sinceStop: L ? L.sinceStop : null, sinceKnown: L ? L.sinceKnown : false,
				paceS: L && L.greenMs ? L.greenMs / 1000 : null, pace: null, callout: null
			};
			if (!isUs && r.gapS !== null) {
				var rv = byCar[r.car];
				r.pace = paceCall({ gapS: r.gapS, gapLaps: r.gapLaps, ourLaps: us.laps, ourGreenS: stintGreenS(Lus), theirGreenS: stintGreenS(L),
					raceLaps: raceLaps, lapsLeft: finite(ctx.lapsLeft) ? ctx.lapsLeft : null,
					ourStopIn: stopIn[String(usNo)] === undefined ? null : stopIn[String(usNo)], theirStopIn: stopIn[r.car] === undefined ? null : stopIn[r.car] }, o);
				r.callout = callOf(r.pace, rv && typeof rv.projDeltaS === 'number' ? rv.projDeltaS : null, r.gapS < 0);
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
			'Gap: their race time minus ours at that lap count. + means they are behind.',
			'Pace: each car\u2019s mean over its last 3 to 10 green laps of this stint.',
			'Closing or dropping back: the pace difference is over twice its error. Otherwise: same pace.',
			'Push or Defend: the catch comes before our next stop, theirs or the flag.',
			'Out of reach or Safe: it does not.',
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
	 * { hidden, why, cars: [{car, cls, roadS, closingS (per lap), chip (paceCall), lapsToContact, contactS, level}] }, soonest first.
	 * o.raceLaps and o.lapsLeft give each chip its window and horizon.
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
			var chip = paceCall({ gapS: now / 1000, gapLaps: 0, ourLaps: us.laps, ourGreenS: stintGreenS(Lus), theirGreenS: stintGreenS(laps(session, c.number)),
				raceLaps: o && finite(o.raceLaps) ? o.raceLaps : null, lapsLeft: o && finite(o.lapsLeft) ? o.lapsLeft : null }, o);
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
	 * inLaps, inLapMs, inLossMs (the laps holding a green-flag stop, each
	 * stop's lastLap: how many, their median, and the median of each less its
	 * driver's green pace), outLaps, outLapMs, outLossMs (the same for the
	 * laps after) }. stops: greenStops(); paceOf(lap): driverPaces().
	 */
	function paceFigures(ls, sts, stops, paceOf) {
		var green = ls.filter(function (x) { return x.green; }).map(function (x) { return x.lapMs; });
		var inLap = {};
		var outLap = {};
		stops.forEach(function (st) { inLap[st.lastLap] = true; outLap[st.lastLap + 1] = true; });
		function lost(which) {
			var xs = ls.filter(function (x) { return which[x.lap] && paceOf(x) !== null; });
			return { n: xs.length, ms: xs.length ? median(xs.map(function (x) { return x.lapMs; })) : null,
				lossMs: xs.length ? median(xs.map(function (x) { return x.lapMs - paceOf(x); })) : null };
		}
		var ins = lost(inLap);
		var outs = lost(outLap);
		var fo = sts.filter(function (x) { return x.falloffMsPerLap !== null; }).map(function (x) { return x.falloffMsPerLap; });
		return {
			laps: ls.length, driveMs: ls.reduce(function (a, x) { return a + (x.lapMs || 0); }, 0), stints: sts.length,
			greenLaps: green.length, greenMs: green.length ? median(green) : null, best5Ms: bestRunMs(ls),
			iqrMs: green.length >= 4 ? quantile(green, 0.75) - quantile(green, 0.25) : null,
			falloffMsPerLap: fo.length ? median(fo) : null,
			inLaps: ins.n, inLapMs: ins.ms, inLossMs: ins.lossMs, outLaps: outs.n, outLapMs: outs.ms, outLossMs: outs.lossMs
		};
	}

	/** A car's stops run green: every lap of the stop and its out-lap green by the flag (S.flagKind), all of them run. */
	function greenStops(ls, stops) {
		var flag = {};
		ls.forEach(function (x) { flag[x.lap] = x.flag; });
		return (stops || []).filter(function (st) {
			for (var n = st.lap; n <= st.lastLap + 1; n++) {
				if (!(n in flag) || S.flagKind(flag[n]) !== 'green') { return false; }
			}
			return true;
		});
	}

	/** A car's laps' green pace by who drove them: lap → its driver's median green lap (the car's, for a lap with no driver), or null. */
	function driverPaces(ls) {
		var by = { '': [] };
		ls.forEach(function (x) {
			if (!x.green) { return; }
			by[''].push(x.lapMs);
			if (x.driver) { (by[x.driver] = by[x.driver] || []).push(x.lapMs); }
		});
		var pace = {};
		Object.keys(by).forEach(function (d) { pace[d] = by[d].length ? median(by[d]) : null; });
		return function (x) { return pace[x.driver || ''] === undefined ? null : pace[x.driver || '']; };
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
	 * quickest median green lap (CLASS_MIN_GREEN green laps at least), inLaps
	 * and outLaps their sum} | null,
	 * footnote }. A driver's stints are those they drove most of.
	 */
	function driverReport(L, session, usNo) {
		var cf = carFigures(L);
		var drivers = driversOf(cf.ls).map(function (d) { return Object.assign({ driver: d }, driverFigures(cf, d)); });
		return { drivers: drivers, car: paceFigures(cf.ls, cf.sts, cf.stops, cf.paceOf), classRef: classRef(session, usNo),
			footnote: ['Green: the median green racing lap.', 'Best 5: the quickest 5 green laps in a row.', 'IQR: the middle half of the green laps spans this much. Smaller is steadier.',
				'Fall-off: seconds slower per lap over a stint, median of stints. Red is slowing, green is improving.',
				'Pit in and Pit out: seconds lost against that driver\u2019s green pace. Green-flag stops only.',
				S.GREEN_LAPS_RULE, 'Class: the median of the ' + CLASS_TOP + ' cars with the quickest green pace.'] };
	}

	/** What every row of a car's report is worked out from: its laps, stints, green-flag stops and each driver's pace. */
	function carFigures(L) {
		var ls = (L && L.laps) || [];
		return { ls: ls, sts: stints(L), stops: greenStops(ls, L && L.stops), paceOf: driverPaces(ls) };
	}

	/** One driver's row: their laps and the stints they drove most of, against the car's stops. */
	function driverFigures(cf, d) {
		return paceFigures(cf.ls.filter(function (x) { return x.driver === d; }), cf.sts.filter(function (x) { return x.driver === d; }), cf.stops, cf.paceOf);
	}

	/** The drivers of a run of laps, in order of first lap driven. */
	function driversOf(ls) {
		var order = [];
		ls.forEach(function (x) { if (x.driver && order.indexOf(x.driver) < 0) { order.push(x.driver); } });
		return order;
	}

	/**
	 * The drivers of other cars the Driver report can add: [{car, cls, drivers}] for every car but ours whose laps
	 * name a driver (Red Mist's per lap), in running order. Cars without driver names are left out.
	 */
	function driverChoices(session, usNo) {
		if (!session || typeof session.order !== 'function') { return []; }
		return session.order().map(function (c) {
			var n = String(c.number);
			if (n === String(usNo)) { return null; }
			var L = laps(session, n);
			var ds = L ? driversOf(L.laps) : [];
			return ds.length ? { car: n, cls: session.classes ? session.classes[c.classId] || '' : '', drivers: ds } : null;
		}).filter(Boolean);
	}

	/** Another car's driver as a Driver report row ({driver, car, ...paceFigures}), or null when that car or driver has no laps now. */
	function otherDriver(session, car, name) {
		var L = session && session.byNumber && session.byNumber(car) ? laps(session, car) : null;
		if (!L || driversOf(L.laps).indexOf(name) < 0) { return null; }
		return Object.assign({ driver: name, car: String(car) }, driverFigures(carFigures(L), name));
	}

	function classRef(session, usNo) {
		var us = session && session.byNumber ? session.byNumber(usNo) : null;
		if (!us) { return null; }
		var cars = session.order(us.classId).map(function (c) {
			var L = laps(session, c.number);
			if (!L || L.laps.filter(function (x) { return x.green; }).length < CLASS_MIN_GREEN) { return null; }
			var cf = carFigures(L);
			return Object.assign({ car: String(c.number) }, paceFigures(cf.ls, cf.sts, cf.stops, cf.paceOf));
		}).filter(Boolean).sort(function (a, b) { return a.greenMs - b.greenMs; }).slice(0, CLASS_TOP);
		if (!cars.length) { return null; }
		var ref = { cls: session.classes ? session.classes[us.classId] || '' : '', cars: cars.map(function (c) { return c.car; }) };
		['laps', 'driveMs', 'stints', 'greenLaps', 'greenMs', 'best5Ms', 'iqrMs', 'falloffMsPerLap', 'inLapMs', 'inLossMs', 'outLapMs', 'outLossMs'].forEach(function (k) {
			var v = cars.map(function (c) { return c[k]; }).filter(function (x) { return x !== null; });
			ref[k] = v.length ? median(v) : null;
		});
		// The stops the Pit in and Pit out medians stand on: every one of those cars'.
		['inLaps', 'outLaps'].forEach(function (k) { ref[k] = cars.reduce(function (a, c) { return a + c[k]; }, 0); });
		return ref;
	}

	/**
	 * What a window that looks ahead says once the session has ended, or '' while it is running. session: the sheet's
	 * { state: 'running' | 'finished' | 'retired' } (RWStrategy.sessionState). The race over ends every forward-looking
	 * window; our car out ends those about our car (Cars closing, Pit ghost) but not the rivals' own stop windows.
	 */
	var LOOKS_AT_US = { 'cars-closing': true, 'pit-ghost': true };
	var LOOKS_AHEAD = { 'cars-closing': true, 'pit-ghost': true, 'pit-cycle': true };
	function afterEnd(windowId, session) {
		var st = session && session.state;
		if (st === 'finished' && LOOKS_AHEAD[windowId]) { return 'The race is over: no pit windows to show.'; }
		if (st === 'retired' && LOOKS_AT_US[windowId]) { return 'Our car is out of the race: nothing ahead to show.'; }
		return '';
	}

	return {
		afterEnd: afterEnd, classChoices: classChoices, DEFAULTS: DEFAULTS, CALLOUTS: CALLOUTS, sourceNote: sourceNote, sourceItems: sourceItems, laps: laps, greenPaceMs: greenPaceMs, stints: stints, stintTable: stintTable, pitCycle: pitCycle, headToHead: headToHead,
		gapSeries: gapSeries, projectGap: projectGap, paceCall: paceCall, paceCallText: paceCallText, paceWindow: paceWindow, callOf: callOf, battle: battle,
		roadBehindMs: roadBehindMs, closing: closing, catchPoints: catchPoints, ghost: ghost, crossingOrder: crossingOrder, fieldMap: fieldMap,
		sheetLaps: sheetLaps, driverReport: driverReport, driverChoices: driverChoices, otherDriver: otherDriver
	};
});
