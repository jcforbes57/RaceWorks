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
const track = { pointAt: (f) => T.pointAt(built, f) };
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
	run(c, 2000, 2000 + 1500);
	assert.ok(c.d > 0.12 + 0.01, 'moved on past the fix: ' + c.d);
	near(c.d, 0.12 + 0.015, 0.004);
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

test('easing to a fix ahead takes under a second and does not overshoot', () => {
	const c = A.newCar();
	fix(c, 0.10, 0); A.advance(c, 0, track);
	fix(c, 0.12, 2000);
	run(c, 2000, 2000 + 1000);
	// By 1 s the dot is within a hair of fix + speed × age.
	const tgt = A.target(c, 3000);
	near(c.d, tgt, 0.002);
	assert.ok(c.d <= tgt + 1e-9, 'no overshoot');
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

test('the dot stays on the outline between two distant fixes (it never cuts the infield)', () => {
	const c = A.newCar();
	fix(c, 0.10, 0); A.advance(c, 0, track);
	fix(c, 0.45, 2000);   // far round the corner
	for (let t = 2000; t < 4000; t += FRAME) {
		const xy = A.advance(c, t, track).xy;
		// On the rectangle: one coordinate on an edge.
		const edge = Math.min(Math.abs(xy[1]), Math.abs(xy[1] - 500), Math.abs(xy[0]), Math.abs(xy[0] - 1000));
		assert.ok(edge < 0.5, 'off the outline at ' + xy);
	}
});

test('a jump of a fifth of a lap or more snaps (a new session, a GPS fault)', () => {
	const c = A.newCar();
	fix(c, 0.10, 0); A.advance(c, 0, track);
	fix(c, 0.60, 2000); A.advance(c, 2016, track);
	near(c.d, A.target(c, 2016), 0.01);
});

test('the pit lane: the dot eases to the fix and does not run on', () => {
	const c = A.newCar();
	fix(c, 0.10, 0, { pace: 0.01 }); run(c, 0, 1000);
	A.observe(c, { pit: true, xy: [-30, 20], sig: 'p1' }, 1000, track);
	run(c, 1000, 4000);
	near(c.xy[0], -30, 0.5); near(c.xy[1], 20, 0.5);
	const at = c.xy.slice();
	run(c, 4000, 8000);
	assert.deepStrictEqual(c.xy.map((v) => Math.round(v)), at.map((v) => Math.round(v)), 'still');
});

test('leaving the pit lane: back on the outline, gliding from where the dot was', () => {
	const c = A.newCar();
	A.observe(c, { pit: true, xy: [-30, 20], sig: 'p1' }, 0, track);
	run(c, 0, 1000);
	fix(c, 0.01, 1000, { pace: 0.01 });
	const first = A.advance(c, 1016, track).xy;
	assert.ok(Math.hypot(first[0] + 30, first[1] - 20) < 40, 'starts near the pit dot, not teleported: ' + first);
	run(c, 1016, 3000);
	assert.ok(c.d > 0.01 && Math.abs(c.off[0]) < 1);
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

console.log(passed + ' passed');
