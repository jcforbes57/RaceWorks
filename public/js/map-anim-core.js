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
 * With an outline, every car is drawn ON the road, moving and at rest. Along
 * the lap it is placed by fraction (a GPS fix far off the outline: the
 * nearest outline point; an estimate/GPS switch eases like any other fix).
 * Across the road it follows the racing line (TrackMapCore.lineAt: the
 * inside of each corner), drawn at a fix's own place across the road when
 * the fix arrives and fading back onto the line (LAT_FADE_MS), never past
 * the line's max, inside the drawn road. The maps have no pit-lane line, so
 * a car in the pit lane sits at the road's edge beside its fix and does
 * not run on.
 * Only a map with no outline eases dots straight to their fixes. A car with
 * no new fix for STALE_MS stops being extrapolated and is reported stale
 * (the page fades it).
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
	/** How long a fix's own place across the road (its offset from the racing line) takes to fade back onto the racing line. */
	var LAT_FADE_MS = 1200;
	/** A step of the clock over this is a pause (hidden tab): the car doesn't lurch through it. */
	var MAX_STEP_MS = 250;
	/** How much of a newly measured speed replaces the last (the rest smooths out GPS jitter). */
	var SPEED_BLEND = 0.6;

	/** The signed shortest way from fraction a to fraction b, in (−0.5, 0.5]. */
	function wrapDelta(a, b) {
		var d = (b - a) % 1;
		if (d > 0.5) { d -= 1; } else if (d <= -0.5) { d += 1; }
		return d;
	}

	function newCar() {
		return { mode: null, d: 0, anchor: 0, anchorMs: 0, v: 0, xy: null, fixXY: null, sig: null, est: false, pit: false, lat: null, resid: 0, fixLat: null, changeMs: 0, moving: true, stale: false, lastMs: null };
	}

	/**
	 * A page's car spec as observe() takes it. spec: { lat, lon } (GPS) or
	 * { frac } (an estimate), pit, stale, moving, speedMps (m/s), speedMph,
	 * paceLapsPerS. track: { pointAt(frac), project(x, y) → { frac }, toXY(lat, lon), length }
	 * for a map with an outline, else null; toXY(lat, lon): the plane a map
	 * with no outline lays fixes on. On an outline every fix gets a fraction
	 * (a GPS fix that of the outline point nearest it, however far off), so
	 * every car is drawn on the outline.
	 */
	function fixFrom(spec, track, toXY) {
		var f = { pit: !!spec.pit, stale: !!spec.stale, moving: spec.moving };
		var mps = spec.speedMps > 0 ? spec.speedMps : spec.speedMph > 0 ? spec.speedMph * 0.44704 : 0;
		if (track && mps > 0) { f.speed = mps / track.length; }
		if (spec.paceLapsPerS > 0) { f.pace = spec.paceLapsPerS; }
		if (f.moving === undefined && typeof spec.speedMph === 'number') { f.moving = spec.speedMph > 2; }
		if (typeof spec.lat === 'number') {
			f.sig = spec.lat + ',' + spec.lon;
			f.xy = track ? track.toXY(spec.lat, spec.lon) : toXY ? toXY(spec.lat, spec.lon) : null;
			if (track) {
				var p = track.project(f.xy[0], f.xy[1]);
				f.frac = p.frac;
				f.lat = p.side * p.offset;   // metres left of the outline
			}
		} else if (typeof spec.frac === 'number') {
			f.frac = spec.frac;
			if (track) { f.xy = track.pointAt(spec.frac); }
		}
		return f;
	}

	/**
	 * A new fix for a car, at nowMs. fix: {
	 *   frac: the fix's fraction of the lap (null with no outline: the dot just eases to xy),
	 *   xy: [x, y] metres on the track's plane (where the dot goes on a map with no outline),
	 *   pit: in the pit lane (no run-on),
	 *   sig: identifies a GPS fix (e.g. 'lat,lon'): the same sig again is the same fix, not a new one. Omit for estimates, every one new,
	 *   speed: laps per second the fix reports, or null; pace: laps per second the car's pace gives, or null,
	 *   moving: false when it reports itself stopped (a still car is not stale), stale: the source marks it stale
	 * } (fixFrom builds one). track: { pointAt(frac) → [x, y] } (null with no outline).
	 */
	function observe(car, fix, nowMs, track) {
		var same = fix.sig !== undefined && fix.sig !== null && fix.sig === car.sig;
		car.moving = fix.moving !== false;
		car.stale = !!fix.stale;
		if (same) { if (fix.xy) { car.fixXY = fix.xy; } return car; }
		var onTrack = !!track && typeof fix.frac === 'number' && isFinite(fix.frac);
		var est = fix.sig === undefined || fix.sig === null;
		var switched = est !== car.est;
		car.est = est;
		car.pit = !!fix.pit;
		car.sig = est ? null : fix.sig;
		car.changeMs = nowMs;
		if (fix.xy) { car.fixXY = fix.xy; }
		if (!onTrack) {
			car.mode = 'free';
			car.v = 0;
			if (!car.xy) { car.xy = fix.xy ? fix.xy.slice() : null; }
			return car;
		}
		var f = fix.frac;
		// Where across the road the fix is, against the racing line there (track.lineOffset): drawn at the fix, fading back onto the line.
		car.fixLat = typeof fix.lat === 'number' ? fix.lat : null;
		car.resid = car.fixLat !== null && track.lineOffset ? car.fixLat - track.lineOffset(f) : 0;
		car.residMs = nowMs;
		if (car.mode !== 'track') {
			car.d = car.anchor = f;
			car.v = car.pit ? 0 : fix.speed > 0 ? fix.speed : fix.pace > 0 ? fix.pace : 0;
			car.haveV = false;
			car.mode = 'track';
			car.anchorMs = nowMs;
			return car;
		}
		var fu = car.anchor + wrapDelta(car.anchor, f);
		var dt = (nowMs - car.anchorMs) / 1000, step = fu - car.anchor;
		// The step from an estimate to a GPS fix (or back) is the two sources disagreeing, not the car's speed.
		var measured = !switched && dt >= MIN_SPEED_DT_S && dt <= MAX_SPEED_DT_S && step >= 0 && step < 0.5 ? step / dt : null;
		if (car.pit) {
			car.v = 0;
			car.haveV = false;
		} else if (measured !== null) {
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
	 * The car's drawn offset across the road (metres left of the outline): the
	 * racing line, plus the last fix's own offset from it fading over
	 * LAT_FADE_MS (a pit-lane car: its fix's side of the road), eased by k so
	 * the dot never steps sideways.
	 */
	function lateral(car, nowMs, track, k) {
		var want = car.pit ? (car.fixLat !== null ? car.fixLat : 0)
			: track.lineOffset(car.d) + car.resid * Math.exp(-Math.max(0, nowMs - car.residMs) / LAT_FADE_MS);
		car.lat = car.lat === null ? want : car.lat + (want - car.lat) * k;
		return car.lat;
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
			car.xy = track.at ? track.at(car.d, lateral(car, nowMs, track, snap ? 1 : k)) : track.pointAt(car.d);
		} else if (car.fixXY) {
			if (!car.xy || snap) { car.xy = car.fixXY.slice(); }
			else { car.xy = [car.xy[0] + (car.fixXY[0] - car.xy[0]) * k, car.xy[1] + (car.fixXY[1] - car.xy[1]) * k]; }
		}
		return { xy: car.xy, stale: stale };
	}

	return {
		EXTRAP_MAX_MS: EXTRAP_MAX_MS, STALE_MS: STALE_MS, TAU_MS: TAU_MS, SNAP_FRAC: SNAP_FRAC,
		wrapDelta: wrapDelta, newCar: newCar, fixFrom: fixFrom, observe: observe, advance: advance, target: target
	};
}));
