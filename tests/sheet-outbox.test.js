// Tests for public/js/sheet-outbox.js: each tab's unsent laps in localStorage. Run: node tests/sheet-outbox.test.js
const assert = require('assert');
const O = require('../public/js/sheet-outbox.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}
// localStorage stand-in.
function store(init) {
	const m = new Map(Object.entries(init || {}));
	return {
		get length() { return m.size; },
		key(i) { return [...m.keys()][i] ?? null; },
		getItem(k) { return m.has(k) ? m.get(k) : null; },
		setItem(k, v) { m.set(k, String(v)); },
		removeItem(k) { m.delete(k); },
		keys() { return [...m.keys()].sort(); }
	};
}
const P = 'plan-1';
const T0 = 1700000000000;

test('two tabs of one sheet keep their own unsent laps: one tab saving never drops the other\'s', () => {
	const ls = store();
	const a = O.create(ls, P, () => T0), b = O.create(ls, P, () => T0);
	a.write({ l1: { id: 'l1', lap_ms: 1 } });
	b.write({ l2: { id: 'l2', lap_ms: 2 } });
	b.write({});
	assert.strictEqual(ls.keys().length, 1, 'b sent its laps: only its key goes');
	assert.deepStrictEqual(JSON.parse(ls.getItem(a.key)).laps, { l1: { id: 'l1', lap_ms: 1 } });
});

test('a tab takes over the unsent laps of a tab that has gone quiet (closed or reloaded), and of the old shared key', () => {
	let now = T0;
	const ls = store({ ['rw-strategy-outbox-' + P]: JSON.stringify({ old: { id: 'old', _v: 1 } }) });
	const gone = O.create(ls, P, () => now);
	gone.write({ g: { id: 'g', _v: 3 } });
	const live = O.create(ls, P, () => now);
	live.write({ v: { id: 'v' } });
	now += O.QUIET_MS + 1;
	live.write({ v: { id: 'v' } });   // still alive: it keeps touching its key
	const me = O.create(ls, P, () => now);
	const got = me.load();
	assert.deepStrictEqual(Object.keys(got).sort(), ['g', 'old']);
	assert.deepStrictEqual(ls.keys(), [live.key, me.key].sort(), 'the adopted keys are gone; they live on in this tab\'s');
	assert.deepStrictEqual(Object.keys(JSON.parse(ls.getItem(me.key)).laps).sort(), ['g', 'old']);
});

test('adopting never overwrites this tab\'s own edit of the same lap; between two old outboxes the later one wins', () => {
	let now = T0;
	const ls = store();
	const x = O.create(ls, P, () => now); x.write({ l: { id: 'l', lap_ms: 1 } });
	now += 10;
	const y = O.create(ls, P, () => now); y.write({ l: { id: 'l', lap_ms: 2 } });
	now += O.QUIET_MS + 1;
	const me = O.create(ls, P, () => now);
	assert.strictEqual(me.load().l.lap_ms, 2);
	const z = O.create(ls, P, () => now); z.write({ l: { id: 'l', lap_ms: 9 } });
	now += O.QUIET_MS + 1;
	assert.strictEqual(me.adopt({ l: { id: 'l', lap_ms: 5 } }).l.lap_ms, 5);
});

test('other sheets and other keys are left alone; broken entries are dropped', () => {
	const ls = store({ 'rw-strategy-outbox-plan-2.x': JSON.stringify({ at: 0, laps: { o: {} } }), 'other': 'x', ['rw-strategy-outbox-' + P + '.bad']: '{not json' });
	const me = O.create(ls, P, () => T0 + 10 * O.QUIET_MS);
	assert.deepStrictEqual(me.load(), {});
	assert.deepStrictEqual(ls.keys(), ['other', 'rw-strategy-outbox-plan-2.x']);
});

test('no storage (private mode): the outbox lives in the tab', () => {
	const me = O.create(null, P, () => T0);
	assert.deepStrictEqual(me.load(), {});
	me.write({ a: {} });
	const throwing = { get length() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
	const t = O.create(throwing, P, () => T0);
	assert.deepStrictEqual(t.load(), {});
	t.write({ a: {} });
});

console.log(passed + ' passed');
