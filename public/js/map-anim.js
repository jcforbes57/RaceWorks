/*
 * map-anim.js — moves the cars on a map smoothly between their fixes: one
 * animation for the run sheet's Track map, the control screen's Field map and
 * the Pit ghost window's map. The sums are in map-anim-core.js; this is the
 * page half: one requestAnimationFrame loop that sets the transform of the
 * car marks the map has already drawn, so a frame touches 80 transforms and
 * nothing else (the outline is not redrawn).
 *
 *   var anim = MapAnim.create();
 *   anim.setTrack(track);                       // TrackMapCore.build, or null for no outline
 *   anim.setPlane(plane);                       // with no outline: the plane the fixes are laid on
 *   anim.setProfile(speeds);                    // our logged speeds round the lap (else the outline's corners set the pace)
 *   // on each (re)draw of the map:
 *   var xy = anim.place(key, { lat, lon, pit, stale, speedMps, paceLapsPerS, moving, fixMs });
 *   var g = TrackMapDraw.drawCar(layer, { xy: xy, ... }, r);
 *   anim.bind(key, g);                          // this redraw's mark for the car
 *   anim.sweep();                               // forget cars not placed since the last sweep
 *   anim.follow(name, function () { ... });     // extras that follow the cars (an arc), each frame
 *   anim.frac(key)                              // the fraction of the lap a car is drawn at now
 *   anim.xy(key)                                // where the car is drawn now
 *
 * An estimated car (placed from its line crossings, no GPS) is placed with
 * { frac } instead of lat/lon. On a map with an outline every car, pit lane
 * included, is drawn on the outline (map-anim-core.js fixFrom). The loop runs only while a bound mark is on
 * screen and the page is visible; with prefers-reduced-motion the marks sit
 * at their fixes.
 */
