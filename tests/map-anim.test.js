// Tests for public/js/map-anim-core.js (cars moving smoothly along the outline). Run: node tests/map-anim.test.js
const assert = require('assert');
const T = require('../public/js/track-map-core.js');
const A = require('../public/js/map-anim-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' expected ' + b + ' ±' + tol + ', got ' + a); }

// 1000 m × 500 m rectangle: 3000 m round, east first, as in track-map.test.js.
const deg = 1 / 111320;
const built = T.build([[0, 0], [0, 1000 * deg], [500 * deg, 1000 * deg], [500 * deg, 0]]);
/** The outline as map-anim.js hands it to the core. */
function geo(b) {
	return { length: b.length, pointAt: (f) => T.pointAt(b, f), project: (x, y) => T.project(b, x, y), toXY: (la, lo) => T.toXY(b, la, lo),
		at: (f, lat) => T.lineAt(b, f, lat), lineOffset: (f) => T.lineOffset(b, f) };
}
const track = geo(built);
/** A GPS fix at [x, y] metres on the rectangle (on the equator: x east = lon, y north = lat). */
function gps(x, y, extra) { return Object.assign({ lat: y * deg, lon: x * deg }, extra || {}); }
/** Distance from [x, y] to the drawn outline, metres. */
function offOutline(b, xy) { return T.project(b, xy[0], xy[1]).offset; }
/** Asserts [x, y] is on the drawn road: no further from the outline than the racing line may go (inside the road's half-width). */
function onRoad(b, xy, msg) {
	const max = T.racingLine(b).max;
	assert.ok(max < T.roadHalf(b), 'the racing line stays inside the road');
	assert.ok(offOutline(b, xy) <= max + 1e-6, (msg || '') + ' off the road at ' + xy + ': ' + offOutline(b, xy).toFixed(2) + ' m > ' + max.toFixed(2));
}
/** Place a page spec the way map-anim.js does. */
function place(car, spec, t, tr) { A.observe(car, A.fixFrom(spec, tr || track, null), t, tr || track); }
const FRAME = 16;

/** Run the clock from a to b ms in frames; returns the fraction at each frame. */
function run(car, from, to, opts) {
	const out = [];
	for (let t = from; t <= to; t += FRAME) { A.advance(car, t, track, opts); out.push(car.d); }
	return out;
}
/** A car fixed at frac f at time t. */
function fix(car, f, t, extra) {
	return A.observe(car, Object.assign({ frac: f, sig: 's' + t }, extra || {}), t, track);
}
function monotone(xs) { for (let i = 1; i < xs.length; i++) { assert.ok(xs[i] >= xs[i - 1] - 1e-12, 'went backwards at ' + i + ': ' + xs[i - 1] + ' → ' + xs[i]); } }

test('wrapDelta: the shortest signed way, across the line either way', () => {
	near(A.wrapDelta(0.99, 0.01), 0.02, 1e-9);
	near(A.wrapDelta(0.01, 0.99), -0.02, 1e-9);
	near(A.wrapDelta(0.2, 0.5), 0.3, 1e-9);
});

test('a car keeps moving between fixes at the speed of its last two', () => {
	const c = A.newCar();
	fix(c, 0.10, 0); A.advance(c, 0, track);
	fix(c, 0.12, 2000);                       // 0.01 laps/s
	run(c, 2000, 2000 + 7000);
	near(c.d, 0.12 + 0.07, 0.001, 'locked on fix + speed × age:');
	const at = c.d;
	run(c, 9000, 10000);
	near(c.d - at, 0.01, 0.0005, 'at the speed of the last two:');
});

test('speed comes from the fix, then the pace, when there is no pair to measure', () => {
	const a = A.newCar(); fix(a, 0.5, 0, { speed: 0.02 }); run(a, 0, 1000);
	near(a.d, 0.52, 0.004, 'reported speed');
	const b = A.newCar(); fix(b, 0.5, 0, { pace: 0.01 }); run(b, 0, 1000);
	near(b.d, 0.51, 0.004, 'pace');
	const s = A.newCar(); fix(s, 0.5, 0); run(s, 0, 1000);
	assert.strictEqual(s.d, 0.5, 'no speed at all: it waits');
});

test('extrapolation is capped: a car whose fixes stop holds where the cap put it', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { pace: 0.01 }); run(c, 0, 20000, { });
	near(c.d, 0.10 + 0.01 * A.EXTRAP_MAX_MS / 1000, 0.003);
});

