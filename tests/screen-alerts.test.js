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

// Telemetry as /state sends it: last seen at NOW, so the receiver's flags are current.
const NOW = Date.parse('2026-12-07T18:00:00Z');
const seen = (ago) => new Date(NOW - ago * 1000).toISOString().slice(0, 19).replace('T', ' ');
const tel = (flags, ago) => ({ last_seen_at: seen(ago || 0), flags, incidents: [] });

test('the receiver\'s red or black is never overridden by Race Monitor\'s flag', () => {
	const red = tel({ track: { level: 'red', label: 'Red flag', start_ms: NOW - 5000 } });
	const a = one(A.alerts({ telemetry: red, nowMs: NOW, official: { live: true, flag: 'Green' } }), 'flag');
	assert.deepStrictEqual([a.text, a.level], ['Red flag', 'bad']);
	assert.match(a.title, /receiver/);
	const yellow = tel({ track: { level: 'yellow', label: 'Full course yellow', start_ms: NOW - 5000 } });
	assert.strictEqual(one(A.alerts({ telemetry: yellow, nowMs: NOW, official: { live: true, flag: 'Green' } }), 'flag').text, 'Green', 'a caution: Race Monitor\'s flag stands');
	const stale = one(A.alerts({ telemetry: tel(red.flags, 600), nowMs: NOW, official: { live: true, flag: 'Green' } }), 'flag');
	assert.strictEqual(stale.text, 'Green', 'a receiver quiet for minutes does not override a live Race Monitor');
});

test('a flag for our car (black, meatball) and the flag station show beside the track flag', () => {
	const t = tel({
		track: { level: 'green', label: 'Green', start_ms: NOW - 600000 },
		car: { level: 'black', label: 'Black flag', start_ms: NOW - 3000 },
		local: { level: 'yellow', label: 'Local yellow', start_ms: NOW - 2000 }
	});
	t.car = '979';
	const list = A.alerts({ telemetry: t, nowMs: NOW, official: { live: true, flag: 'Green' } });
	assert.deepStrictEqual(ids(list), ['flag', 'flag-car', 'flag-local']);
	assert.deepStrictEqual([one(list, 'flag-car').text, one(list, 'flag-car').level], ['Black flag · 979', 'bad']);
	assert.deepStrictEqual([one(list, 'flag-local').level], ['warn']);
	const dev = tel({ device: { level: 'warn', label: 'Speeding in pit lane', start_ms: NOW - 1000 } });
	assert.strictEqual(one(A.alerts({ telemetry: dev, nowMs: NOW }), 'flag-device').level, 'warn', 'a receiver warning is a warning, not info');
	const mb = tel({ car: { level: 'black', state: 'meatball', label: 'Mechanical (meatball)', start_ms: NOW - 3000 } });
	assert.strictEqual(one(A.alerts({ telemetry: mb, nowMs: NOW }), 'flag-car').level, 'bad', 'a meatball means stop: bad');
});

test('flags from a receiver that has gone quiet are marked "no update"', () => {
	const t = tel({ track: { level: 'yellow', label: 'Full course yellow', start_ms: NOW - 900000 }, car: { level: 'black', label: 'Black flag', start_ms: NOW - 900000 } }, 300);
	const list = A.alerts({ telemetry: t, nowMs: NOW });
	assert.strictEqual(one(list, 'flag').text, 'Full course yellow (no update)');
	assert.strictEqual(one(list, 'flag-car').text, 'Black flag (no update)');
	assert.strictEqual(one(A.alerts({ telemetry: tel(t.flags, 30), nowMs: NOW }), 'flag').text, 'Full course yellow', 'under a minute: current');
});

