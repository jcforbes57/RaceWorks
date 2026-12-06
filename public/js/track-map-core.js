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
 * crossing) ÷ their expected lap, the median of their recent green laps.
 * The estimate stops at CLAMP until the car crosses the line again, so a
 * slow lap never shows it past the line. Under green, a car that far
 * overdue (OVERDUE × its expected lap) is in the pits or stopped: it is
 * listed, not drawn. Under a caution every lap is slow, so overdue cars are
 * held at the clamp instead.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.TrackMapCore = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var CLAMP = 0.99;
	var OVERDUE = 1.5;
	/** A lap slower than this times the car's best is not a green lap (pit, caution, off). */
	var GREEN_SLOW = 1.15;
	/** How many recent laps the expected lap is the median of. */
	var RECENT = 7;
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

	function median(xs) {
		var s = xs.slice().sort(function (a, b) { return a - b; });
		var m = s.length >> 1;
		return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
	}

	/**
	 * The lap a car is expected to run now: the median of its last RECENT
	 * green laps. laps: oldest first, { lapMs, green } where green false is a
	 * lap run under a caution (unknown counts as green). Laps slower than
	 * GREEN_SLOW times the car's best (bestMs, else the quickest here) are
	 * pit and caution laps and are left out. With none left (on joining a
	 * session Race Monitor sends only each car's latest lap, often a pit
	 * lap), the car's best lap. Null with no lap to go on.
	 */
	function expectedLapMs(laps, bestMs) {
		var times = (laps || []).filter(function (l) { return l && l.lapMs > 0 && l.green !== false; }).map(function (l) { return l.lapMs; });
		if (!times.length) { return bestMs > 0 ? bestMs : null; }
		var best = bestMs > 0 ? Math.min(bestMs, Math.min.apply(null, times)) : Math.min.apply(null, times);
		var green = times.filter(function (t) { return t <= best * GREEN_SLOW; }).slice(-RECENT);
		return green.length ? Math.round(median(green)) : bestMs > 0 ? bestMs : null;
	}

	/**
	 * Where a car is estimated to be: { frac, state } with state
	 *   'est'      running the lap: frac = (now − last crossing) ÷ expected lap
	 *   'held'     at or past the clamp, held there until it crosses the line
	 *   'overdue'  under green, OVERDUE laps' worth since its crossing: not drawn
	 * or null without a crossing or an expected lap.
	 */
	function estimate(nowMs, lastCrossMs, expectedMs, caution) {
		if (!(lastCrossMs > 0) || !(expectedMs > 0)) { return null; }
		var raw = Math.max(0, (nowMs - lastCrossMs) / expectedMs);
		if (raw >= OVERDUE && !caution) { return { frac: CLAMP, state: 'overdue' }; }
		if (raw >= CLAMP) { return { frac: CLAMP, state: 'held' }; }
		return { frac: raw, state: 'est' };
	}

	return {
		CLAMP: CLAMP, OVERDUE: OVERDUE, GREEN_SLOW: GREEN_SLOW,
		build: build, toXY: toXY, pointAt: pointAt, expectedLapMs: expectedLapMs, estimate: estimate
	};
}));
