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

test('greenLaps leaves out in-laps, out-laps, yellows, excluded laps and outliers', () => {
	const rows = [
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
	assert.deepStrictEqual(got.map(l => l.fuelLaps), [1, 2, 4], 'laps since the fill restart after the pit row');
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

test('thin data falls back to the defaults by first name', () => {
	const r = race({ len: 3 });
	const f = M.fit(M.greenLaps(r.rows, r.driverAt), DRIVERS.concat([{ id: 'x', name: 'Zed' }]));
	assert.strictEqual(f.source.fuel, 'default');
	assert.strictEqual(f.drivers.c.offset, 150.4);
	assert.strictEqual(f.drivers.p.source, 'default');
	assert.strictEqual(f.drivers.x.source, 'none');
	assert.ok(/defaults/.test(f.note));
});

test('a driver short of laps takes the default, moved by the fitted drivers’ shift', () => {
	const r = race({ order: ['c', 'm', 'c', 'm'] });
	r.rows.forEach((row, i) => { row.lap_ms += 1000; });           // a slower day: +1 s for everyone
	const f = M.fit(M.greenLaps(r.rows, r.driverAt), DRIVERS);
	assert.strictEqual(f.drivers.p.source, 'default');
	near(f.drivers.p.offset, 154.6, 0.2, 'Preston default + 1 s');
});

// One stint left, ~60 laps: in the pits now (stop costs 60 s), 3 h max drive.
function oneStintLeft(extra) {
	const f = M.fit([], DRIVERS);    // Race1 defaults
	return Object.assign({
		fit: f,
		drivers: [{ id: 'c', name: 'Cody', drivenS: 900 }, { id: 'm', name: 'Max', drivenS: 900 }, { id: 'p', name: 'Preston', drivenS: 900 }],
		currentId: 'p',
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

test('drive time: a driver who can’t reach the flag is paired with the quickest who can', () => {
	const inp = oneStintLeft();
	inp.drivers[0].drivenS = 3 * 3600 - 1800;     // Cody: 30 min left
	const p = M.project(inp);
	const c = p.rows.filter(r => r.ids[0] === 'c')[0];
	assert.deepStrictEqual(c.ids, ['c', 'm']);
	assert.strictEqual(c.label, 'Cody + Max');
	assert.ok(c.stops >= 2, 'the mid-stint change costs a stop');
});

test('drive time: nobody with time left → impossible, with a reason', () => {
	const inp = oneStintLeft();
	inp.drivers.forEach(d => { d.drivenS = 3 * 3600 - 600; });
	const p = M.project(inp);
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

console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