test('a fix ahead bends the speed: the gap closes in about 3 s, no surge, no step in speed, barely an overshoot', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { pace: 0.01 }); run(c, 0, 2000);    // dot at ~0.12, running at 0.01 laps/s
	fix(c, 0.13, 2000);                                   // 30 m ahead of it: 0.015 laps/s measured
	const path = run(c, 2000, 8000);
	const sp = path.slice(1).map((d, i) => (d - path[i]) / FRAME * 1000);
	near(c.d, A.target(c, 8000), 0.0003, 'locked on after 6 s:');
	let over = 0;
	for (let i = 0, t = 2000; i < path.length; i++, t += FRAME) { over = Math.max(over, path[i] - A.target(c, t)); }
	assert.ok(over < 0.001, 'overshoot under 3 m: ' + (over * 3000).toFixed(1) + ' m');
	assert.ok(Math.max.apply(null, sp) <= c.v * A.MAX_RATE + 1e-9, 'no faster than ' + A.MAX_RATE + ' × the car');
	for (let i = 1; i < sp.length; i++) { assert.ok(Math.abs(sp[i] - sp[i - 1]) < 0.0005, 'speed changes smoothly at ' + i + ': ' + sp[i - 1] + ' → ' + sp[i]); }
});

test('a fix behind the dot eases: the dot slows, never reverses', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { pace: 0.01 }); run(c, 0, 2000);   // dot at ~0.12
	const before = c.d;
	fix(c, 0.105, 2000);                                  // the fix says it is well behind
	const path = run(c, 2000, 4000);
	monotone([before].concat(path));
	assert.ok(path[path.length - 1] >= before);
});

test('lap wrap: 0.99 to 0.01 goes forward across the line, smoothly', () => {
	const c = A.newCar();
	fix(c, 0.98, 0); A.advance(c, 0, track);
	fix(c, 0.99, 1000);
	const path = run(c, 1000, 3000);
	monotone(path);
	assert.ok(c.d > 1.0, 'crossed: ' + c.d);
	for (let i = 1; i < path.length; i++) { assert.ok(path[i] - path[i - 1] < 0.002, 'no jump'); }
	// The drawn point is just past the line, on the first side.
	const xy = A.advance(c, 3016, track).xy;
	assert.ok(xy[1] < 5 && xy[0] > 0, 'on the first side: ' + xy);
	// A fix after the line lands where the dot already is.
	fix(c, 0.03, 3000);
	run(c, 3016, 5000);
	assert.ok(c.d > 1.03 - 0.01 && c.d < 1.1);
});

test('the dot stays on the road between two distant fixes (it never cuts the infield)', () => {
	const c = A.newCar();
	fix(c, 0.10, 0); A.advance(c, 0, track);
	fix(c, 0.45, 2000);   // far round the corner
	for (let t = 2000; t < 4000; t += FRAME) {
		const xy = A.advance(c, t, track).xy;
		onRoad(built, xy);
	}
});

test('a jump of a fifth of a lap or more snaps (a new session, a GPS fault)', () => {
	const c = A.newCar();
	fix(c, 0.10, 0); A.advance(c, 0, track);
	fix(c, 0.60, 2000); A.advance(c, 2016, track);
	near(c.d, A.target(c, 2016), 0.01);
});

