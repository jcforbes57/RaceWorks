// The maps' moving dots on a recorded minute of real fixes: steady, never backwards, never stalled, no surge after a fix.
// Run: node tests/map-smooth.test.js
//
// tests/fixtures/map-smooth-fixes.json is 60 s of the demo's Track map (Race 2 replayed at 4×): our logger's GPS as
// map.json delivered it (at: when it arrived on the page, fixAt: when it was taken, on the page's clock), and three
// Red Mist cars' fixes (at: the first draw that carried them). The cars are driven the way the pages drive them:
// a draw every 500 ms places each car with its latest fix, and the dot is advanced every 16 ms frame.
const assert = require('assert');
const T = require('../public/js/track-map-core.js');
const A = require('../public/js/map-anim-core.js');
const FX = require('./fixtures/map-smooth-fixes.json');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const built = T.build(FX.outline);
const mo = T.motion(T.cornerSpeeds(built));
/** The outline as map-anim.js hands it to the core, with the outline's own corner model as the speed profile. */
const track = { phase: mo.phase, frac: mo.frac, rate: mo.rate, length: built.length, pointAt: (f) => T.pointAt(built, f), project: (x, y) => T.project(built, x, y), toXY: (la, lo) => T.toXY(built, la, lo),
	at: (f, lat) => T.lineAt(built, f, lat), lineOffset: (f) => T.lineOffset(built, f) };
/** The same with no speed profile: the demo hub lays its Red Mist cars' fixes along the outline at a constant speed. */
const flat = Object.assign({}, track, { phase: undefined, frac: undefined, rate: undefined });
const FRAME = 16, DRAW = 500, END = 60000, WARM = 4000;

/**
 * Where the car really was, in hindsight: metres along the lap (unwrapped) at each fix's time (key: 'fixAt' when it
 * was taken, else 'at'), skipping the first fix (Red Mist's first is a placeholder at the line).
 */
function truth(fixes, key) {
	let prev = null, off = 0;
	return fixes.map((f) => {
		const xy = T.toXY(built, f.lat, f.lon);
		let m = T.fractionAt(built, xy[0], xy[1]) * built.length;
		if (prev !== null) { const d = m + off - prev; if (d < -built.length / 2) { off += built.length; } else if (d > built.length / 2) { off -= built.length; } }
		m += off; prev = m;
		return { t: f[key], m: m };
	}).slice(1);
}
function truthAt(tr, t) {
	for (let i = 1; i < tr.length; i++) { if (tr[i].t >= t) { const a = tr[i - 1], b = tr[i]; return a.m + (b.m - a.m) * (t - a.t) / (b.t - a.t); } }
	return null;
}

/**
 * Drives one car through its fixes the way a page does (spec(fix): its place() spec) and measures the drawn dot
 * against where the car really was, after the warm-up: per-frame speeds (m/s), the dot's speed over the car's,
 * the largest frame-to-frame change of speed, the dot's distance from the car.
 */
