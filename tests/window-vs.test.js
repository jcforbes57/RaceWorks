// Tests for public/js/window-vs.js: each window's own comparison set. Run: node tests/window-vs.test.js
const assert = require('assert');
const WV = require('../public/js/window-vs.js');
const R = require('../public/js/rmonitor.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
function session() {
	const s = new R.Session();
	s.classes = { a: 'GTO' };
	['1', '2', '3', '4', '5', '6'].forEach((n, i) => { const c = s.car('r' + i); c.number = n; c.classId = 'a'; c.position = i + 1; });
	return s;
}
const hubOf = (topics) => ({ get: (k) => topics[k] });

test('a window with no choice follows the header; its own choice beats it for that window only', () => {
	const hub = hubOf({ focus: { set: 'class' }, vs: { stints: 'none', battle: 'near' } });
	assert.deepStrictEqual(WV.resolve(hub, 'field-map', session(), '3'), ['1', '2', '4', '5', '6']);
	assert.deepStrictEqual(WV.resolve(hub, 'stints', session(), '3'), []);
	assert.deepStrictEqual(WV.resolve(hub, 'battle', session(), '3'), ['1', '2', '4', '5']);
});

test('a header change reaches the windows that follow it and not the ones that chose', () => {
	const vs = { stints: 'none' };
	const at = (set) => hubOf({ focus: { set }, vs });
	assert.deepStrictEqual(WV.resolve(at('near'), 'battle', session(), '3'), ['1', '2', '4', '5']);
	assert.deepStrictEqual(WV.resolve(at('none'), 'battle', session(), '3'), []);
	assert.deepStrictEqual(WV.resolve(at('field'), 'stints', session(), '3'), []);
});

test('no vs topic yet (or a junk value): every window follows the header', () => {
	assert.strictEqual(WV.override(hubOf({}), 'battle'), '');
	assert.strictEqual(WV.override(hubOf({ vs: { battle: 'everyone' } }), 'battle'), '');
	assert.strictEqual(WV.override(hubOf({ vs: 'x' }), 'battle'), '');
});

test('the first option shows the header\'s current choice and is the default value', () => {
	const items = WV.items({ set: 'field' });
	assert.strictEqual(items[0].value, 'screen');
	assert.ok(items[0].label.indexOf(WV.LABELS.field) >= 0);
	assert.ok(WV.items({ set: 'near' })[0].label.indexOf('2 ahead + 2 behind') >= 0);
	assert.deepStrictEqual(items.slice(1).map((i) => i.value), ['near', 'class', 'field', 'list', 'none']);
});

test('followers: the open windows without their own choice, by title', () => {
	const hub = hubOf({ vs: { stints: 'class' } });
	assert.deepStrictEqual(WV.followers(hub, ['battle', 'stints', 'field-map', 'strategy']), ['Battle', 'Field map']);
	assert.deepStrictEqual(WV.followers(hubOf({}), []), []);
});

test('first: the set\'s cars ahead of the rest, each group in its own order', () => {
	const rows = [{ car: '9' }, { car: '4' }, { car: '7' }, { car: '2' }];
	assert.deepStrictEqual(WV.first(rows, ['2', '4'], (x) => x.car).map((x) => x.car), ['4', '2', '9', '7']);
	assert.deepStrictEqual(WV.first(rows, [], (x) => x.car).map((x) => x.car), ['9', '4', '7', '2']);
});

console.log(passed + ' passed');