test('the pit lane: the dot goes along the road to beside its fix, on the pit lane\'s side, and does not run on', () => {
	const c = A.newCar();
	place(c, gps(400, 0, { speedMph: 100 }), 0); run(c, 0, 1000);
	place(c, gps(450, -30, { pit: true }), 1000);           // the pit lane, 30 m south of the straight
	for (let t = 1000; t < 4000; t += FRAME) { onRoad(built, A.advance(c, t, track).xy); }
	// Beside its fix: on the pit lane's side of the road, at its edge.
	near(c.xy[0], 450, 0.5); near(c.xy[1], -T.racingLine(built).max, 0.05);
	const at = c.xy.slice();
	run(c, 4000, 8000);
	assert.deepStrictEqual(c.xy.map((v) => Math.round(v)), at.map((v) => Math.round(v)), 'still: no run-on');
});

test('leaving the pit lane: on along the outline from where the dot was, no jump', () => {
	const c = A.newCar();
	place(c, gps(450, -30, { pit: true, speedMph: 40 }), 0); run(c, 0, 1000);
	place(c, gps(480, -20, { speedMph: 60 }), 1000);
	let prev = c.xy.slice();
	for (let t = 1000; t < 3000; t += FRAME) {
		const xy = A.advance(c, t, track).xy;
		onRoad(built, xy);
		assert.ok(Math.hypot(xy[0] - prev[0], xy[1] - prev[1]) < 5, 'no jump: ' + prev + ' → ' + xy);
		prev = xy.slice();
	}
	assert.ok(c.xy[0] > 480, 'ran on out of the pit lane: ' + c.xy);
});

test('a GPS fix far off the outline (a run-off, a GPS fault) is drawn on the road nearest it', () => {
	const c = A.newCar();
	place(c, gps(500, -200), 0);                            // 200 m south of the straight
	assert.strictEqual(c.mode, 'track');
	const xy = A.advance(c, 0, track).xy;
	near(xy[0], 500, 0.01); near(xy[1], -T.racingLine(built).max, 0.01, 'at the road\'s edge nearest the fix:');
	// Moving on through more far-off fixes: on the outline every frame.
	place(c, gps(560, -150, { speedMph: 100 }), 1000);
	place(c, gps(1150, 100, { speedMph: 100 }), 2000);      // 150 m east of the far corner
	for (let t = 0; t < 5000; t += FRAME) { onRoad(built, A.advance(c, t, track).xy, 't=' + t); }
});

test('estimate ↔ GPS: the switch eases along the outline, and the disagreement is not read as speed', () => {
	const c = A.newCar();
	for (let t = 0; t <= 2000; t += 500) { place(c, { frac: 0.10 + 0.01 * t / 1000 }, t); A.advance(c, t, track); }
	const v = c.v;
	place(c, gps(400, 0), 2500);                            // GPS: 0.1333, ahead of the estimate's 0.125
	assert.ok(Math.abs(c.v - v) < 1e-9, 'speed kept: ' + v + ' → ' + c.v);
	const path = run(c, 2500, 6000);
	monotone(path);
	near(c.d, A.target(c, 6000), 0.003, 'all but caught up');
	// Back to an estimate behind the dot: it holds, on the outline, never back across the infield.
	const before = c.d;
	place(c, { frac: 0.14 }, 6000);
	const back = run(c, 6000, 8000);
	monotone([before].concat(back));
	onRoad(built, c.xy);
});

test('estimate → GPS over the line: forward across it along the outline', () => {
	const c = A.newCar();
	place(c, { frac: 0.985, paceLapsPerS: 0.01 }, 0); A.advance(c, 0, track);
	place(c, gps(15, 0), 1000);                             // 0.005: just past the line, on the GPS
	const path = run(c, 1000, 2500);
	monotone(path);
	assert.ok(c.d > 1.0 && c.d < 1.03, 'crossed forward: ' + c.d);
	for (let t = 2500; t < 3500; t += FRAME) { onRoad(built, A.advance(c, t, track).xy); }
});