test('no connection to RaceWorks, or a save problem, shows after the flag', () => {
	assert.deepStrictEqual(ids(A.alerts({ conn: { offline: false, problem: null } })), ['flag']);
	const off = A.alerts({ conn: { offline: true, problem: 'Offline. Laps are saved on this device and will send automatically.' } });
	assert.deepStrictEqual(ids(off), ['flag', 'conn']);
	assert.deepStrictEqual([one(off, 'conn').level, one(off, 'conn').text], ['bad', 'No connection to RaceWorks']);
	assert.match(one(off, 'conn').title, /saved on this device/);
	const lost = one(A.alerts({ conn: { offline: false, problem: 'You are no longer in control. Unsent laps are kept on this device.' } }), 'conn');
	assert.deepStrictEqual([lost.level, lost.text], ['warn', 'You are no longer in control. Unsent laps are kept on this device.']);
});

test('a layout the server would not keep says so (too big, or refused)', () => {
	assert.deepStrictEqual(ids(A.alerts({ layoutSave: null })), ['flag']);
	const big = one(A.alerts({ layoutSave: { status: 413 } }), 'layout');
	assert.deepStrictEqual([big.level, big.text], ['warn', 'Layout not saved: too big']);
	assert.strictEqual(one(A.alerts({ layoutSave: { status: 422 } }), 'layout').text, 'Layout not saved');
});

