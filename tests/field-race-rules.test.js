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

test('tank: a stint under 8 laps says nothing about range; one of exactly 8 does, its in-lap counted', () => {
	assert.strictEqual(tankOf(field([stopper('14', 20, [7])]), '14').why, 'No full tank seen yet.');
	const r = tankOf(field([stopper('14', 20, [8])]), '14');
	assert.deepStrictEqual([r.why, r.basis, r.open], [null, 'stints', 20], 'the 8-lap tank, 12 laps into the next: due now');
	assert.strictEqual(r.tankLaps, 12, 'never shorter than the 12 laps run on this tank so far');
});

test('tank: a stint a caution stop cut short is no tank, so it cannot pull a car\'s window early', () => {
	// A 20-lap tank ended by a green stop, then a stop under yellow (laps 28-30) after 10 laps; 5 laps since.
	const r = tankOf(field([stopper('14', 35, [20, 30], { 28: 2, 29: 2, 30: 2 })]), '14');
	assert.deepStrictEqual([r.open, r.close, r.tankLaps], [50, 50, 20], 'the 20-lap tank runs out 15 laps on; the 10-lap stint says nothing');
	// The same 10-lap stint ended by a green stop is a tank, and opens the window 5 laps on.
	const g = tankOf(field([stopper('14', 35, [20, 30])]), '14');
	assert.deepStrictEqual([g.open, g.close], [40, 50]);
});

test('tank: the laps run on it count caution laps and the in-lap', () => {
	// Stint 1 is laps 1-10 with the stop on 10; laps 4 and 5 ran under yellow.
	const r = tankOf(field([stopper('14', 20, [10], { 4: 2, 5: 2 })]), '14');
	assert.strictEqual(r.tankLaps, 10);
});

test('class range: the median over the class\'s cars of each one\'s longest tank, not the longest of all', () => {
	// Tanks of 10, 12 and 16 laps; the 10-lap car's own longest tank is raised to the class's usual, 12.
	const s = field([stopper('1', 20, [10]), stopper('2', 20, [12]), stopper('3', 20, [16])]);
	const rows = FR.pitCycle(s, '1', ['2', '3'], null);
	assert.deepStrictEqual(rows.map((r) => r.tankLaps), [12, 12, 16]);
});

test('close by: the window says what set its close, its own tank, the class, a caution-ended stint or this stint', () => {
	// #1 a 10-lap green tank, #2 a 12, #3 a 16: the class range is 12, so #1's close is the class's, #3's its own.
	// #4 stopped once, under yellow, after 30 laps: no tank of its own, and 30 is past the class's 12.
	// #5 stopped under yellow after 8 laps and has run 15 since: its current stint is the longest.
	const s = field([stopper('1', 20, [10]), stopper('2', 20, [12]), stopper('3', 20, [16]),
		stopper('4', 34, [30], { 30: 2 }), stopper('5', 23, [8], { 8: 2 })]);
	const rows = FR.pitCycle(s, '1', ['3', '4', '5'], null);
	assert.deepStrictEqual(rows.map((r) => [r.car, r.closeBy, r.tankLaps]), [['1', 'class', 12], ['3', 'tank', 16], ['4', 'caution', 30], ['5', 'stint', 15]]);
});

// ── Road gap ────────────────────────────────────────────────────────────────

test('road gap behind us: a car that crossed after us is that far behind; one that crossed before us, a lap less that far; one at the same time is on us', () => {
	assert.strictEqual(FR.roadBehindMs(1000000, 1004000, 100000), 4000);
	assert.strictEqual(FR.roadBehindMs(1000000, 996000, 100000), 96000);
	assert.strictEqual(FR.roadBehindMs(1000000, 1000000, 100000), 0);
});

// ── Driver report ───────────────────────────────────────────────────────────

// Driver A runs laps 1-10 (green at 100 s; the stop on lap 10 takes 130 s), B laps 11-20 (the out-lap 120 s, then
// 99 s rising 100 ms a lap). Green flag throughout, one stop with its in-lap 10.
function twoDrivers(flagOf) {
	const ls = laps(20, (n) => {
		const a = n <= 10;
		const ms = n === 10 ? 130000 : n === 11 ? 120000 : a ? 100000 : 99000 + (n - 12) * 100;
		return { lap: n, lapMs: ms, green: n !== 10 && n !== 11, pit: n === 10, flag: flagOf ? flagOf(n) : 'G', driver: a ? 'A' : 'B' };
	});
	return { laps: ls, stops: [{ lap: 10, lastLap: 10 }] };
}

test('driver report: each driver\'s green pace, best 5, spread and fall-off over the stints they drove, in order of first lap', () => {
	const r = FR.driverReport(twoDrivers(), null, '');
	assert.deepStrictEqual(r.drivers.map((d) => d.driver), ['A', 'B']);
	const [a, b] = r.drivers;
	assert.deepStrictEqual([a.laps, a.driveMs, a.stints, a.greenLaps, a.greenMs, a.best5Ms, a.iqrMs, a.falloffMsPerLap], [10, 1030000, 1, 9, 100000, 100000, 0, 0]);
	assert.deepStrictEqual([b.laps, b.stints, b.greenLaps, b.greenMs, b.best5Ms, b.iqrMs, b.falloffMsPerLap], [10, 1, 9, 99400, 99200, 400, 100]);
	assert.strictEqual(b.driveMs, 120000 + 99000 * 9 + 100 * 36);
});

