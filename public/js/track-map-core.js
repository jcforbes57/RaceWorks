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

	// ── The racing line ─────────────────────────────────────────────────────
	// Between fixes a car is drawn on a plausible line, not the centre line:
	// toward the inside of each corner by up to RL_MAX of the drawn road's
	// half-width, eased in and out along the lap, so a dot and the ghost arc
	// hug a hairpin's inside the way a car does, and never leave the road.

	/** The drawn road's width as a share of the outline's larger extent (track-map-draw.js drawRoad). */
	var ROAD_W = 0.014;
	/** The racing line goes at most this share of the road's half-width off the centre (the rest keeps the drawn line inside the road). */
	var RL_MAX = 0.85;
	/** Metres between the racing line's samples. */
	var RL_STEP = 5;
	/** A corner this tight (metres radius) or tighter is taken at the full inside; wider ones less, in proportion. */
	var RL_RADIUS = 60;
	/** Metres either side a corner's inside is eased in and out over. */
	var RL_EASE = 40;

	/** The outline's larger extent, metres (the scale drawRoad draws the road at). */
	function extent(track) {
		var xs = track.pts.map(function (p) { return p[0]; }), ys = track.pts.map(function (p) { return p[1]; });
		return Math.max(Math.max.apply(null, xs) - Math.min.apply(null, xs), Math.max.apply(null, ys) - Math.min.apply(null, ys), 1);
	}

	/** Half the drawn road's width, metres. */
	function roadHalf(track) { return extent(track) * ROAD_W / 2; }

	function angleDiff(a, b) { var d = b - a; while (d > Math.PI) { d -= 2 * Math.PI; } while (d <= -Math.PI) { d += 2 * Math.PI; } return d; }

	/** Smooth a closed loop of samples by a moving average w samples either side. */
	function smoothLoop(v, w) {
		var n = v.length, out = new Array(n), sum = 0, i;
		if (w < 1 || n < 3) { return v.slice(); }
		w = Math.min(w, Math.floor((n - 1) / 2));
		for (i = -w; i <= w; i++) { sum += v[(i + n) % n]; }
		for (i = 0; i < n; i++) {
			out[i] = sum / (2 * w + 1);
			sum += v[(i + w + 1) % n] - v[(i - w + n) % n];
		}
		return out;
	}

	/**
	 * The racing line, worked out once per outline and kept on it: n samples
	 * round the lap, each the centre point, the unit left normal and the
	 * offset to the left (negative: right) the line takes there. max: the
	 * largest offset (RL_MAX × the road's half-width).
	 */
	function racingLine(track) {
		if (track.rl) { return track.rl; }
		var L = track.length, n = Math.max(16, Math.min(4000, Math.ceil(L / RL_STEP))), step = L / n;
		var max = roadHalf(track) * RL_MAX, i;
		var head = [], c = [], nl = [];
		var dh = Math.max(step, 10) / L;
		for (i = 0; i < n; i++) {
			var f = i / n, a = pointAt(track, f - dh), b = pointAt(track, f + dh), len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
			c.push(pointAt(track, f));
			head.push(Math.atan2(b[1] - a[1], b[0] - a[0]));
			nl.push([-(b[1] - a[1]) / len, (b[0] - a[0]) / len]);
		}
		// Curvature (+: turning left), over a window either side, then the offset toward the inside.
		var w = Math.max(1, Math.round(25 / step)), want = [];
		for (i = 0; i < n; i++) {
			var k = angleDiff(head[(i - w + n) % n], head[(i + w) % n]) / (2 * w * step);
			want.push((k > 0 ? 1 : -1) * Math.min(1, Math.abs(k) * RL_RADIUS) * max);
		}
		var ease = Math.max(1, Math.round(RL_EASE / step));
		var off = smoothLoop(smoothLoop(want, ease), ease).map(function (o) { return Math.max(-max, Math.min(max, o)); });
		track.rl = { n: n, c: c, nl: nl, off: off, max: max, half: roadHalf(track) };
		return track.rl;
	}

	/** The cornering model of cornerSpeeds: lateral grip, top speed, acceleration and braking (m/s, m/s²). */
	var CORNER = { lat: 1.3 * 9.81, top: 65, accel: 4, brake: 1.2 * 9.81 };

	/**
	 * A speed profile from the outline alone (no logged laps): every RL_STEP
	 * metres round the lap, the speed the car could carry there, in m/s:
	 * sqrt(lateral grip × corner radius), capped at a top speed, then limited
	 * by how fast it can accelerate out of the corner behind and brake for the
	 * one ahead. Only its shape matters to motion(), which runs it at each
	 * car's own pace. opts overrides CORNER's figures.
	 */
	function cornerSpeeds(track, opts) {
		var o = Object.assign({}, CORNER, opts || {});
		var L = track.length, n = Math.max(16, Math.min(4000, Math.ceil(L / RL_STEP))), step = L / n, i;
		var dh = Math.max(step, 10) / L, head = [];
		for (i = 0; i < n; i++) {
			var a = pointAt(track, i / n - dh), b = pointAt(track, i / n + dh);
			head.push(Math.atan2(b[1] - a[1], b[0] - a[0]));
		}
		var w = Math.max(1, Math.round(15 / step)), v = [];
		for (i = 0; i < n; i++) {
			var k = Math.abs(angleDiff(head[(i - w + n) % n], head[(i + w) % n])) / (2 * w * step);
			v.push(k > 0 ? Math.min(o.top, Math.sqrt(o.lat / k)) : o.top);
		}
		// Twice round, so the limits carry across the line.
		for (var pass = 0; pass < 2; pass++) {
			for (i = 1; i <= n; i++) { v[i % n] = Math.min(v[i % n], Math.sqrt(v[i - 1] * v[i - 1] + 2 * o.accel * step)); }
			for (i = n - 1; i >= 0; i--) { v[i] = Math.min(v[i], Math.sqrt(v[(i + 1) % n] * v[(i + 1) % n] + 2 * o.brake * step)); }
		}
		return v;
	}

	/**
	 * How a car moves round the lap at a given pace: speeds (any number of
	 * values, equally spaced by fraction from the line, any unit; from logged
	 * laps or cornerSpeeds) become a "phase" that runs evenly with time. A car
	 * on pace gains phase at a constant rate (1 / its lap time, so a lap is
	 * phase 0 to 1), slow in the corners and quick on the straights when turned
	 * back into a fraction. phase(frac) and frac(phase) work on unwrapped values
	 * (2.25 is a quarter into the third lap); rate(frac) is d phase / d frac
	 * there (1 / the relative speed).
	 */
	function motion(speeds) {
		var n = speeds.length, i, top = 0;
		for (i = 0; i < n; i++) { top = Math.max(top, speeds[i] || 0); }
		if (!(n >= 2 && top > 0)) { return null; }
		// 1 / speed at each point, linear between points (so the speed never steps), integrated to the phase at each point.
		var floor = top * 0.1, inv = [], tau = [0];
		for (i = 0; i < n; i++) { inv.push(1 / Math.max(floor, speeds[i] || 0)); }
		inv.push(inv[0]);
		for (i = 0; i < n; i++) { tau.push(tau[i] + (inv[i] + inv[i + 1]) / 2); }
		var total = tau[n];
		for (i = 0; i <= n; i++) { tau[i] /= total; inv[i] /= total; }
		/** Phase gained t (0..1) of the way through interval j. */
		function within(j, t) { return tau[j] + inv[j] * t + (inv[j + 1] - inv[j]) * t * t / 2; }
		function phase(f) {
			var lap = Math.floor(f), x = (f - lap) * n, j = Math.min(n - 1, Math.floor(x));
			return lap + within(j, x - j);
		}
		function frac(p) {
			var lap = Math.floor(p), q = p - lap, lo = 0, hi = n;
			while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (tau[mid] <= q) { lo = mid; } else { hi = mid; } }
			// Solve within(lo, t) = q for t in 0..1.
			var a = (inv[lo + 1] - inv[lo]) / 2, b = inv[lo], c = tau[lo] - q, t;
			if (Math.abs(a) < 1e-12 * b) { t = -c / b; } else { t = (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a); }
			return lap + (lo + Math.max(0, Math.min(1, t))) / n;
		}
		function rate(f) {
			var x = (f - Math.floor(f)) * n, j = Math.min(n - 1, Math.floor(x)), t = x - j;
			return (inv[j] + (inv[j + 1] - inv[j]) * t) * n;
		}
		return { phase: phase, frac: frac, rate: rate, n: n };
	}

	/** The racing line's offset (metres left of the centre line) at a fraction of the lap, interpolated. */
	function lineOffset(track, frac) {
		var rl = racingLine(track), x = (frac - Math.floor(frac)) * rl.n, i = Math.floor(x) % rl.n, t = x - Math.floor(x);
		return rl.off[i] * (1 - t) + rl.off[(i + 1) % rl.n] * t;
	}

	/** The unit left normal of the outline at a fraction of the lap. */
	function normalAt(track, frac) {
		var rl = racingLine(track), x = (frac - Math.floor(frac)) * rl.n, i = Math.floor(x) % rl.n, t = x - Math.floor(x);
		var a = rl.nl[i], b = rl.nl[(i + 1) % rl.n], nx = a[0] * (1 - t) + b[0] * t, ny = a[1] * (1 - t) + b[1] * t, len = Math.hypot(nx, ny) || 1;
		return [nx / len, ny / len];
	}

	/**
	 * The point at a fraction of the lap, lat metres left of the centre line
	 * (lat undefined: on the racing line). Never further off than the racing
	 * line's max, so always on the drawn road.
	 */
	function lineAt(track, frac, lat) {
		var rl = racingLine(track), o = lat === undefined || lat === null ? lineOffset(track, frac) : Math.max(-rl.max, Math.min(rl.max, lat));
		var p = pointAt(track, frac), nv = normalAt(track, frac);
		return [p[0] + nv[0] * o, p[1] + nv[1] * o];
	}

	/**
	 * The racing line from fraction a forward to fraction b (whole: a == b is
	 * the whole lap), as [x, y] points every RL_STEP metres or so.
	 */
	function lineStretch(track, a, b, whole) {
		var rl = racingLine(track), span = (b - a) - Math.floor(b - a);
		if (span === 0 && whole) { span = 1; }
		var k = Math.max(1, Math.ceil(span * rl.n)), out = [];
		for (var i = 0; i <= k; i++) { out.push(lineAt(track, a + span * i / k)); }
		return out;
	}

	/**
	 * The outline point nearest [x, y] (projected onto its segment):
	 * { frac: the fraction of the lap there, offset: metres from [x, y] to it, point: [x, y] of it,
	 * side: 1 when [x, y] is left of the outline's direction, −1 right }.
	 */
	function project(track, x, y) {
		var pts = track.pts, n = pts.length, best = Infinity, at = 0, pt = pts[0], side = 1;
		for (var i = 0; i < n; i++) {
			var a = pts[i], b = pts[(i + 1) % n];
			var dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
			var t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2)) : 0;
			var d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
			if (d < best) { best = d; at = track.cum[i] + t * Math.sqrt(len2); pt = [a[0] + t * dx, a[1] + t * dy]; side = dx * (y - a[1]) - dy * (x - a[0]) >= 0 ? 1 : -1; }
		}
		return { frac: (at / track.length) % 1, offset: best, point: pt, side: side };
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

	function insideLoop(pts, x, y) {
		var c = false;
		for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
			var a = pts[i], b = pts[j];
			if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) { c = !c; }
		}
		return c;
	}

	/**
	 * The point a car pointer starts from, on the plane: the area centroid of the outline (shoelace), worked out once
	 * per outline. When the centroid falls outside the enclosed area (a horseshoe), the nearest point inside it.
	 */
	function centre(track) {
		if (track.centreXY) { return track.centreXY; }
		var pts = track.pts, n = pts.length, a2 = 0, cx = 0, cy = 0;
		for (var i = 0; i < n; i++) {
			var p = pts[i], q = pts[(i + 1) % n], cr = p[0] * q[1] - q[0] * p[1];
			a2 += cr; cx += (p[0] + q[0]) * cr; cy += (p[1] + q[1]) * cr;
		}
		var at;
		if (Math.abs(a2) < 1e-9) {
			at = [pts.reduce(function (m, p) { return m + p[0]; }, 0) / n, pts.reduce(function (m, p) { return m + p[1]; }, 0) / n];
		} else {
			at = [cx / (3 * a2), cy / (3 * a2)];
		}
		if (!insideLoop(pts, at[0], at[1])) {
			var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; });
			var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
			var best = null, bestD = Infinity, N = 60;
			for (var gx = 0; gx <= N; gx++) {
				for (var gy = 0; gy <= N; gy++) {
					var x = x0 + (x1 - x0) * gx / N, y = y0 + (y1 - y0) * gy / N;
					if (!insideLoop(pts, x, y)) { continue; }
					var d = Math.hypot(x - at[0], y - at[1]);
					if (d < bestD) { bestD = d; best = [x, y]; }
				}
			}
			if (best) { at = best; }
		}
		track.centreXY = at;
		return at;
	}

	/**
	 * How a map treats a car by its class. setting: 'all', 'focus' (the focused car's class) or a class id.
	 * Returns { shown, muted }: every car is shown; with one class picked the other classes are muted
	 * (drawn faded, still in their class colour). No focused class, or no setting, is all.
	 */
	function classTreatment(classId, focusClassId, setting) {
		var pick = setting === 'focus' ? focusClassId : setting;
		if (!pick || pick === 'all') { return { shown: true, muted: false }; }
		return { shown: true, muted: String(classId) !== String(pick) };
	}

	/** The class ids in colour order: the focused car's class first, the rest as given. */
	function classOrder(ids, focusClassId) {
		var rest = ids.filter(function (id) { return String(id) !== String(focusClassId); });
		return ids.some(function (id) { return String(id) === String(focusClassId); }) ? [focusClassId].concat(rest) : rest;
	}

	/**
	 * The class control both maps show: "All", then each class with its car count, the focused car's class first
	 * (value 'focus', which follows the Focus dropdown) and the rest as given. classes: [{ id, name, count }] in any order.
	 * Each carries index, the colour the class is drawn in (its place in classOrder).
	 */
	function classChips(classes, focusClassId) {
		var order = classOrder(classes.map(function (k) { return k.id; }), focusClassId);
		var total = classes.reduce(function (n, k) { return n + k.count; }, 0);
		var items = [{ value: 'all', label: 'All ' + total, index: null }];
		order.forEach(function (id, i) {
			var k = classes.filter(function (x) { return x.id === id; })[0];
			items.push({ value: String(id) === String(focusClassId) ? 'focus' : String(id), label: k.name + ' ' + k.count, index: i });
		});
		return items;
	}

	/** A saved setting that names a class nobody is in is All. ids: the classes on the map now. */
	function classSettingFor(setting, ids) {
		if (!setting || setting === 'all' || setting === 'focus') { return setting || 'all'; }
		return ids.some(function (id) { return String(id) === String(setting); }) ? setting : 'all';
	}

	// ── The pit column ──────────────────────────────────────────────────────

	var PIT_STATE = { entered: 'entered', 'in box': 'box', exiting: 'out', 'in pit': 'pit' };

	/**
	 * When each car went into the pit lane, as this page saw it: prev { number: ms } carried on for the cars still
	 * in the pit (pitted: their numbers), a car newly in the pit stamped nowMs, a car that left forgotten.
	 */
	function pitSince(prev, pitted, nowMs) {
		var out = {};
		(pitted || []).forEach(function (n) { out[String(n)] = prev && typeof prev[String(n)] === 'number' ? prev[String(n)] : nowMs; });
		return out;
	}

	function mmss(ms) {
		var t = Math.max(Math.floor(ms / 1000), 0);
		return Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2);
	}

	/**
	 * The rows of the pit column. cars: [{ number, classId, phase (a pitOf value) }], the cars in the pit lane now.
	 * o: { since (pitSince), nowMs, ourNo, focusNo, focusClassId, setting (the class setting: the same filter as the dots),
	 *      max (rows shown, default 8) }.
	 * Our car, then the focus car, then the longest in the pit first; a class the setting mutes on the map is left out of the list (ours and
	 * the focus car never are). Returns { rows: [{ number, classId, state, time, text, role: 'us'|'focus'|'other' }],
	 * more: [rows past max] }.
	 */
	function pitColumn(cars, o) {
		var ourNo = o.ourNo === undefined || o.ourNo === null ? null : String(o.ourNo);
		var focusNo = o.focusNo === undefined || o.focusNo === null ? null : String(o.focusNo);
		var rows = (cars || []).map(function (c) {
			var n = String(c.number), since = o.since && typeof o.since[n] === 'number' ? o.since[n] : o.nowMs;
			var state = PIT_STATE[c.phase] || 'pit', time = mmss(o.nowMs - since);
			return { number: n, classId: c.classId, state: state, time: time, text: '#' + n + ' ' + state + ' ' + time, ms: o.nowMs - since,
				role: n === ourNo ? 'us' : n === focusNo ? 'focus' : 'other' };
		}).filter(function (r) { return r.role !== 'other' || !classTreatment(r.classId, o.focusClassId, o.setting).muted; });
		var rank = { us: 0, focus: 1, other: 2 };
		rows.sort(function (a, b) { return rank[a.role] - rank[b.role] || b.ms - a.ms || (a.number < b.number ? -1 : 1); });
		var max = o.max === undefined ? 8 : o.max;
		return { rows: rows.slice(0, max), more: rows.slice(max) };
	}

	/**
	 * Which side of a map the pit column goes on: the side the outline leaves empty. stage and view: { w, h } of
	 * the box and of the outline's viewBox. A box wider than the outline has room on the right; a taller one,
	 * below. With less than minPx spare either way the column takes the right and the map gives way a little.
	 */
	function pitSide(stage, view, minPx) {
		var min = minPx === undefined ? 100 : minPx;
		if (!(stage.w > 0 && stage.h > 0 && view.w > 0 && view.h > 0)) { return 'right'; }
		var spareW = stage.w - stage.h * view.w / view.h, spareH = stage.h - stage.w * view.h / view.w;
		if (spareW >= min) { return 'right'; }
		if (spareH >= min * 0.6) { return 'bottom'; }
		return 'right';
	}

	/**
	 * Which labels to draw when cars are close: items [{ key, x, y }] in the order of importance (ours first);
	 * one is kept unless a kept one is within minDist, so of two overlapping labels the less important goes.
	 * Returns the kept keys.
	 */
	function labelsKept(items, minDist) {
		var kept = [];
		items.forEach(function (it) {
			if (!kept.some(function (k) { return Math.hypot(k.x - it.x, k.y - it.y) < minDist; })) { kept.push(it); }
		});
		return kept.map(function (k) { return k.key; });
	}

	return {
		pitSince: pitSince, pitColumn: pitColumn, pitSide: pitSide, labelsKept: labelsKept, classChips: classChips, classSettingFor: classSettingFor, classTreatment: classTreatment, classOrder: classOrder, centre: centre, CLAMP: CLAMP, OVERDUE: OVERDUE, GREEN_SLOW: GREEN_SLOW, PIT_LAP: PIT_LAP, RECENT: RECENT, CAUTION_PACE: CAUTION_PACE, DEAD_RECKON_MAX_MS: DEAD_RECKON_MAX_MS,
		build: build, toXY: toXY, toLatLon: toLatLon, pointAt: pointAt, ROAD_W: ROAD_W, roadHalf: roadHalf, racingLine: racingLine, cornerSpeeds: cornerSpeeds, CORNER: CORNER, motion: motion, lineOffset: lineOffset, lineAt: lineAt, lineStretch: lineStretch, fractionAt: fractionAt, project: project, headingAt: headingAt, aheadOf: aheadOf,
		expectedLapMs: expectedLapMs, estimate: estimate, lapInCaution: lapInCaution, hasFix: hasFix, pitOf: pitOf
	};
}));