function drive(fixes, spec, key, geo) {
	const tr = truth(fixes, key), car = A.newCar(), rows = [];
	let next = 0, latest = null, off = null;
	for (let t = 0; t <= END; t += FRAME) {
		if (t % DRAW < FRAME) {
			while (next < fixes.length && fixes[next].at <= t) { latest = fixes[next++]; }
			if (latest) { A.observe(car, A.fixFrom(spec(latest), geo, null), t, geo); }
		}
		if (!latest) { continue; }
		A.advance(car, t, geo);
		const real = truthAt(tr, t);
		if (real === null || t < WARM) { continue; }
		let m = car.d * built.length;
		if (off === null) { off = Math.round((real - m) / built.length) * built.length; }
		rows.push({ m: m + off, real: real });
	}
	const sp = [], ratio = [], miss = [];
	let jerk = 0, back = 0, stalled = 0, maxStep = 0, maxRealStep = 0, err2 = 0, real2 = 0;
	for (let i = 1; i < rows.length; i++) {
		const step = rows[i].m - rows[i - 1].m, realStep = rows[i].real - rows[i - 1].real, v = step / FRAME * 1000, rv = realStep / FRAME * 1000;
		if (step < -1e-9) { back++; }
		if (step < 0.05 * realStep) { stalled++; }
		if (sp.length) { jerk = Math.max(jerk, Math.abs(v - sp[sp.length - 1])); }
		sp.push(v); ratio.push(v / rv); miss.push(Math.abs(rows[i].m - rows[i].real));
		maxStep = Math.max(maxStep, step); maxRealStep = Math.max(maxRealStep, realStep);
		err2 += (v - rv) * (v - rv); real2 += rv;
	}
	const sorted = (xs) => xs.slice().sort((a, b) => a - b), q = (xs, p) => sorted(xs)[Math.floor(p * (xs.length - 1))];
	return { med: q(sp, 0.5), back: back, stalled: stalled, jerk: jerk, maxStep: maxStep, maxRealStep: maxRealStep,
		slowest: q(ratio, 0), fastest: q(ratio, 1), speedErr: Math.sqrt(err2 / sp.length) / (real2 / sp.length), missMed: q(miss, 0.5), miss95: q(miss, 0.95) };
}

/** Our car as the Track map places it: the logger's fix, timed by when it was taken. */
const ours = (g) => ({ lat: g.lat, lon: g.lon, speedMps: g.speedMps, fixMs: g.fixAt, moving: !(g.speedMps < 1) });
/** A Red Mist car as the Track map and the Field map place it. */
const redMist = (f) => ({ lat: f.lat, lon: f.lon, pit: !!f.pit, stale: false, speedMph: f.speedMph === null ? undefined : f.speedMph });

/**
 * The bounds a dot keeps on the recorded minute. The replay runs at 4×, so the car's own speed swings 4 times as
 * fast as a real car's; fast and slow: how far above and below the car's speed the dot may run, near: how far from
 * the car it may be.
 */
function steady(m, who, fast, slow, near) {
	const say = who + ' ' + JSON.stringify(m, (k, v) => typeof v === 'number' ? Math.round(v * 100) / 100 : v) + ': ';
	assert.strictEqual(m.back, 0, say + 'never moves backwards');
	assert.strictEqual(m.stalled, 0, say + 'never stalls while the car moves');
	assert.ok(m.jerk <= 0.06 * m.med, say + 'its speed changes smoothly: under 6% of its median speed from one frame to the next');
	assert.ok(m.fastest <= fast, say + 'no surge: under ' + fast + ' × the car\'s speed');
	assert.ok(m.slowest >= slow, say + 'no crawl: over ' + slow + ' × the car\'s speed');
	assert.ok(m.maxStep <= 1.5 * m.maxRealStep, say + 'largest step within 1.5 × the car\'s largest');
	assert.ok(m.speedErr <= 0.6, say + 'speed close to the car\'s (rms error under 0.6 of its mean)');
	assert.ok(m.missMed <= near, say + 'drawn within ' + near + ' m of the car, by the median');
}

test('our car, from our logger\'s GPS (about 1 a second, arriving 0.5 to 3.6 s old, some missed), run on through the corners', () => {
	const m = drive(FX.ours, ours, 'fixAt', track);
	steady(m, '#979', 4, 0.3, 30);
	assert.ok(m.speedErr <= 0.35, 'the corner model keeps its speed close to the car\'s: ' + m.speedErr.toFixed(2));
	const constant = drive(FX.ours, ours, 'fixAt', flat);
	assert.ok(m.missMed < constant.missMed / 2, 'nearer the car than a constant speed: ' + m.missMed.toFixed(0) + ' m vs ' + constant.missMed.toFixed(0) + ' m');
});

Object.keys(FX.redMist).forEach((n) => {
	test('Red Mist car #' + n + ' (a fix every 1 to 1.5 s, timed by the draw that carried it)', () => {
		steady(drive(FX.redMist[n], redMist, 'at', flat), '#' + n, 2, 0.5, 50);
	});
});

console.log(passed + ' passed');
