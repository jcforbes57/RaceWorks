/*
 * map-anim-core.js — the sums behind the maps' moving cars (no page, no
 * clock of its own), tested in tests/map-anim.test.js. Used by map-anim.js.
 *
 * A car is placed on the outline by a lap fraction, and moves between fixes
 * ALONG the outline, never across the infield. Each car keeps a continuous
 * ("unwrapped") fraction, so 0.99 → 0.01 is forward across the line.
 *
 * observe() takes a new fix, timed by when it was taken (fixMs, e.g. our
 * logger's sample time) or else by when it arrived. The car's speed, in laps
 * per second, is measured between its fixes and smoothed (SPEED_BLEND);
 * before there are two, it is the speed the fix reports, else the pace the
 * caller gives (the car's green lap). The target is where the car is meant
 * to be now: fix + speed × age, the age capped at EXTRAP_MAX_MS so a car
 * whose fixes stop does not run on forever.
 *
 * Time along the lap runs through the track's speed profile (track.phase:
 * TrackMapCore.motion, from our logged laps or the outline's corners): a
 * car's position is a phase that a car on a steady pace gains evenly, so a
 * dot run on between fixes brakes into each corner and accelerates out of
 * it, and every car's pace (its phase per second, measured from its own
 * fixes) scales the same profile. Without a profile, phase is the fraction.
 *
 * advance() moves the dot like a phase-locked follower: it runs at the
 * car's speed plus the gap to the target over CONVERGE_S, so a new fix bends
 * its speed and it closes the gap over a few seconds, never jumping or
 * surging. Its speed changes smoothly (SPEED_TAU_MS) and stays between
 * MIN_RATE and MAX_RATE of the car's: a moving dot never stalls and never
 * moves backwards, and a dot ahead of its fix slows until the fix catches
 * up. A car whose fixes say it has stopped (under STILL_MPS) is the
 * exception: its dot eases back onto it. The first frame after the map is
 * seen again (a hidden tab, a reopened window) is drawn at the target.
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

	/** A fix is run on from by at most this much age (Red Mist sends every 2 s, every 5 s in a replay; our logger's fix arrives up to 4 s old). */
	var EXTRAP_MAX_MS = 8000;
	/** A car whose fix hasn't changed for this long while moving is stale. */
	var STALE_MS = 10000;
	/** The easing time constant of the dot's place across the road: 95% of a correction is made in 3 × this. */
	var TAU_MS = 250;
	/** The dot closes the gap to its target at gap / CONVERGE_S on top of the car's speed: 63% of a correction is made in CONVERGE_S, 86% in twice it. */
	var CONVERGE_S = 2;
	/** A dot whose target is still (a pit-lane car, a fix that has stopped) closes on it faster, in about this. */
	var STILL_CONVERGE_S = 0.8;
	/** A car whose fixes move it slower than this (m/s) has stopped: its speed is 0 and its dot comes back to it. */
	var STILL_MPS = 2.5;
	/** The dot's speed eases to the speed it wants with this time constant, so a new fix never steps its speed. */
	var SPEED_TAU_MS = 500;
	/** While the car runs on, the dot runs at no less than MIN_RATE and no more than MAX_RATE of the car's speed. */
	var MIN_RATE = 0.4;
	var MAX_RATE = 1.8;
	/** A correction larger than this share of the lap is a jump (new session, GPS fault): snap. */
	var SNAP_FRAC = 0.2;
	/** Two fixes closer than this in time say nothing of speed (the same moment), further than this say too little. */
	var MIN_SPEED_DT_S = 0.3;
	var MAX_SPEED_DT_S = 6;
	/** How long a fix's own place across the road (its offset from the racing line) takes to fade back onto the racing line. */
	var LAT_FADE_MS = 1200;
	/** A step of the clock over this is a pause (hidden tab): the car doesn't lurch through it. */
	var MAX_STEP_MS = 250;
	/** How much of a newly measured speed replaces the last (the rest smooths out GPS and arrival-time jitter). */
	var SPEED_BLEND = 0.5;

	/** The signed shortest way from fraction a to fraction b, in (−0.5, 0.5]. */
	function wrapDelta(a, b) {
		var d = (b - a) % 1;
		if (d > 0.5) { d -= 1; } else if (d <= -0.5) { d += 1; }
		return d;
	}

	function newCar() {
		return { mode: null, d: 0, anchor: 0, anchorMs: 0, v: 0, u: null, p: 0, anchorF: 0, xy: null, fixXY: null, sig: null, est: false, pit: false, lat: null, resid: 0, fixLat: null, changeMs: 0, moving: true, stale: false, lastMs: null };
	}

	/**
	 * A page's car spec as observe() takes it. spec: { lat, lon } (GPS) or
	 * { frac } (an estimate), pit, stale, moving, speedMps (m/s), speedMph,
	 * paceLapsPerS, fixMs (when the fix was taken, on the caller's clock). track: { pointAt(frac), project(x, y) → { frac }, toXY(lat, lon), length,
	 * and phase/frac/rate from TrackMapCore.motion }
	 * for a map with an outline, else null; toXY(lat, lon): the plane a map
	 * with no outline lays fixes on. On an outline every fix gets a fraction
	 * (a GPS fix that of the outline point nearest it, however far off), so
	 * every car is drawn on the outline.
	 */
	function fixFrom(spec, track, toXY) {
		var f = { pit: !!spec.pit, stale: !!spec.stale, moving: spec.moving };
		if (typeof spec.fixMs === 'number' && isFinite(spec.fixMs)) { f.fixMs = spec.fixMs; }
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
	 *   moving: false when it reports itself stopped (a still car is not stale), stale: the source marks it stale,
	 *   fixMs: when the fix was taken, on nowMs's clock (omit: when it arrived, nowMs)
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
		var fixMs = typeof fix.fixMs === 'number' ? Math.min(fix.fixMs, nowMs) : nowMs;
		// Where across the road the fix is, against the racing line there (track.lineOffset): drawn at the fix, fading back onto the line.
		car.fixLat = typeof fix.lat === 'number' ? fix.lat : null;
		car.resid = car.fixLat !== null && track.lineOffset ? car.fixLat - track.lineOffset(f) : 0;
		car.residMs = nowMs;
		// A reported speed (laps per second here) as a rate of phase: what pace it means at this point of the lap.
		var seed = car.pit ? 0 : fix.speed > 0 ? fix.speed * rateAt(track, f) : fix.pace > 0 ? fix.pace : 0;
		if (car.mode !== 'track') {
			car.anchorF = f;
			car.anchor = phaseOf(track, f);
			car.v = seed;
			car.haveV = false;
			car.mode = 'track';
			car.anchorMs = fixMs;
			car.p = targetPhase(car, nowMs);
			car.d = fracOf(track, car.p);
			car.u = null;
			return car;
		}
		var dt = (fixMs - car.anchorMs) / 1000;
		// After a long gap (the map closed, no fixes) the car may have run most of a lap: the fix is read against
		// where it would have run on to, not against the old fix, or a lap less a little would read as a step back.
		var ref = dt > MAX_SPEED_DT_S && car.v > 0 ? fracOf(track, car.anchor + car.v * dt) : car.anchorF;
		var fuF = ref + wrapDelta(ref, f), fu = phaseOf(track, fuF), step = fu - car.anchor;
		// The step from an estimate to a GPS fix (or back) is the two sources disagreeing, not the car's speed;
		// a jump (a placeholder fix, a GPS fault) says nothing of it either, and the speed is learnt afresh.
		var jump = Math.abs(fuF - ref) > SNAP_FRAC;
		var timed = !switched && !jump && dt >= MIN_SPEED_DT_S && dt <= MAX_SPEED_DT_S;
		var measured = timed && step >= 0 ? step / dt : null;
		var still = timed && !!track.length && Math.abs(fuF - car.anchorF) * track.length < STILL_MPS * dt;
		if (jump) {
			car.v = seed;
			car.haveV = false;
		} else if (car.pit) {
			car.v = 0;
			car.haveV = false;
		} else if (still) {
			// Stopped (GPS jitter either way): blending would leave it creeping on.
			car.v = 0;
			car.haveV = true;
		} else if (measured !== null) {
			// Pulling away from a stop: the first moving speed is taken whole, not blended with the stop's 0.
			car.v = car.haveV && car.v > 0 ? car.v * (1 - SPEED_BLEND) + measured * SPEED_BLEND : measured;
			car.haveV = true;
		} else if (!car.haveV && fix.speed > 0) {
			car.v = seed;
		} else if (fix.pace > 0 && !(car.v > 0)) {
			car.v = fix.pace;
		}
		car.anchorF = fuF;
		car.anchor = fu;
		car.anchorMs = fixMs;
		return car;
	}

	/** The phase of an unwrapped fraction on the track's speed profile (track.phase; without one, the fraction itself). */
	function phaseOf(track, f) { return track && track.phase ? track.phase(f) : f; }
	function fracOf(track, p) { return track && track.frac ? track.frac(p) : p; }
	function rateAt(track, f) { return track && track.rate ? track.rate(f) : 1; }

	/** The phase the car is meant to be at at nowMs: the anchor run on by its pace, the age capped. */
	function targetPhase(car, nowMs) {
		var age = Math.min(Math.max(0, nowMs - car.anchorMs), EXTRAP_MAX_MS);
		return car.anchor + (car.stale || isStale(car, nowMs) ? 0 : car.v * age / 1000);
	}

	/** Where (unwrapped fraction) the car is meant to be at nowMs. */
	function target(car, nowMs, track) { return fracOf(track, targetPhase(car, nowMs)); }

	/**
	 * The track's speed profile changed (logged laps replaced the outline's
	 * own): the car's phases are re-read from its fractions, so it stays where
	 * it is drawn and keeps its pace.
	 */
	function rephase(car, track) {
		if (car.mode !== 'track') { return car; }
		car.anchor = phaseOf(track, car.anchorF);
		car.p = phaseOf(track, car.d);
		return car;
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
	 * The phase-locked follower: the dot's step this frame (laps, never
	 * negative), given the gap to its target, the target's speed vt and the
	 * frame's dt ms. The dot wants vt + gap / CONVERGE_S, kept within
	 * MIN_RATE..MAX_RATE of vt, and its speed u eases there over
	 * SPEED_TAU_MS. A still target (vt 0) is closed on over STILL_CONVERGE_S
	 * and never passed.
	 */
	function follow(car, gap, vt, dt) {
		var want = vt + gap / (vt > 0 ? CONVERGE_S : STILL_CONVERGE_S);
		var lo = vt * MIN_RATE, hi = vt > 0 ? vt * MAX_RATE : Infinity;
		want = Math.max(0, Math.min(Math.max(want, lo), hi));
		car.u = car.u === null ? want : car.u + (want - car.u) * (1 - Math.exp(-dt / SPEED_TAU_MS));
		var step = car.u * dt / 1000;
		return vt > 0 ? step : Math.min(step, Math.max(0, gap));
	}

	/**
	 * Move the car's displayed position on to nowMs. opts.snap: no
	 * animation (reduced motion): the dot is at the fix. Returns
	 * { xy: [x, y] or null, stale }. The car's xy is also kept on it.
	 */
	function advance(car, nowMs, track, opts) {
		var snap = !!(opts && opts.snap);
		// The first frame after a resync (the map seen again after a hidden tab or a closed window) goes straight to the target.
		var resync = car.lastMs === null;
		var dt = resync ? 0 : Math.min(Math.max(0, nowMs - car.lastMs), MAX_STEP_MS);
		car.lastMs = nowMs;
		var k = snap ? 1 : 1 - Math.exp(-dt / TAU_MS);
		var stale = car.stale || isStale(car, nowMs);
		if (car.mode === 'track' && track) {
			// Followed in phase, so at a steady pace the dot brakes into corners and accelerates out (track.phase).
			var tgt = snap ? car.anchor : targetPhase(car, nowMs);
			var running = !stale && nowMs - car.anchorMs < EXTRAP_MAX_MS;
			var vt = running ? car.v : 0;   // how fast the target moves now
			if (resync || Math.abs(tgt - car.p) > SNAP_FRAC) {
				car.p = tgt;
				car.u = vt;
			} else if (snap) {
				if (tgt > car.p) { car.p = tgt; }
				car.u = 0;
			} else if (car.v === 0 && car.haveV && !stale && tgt < car.p) {
				// A car measured as stopped behind its dot: the dot comes back to it (a stale or capped car holds instead).
				car.p += (tgt - car.p) * (1 - Math.exp(-dt / (STILL_CONVERGE_S * 1000)));
				car.u = 0;
			} else {
				car.p += follow(car, tgt - car.p, vt, dt);
			}
			car.d = fracOf(track, car.p);
			car.xy = track.at ? track.at(car.d, lateral(car, nowMs, track, snap ? 1 : k)) : track.pointAt(car.d);
		} else if (car.fixXY) {
			if (!car.xy || snap) { car.xy = car.fixXY.slice(); }
			else { car.xy = [car.xy[0] + (car.fixXY[0] - car.xy[0]) * k, car.xy[1] + (car.fixXY[1] - car.xy[1]) * k]; }
		}
		return { xy: car.xy, stale: stale };
	}

	return {
		EXTRAP_MAX_MS: EXTRAP_MAX_MS, STALE_MS: STALE_MS, TAU_MS: TAU_MS, SNAP_FRAC: SNAP_FRAC, CONVERGE_S: CONVERGE_S, MIN_RATE: MIN_RATE, MAX_RATE: MAX_RATE,
		wrapDelta: wrapDelta, newCar: newCar, fixFrom: fixFrom, observe: observe, advance: advance, target: target, rephase: rephase
	};
}));
