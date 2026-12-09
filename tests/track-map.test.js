// Tests for public/js/track-map-core.js (placing cars on the run sheet's track map). Run: node tests/track-map.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const T = require('../public/js/track-map-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' expected ' + b + ' ±' + tol + ', got ' + a); }

// A 1000 m × 500 m rectangle on the equator (no longitude squeeze): 3000 m round,
// starting at the south-west corner and running east first.
const deg = 1 / 111320;
const rect = [[0, 0], [0, 1000 * deg], [500 * deg, 1000 * deg], [500 * deg, 0]];

test('arc length: the lap length includes the closing segment back to the line', () => {
	const t = T.build(rect);
	near(t.length, 3000, 0.01);
	assert.deepStrictEqual(t.cum.map(Math.round), [0, 1000, 1500, 2500]);
});

test('arc length: a fraction is placed by distance along the lap, not by point count', () => {
	const t = T.build(rect);
	const at = (f) => T.pointAt(t, f).map((v) => Math.round(v));
	assert.deepStrictEqual(at(0), [0, 0], 'the line');
	assert.deepStrictEqual(at(1 / 6), [500, 0], 'halfway along the first side');
	assert.deepStrictEqual(at(0.5), [1000, 500], 'the far corner, 1500 m round');
	assert.deepStrictEqual(at(0.9), [0, 300], 'on the closing segment');
	assert.deepStrictEqual(at(1.25), at(0.25), 'wraps past a lap');
});

test('arc length: uneven point spacing does not bend the pace', () => {
	// The first side split into many points, the rest one segment each: 0.1 must still be 300 m in.
	const dense = [[0, 0]];
	for (let m = 50; m < 1000; m += 50) { dense.push([0, m * deg]); }
	dense.push(...rect.slice(1));
	const t = T.build(dense);
	near(t.length, 3000, 0.01);
	near(T.pointAt(t, 0.1)[0], 300, 0.5);
	near(T.pointAt(t, 0.6)[0], 700, 0.5, 'on the long top side');
});

test('build: longitude is squeezed by cos(latitude); too few points gives null', () => {
	const lat = 60;
	const t = T.build([[lat, 0], [lat, 1000 * deg / 0.5], [lat + 500 * deg, 1000 * deg / 0.5]]);
	near(t.pts[1][0], 1000, 0.5, 'at 60° a degree of longitude is half as long');
	assert.strictEqual(T.build([[0, 0], [0, 1]]), null);
	assert.strictEqual(T.build(null), null);
	assert.strictEqual(T.build([[0, 0], [NaN, 1], [1, 1]]), null, 'bad points are dropped first');
});

test('the bundled COTA outline: starts on the line, about 5.4 km round, closes on itself', () => {
	const cota = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/tracks/cota.json'), 'utf8'));
	const t = T.build(cota.outline);
	assert.ok(cota.outline.length <= 400 && cota.outline.length >= 40);
	near(t.length, 5450, 120, 'COTA is 5513 m');
	const last = t.pts[t.pts.length - 1];
	assert.ok(Math.hypot(last[0], last[1]) < 30, 'the lap ends where it starts');
});

test('expected lap: median of recent green laps; pit, caution and off laps left out', () => {
	const laps = [130000, 131000, 129500, 210000, 130500, 180000, 132000].map((ms) => ({ lapMs: ms }));
	// The pit lap (210 s, over 1.6x best) is left out; of the last five, the 180 s off is over 1.15x their median.
	assert.strictEqual(T.expectedLapMs(laps, 129000), 130750, 'median of 131, 129.5, 130.5 and 132');
	laps.push({ lapMs: 100000, green: false });
	assert.strictEqual(T.expectedLapMs(laps, 129000), 130750, 'a lap run under a caution is left out even when quick');
	assert.strictEqual(T.expectedLapMs([{ lapMs: 150000 }, { lapMs: 152000 }], null), 151000, 'no best yet: the laps alone');
	assert.strictEqual(T.expectedLapMs([{ lapMs: 306540 }], 130883), 130883, 'only a pit lap known (a session just joined): the best lap');
	assert.strictEqual(T.expectedLapMs([{ lapMs: 140000, green: false }], 130000), 140000, 'only a caution lap known, near green pace: the latest lap');
	assert.strictEqual(T.expectedLapMs([{ lapMs: 230000, green: false }], 130000), 130000, 'only a slow caution lap known: the best lap');
	assert.strictEqual(T.expectedLapMs([], 129000), 129000, 'no laps: the best lap');
	assert.strictEqual(T.expectedLapMs([], null), null);
	assert.strictEqual(T.expectedLapMs([{ lapMs: 0 }, { lapMs: null }], null), null, 'no usable lap and no best');
	const many = [];
	for (let i = 0; i < 20; i++) { many.push({ lapMs: i < 10 ? 140000 : 130000 }); }
	assert.strictEqual(T.expectedLapMs(many, 129000), 130000, 'only the most recent laps count');
});