test('driver report: Pit in and Pit out are the stop\'s laps less the driver\'s own green pace', () => {
	const [a, b] = FR.driverReport(twoDrivers(), null, '').drivers;
	assert.deepStrictEqual([a.inLaps, a.inLapMs, a.inLossMs, a.outLaps, a.outLapMs, a.outLossMs], [1, 130000, 30000, 0, null, null]);
	assert.deepStrictEqual([b.inLaps, b.inLapMs, b.inLossMs, b.outLaps, b.outLapMs, b.outLossMs], [0, null, null, 1, 120000, 20600]);
});

test('driver report: the whole car\'s figures, the fall-off the median of its stints\'', () => {
	const c = FR.driverReport(twoDrivers(), null, '').car;
	assert.deepStrictEqual([c.laps, c.stints, c.greenLaps, c.greenMs, c.best5Ms, c.iqrMs, c.falloffMsPerLap], [20, 2, 18, 99900, 99200, 575, 50]);
	assert.deepStrictEqual([c.inLaps, c.inLapMs, c.inLossMs, c.outLaps, c.outLapMs, c.outLossMs], [1, 130000, 30000, 1, 120000, 20600]);
});

test('driver report: a stop with a caution flag on its in-lap or out-lap, or a lap missing, is not a green-flag stop', () => {
	const yellowOut = FR.driverReport(twoDrivers((n) => (n === 11 ? 'Y' : 'G')), null, '').car;
	assert.deepStrictEqual([yellowOut.inLaps, yellowOut.outLaps], [0, 0]);
	const yellowIn = FR.driverReport(twoDrivers((n) => (n === 10 ? 'Y' : 'G')), null, '').car;
	assert.strictEqual(yellowIn.inLaps, 0);
	const L = twoDrivers();
	L.laps = L.laps.filter((x) => x.lap !== 11);
	assert.strictEqual(FR.driverReport(L, null, '').car.inLaps, 0, 'no out-lap, no stop');
	// The stop's first lap counts too: a two-lap stop with the first under yellow.
	const two = twoDrivers((n) => (n === 9 ? 'Y' : 'G'));
	two.stops = [{ lap: 9, lastLap: 10 }];
	assert.strictEqual(FR.driverReport(two, null, '').car.inLaps, 0);
});

test('driver report: best 5 needs 5 green laps in a row by lap number; the spread needs 4 green laps', () => {
	const L = { laps: [1, 2, 3, 4, 6].map((n) => ({ lap: n, lapMs: n === 6 ? 50000 : 100000, green: true, pit: false, flag: 'G', driver: 'A' })), stops: [] };
	const r = FR.driverReport(L, null, '').drivers[0];
	assert.strictEqual(r.best5Ms, null, 'laps 1-4 and 6 are not 5 in a row');
	assert.strictEqual(r.iqrMs, FR.driverReport(L, null, '').car.iqrMs);
	assert.strictEqual(r.iqrMs, 0, 'five green laps: both quartiles are 100000');
	const four = { laps: laps(4, (n) => ({ lap: n, lapMs: 100000 + n * 1000, green: true, pit: false, flag: 'G', driver: 'A' })), stops: [] };
	assert.strictEqual(FR.driverReport(four, null, '').car.iqrMs, 1500, 'four green laps are enough');
	const three = { laps: four.laps.slice(0, 3), stops: [] };
	assert.strictEqual(FR.driverReport(three, null, '').car.iqrMs, null);
	const gapGreen = { laps: laps(6, (n) => ({ lap: n, lapMs: 100000, green: n !== 3, pit: false, flag: 'G', driver: 'A' })), stops: [] };
	assert.strictEqual(FR.driverReport(gapGreen, null, '').car.best5Ms, null, 'a lap that is not green breaks the run');
});

test('driver report: a lap with no driver is worked against the car\'s green pace', () => {
	const L = { laps: laps(12, (n) => ({ lap: n, lapMs: n === 6 ? 130000 : 100000, green: n !== 6, pit: n === 6, flag: 'G', driver: n >= 11 ? 'B' : null })), stops: [{ lap: 6, lastLap: 6 }] };
	const c = FR.driverReport(L, null, '').car;
	assert.deepStrictEqual([c.inLaps, c.inLossMs], [1, 30000]);
});