test('a coarse outline at a hairpin: the dot runs round the drawn corner on the road, never across the infield', () => {
	// A 1 km straight, a 40 m hairpin drawn as two points, and back: 4 points in all.
	const hp = T.build([[0, 0], [0, 1000 * deg], [40 * deg, 1000 * deg], [40 * deg, 0]]);
	const tr = geo(hp);
	const c = A.newCar();
	place(c, { frac: 0.47, paceLapsPerS: 0.02 }, 0, tr); A.advance(c, 0, tr);
	place(c, { frac: 0.52 }, 2000, tr);                      // the far side of the hairpin
	for (let t = 0; t < 5000; t += FRAME) {
		const xy = A.advance(c, t, tr).xy;
		onRoad(hp, xy);
	}
	assert.ok(c.xy[1] > 30, 'round the hairpin onto the far side: ' + c.xy);
});

test('no outline: dots ease straight to their fixes', () => {
	const c = A.newCar();
	A.observe(c, { xy: [0, 0], frac: 0.3, sig: 'a' }, 0, null); A.advance(c, 0, null);
	A.observe(c, { xy: [100, 0], frac: 0.4, sig: 'b' }, 2000, null);
	for (let t = 2000; t < 3200; t += FRAME) { A.advance(c, t, null); }
	near(c.xy[0], 100, 1);
});

test('the same fix again is not a new fix: the age is not reset', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { pace: 0.01 });
	A.observe(c, { frac: 0.10, sig: 's0' }, 4000, track);   // same sig
	run(c, 0, 4000);
	near(c.d, 0.14, 0.004, 'ran on from t=0');
});

test('stale: no fix for 10 s while moving stops the run-on and reports stale', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { pace: 0.01 });
	let r;
	for (let t = 0; t <= 9000; t += FRAME) { r = A.advance(c, t, track); }
	assert.strictEqual(r.stale, false);
	run(c, 9000, 10100);
	r = A.advance(c, 10200, track);
	assert.strictEqual(r.stale, true);
	const held = c.d;
	run(c, 10200, 12000);
	assert.strictEqual(c.d, held, 'no longer moving');
});

test('a car that says it is stopped is not stale for want of a new fix', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { moving: false });
	const r = A.advance(c, 60000, track);
	assert.strictEqual(r.stale, false);
});

test('the source marking a car stale is passed on, and a new fix clears it', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { stale: true });
	assert.strictEqual(A.advance(c, 100, track).stale, true);
	fix(c, 0.11, 1000, { stale: false });
	assert.strictEqual(A.advance(c, 1100, track).stale, false);
});

test('estimates (no sig) are each a fix; speed is measured from them', () => {
	const c = A.newCar();
	for (let t = 0; t <= 2000; t += 500) { A.observe(c, { frac: 0.2 + 0.01 * t / 1000 }, t, track); A.advance(c, t, track); }
	near(c.v, 0.01, 0.001);
	assert.strictEqual(A.advance(c, 60000, track).stale, false);
});

test('reduced motion: snaps to the fix, no easing or run-on', () => {
	const c = A.newCar();
	const o = { snap: true };
	fix(c, 0.10, 0, { pace: 0.01 }); A.advance(c, 0, track, o);
	fix(c, 0.12, 2000); A.advance(c, 2016, track, o);
	near(c.d, 0.12, 1e-9);
	run(c, 2016, 4000, o);
	near(c.d, 0.12, 1e-9);
});

test('a long pause (hidden tab) does not make the dot lurch', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { pace: 0.01 }); A.advance(c, 0, track);
	const before = c.d;
	A.advance(c, 60000, track);
	assert.ok(c.d - before < 0.01, 'one step is bounded: ' + (c.d - before));
});