test('expected lap: follows the driver in the car, not the car\'s best', () => {
	// The car's best is 120 s (its fastest driver); the driver in now laps 165-170 s.
	const slow = [165000, 170000, 166000, 169000, 167000, 168000, 166500].map((ms) => ({ lapMs: ms }));
	const exp = T.expectedLapMs(slow, 120000);
	near(exp, 167000, 500, 'placed by about 167 s');
	assert.deepStrictEqual(T.estimate(1000 + 150000, 1000, exp, false, false).state, 'est', 'at 150 s into the lap still running, not held at the line');
	assert.notStrictEqual(T.estimate(1000 + 185000, 1000, exp, false, false).state, 'overdue', 'a 185 s lap (1.54x best) is not "in the pits"');
	assert.strictEqual(T.estimate(1000 + 1.5 * exp, 1000, exp, false, false).state, 'overdue', 'overdue is 1.5x the expected lap');

	// A fast stint, then a driver change to the slow driver: adapts within 3 laps.
	const stint = [121000, 123000, 122000, 125000, 124000, 122500, 123500].map((ms) => ({ lapMs: ms }));
	const after = (n) => T.expectedLapMs(stint.concat(slow.slice(0, n)), 120000);
	near(after(0), 123500, 1000, 'the fast driver');
	assert.ok(after(3) >= 165000, 'three laps into the slow stint: the slow driver (' + after(3) + ')');
	assert.ok(after(3) <= 170000);
	const pitIn = stint.concat([{ lapMs: 250000 }], slow.slice(0, 3));
	assert.ok(T.expectedLapMs(pitIn, 120000) >= 165000, 'the stop lap between them is ignored');
});

test('estimate: fraction of the expected lap since the last crossing', () => {
	assert.deepStrictEqual(T.estimate(1000 + 65000, 1000, 130000, false), { frac: 0.5, state: 'est' });
	assert.deepStrictEqual(T.estimate(1000, 1000, 130000, false), { frac: 0, state: 'est' });
	assert.deepStrictEqual(T.estimate(500, 1000, 130000, false), { frac: 0, state: 'est' }, 'a clock a little behind the crossing is the line');
	assert.strictEqual(T.estimate(5000, null, 130000, false), null, 'no crossing yet');
	assert.strictEqual(T.estimate(5000, 1000, null, false), null, 'no lap to go on');
});

test('estimate: clamped at 0.99 until the next crossing', () => {
	assert.deepStrictEqual(T.estimate(1000 + 130000 * 0.99, 1000, 130000, false), { frac: T.CLAMP, state: 'held' });
	assert.deepStrictEqual(T.estimate(1000 + 140000, 1000, 130000, false), { frac: 0.99, state: 'held' }, 'a slow lap never passes the line');
	assert.deepStrictEqual(T.estimate(1000 + 130000 * 1.49, 1000, 130000, false), { frac: 0.99, state: 'held' });
});

test('estimate: overdue under green is dropped from the map; under a caution it is held at the clamp', () => {
	assert.deepStrictEqual(T.estimate(1000 + 130000 * 1.5, 1000, 130000, false), { frac: 0.99, state: 'overdue' });
	assert.deepStrictEqual(T.estimate(1000 + 130000 * 3, 1000, 130000, true), { frac: 0.99, state: 'held' });
	assert.deepStrictEqual(T.estimate(1000 + 65000, 1000, 130000, true), { frac: 0.5, state: 'est' }, 'mid-lap under a caution still moves');
});