test('sheetLaps: only a run lap counts: not a pace row, a predicted one, lap 0, or one with no time; a time sent as text is read', () => {
	const row = (extra) => Object.assign({ raceLap: 5, flag: 'G', lap_ms: 100000, driver_person_id: 'a', isPit: false }, extra);
	const lapsOf1 = (extra) => FR.sheetLaps([row(extra)]).laps.map((x) => [x.lap, x.lapMs]);
	assert.deepStrictEqual(lapsOf1({}), [[5, 100000]]);
	assert.deepStrictEqual(lapsOf1({ lap_ms: '95000' }), [[5, 95000]]);
	[{ isPace: true }, { predicted: true }, { raceLap: 0 }, { raceLap: -1 }, { lap_ms: 0 }, { lap_ms: -5 }, { lap_ms: '' }, { lap_ms: null }, { lap_ms: undefined }].forEach((e) => {
		assert.deepStrictEqual(lapsOf1(e), [], JSON.stringify(e));
	});
	assert.strictEqual(FR.sheetLaps([row({ driver_person_id: undefined })]).laps[0].driver, null);
	// A pit row that is not run still makes the next lap an out-lap.
	const L = FR.sheetLaps([row({ raceLap: 4, isPit: true, predicted: true }), row({ raceLap: 5 })]);
	assert.strictEqual(L.laps[0].afterPit, true);
	assert.deepStrictEqual(L.stops, [], 'but it is no stop');
	assert.deepStrictEqual(FR.sheetLaps(null), { laps: [], stops: [] });
});

test('class reference: the median of the quickest cars with 10 green laps or more; no such car, none', () => {
	const ref = (n) => FR.driverReport({ laps: [], stops: [] }, closingPair(n, 120200), '979').classRef;
	assert.strictEqual(ref(10), null, '9 green laps each');
	const r = ref(11);
	assert.deepStrictEqual([r.cls, r.cars, r.greenLaps, r.greenMs, r.laps, r.inLaps, r.inLapMs], ['GT4', ['14', '979'], 10, 99500, 11, 0, null]);
	assert.strictEqual(FR.driverReport({ laps: [], stops: [] }, closingPair(11, 120200), 'nobody').classRef, null);
});

test('another car\'s driver: the first driver named counts; an unknown driver or car is nothing', () => {
	const s = closingPair(12, 120200);
	mark(s, '14', { 2: { driver: 'D1' }, 3: { driver: 'D1' }, 4: { driver: 'D2' } });
	const d = FR.otherDriver(s, '14', 'D1');
	assert.deepStrictEqual([d.driver, d.car, d.laps], ['D1', '14', 2]);
	assert.strictEqual(FR.otherDriver(s, '14', 'D2').laps, 1);
	assert.strictEqual(FR.otherDriver(s, '14', 'D9'), null);
	assert.strictEqual(FR.otherDriver(s, '99', 'D1'), null);
});

// ── Cars closing ────────────────────────────────────────────────────────────

// We run 100 s laps and finish 10 of them at 1,000,000 ms; car X runs 98 s laps and crossed the line at us + xAt ms.
const U = 1000000;
const behind = (xAt, pace) => mini([{ no: '979', laps: laps(10, () => 100000) }, { no: 'X', laps: laps(10, (k) => (k === 1 ? U + xAt - (pace || 98000) * 9 : pace || 98000)) }]);
const closeRows = (xAt, now, pace) => FR.closing(behind(xAt, pace), '979', now).cars.map((c) => [c.roadS, c.closingS, c.lapsToContact, c.contactS, c.level]);

test('cars closing: seconds to contact at our pace, red under 10 s, amber under 30 s, nothing beyond a lap', () => {
	assert.deepStrictEqual(closeRows(1500), [[1.5, 2, 0.75, 75, null]]);
	assert.deepStrictEqual(closeRows(150), [[0.15, 2, 0.075, 7.5, 'red']]);
	assert.deepStrictEqual(closeRows(200)[0].slice(3), [10, 'amber'], 'exactly 10 s is amber');
	assert.deepStrictEqual(closeRows(500)[0].slice(3), [25, 'amber']);
	assert.deepStrictEqual(closeRows(600)[0].slice(3), [30, null], 'exactly 30 s is not amber');
	assert.deepStrictEqual(closeRows(2000), [[2, 2, 1, 100, null]], 'a lap away is still in');
	assert.deepStrictEqual(closeRows(2001), []);
});

test('cars closing: a car that crossed before us is a lap less behind, and runs on the clock since its crossing', () => {
	assert.deepStrictEqual(closeRows(-97000), [[1, 2, 0.5, 50, null]]);
	// 10 s on from a crossing 0.2 s after ours the gap has closed up by 10 s x 2 s a lap / 100 s: 0.2 - 0.196.
	assert.deepStrictEqual(closeRows(200, U + 200 + 9800).map((r) => Math.round(r[0] * 1e6) / 1e6), [0.004]);
	assert.deepStrictEqual(closeRows(200, U + 200 + 10000), [[0, 2, 0, 0, 'red']], 'right on us');
});

test('cars closing: a car not seen at the line for over a lap and a half is not on the road; one at exactly that is', () => {
	assert.strictEqual(closeRows(-96000, U + 51000).length, 1);
	assert.strictEqual(closeRows(-96000, U + 51001).length, 0);
});

test('cars closing: only cars quicker than us; the same pace, or none, is not closing', () => {
	assert.deepStrictEqual(closeRows(0, null, 100000), []);
	assert.deepStrictEqual(closeRows(1500, null, 101000), []);
});

