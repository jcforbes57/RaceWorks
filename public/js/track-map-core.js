/*
 * track-map-core.js — the sums behind the run sheet's track map (no page, no
 * network), so they can be tested on their own (tests/track-map.test.js).
 * Used by public/js/track-map.js.
 *
 * A track is its outline ([lat, lon] points, the first on the start/finish
 * line, the loop closing back to it) laid flat in metres, with the distance
 * along the lap at every point. A car is placed by the fraction of the lap
 * it has run: 0 is the line, 0.5 halfway round by distance.
 *
 * Cars without GPS are estimated from timing: (now − their last line
 * crossing) ÷ their expected lap, the median of their recent green laps
 * (expectedLapMs: the current driver's pace, not the car's best).
 * The estimate stops at CLAMP until the car crosses the line again, so a
 * slow lap never shows it past the line. Under green, a car that far
 * overdue (OVERDUE × its expected lap) is in the pits or stopped: it is
 * listed, not drawn. Under a caution every lap is slow, so overdue cars are
 * held at the clamp instead. A lap that ran into a caution (begun before
 * the caution ended) is reckoned at CAUTION_PACE times the expected lap
 * until the car next crosses the line, so the field doesn't read overdue
 * the moment the flag goes green.
 *
 * Our car's GPS fix is a few seconds old when drawn: it is moved on along
 * the outline by its speed over that age (aheadOf).
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.TrackMapCore = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var CLAMP = 0.99;
	var OVERDUE = 1.5;
	/** Caution laps at COTA ran 1.6–1.9 × green. */
	var CAUTION_PACE = 2;
	/** A GPS fix is never moved on by more than this much age. */
	var DEAD_RECKON_MAX_MS = 8000;
	/** A lap slower than this times the car's best is not a green lap (pit, caution, off). */
	var GREEN_SLOW = 1.15;
	/** A lap slower than this times the car's best is a pit stop or a repair, never a driver's pace. */
	var PIT_LAP = 1.6;
	/** How many recent laps the expected lap comes from: few enough that a driver change shows within 3 laps. */
	var RECENT = 5;
	var M_PER_DEG = 111320;

	/**
	 * An outline laid flat: x east and y north in metres from its first
	 * point, the distance along the lap at each point (cum), and the lap's
	 * length including the closing segment back to the line. Null for fewer
	 * than 3 usable points.
	 */
	function build(outline) {
		var src = (outline || []).filter(function (p) { return p && isFinite(p[0]) && isFinite(p[1]); });
		if (src.length < 3) { return null; }
		var lat0 = src[0][0], lon0 = src[0][1], k = Math.cos(lat0 * Math.PI / 180);
		var pts = src.map(function (p) { return [(p[1] - lon0) * M_PER_DEG * k, (p[0] - lat0) * M_PER_DEG]; });
		var cum = [0];
		for (var i = 1; i < pts.length; i++) { cum.push(cum[i - 1] + dist(pts[i - 1], pts[i])); }
		var length = cum[pts.length - 1] + dist(pts[pts.length - 1], pts[0]);
		if (!(length > 0)) { return null; }
		return { lat0: lat0, lon0: lon0, k: k, pts: pts, cum: cum, length: length };
	}

	function dist(a, b) { return Math.hypot(b[0] - a[0], b[1] - a[1]); }

	/** [lat, lon] → [x, y] metres on the track's flat plane. */
	function toXY(track, lat, lon) {
		return [(lon - track.lon0) * M_PER_DEG * track.k, (lat - track.lat0) * M_PER_DEG];
	}

	/** The point a fraction of the lap from the line, by distance along the outline (wraps past 1). */
	function pointAt(track, frac) {
		var f = frac - Math.floor(frac);
		var d = f * track.length, pts = track.pts, cum = track.cum, n = pts.length;
		// Binary search for the segment holding d; past the last point is the closing segment.
		var lo = 0, hi = n - 1;
		if (d >= cum[n - 1]) {
			lo = n - 1;
		} else {
			while (hi - lo > 1) {
				var mid = (lo + hi) >> 1;
				if (cum[mid] <= d) { lo = mid; } else { hi = mid; }
			}
		}
		var a = pts[lo], b = pts[(lo + 1) % n];
		var segEnd = lo === n - 1 ? track.length : cum[lo + 1];
		var t = segEnd > cum[lo] ? (d - cum[lo]) / (segEnd - cum[lo]) : 0;
		return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
	}

	/**
	 * The outline from fraction a forward (in the outline's order) to fraction
	 * b, as [x, y] points: a's point, every outline point in between, b's
	 * point, so a line through them lies on the drawn outline. whole: a == b
	 * means the whole lap rather than none of it.
	 */
	function stretch(track, a, b, whole) {
		var L = track.length, d0 = (a - Math.floor(a)) * L, span = (b - a) - Math.floor(b - a);
		if (span === 0 && whole) { span = 1; }
		var d1 = d0 + span * L, mid = [];
		for (var i = 0; i < track.pts.length; i++) {
			var c = track.cum[i] < d0 ? track.cum[i] + L : track.cum[i];
			if (c > d0 && c < d1) { mid.push([c, track.pts[i]]); }
		}
		mid.sort(function (x, y) { return x[0] - y[0]; });
		return [pointAt(track, a)].concat(mid.map(function (m) { return m[1]; }), [pointAt(track, b)]);
	}

	/**
	 * The outline point nearest [x, y] (projected onto its segment):
	 * { frac: the fraction of the lap there, offset: metres from [x, y] to it, point: [x, y] of it }.
	 */
	function project(track, x, y) {
		var pts = track.pts, n = pts.length, best = Infinity, at = 0, pt = pts[0];
		for (var i = 0; i < n; i++) {
			var a = pts[i], b = pts[(i + 1) % n];
			var dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
			var t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2)) : 0;
			var d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
			if (d < best) { best = d; at = track.cum[i] + t * Math.sqrt(len2); pt = [a[0] + t * dx, a[1] + t * dy]; }
		}
		return { frac: (at / track.length) % 1, offset: best, point: pt };
	}

	/** The fraction of the lap at the outline point nearest [x, y]. */
	function fractionAt(track, x, y) { return project(track, x, y).frac; }

	/** [x, y] metres on the track's flat plane → [lat, lon]. */
	function toLatLon(track, x, y) {
		return [track.lat0 + y / M_PER_DEG, track.lon0 + x / (M_PER_DEG * track.k)];
	}

	/** The direction of travel at a fraction of the lap, as a unit [dx, dy] (east, north). */
	function headingAt(track, frac) {
		var e = 0.002 * 5000 / Math.max(track.length, 1) + 1e-6;
		var a = pointAt(track, frac - e), b = pointAt(track, frac + e);
		var len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
		return [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
	}

	/**
	 * Where a GPS fix puts the car now: projected onto the outline and moved
	 * on by speed (m/s) × the fix's age (at most DEAD_RECKON_MAX_MS). Without
	 * a speed it stays where the fix was. Returns [x, y].
	 */
	function aheadOf(track, lat, lon, speedMps, ageMs) {
		var xy = toXY(track, lat, lon);
		if (!(speedMps > 0) || !(ageMs > 0)) { return xy; }
		var f = fractionAt(track, xy[0], xy[1]);
		return pointAt(track, f + speedMps * Math.min(ageMs, DEAD_RECKON_MAX_MS) / 1000 / track.length);
	}

	function median(xs) {
		var s = xs.slice().sort(function (a, b) { return a - b; });
		var m = s.length >> 1;
		return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
	}

	/**
	 * The lap a car is expected to run now, for whoever is driving it:
	 * laps: oldest first, { lapMs, green } where green false is a lap run
	 * under a caution (unknown counts as green). Of its last RECENT green
	 * laps under PIT_LAP × its best, those over GREEN_SLOW × their own median
	 * (an off, traffic) are dropped and the median of the rest is the
	 * expected lap. Judged against those laps themselves, not the car's best,
	 * because the best is its fastest driver's and a slower driver's laps are
	 * the car's real pace now. With no such lap (on joining a session Race
	 * Monitor sends only each car's latest lap, often a pit lap): the latest
	 * lap if within GREEN_SLOW × best, else the best. Null with nothing.
	 *
	 * The drop-over-1.15x-their-own-median step is baseLap's in
	 * public/js/strategy-rivals.js (slowFieldFactor 1.15); keep the two in
	 * step. They differ on purpose in which laps go in: baseLap takes all of
	 * a car's laps, this takes the last RECENT (to follow a driver change)
	 * and first cuts laps over PIT_LAP × best. Without that cut, right after
	 * joining a session the only lap known is often a pit lap, and the car
	 * would be expected to lap that slowly.
	 */
	function expectedLapMs(laps, bestMs) {
		var all = (laps || []).filter(function (l) { return l && l.lapMs > 0; });
		var recent = all.filter(function (l) { return l.green !== false && !(bestMs > 0 && l.lapMs > bestMs * PIT_LAP); })
			.map(function (l) { return l.lapMs; }).slice(-RECENT);
		if (recent.length) {
			var mid = median(recent);
			return Math.round(median(recent.filter(function (t) { return t <= mid * GREEN_SLOW; })));
		}
		var latest = all.length ? all[all.length - 1].lapMs : null;
		if (latest !== null && bestMs > 0 && latest <= bestMs * GREEN_SLOW) { return latest; }
		return bestMs > 0 ? bestMs : latest;
	}

	/**
	 * Where a car is estimated to be: { frac, state } with state
	 *   'est'      running the lap: frac = (now − last crossing) ÷ expected lap
	 *   'held'     at or past the clamp, held there until it crosses the line
	 *   'overdue'  under green, OVERDUE laps' worth since its crossing: not drawn
	 * or null without a crossing or an expected lap. caution: the flag now is
	 * a caution. cautionLap: this lap ran into a caution (its crossing came
	 * before the caution ended, or one is out now), so it is reckoned at
	 * CAUTION_PACE × the expected lap.
	 */
	function estimate(nowMs, lastCrossMs, expectedMs, caution, cautionLap) {
		if (!(lastCrossMs > 0) || !(expectedMs > 0)) { return null; }
		var raw = Math.max(0, (nowMs - lastCrossMs) / (cautionLap ? expectedMs * CAUTION_PACE : expectedMs));
		if (raw >= OVERDUE && !caution) { return { frac: CLAMP, state: 'overdue' }; }
		if (raw >= CLAMP) { return { frac: CLAMP, state: 'held' }; }
		return { frac: raw, state: 'est' };
	}

	/**
	 * Whether a lap begun at lastCrossMs ran into a caution. periods: the
	 * cautions seen, { from, to } in ms, to null while one is out. A lap
	 * overlaps one when it began before that caution ended.
	 */
	function lapInCaution(periods, lastCrossMs) {
		return (periods || []).some(function (p) { return p.to === null || lastCrossMs < p.to; });
	}

	// ── Red Mist GPS ────────────────────────────────────────────────────────

	/** Red Mist's pit phases that put a car in the pit lane (an in-pit car with none is "in pit"). */
	var PIT_LANE = { entered: 1, 'in box': 1, exiting: 1, 'in pit': 1 };

	/** Whether a car record (field-timing.js) carries a GPS fix: lat and lon numbers, not 0,0 (no fix). */
	function hasFix(c) {
		return !!c && typeof c.lat === 'number' && typeof c.lon === 'number' && isFinite(c.lat) && isFinite(c.lon) && !(c.lat === 0 && c.lon === 0);
	}

	/** Where in the pit lane a car is ("entered", "in box", "exiting", "in pit"), or null when it isn't. */
	function pitOf(c) {
		if (!c) { return null; }
		if (PIT_LANE[c.pitPhase]) { return c.pitPhase; }
		return c.inPit && c.pitPhase !== 'exited' ? 'in pit' : null;
	}

	return {
		CLAMP: CLAMP, OVERDUE: OVERDUE, GREEN_SLOW: GREEN_SLOW, PIT_LAP: PIT_LAP, RECENT: RECENT, CAUTION_PACE: CAUTION_PACE, DEAD_RECKON_MAX_MS: DEAD_RECKON_MAX_MS,
		build: build, toXY: toXY, toLatLon: toLatLon, pointAt: pointAt, stretch: stretch, fractionAt: fractionAt, project: project, headingAt: headingAt, aheadOf: aheadOf,
		expectedLapMs: expectedLapMs, estimate: estimate, lapInCaution: lapInCaution, hasFix: hasFix, pitOf: pitOf
	};
}));