test('caution end: a lap that ran into the caution is reckoned at twice the expected lap until the car crosses again', () => {
	const exp = 150000, end = 1000000;
	const periods = [{ from: 700000, to: end }];
	// The flag went green at `end`; this car crossed under the caution and has run 1.6 green laps' time since.
	const crossed = end - 60000, now = crossed + 1.6 * exp;
	assert.strictEqual(T.lapInCaution(periods, crossed), true);
	assert.deepStrictEqual(T.estimate(now, crossed, exp, false, false).state, 'overdue', 'the bug: by the green-flag lap alone the field vanishes');
	assert.deepStrictEqual(T.estimate(now, crossed, exp, false, true), { frac: 0.8, state: 'est' }, 'reckoned at 2x: still on the map, 80% round');
	assert.deepStrictEqual(T.estimate(crossed + 2.5 * exp, crossed, exp, false, true), { frac: 0.99, state: 'held' }, 'held short of the line past 2x');
	assert.strictEqual(T.estimate(crossed + 3 * exp, crossed, exp, false, true).state, 'overdue', 'a car stopped through the caution still drops out, at 1.5 x the slowed lap');
	// A car that crossed after the green flag is back on its green pace.
	assert.strictEqual(T.lapInCaution(periods, end + 1), false);
	assert.strictEqual(T.lapInCaution(periods, end), false, 'crossing at the moment it ended: a green lap');
	assert.strictEqual(T.lapInCaution(periods, 500000), true, 'a lap begun before the caution came out ran into it too');
	assert.strictEqual(T.lapInCaution([{ from: 700000, to: null }], 900000), true, 'a caution still out');
	assert.strictEqual(T.lapInCaution([], 900000), false);
	assert.deepStrictEqual(T.estimate(crossed + exp, crossed, exp, true, true), { frac: 0.5, state: 'est' }, 'under the caution itself: 2x pace too');
});

test('our GPS dot: projected onto the outline and moved on by speed x age', () => {
	const t = T.build(rect);
	near(T.fractionAt(t, 500, 3), 500 / 3000, 1e-6, 'a fix 3 m off the first side');
	near(T.fractionAt(t, -2, 200), 2800 / 3000, 1e-6, 'on the closing segment');
	const at = (lat, lon, v, age) => T.aheadOf(t, lat, lon, v, age).map((x) => Math.round(x));
	assert.deepStrictEqual(at(0, 500 * deg, 50, 2000), [600, 0], '50 m/s for 2 s: 100 m on');
	assert.deepStrictEqual(at(0, 900 * deg, 50, 4000), [1000, 100], 'round the corner');
	assert.deepStrictEqual(at(100 * deg, 0, 50, 4000), [100, 0], 'over the line');
	assert.deepStrictEqual(at(0, 500 * deg, 50, 60000), [900, 0], 'a stale fix moves at most 8 s worth');
	assert.deepStrictEqual(at(3 * deg, 500 * deg, null, 2000), [500, 3], 'no speed: the fix as it is');
});


test('project: the nearest outline point, how far off it was, and the fraction there', () => {
	const t = T.build(rect);
	const p = T.project(t, 500, 40);
	near(p.frac, 1 / 6, 1e-6);
	near(p.offset, 40, 1e-6);
	assert.deepStrictEqual(p.point.map(Math.round), [500, 0]);
	assert.strictEqual(T.fractionAt(t, 500, 40), p.frac);
	assert.ok(T.project(t, -0.0001, -0.0001).frac < 1e-6, 'on the line it is 0, never 1');
});

test('toLatLon turns a flat point back into the lat/lon it came from', () => {
	const ll = [30.1319, -97.6399];
	const t = T.build([ll, [30.1329, -97.6389], [30.1339, -97.6409]]);
	const xy = T.toXY(t, 30.1325, -97.6395);
	const back = T.toLatLon(t, xy[0], xy[1]);
	near(back[0], 30.1325, 1e-9);
	near(back[1], -97.6395, 1e-9);
});

test('headingAt: a unit vector along the way the lap runs', () => {
	const t = T.build(rect);
	const h = T.headingAt(t, 1 / 6);
	near(h[0], 1, 1e-6); near(h[1], 0, 1e-6);
	const up = T.headingAt(t, 0.4);
	near(up[1], 1, 1e-6);
	near(Math.hypot(...T.headingAt(t, 0.5)), 1, 1e-9);
});