test('flag levels', () => {
	assert.deepStrictEqual(['Green', 'Yellow', 'Red', 'Black', 'White', 'Finish', 'purple', 'warn', 'info', ''].map(A.flagLevel), ['ok', 'warn', 'bad', 'bad', 'info', 'info', 'warn', 'warn', 'info', null]);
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

test('feeds: one per problem chip; red bad, amber warn, anything else info', () => {
	const lv = A.alerts({ chips: [{ id: 'a', level: 'grey', label: 'x' }, { id: 'b', level: 'info', label: 'y' }] }).slice(1).map((a) => a.level);
	assert.deepStrictEqual(lv, ['info', 'info']);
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

test('the order is fixed: flag, connection, pit, fuel, feeds, penalties', () => {
	const list = A.alerts({ mode: 'race', conn: { offline: true }, pit: { kind: 'now', laps: 0 }, readout: { lapsToReserve: 2, thresholds: TH },
		chips: [{ id: 't', level: 'amber', label: 'x' }], raceControl: [{ car: '7', penalties: [{ action: 'DT' }] }], car: '7' });
	assert.deepStrictEqual(list.map((a) => a.kind), ['flag', 'conn', 'pit', 'fuel', 'feed', 'penalty']);
});

test('pit alert: no pace yet says so; an estimated window is marked', () => {
	const pit = (p) => A.alerts({ mode: 'race', pit: p }).find((a) => a.id === 'pit');
	assert.deepStrictEqual([pit({ kind: 'nopace', pitByLap: null }).text, pit({ kind: 'nopace' }).level], ['Pit: no pace yet', 'info']);
	assert.strictEqual(pit({ kind: 'nopace', pitByLap: 39 }).text, 'Pit: no pace yet · by lap 39');
	const e = pit({ kind: 'in', laps: 38, soon: false, open: false, estimated: true });
	assert.strictEqual(e.text, 'Pit in ~38 laps');
	assert.ok(/estimated/.test(e.title));
	assert.strictEqual(pit({ kind: 'in', laps: 3, soon: true, open: true, estimated: false }).text, 'Pit in 3 laps · window open');
});

test('flagKind: what a flag word is (checkered is not red; Code 60 and Code 35 are cautions; meatball is black)', () => {
	const k = A.flagKind;
	assert.deepStrictEqual(['Green', 'Yellow', 'Full course yellow', 'FCY', 'Code 60', 'Code 35', 'Purple', 'Red', 'Red flag', 'Black', 'Meatball', 'Checkered', 'Finish', 'White', 'Warm up', '', null].map(k),
		['green', 'caution', 'caution', 'caution', 'caution', 'caution', 'caution', 'red', 'red', 'black', 'black', 'checkered', 'checkered', 'white', null, null, null]);
});

test('alerts carry their flag kind, and the always-on status (feed lights, forecast) comes last, as the sheet\'s own elements', () => {
	const list = A.alerts({ official: { live: true, flag: 'Yellow' }, lights: { telemetry: { state: 'ok', on: true, ready: true }, timing: { state: 'bad', on: true, ready: true }, stream: { state: 'stale', on: false, ready: true } }, weather: true });
	assert.strictEqual(one(list, 'flag').flag, 'caution');
	assert.deepStrictEqual(list.slice(-4).map((a) => [a.id, a.slot, a.level]), [['light-telemetry', 'light-telemetry', 'ok'], ['light-timing', 'light-timing', 'bad'], ['light-stream', 'light-stream', 'info'], ['weather', 'strat-weather', 'info']]);
	assert.deepStrictEqual(A.alerts({}).map((a) => a.id), ['flag'], 'nothing on the page: nothing listed');
	const wait = A.alerts({ lights: { telemetry: { state: 'wait', on: true, ready: true }, timing: { state: 'ok', on: false, ready: true } } });
	assert.deepStrictEqual([one(wait, 'light-telemetry').level, one(wait, 'light-timing').level], ['warn', 'info'], 'waiting is amber; off is plain, whatever its state');
	assert.strictEqual(one(A.alerts({ lights: { telemetry: { state: 'ok', on: true, ready: false } } }), 'light-telemetry').level, 'info', 'not set up is plain');
});

// stripState: the flags the strip lists, as how the strip looks.
const at = (flag, extra) => A.alerts(Object.assign({ official: { live: true, flag: flag } }, extra || {}));
const state = (list, prev, now) => A.stripState(list, prev, now);
test('stripState: a caution, red, black or checkered tints the strip; the worst flag wins', () => {
	assert.strictEqual(state(at('Yellow'), null, 0).state, 'caution');
	assert.strictEqual(state(at('Full Course Yellow'), null, 0).state, 'caution');
	assert.strictEqual(state(at('Code 60'), null, 0).state, 'caution');
	assert.strictEqual(state(at('Red'), null, 0).state, 'red');
	assert.strictEqual(state(at('Finish'), null, 0).state, 'checkered');
	assert.strictEqual(state(at('Green'), null, 0).state, 'calm');
	assert.strictEqual(state(A.alerts({}), null, 0).state, 'calm');
	const car = { telemetry: { last_seen_at: seen(0), flags: { track: { level: 'yellow', label: 'Yellow' }, car: { level: 'black', label: 'Black flag', start_ms: NOW - 3000 } }, incidents: [] }, nowMs: NOW };
	assert.strictEqual(state(A.alerts(car), null, NOW).state, 'black', 'our car\'s black flag outranks the track\'s yellow');
	const both = A.alerts({ official: { live: true, flag: 'Yellow' }, telemetry: tel({ track: { level: 'red', label: 'Red flag', start_ms: NOW - 5000 } }), nowMs: NOW });
	assert.strictEqual(state(both, null, NOW).state, 'red', 'red outranks a caution');
});

test('stripState: green after a caution or red flashes once for FLASH_MS, then goes calm; green on its own never flashes', () => {
	const yellow = state(at('Yellow'), null, 1000);
	const g1 = state(at('Green'), yellow, 5000);
	assert.deepStrictEqual([g1.state, g1.since], ['flash', 5000]);
	const g2 = state(at('Green'), g1, 5000 + A.FLASH_MS - 1);
	assert.deepStrictEqual([g2.state, g2.since], ['flash', 5000], 'still flashing, from the same moment');
	assert.strictEqual(state(at('Green'), g2, 5000 + A.FLASH_MS).state, 'calm');
	assert.strictEqual(state(at('Green'), state(at('Green'), null, 0), 9000).state, 'calm', 'no caution before it');
	assert.strictEqual(state(at('Green'), state(at('Red'), null, 0), 100).state, 'flash', 'after a red too');
	assert.strictEqual(state(at('Yellow'), g2, 5100).state, 'caution', 'a new caution ends the flash');
	assert.strictEqual(state(at('Green'), state(at('Finish'), null, 0), 100).state, 'calm', 'after the checkered it is just green');
});

console.log(passed + ' passed');
