// Tests for public/js/extra-picks.js: the windows' extra drivers and cars, kept per event. Run: node tests/extra-picks.test.js
const assert = require('assert');
const XP = require('../public/js/extra-picks.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const E1 = '01a229e5-92f3-795d-a429-787bf4bc880d';
const E2 = '01a24b77-de3b-7fc6-94db-bb87317cb4d7';
const ev = (i) => '01a229e5-92f3-795d-a429-' + String(i).padStart(12, '0');

test('read: one event\'s picks; another event\'s, nothing saved, or junk read as none', () => {
	const saved = { [E1]: { drivers: ['77|J. Smith'], cars: ['77', '12'] }, [E2]: { cars: ['5'] } };
	assert.deepStrictEqual(XP.read(saved, E1), { drivers: ['77|J. Smith'], cars: ['77', '12'] });
	assert.deepStrictEqual(XP.read(saved, E2), { drivers: [], cars: ['5'] });
	assert.deepStrictEqual(XP.read(null, E1), { drivers: [], cars: [] });
	assert.deepStrictEqual(XP.read({ [E1]: { drivers: 'x', cars: [7, '', 'a b', '12', '12'] } }, E1), { drivers: [], cars: ['12'] });
	assert.deepStrictEqual(XP.read({ [E1]: { drivers: ['J. Smith', '77|', '77|a|b'] } }, E1).drivers, [], 'a driver is car|name');
});

test('write: this event\'s picks go in as the newest; other events kept; an empty event dropped', () => {
	const saved = { [E2]: { cars: ['5'] } };
	const out = XP.write(saved, E1, { drivers: ['77|J. Smith'], cars: [] });
	assert.deepStrictEqual(out, { [E2]: { cars: ['5'] }, [E1]: { drivers: ['77|J. Smith'] } });
	assert.deepStrictEqual(Object.keys(XP.write(out, E2, { cars: ['6'] })), [E1, E2], 'a changed event moves to newest');
	assert.deepStrictEqual(XP.write(out, E1, { drivers: [], cars: [] }), { [E2]: { cars: ['5'] } });
	assert.deepStrictEqual(XP.write({}, 'not-an-id', { cars: ['5'] }), {});
});

test('write: at most MAX_EVENTS events (the oldest go) and MAX_PICKS of a kind', () => {
	let saved = {};
	for (let i = 0; i < XP.MAX_EVENTS + 3; i++) { saved = XP.write(saved, ev(i), { cars: [String(i)] }); }
	const keys = Object.keys(saved);
	assert.strictEqual(keys.length, XP.MAX_EVENTS);
	assert.strictEqual(keys[0], ev(3));
	const many = Array.from({ length: XP.MAX_PICKS + 4 }, (_, i) => String(i + 1));
	assert.strictEqual(XP.write({}, E1, { cars: many })[E1].cars.length, XP.MAX_PICKS);
});

console.log(passed + ' passed');
