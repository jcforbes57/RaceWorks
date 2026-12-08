// Rules of public/js/field-race.js worked on small hand-built fields with exact lap times, so each expected number
// is a literal. The COTA fixtures in field-race.test.js cover the real fields. Run: node tests/field-race-rules.test.js
const assert = require('assert');
const FR = require('../public/js/field-race.js');
const { mini, lapsOf, mark } = require('./mini-session.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e.stack || e.message)); process.exitCode = 1; }
}
const laps = (n, f) => Array.from({ length: n }, (_, k) => f(k + 1));

// Us at 100 s a lap; them closing 1 s a lap: their first lap is first1 ms, then 99 s.
const closingPair = (n, first1) => mini([{ no: '979', laps: laps(n, () => 100000) }, { no: '14', laps: laps(n, (k) => (k === 1 ? first1 : 99000)) }]);

// ── Gap series ──────────────────────────────────────────────────────────────

test('gap series: a lap is green only when it was green for both cars', () => {
	const s = closingPair(12, 120200);
	mark(s, '14', { 5: { flag: 2 } });   // yellow at their line on lap 5 only
	const p = FR.gapSeries(s, '979', '14').points;
	assert.strictEqual(FR.laps(s, '979').laps.find((x) => x.lap === 5).green, true, 'green for us');
	assert.strictEqual(p.find((x) => x.lap === 5).green, false);
	assert.strictEqual(p.find((x) => x.lap === 4).green, true);
});

test('gap series: no gain across a lap the history is missing, and none on the lap that follows a hole in theirs', () => {
	const s = closingPair(12, 120200);
	s.byNumber('979').history = s.byNumber('979').history.filter((h) => h.laps !== 5);
	let p = FR.gapSeries(s, '979', '14').points;
	assert.strictEqual(p.find((x) => x.lap === 5), undefined);
	assert.strictEqual(p.find((x) => x.lap === 6).gainMs, null, 'lap 6 follows our missing lap 5');
	assert.strictEqual(p.find((x) => x.lap === 7).gainMs, -1000);
	const t = closingPair(12, 120200);
	t.byNumber('14').history = t.byNumber('14').history.filter((h) => h.laps !== 5);
	p = FR.gapSeries(t, '979', '14').points;
	assert.strictEqual(p.find((x) => x.lap === 6).gainMs, null, 'lap 6 follows a lap with no gap');
	assert.strictEqual(p.find((x) => x.lap === 7).gainMs, -1000);
});

test('gap series: a lap count of 0 is no point; lap 1 is', () => {
	const s = closingPair(3, 120200);
	const p = FR.gapSeries(s, '979', '14').points;
	assert.deepStrictEqual(p.map((x) => x.lap), [1, 2, 3]);
	assert.strictEqual(p[0].gapMs, 20200);
	s.byNumber('979').history.unshift({ laps: 0, totalMs: 0 });
	s.byNumber('14').history.unshift({ laps: 0, totalMs: 0 });
	assert.deepStrictEqual(FR.gapSeries(s, '979', '14').points.map((x) => x.lap), [1, 2, 3]);
});

test('trend and projection: exactly 5 laps green for both give a trend, exactly 10 a projection, one fewer neither', () => {
	let g = FR.gapSeries(closingPair(6, 120200), '979', '14');   // laps 2-6: 5 gains
	assert.strictEqual(g.trendMsPerLap, -1000);
	assert.strictEqual(g.projection, null);
	g = FR.gapSeries(closingPair(5, 120200), '979', '14');
	assert.strictEqual(g.trendMsPerLap, null);
	g = FR.gapSeries(closingPair(11, 120200), '979', '14');   // laps 2-11: 10 gains
	assert.strictEqual(g.projection.laps, 10);
	assert.strictEqual(g.projection.msPerLap, -1000);
	g = FR.gapSeries(closingPair(10, 120200), '979', '14');
	assert.strictEqual(g.projection, null);
});

test('projection: the lap the gap closes is rounded up; one already passed, or no closing, is null', () => {
	// Gap 21200 - 1000 per lap: zero at lap 21.2, so lap 22.
	assert.strictEqual(FR.gapSeries(closingPair(12, 120200), '979', '14').projection.zeroLap, 22);
	// Gap 12000 - 1000 per lap reaches zero on lap 12, the last one counted: nothing still ahead.
	assert.strictEqual(FR.gapSeries(closingPair(12, 111000), '979', '14').projection.zeroLap, null);
	// Their pace equal to ours: a flat gap never closes.
	const flat = mini([{ no: '979', laps: laps(12, () => 100000) }, { no: '14', laps: laps(12, (k) => (k === 1 ? 120000 : 100000)) }]);
	const f = FR.gapSeries(flat, '979', '14').projection;
	assert.strictEqual(f.msPerLap, 0);
	assert.strictEqual(f.zeroLap, null);
});