test('cars closing: hidden with nothing to say when our car is not in the timing; the strip lists the nearest first', () => {
	assert.strictEqual(FR.closing(null, '979', 0).hidden, true);
	assert.strictEqual(FR.closing(behind(1500), 'nobody', 0).hidden, true);
	const two = mini([{ no: '979', laps: laps(10, () => 100000) }, { no: 'A', laps: laps(10, (k) => (k === 1 ? U + 800 - 98000 * 9 : 98000)) }, { no: 'B', laps: laps(10, (k) => (k === 1 ? U + 300 - 97000 * 9 : 97000)) }]);
	assert.deepStrictEqual(FR.closing(two, '979', null).cars.map((c) => c.car), ['B', 'A']);
});

// ── Pace call and Battle ────────────────────────────────────────────────────

const rep = (n, x) => Array.from({ length: n }, () => x);
// Us at 100 s a lap on 5 green laps; them at 98 s: 2 s a lap quicker, no spread. gapS > 0: they are behind us.
const pc = (extra) => FR.paceCall(Object.assign({ gapS: 10, gapLaps: 0, ourLaps: 50, ourGreenS: rep(5, 100), theirGreenS: rep(5, 98), raceLaps: 200, lapsLeft: null }, extra));

test('paceCall: laps apart are said in words, singular or plural, whichever way', () => {
	assert.deepStrictEqual(pc({ gapLaps: -1 }).reasons, ['They are 1 lap ahead: no call.']);
	assert.deepStrictEqual(pc({ gapLaps: 1 }).reasons, ['We are 1 lap ahead: no call.']);
	assert.deepStrictEqual(pc({ gapLaps: 2 }).reasons, ['We are 2 laps ahead: no call.']);
	assert.strictEqual(pc({ gapLaps: -2 }).reasons[0], 'They are 2 laps ahead: no call.');
});

test('paceCall: a gap of 0 is behind us (holding is Safe); a gap just ahead of us has no call', () => {
	const same = rep(5, 100);
	assert.deepStrictEqual([pc({ gapS: 0, theirGreenS: same }).kind, pc({ gapS: 0, theirGreenS: same }).call], ['holding', 'safe']);
	assert.deepStrictEqual([pc({ gapS: -0.0001, theirGreenS: same }).kind, pc({ gapS: -0.0001, theirGreenS: same }).call], ['holding', null]);
});

test('paceCall: the window of laps is told with the race length: short race, a full 10, or not known', () => {
	const why = (extra) => pc(extra).reasons.filter((t) => /^Mean of the/.test(t))[0];
	assert.strictEqual(why({ raceLaps: 100 }), 'Mean of the last 10 green laps of this stint (about 100 laps).');
	assert.strictEqual(why({ raceLaps: 50 }), 'Mean of the last 5 green laps of this stint (short race, about 50 laps).');
	assert.strictEqual(why({ raceLaps: 49.4 }), 'Mean of the last 5 green laps of this stint (short race, about 49 laps).');
	assert.strictEqual(why({ raceLaps: 49.6 }), 'Mean of the last 5 green laps of this stint (short race, about 50 laps).');
	assert.strictEqual(why({ raceLaps: null }), 'Mean of the last 10 green laps of this stint (race length not known).');
	assert.strictEqual(why({ raceLaps: 0 }), 'Mean of the last 10 green laps of this stint (race length not known).');
});

test('paceCall: settling says whose laps are short, in the singular for one; 3 each is enough', () => {
	const t = (ours, theirs) => pc({ ourGreenS: rep(ours, 100), theirGreenS: rep(theirs, 98) });
	assert.strictEqual(t(2, 5).reasons[0], 'Settling: we have 2 green laps this stint, 3 needed.');
	assert.strictEqual(t(1, 5).reasons[0], 'Settling: we have 1 green lap this stint, 3 needed.');
	assert.strictEqual(t(3, 2).reasons[0], 'Settling: they have 2 green laps this stint, 3 needed.');
	assert.strictEqual(t(5, 1).reasons[0], 'Settling: they have 1 green lap this stint, 3 needed.');
	assert.strictEqual(t(3, 3).kind, 'closing');
});

test('paceCall: with no spread the edge is 0 sigma for none and infinite either way for any', () => {
	assert.strictEqual(pc({ theirGreenS: rep(5, 100) }).z, 0);
	assert.strictEqual(pc({}).z, Infinity);
	assert.strictEqual(pc({ theirGreenS: rep(5, 102) }).z, -Infinity);
});

test('paceCall: the lap we catch them on is the next whole one, a hair of float noise forgiven', () => {
	const lap = (gapS) => pc({ gapS }).catchLap;
	assert.strictEqual(lap(8.6), 55, '4.3 laps on from lap 50');
	assert.strictEqual(lap(10.000000001), 55, '5 laps and a billionth');
	assert.strictEqual(lap(8.0001), 55, '4.00005 laps is lap 55');
	assert.strictEqual(lap(10), 55);
	assert.strictEqual(pc({ ourLaps: null }).catchLap, null);
});

