// Tests for public/js/stop-records-core.js on Race 2 of the demo (5 stops). Run: node tests/stop-records.test.js
const assert = require('assert');
const S = require('../public/js/strategy-engine.js');
const SR = require('../public/js/stop-records-core.js');
const fixture = require('./fixtures/stops-race2.json');

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const clone = (x) => JSON.parse(JSON.stringify(x));
function records(edit, opts) {
	const d = clone(fixture);
	if (edit) { edit(d); }
	const r = S.forecast(d.plan, d.laps);
	return SR.stopRecords(r.rows, r.summary.runs, Object.assign({ records: d.runs }, opts));
}
const byLap = (list, lap) => list.find((x) => x.lap === String(lap));
// Driver ids by their last four characters.
const tail = (x) => (x || '').slice(-4);
test('five stops, newest first, numbered 1 to 5 at laps 12, 41, 65, 92, 103', () => {
	const list = records();
	assert.deepStrictEqual(list.map((x) => x.kind), ['stop', 'stop', 'stop', 'stop', 'stop']);
	assert.deepStrictEqual(list.map((x) => x.no), [5, 4, 3, 2, 1]);
	assert.deepStrictEqual(list.map((x) => x.lap), ['103', '92', '65', '41', '12']);
});

test('driver in is the lap before the stop, driver out is the pit row', () => {
	const list = records();
	assert.deepStrictEqual(list.map((x) => [x.no, tail(x.driverIn), tail(x.driverOut)]).reverse(),
		[[1, '7b1a', '7b1a'], [2, '7b1a', '0185'], [3, '0185', '0185'], [4, '0185', '23a7'], [5, '23a7', '23a7']]);
});

test('stationary seconds are each stop\'s own time', () => {
	const list = records();
	assert.deepStrictEqual(list.map((x) => x.stationaryS).reverse(), [48.894, 106.933, 186.964, 76.973, 64.049]);
});

test('no stationary time says why, and is not zero', () => {
	const list = records((d) => { d.laps.filter((l) => l.is_pit).forEach((l) => { l.stop_ms = l.seq === 94 ? 0 : null; }); });
	list.forEach((x) => { assert.strictEqual(x.stationaryS, null); assert.ok(x.stationaryWhy); });
});

test('flag follows the pit lap: G is green, GY, YG are caution', () => {
	const list = records();
	assert.deepStrictEqual(list.map((x) => [x.no, x.flag.caution, x.flag.raw]).reverse(),
		[[1, true, 'GY'], [2, false, 'G'], [3, true, 'YG'], [4, true, 'GY'], [5, true, 'YG']]);
	const red = records((d) => { d.laps.find((l) => l.seq === 43).flag = 'R'; });
	assert.strictEqual(byLap(red, 41).flag.caution, true);
	const cleared = records((d) => { d.laps.find((l) => l.seq === 14).flag = 'G'; });
	assert.strictEqual(byLap(cleared, 12).flag.caution, false);
});

// Red Mist's pit report for car 979, Race 2 (tests/fixtures: Exports/GetPitStops): the in-lap's own entry is the
// pit lane line crossing (a few seconds); the stop's entry has the pit lane time.
const official = [
	{ lap: 12, endLap: 12, inMs: null, outMs: null, durationMs: 73000 },
	{ lap: 40, endLap: 40, inMs: 1796572937000, outMs: 1796572939726, durationMs: 2726 },
	{ lap: 41, endLap: 41, inMs: null, outMs: null, durationMs: 137000 },
	{ lap: 64, endLap: 64, inMs: 1796577112000, outMs: 1796577117261, durationMs: 5261 },
	{ lap: 65, endLap: 65, inMs: null, outMs: null, durationMs: 219000 },
	{ lap: 91, endLap: 91, inMs: 1796581555000, outMs: 1796581557956, durationMs: 2956 },
	{ lap: 92, endLap: 92, inMs: null, outMs: null, durationMs: 107000 },
	{ lap: 102, endLap: 103, inMs: 1796583602000, outMs: 1796583696000, durationMs: 94000 },
];

test('total is the pit lane time of the report entry on the stop\'s lap, never the in-lap\'s crossing', () => {
	const list = records(null, { official });
	assert.deepStrictEqual(list.map((x) => x.totalS).reverse(), [73, 137, 219, 107, 94]);
});

test('every total is longer than the time stationary', () => {
	records(null, { official }).forEach((x) => assert.ok(x.totalS > x.stationaryS, x.lap + ': ' + x.totalS + ' vs ' + x.stationaryS));
});

// The demo's Race 2 as it is served: the pit rows are on laps 12, 41, 64, 91 and 102 (their seqs 14, 43, 66, 93, 104),
// one lap before the report's stop entries at 65 and 92, and the report holds a crossing entry at 40, 64 and 91 too.
const real35 = require('./fixtures/redmist-pitstops-35.json').pitStops.filter((p) => String(p.carNumber) === '979').map((p) => ({
	lap: p.startLap, endLap: p.endLap, inMs: p.pitEntryTime ? Date.parse(p.pitEntryTime) : null, outMs: p.pitExitTime ? Date.parse(p.pitExitTime) : null, durationMs: p.pitDurationMs
}));
function demoRecords(edit) {
	return records((d) => {
		d.laps.forEach((l) => { l.is_pit = [14, 43, 66, 93, 104].includes(l.seq) ? 1 : 0; if (l.is_pit && !l.stop_ms) { l.stop_ms = null; } });
		if (edit) { edit(d); }
	}, { official: real35 });
}