// ── Stints and tanks ────────────────────────────────────────────────────────

const lap = (n, extra) => Object.assign({ lap: n, lapMs: 100000, green: true, pit: false, driver: null }, extra);

test('stints: a stop already behind the stint start is ignored; a stint of one lap, even the last, counts of one lap counts', () => {
	const L = { laps: laps(10, (n) => lap(n)), stops: [{ lap: 5, lastLap: 5 }, { lap: 3, lastLap: 3 }, { lap: 6, lastLap: 6 }, { lap: 9, lastLap: 9 }] };
	assert.deepStrictEqual(FR.stints(L).map((x) => [x.from, x.to, x.laps, x.complete]), [[1, 5, 5, true], [6, 6, 1, true], [7, 9, 3, true], [10, 10, 1, false]]);
});

test('stints: a stint holds its first lap; the stint driver is who drove most of it, the first of a tie', () => {
	const drv = (a) => laps(a.length, (n) => lap(n, { driver: a[n - 1], green: n !== 6 }));
	const L = { laps: drv(['A', 'A', 'B', 'B', 'B', 'A', 'B', 'B', 'A', 'A']), stops: [{ lap: 5, lastLap: 5 }] };
	const st = FR.stints(L);
	assert.deepStrictEqual(st.map((x) => [x.driver, x.greenLaps]), [['B', 5], ['A', 4]], 'lap 6, the first of stint 2, is its non-green lap');
	assert.strictEqual(FR.stints({ laps: drv(['A', 'B', 'B', 'A']), stops: [] })[0].driver, 'B');
	assert.strictEqual(FR.stints({ laps: drv(['A', 'B', 'B', 'A', 'A', 'B']), stops: [] })[0].driver, 'A', 'a 3-3 tie goes to the first');
	assert.strictEqual(FR.stints({ laps: drv(['A', 'A', 'B', 'B']), stops: [] })[0].driver, 'A');
});

// A car whose Red Mist pit marks fall on the laps in stopAt, run for n laps.
const stopper = (no, n, stopAt, flags) => ({ no, laps: laps(n, () => 100000), stopAt, flags });
function field(cars) {
	const s = mini(cars);
	cars.forEach((c) => {
		const m = {};
		for (let k = 2; k <= c.laps.length; k++) { m[k] = { pit: c.stopAt.indexOf(k) >= 0, flag: (c.flags && c.flags[k]) || 1 }; }
		mark(s, c.no, m);
	});
	return s;
}
const tankOf = (s, no) => FR.pitCycle(s, no, [], null)[0];

test('tank: a stint under 8 laps says nothing about range; one of exactly 8 does, less its pit lap', () => {
	assert.strictEqual(tankOf(field([stopper('14', 20, [7])]), '14').why, 'No full tank seen yet.');
	const r = tankOf(field([stopper('14', 20, [8])]), '14');
	assert.strictEqual(r.why, null);
	assert.strictEqual(r.tankLaps, 7);
});

test('tank: the laps run on it count caution laps and not the pit lap', () => {
	// Stint 1 is laps 1-10 with the stop on 10; laps 4 and 5 ran under yellow.
	const r = tankOf(field([stopper('14', 20, [10], { 4: 2, 5: 2 })]), '14');
	assert.strictEqual(r.tankLaps, 9);
});

test('class range: the median over the class\'s cars of each one\'s longest tank, not the longest of all', () => {
	// Tanks of 9, 11 and 15 laps; the 9-lap car's own longest tank is raised to the class's usual, 11.
	const s = field([stopper('1', 20, [10]), stopper('2', 20, [12]), stopper('3', 20, [16])]);
	const rows = FR.pitCycle(s, '1', ['2', '3'], null);
	assert.deepStrictEqual(rows.map((r) => r.tankLaps), [11, 11, 15]);
});

// ── Road gap ────────────────────────────────────────────────────────────────

test('road gap behind us: a car that crossed after us is that far behind; one that crossed before us, a lap less that far; one at the same time is on us', () => {
	assert.strictEqual(FR.roadBehindMs(1000000, 1004000, 100000), 4000);
	assert.strictEqual(FR.roadBehindMs(1000000, 996000, 100000), 96000);
	assert.strictEqual(FR.roadBehindMs(1000000, 1000000, 100000), 0);
});

console.log(passed + ' passed');
