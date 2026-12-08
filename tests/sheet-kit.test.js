// Tests for public/js/sheet-kit.js: the run sheet's shared formatting. Run: node tests/sheet-kit.test.js
const assert = require('assert');
const K = require('../public/js/sheet-kit.js');
const S = require('../public/js/strategy-engine.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const metric = { units: { fuel: 'L', litresPerUnit: 1, pressure: 'kPa', kpaPerUnit: 1, temp: 'C' } };
const us = {
	units: { fuel: 'gal', litresPerUnit: 3.785411784, pressure: 'psi', kpaPerUnit: 6.894757, temp: 'F' },
	tires: { positions: ['FL', 'FR', 'RL', 'RR'], sets: [{ id: 's3', name: 'Set 3', tires: { FL: 'a', FR: 'b', RL: 'c', RR: 'd' } }],
		tires: [{ id: 'a', label: 'T-A (Set 3)' }, { id: 'b', label: 'T-B' }, { id: 'c', label: 'T-C' }, { id: 'd', label: 'T-D' }, { id: 'e', label: 'T-E' }] },
	drivers: [{ id: 'p1', name: 'Max' }]
};

test('lap and clock times', () => {
	const k = K.create(metric, S);
	assert.strictEqual(k.fmt(95500), S.fmtMs(95500, false, 3));
	assert.strictEqual(k.fmtClock(3723000), S.fmtMs(3723000, true, 0));
	assert.strictEqual(k.fmt(null), '');
	assert.strictEqual(k.fmtClock(undefined), '');
});

test('fuel, pressure and temperature in the team\'s units, and back', () => {
	const k = K.create(us, S);
	assert.strictEqual(k.fuel(37.85411784), '10.0');
	assert.strictEqual(k.toLitres('2'), 7.57);
	assert.strictEqual(k.toLitres(''), null);
	assert.ok(Number.isNaN(k.toLitres('x')));
	assert.strictEqual(k.pOut(206.84271), '30.00');
	assert.strictEqual(k.pIn('30'), 206.84);
	assert.strictEqual(k.tOut(100), '212');
	assert.strictEqual(k.tIn('212'), 100);
	const m = K.create(metric, S);
	assert.strictEqual(m.pOut(200.04), '200.0');
	assert.strictEqual(m.tOut(21.4), '21');
});

test('n1, jugs, delta and h:mm:ss lengths', () => {
	const k = K.create(metric, S);
	assert.strictEqual(k.n1(3.25), '3.3');
	assert.strictEqual(k.n1(Infinity), '');
	assert.strictEqual(k.jugs(2.2), '3 (2.2)');
	assert.strictEqual(k.jugs(2), '2 (2.0)');
	assert.strictEqual(k.delta(1500), '+1.500');
	assert.strictEqual(k.delta(-250), '−0.250');
	assert.strictEqual(k.delta(0), '±0.000');
	assert.strictEqual(K.clockLen(59999), '0:59');
	assert.strictEqual(K.clockLen(3723000), '1:02:03');
});

test('bands: green above warn, yellow to danger, red at 0, readable text', () => {
	assert.deepStrictEqual(K.band(30, 20, 10), { bg: 'rgb(46, 125, 50)', fg: '#fff' });
	assert.deepStrictEqual(K.band(15, 20, 10), { bg: 'rgb(242, 196, 24)', fg: '#111' });
	assert.deepStrictEqual(K.band(0, 20, 10), { bg: 'rgb(198, 40, 40)', fg: '#fff' });
	assert.strictEqual(K.band(null, 20, 10), null);
});

test('tire set labels: the set, a swapped set marked *, Mixed, nothing', () => {
	const k = K.create(us, S);
	assert.strictEqual(k.setLabel('s3', { FL: 'a', FR: 'b', RL: 'c', RR: 'd' }), 'Set 3');
	assert.strictEqual(k.setLabel('s3', { FL: 'e', FR: 'b', RL: 'c', RR: 'd' }), 'Set 3*');
	assert.strictEqual(k.setLabel(null, { FL: 'a' }), 'Mixed');
	assert.strictEqual(k.setLabel('s3', {}), '');
	assert.strictEqual(k.tiresTitle({ FL: 'a', FR: 'zz' }), 'FL T-A · FR ? · RL — · RR —');
	assert.strictEqual(k.driverNames.p1, 'Max');
});

console.log(passed + ' passed');
