/*
 * Tests for public/js/strategy-model.js. Run with:
 *
 *     node tests/strategy-model.test.js
 *
 * Race1-like numbers: three drivers (Cody 150.4, Max 151.9, Preston
 * 153.6 s on fresh tires and a full tank), fuel effect −0.0545 s per lap,
 * no tire wear, 3 h max drive.
 */
'use strict';

const assert = require('assert');
const M = require('../public/js/strategy-model.js');

let passed = 0;
function test(name, fn) {
	try {
		fn();
		passed++;
	} catch (e) {
		console.error('FAIL: ' + name);
		console.error(e.stack);
		process.exitCode = 1;
	}
}
const near = (actual, expected, tolerance, label) =>
	assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected}, got ${actual}`);

const DRIVERS = [{ id: 'c', name: 'Cody Smith' }, { id: 'm', name: 'Max Jones' }, { id: 'p', name: 'Preston Brown' }];
const TRUE = { c: 150.4, m: 151.9, p: 153.6 };

// Engine-like rows: stints of `len` laps per driver; tires changed at every
// other stop so tire age separates from fuel. Noise is a fixed ±0.3 s pattern.
function race(opts) {
	opts = opts || {};
	const a = opts.a !== undefined ? opts.a : -0.0545;
	const b = opts.b || 0;
	const order = opts.order || ['c', 'm', 'p', 'c', 'm', 'p'];
	const len = opts.len || 30;
	const rows = [];
	const driverAt = {};
	let tire = 0;
	order.forEach((id, s) => {
		if (s % 2 === 0) { tire = 0; }
		for (let i = 1; i <= len; i++) {
			tire += 1;
			const noise = [0.3, -0.2, 0.1, -0.3, 0.2, -0.1][(rows.length * 7) % 6];
			let lap = TRUE[id] + a * i + b * tire + noise;
			const isPit = i === len;
			if (i === 1 && s > 0) { lap += 40; }          // out-lap
			if (isPit) { lap += 30; }                     // in-lap
			driverAt[rows.length] = id;
			rows.push({ lap_ms: Math.round(lap * 1000), flag: 'G', isPit: isPit, isPace: false, excluded: false, lapsOnTires: tire });
		}
	});
	return { rows, driverAt };
}

test('greenLaps leaves out the start lap, in-laps, out-laps, yellows, excluded laps and outliers', () => {
	const rows = [
		{ lap_ms: 210000, flag: 'G', isPit: false, raceLap: 1 },   // the start
		{ lap_ms: 150000, flag: 'G', isPit: false },
		{ lap_ms: 151000, flag: 'Y', isPit: false },
		{ lap_ms: 152000, flag: 'G', isPit: false, excluded: true },
		{ lap_ms: 151000, flag: 'G', isPit: true },
		{ lap_ms: 190000, flag: 'G', isPit: false },          // out-lap
		{ lap_ms: 150500, flag: 'G', isPit: false },
		{ lap_ms: 165000, flag: 'G', isPit: false },          // outlier: > avg + 5 s
		{ lap_ms: 150200, flag: 'G', isPit: false },
		{ lap_ms: 150100, flag: 'G', isPit: false, predicted: true }
	];
	const laps = M.greenLaps(rows, null, {});
	rows.forEach(r => { r.driver_person_id = 'c'; });
	const got = M.greenLaps(rows, null, {});
	assert.strictEqual(laps.length, 0, 'no driver: nothing');
	assert.deepStrictEqual(got.map(l => l.lapS), [150, 150.5, 150.2]);
	assert.deepStrictEqual(got.map(l => l.fuelLaps), [2, 2, 4], 'laps since the fill restart after the pit row');
});

test('fit recovers the Race1 driver offsets and fuel effect, and no tire wear', () => {
	const r = race();
	const f = M.fit(M.greenLaps(r.rows, r.driverAt), DRIVERS);
	near(f.drivers.c.offset, 150.4, 0.15, 'Cody');
	near(f.drivers.m.offset, 151.9, 0.15, 'Max');
	near(f.drivers.p.offset, 153.6, 0.15, 'Preston');
	near(f.a, -0.0545, 0.01, 'fuel');
	near(f.b, 0, 0.01, 'tire');
	assert.strictEqual(f.source.fuel, 'fit');
	assert.ok(/^fit/.test(f.source.tire), 'tire term fitted (a hair below 0 is taken as 0)');
	assert.ok(f.rmse < 0.4, 'rmse ' + f.rmse);
});

test('fit finds tire wear when it is there', () => {
	const r = race({ b: 0.03 });
	const f = M.fit(M.greenLaps(r.rows, r.driverAt), DRIVERS);
	near(f.b, 0.03, 0.01, 'tire');
	near(f.a, -0.0545, 0.015, 'fuel');
});

test('tires changed at every fill: the tire term keeps its default and says so', () => {
	const r = race();
	let since = 0;
	r.rows.forEach(row => { since += 1; row.lapsOnTires = since; if (row.isPit) { since = 0; } });
	const f = M.fit(M.greenLaps(r.rows, r.driverAt), DRIVERS);
	assert.strictEqual(f.source.tire, 'default');
	assert.strictEqual(f.b, 0);
	assert.ok(/can’t be told apart/.test(f.note));
	near(f.drivers.c.offset, 150.4, 0.15, 'Cody still fits');
});

test('a wear term below 0 is noise: taken as 0 and said so', () => {
	const r = race({ b: -0.02 });
	const f = M.fit(M.greenLaps(r.rows, r.driverAt), DRIVERS);
	assert.strictEqual(f.b, 0);
	assert.ok(/no measurable tire wear/.test(f.note));
	assert.strictEqual(f.source.fuel, 'fit');
});

test('the wear term is reported unclamped with its standard error', () => {
	const r = race({ b: 0.03 });
	const f = M.fit(M.greenLaps(r.rows, r.driverAt), DRIVERS);
	near(f.wear.b, 0.03, 0.01, 'wear');
	assert.ok(f.wear.se > 0 && f.wear.se < 0.01, 'se ' + f.wear.se);
	assert.strictEqual(f.wear.zero, false);
	const z = M.fit(M.greenLaps(race({ b: -0.002 }).rows, race().driverAt), DRIVERS);
	assert.ok(z.wear.b < 0, 'unclamped: below 0 is kept for the chart');
	assert.strictEqual(z.b, 0, 'the projection uses 0');
});

test('confound check: no driver on both new and old tires says so, naming who ran what', () => {
	const laps = [];
	for (let i = 1; i <= 20; i++) { laps.push({ driverId: 'c', tireAge: i }); laps.push({ driverId: 'p', tireAge: 60 + i }); }
	const c = M.confound(laps, DRIVERS);
	assert.strictEqual(c.ok, false);
	assert.ok(/Preston Brown only ran old ones/.test(c.note), c.note);
	assert.ok(/Cody Smith only ran new ones/.test(c.note), c.note);
	laps.push({ driverId: 'c', tireAge: 70 });
	assert.strictEqual(M.confound(laps, DRIVERS).ok, true);
});

test('stints: grouped per stint, fuel-corrected, with a 3-lap rolling median', () => {
	const laps = [10, 11, 12, 13].map((x, i) => ({ driverId: 'p', stint: 2, tireAge: x, fuelLaps: i + 1, lapS: [150, 152, 150.5, 151][i], label: 'L' + i }));
	laps.push({ driverId: 'c', stint: 2, tireAge: 14, fuelLaps: 5, lapS: 149, label: 'L4' });
	laps.forEach((l, i) => { l.tireSetId = i < 3 ? 'T24' : 'T23'; });
	const st = M.stints(laps, -0.05);
	assert.strictEqual(st[0].tireSetId, 'T24', 'the set most of the stint ran on');
	assert.strictEqual(st.length, 1);
	assert.strictEqual(st[0].driverId, 'p', 'most laps');
	assert.strictEqual(st[0].from, 10); assert.strictEqual(st[0].to, 14);
	near(st[0].points[0].y, 150.05, 1e-9, 'corrected');
	near(st[0].median[1].y, 150.65, 1e-9, 'median of 150.05, 152.1, 150.65');
});

test('thin data: no driver gets a pace from their name, and the fuel effect stays the default', () => {
	const r = race({ len: 3 });
	const f = M.fit(M.greenLaps(r.rows, r.driverAt), DRIVERS);
	assert.strictEqual(f.source.fuel, 'default');
	['c', 'm', 'p'].forEach(id => { assert.strictEqual(f.drivers[id].source, 'none'); assert.strictEqual(f.drivers[id].offset, null); });
	assert.ok(/earlier sheets/.test(f.note), f.note);
});

test('no driver names or lap times in the model', () => {
	assert.strictEqual(M.DEFAULTS.offsets, undefined);
	const src = require('fs').readFileSync(require.resolve('../public/js/strategy-model.js'), 'utf8');
	assert.ok(!/\b(cody|preston)\b/i.test(src), 'a driver name in the model source');
	assert.ok(!/firstName/.test(src), 'pace keyed by first name');
});

// One stint left, ~60 laps: in the pits now (stop costs 60 s), 3 h max drive.
function oneStintLeft(extra) {
	const f = { a: -0.0545, b: 0, source: { fuel: 'fit', tire: 'fit' },
		drivers: { c: { offset: 150.4, se: 0.1, source: 'fit' }, m: { offset: 151.9, se: 0.1, source: 'fit' }, p: { offset: 153.6, se: 0.1, source: 'fit' } } };
	return Object.assign({
		fit: f,
		drivers: [{ id: 'c', name: 'Cody' }, { id: 'm', name: 'Max' }, { id: 'p', name: 'Preston' }],
		currentId: 'p',
		currentStretchS: 0,
		maxDriveS: 3 * 3600,
		timeLeftS: 9120,
		car: { lapsDone: 0, fuelLaps: 30, tireAge: 30 },
		pit: { toStop: 0, stintLaps: 80, stopS: 60, tiresAtStop: true },
		rivals: [
			{ car: '12', laps: 0, toFlagS: 9120, paceS: 149.5, stopsLeft: 1 },   // 60.60 laps at the flag
			{ car: '34', laps: 0, toFlagS: 9120, paceS: 152.5, stopsLeft: 1 }    // 59.41
		]
	}, extra || {});
}

test('one stint left: Cody gains a place over Preston continuing, Max does not', () => {
	const p = M.project(oneStintLeft());
	const by = {};
	p.rows.forEach(r => { by[r.ids.join('+')] = r; });
	assert.strictEqual(by.c.position, 1);
	assert.strictEqual(by.m.position, 2);
	assert.strictEqual(by.p.position, 2);
	assert.strictEqual(by.c.deltaPos, 1, 'Cody +1 against the baseline (Preston stays in)');
	assert.strictEqual(by.m.deltaPos, 0);
	near(by.c.laps, 9060 / (150.4 - 0.0545 * 30.9), 0.2, 'Cody laps at the flag');
	near(by.p.paceDeltaS, 3.2, 0.05, 'Preston vs Cody s/lap');
	assert.strictEqual(by.c.ahead, null);
	assert.strictEqual(by.c.behind.car, '12');
	assert.ok(by.c.behindS > 0 && by.c.behindS < 60, 'margin to #12: ' + by.c.behindS);
	assert.strictEqual(by.m.ahead.car, '12');
	assert.strictEqual(p.rows[0].ids[0], 'c', 'best first');
});

test('a field at our own pace keeps our place: gaps, laps down and time to the flag line up', () => {
	const f = { a: 0, b: 0, drivers: { x: { offset: 150, se: 0.2, source: 'fit' } }, source: { tire: 'fit', fuel: 'fit' } };
	// We have 100 laps, crossed 20 s ago; 2 h to the flag from now. Cars: ahead by 30 s, a lap up, behind by 10 s, a lap down.
	const raceNow = 15000, flag = raceNow + 7200, our = raceNow - 20;
	const rivals = [
		{ car: 'A', laps: 100, toFlagS: flag - (our - 30), paceS: 150, stopsLeft: 2 },
		{ car: 'B', laps: 101, toFlagS: flag - (our - 5), paceS: 150, stopsLeft: 2 },
		{ car: 'C', laps: 100, toFlagS: flag - (our + 10), paceS: 150, stopsLeft: 2 },
		{ car: 'D', laps: 99, toFlagS: flag - (our - 60), paceS: 150, stopsLeft: 2 }
	];
	const p = M.project({ fit: f, drivers: [{ id: 'x', name: 'X' }], currentId: 'x', currentStretchS: 0, maxDriveS: null,
		timeLeftS: flag - our, car: { lapsDone: 100, fuelLaps: 0, tireAge: 0 }, pit: { toStop: 20, stintLaps: 25, stopS: 60 }, rivals });
	const r = p.rows[0];
	assert.strictEqual(r.position, 3, 'behind A and B, ahead of C and D');
	near(r.ahead.gapS, 30, 0.5, 'still 30 s behind A');
	assert.strictEqual(r.ahead.car, 'A');
	assert.strictEqual(r.behind.car, 'C');
	near(r.behind.gapS, 10, 0.5, 'still 10 s ahead of C');
});

test('drive time is consecutive: a driver with 2.5 h earlier in the day can still finish alone', () => {
	// Cody has been in for 2.5 h of a 3 h limit, 1 h to go; Max drove 2.5 h earlier and is fresh.
	const p = M.project(oneStintLeft({ currentId: 'c', currentStretchS: 2.5 * 3600, timeLeftS: 3600, pit: { toStop: null, stintLaps: 80, stopS: 60 } }));
	const m = p.rows.filter(r => r.ids[0] === 'm')[0];
	assert.deepStrictEqual(m.ids, ['m'], 'Max alone');
	const c = p.rows.filter(r => r.ids[0] === 'c')[0];
	assert.deepStrictEqual(c.ids, ['c', 'm'], 'Cody has 30 min left: paired');
});

test('drive time: a driver who can’t reach the flag is paired with the quickest who can', () => {
	const inp = oneStintLeft({ maxDriveS: 5400 });   // 1.5 h at a time, 2.5 h to go
	const p = M.project(inp);
	const c = p.rows.filter(r => r.ids[0] === 'c')[0];
	assert.deepStrictEqual(c.ids, ['c', 'm']);
	assert.strictEqual(c.label, 'Cody + Max');
	assert.ok(c.stops >= 2, 'the mid-stint change costs a stop');
});

test('drive time: nobody with time left → impossible, with a reason', () => {
	const p = M.project(oneStintLeft({ maxDriveS: 3000 }));
	p.rows.forEach(r => { assert.strictEqual(r.position, null); assert.ok(/drive time/.test(r.note)); });
});

test('no live field: laps at the flag, no positions claimed', () => {
	const p = M.project(oneStintLeft({ rivals: [] }));
	assert.ok(/no live timing/.test(p.why));
	p.rows.forEach(r => { assert.strictEqual(r.position, 1); assert.strictEqual(r.confidence, 'no field data'); });
});

test('missing fit or time: empty with a reason, no throw', () => {
	assert.ok(/green laps/.test(M.project({ fit: null }).why));
	assert.ok(/over/.test(M.project(oneStintLeft({ timeLeftS: 0 })).why));
	assert.ok(/less than a lap/.test(M.project(oneStintLeft({ timeLeftS: 33 })).why));
	assert.strictEqual(M.tiresNow(null, 10, 10), null);
});

test('tires now: no wear term → not worth it by the full 30 s', () => {
	const t = M.tiresNow(M.fit([], DRIVERS), 30, 60);
	assert.strictEqual(t.worth, false);
	near(t.netS, -30, 1e-9, 'net');
	near(t.breakEvenB, 30 / 1800, 1e-9, 'break-even wear');
});

test('tires now: 0.03 s/lap wear over 60 laps on 30-lap tires pays 54 s against 30', () => {
	const t = M.tiresNow({ b: 0.03, source: { tire: 'fit' } }, 30, 60, 30);
	near(t.gainS, 54, 1e-9, 'gain');
	assert.strictEqual(t.worth, true);
});

test('fuel save: the saving for one stop fewer and whether it pays', () => {
	// 60 laps to go, 20 L in, 4 L reserve, 86 L tank, 2.6 L/lap, 2 stops left.
	const s = M.fuelSave({ lapsToGo: 60, fuelLeftL: 20, reserveL: 4, capacityL: 86, rateL: 2.6, stopsLeft: 2, stopS: 60, costPerTenthS: 0.4 });
	near(s.newRateL, (16 + 82) / 60, 1e-9, 'rate for one stop');
	near(s.saveL, 2.6 - 98 / 60, 1e-9, 'save');
	near(s.costS, (2.6 - 98 / 60) / 0.1 * 0.4 * 60, 1e-9, 'cost');
	assert.strictEqual(s.worth, false, 'a 37% save costs far more than a stop');
	const easy = M.fuelSave({ lapsToGo: 40, fuelLeftL: 60, reserveL: 4, capacityL: 86, rateL: 2.6, stopsLeft: 1, stopS: 60 });
	near(easy.saveL, 2.6 - 56 / 40, 1e-9, 'save to make it on what is aboard');
	assert.ok(/nothing to skip/.test(M.fuelSave({ lapsToGo: 10, fuelLeftL: 40, reserveL: 4, capacityL: 86, rateL: 2.6, stopsLeft: 0 }).why));
	assert.ok(M.fuelSave({}).why);
});

// ── Pace from earlier run sheets ─────────────────────────────────────────

const MODELS = { y1: { brand: 'Yokohama', model: 'A052' }, y2: { brand: 'Yokohama', model: 'A052' }, b1: { brand: 'Bridgestone', model: null }, b2: { brand: 'Bridgestone' }, n1: {} };
const ON = (id) => ({ FL: id, FR: id, RL: id, RR: id });

test('tireKey: the brand and model most corners run, none when no brand is recorded', () => {
	assert.deepStrictEqual(M.tireKey(ON('y1'), MODELS), { key: 'yokohama|a052', label: 'Yokohama A052' });
	assert.deepStrictEqual(M.tireKey({ FL: 'b1', FR: 'b2', RL: 'b1', RR: 'y1' }, MODELS), { key: 'bridgestone|', label: 'Bridgestone' });
	assert.strictEqual(M.tireKey(ON('n1'), MODELS), null);
	assert.strictEqual(M.tireKey({}, MODELS), null);
	assert.strictEqual(M.tireKey(ON('zz'), MODELS), null, 'a part with no record');
});

// A sheet's pace as fitByTires returns it: { driverId: { tireKey: { offset, se, laps } } }.
function hist(name, daysBefore, pace) {
	return { name: name, startedAt: Date.UTC(2026, 11, 7) - daysBefore * 86400000, pace: pace };
}
const HERE = Date.UTC(2026, 11, 7, 15);
const Y = 'yokohama|', B = 'bridgestone|';
const LABELS = { [Y]: 'Yokohama', [B]: 'Bridgestone' };
const PD = [{ id: 'c', name: 'Cee' }, { id: 'm', name: 'Em' }, { id: 'p', name: 'Pee' }];
// This sheet: m and p fitted, c not yet.
function hereFit() {
	return { a: -0.05, b: 0, source: { fuel: 'fit', tire: 'fit' }, note: '',
		drivers: { m: { offset: 148.0, se: 0.05, laps: 40, source: 'fit' }, p: { offset: 148.6, se: 0.05, laps: 40, source: 'fit' }, c: { offset: null, laps: 2, source: 'none' } } };
}
const pace = (offset) => ({ offset: offset, se: 0.05, laps: 30 });

test('history: a driver with enough laps here keeps their own pace, said as this race', () => {
	const h = M.historyPace(hereFit(), PD, [], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race' });
	assert.strictEqual(h.drivers.m.offset, 148.0);
	assert.strictEqual(h.drivers.m.source, 'fit');
	assert.strictEqual(h.drivers.m.text, 'this race');
	assert.strictEqual(h.a, -0.05, 'the fit’s other terms carry over');
});

test('history: same tires, pulled by the drivers fitted on both sheets', () => {
	const r1 = hist('Race1', 2, { c: { [B]: pace(150.0) }, m: { [B]: pace(149.5) }, p: { [B]: pace(149.7) } });
	const h = M.historyPace(hereFit(), PD, [r1], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race', labels: LABELS });
	// Shift: m −1.5, p −1.1 → −1.3.
	near(h.drivers.c.offset, 148.7, 1e-9, 'Cee from Race1 moved by −1.3');
	assert.strictEqual(h.drivers.c.source, 'history');
	assert.strictEqual(h.drivers.c.text, 'from Race1, 2 days ago, same tires');
	assert.strictEqual(h.drivers.c.uncertain, false, 'spread 0.4 s');
	assert.ok(/Em −1\.5/.test(h.drivers.c.detail) && /Pee −1\.1/.test(h.drivers.c.detail), h.drivers.c.detail);
});

test('history: other tires, pulled across by drivers who ran both (the tire change measured)', () => {
	// Race1 on Yokohama, this sheet on Bridgestone: m and p are 4.4 and 3.3 s quicker here.
	const r1 = hist('Race1', 2, { c: { [Y]: pace(150.3) }, m: { [Y]: pace(152.4) }, p: { [Y]: pace(151.9) } });
	const h = M.historyPace(hereFit(), PD, [r1], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race', labels: LABELS });
	near(h.drivers.c.offset, 150.3 - 3.85, 1e-9, 'moved by the mean of −4.4 and −3.3');
	assert.strictEqual(h.drivers.c.text, 'from Race1, 2 days ago, adjusted for Bridgestone vs Yokohama ?');
	assert.strictEqual(h.drivers.c.uncertain, true, 'spread 1.1 s is over 1 s');
	assert.ok(/Em −4\.4/.test(h.drivers.c.detail) && /Pee −3\.3/.test(h.drivers.c.detail), h.drivers.c.detail);
});

test('history: a tire change is uncertain even when the drivers who ran both agree', () => {
	const r1 = hist('Race1', 2, { c: { [Y]: pace(150.3) }, m: { [Y]: pace(150.0) }, p: { [Y]: pace(150.6) } });
	const h = M.historyPace(hereFit(), PD, [r1], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race', labels: LABELS });
	near(h.drivers.c.offset, 148.3, 1e-9, 'both −2.0');
	assert.strictEqual(h.drivers.c.uncertain, true);
	assert.ok(/ \?$/.test(h.drivers.c.text), h.drivers.c.text);
	assert.ok(!/differ by over 1 s/.test(h.drivers.c.detail) && /suits every driver alike/.test(h.drivers.c.detail), h.drivers.c.detail);
});

test('history: same tires and drivers who agree within 1 s: no ?', () => {
	const r1 = hist('Race1', 2, { c: { [B]: pace(150.3) }, m: { [B]: pace(150.0) }, p: { [B]: pace(150.6) } });
	const h = M.historyPace(hereFit(), PD, [r1], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race', labels: LABELS });
	assert.strictEqual(h.drivers.c.uncertain, false);
	assert.strictEqual(h.drivers.c.text, 'from Race1, 2 days ago, same tires');
});

test('history: same tires on an older sheet beat other tires on a newer one', () => {
	const old = hist('Test', 30, { c: { [B]: pace(149.0) }, m: { [B]: pace(149.0) } });
	const newer = hist('Race1', 2, { c: { [Y]: pace(150.3) }, m: { [Y]: pace(152.4) } });
	const h = M.historyPace(hereFit(), PD, [newer, old], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race', labels: LABELS });
	assert.ok(/^from Test, 30 days ago, same tires/.test(h.drivers.c.text), h.drivers.c.text);
	near(h.drivers.c.offset, 148.0, 1e-9, 'Em −1.0 → 149.0 − 1.0');
});

test('history: same tires but nobody to pull it across: taken as it was, marked ?', () => {
	const r1 = hist('Race1', 1, { c: { [B]: pace(150.0) } });
	const f = hereFit();
	const h = M.historyPace(f, PD, [r1], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race', labels: LABELS });
	assert.strictEqual(h.drivers.c.offset, 150.0);
	assert.strictEqual(h.drivers.c.text, 'from Race1, 1 day ago, same tires ?');
	assert.strictEqual(h.drivers.c.uncertain, true);
});

test('history: other tires and no common driver: the tire gap from a sheet that ran both', () => {
	const r1 = hist('Race1', 2, { c: { [Y]: pace(150.3) } });
	// A test day where Em ran both: Bridgestone 1.2 s quicker.
	const test1 = hist('Test', 20, { m: { [Y]: pace(151.0), [B]: pace(149.8) } });
	const h = M.historyPace(hereFit(), PD, [r1, test1], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race', labels: LABELS });
	near(h.drivers.c.offset, 149.1, 1e-9, '150.3 − 1.2');
	assert.strictEqual(h.drivers.c.text, 'from Race1, 2 days ago, adjusted for Bridgestone vs Yokohama ?');
	assert.ok(/Em on Test/.test(h.drivers.c.detail), h.drivers.c.detail);
});

test('history: the tire gap across two sheets when no sheet ran both', () => {
	const r1 = hist('Race1', 2, { c: { [Y]: pace(150.3) } });
	const a = hist('Day A', 10, { m: { [B]: pace(149.5) } });
	const b = hist('Day B', 12, { m: { [Y]: pace(151.5) } });
	const h = M.historyPace(hereFit(), PD, [r1, a, b], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race', labels: LABELS });
	near(h.drivers.c.offset, 148.3, 1e-9, '150.3 − 2.0');
});

test('history: no way to measure the tire gap: no pace on these tires, never a guess', () => {
	const r1 = hist('Race1', 2, { c: { [Y]: pace(150.3) } });
	const h = M.historyPace(hereFit(), PD, [r1], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race', labels: LABELS });
	assert.strictEqual(h.drivers.c.offset, null);
	assert.strictEqual(h.drivers.c.source, 'none');
	assert.strictEqual(h.drivers.c.text, 'no pace on these tires');
	assert.ok(/Race1/.test(h.drivers.c.detail) && /Yokohama/.test(h.drivers.c.detail), h.drivers.c.detail);
});

test('history: unknown tires here never count as the same, but common drivers still carry it across', () => {
	const r1 = hist('Race1', 2, { c: { '': pace(150.3) }, m: { '': pace(150.0) } });
	const lone = M.historyPace({ a: 0, b: 0, source: {}, drivers: {} }, PD, [r1], { target: null, hereAt: HERE, here: 'this race', labels: LABELS });
	assert.strictEqual(lone.drivers.c.offset, null, 'nothing to pull it across');
	const h = M.historyPace(hereFit(), PD, [r1], { target: null, hereAt: HERE, here: 'this race', labels: LABELS });
	near(h.drivers.c.offset, 148.3, 1e-9, 'Em −2.0');
	assert.ok(/tires not recorded/.test(h.drivers.c.text), h.drivers.c.text);
});

test('history: none anywhere says so', () => {
	const h = M.historyPace(hereFit(), PD, [], { target: { key: B, label: 'Bridgestone' }, hereAt: HERE, here: 'this race' });
	assert.strictEqual(h.drivers.c.offset, null);
	assert.ok(/no green laps/.test(h.drivers.c.text), h.drivers.c.text);
});

test('fitByTires: one offset per driver per tire model on a sheet', () => {
	const r = race({ order: ['c', 'm', 'c', 'm'] });
	const laps = M.greenLaps(r.rows, r.driverAt);
	// The second half of the race on Bridgestone, 1 s quicker.
	const half = laps.length / 2;
	laps.forEach((l, i) => { l.tireKey = i < half ? Y : B; if (i >= half) { l.lapS -= 1; } });
	const p = M.fitByTires(laps, [{ id: 'c' }, { id: 'm' }]);
	near(p.pace.c[Y].offset - p.pace.c[B].offset, 1, 0.2, 'Cee: Yokohama − Bridgestone');
	near(p.pace.m[Y].offset, 151.9, 0.3, 'Em on Yokohama');
	assert.ok(p.pace.m[B].laps > 0);
});

test('project: a driver with no pace stays in the list, saying why', () => {
	const f = { a: -0.0545, b: 0, source: { fuel: 'fit', tire: 'fit' },
		drivers: { c: { offset: null, source: 'none', text: 'no pace on these tires' }, m: { offset: 151.9, se: 0.1, source: 'fit' }, p: { offset: 153.6, se: 0.1, source: 'fit' } } };
	const base = { fit: f, drivers: [{ id: 'c', name: 'Cody' }, { id: 'm', name: 'Max' }, { id: 'p', name: 'Preston' }], currentId: 'p', currentStretchS: 0, maxDriveS: null,
		timeLeftS: 9120, car: { lapsDone: 0, fuelLaps: 30, tireAge: 30 }, pit: { toStop: 0, stintLaps: 80, stopS: 60 }, rivals: [] };
	const p = M.project(base);
	const c = p.rows.filter(r => r.ids[0] === 'c')[0];
	assert.ok(c, 'row kept');
	assert.strictEqual(c.position, null);
	assert.strictEqual(c.note, 'no pace on these tires');
	assert.strictEqual(p.rows.length, 3);
});

test('project: nobody with a pace still lists each driver with the reason', () => {
	const f = { a: 0, b: 0, source: {}, drivers: { c: { offset: null, text: 'no pace on these tires' }, m: { offset: null, text: 'no green laps here or on earlier sheets' } } };
	const p = M.project({ fit: f, drivers: [{ id: 'c', name: 'Cody' }, { id: 'm', name: 'Max' }], currentId: 'm', timeLeftS: 3600, car: { lapsDone: 0, fuelLaps: 0, tireAge: 0 } });
	assert.ok(/green laps/.test(p.why));
	assert.deepStrictEqual(p.rows.map(r => r.note), ['no pace on these tires', 'no green laps here or on earlier sheets']);
});

// ── Money rules (hand-worked) ───────────────────────────────────────────────

test('pace laps don\'t count toward the laps run on a tank', () => {
	const rows = [{ isPace: true, lap_ms: 160000 }, { isPace: true, lap_ms: 160000 }, { lap_ms: 150000 }, { lap_ms: 150000 }, { lap_ms: 150000 }]
		.map((r) => Object.assign({ flag: 'G', isPit: false, driver_person_id: 'c' }, r));
	const laps = M.greenLaps(rows, null, {});
	assert.deepStrictEqual(laps.map((l) => l.fuelLaps), [1, 2, 3], 'the first green lap is the first lap on the tank');
	assert.deepStrictEqual(laps.map((l) => l.tireAge), [1, 2, 3]);
});

test('a driver with exactly the minimum laps is fitted; one lap fewer is not', () => {
	const lapsOf = (id, n) => Array.from({ length: n }, (_, i) => ({ driverId: id, lapS: 150 - 0.05 * (i + 1), fuelLaps: i + 1, tireAge: i + 1 }));
	const opts = { minLapsPerDriver: 5, minLapsForFit: 5 };
	const five = M.fit(lapsOf('c', 5), [{ id: 'c', name: 'Cody' }], opts);
	assert.deepStrictEqual([five.drivers.c.source, five.drivers.c.laps, five.source.fuel], ['fit', 5, 'fit']);
	const four = M.fit(lapsOf('c', 4), [{ id: 'c', name: 'Cody' }], opts);
	assert.deepStrictEqual([four.drivers.c.source, four.source.fuel], ['none', 'default']);   // no pace of their own: none, never a guessed offset
});

test('a fitted wear within 2 standard errors of 0 is marked zero', () => {
	const r = race();   // the cars' true wear is 0; the fixed noise leaves a fitted term well inside 2 se
	const f = M.fit(M.greenLaps(r.rows, r.driverAt), DRIVERS);
	assert.ok(f.wear && f.wear.se > 0, 'a wear term was fitted');
	assert.ok(Math.abs(f.wear.b) < 2 * f.wear.se, 'inside 2 se: ' + f.wear.b + ' / ' + f.wear.se);
	assert.strictEqual(f.wear.zero, true);
});

test('runFor: a stop without new tires keeps the tire age, with new tires it resets', () => {
	// Lap time = 100 s + 1 s per lap of tire age. Lap 1 takes 101 s, then a 10 s stop.
	const f = { a: 0, b: 1, drivers: { d: { offset: 100 } } };
	const order = [{ driverId: 'd', maxS: 1e9 }];
	const run = (tiresAtStop) => M.runFor(f, 213, { fuelLaps: 0, tireAge: 0 }, order, { toStop: 1, stintLaps: 1, stopS: 10, tiresAtStop });
	// Old tires: lap 2 is 102 s, and 101 + 10 + 102 = 213 s is all the time there is.
	const old = run(false);
	assert.deepStrictEqual([old.laps, old.stops], [2, 1]);
	// New tires: lap 2 is 101 s, leaving 1 s, which runs into the next stop.
	const fresh = run(true);
	assert.deepStrictEqual([fresh.stops], [2]);
});

test('tires now: break-even is not worth it, a second over is', () => {
	// 0.5 s a lap of wear, 20-lap-old tires, 10 laps after the stop: 100 s gained.
	const at = (changeS) => M.tiresNow({ b: 0.5, source: { tire: 'fit' } }, 20, 10, changeS);
	assert.deepStrictEqual([at(100).gainS, at(100).netS, at(100).worth], [100, 0, false]);
	assert.strictEqual(at(99.9).worth, true);
});

console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
