// Tests for public/js/screen-focus.js: the focus car and its comparison set. Run: node tests/screen-focus.test.js
const assert = require('assert');
const F = require('../public/js/screen-focus.js');
const R = require('../public/js/rmonitor.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
// Class A: 1, 2, 3, 4, 5, 6 in that order; class B: 50, 51.
function session() {
	const s = new R.Session();
	s.classes = { a: 'GTO', b: 'TCR' };
	[['1', 'a', 1], ['50', 'b', 2], ['2', 'a', 3], ['3', 'a', 4], ['4', 'a', 5], ['51', 'b', 6], ['5', 'a', 7], ['6', 'a', 8]].forEach(([n, cls, pos], i) => {
		const c = s.car('r' + i);
		c.number = n; c.classId = cls; c.position = pos;
	});
	return s;
}

test('clean: known sets only, car and list as plain numbers, the default near', () => {
	assert.deepStrictEqual(F.clean(null), { car: '', set: 'near', list: [] });
	assert.deepStrictEqual(F.clean({ car: '#12', set: 'list', list: '7, #44 44;  bad!x 9' }), { car: '12', set: 'list', list: ['7', '44', '9'] });
	assert.deepStrictEqual(F.clean({ set: 'everyone', car: '<b>' }), { car: '', set: 'near', list: [] });
	assert.strictEqual(F.clean({ list: Array.from({ length: 30 }, (_, i) => String(i)) }).list.length, 20);
});

test('near: two ahead and two behind in the focus car\'s class, ours by default', () => {
	assert.deepStrictEqual(F.compare(session(), {}, '3'), ['1', '2', '4', '5']);
	assert.deepStrictEqual(F.compare(session(), { car: '1' }, '3'), ['2', '3'], 'the leader has no one ahead');
	assert.deepStrictEqual(F.compare(session(), { car: '6' }, '3'), ['4', '5']);
	assert.deepStrictEqual(F.compare(session(), { car: '50' }, '3'), ['51']);
});

test('class, field, list, none', () => {
	assert.deepStrictEqual(F.compare(session(), { set: 'class' }, '3'), ['1', '2', '4', '5', '6']);
	assert.deepStrictEqual(F.compare(session(), { set: 'field', car: '50' }, '3'), ['1', '2', '3', '4', '51', '5', '6']);
	assert.deepStrictEqual(F.compare(session(), { set: 'list', list: ['44', '3', '7'] }, '3'), ['44', '7'], 'the watch list, the focus car left out, even cars not in the session');
	assert.deepStrictEqual(F.compare(session(), { set: 'none' }, '3'), []);
});

test('no session or a focus car not in it: nothing to compare, but a watch list still stands', () => {
	assert.deepStrictEqual(F.compare(null, {}, '3'), []);
	assert.deepStrictEqual(F.compare(session(), {}, '99'), []);
	assert.deepStrictEqual(F.compare(null, { set: 'list', list: ['5'] }, '3'), ['5']);
	assert.strictEqual(F.carOf(F.clean({}), '979'), '979');
	assert.strictEqual(F.carOf(F.clean({ car: '12' }), '979'), '12');
});

const PLAN = '01a251ab-dea7-71ac-99df-e668c9daf452';
const OTHER = '01a251ab-deac-739e-9184-6e9629665e06';

test('saved for the person: the car only on the sheet it was picked on, the set and watch list everywhere', () => {
	const saved = F.toPref({ car: '#44', set: 'list', list: '7, 12' }, PLAN);
	assert.deepStrictEqual(saved, { plan: PLAN, car: '44', set: 'list', list: ['7', '12'] });
	assert.deepStrictEqual(F.fromPref(saved, PLAN), { car: '44', set: 'list', list: ['7', '12'] });
	assert.deepStrictEqual(F.fromPref(saved, OTHER), { car: '', set: 'list', list: ['7', '12'] });
	assert.deepStrictEqual(F.toPref({ set: 'class' }, PLAN), { plan: '', car: '', set: 'class', list: [] }, 'our car: no sheet to tie it to');
	assert.deepStrictEqual(F.fromPref(null, PLAN), F.DEFAULT);
	assert.deepStrictEqual(F.fromPref({ set: 'bogus', car: '9', plan: PLAN }, PLAN), { car: '9', set: 'near', list: [] });
});

console.log(passed + ' passed');
