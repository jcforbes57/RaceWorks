// Tests for public/js/screen-alerts.js: the control screen's alert list. Run: node tests/screen-alerts.test.js
const assert = require('assert');
const A = require('../public/js/screen-alerts.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const ids = (list) => list.map((a) => a.id);
const one = (list, id) => list.find((a) => a.id === id);
const TH = { lapsWarn: 10, lapsDanger: 5 };

test('the flag is always there: Race Monitor\'s while live, else the flag receiver\'s, else "No flag"', () => {
	assert.deepStrictEqual(ids(A.alerts({})), ['flag']);
	assert.strictEqual(one(A.alerts({}), 'flag').text, 'No flag');
	const tele = { flags: { track: { level: 'yellow', label: 'Full course yellow' } } };
	assert.deepStrictEqual([one(A.alerts({ telemetry: tele }), 'flag').text, one(A.alerts({ telemetry: tele }), 'flag').level], ['Full course yellow', 'warn']);
	const rm = A.alerts({ telemetry: tele, official: { live: true, flag: 'Green' } });
	assert.deepStrictEqual([one(rm, 'flag').text, one(rm, 'flag').level], ['Green', 'ok']);
	assert.strictEqual(one(A.alerts({ official: { live: true, flag: 'Finish' } }), 'flag').text, 'Checkered');
	assert.strictEqual(one(A.alerts({ official: { live: true, flag: 'Red', stale: true } }), 'flag').text, 'Red (no update)');
	assert.strictEqual(one(A.alerts({ official: { live: false, flag: 'Red' } }), 'flag').text, 'No flag', 'not live: Race Monitor\'s last flag is not shown');
});

test('flag levels', () => {
	assert.deepStrictEqual(['Green', 'Yellow', 'Red', 'Black', 'White', 'Finish', 'purple', ''].map(A.flagLevel), ['ok', 'warn', 'bad', 'bad', 'info', 'info', 'warn', null]);
});

test('pit call: box now, soon, later with the window open; nothing outside a race, after the finish, or with no stop', () => {
	const at = (pit, extra) => one(A.alerts(Object.assign({ mode: 'race', pit }, extra)), 'pit');
	assert.deepStrictEqual([at({ kind: 'now', laps: 0 }).text, at({ kind: 'now', laps: 0 }).level], ['BOX NOW', 'bad']);
	assert.deepStrictEqual([at({ kind: 'in', laps: 2, soon: true }).text, at({ kind: 'in', laps: 2, soon: true }).level], ['Pit in 2 laps', 'warn']);
	assert.deepStrictEqual([at({ kind: 'in', laps: 1, soon: true }).text], ['Pit in 1 lap']);
	assert.deepStrictEqual([at({ kind: 'in', laps: 12, soon: false, open: true }).text, at({ kind: 'in', laps: 12, open: true }).level], ['Pit in 12 laps · window open', 'info']);
	assert.strictEqual(at({ kind: 'none' }), undefined);
	assert.strictEqual(at({ kind: 'now', laps: 0 }, { mode: 'practice' }), undefined);
	assert.strictEqual(at({ kind: 'now', laps: 0 }, { raceOver: true }), undefined);
});

test('fuel alarm at the sheet\'s thresholds only', () => {
	const f = (laps, extra) => one(A.alerts(Object.assign({ readout: { lapsToReserve: laps, thresholds: TH } }, extra)), 'fuel');
	assert.strictEqual(f(10.5), undefined);
	assert.deepStrictEqual([f(10).level, f(10).text], ['warn', 'Fuel: 10.0 laps to reserve']);
	assert.deepStrictEqual([f(4.2).level, f(-1).text], ['bad', 'Fuel: 0.0 laps to reserve']);
	assert.strictEqual(f(3, { raceOver: true }), undefined);
	assert.strictEqual(f(null), undefined);
	assert.strictEqual(one(A.alerts({ readout: { lapsToReserve: 8 } }), 'fuel').level, 'warn', 'default thresholds without the summary\'s');
});

test('feeds down: one per problem chip, red as bad', () => {
	const list = A.alerts({ chips: [{ id: 'telemetry', level: 'amber', label: 'Telem: no data 3 min' }, { id: 'timing', level: 'red', label: 'Timing: no connection' }] });
	assert.deepStrictEqual(ids(list), ['flag', 'feed-telemetry', 'feed-timing']);
	assert.deepStrictEqual(list.slice(1).map((a) => a.level), ['warn', 'bad']);
});

test('penalties and warnings for our cars only', () => {
	const rc = [
		{ car: '979', penalties: [{ action: 'Drive-through', note: 'Pit lane speeding', time: '14:02' }], warnings: 2 },
		{ car: '44', penalties: [{ action: 'Stop and go', note: 'Contact' }], warnings: 1 }
	];
	const list = A.alerts({ raceControl: rc, car: '979' });
	assert.deepStrictEqual(ids(list), ['flag', 'penalty-979-0', 'warnings-979']);
	assert.strictEqual(one(list, 'penalty-979-0').text, '#979 Drive-through: Pit lane speeding');
	assert.strictEqual(one(list, 'warnings-979').text, '#979 2 warnings');
	assert.deepStrictEqual(ids(A.alerts({ raceControl: rc, ours: ['44'] })), ['flag', 'penalty-44-0', 'warnings-44'], 'any car we entered counts');
});

test('the order is fixed: flag, pit, fuel, feeds, penalties', () => {
	const list = A.alerts({ mode: 'race', pit: { kind: 'now', laps: 0 }, readout: { lapsToReserve: 2, thresholds: TH },
		chips: [{ id: 't', level: 'amber', label: 'x' }], raceControl: [{ car: '7', penalties: [{ action: 'DT' }] }], car: '7' });
	assert.deepStrictEqual(list.map((a) => a.kind), ['flag', 'pit', 'fuel', 'feed', 'penalty']);
});

console.log(passed + ' passed');
