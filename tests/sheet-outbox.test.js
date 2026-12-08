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
const lapsIn = (ls, key) => JSON.parse(ls.getItem(key)).laps;

test('two tabs of one sheet keep their own unsent laps: one tab saving never drops the other\'s', () => {
	const ls = store();
	const a = O.create(ls, P, () => T0, store()), b = O.create(ls, P, () => T0, store());
	a.load(); b.load();
	a.write({ l1: { id: 'l1', lap_ms: 1 } });
	b.write({ l2: { id: 'l2', lap_ms: 2 } });
	b.write({});
	assert.deepStrictEqual(lapsIn(ls, b.key), {}, 'b sent its laps: its key stays, empty, to say the tab is live');
	assert.deepStrictEqual(lapsIn(ls, a.key), { l1: { id: 'l1', lap_ms: 1 } });
});

test('a reload takes its own unsent laps back at once (the tab id lives in sessionStorage; leaving releases the key)', () => {
	const ls = store(), ss = store();
	const a = O.create(ls, P, () => T0, ss);
	a.load();
	a.write({ l1: { id: 'l1', lap_ms: 1, base: { lap_ms: null } } });
	a.release();
	const again = O.create(ls, P, () => T0 + 1000, ss);
	assert.strictEqual(again.key, a.key);
	assert.deepStrictEqual(again.load(), { l1: { id: 'l1', lap_ms: 1, base: { lap_ms: null } } });
	assert.ok(JSON.parse(ls.getItem(a.key)).at > 0, 'claimed again: live');
});

test('a reload that missed its pagehide still takes its own key back once it has gone quiet, like any other', () => {
	let now = T0;
	const ls = store(), ss = store();
	const a = O.create(ls, P, () => now, ss); a.load(); a.write({ l1: { id: 'l1' } });
	now += O.QUIET_MS + 1;
	const again = O.create(ls, P, () => now, ss);
	assert.deepStrictEqual(Object.keys(again.load()), ['l1']);
});

test('a duplicated tab (sessionStorage copied) gets its own key while the first tab is live', () => {
	const ls = store(), ss = store();
	const a = O.create(ls, P, () => T0, ss); a.load(); a.write({ l1: { id: 'l1' } });
	const copy = store(Object.fromEntries(ss.keys().map((k) => [k, ss.getItem(k)])));
	const d = O.create(ls, P, () => T0 + 500, copy);
	assert.deepStrictEqual(d.load(), {});
	assert.notStrictEqual(d.key, a.key);
	assert.deepStrictEqual(lapsIn(ls, a.key), { l1: { id: 'l1' } }, 'the first tab\'s laps stay its own');
	d.write({ l2: { id: 'l2' } });
	assert.deepStrictEqual([lapsIn(ls, a.key), lapsIn(ls, d.key)], [{ l1: { id: 'l1' } }, { l2: { id: 'l2' } }]);
	const reloadCopy = O.create(ls, P, () => T0 + 600, copy);
	assert.strictEqual(reloadCopy.key, d.key, 'the copy keeps its new id across its own reloads');
});

test('a thawed tab whose laps another tab took over does not send them again; laps it changed since stay', () => {
	let now = T0;
	const ls = store();
	const frozen = O.create(ls, P, () => now, store()); frozen.load();
	frozen.write({ l1: { id: 'l1', lap_ms: 1, _v: 1 }, l2: { id: 'l2', lap_ms: 2, _v: 1 } });
	now += O.QUIET_MS + 1;
	const other = O.create(ls, P, () => now, store());
	assert.deepStrictEqual(Object.keys(other.load()).sort(), ['l1', 'l2']);
	// Thawed: l2 was edited after its last write; l3 is new.
	const kept = frozen.write({ l1: { id: 'l1', lap_ms: 1, _v: 1 }, l2: { id: 'l2', lap_ms: 7, _v: 2 }, l3: { id: 'l3', _v: 1 } });
	assert.deepStrictEqual(Object.keys(kept).sort(), ['l2', 'l3']);
	assert.deepStrictEqual(Object.keys(lapsIn(ls, frozen.key)).sort(), ['l2', 'l3']);
	assert.deepStrictEqual(Object.keys(frozen.write(kept)).sort(), ['l2', 'l3'], 'once settled, nothing more is dropped');
});