test('between fixes the dot takes the inside of a corner (the racing line), and a fix\'s own place across the road fades onto it', () => {
	// The hairpin's apex (its far end, 0.5 of the lap) turns left: the inside is to the left.
	const hp = T.build([[0, 0], [0, 1000 * deg], [40 * deg, 1000 * deg], [40 * deg, 0]]);
	const tr = geo(hp);
	assert.ok(T.lineOffset(hp, 0.5) > T.racingLine(hp).max * 0.5, 'left of centre at the apex: ' + T.lineOffset(hp, 0.5));
	near(T.lineOffset(hp, 0.2), 0, 0.01, 'the middle of the straight: the centre');
	// A GPS fix at the apex on the outside (right, 5 m): drawn there, then back to the inside.
	const c = A.newCar();
	const p = T.pointAt(hp, 0.49);
	place(c, { lat: p[1] * deg, lon: (p[0] + 5) * deg }, 0, tr);
	A.advance(c, 0, tr);
	assert.ok(c.lat < -4, 'at the fix, outside: ' + c.lat);
	for (let t = 0; t < 6000; t += FRAME) { A.advance(c, t, tr); }
	near(c.lat, T.lineOffset(hp, c.d), 0.2, 'faded onto the racing line');
	onRoad(hp, c.xy);
});

test('the lateral move is eased: no sideways step between frames', () => {
	const c = A.newCar();
	place(c, gps(500, 0, { speedMph: 100 }), 0); A.advance(c, 0, track);
	place(c, gps(560, -6, { speedMph: 100 }), 1000);   // a fix on the right edge
	let prev = A.advance(c, 1000, track).xy.slice();
	for (let t = 1000 + FRAME; t < 3000; t += FRAME) {
		const xy = A.advance(c, t, track).xy;
		assert.ok(Math.abs(xy[1] - prev[1]) < 1, 'sideways step ' + (xy[1] - prev[1]).toFixed(2) + ' at ' + t);
		prev = xy.slice();
	}
});

// ── Rules worked to numbers ─────────────────────────────────────────────────

test('wrapDelta: halfway round is +0.5 either way, never -0.5; a step of 0.3 back stays 0.3 back', () => {
	near(A.wrapDelta(0, 0.5), 0.5, 1e-12);
	near(A.wrapDelta(0.5, 0), 0.5, 1e-12);
	near(A.wrapDelta(0.5, 0.2), -0.3, 1e-12);
	near(A.wrapDelta(0.9, 0.2), 0.3, 1e-12);
});

test('a fix a little behind the last is GPS jitter, not a negative speed: the speed and the dot hold', () => {
	const c = A.newCar();
	fix(c, 0.50, 0, { speed: 0.01 });
	A.advance(c, 0, track);
	fix(c, 0.49, 2000, { speed: 0.01 });
	assert.strictEqual(c.v, 0.01);
	const d = run(c, 2000, 4000);
	assert.ok(d[d.length - 1] >= 0.49 + 0.01 * 1.5, 'it keeps running on at 0.01 laps/s');
});

test('speed measured from fixes: half the new speed is blended in, the first moving speed is taken whole', () => {
	const c = A.newCar();
	fix(c, 0.00, 0);
	fix(c, 0.02, 2000);
	near(c.v, 0.01, 1e-12, 'the first moving speed whole');
	fix(c, 0.06, 4000);   // 0.02 laps/s
	near(c.v, 0.015, 1e-12, 'half of 0.01 and half of 0.02');
});

test('stopped: under 2.5 m/s over 2 s (3000 m lap) is 0 and a car creeping 5.4 m is moving', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { speed: 0.01 });
	fix(c, 0.10 + 4.5 / 3000, 2000);
	assert.strictEqual(c.v, 0);
	const m = A.newCar();
	fix(m, 0.10, 0);
	fix(m, 0.10 + 5.4 / 3000, 2000);
	near(m.v, 0.0009, 1e-12);
});

test('two fixes are a speed only if 0.3 to 6 s apart', () => {
	const seeded = (dt, f2) => { const c = A.newCar(); fix(c, 0, 0, { speed: 0.01 }); fix(c, f2, dt * 1000, { speed: 0.01 }); return c.v; };
	near(seeded(0.2, 0.003), 0.01, 1e-12, '0.2 s apart say nothing of speed');
	near(seeded(0.4, 0.006), 0.015, 1e-12, '0.4 s apart do');
	near(seeded(6, 0.09), 0.015, 1e-12, '6 s apart do');
	near(seeded(7, 0.075), 0.01, 1e-12, '7 s apart say too little');
});

