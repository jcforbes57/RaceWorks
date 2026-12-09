// Tests for public/js/sheet-columns.js: the lap table's columns and CSV. Run: node tests/sheet-columns.test.js
'use strict';
const assert = require('assert');
const C = require('../public/js/sheet-columns.js');
const K = require('../public/js/sheet-kit.js');
const S = require('../public/js/strategy-engine.js');
const L = require('../public/js/sheet-layout.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const boot = { units: { fuel: 'L', litresPerUnit: 1, pressure: 'kPa', kpaPerUnit: 1, temp: 'C' }, drivers: [{ id: 'p1', name: 'Max' }],
	tires: { positions: ['FL', 'FR', 'RL', 'RR'], sets: [], tires: [] } };
function columns(mode, thresholds, plan) {
	return C.create({ S, K: K.create(boot, S), U: boot.units, state: { plan: plan || { fueling: 'rig' } }, mode: () => mode, thresholds: () => thresholds || null });
}
const GREEN = 'rgb(46, 125, 50)', YELLOW = 'rgb(242, 196, 24)';

test('the columns are the ones the layout lists, in its order', () => {
	assert.deepStrictEqual(Object.keys(columns('race').COL), L.COLUMNS.map((c) => c[0]));
});

test('a jug event swaps Secs to full for Jugs to full and adds Jugs to end', () => {
	const rig = columns('race').buildCols(false).map((c) => c[0]);
	const jug = columns('race').buildCols(true).map((c) => c[0]);
	assert.ok(rig.includes('Secs to full') && !rig.includes('Jugs to full') && !rig.includes('Jugs to end'), rig.join('|'));
	assert.ok(jug.includes('Jugs to full') && jug.includes('Jugs to end') && !jug.includes('Secs to full'), jug.join('|'));
	assert.strictEqual(jug.indexOf('Jugs to full'), rig.indexOf('Secs to full'));
});

test('qualifying shows laps run only: no stops, stints or fuel to add', () => {
	const q = columns('qualifying').buildCols(false).map((c) => c[0]);
	assert.deepStrictEqual(q, ['Lap', 'Incl.', 'Driver', 'Flag', 'Lap time', 'Δ best', 'Fuel left L', 'Laps to res.', 'Elapsed', 'Time left', 'Tires', 'Notes']);
});

test('the logger channels the plan picked sit before Notes', () => {
	const plan = { fueling: 'rig', data_columns: ['oil_t'], logger: { live: false, laps: { 3: { oil_t: 101.26 } } } };
	const cols = columns('practice', null, plan).buildCols(false);
	assert.deepStrictEqual(cols.slice(-2).map((c) => c[0]), ['oil_t', 'Notes']);
	assert.strictEqual(cols[cols.length - 2][1]({ raceLap: 3 }), '101');
	assert.strictEqual(cols[cols.length - 2][1]({ raceLap: 4 }), '');
});

test('a logger value under 100 shows two decimals, from 100 none; a live logger reads by the telemetry lap', () => {
	const plan = { fueling: 'rig', data_columns: ['v'], logger: { live: false, laps: { 1: { v: 99.456 }, 2: { v: 100 } } } };
	const col = columns('practice', null, plan).buildCols(false).find((c) => c[0] === 'v');
	assert.strictEqual(col[1]({ raceLap: 1 }), '99.46');
	assert.strictEqual(col[1]({ raceLap: 2 }), '100');
	const live = { fueling: 'rig', data_columns: ['v'], logger: { live: true, byTelemetry: { t9: { v: 1.5 } } } };
	const lcol = columns('practice', null, live).buildCols(false).find((c) => c[0] === 'v');
	assert.strictEqual(lcol[1]({ telemetry_lap_id: 't9', raceLap: 1 }), '1.50');
	assert.strictEqual(lcol[1]({ telemetry_lap_id: 't8', raceLap: 1 }), '');
});

test('fuel and laps to reserve band at the defaults until the summary has thresholds', () => {
	const c = columns('race');
	assert.strictEqual(c.fuelBand(21).bg, GREEN);
	assert.strictEqual(c.fuelBand(20).bg, YELLOW);
	assert.strictEqual(c.lapsBand(11).bg, GREEN);
	assert.strictEqual(c.lapsBand(10).bg, YELLOW);
	// Below the danger line the colour shades from yellow toward red.
	assert.strictEqual(c.fuelBand(15).bg, YELLOW);
	assert.notStrictEqual(c.fuelBand(5).bg, YELLOW);
	assert.strictEqual(c.lapsBand(8).bg, YELLOW);
	assert.notStrictEqual(c.lapsBand(3).bg, YELLOW);
	const t = columns('race', { fuelWarn: 30, fuelDanger: 10, lapsWarn: 6, lapsDanger: 2 });
	assert.strictEqual(t.fuelBand(25).bg, YELLOW);
	assert.strictEqual(t.lapsBand(7).bg, GREEN);
});

test('the CSV quotes a value holding a quote, comma or line break, and writes nothing for a blank', () => {
	const text = C.csv([['Lap', (r) => r.a], ['Note, short', (r) => r.b]], [{ a: 'say "hi"', b: null }, { a: '1\n2', b: 3 }]);
	assert.strictEqual(text, 'Lap,"Note, short"\n"say ""hi""",\n"1\n2",3');
});

console.log(passed + ' passed');