test('a tab whose key another load claimed (a reload raced a live tab) moves to a key of its own and drops what it handed over', () => {
	const ls = store(), ss = store();
	const a = O.create(ls, P, () => T0, ss); a.load(); a.write({ l1: { id: 'l1' } });
	a.release();
	const b = O.create(ls, P, () => T0 + 10, ss); b.load();   // took a's key and its laps
	const kept = a.write({ l1: { id: 'l1' }, l9: { id: 'l9' } });
	assert.deepStrictEqual(Object.keys(kept), ['l9']);
	assert.notStrictEqual(a.key, b.key);
	assert.deepStrictEqual(Object.keys(lapsIn(ls, b.key)), ['l1']);
});

test('a tab takes over the unsent laps of a tab that has gone quiet, and of the old shared key', () => {
	let now = T0;
	const ls = store({ ['rw-strategy-outbox-' + P]: JSON.stringify({ old: { id: 'old', _v: 1 } }) });
	const gone = O.create(ls, P, () => now, store());
	gone.write(Object.assign(gone.load(), { g: { id: 'g', _v: 3 } }));   // the old shared key reads as released: taken at once
	const live = O.create(ls, P, () => now, store()); live.load();
	live.write({ v: { id: 'v' } });
	now += O.QUIET_MS + 1;
	live.write({ v: { id: 'v' } });   // still alive: it keeps touching its key
	const me = O.create(ls, P, () => now, store());
	const got = me.load();
	assert.deepStrictEqual(Object.keys(got).sort(), ['g', 'old']);
	assert.deepStrictEqual(ls.keys(), [live.key, me.key].sort(), 'the adopted keys are gone; they live on in this tab\'s');
	assert.deepStrictEqual(Object.keys(lapsIn(ls, me.key)).sort(), ['g', 'old']);
});

test('adopting never overwrites this tab\'s own edit of the same lap; between two old outboxes the later one wins', () => {
	let now = T0;
	const ls = store();
	const x = O.create(ls, P, () => now, store()); x.load(); x.write({ l: { id: 'l', lap_ms: 1 } });
	now += 10;
	const y = O.create(ls, P, () => now, store()); y.load(); y.write({ l: { id: 'l', lap_ms: 2 } });
	now += O.QUIET_MS + 1;
	const me = O.create(ls, P, () => now, store());
	assert.strictEqual(me.load().l.lap_ms, 2);
	const z = O.create(ls, P, () => now, store()); z.load(); z.write({ l: { id: 'l', lap_ms: 9 } });
	now += O.QUIET_MS + 1;
	assert.strictEqual(me.adopt({ l: { id: 'l', lap_ms: 5 } }).l.lap_ms, 5);
});

test('a lap kept by a page from before bases comes back with base {}, from its own key and an adopted one', () => {
	const ls = store({
		['rw-strategy-outbox-' + P]: JSON.stringify({ old: { id: 'old', notes: 'x' } }),
		['rw-strategy-outbox-' + P + '.gone']: JSON.stringify({ at: 0, laps: { kept: { id: 'kept', base: { notes: 'a' } } } })
	});
	const laps = O.create(ls, P, () => T0, store()).load();
	assert.deepStrictEqual(laps.old.base, {});
	assert.deepStrictEqual(laps.kept.base, { notes: 'a' }, 'a lap with its base keeps it');
});

test('other sheets and other keys are left alone; broken entries are dropped', () => {
	const ls = store({ 'rw-strategy-outbox-plan-2.x': JSON.stringify({ at: 0, laps: { o: {} } }), 'other': 'x', ['rw-strategy-outbox-' + P + '.bad']: '{not json' });
	const me = O.create(ls, P, () => T0 + 10 * O.QUIET_MS, store());
	assert.deepStrictEqual(me.load(), {});
	assert.deepStrictEqual(ls.keys().filter((k) => k !== me.key), ['other', 'rw-strategy-outbox-plan-2.x']);
});

test('no storage (private mode): the outbox lives in the tab', () => {
	const me = O.create(null, P, () => T0, null);
	assert.deepStrictEqual(me.load(), {});
	assert.deepStrictEqual(me.write({ a: {} }), { a: {} });
	const throwing = { get length() { throw new Error('denied'); }, getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
	const t = O.create(throwing, P, () => T0, throwing);
	assert.deepStrictEqual(t.load(), {});
	assert.deepStrictEqual(t.write({ a: {} }), { a: {} });
});

console.log(passed + ' passed');
