// The speed profile: the outline's corner model (TrackMapCore.cornerSpeeds), the phase it makes (motion), and dots run
// on it by map-anim-core.js braking into a hairpin and accelerating out. Run: node tests/map-profile.test.js
const assert = require('assert');
const T = require('../public/js/track-map-core.js');
const A = require('../public/js/map-anim-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' expected ' + b + ' ±' + tol + ', got ' + a); }

// A lap with one hairpin: 1000 m east along y = 0, a 15 m-radius hairpin, a straight back up to (0, 400), and a
// 200 m-radius arc round the west end to the line. Points every few metres, on the equator (x east = lon, y north = lat).
const deg = 1 / 111320, pts = [];
for (let x = 0; x < 1000; x += 5) { pts.push([0, x]); }
for (let a = -90; a < 90; a += 5) { const r = a * Math.PI / 180; pts.push([15 + 15 * Math.sin(r), 1000 + 15 * Math.cos(r)]); }
for (let i = 0; i < 200; i++) { pts.push([30 + 370 * i / 200, 1000 - 1000 * i / 200]); }
for (let a = 90; a < 270; a += 2) { const r = a * Math.PI / 180; pts.push([200 + 200 * Math.sin(r), 200 * Math.cos(r)]); }
const built = T.build(pts.map((p) => [p[0] * deg, p[1] * deg]));
const L = built.length;
/** Where along the lap (metres) the hairpin's apex is: the point furthest east. */
const apexM = 1015;

test('the corner model: slow at the hairpin (grip × radius), top speed down the straight, braking before and accelerating after', () => {
	const v = T.cornerSpeeds(built), n = v.length, at = (m) => v[Math.round(m / L * n) % n];
	const slow = Math.min.apply(null, v), i = v.indexOf(slow);
	near(i / n * L, apexM, 25, 'slowest at the hairpin:');
	near(slow, Math.sqrt(T.CORNER.lat * 15), 4, 'about sqrt(1.3 g × 15 m):');
	near(at(500), T.CORNER.top, 0.01, 'flat out mid-straight:');
	// Braking: 1.2 g from top speed takes about (65² − 14²) / (2 × 11.8) = 170 m; accelerating out at 4 m/s² far longer.
	assert.ok(at(apexM - 100) < T.CORNER.top && at(apexM - 100) > 40, 'braking 100 m before: ' + at(apexM - 100));
	assert.ok(at(apexM - 250) === T.CORNER.top, 'not yet braking 250 m before');
	assert.ok(at(apexM + 100) < at(apexM - 100), 'slower 100 m after than before (accelerating out is gentler than braking): ' + at(apexM + 100));
	const step = L / n;
	for (let k = 0; k < n; k++) {
		const next = v[(k + 1) % n];
		assert.ok(next <= Math.sqrt(v[k] * v[k] + 2 * T.CORNER.accel * step) + 1e-9, 'acceleration within its limit at ' + k);
		assert.ok(v[k] <= Math.sqrt(next * next + 2 * T.CORNER.brake * step) + 1e-9, 'braking within its limit at ' + k);
	}
});

test('motion: phase runs 0 to 1 over the lap, back and forth exactly, slow places taking more of it', () => {
	const m = T.motion(T.cornerSpeeds(built));
	near(m.phase(0), 0, 1e-12); near(m.phase(1), 1, 1e-9); near(m.phase(2.5) - m.phase(1.5), 1, 1e-9);
	for (let f = -0.3; f < 2; f += 0.0137) { near(m.frac(m.phase(f)), f, 1e-9, 'round trip at ' + f); }
	const span = (a, b) => m.phase(b / L) - m.phase(a / L);
	assert.ok(span(apexM - 25, apexM + 25) > 3 * span(475, 525), 'the 50 m round the hairpin take over 3 × the time of 50 m of straight');
	// rate is d phase / d frac.
	for (let f = 0.01; f < 1; f += 0.07) { const h = 1e-6; near((m.phase(f + h) - m.phase(f - h)) / (2 * h), m.rate(f), 1e-4 * m.rate(f)); }
	assert.strictEqual(T.motion([]), null);
	assert.strictEqual(T.motion([0, 0, 0]), null);
});

const mo = T.motion(T.cornerSpeeds(built));
const track = { phase: mo.phase, frac: mo.frac, rate: mo.rate, length: L, pointAt: (f) => T.pointAt(built, f), project: (x, y) => T.project(built, x, y),
	toXY: (la, lo) => T.toXY(built, la, lo), at: (f, lat) => T.lineAt(built, f, lat), lineOffset: (f) => T.lineOffset(built, f) };
const FRAME = 16;

/** A car lapping in lapS seconds on the profile, fixed every everyMs (sig per fix), drawn every frame; returns [{ t, m }] metres along. */
function lap(lapS, everyMs, endMs, jitter) {
	const car = A.newCar(), out = [];
	let n = 0;
	for (let t = 0; t <= endMs; t += FRAME) {
		if (t >= n * everyMs) {
			const at = n * everyMs + (jitter ? jitter(n) : 0);
			A.observe(car, { frac: mo.frac(at / 1000 / lapS), sig: 'f' + n, fixMs: at }, t, track);
			n++;
		}
		A.advance(car, t, track);
		out.push({ t: t, m: car.d * L });
	}
	return out;
}
function speeds(path) { return path.slice(1).map((p, i) => ({ t: p.t, m: p.m, v: (p.m - path[i].m) / FRAME * 1000 })); }

test('a dot run on between fixes brakes into the hairpin and accelerates out, at the car\'s own pace', () => {
	const lapS = 60;   // a slower car than the model: the profile scaled to its pace
	const sp = speeds(lap(lapS, 2000, 3 * lapS * 1000)).filter((s) => s.t > lapS * 1000);
	const mod = (m) => ((m % L) + L) % L;
	const near_ = (m, w) => sp.filter((s) => Math.abs(mod(s.m) - m) < w).map((s) => s.v);
	const hairpin = Math.min.apply(null, near_(apexM, 20)), straight = Math.max.apply(null, near_(500, 50));
	assert.ok(hairpin < 0.35 * straight, 'hairpin ' + hairpin.toFixed(1) + ' m/s against ' + straight.toFixed(1) + ' on the straight');
	const into = near_(apexM - 120, 10), out = near_(apexM + 120, 10);
	assert.ok(into.length && out.length, 'passes both points');
	// The model's own shape, scaled: the ratios match it.
	const model = T.cornerSpeeds(built), n = model.length, mv = (m) => model[Math.round(m / L * n) % n];
	near(hairpin / straight, Math.min.apply(null, model) / mv(500), 0.08, 'hairpin over straight as the model has it:');
	// Lap time: the dot crosses the line once a lap, lapS apart.
	const cross = [];
	for (let i = 1; i < sp.length; i++) { if (Math.floor(sp[i].m / L) > Math.floor(sp[i - 1].m / L)) { cross.push(sp[i].t); } }
	assert.ok(cross.length >= 1, 'crossed the line');
	const all = lap(lapS, 2000, 3 * lapS * 1000), xs = [];
	for (let i = 1; i < all.length; i++) { if (Math.floor(all[i].m / L) > Math.floor(all[i - 1].m / L)) { xs.push(all[i].t); } }
	near((xs[xs.length - 1] - xs[0]) / (xs.length - 1) / 1000, lapS, 0.1, 'lap time:');
});

test('no jumps at fixes: with fixes 300 ms early or late, the speed never steps and the dot never goes back or stops', () => {
	const jit = (n) => (n % 3 === 0 ? 300 : n % 3 === 1 ? -300 : 0);
	const sp = speeds(lap(60, 2000, 120000, jit)).filter((s) => s.t > 5000);
	let jerk = 0;
	for (let i = 1; i < sp.length; i++) { jerk = Math.max(jerk, Math.abs(sp[i].v - sp[i - 1].v)); }
	const top = Math.max.apply(null, sp.map((s) => s.v));
	assert.ok(Math.min.apply(null, sp.map((s) => s.v)) > 0, 'never stops or reverses');
	assert.ok(jerk < 0.03 * top, 'speed changes by under 3% of top speed a frame: ' + jerk.toFixed(2) + ' of ' + top.toFixed(1));
});

test('a car on the profile with no new fix runs on through the corner for the cap, then stops at the target', () => {
	const car = A.newCar(), f0 = (apexM - 200) / L;
	A.observe(car, { frac: f0, sig: 'a', pace: 1 / 60 }, 0, track);
	let prev = car.d, slowest = Infinity, fastest = 0;
	for (let t = FRAME; t <= A.EXTRAP_MAX_MS + 3000; t += FRAME) {
		A.advance(car, t, track);
		const v = (car.d - prev) * L / FRAME * 1000; prev = car.d;
		if (t < A.EXTRAP_MAX_MS - 1000) { slowest = Math.min(slowest, v); fastest = Math.max(fastest, v); }
	}
	near(car.d, A.target(car, A.EXTRAP_MAX_MS, track), 1e-6, 'held at the capped target:');
	assert.ok(slowest < 0.5 * fastest, 'slowed through the hairpin: ' + slowest.toFixed(1) + ' vs ' + fastest.toFixed(1));
});

/** A car at lapS on the profile, fixed every 2 s from 0 to untilMs and drawn every frame; returns the car. */
function lapping(lapS, untilMs) {
	const car = A.newCar();
	for (let t = 0, n = 0; t <= untilMs; t += FRAME) {
		if (t >= n * 2000) { A.observe(car, { frac: mo.frac(n * 2 / lapS), sig: 'f' + n, fixMs: n * 2000 }, t, track); n++; }
		A.advance(car, t, track);
	}
	return car;
}
const truthM = (lapS, t) => mo.frac(t / 1000 / lapS) * L;

test('back from a hidden tab: the first frame is at the car, not where the dot froze', () => {
	for (const hiddenS of [10, 20, 25]) {
		const car = lapping(130, 20000);
		// Hidden: fixes keep arriving, no frames.
		let t = 20000;
		for (let n = 11; n * 2000 <= 20000 + hiddenS * 1000; n++) { t = n * 2000; A.observe(car, { frac: mo.frac(t / 1000 / 130), sig: 'f' + n, fixMs: t }, t, track); }
		car.lastMs = null;   // map-anim.js resyncs every car when the map is seen again
		const back = t + 300;
		A.advance(car, back, track);
		const miss = car.d * L - truthM(130, back);
		assert.ok(Math.abs(miss) < 20, 'hidden ' + hiddenS + ' s: first frame ' + miss.toFixed(0) + ' m from the car');
	}
});

test('a map closed for most of a lap and reopened: the first fix is read forward from where the car has run on, not backwards', () => {
	const car = lapping(130, 20000);
	const t = 20000 + 110000;   // no fixes, no frames for 110 s (0.85 lap)
	A.observe(car, { frac: mo.frac(t / 1000 / 130), sig: 'late', fixMs: t }, t, track);
	car.lastMs = null;
	A.advance(car, t + 16, track);
	const miss = car.d * L - truthM(130, t + 16);
	assert.ok(Math.abs(miss) < 20, 'first frame ' + miss.toFixed(0) + ' m from the car');
	assert.ok(car.v > 0.5 / 130, 'kept its pace: ' + (car.v * 130).toFixed(2) + ' of a lap per lap time');
});

test('a car that stops: the dot comes back to it and stays, though its GPS jitters', () => {
	for (const extra of [{}, { moving: false }]) {
		const car = lapping(130, 30000);
		const stopM = truthM(130, 30000);
		let t = 30000, n = 100;
		for (; t <= 34000; t += FRAME) {
			if (t % 2000 < FRAME) { const j = (n % 2 ? 1 : -1); A.observe(car, Object.assign({ frac: (stopM + j) / L, sig: 's' + n++, fixMs: t }, extra), t, track); }
			A.advance(car, t, track);
		}
		const miss = ((car.d * L - stopM) % L + L * 1.5) % L - L / 2;
		assert.ok(Math.abs(miss) < 10, (extra.moving === false ? 'reported stopped' : 'no speed sent') + ': 4 s after stopping the dot is ' + miss.toFixed(0) + ' m from the car');
	}
});

test('a car pulling away after a stop: the dot takes up its new speed from the first moving fix, not blended with the stop', () => {
	const car = lapping(130, 30000);
	const stopM = truthM(130, 30000);
	let t = 30000, n = 200;
	for (; t <= 40000; t += FRAME) {   // stopped 10 s
		if (t % 2000 < FRAME) { A.observe(car, { frac: (stopM + (n % 2 ? 1 : -1)) / L, sig: 's' + n++, fixMs: t }, t, track); }
		A.advance(car, t, track);
	}
	// Away again at the old pace from t = 40 s, along the profile from where it stopped.
	const startPhase = mo.phase(stopM / L), at = (ms) => mo.frac(startPhase + (ms - 40000) / 1000 / 130) * L;
	let worst = 0;
	for (; t <= 50000; t += FRAME) {
		if (t % 2000 < FRAME) { A.observe(car, { frac: at(t) / L, sig: 'g' + n++, fixMs: t }, t, track); }
		A.advance(car, t, track);
		if (t >= 44000) { worst = Math.max(worst, Math.abs(car.d * L - at(t))); }
	}
	assert.ok(worst < 30, 'from 4 s after pulling away the dot is within 30 m of the car: worst ' + worst.toFixed(0) + ' m');
});

console.log(passed + ' passed');