(function () {
	'use strict';
	if (window.MapAnim) { return; }
	var C = window.MapAnimCore, T = window.TrackMapCore;
	if (!C || !T) { return; }
	var instances = [];
	var VISIBLE_CHECK_MS = 500;
	var reduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
	var raf = 0;

	function now() { return window.performance && performance.now ? performance.now() : Date.now(); }

	function create() {
		var inst = {
			track: null, plane: null, wrap: null, cars: {}, marks: {}, seen: {}, followers: {}, visible: true, checkedAt: -1e9, resync: true,
			speeds: null,
			setTrack: function (track) {
				if (track === inst.track) { return; }
				inst.track = track;
				var mo = track ? T.motion(inst.speeds || T.cornerSpeeds(track)) : null;
				inst.wrap = track ? {
					phase: mo && mo.phase, frac: mo && mo.frac, rate: mo && mo.rate,
					length: track.length,
					pointAt: function (f) { return T.pointAt(track, f); },
					at: function (f, lat) { return T.lineAt(track, f, lat); },
					lineOffset: function (f) { return T.lineOffset(track, f); },
					project: function (x, y) { return T.project(track, x, y); },
					toXY: function (lat, lon) { return T.toXY(track, lat, lon); }
				} : null;
				inst.cars = {};   // fractions are meaningless on another outline
			},
			/**
			 * Our car's logged speeds round the lap (equally spaced by fraction, from map.json's speed_profile) to run
			 * every car's dot on in place of the outline's own corner model; null goes back to the corner model.
			 */
			setProfile: function (speeds) {
				var use = speeds && T.motion(speeds) ? speeds : null;
				if ((use ? use.join(',') : '') === (inst.speeds ? inst.speeds.join(',') : '')) { return; }
				inst.speeds = use;
				if (!inst.wrap) { return; }
				var mo = T.motion(use || T.cornerSpeeds(inst.track));
				if (!mo) { return; }
				inst.wrap.phase = mo.phase; inst.wrap.frac = mo.frac; inst.wrap.rate = mo.rate;
				Object.keys(inst.cars).forEach(function (k) { C.rephase(inst.cars[k], inst.wrap); });
			},
			/** The flat plane to place fixes on when there is no outline (TrackMapCore.build's lat0, lon0, k). */
			setPlane: function (plane) { inst.plane = plane; },
			/**
			 * Take a car's fix; returns where to draw its mark now. spec: { lat, lon } or { frac } (an estimate),
			 * pit, stale, moving, speedMps (m/s), speedMph, paceLapsPerS, fixMs (when the fix was taken, on Date.now()'s clock;
			 * omit: when it is placed).
			 */
			place: function (key, spec) {
				var car = inst.cars[key] || (inst.cars[key] = C.newCar());
				inst.seen[key] = true;
				var plane = inst.plane;
				var f = C.fixFrom(spec, inst.wrap, plane ? function (lat, lon) { return T.toXY(plane, lat, lon); } : null);
				if (typeof f.fixMs === 'number') { f.fixMs += now() - Date.now(); }   // onto the animation's clock
				C.observe(car, f, now(), inst.wrap);
				if (!car.xy || reduced && reduced.matches) { C.advance(car, now(), inst.wrap, { snap: true }); }
				return car.xy || f.xy;
			},
			bind: function (key, g) { inst.marks[key] = g; },
			xy: function (key) { var c = inst.cars[key]; return c ? c.xy : null; },
			sweep: function () {
				Object.keys(inst.cars).forEach(function (k) {
					if (!inst.seen[k]) { delete inst.cars[k]; delete inst.marks[k]; }
				});
				inst.seen = {};
			},
			/** Something drawn off the cars that must move with them (a pit-ghost arc): fn(t) each frame, replacing the one of that name; null removes it. */
			follow: function (name, fn) { if (fn) { inst.followers[name] = fn; } else { delete inst.followers[name]; } },
			/** The fraction of the lap (0 to 1) the car is drawn at now, or null when it is not on the outline. */
			frac: function (key) { var c = inst.cars[key]; return c && c.mode === 'track' ? c.d - Math.floor(c.d) : null; },
			frame: frame
		};
		instances.push(inst);
		start();
		return inst;
	}

	function checkVisible(inst, t) {
		if (t - inst.checkedAt < VISIBLE_CHECK_MS) { return inst.visible; }
		inst.checkedAt = t;
		var any = false;
		for (var k in inst.marks) {
			var g = inst.marks[k], svg = g && g.ownerSVGElement;
			if (g && g.isConnected && svg && svg.getClientRects().length) { any = true; break; }
		}
		if (any && !inst.visible) { inst.resync = true; }
		inst.visible = any;
		return any;
	}

	function frame(t) {
		var inst = this;
		if (!checkVisible(inst, t)) { return; }
		var snap = !!(reduced && reduced.matches);
		var wrap = inst.wrap;
		for (var k in inst.cars) {
			var car = inst.cars[k];
			if (inst.resync) { car.lastMs = null; }
			var r = C.advance(car, t, wrap, { snap: snap });
			var g = inst.marks[k];
			if (!g || !r.xy) { continue; }
			var tr = 'translate(' + r.xy[0].toFixed(1) + ' ' + (-r.xy[1]).toFixed(1) + ')';
			if (g.__tr !== tr) { g.__tr = tr; g.setAttribute('transform', tr); }
			var op = r.stale ? '0.4' : '';
			if (g.__op !== op) { g.__op = op; g.style.opacity = op; }
		}
		inst.resync = false;
		for (var n in inst.followers) { inst.followers[n](t); }
	}

	function loop(t) {
		raf = 0;
		if (document.hidden) { return; }
		for (var i = 0; i < instances.length; i++) { instances[i].frame(t); }
		start();
	}
	function start() { if (!raf && !document.hidden) { raf = requestAnimationFrame(loop); } }
	document.addEventListener('visibilitychange', function () {
		if (document.hidden) { return; }
		instances.forEach(function (i) { i.resync = true; });
		start();
	});

	window.MapAnim = { create: create };
}());