test('a GPS fix (Red Mist\'s car.lat/lon): numbers, not 0,0; the pit lane by pit phase', () => {
	assert.strictEqual(T.hasFix({ lat: 30.13, lon: -97.64 }), true);
	[{}, { lat: null, lon: null }, { lat: 0, lon: 0 }, { lat: NaN, lon: 1 }, { lat: '30', lon: '-97' }, null].forEach((c) => assert.strictEqual(T.hasFix(c), false, JSON.stringify(c)));
	assert.deepStrictEqual(['entered', 'in box', 'exiting', 'in pit', 'exited', ''].map((p) => T.pitOf({ pitPhase: p })), ['entered', 'in box', 'exiting', 'in pit', null, null]);
	assert.strictEqual(T.pitOf({ inPit: true, pitPhase: '' }), 'in pit');
	assert.strictEqual(T.pitOf({ inPit: true, pitPhase: 'exited' }), null, 'out of the lane once exited');
	assert.strictEqual(T.pitOf(null), null);
});

test('racing line: on the road everywhere, the inside of each corner, the centre on a long straight', () => {
	const t = T.build(rect);
	const rl = T.racingLine(t), half = T.roadHalf(t);
	assert.ok(rl.max < half);
	let worst = 0;
	for (let f = 0; f < 1; f += 0.0005) { const p = T.lineAt(t, f); worst = Math.max(worst, T.project(t, p[0], p[1]).offset); }
	assert.ok(worst <= rl.max + 1e-9, 'worst ' + worst + ' > ' + rl.max);
	// The rectangle runs anticlockwise: every corner turns left, so the inside is left (positive).
	assert.ok(T.lineOffset(t, 1000 / 3000) > rl.max * 0.5, 'inside at the SE corner: ' + T.lineOffset(t, 1000 / 3000));
	near(T.lineOffset(t, 500 / 3000), 0, 0.01, 'mid-straight: the centre');
	// A lat given is kept (within the max), and lineAt(f, 0) is the centre line.
	assert.deepStrictEqual(T.lineAt(t, 0.1, 0).map(Math.round), T.pointAt(t, 0.1).map(Math.round));
	near(T.project(t, ...T.lineAt(t, 0.1, -100)).offset, rl.max, 1e-6, 'clamped to the road');
});

test('lineStretch: the racing line between two fractions, forward over the line, on the road, points a few metres apart', () => {
	const t = T.build(rect);
	const s = T.lineStretch(t, 0.9, 0.4);
	assert.ok(s.length > 1500 / 6, 'dense: ' + s.length);
	for (let i = 1; i < s.length; i++) {
		assert.ok(Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]) < 8, 'spacing');
		for (let k = 0; k <= 4; k++) {
			const x = s[i - 1][0] + (s[i][0] - s[i - 1][0]) * k / 4, y = s[i - 1][1] + (s[i][1] - s[i - 1][1]) * k / 4;
			assert.ok(T.project(t, x, y).offset <= T.roadHalf(t), 'off the road at ' + [x, y]);
		}
	}
	assert.strictEqual(T.lineStretch(t, 0.6, 0.6).length, 2, 'the same fraction: nothing');
	assert.ok(T.lineStretch(t, 0.6, 0.6, true).length > 500, 'or the whole lap');
});

const planeOf = (xy) => T.build(xy.map(([x, y]) => [y * deg, x * deg]));   // metres east, north on the equator

test('centre: the area centroid, not the bounding-box centre (an L shape)', () => {
	// 100 x 100 square with its top-right 50 x 50 corner cut away: area 7500, centroid (41.67, 41.67), box centre (50, 50).
	const t = planeOf([[0, 0], [100, 0], [100, 50], [50, 50], [50, 100], [0, 100]]);
	const c = T.centre(t);
	near(c[0], 41.667, 0.05); near(c[1], 41.667, 0.05);
});