test('paceCall: the catch is said to a tenth of a lap under 10, whole laps from 10', () => {
	const said = (gapS) => pc({ gapS }).reasons.filter((t) => /^Gap/.test(t))[0];
	assert.strictEqual(said(9), 'Gap 9.0 s: they catch us in 4.5 laps.');
	assert.strictEqual(said(19.8), 'Gap 19.8 s: they catch us in 9.9 laps.');
	assert.strictEqual(said(20), 'Gap 20.0 s: they catch us in 10 laps.');
	assert.strictEqual(said(30), 'Gap 30.0 s: they catch us in 15 laps.');
	assert.strictEqual(said(24.8), 'Gap 24.8 s: they catch us in 12 laps.');
	assert.strictEqual(said(25.2), 'Gap 25.2 s: they catch us in 13 laps.');
});

test('callOf: a stop-adjusted picture speaks only when the pace call does not, and only for a gap over 0', () => {
	const hold = { kind: 'holding', call: null };
	assert.strictEqual(FR.callOf(hold, 0, true), null);
	assert.strictEqual(FR.callOf(hold, 5, true).kind, 'pit-gain');
	assert.strictEqual(FR.callOf({ kind: 'holding', call: 'safe' }, 0, false).kind, 'safe');
	assert.strictEqual(FR.callOf({ kind: 'holding', call: 'safe' }, -5, false).kind, 'net-rival');
	assert.strictEqual(FR.callOf({ kind: 'closing', call: 'defend' }, -5, false).kind, 'defend');
	assert.strictEqual(FR.callOf({ kind: 'lapped', call: null }, 5, true), null);
});

test('paceCallText: the catch lap is told only for a car closing, either way', () => {
	assert.strictEqual(FR.paceCallText({ kind: 'closing', rateS: 1.5, catchLap: 55 }), '▲ 1.5 s/lap faster · catches us L55');
	assert.strictEqual(FR.paceCallText({ kind: 'closing-in', rateS: 2, catchLap: 55 }), '▼ 2.0 s/lap slower · we catch them L55');
	assert.strictEqual(FR.paceCallText({ kind: 'pulling-away', rateS: 1.5, catchLap: 55 }), '▲ 1.5 s/lap faster');
	assert.strictEqual(FR.paceCallText({ kind: 'dropping-back', rateS: 1.5, catchLap: 55 }), '▼ 1.5 s/lap slower');
});

// Us (979) at 100 s a lap; B 15 s behind us at 98 s a lap; A 12 s ahead at 101 s a lap; D level with us at our pace.
const carAt = (no, xAt, pace) => ({ no, laps: laps(10, (k) => (k === 1 ? U + xAt - pace * 9 : pace)) });
const field3 = () => mini([{ no: '979', laps: laps(10, () => 100000) }, carAt('B', 15000, 98000), carAt('A', -12000, 101000), carAt('D', 0, 100000)]);

test('battle: our car first, then the set in its order, each with its gap, last lap, stops and pace; cars not there, and our own again, left out', () => {
	const b = FR.battle(field3(), '979', ['B', 'A', 'nobody', '979', 'D'], { lapsLeft: 100, raceLaps: 110 });
	assert.deepStrictEqual(b.rows.map((r) => r.car), ['979', 'B', 'A', 'D']);
	const [us, B, A] = b.rows;
	assert.deepStrictEqual([us.us, us.gapS, us.gapLaps, us.pace, us.callout], [true, 0, 0, null, null]);
	assert.deepStrictEqual([B.gapS, B.lastS, B.paceS, B.stops, B.sinceStop, B.sinceKnown, B.name, B.cls], [15, 98, 98, 0, 10, true, 'Car B', 'GT4']);
	assert.deepStrictEqual([A.gapS, A.lastS, A.paceS, A.pace.kind, A.callout.kind], [-12, 101, 101, 'closing-in', 'push']);
	assert.deepStrictEqual([B.pace.kind, B.callout.kind], ['closing', 'defend']);
	assert.deepStrictEqual(b.rows.map((r) => r.driver), [null, null, null, null]);
	assert.deepStrictEqual(FR.battle(null, '979', []).rows, []);
	assert.deepStrictEqual(FR.battle(field3(), 'nobody', []).rows, []);
});

test('battle: the driver is the one Red Mist names on the car\'s last lap', () => {
	const s = field3();
	mark(s, 'B', { 9: { driver: 'D0' }, 10: { driver: 'D1' } });
	assert.strictEqual(FR.battle(s, '979', ['B']).rows[1].driver, 'D1');
});

test('battle: the race length is the laps left on top of our laps when it is not given; a car level with us is behind us', () => {
	const b = FR.battle(field3(), '979', ['B', 'D'], { lapsLeft: 20 });
	assert.strictEqual(b.rows[1].pace.window, 3, '30 laps is a window of 3');
	const D = b.rows[2];
	assert.deepStrictEqual([D.gapS, D.pace.kind, D.pace.call], [0, 'holding', 'safe']);
	assert.strictEqual(FR.battle(field3(), '979', ['B'], { lapsLeft: 20, raceLaps: 400 }).rows[1].pace.window, 10, 'the race length given wins');
});

