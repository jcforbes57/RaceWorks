/*
 * map-anim-core.js — the sums behind the maps' moving cars (no page, no
 * clock of its own), tested in tests/map-anim.test.js. Used by map-anim.js.
 *
 * A car is placed on the outline by a lap fraction, and moves between fixes
 * ALONG the outline, never across the infield. Each car keeps a continuous
 * ("unwrapped") fraction, so 0.99 → 0.01 is forward across the line.
 *
 * observe() takes a new fix. Its speed, in laps per second, comes from the
 * last two fixes; else from the speed the fix reports; else from the pace
 * the caller gives (the car's green lap). advance() then moves the displayed
 * fraction toward target = fix + speed × age, the age capped at EXTRAP_MAX_MS
 * so a car whose fixes stop does not run on forever. The dot eases to a new
 * fix over about a second (TAU_MS is the time constant) and never moves
 * backwards: a fix behind the dot holds it until the target catches up.
 *
 * A car in the pit lane, or off the outline, or on a map with no outline,
 * does not run on: its dot eases straight to the fix. A car with no new fix
 * for STALE_MS stops being extrapolated and is reported stale (the page
 * fades it).
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.MapAnimCore = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	/** A fix is run on from by at most this much age. */
	var EXTRAP_MAX_MS = 5000;
	/** A car whose fix hasn't changed for this long while moving is stale. */
	var STALE_MS = 10000;
	/** The easing time constant: 95% of a correction is made in 3 × this. */
	var TAU_MS = 250;
	/** A correction larger than this share of the lap is a jump (new session, GPS fault): snap. */
	var SNAP_FRAC = 0.2;
	/** Two fixes closer than this in time say nothing of speed (the same moment), further than this say too little. */
	var MIN_SPEED_DT_S = 0.3;
	var MAX_SPEED_DT_S = 6;
	/** A step of the clock over this is a pause (hidden tab): the car doesn't lurch through it. */
	var MAX_STEP_MS = 250;
	/** How much of a newly measured speed replaces the last (the rest smooths out GPS jitter). */
	var SPEED_BLEND = 0.6;
	/** A fix further than this from the outline (metres) isn't on the track. */
	var MAX_OFFSET_M = 60;

	/** The signed shortest way from fraction a to fraction b, in (−0.5, 0.5]. */
	function wrapDelta(a, b) {
		var d = (b - a) % 1;
		if (d > 0.5) { d -= 1; } else if (d <= -0.5) { d += 1; }
		return d;
	}

	function newCar() {
		return { mode: null, d: 0, anchor: 0, anchorMs: 0, v: 0, xy: null, off: [0, 0], fixXY: null, sig: null, changeMs: 0, moving: true, stale: false, lastMs: null, lastSnap: false };
	}

	/**
	 * A new fix for a car, at nowMs. fix: {
	 *   frac: the fix's fraction of the lap (null: not on the outline: the dot just eases to xy),
	 *   xy: [x, y] metres on the track's plane (for the pit lane, off-outline, or no outline),
	 *   pit: in the pit lane (eases to xy, no run-on),
	 *   sig: identifies the fix (e.g. 'lat,lon'): the same sig again is the same fix, not a new one. Omit for estimates, every one new,
	 *   speed: laps per second the fix reports, or null; pace: laps per second the car's pace gives, or null,
	 *   moving: false when it reports itself stopped (a still car is not stale), stale: the source marks it stale
	 * }. track: { pointAt(frac) → [x, y] } (null with no outline: every dot just eases to its fix).
	 */
	function observe(car, fix, nowMs, track) {
		var same = fix.sig !== undefined && fix.sig !== null && fix.sig === car.sig;
		car.moving = fix.moving !== false;
		car.stale = !!fix.stale;
		if (same) { if (fix.xy) { car.fixXY = fix.xy; } return car; }
		var onTrack = !!track && !fix.pit && typeof fix.frac === 'number' && isFinite(fix.frac);
		var prevMode = car.mode;
		var prevXY = car.xy;
		car.sig = fix.sig === undefined ? null : fix.sig;
		car.changeMs = nowMs;
		if (fix.xy) { car.fixXY = fix.xy; }
		if (!onTrack) {
			car.mode = 'free';
			car.v = 0;
			if (!car.xy) { car.xy = fix.xy ? fix.xy.slice() : null; }
			return car;
		}
		var f = fix.frac;
		if (prevMode !== 'track') {
			// First sight, or back from the pit lane: start at the fix, and glide from where the dot was.
			car.d = car.anchor = f;
			car.v = fix.speed > 0 ? fix.speed : fix.pace > 0 ? fix.pace : 0;
			car.off = [0, 0];
			car.haveV = false;
			if (prevXY && prevMode) { var at = track.pointAt(f); car.off = [prevXY[0] - at[0], prevXY[1] - at[1]]; }
			car.mode = 'track';
			car.anchorMs = nowMs;
			return car;
		}
		var fu = car.anchor + wrapDelta(car.anchor, f);
		var dt = (nowMs - car.anchorMs) / 1000, step = fu - car.anchor;
		var measured = dt >= MIN_SPEED_DT_S && dt <= MAX_SPEED_DT_S && step >= 0 && step < 0.5 ? step / dt : null;
		if (measured !== null) {
			car.v = car.haveV ? car.v * (1 - SPEED_BLEND) + measured * SPEED_BLEND : measured;
			car.haveV = true;
		} else if (fix.speed > 0) {
			car.v = fix.speed;
		} else if (fix.pace > 0 && !(car.v > 0)) {
			car.v = fix.pace;
		}
		car.anchor = fu;
		car.anchorMs = nowMs;
		return car;
	}

	/** Where the car is meant to be at nowMs: the anchor run on by its speed, the age capped. */
	function target(car, nowMs) {
		var age = Math.min(Math.max(0, nowMs - car.anchorMs), EXTRAP_MAX_MS);
		return car.anchor + (car.stale || isStale(car, nowMs) ? 0 : car.v * age / 1000);
	}

	function isStale(car, nowMs) {
		return car.sig !== null && car.moving && nowMs - car.changeMs > STALE_MS;
	}

	/**
	 * Move the car's displayed position on to nowMs. opts.snap: no
	 * animation (reduced motion): the dot is at the fix. Returns
	 * { xy: [x, y] or null, stale }. The car's xy is also kept on it.
	 */
	function advance(car, nowMs, track, opts) {
		var snap = !!(opts && opts.snap);
		var dt = car.lastMs === null ? 0 : Math.min(Math.max(0, nowMs - car.lastMs), MAX_STEP_MS);
		car.lastMs = nowMs;
		var k = snap ? 1 : 1 - Math.exp(-dt / TAU_MS);
		var stale = car.stale || isStale(car, nowMs);
		if (car.mode === 'track' && track) {
			var tgt = snap ? car.anchor : target(car, nowMs);
			var running = !stale && nowMs - car.anchorMs < EXTRAP_MAX_MS && !snap;
			var mv = running ? car.v * dt / 1000 : 0;
			if (Math.abs(tgt - car.d) > SNAP_FRAC) {
				car.d = tgt;
			} else {
				var next = car.d + mv;
				next += k * (tgt - next);
				if (next > car.d) { car.d = next; }
			}
			var at = track.pointAt(car.d);
			var decay = snap ? 0 : Math.exp(-dt / TAU_MS);
			car.off = [car.off[0] * decay, car.off[1] * decay];
			car.xy = [at[0] + car.off[0], at[1] + car.off[1]];
		} else if (car.fixXY) {
			if (!car.xy || snap) { car.xy = car.fixXY.slice(); }
			else { car.xy = [car.xy[0] + (car.fixXY[0] - car.xy[0]) * k, car.xy[1] + (car.fixXY[1] - car.xy[1]) * k]; }
		}
		return { xy: car.xy, stale: stale };
	}

	return {
		EXTRAP_MAX_MS: EXTRAP_MAX_MS, STALE_MS: STALE_MS, TAU_MS: TAU_MS, SNAP_FRAC: SNAP_FRAC, MAX_OFFSET_M: MAX_OFFSET_M,
		wrapDelta: wrapDelta, newCar: newCar, observe: observe, advance: advance, target: target
	};
}));