test('the dot is capped at 1.8 times its target\'s speed catching up and 0.4 times it slowing', () => {
	const vt = 0.01;
	const setup = (offset) => {
		const c = A.newCar();
		fix(c, 0.5, 0, { speed: vt });
		A.advance(c, 0, track);
		c.p -= offset;
		return c;
	};
	const stepsOf = (c, from, to) => {
		const out = []; let prev = c.p;
		for (let t = from; t <= to; t += FRAME) { A.advance(c, t, track); out.push(c.p - prev); prev = c.p; }
		return out;
	};
	// 0.15 of a lap behind (less than the 0.2 that snaps): runs at up to 1.8 × 0.01.
	const behind = stepsOf(setup(0.15), 16, 3000);
	assert.ok(Math.max.apply(null, behind) <= vt * 1.8 * FRAME / 1000 + 1e-12, 'no faster than 1.8 × the target');
	near(behind[behind.length - 1], vt * 1.8 * FRAME / 1000, 2e-6, 'and it gets there');
	// 0.1 ahead: runs at 0.4 × 0.01, settled after 4 s.
	const ahead = stepsOf(setup(-0.1), 16, 4000);
	near(ahead[ahead.length - 1], vt * 0.4 * FRAME / 1000, 1e-7, 'the slowest it will run');
});

test('reduced motion: the dot is at the fix and does not go back to a fix behind it', () => {
	const c = A.newCar();
	fix(c, 0.50, 0);
	A.advance(c, 0, track, { snap: true });
	fix(c, 0.49, 2000);
	A.advance(c, 2000, track, { snap: true });
	assert.ok(c.d >= 0.5, 'held at ' + c.d);
	fix(c, 0.52, 4000);
	A.advance(c, 4000, track, { snap: true });
	near(c.d, 0.52, 1e-12);
});

test('a dot more than 0.2 of a lap from its target snaps to it; less than that runs', () => {
	const c = A.newCar();
	fix(c, 0.5, 0, { speed: 0.01 });
	A.advance(c, 0, track);
	c.p = 0.2;
	A.advance(c, 16, track);
	near(c.p, 0.5, 1e-3);
	c.p = 0.31;
	A.advance(c, 32, track);
	assert.ok(c.p < 0.33, 'a gap of 0.19 is run, not jumped: ' + c.p);
});

test('a stopped car\'s dot ahead of it comes back, closing 1 - e^(-dt/0.8 s) of the way', () => {
	const c = A.newCar();
	fix(c, 0.10, 0);
	fix(c, 0.10, 2000);
	A.advance(c, 2000, track);
	near(c.p, 0.10, 1e-12);
	c.p = 0.15;
	A.advance(c, 2250, track);
	near(c.p, 0.15 - 0.05 * (1 - Math.exp(-250 / 800)), 1e-9);
});

test('no outline: the dot eases 1 - e^(-dt/250 ms) of the way to its fix each frame, a frame counted as at most 250 ms', () => {
	const c = A.newCar();
	const f = (x, t) => A.observe(c, { xy: [x, 0], sig: 's' + t }, t, null);
	f(0, 0);
	A.advance(c, 0, null);
	f(100, 100);
	A.advance(c, 10000, null);
	near(c.xy[0], 100 * (1 - Math.exp(-1)), 1e-9);
});

test('a fix\'s own place across the road fades onto the racing line over 1.2 s', () => {
	const c = A.newCar();
	fix(c, 0.1, 0, { lat: 5 });
	const resid = 5 - track.lineOffset(0.1);
	A.advance(c, 1200, track, { snap: true });
	near(c.lat, track.lineOffset(c.d) + resid * Math.exp(-1), 1e-9);
});

console.log(passed + ' passed');
