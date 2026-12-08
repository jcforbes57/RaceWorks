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

test('total is official pit in to out, else missing with a reason', () => {
	assert.strictEqual(byLap(records(), 65).totalS, null);
	assert.ok(byLap(records(), 65).totalWhy);
	const list = records(null, { official: [{ lap: 65, inMs: 1000000, outMs: 1041500 }, { lap: 92, inMs: 5, outMs: 1 }] });
	assert.strictEqual(byLap(list, 65).totalS, 41.5);
	assert.strictEqual(byLap(list, 92).totalS, null);
	assert.strictEqual(byLap(list, 41).totalS, null);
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