test('centre: a rectangle\u2019s centroid is its centre, whichever way it is wound', () => {
	const c = T.centre(T.build(rect));
	near(c[0], 500, 0.5); near(c[1], 250, 0.5);
	const w = T.build(rect.slice().reverse()), cw = T.centre(w);
	const o = w.pts[0];
	near(cw[0] - o[0], 500 - 0, 0.5, 'x from the line'); near(Math.abs(cw[1] - o[1]), 250, 0.5, 'y from the line');
});

test('centre: a horseshoe whose centroid is off the road gets the nearest point inside the outline', () => {
	// A "U": the centroid sits in the notch of the U, outside the shape.
	const t = planeOf([[0, 0], [300, 0], [300, 300], [200, 300], [200, 100], [100, 100], [100, 300], [0, 300]]);
	const c = T.centre(t);
	const inside = (x, y) => (x >= 0 && x <= 100 && y <= 300) || (x >= 200 && x <= 300 && y <= 300) || (y >= 0 && y <= 100 && x >= 0 && x <= 300);
	assert.ok(inside(c[0], c[1]), 'inside the U: ' + c);
});

test('centre: worked out once per outline', () => {
	const t = T.build(rect);
	assert.strictEqual(T.centre(t), T.centre(t));
});

test('classTreatment: All shows every car unmuted', () => {
	assert.deepStrictEqual(T.classTreatment('GTU', 'GTO', 'all'), { shown: true, muted: false });
	assert.deepStrictEqual(T.classTreatment('GTU', 'GTO', undefined), { shown: true, muted: false });
});

test('classTreatment: the focused car\u2019s class mutes the other classes', () => {
	assert.strictEqual(T.classTreatment('GTO', 'GTO', 'focus').muted, false);
	assert.strictEqual(T.classTreatment('GTU', 'GTO', 'focus').muted, true);
	assert.strictEqual(T.classTreatment('GTU', 'GTO', 'focus').shown, true, 'muted, not hidden');
});

test('classTreatment: a chosen class mutes all the others, whatever the focus', () => {
	assert.strictEqual(T.classTreatment('GTU', 'GTO', 'GTU').muted, false);
	assert.strictEqual(T.classTreatment('GTO', 'GTO', 'GTU').muted, true);
	assert.strictEqual(T.classTreatment(2, 1, '2').muted, false, 'ids compare as text');
});

test('classTreatment: focus with no focused class is All', () => {
	assert.deepStrictEqual(T.classTreatment('GTU', null, 'focus'), { shown: true, muted: false });
});

test('classOrder: the focused class first, the others as given', () => {
	assert.deepStrictEqual(T.classOrder(['A', 'B', 'C'], 'B'), ['B', 'A', 'C']);
	assert.deepStrictEqual(T.classOrder(['A', 'B'], 'Z'), ['A', 'B'], 'a focus class nobody is in is not invented');
});

test('classChips: All with the total, the focused class first with its count, then the others', () => {
	const k = [{ id: 'GTU', name: 'GTU', count: 3 }, { id: 'GTO', name: 'GTO', count: 29 }, { id: 'GP1', name: 'GP1', count: 27 }];
	assert.deepStrictEqual(T.classChips(k, 'GTO'), [
		{ value: 'all', label: 'All 59', index: null },
		{ value: 'focus', label: 'GTO 29', index: 0 },
		{ value: 'GTU', label: 'GTU 3', index: 1 },
		{ value: 'GP1', label: 'GP1 27', index: 2 }]);
});

test('classChips: colours follow classOrder, so a map that colours by classOrder agrees with its chips', () => {
	const k = [{ id: 'A', name: 'A', count: 1 }, { id: 'B', name: 'B', count: 2 }];
	const order = T.classOrder(['A', 'B'], 'B');
	T.classChips(k, 'B').slice(1).forEach((it, i) => assert.strictEqual(it.index, i));
	assert.deepStrictEqual(order, ['B', 'A']);
});

test('classSettingFor: a saved class nobody is in is All', () => {
	assert.strictEqual(T.classSettingFor('GTU', ['GTO']), 'all');
	assert.strictEqual(T.classSettingFor('GTU', ['GTO', 'GTU']), 'GTU');
	assert.strictEqual(T.classSettingFor('focus', []), 'focus');
	assert.strictEqual(T.classSettingFor(null, []), 'all');
});