test('on the demo\'s pit laps (12, 41, 64, 91, 102) each total is the stop\'s entry, not a neighbouring crossing', () => {
	const list = demoRecords();
	assert.deepStrictEqual(list.map((x) => x.lap).reverse(), ['12', '41', '64', '91', '102']);
	assert.deepStrictEqual(list.map((x) => x.totalS).reverse(), [73, 137, 219, 107, 94]);
});

test('no total under 15 s is shown as a stop, and none shorter than the time stationary', () => {
	const short = demoRecords(null, null);
	short.forEach((x) => assert.ok(x.totalS === null || x.totalS >= 15));
	const only = records(null, { official: [{ lap: 64, endLap: 64, inMs: 1, outMs: 5262, durationMs: 5261 }] });
	only.forEach((x) => assert.strictEqual(x.totalS, null));
	const shorter = records(null, { official: [{ lap: 65, endLap: 65, inMs: null, outMs: null, durationMs: 100000 }] });
	assert.strictEqual(byLap(shorter, 65).totalS, null);
	assert.ok(/shorter/.test(byLap(shorter, 65).totalWhy));
});

test('one entry serves one stop, and an entry two laps away serves none', () => {
	const list = records(null, { official: [{ lap: 66, endLap: 66, inMs: null, outMs: null, durationMs: 200000 }, { lap: 13, endLap: 13, inMs: null, outMs: null, durationMs: 80000 }] });
	assert.strictEqual(byLap(list, 65).totalS, 200);
	assert.strictEqual(byLap(list, 12).totalS, 80);
	assert.strictEqual(byLap(list, 41).totalS, null);
});

test('total from in and out times when there is no duration; none when neither, with a reason', () => {
	const list = records(null, { official: [{ lap: 65, endLap: 65, inMs: 1000000, outMs: 1250500, durationMs: null }, { lap: 92, endLap: 92, inMs: 5, outMs: 1, durationMs: null }] });
	assert.strictEqual(byLap(list, 65).totalS, 250.5);
	assert.strictEqual(byLap(list, 92).totalS, null);
	assert.strictEqual(byLap(list, 41).totalS, null);
	assert.ok(byLap(list, 41).totalWhy);
	assert.strictEqual(byLap(records(), 65).totalS, null);
});

test('fuel typed on a stop is that stop\'s and plain; untouched stops are assumed', () => {
	const list = records((d) => { const l = d.laps.find((x) => x.seq === 67); l.fuel_added_l = '55.5'; });
	assert.deepStrictEqual(byLap(list, 65).fuel, { litres: 55.5, basis: 'typed' });
	assert.strictEqual(byLap(list, 41).fuel.basis, 'assumed');
	assert.strictEqual(byLap(list, 92).fuel.basis, 'assumed');
	assert.notStrictEqual(byLap(list, 92).fuel.litres, 55.5);
});

test('tires only where fitted; four corners as all, with the set', () => {
	const list = records();
	const t = byLap(list, 65).tires;
	assert.deepStrictEqual([t.corners, t.all, t.setId], [['FL', 'FR', 'RL', 'RR'], true, '01a24c69-c62e-727d-b641-c8dd8a86c129']);
	[12, 41, 92, 103].forEach((lap) => assert.strictEqual(byLap(list, lap).tires, null));
	const two = records((d) => { const l = d.laps.find((x) => x.seq === 67); l.stop_data.tires = { FL: 'x', FR: 'y' }; });
	assert.deepStrictEqual([byLap(two, 65).tires.corners, byLap(two, 65).tires.all], [['FL', 'FR'], false]);
});

test('readings belong to the run that ended at the stop', () => {
	const hot = { FL: { kpa: 240 } };
	const list = records((d) => { d.runs = [{ after_lap_id: fixture.laps.find((x) => x.seq === 43).id, data: { end: { hot } } }]; });
	assert.deepStrictEqual(byLap(list, 65).end, { hot });
	[12, 41, 92, 103].forEach((lap) => assert.strictEqual(byLap(list, lap).end, null));
});

test('end of session shows first, and only with readings', () => {
	const open = fixture.laps.find((x) => x.seq === 105).id;
	assert.strictEqual(records()[0].kind, 'stop');
	const list = records((d) => { d.runs = [{ after_lap_id: open, data: { end: { bled: { FL: 200 } } } }, { after_lap_id: open, data: {} }]; });
	assert.strictEqual(list[0].kind, 'end');
	assert.deepStrictEqual(list[0].end, { bled: { FL: 200 } });
	assert.strictEqual(list.length, 6);
	const empty = records((d) => { d.runs = [{ after_lap_id: open, data: { end: { hot: {} } } }]; });
	assert.strictEqual(empty.length, 5);
});

test('machine notes are hidden, human notes kept', () => {
	const list = records((d) => { d.laps.find((x) => x.seq === 14).notes = 'refuel detected\nclutch slipping'; });
	assert.deepStrictEqual(byLap(list, 12).notes, ['clutch slipping']);
});

console.log(passed + ' passed');
