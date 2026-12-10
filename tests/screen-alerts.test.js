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

// The strip's look for each kind in the flag table: the yellow family is one caution tint, a meatball looks black.
const STRIP = { green: 'green', yellow: 'caution', code35: 'caution', code60: 'caution', red: 'red', black: 'black', meatball: 'black', white: 'white', checkered: 'checkered', debris: null };
const VECTORS = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'fixtures/flag-vectors.json'), 'utf8'));

test('the strip reads every flag name as the flag table does (Cleared is no red flag; Checkered is no alarm)', () => {
	VECTORS.names.forEach((v) => {
		assert.strictEqual(A.flagKind(v.name), v.kind === null ? null : STRIP[v.kind], 'kind of ' + JSON.stringify(v.name));
		assert.strictEqual(A.flagLevel(v.name), v.alert, 'level of ' + JSON.stringify(v.name));
	});
});

test('the flag receiver\'s own levels: warn is a caution, blue and info are plain', () => {
	assert.deepStrictEqual(['warn', 'blue', 'info'].map(A.flagLevel), ['warn', 'info', 'info']);
	assert.deepStrictEqual(['warn', 'blue', 'info'].map(A.flagKind), ['caution', null, null]);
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

// ── The comparison set's events, on the real field (tests/fixtures/field-cota-race1.json) ──
const FX = require('./field-fixture.js');
const FR = require('../public/js/field-race.js');
const TM = require('../public/js/track-map-core.js');

/** What competitors.js's RWVsWatch gives the strip: the set's cars with pit phase, laps, stops and pace call. */
function watch(race, lap, setCars, dt) {
	const s = FX.session(race, FX.raceTimeAt(race, '979', lap) + (dt || 0), { redMist: true, gps: true });
	const rows = FR.battle(s, '979', setCars, { lapsLeft: 112 - lap, raceLaps: 112, rivals: [] }).rows.filter((r) => !r.us);
	return rows.map((r) => ({ car: r.car, pit: TM.pitOf(s.byNumber(r.car)), laps: s.byNumber(r.car).laps, stops: r.stops, pace: r.pace }));
}
const texts = (r) => r.alerts.map((a) => a.text);

test('vs: a car coming into the pit lane alerts once, with the lap it came in on', () => {
	const cars = watch(1, 45, ['14', '91']);
	assert.strictEqual(cars.find((c) => c.car === '14').pit, 'in box', 'the fixture has #14 in its stop');
	const r = A.vsAlerts({ cars, nowMs: 1000 }, null);
	assert.deepStrictEqual(texts(r).filter((t) => /pitted/.test(t)), ['#14 pitted · L45']);
	// The same stop at the next redraw, and after it moved on a lap in the lane: nothing new, nothing doubled.
	const again = A.vsAlerts({ cars: cars.map((c) => Object.assign({}, c, { laps: c.pit ? c.laps + 1 : c.laps })), nowMs: 4000 }, r.state);
	assert.deepStrictEqual(texts(again).filter((t) => /pitted/.test(t)), ['#14 pitted · L45']);
	assert.strictEqual(Object.keys(again.state.events).filter((k) => /:pit:/.test(k)).length, 1);
});

test('vs: a reload does not raise a stop again, and the alert is gone once its time is up', () => {
	const cars = watch(1, 45, ['14']);
	const first = A.vsAlerts({ cars, nowMs: 0 }, null);
	const saved = JSON.parse(JSON.stringify(first.state));   // what localStorage hands back after the reload
	assert.strictEqual(texts(A.vsAlerts({ cars, nowMs: 30000 }, saved)).length, 1, 'still showing inside its time, with its first-seen time kept');
	assert.strictEqual(texts(A.vsAlerts({ cars, nowMs: A.VS_TTL_MS + 1 }, saved)).length, 0, 'expired, from the first sighting not the reload');
	const out = watch(1, 52, ['14']);
	assert.strictEqual(out[0].pit, null);
	const left = A.vsAlerts({ cars: out, nowMs: A.VS_TTL_MS + 2 }, saved);
	assert.deepStrictEqual(left.state.inPit, {}, 'the car is out of the lane');
	// Its next stop is a new event.
	const next = A.vsAlerts({ cars: [Object.assign({}, cars[0], { laps: cars[0].laps + 30 })], nowMs: 2 * A.VS_TTL_MS }, left.state);
	assert.deepStrictEqual(texts(next), ['#14 pitted · L75']);
});

test('vs: closing alerts only when the pace call says Defend (closing, catch inside its horizon)', () => {
	// Race 1, lap 32: #117 is 8.7 s behind and quicker, catching in about 9 laps before our stop 18 laps on; #14 pulls away, #92 holds our pace.
	const cars = watch(1, 32, ['117', '14', '92']);
	assert.deepStrictEqual(cars.map((c) => [c.car, c.pace.kind, c.pace.call]), [['117', 'closing', 'defend'], ['14', 'pulling-away', 'out-of-reach'], ['92', 'holding', null]]);
	assert.deepStrictEqual(texts(A.vsAlerts({ cars, nowMs: 0 }, null)), ['#117 closing · catch in ~10 laps']);
	// The catch falls after the horizon (the flag is a lap away): paceCall says Safe, so no alert.
	const late = FR.battle(FX.session(1, FX.raceTimeAt(1, '979', 32), { redMist: true }), '979', ['117'], { lapsLeft: 1, raceLaps: 112, rivals: [] }).rows.filter((r) => !r.us);
	assert.deepStrictEqual([late[0].pace.kind, late[0].pace.call], ['closing', 'safe']);
	assert.deepStrictEqual(texts(A.vsAlerts({ cars: [{ car: '117', pit: null, laps: 32, stops: 0, pace: late[0].pace }], nowMs: 0 }, null)), []);
});

test('vs: closing alerts once per car and stint, across redraws and a reload', () => {
	const cars = watch(1, 32, ['117']);
	let r = A.vsAlerts({ cars, nowMs: 0 }, null);
	for (let t = 1000; t < 20000; t += 1000) { r = A.vsAlerts({ cars, nowMs: t }, JSON.parse(JSON.stringify(r.state))); }
	assert.strictEqual(Object.keys(r.state.events).length, 1);
	assert.strictEqual(texts(r).length, 1);
	assert.strictEqual(texts(A.vsAlerts({ cars, nowMs: A.VS_TTL_MS + 5000 }, r.state)).length, 0, 'a shown alert times out and stays out while the same stint goes on');
	const stinted = cars.map((c) => Object.assign({}, c, { stops: (c.stops || 0) + 1 }));
	assert.strictEqual(texts(A.vsAlerts({ cars: stinted, nowMs: A.VS_TTL_MS + 6000 }, r.state)).length, 1, 'the next stint is a new event');
});

test('vs: catching a car ahead alerts when paceCall says Push', () => {
	// Race 1, lap 32: #410 is ahead and slower, and we catch it in about 3 laps; #37 is ahead too.
	const cars = watch(1, 32, ['410']);
	assert.deepStrictEqual([cars[0].pace.kind, cars[0].pace.call], ['closing-in', 'push']);
	assert.deepStrictEqual(texts(A.vsAlerts({ cars, nowMs: 0 }, null)), ['catching #410 · ~3 laps']);
	// The flag comes first: out of reach, so no alert.
	const far = FR.battle(FX.session(1, FX.raceTimeAt(1, '979', 32), { redMist: true }), '979', ['410'], { lapsLeft: 1, raceLaps: 112, rivals: [] }).rows.filter((r) => !r.us);
	assert.deepStrictEqual([far[0].pace.kind, far[0].pace.call], ['closing-in', 'out-of-reach']);
	assert.deepStrictEqual(texts(A.vsAlerts({ cars: [{ car: '410', pit: null, laps: 32, stops: 0, pace: far[0].pace }], nowMs: 0 }, null)), []);
});

test('vs: events are in the strip after the penalties, and the strip carries what it is given', () => {
	const list = A.alerts({ mode: 'race', vs: [{ id: 'vs-1', kind: 'vs', level: 'info', icon: '◎', text: 'x' }] });
	assert.ok(ids(list).indexOf('vs-1') >= 0);
});

test('vs: seen events older than the keep time are forgotten', () => {
	const r = A.vsAlerts({ cars: [], nowMs: 5 * 24 * 3600 * 1000 }, { events: { '1:pit:3': 0, '2:pit:3': 5 * 24 * 3600 * 1000 - 10 }, inPit: {} });
	assert.deepStrictEqual(Object.keys(r.state.events), ['2:pit:3']);
});

// ── Edges ───────────────────────────────────────────────────────────────────

test('fuel alarm: exactly at the danger lap count is bad, a hair over is a warning; exactly at the warn count shows, a hair over does not', () => {
	const f = (laps) => one(A.alerts({ readout: { lapsToReserve: laps, thresholds: TH } }), 'fuel');
	assert.strictEqual(f(5).level, 'bad');
	assert.strictEqual(f(5.01).level, 'warn');
	assert.strictEqual(f(10).level, 'warn');
	assert.strictEqual(f(10.01), undefined);
	assert.strictEqual(one(A.alerts({ readout: { lapsToReserve: 6, thresholds: { lapsWarn: 20, lapsDanger: 6 } } }), 'fuel').level, 'bad', 'the sheet\'s own thresholds');
	[NaN, Infinity, undefined].forEach((v) => assert.strictEqual(f(v), undefined, String(v)));
	assert.strictEqual(one(A.alerts({ readout: null }), 'fuel'), undefined);
});

test('the strip: our car\'s black flag outranks a red track, red a caution, a caution the checkered', () => {
	const t = tel({ track: { level: 'red', label: 'Red flag', start_ms: NOW - 5000 }, car: { level: 'black', label: 'Black flag', start_ms: NOW - 3000 } });
	assert.strictEqual(state(A.alerts({ telemetry: t, nowMs: NOW }), null, NOW).state, 'black');
	const list = (...kinds) => kinds.map((k) => ({ kind: 'flag', flag: k }));
	assert.strictEqual(state(list('caution', 'checkered'), null, 0).state, 'caution');
	assert.strictEqual(state(list('checkered', 'caution', 'red'), null, 0).state, 'red');
	assert.strictEqual(state(list('green', 'caution'), null, 0).state, 'caution', 'a caution with green listed is still a caution');
});

test('the strip keeps its since while the state holds, and takes the new time when it changes', () => {
	const y = state(at('Yellow'), null, 1000);
	assert.deepStrictEqual(state(at('Yellow'), y, 5000), { state: 'caution', since: 1000 });
	assert.deepStrictEqual(state(at('Red'), y, 5000), { state: 'red', since: 5000 });
});

test('a flag alert\'s kind falls back: a stop with an unknown word is red, the receiver\'s level before its label', () => {
	const stop = one(A.alerts({ telemetry: tel({ track: { level: 'red', label: 'Stop', start_ms: NOW - 5000 } }), nowMs: NOW }), 'flag');
	assert.deepStrictEqual([stop.flag, stop.level], ['red', 'bad']);
	const white = one(A.alerts({ telemetry: tel({ track: { level: 'white', label: 'Slow vehicle', start_ms: NOW - 5000 } }), nowMs: NOW }), 'flag');
	assert.strictEqual(white.flag, 'white', 'the level, not the label\'s word');
});

test('flags beside the track\'s: our car\'s by its level then its label, the station\'s and the device\'s by level; none repeats the track flag', () => {
	const t = tel({
		track: { level: 'yellow', label: 'Yellow', start_ms: NOW - 9000 },
		car: { level: 'warn', label: 'Meatball', start_ms: NOW - 3000 },
		local: { level: 'yellow', label: 'Local yellow', start_ms: NOW - 2000 }
	});
	const list = A.alerts({ telemetry: t, nowMs: NOW });
	assert.deepStrictEqual(ids(list), ['flag', 'flag-car', 'flag-local']);
	assert.deepStrictEqual([one(list, 'flag-car').flag, one(list, 'flag-car').level, one(list, 'flag-car').title], ['caution', 'warn', 'Flag for our car, from its flag receiver']);
	assert.deepStrictEqual([one(list, 'flag-local').flag, one(list, 'flag-local').level, one(list, 'flag-local').title], ['caution', 'warn', 'The car’s flag receiver']);
	const label = tel({ car: { level: 'x', label: 'Meatball flag', start_ms: NOW - 3000 } });
	assert.strictEqual(one(A.alerts({ telemetry: label, nowMs: NOW }), 'flag-car').flag, 'black', 'a level that says nothing: the label');
});

test('layout not saved: what to do about it, by the server\'s status', () => {
	const t = (status) => one(A.alerts({ layoutSave: { status } }), 'layout').title;
	assert.strictEqual(t(413), 'Close some windows or reset a layout you no longer use');
	assert.strictEqual(t(500), 'The server did not keep the layout (500)');
	assert.strictEqual(t(0), 'The server did not keep the layout');
});

test('vs: an event is shown for exactly its time, and remembered for 24 hours', () => {
	const cars = [{ car: '14', pit: 'in box', laps: 44, stops: 1, pace: null }];
	const first = A.vsAlerts({ cars, nowMs: 1000 }, null);
	assert.strictEqual(A.vsAlerts({ cars, nowMs: 1000 + 59999 }, first.state).alerts.length, 1);
	assert.strictEqual(A.vsAlerts({ cars, nowMs: 1000 + 60000 }, first.state).alerts.length, 0);
	assert.strictEqual(A.vsAlerts({ cars, nowMs: 1000 + 10000, ttlMs: 5000 }, first.state).alerts.length, 0, 'the caller\'s time');
	const H = 3600 * 1000;
	const kept = A.vsAlerts({ cars: [], nowMs: 30 * H }, { events: { was25h: 5 * H, was23h: 7 * H }, inPit: {} });
	assert.deepStrictEqual(Object.keys(kept.state.events), ['was23h']);
});

test('vs: a car in the lane with no lap count came in on lap 1; one with 0 laps likewise', () => {
	const t = (laps) => A.vsAlerts({ cars: [{ car: '7', pit: 'in box', laps, stops: 0, pace: null }], nowMs: 0 }, null).alerts[0].text;
	assert.strictEqual(t(null), '#7 pitted · L1');
	assert.strictEqual(t(undefined), '#7 pitted · L1');
	assert.strictEqual(t(0), '#7 pitted · L1');
	assert.strictEqual(t(30), '#7 pitted · L31');
});

test('vs: the catch is in whole laps rounded up, never under 1; a hair over a lap is the next lap', () => {
	const t = (catchLaps, kind, call) => A.vsAlerts({ cars: [{ car: '7', pit: null, laps: 5, stops: 0, pace: { kind, call, catchLaps } }], nowMs: 0 }, null).alerts.map((a) => a.text);
	assert.deepStrictEqual(t(2.3, 'closing', 'defend'), ['#7 closing · catch in ~3 laps']);
	assert.deepStrictEqual(t(0.2, 'closing', 'defend'), ['#7 closing · catch in ~1 lap']);
	assert.deepStrictEqual(t(3 + 5e-10, 'closing', 'defend'), ['#7 closing · catch in ~3 laps']);
	assert.deepStrictEqual(t(2.00005, 'closing', 'defend'), ['#7 closing · catch in ~3 laps']);
	assert.deepStrictEqual(t(0.5, 'closing-in', 'push'), ['catching #7 · ~1 lap']);
	assert.deepStrictEqual(t(2.5, 'closing-in', 'push'), ['catching #7 · ~3 laps']);
	assert.deepStrictEqual(t(null, 'closing', 'defend'), []);
	assert.deepStrictEqual(t(undefined, 'closing-in', 'push'), []);
});

console.log(passed + ' passed');