test('labelsKept: of two labels too close the less important goes; far ones stay', () => {
	const items = [{ key: 'us', x: 0, y: 0 }, { key: 'a', x: 5, y: 0 }, { key: 'b', x: 100, y: 0 }, { key: 'c', x: 103, y: 0 }];
	assert.deepStrictEqual(T.labelsKept(items, 20), ['us', 'b']);
	assert.deepStrictEqual(T.labelsKept(items, 2), ['us', 'a', 'b', 'c']);
	assert.deepStrictEqual(T.labelsKept([], 10), []);
});

test('pitSince: a car keeps the time it went in, a newcomer is stamped now, one that left is forgotten', () => {
	assert.deepStrictEqual(T.pitSince({ 5: 1000, 7: 2000 }, ['5', '9'], 9000), { 5: 1000, 9: 9000 });
	assert.deepStrictEqual(T.pitSince(null, [], 5), {});
});

const pc = (list, o) => T.pitColumn(list.map(([number, classId, phase]) => ({ number, classId, phase: phase || 'in box' })), Object.assign({ nowMs: 100000, since: {}, focusClassId: 'A', setting: 'all' }, o));

test('pitColumn: our car first, then the focus car, then the longest in the pit; state words and m:ss', () => {
	const r = pc([['11', 'A', 'entered'], ['928', 'A'], ['5', 'B', 'exiting'], ['979', 'A'], ['42', 'A', 'in pit']],
		{ ourNo: '979', focusNo: '5', since: { 11: 95000, 928: 58000, 979: 90000, 5: 99000, 42: 70000 } });
	assert.deepStrictEqual(r.rows.map((x) => x.number), ['979', '5', '928', '42', '11']);
	assert.deepStrictEqual(r.rows.map((x) => x.role), ['us', 'focus', 'other', 'other', 'other']);
	assert.strictEqual(r.rows[2].text, '#928 box 0:42');
	assert.strictEqual(r.rows[1].state, 'out');
	assert.strictEqual(r.rows[3].state, 'pit');
	assert.strictEqual(r.rows[4].state, 'entered');
});

test('pitColumn: the class filter leaves other classes\' cars out but never ours or the focus car', () => {
	const cars = [['1', 'A'], ['2', 'B'], ['3', 'B'], ['979', 'C']];
	assert.deepStrictEqual(pc(cars, { setting: 'all', ourNo: '979' }).rows.map((x) => x.number).sort(), ['1', '2', '3', '979']);
	assert.deepStrictEqual(pc(cars, { setting: 'focus', ourNo: '979', focusNo: '3' }).rows.map((x) => x.number).sort(), ['1', '3', '979'], 'my class (A) plus ours and the focus car');
	assert.deepStrictEqual(pc(cars, { setting: 'B' }).rows.map((x) => x.number).sort(), ['2', '3']);
});

test('pitColumn: more cars than rows leaves the rest in "more", in the same order', () => {
	const cars = Array.from({ length: 12 }, (_, i) => [String(i + 1), 'A']);
	const since = {}; cars.forEach(([n], i) => { since[n] = 100000 - (i + 1) * 1000; });
	const r = pc(cars, { max: 8, since });
	assert.strictEqual(r.rows.length, 8);
	assert.deepStrictEqual(r.more.map((x) => x.number), ['4', '3', '2', '1'], 'the most recent entries');
	assert.deepStrictEqual(r.rows.map((x) => x.number), ['12', '11', '10', '9', '8', '7', '6', '5'], 'longest in the pit first');
	assert.deepStrictEqual(pc([], {}), { rows: [], more: [] });
});

test('pitSide: the column goes where the outline leaves room', () => {
	assert.strictEqual(T.pitSide({ w: 800, h: 400 }, { w: 100, h: 100 }), 'right', '400 px spare beside a square outline');
	assert.strictEqual(T.pitSide({ w: 400, h: 800 }, { w: 100, h: 100 }), 'bottom', '400 px spare below it');
	assert.strictEqual(T.pitSide({ w: 410, h: 400 }, { w: 100, h: 100 }), 'right', 'no room either way: the right, and the map gives way');
	assert.strictEqual(T.pitSide({ w: 0, h: 0 }, { w: 1, h: 1 }), 'right');
});

console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
