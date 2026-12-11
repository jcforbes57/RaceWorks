/*
 * rmonitor.js — the field's live timing, from Race Monitor's RMonitor stream.
 *
 * Race Monitor's live page receives plain text lines over a WebSocket, the
 * RMonitor protocol; field 0 names the record, the rest are quoted values:
 *   $F,lapsToGo,"timeToGo","timeOfDay","sessionTime","Green"   clock and flag
 *   $A,"id","no","transponder","first","last","nat",classId    a car
 *   $COMP,"id","no",classId,"first","last","nat","extra"       a car
 *   $C,classId,"description"                                   a class
 *   $B,sessionId,"name"                                        the session
 *   $G,position,"id",laps,"totalTime"                          running order
 *   $H,position,"id",bestLap,"bestTime"                        order by best lap
 *   $J,"id","lastLapTime","totalTime"                          crossed the line
 *   $RMS,"qualifying" | "race"                                 how to sort
 *   $I                                                         session reset
 * Times are "HH:MM:SS.mmm" (or "MM:SS.mmm").
 *
 * A lap is two records for one line crossing: $G gives the lap count and
 * the race time at the line, $J the lap time with the same race time. They
 * are paired by that race time (crossings()). When the crossing happened on
 * the wall clock is the session's start (now − the race time $F gives)
 * plus the race time at the line, so a lap that was already in the snapshot
 * Race Monitor sends on joining still gets its real time.
 *
 * $RMLT,id,epochMs is the timing system's own clock time of a car's latest
 * crossing, to the second. It's the authority: the estimate above is kept
 * only when it falls inside that second (it's to the millisecond when the
 * clock is running), else the crossing is put mid-second. Seen live: a
 * finished session's clock stops, and the estimate was 51 s out.
 *
 * This file only reads the stream and does the sums (no page, no network),
 * so it can be tested on its own (tests/rmonitor.test.js). Used by
 * public/js/field-timing.js.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(require('./rw-time.js')); } else { root.RMonitor = factory(root.RWTime); }
}(typeof self !== 'undefined' ? self : this, function (Time) {
	'use strict';

	/** "01:02:03.456" / "02:03.456" / "63.4" → ms; "" or junk → null. */
	function toMs(t) {
		t = t === undefined || t === null ? '' : String(t).trim();
		return t === '00:59:59.999' ? null : Time.parse(t);
	}

	/** A line → [record, values…] with the quotes taken off the values. */
	function fields(line) {
		var out = [];
		var cur = '';
		var quoted = false;
		for (var i = 0; i < line.length; i++) {
			var ch = line[i];
			if (ch === '"') { quoted = !quoted; } else if (ch === ',' && !quoted) { out.push(cur); cur = ''; } else { cur += ch; }
		}
		out.push(cur);
		return out.map(function (s) { return s.trim(); });
	}

	function Session() {
		this.reset();
	}
	Session.prototype.reset = function () {
		this.cars = {};          // racer id → car
		this.classes = {};       // class id → description
		this.name = '';
		this.flag = '';
		this.timeToGo = '';
		this.lapsToGo = '';
		this.timeOfDay = '';
		this.sortMode = 'race';
		this.sessionId = '';
		this.startedAt = null;   // wall clock ms when race time was 0
		this.updatedAt = 0;
	};
	Session.prototype.car = function (id) {
		var c = this.cars[id];
		if (!c) {
			c = this.cars[id] = { id: id, number: '', name: '', classId: '', position: null, laps: null, totalMs: null,
				lastMs: null, bestPosition: null, bestLap: null, bestMs: null, history: [], crossings: [] };
		}
		return c;
	};

	/** The crossing at race time totalMs, made if new (kept: the last 400). */
	function crossing(c, totalMs) {
		for (var i = c.crossings.length - 1; i >= 0; i--) {
			if (c.crossings[i].totalMs === totalMs) { return c.crossings[i]; }
		}
		var x = { totalMs: totalMs, lap: null, lapMs: null, wallMs: null };
		c.crossings.push(x);
		if (c.crossings.length > 400) { c.crossings.shift(); }
		return x;
	}

	/**
	 * A car's lap count and its race time at the line (Race Monitor's $G, a
	 * Red Mist lap). Keeps one history point per completed lap (gaps and
	 * trends are built from these) and the crossing's lap number.
	 */
	function noteLaps(c, laps, total) {
		if (laps !== null && total !== null && (c.history.length === 0 || c.history[c.history.length - 1].laps !== laps)) {
			c.history.push({ laps: laps, totalMs: total });
			if (c.history.length > 400) { c.history.shift(); }
		}
		if (laps !== null && laps > 0 && total !== null) { crossing(c, total).lap = laps; }
		c.laps = laps; c.totalMs = total;
	}

	/** A car's last lap time and the race time it ended at ($J, a Red Mist lap): the crossing's lap time. */
	function noteLapTime(c, lastMs, total) {
		// What the feed said is kept apart (feed*): screenLaps() decides what the rest of the sheet reads.
		c.lastMs = c.feedLastMs = lastMs;
		if (total !== null) {
			c.totalMs = total;
			if (lastMs !== null) { var x = crossing(c, total); x.lapMs = x.feedLapMs = lastMs; }
		}
	}

	/** A car's best lap as the feed reports it ($H, a Red Mist car patch); screenLaps() vets it. */
	function noteBest(c, bestMs) {
		c.bestMs = c.feedBestMs = bestMs;
	}

	// ── Laps no car ran ───────────────────────────────────────────────────────
	//
	// Timing feeds sometimes report a lap that can't be real: a 2-second "best" when a car crosses the loop
	// twice, or part of a lap when a crossing is missed or seen twice. One of those becomes the class best and
	// throws off every gap and pace figure, so laps are vetted against the class before anything reads them.
	//
	// The yardstick is the other cars in the class, never our own car (ours can glitch too, or crawl round
	// with a problem in practice), and not the class average: slow laps (out laps, a car with a problem, a
	// field that has only run installation laps) drag an average around, and the junk lap itself pulls it
	// down. The class's fastest believable best is steady: a lap more than JUNK_CLASS quicker than that
	// isn't believed. A best that is that much quicker than the next car's best is junk too, so one bad best
	// can't make itself the yardstick. A car alone in its class is checked against the whole field (median
	// best × JUNK_FIELD), which still catches the 2-second laps.
	var JUNK_CLASS = 0.85;   // a lap under 85% of the class's fastest believable best
	var JUNK_FIELD = 0.5;    // ...or under half the field's median best
	var JUNK_MIN_MS = 1000;

	function median(list) {
		var v = list.slice().sort(function (a, b) { return a - b; });
		var m = v.length >> 1;
		return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
	}

	/** The feed's value: kept in feed* once vetted, so vetting again starts from what the feed said. */
	function fed(obj, key, feedKey) {
		if (obj[feedKey] === undefined) { obj[feedKey] = obj[key]; }
		return obj[feedKey];
	}

	/**
	 * The slowest a believable lap can be quicker than, per class: [class id → ms]. Pure: the cars' feed bests.
	 *
	 * @param cars list of {classId, best} (best: ms or null)
	 */
	function lapFloors(cars) {
		var all = cars.map(function (c) { return c.best; }).filter(function (ms) { return ms !== null && ms >= JUNK_MIN_MS; });
		var field = all.length >= 3 ? Math.max(JUNK_MIN_MS, median(all) * JUNK_FIELD) : JUNK_MIN_MS;
		var byClass = {};
		cars.forEach(function (c) {
			if (c.best !== null && c.best >= field) { (byClass[c.classId] = byClass[c.classId] || []).push(c.best); }
		});
		var floors = { '*': field };
		for (var cls in byClass) {
			if (!Object.prototype.hasOwnProperty.call(byClass, cls)) { continue; }
			var bests = byClass[cls].sort(function (a, b) { return a - b; });
			// A best far quicker than the next car's isn't the yardstick: it's the junk we're looking for.
			while (bests.length >= 2 && bests[0] < bests[1] * JUNK_CLASS) { bests.shift(); }
			floors[cls] = Math.max(field, bests[0] * JUNK_CLASS);
		}
		return floors;
	}

	/**
	 * Vet every car's laps against its class (see above). bestMs, lastMs and each crossing's lapMs become what
	 * the feed said, or null when it can't be real; a car whose best was junk gets its quickest believable lap
	 * seen instead. junkLaps counts what was set aside. Safe to run after every update.
	 */
	Session.prototype.screenLaps = function () {
		var list = [];
		for (var id in this.cars) {
			if (Object.prototype.hasOwnProperty.call(this.cars, id)) { list.push(this.cars[id]); }
		}
		var floors = lapFloors(list.map(function (c) { return { classId: c.classId, best: fed(c, 'bestMs', 'feedBestMs') }; }));
		list.forEach(function (c) {
			var floor = floors[c.classId] !== undefined ? floors[c.classId] : floors['*'];
			var ok = function (ms) { return ms !== null && ms !== undefined && ms >= floor; };
			var junk = 0;
			var quickest = null;
			c.crossings.forEach(function (x) {
				var ms = fed(x, 'lapMs', 'feedLapMs');
				x.lapMs = ok(ms) ? ms : null;
				if (ms !== null && x.lapMs === null) { junk++; }
				if (x.lapMs !== null && (quickest === null || x.lapMs < quickest.lapMs)) { quickest = x; }
			});
			var last = fed(c, 'lastMs', 'feedLastMs');
			c.lastMs = ok(last) ? last : null;
			var best = fed(c, 'bestMs', 'feedBestMs');
			if (ok(best) || best === null) {
				c.bestMs = best;
			} else {
				junk++;
				c.bestMs = quickest ? quickest.lapMs : null;
				c.bestLap = quickest && quickest.lap !== null ? String(quickest.lap) : null;
			}
			c.junkLaps = junk;
		});
	};

	/**
	 * The session's race clock read at `now`. Race time comes in whole
	 * seconds and arrives late, so now − race time is never earlier than the
	 * real start: the earliest seen is the closest (a jump of over 5 s later
	 * means the clock restarted).
	 */
	Session.prototype.noteRaceTime = function (raceMs, now) {
		if (raceMs !== null && raceMs > 0) {
			var start = now - raceMs;
			if (this.startedAt === null || start < this.startedAt || start - this.startedAt > 5000) { this.startedAt = start; }
		}
	};

	/** Apply one message (one or more lines). Returns true when anything changed. */
	Session.prototype.feed = function (text, now) {
		var changed = false;
		now = now || Date.now();
		var lines = String(text).split(/\r?\n/);
		for (var i = 0; i < lines.length; i++) {
			var f = fields(lines[i]);
			var rec = f[0];
			var c;
			try {
				if (rec === '$F' && f.length >= 6) {
					this.lapsToGo = f[1]; this.timeToGo = f[2]; this.timeOfDay = f[3]; this.flag = f[5];
					this.noteRaceTime(toMs(f[4]), now);
				} else if (rec === '$A' && f.length >= 8) {
					c = this.car(f[1]); c.number = f[2]; c.name = (f[4] + ' ' + f[5]).trim(); c.classId = f[7]; changed = true;
				} else if (rec === '$COMP' && f.length >= 8) {
					c = this.car(f[1]); c.number = f[2]; c.classId = f[3]; c.name = (f[4] + ' ' + f[5]).trim(); changed = true;
				} else if (rec === '$C' && f.length >= 3) {
					this.classes[f[1]] = f[2];
				} else if (rec === '$B' && f.length >= 3) {
					// Another session (Race Monitor reuses the race's socket): start afresh.
					if (this.sessionId !== '' && f[1] !== this.sessionId) { this.reset(); }
					if (f[1] !== this.sessionId) { this.startedAt = null; }
					this.sessionId = f[1]; this.name = f[2];
				} else if (rec === '$G' && f.length >= 5) {
					c = this.car(f[2]);
					c.position = parseInt(f[1], 10) || null;
					noteLaps(c, f[3] === '' ? null : parseInt(f[3], 10), toMs(f[4])); changed = true;
				} else if (rec === '$H' && f.length >= 5) {
					c = this.car(f[2]); c.bestPosition = parseInt(f[1], 10) || null; c.bestLap = f[3]; noteBest(c, toMs(f[4])); changed = true;
				} else if (rec === '$J' && f.length >= 4) {
					c = this.car(f[1]); noteLapTime(c, toMs(f[2]), toMs(f[3])); changed = true;
				} else if (rec === '$RMLT' && f.length >= 3) {
					// The car's latest crossing, on the timing system's clock.
					c = this.car(f[1]);
					var wall = parseInt(f[2], 10);
					if (wall > 0 && c.totalMs !== null) { crossing(c, c.totalMs).wallMs = wall; }
				} else if (rec === '$RMS' && f.length >= 2) {
					this.sortMode = f[1] === 'qualifying' ? 'qualifying' : 'race'; changed = true;
				} else if (rec === '$I') {
					this.reset(); changed = true;
				}
			} catch (e) { /* a bad line: skip it */ }
		}
		if (changed) { this.screenLaps(); this.updatedAt = now; }
		return changed;
	};

	/** Cars in order: by position (race) or best lap position (practice / qualifying). */
	Session.prototype.order = function (classId) {
		var key = this.sortMode === 'qualifying' ? 'bestPosition' : 'position';
		var list = [];
		for (var id in this.cars) {
			if (Object.prototype.hasOwnProperty.call(this.cars, id)) {
				var c = this.cars[id];
				if (classId === undefined || classId === null || c.classId === classId) { list.push(c); }
			}
		}
		list.sort(function (a, b) { return (a[key] || 9999) - (b[key] || 9999) || String(a.number).localeCompare(String(b.number)); });
		return list;
	};

	Session.prototype.byNumber = function (number) {
		for (var id in this.cars) {
			if (Object.prototype.hasOwnProperty.call(this.cars, id) && String(this.cars[id].number) === String(number)) { return this.cars[id]; }
		}
		return null;
	};

	/**
	 * A car's completed laps, oldest first: { lap, lapMs, totalMs, crossedMs },
	 * plus pit (bool), driver and flag (Red Mist's number) where the source marks them.
	 * crossedMs (wall clock) is null until the session's start is known.
	 */
	Session.prototype.crossings = function (number) {
		var c = this.byNumber(number);
		if (!c) { return []; }
		var start = this.startedAt;
		return c.crossings.filter(function (x) { return x.lap !== null && x.lapMs !== null; }).map(function (x) {
			var est = start === null ? null : Math.round(start + x.totalMs);
			if (x.wallMs !== null && (est === null || est < x.wallMs || est >= x.wallMs + 1000)) { est = x.wallMs + 500; }
			var out = { lap: x.lap, lapMs: x.lapMs, totalMs: x.totalMs, crossedMs: est };
			// Marks a source may add (Red Mist): pit, driver, flag. Absent means not known.
			if (x.pit !== undefined) { out.pit = x.pit; }
			if (x.driver !== undefined) { out.driver = x.driver; }
			if (x.flag !== undefined) { out.flag = x.flag; }
			return out;
		});
	};

	/** A car's race time when it completed `laps` laps, or null if not known. */
	function totalAt(c, laps) {
		if (c.laps === laps) { return c.totalMs; }
		for (var i = c.history.length - 1; i >= 0; i--) {
			if (c.history[i].laps === laps) { return c.history[i].totalMs; }
		}
		return null;
	}

	/**
	 * Race gap from a to b (positive: b is behind a): { ms, laps }.
	 *
	 * Compared at the lap count both have completed: b's race time there
	 * minus a's. Lap counts differ for a moment at every crossing (we've
	 * crossed, the car ahead of us is about to), and that is a time gap, not
	 * a lap. b is laps down only when a completed further laps before b got
	 * there: laps is how many. ms is null when a time isn't known.
	 */
	function gap(a, b) {
		if (!a || !b || a.laps === null || b.laps === null || a.totalMs === null || b.totalMs === null) { return null; }
		var at = Math.min(a.laps, b.laps);
		var ta = totalAt(a, at);
		var tb = totalAt(b, at);
		if (ta === null || tb === null) { return { ms: null, laps: a.laps - b.laps }; }
		var down = 0;
		for (var l = at + 1; l <= a.laps; l++) {
			var t = totalAt(a, l);
			if (t !== null && t <= tb) { down++; }
		}
		return { ms: tb - ta, laps: down };
	}

	/**
	 * A gap as the sheet writes it, in every window (Field, Rivals, Battle, Gap evolution): "+N laps" for a car laps
	 * down, "+1.2" seconds behind, "−1.2" seconds ahead (a true minus), "+1:15.2" a minute or more, "0.0" level, '' when unknown.
	 * seconds and laps are signed the same way: positive = the other car is behind.
	 */
	function fmtGap(seconds, laps, digits) {
		if (laps) {
			var n = Math.abs(laps);
			return (laps > 0 ? '+' : '\u2212') + n + (n === 1 ? ' lap' : ' laps');
		}
		if (seconds === null || seconds === undefined || isNaN(seconds)) { return ''; }
		return Time.gap(seconds * 1000, { decimals: digits === undefined ? 1 : digits });
	}
	/**
	 * The gap column for car b measured from reference car a (the leader, or our car): "+N laps" when b is whole laps
	 * behind, seconds when it is on a's lap. Laps down come from the completed laps and the crossing order together:
	 * a has completed `fewer` more laps than b; if b crossed the line after a did at b's lap count, a has only just
	 * crossed and b is `fewer - 1` laps down (a time gap when that is 0); if b crossed first yet is still a lap behind
	 * a, it is `fewer` laps down, never a negative time.
	 */
	function gapColumn(a, b) {
		var g = gap(a, b);
		if (!g) { return ''; }
		var laps = g.laps;
		var fewer = a.laps - b.laps;
		if (fewer >= 1) {
			var crossedAfter = g.ms !== null && g.ms > 0;
			laps = Math.max(laps, crossedAfter ? fewer - 1 : fewer);
		}
		return fmtGap(g.ms === null || laps ? null : g.ms / 1000, laps);
	}

	/**
	 * How the gap to another car is moving, from the last few laps both have
	 * finished: ms per lap (negative = shrinking) and laps until it's gone.
	 */
	function trend(us, other, lapsBack) {
		lapsBack = lapsBack || 3;
		var mine = {};
		us.history.forEach(function (h) { mine[h.laps] = h.totalMs; });
		var pts = [];
		other.history.forEach(function (h) { if (mine[h.laps] !== undefined) { pts.push({ laps: h.laps, gap: h.totalMs - mine[h.laps] }); } });
		pts.sort(function (a, b) { return a.laps - b.laps; });
		if (pts.length < 2) { return null; }
		var recent = pts.slice(-1 - lapsBack);
		var first = recent[0];
		var last = recent[recent.length - 1];
		if (last.laps === first.laps) { return null; }
		var perLap = (last.gap - first.gap) / (last.laps - first.laps);
		return { perLap: perLap, gap: last.gap, lapsMeasured: last.laps - first.laps };
	}

	/**
	 * Around our car in its class: who's ahead and behind, the gaps, and
	 * whether each is closing. ahead.gapMs is how far ahead they are;
	 * behind.gapMs how far behind. closing: ms per lap the gap is shrinking
	 * (positive = closing), catchLaps: laps until it's gone at that rate.
	 */
	function around(session, number, sameClass) {
		var us = session.byNumber(number);
		if (!us) { return null; }
		var list = session.order(sameClass === false ? null : us.classId);
		var i = list.indexOf(us);
		var out = { us: us, classPosition: i + 1, classSize: list.length, ahead: null, behind: null };
		var side = function (other, isAhead) {
			if (!other) { return null; }
			var g = isAhead ? gap(other, us) : gap(us, other);
			var t = trend(us, other);
			var res = { car: other, gapMs: g ? g.ms : null, lapsApart: g ? g.laps : null, closing: null, catchLaps: null };
			if (t) {
				// Gap other − us: for a car ahead it's negative (they're earlier).
				var size = Math.abs(t.gap);
				var shrinkPerLap = isAhead ? t.perLap : -t.perLap;   // ahead: gap rising toward 0 is us closing
				res.closing = shrinkPerLap;
				res.catchLaps = shrinkPerLap > 50 ? size / shrinkPerLap : null;
			}
			return res;
		};
		out.ahead = side(list[i - 1], true);
		out.behind = side(list[i + 1], false);
		return out;
	}

	/**
	 * "Pit ghost": where we'd rejoin our class if we pitted now and lost
	 * pitLossMs against cars running on. Uses each car's gap to us at the
	 * line; cars a lap or more behind stay behind. Returns { position, ahead
	 * (car we'd be behind, and by how much), behind (car we'd be ahead of) }.
	 */
	function pitGhost(session, number, pitLossMs) {
		var us = session.byNumber(number);
		if (!us || us.totalMs === null || us.laps === null || !(pitLossMs > 0)) { return null; }
		var list = session.order(us.classId);
		var ours = us.totalMs + pitLossMs;
		var placed = [];
		list.forEach(function (c) {
			if (c === us || c.laps === null || c.totalMs === null) { return; }
			var lapsBehind = us.laps - c.laps;
			// Time equivalent at our lap count: same lap → their total; behind → they still need those laps.
			var at;
			if (lapsBehind === 0) { at = c.totalMs; } else if (lapsBehind > 0) {
				var lap = c.lastMs || c.bestMs || (us.lastMs || 0);
				at = c.totalMs + lapsBehind * lap;
			} else {
				var lap2 = c.lastMs || c.bestMs || (us.lastMs || 0);
				at = c.totalMs - (-lapsBehind) * lap2;
			}
			placed.push({ car: c, at: at });
		});
		var ahead = placed.filter(function (p) { return p.at <= ours; }).sort(function (a, b) { return b.at - a.at; });
		var behind = placed.filter(function (p) { return p.at > ours; }).sort(function (a, b) { return a.at - b.at; });
		return {
			position: ahead.length + 1,
			classSize: list.length,
			rel: placed.map(function (p) { return { car: String(p.car.number), gapMs: p.at - us.totalMs }; }),
			ahead: ahead.length ? { car: ahead[0].car, gapMs: ours - ahead[0].at } : null,
			behind: behind.length ? { car: behind[0].car, gapMs: behind[0].at - ours } : null
		};
	}

	/**
	 * Which cells of a table row changed: the indexes where `next` differs from `prev`.
	 * A row with no `prev` (first draw, or a car new to the table) has no changes: it
	 * is new, not changed.
	 */
	function changedCells(prev, next) {
		if (!prev) { return []; }
		var out = [];
		next.forEach(function (v, i) { if (prev[i] !== v) { out.push(i); } });
		return out;
	}

	return { Session: Session, changedCells: changedCells, toMs: toMs, fields: fields, gap: gap, fmtGap: fmtGap, gapColumn: gapColumn, trend: trend, around: around, pitGhost: pitGhost, noteLaps: noteLaps, noteLapTime: noteLapTime, noteBest: noteBest, lapFloors: lapFloors, JUNK_CLASS: JUNK_CLASS };
}));
