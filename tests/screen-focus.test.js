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

const sheet = (n) => '01a251ab-dea7-71ac-99df-' + String(n).padStart(12, '0');

test('saved for the person: a focus car per sheet, the set and watch list everywhere', () => {
	const saved = F.toPref({ car: '#44', set: 'list', list: '7, 12' }, PLAN);
	assert.deepStrictEqual(saved, { cars: { [PLAN]: '44' }, set: 'list', list: ['7', '12'] });
	assert.deepStrictEqual(F.fromPref(saved, PLAN), { car: '44', set: 'list', list: ['7', '12'] });
	assert.deepStrictEqual(F.fromPref(saved, OTHER), { car: '', set: 'list', list: ['7', '12'] });
	assert.deepStrictEqual(F.toPref({ set: 'class' }, PLAN), { cars: {}, set: 'class', list: [] }, 'our car: nothing kept for the sheet');
	assert.deepStrictEqual(F.fromPref(null, PLAN), F.DEFAULT);
	assert.deepStrictEqual(F.fromPref({ set: 'bogus', cars: { [PLAN]: '9' } }, PLAN), { car: '9', set: 'near', list: [] });
});

test('picking on another sheet keeps the first sheet\'s car; our car there drops only that sheet\'s', () => {
	const a = F.toPref({ car: '44', set: 'near' }, PLAN);
	const b = F.toPref({ car: '', set: 'class' }, OTHER, a);
	assert.deepStrictEqual(b.cars, { [PLAN]: '44' });
	assert.strictEqual(F.fromPref(b, PLAN).car, '44');
	const c = F.toPref({ car: '7', set: 'class' }, OTHER, b);
	assert.deepStrictEqual(c.cars, { [PLAN]: '44', [OTHER]: '7' });
	assert.deepStrictEqual(F.toPref({ car: '', set: 'class' }, PLAN, c).cars, { [OTHER]: '7' });
});

test('the last 20 sheets are kept; picking again moves a sheet to the newest', () => {
	let p = null;
	for (let n = 1; n <= 21; n++) { p = F.toPref({ car: String(n) }, sheet(n), p); }
	assert.strictEqual(Object.keys(p.cars).length, 20);
	assert.strictEqual(p.cars[sheet(1)], undefined, 'the oldest goes');
	p = F.toPref({ car: '99' }, sheet(2), p);
	p = F.toPref({ car: '5' }, sheet(22), p);
	assert.strictEqual(p.cars[sheet(2)], '99', 'sheet 2 was picked again: newest, kept');
	assert.strictEqual(p.cars[sheet(3)], undefined);
});

test('the saved shape before per-sheet cars still reads; bad entries are dropped', () => {
	assert.strictEqual(F.fromPref({ plan: PLAN, car: '44', set: 'near' }, PLAN).car, '44');
	assert.deepStrictEqual(F.toPref({ car: '' }, OTHER, { plan: PLAN, car: '44', set: 'near' }).cars, { [PLAN]: '44' });
	assert.deepStrictEqual(F.toPref({ car: '' }, OTHER, { cars: { '../x': '1', [PLAN]: '<b>' } }).cars, {});
	assert.deepStrictEqual(F.fromPref({ cars: [], set: 'near' }, PLAN).car, '', 'an empty map that came back as a list');
});

test('resolveSet: a window\'s own choice beats the header; screen follows the header', () => {
	const head = { set: 'class', list: ['44', '7'] };
	assert.deepStrictEqual(F.resolveSet(head, 'near', session(), '3'), ['1', '2', '4', '5']);
	assert.deepStrictEqual(F.resolveSet(head, 'screen', session(), '3'), ['1', '2', '4', '5', '6']);
	assert.deepStrictEqual(F.resolveSet(head, undefined, session(), '3'), ['1', '2', '4', '5', '6']);
	assert.deepStrictEqual(F.resolveSet(head, 'bogus', session(), '3'), ['1', '2', '4', '5', '6']);
	assert.deepStrictEqual(F.resolveSet({ set: 'near' }, 'field', session(), '50'), ['1', '2', '3', '4', '51', '5', '6']);
});

test('resolveSet: list and none, and the focus car is never in the set', () => {
	const head = { set: 'near', list: ['44', '3', '7'] };
	assert.deepStrictEqual(F.resolveSet(head, 'list', session(), '3'), ['44', '7']);
	assert.deepStrictEqual(F.resolveSet(head, 'none', session(), '3'), []);
	['near', 'class', 'field', 'list'].forEach(o => assert.ok(F.resolveSet(head, o, session(), '3').indexOf('3') < 0, o));
	assert.deepStrictEqual(F.resolveSet({ set: 'none' }, 'screen', session(), '3'), []);
});

test('resolveSet: the car argument is the focus car, whatever the stored focus says', () => {
	assert.deepStrictEqual(F.resolveSet({ car: '1', set: 'near' }, 'screen', session(), '6'), ['4', '5']);
});

test('cleanOverride and effectiveSet', () => {
	assert.strictEqual(F.cleanOverride('class'), 'class');
	assert.strictEqual(F.cleanOverride('screen'), '');
	assert.strictEqual(F.cleanOverride('x'), '');
	assert.strictEqual(F.effectiveSet({ set: 'field' }, ''), 'field');
	assert.strictEqual(F.effectiveSet({ set: 'field' }, 'none'), 'none');
});

console.log(passed + ' passed');