test('battle: after everyone\'s stops, a holding car ahead that ends behind us gains in the pits, and one behind that ends ahead is a net rival', () => {
	const s = mini([{ no: '979', laps: laps(10, () => 100000) }, carAt('B', 15000, 100000), carAt('A', -12000, 100000)]);
	const call = (rivals) => FR.battle(s, '979', ['B', 'A'], { lapsLeft: 100, raceLaps: 110, rivals }).rows.slice(1).map((r) => r.callout && r.callout.kind);
	assert.deepStrictEqual(call([]), ['safe', null]);
	assert.deepStrictEqual(call([{ car: 'A', projDeltaS: 5 }, { car: 'B', projDeltaS: -5 }]), ['net-rival', 'pit-gain']);
	assert.deepStrictEqual(call([{ car: 'A', projDeltaS: 0 }, { car: 'B', projDeltaS: 0 }]), ['safe', null], 'level at the flag is no call');
	assert.deepStrictEqual(call([{ car: 'A', projDeltaS: 'x' }]), ['safe', null]);
	const level = mini([{ no: '979', laps: laps(10, () => 100000) }, carAt('D', 0, 100000)]);
	assert.strictEqual(FR.battle(level, '979', ['D'], { lapsLeft: 100, rivals: [{ car: 'D', projDeltaS: -5 }] }).rows[1].callout.kind, 'net-rival', 'a car level with us is behind us');
});

test('battle: the horizon is our next stop when the window is ahead, the close of an open window, and none when it is overdue', () => {
	const call = (ourWindow) => { const r = FR.battle(field3(), '979', ['B'], { lapsLeft: 100, raceLaps: 110, ourWindow }).rows[1]; return [r.pace.horizon && r.pace.horizon.source, r.pace.horizon && r.pace.horizon.laps, r.callout.kind]; };
	assert.deepStrictEqual(call({ earliest: 15, latest: 20 }), ['our stop', 5, 'safe'], 'B catches us in 7.5 laps, after our stop in 5');
	assert.deepStrictEqual(call({ earliest: 8, latest: 12 }), ['our stop', 2, 'safe'], 'open: to its close');
	assert.deepStrictEqual(call({ earliest: 5, latest: 9 }), ['finish', 100, 'defend'], 'overdue: no horizon from it');
	assert.deepStrictEqual(call(null), ['finish', 100, 'defend']);
});

// ── Pit ghost ───────────────────────────────────────────────────────────────

test('pit ghost: a stop of 45 s drops us to 4th of 5; once the rivals due to stop have, to the place they leave us', () => {
	// Gaps to us: A -30 s, B +20 s, C +70 s, D -60 s.
	const s = mini([{ no: '979', laps: laps(10, () => 100000) }, carAt('A', -30000, 100000), carAt('B', 20000, 100000), carAt('C', 70000, 100000), carAt('D', -60000, 100000)]);
	const due = (car, extra) => Object.assign({ car, us: false, stopsLeftEst: 1, stintLapsTypical: 30, lapsSinceStop: 22, stopLossS: 40 }, extra);
	const g = (rivals) => FR.ghost(s, '979', 45000, rivals);
	assert.strictEqual(g([]).now.position, 4);
	assert.strictEqual(g([]).afterDue, null);
	assert.deepStrictEqual(g([due('B')]).afterDue, { position: 3, due: ['B'], lossMs: { B: 40000 } }, 'B stops for 40 s and is then 60 s behind us');
	assert.strictEqual(g([due('B', { lapsSinceStop: 20 })]).afterDue.position, 3, 'due in exactly 10 laps');
	assert.strictEqual(g([due('B', { lapsSinceStop: 19 })]).afterDue, null, 'due in 11');
	[{ us: true }, { stopsLeftEst: 0 }, { stintLapsTypical: 0 }, { stopLossS: 0 }, { stopsLeftEst: -1 }, { stintLapsTypical: -5 }, { stopLossS: -40 }].forEach((e) => {
		assert.strictEqual(g([due('B', e)]).afterDue, null, JSON.stringify(e));
	});
	assert.strictEqual(g([due('Z')]).afterDue, null, 'a car not in the session');
	assert.deepStrictEqual(FR.ghost(s, 'nobody', 45000, []), { now: null, afterDue: null });
});

// ── Crossing order ──────────────────────────────────────────────────────────

