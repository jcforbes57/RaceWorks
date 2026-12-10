// Tests for public/js/rw-units.js: a stored figure in the team's units. Run: node tests/rw-units.test.js
const assert = require('assert');
const RWUnits = require('../public/js/rw-units.js');
const K = require('../public/js/sheet-kit.js');
const S = require('../public/js/strategy-engine.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.stack); process.exitCode = 1; }
}
const metric = { fuel: 'L', litresPerUnit: 1, weight: 'kg', kgPerUnit: 1, pressure: 'kPa', kpaPerUnit: 1, temp: 'C' };
const us = { fuel: 'gal', litresPerUnit: 3.785411784, weight: 'lb', kgPerUnit: 0.45359237, pressure: 'psi', kpaPerUnit: 6.894757, temp: 'F' };
const bar = Object.assign({}, metric, { pressure: 'bar', kpaPerUnit: 100 });

test('fuel to 0.1 in the team\'s unit, as on the run sheet', () => {
	assert.strictEqual(RWUnits.create(us).fuel(37.85411784), '10.0');
	assert.strictEqual(RWUnits.create(metric).fuel(12.345), '12.3');
	assert.deepStrictEqual([null, undefined, NaN].map(RWUnits.create(metric).fuel), ['', '', '']);
});

test('weight of the litres at the density, to 0.01', () => {
	assert.strictEqual(RWUnits.create(metric, 0.745).weight(10), '7.45');
	assert.strictEqual(RWUnits.create(us, 0.745).weight(10), '16.42');
	assert.strictEqual(RWUnits.create(metric, null).weight(10), '', 'no density, no weight');
});

test('pressure to the gauge\'s resolution: psi 0.01, bar 0.001, kPa 0.1', () => {
	assert.strictEqual(RWUnits.create(us).pressure(206.84271), '30.00');
	assert.strictEqual(RWUnits.create(bar).pressure(206.84271), '2.068');
	assert.strictEqual(RWUnits.create(metric).pressure(200.04), '200.0');
});

test('the run sheet\'s kit writes fuel and pressure the same way', () => {
	[metric, us, bar].forEach((U) => {
		const k = K.create({ units: U }, S), u = RWUnits.create(U);
		[0, 3.33, 37.85411784, 206.84271].forEach((v) => {
			assert.strictEqual(k.fuel(v), u.fuel(v), U.fuel + ' ' + v);
			assert.strictEqual(k.pOut(v), u.pressure(v), U.pressure + ' ' + v);
		});
	});
});

console.log(passed + ' rw-units tests passed' + (process.exitCode ? ' (some failed, see above)' : ''));