test('crossing order: newest first, each car\'s place as it crossed and the places gained on the lap, null on lap 1', () => {
	// us 100, 100, 100 s laps: crosses at 100, 200, 300. A: 90, 115, 100: 90, 205, 305. B: 105, 90, 90: 105, 195, 285.
	const s = mini([{ no: '979', laps: [100000, 100000, 100000] }, { no: 'A', laps: [90000, 115000, 100000] }, { no: 'B', laps: [105000, 90000, 90000] }]);
	const o = FR.crossingOrder(s, '979', ['A']);
	assert.deepStrictEqual(o.rows.map((r) => [r.car, r.role, r.lap, r.totalMs, r.position, r.change]), [
		['A', 'set', 3, 305000, 3, 0], ['979', 'us', 3, 300000, 2, 0], ['B', 'other', 3, 285000, 1, 0],
		['A', 'set', 2, 205000, 3, -2], ['979', 'us', 2, 200000, 2, 0], ['B', 'other', 2, 195000, 1, 2],
		['B', 'other', 1, 105000, 3, null], ['979', 'us', 1, 100000, 2, null], ['A', 'set', 1, 90000, 1, null]]);
	assert.deepStrictEqual(o.rows.map((r) => r.classPosition), o.rows.map((r) => r.position), 'one class');
	assert.strictEqual(o.rows[0].classChange, 0);
	assert.strictEqual(FR.crossingOrder(s, '979', [], 4).rows.length, 4);
});

test('crossing order: cars crossing together share a place; the last 20 crossings by default; a pit lap is marked', () => {
	const tie = mini([{ no: '979', laps: [100000, 100000] }, { no: 'A', laps: [100000, 100000] }]);
	assert.deepStrictEqual(FR.crossingOrder(tie, '979', []).rows.map((r) => r.position), [1, 1, 1, 1]);
	const big = mini([{ no: '979', laps: laps(9, () => 100000) }, { no: 'A', laps: laps(9, () => 101000) }, { no: 'B', laps: laps(9, () => 102000) }]);
	mark(big, 'A', { 5: { pit: true } });
	assert.strictEqual(FR.crossingOrder(big, '979', []).rows.length, 20);
	assert.deepStrictEqual(FR.crossingOrder(big, '979', [], 30).rows.filter((r) => r.pit).map((r) => [r.car, r.lap]), [['A', 5]]);
});

// ── Field map ───────────────────────────────────────────────────────────────

test('field map: cars with a fix, the rest first and ours last; classes, ours first, with every car counted; those without a fix listed', () => {
	const s = mini([{ no: '979', laps: [100000] }, { no: 'A', laps: [100000] }, { no: 'B', laps: [100000] }, { no: 'C', laps: [100000] }]);
	s.classes = { 1: 'GT4', 2: 'GTO' };
	s.byNumber('A').classId = '2';
	const put = (n, lat, lon, extra) => Object.assign(s.byNumber(n), { lat, lon }, extra || {});
	put('979', 30.1, -97.6, { speedMph: 80 }); put('A', 30.2, -97.7); put('B', 30.3, -97.5, { stale: true, speedMph: 0 });
	const m = FR.fieldMap(s, '979', ['A']);
	assert.deepStrictEqual(m.cars.map((c) => [c.car, c.role, c.classIndex, c.cls, c.speedMph, c.stale]), [
		['B', 'other', 0, 'GT4', 0, true], ['A', 'set', 1, 'GTO', null, false], ['979', 'us', 0, 'GT4', 80, false]]);
	assert.deepStrictEqual(m.classes, [{ id: '1', name: 'GT4', index: 0, count: 3 }, { id: '2', name: 'GTO', index: 1, count: 1 }]);
	assert.deepStrictEqual(m.noGps, ['C']);
	s.classes = {};
	assert.deepStrictEqual(FR.fieldMap(s, '979', []).classes.map((c) => c.name), ['1', '2'], 'a class with no name is its id');
});

// ── Laps, projection, windows and the head-to-head: the rest of the guards ──

test('laps: a car first seen on lap 6 counts its laps since the stop from there and does not know; a car with no laps knows nothing', () => {
	const s = mini([{ no: '979', laps: laps(10, () => 100000) }, { no: 'E', laps: [] }]);
	s.byNumber('979').crossings = s.byNumber('979').crossings.filter((x) => x.lap >= 6);
	const L = FR.laps(s, '979');
	assert.deepStrictEqual([L.sinceStop, L.sinceKnown, L.stopCount, L.source], [5, false, 0, 'inferred']);
	const E = FR.laps(s, 'E');
	assert.deepStrictEqual([E.sinceStop, E.sinceKnown, E.stopCount], [null, false, 0]);
});

test('laps: Red Mist\'s own stop count stands once it has marked laps; its source is Red Mist when the session says so', () => {
	const marked = mini([{ no: '979', laps: laps(10, () => 100000) }]);
	mark(marked, '979', { 2: { pit: false } });
	marked.byNumber('979').pitCount = 3;
	assert.deepStrictEqual([FR.laps(marked, '979').stopCount, FR.laps(marked, '979').source], [3, 'redmist']);
	const unmarked = mini([{ no: '979', laps: laps(10, () => 100000) }]);
	unmarked.byNumber('979').pitCount = 3;
	assert.deepStrictEqual([FR.laps(unmarked, '979').stopCount, FR.laps(unmarked, '979').source], [0, 'inferred'], 'a count with no marks is not Red Mist\'s');
	unmarked.source = 'redmist';
	assert.strictEqual(FR.laps(unmarked, '979').source, 'redmist');
	const nan = mini([{ no: '979', laps: laps(10, () => 100000) }]);
	mark(nan, '979', { 2: { pit: false } });
	nan.byNumber('979').pitCount = NaN;
	assert.strictEqual(FR.laps(nan, '979').stopCount, 0);
});

test('stint table: each car\'s class', () => {
	assert.deepStrictEqual(FR.stintTable(closingPair(10, 120200), '979', ['14']).map((r) => [r.car, r.cls, r.us]), [['979', 'GT4', true], ['14', 'GT4', false]]);
});

test('class choices: a car whose history does not reach our lap is listed after those that do', () => {
	const s = closingPair(10, 120200);
	const far = mini([{ no: '979', laps: laps(10, () => 100000) }, { no: 'N', laps: laps(10, (k) => (k === 1 ? 160000 : 100000)) }, { no: 'A', laps: laps(5, () => 100000) }]);
	assert.deepStrictEqual(FR.classChoices(far, '979').map((c) => [c.car, c.gapMs]), [['N', 60000], ['A', null]]);
	assert.strictEqual(FR.classChoices(s, '979')[0].car, '14');
});

test('projection: it needs 2 laps at least, and takes only the number asked for', () => {
	const g = (n, o) => FR.gapSeries(closingPair(n, 120200), '979', '14', o);
	assert.strictEqual(g(12, { projectionLaps: 1 }).projection, null);
	assert.deepStrictEqual([g(12, { projectionLaps: 2 }).projection.laps, g(12, { projectionLaps: 2 }).projection.msPerLap], [2, -1000]);
});

test('trend: a lap after a missing one carries no gain and is not counted in it', () => {
	const s = closingPair(12, 120200);
	s.byNumber('979').history = s.byNumber('979').history.filter((h) => h.laps !== 11);
	assert.strictEqual(FR.gapSeries(s, '979', '14').trendMsPerLap, -1000);
});

test('pit cycle: with no earliest on the sheet the window opens at its latest; the car\'s run on its tank so far is taken off its range', () => {
	const s = mini([{ no: '979', laps: laps(10, () => 100000) }]);
	[undefined, null].forEach((e) => {
		const r = FR.pitCycle(s, '979', [], { earliest: e, latest: 20 })[0];
		assert.deepStrictEqual([r.open, r.close, r.basis], [20, 20, 'fuel']);
	});
	const r = FR.pitCycle(s, '979', [], { earliest: 15, latest: 20 })[0];
	assert.deepStrictEqual([r.startMs, r.endMs, r.cls], [U + 5 * 100000, U + 11 * 100000, 'GT4']);
	const f = field([stopper('14', 14, [10])]);
	const t = tankOf(f, '14');
	assert.deepStrictEqual([t.open, t.close, t.tankLaps], [20, 20, 10], 'a 10-lap tank (its in-lap counted), 4 laps into the next');
	const none = tankOf(field([stopper('14', 5, [])]), '14');
	assert.deepStrictEqual([none.close, none.startMs, none.endMs], [null, null, null]);
});

test('head to head: the source is Red Mist if either car has it; only the laps both have are rows', () => {
	assert.strictEqual(FR.headToHead(closingPair(10, 120200), '979', '14').source, 'inferred');
	const s = closingPair(10, 120200);
	mark(s, '14', { 2: { pit: false } });
	assert.strictEqual(FR.headToHead(s, '979', '14').source, 'redmist');
	const gap = closingPair(10, 120200);
	gap.byNumber('14').crossings = gap.byNumber('14').crossings.filter((x) => x.lap !== 5);
	assert.deepStrictEqual(FR.headToHead(gap, '979', '14').rows.map((r) => r.lap), [1, 2, 3, 4, 6, 7, 8, 9, 10]);
});

test('paceCall: one lap short for the car with exactly 3 reads in the singular', () => {
	assert.strictEqual(pc({ ourGreenS: rep(3, 100), theirGreenS: rep(1, 98) }).reasons[0], 'Settling: they have 1 green lap this stint, 3 needed.');
});

test('cars closing: each car carries its class', () => {
	assert.strictEqual(FR.closing(behind(1500), '979', null).cars[0].cls, 'GT4');
});

test('catch points: where on the lap each reaches us, wrapped past the line; our place from timing is held within the lap', () => {
	const s = behind(1500);
	const gps = FR.catchPoints(s, '979', null, 0.9);
	assert.deepStrictEqual([gps.from, gps.ourFrac], ['gps', 0.9]);
	assert.ok(Math.abs(gps.points[0].frac - 0.65) < 1e-9, 'the 75 s to contact on a 100 s lap, from 0.9: 1.65');
	assert.strictEqual(FR.catchPoints(s, '979', U + 150000, null).ourFrac, 0.999, 'never a whole lap on');
	assert.strictEqual(FR.catchPoints(s, '979', U - 5000, null).ourFrac, 0, 'never before the line');
	assert.strictEqual(FR.catchPoints(s, '979', U + 50000, null).from, 'timing');
});

console.log(passed + ' passed');
