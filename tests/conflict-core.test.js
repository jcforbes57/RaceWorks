// Tests for public/js/conflict-core.js: what a run sheet save does when someone else changed the same thing first.
// Run: node tests/conflict-core.test.js
'use strict';
const assert = require('assert');
const C = require('../public/js/conflict-core.js');

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e.stack || e.message)); process.exitCode = 1; }
}

const conflict = (over) => Object.assign({
	record: { type: 'lap', id: 'lap-1', label: 'Lap 12' }, rev: 4, by: { name: 'Cody' }, at_ms: 1000, now_ms: 9000, kind: 'edit',
	fields: [{ path: 'lap_ms', label: 'Lap time', base: 95000, mine: 95500, theirs: 95300 }], current: { id: 'lap-1', lap_ms: 95300 },
}, over || {});

test('the base is a copy of the fields asked for, blank ones as null, not shared with the page', () => {
	const copy = { a: 1, doc: { x: 2 }, other: 3 };
	const base = C.baseOf(copy, ['a', 'doc', 'missing']);
	assert.deepStrictEqual(base, { a: 1, doc: { x: 2 }, missing: null });
	copy.doc.x = 9;
	assert.strictEqual(base.doc.x, 2);
});

test('"8 s ago" by the server\'s clock, then minutes and hours', () => {
	assert.strictEqual(C.ago({ at_ms: 1000, now_ms: 9000 }), '8 s ago');
	assert.strictEqual(C.ago({ at_ms: 1000, now_ms: 1500 }), 'just now');
	assert.strictEqual(C.ago({ at_ms: 0, now_ms: 180000 }), '3 min ago');
	assert.strictEqual(C.ago({ at_ms: 0, now_ms: 3 * 3600000 }), '3 h ago');
	assert.strictEqual(C.ago({ at_ms: null, now_ms: 5 }), '');
});

test('the panel names who changed it and when, with theirs and mine per field', () => {
	const t = C.text(conflict(), (path, v) => (v / 1000).toFixed(1));
	assert.strictEqual(t.who, 'Cody changed this 8 s ago');
	assert.deepStrictEqual(t.rows, [{ label: 'Lap time', theirs: '95.3', mine: '95.5' }]);
	assert.strictEqual(C.text(conflict({ by: null })).who, 'Someone else changed this 8 s ago');
	assert.strictEqual(C.text(conflict({ kind: 'deleted_theirs' })).who, 'Cody deleted Lap 12 8 s ago');
	assert.strictEqual(C.text(conflict({ kind: 'insert' })).who, 'Cody logged Lap 12 too, 8 s ago');
	assert.strictEqual(C.text(conflict({ record: { type: 'fuel_command', id: 'f', label: 'Refuelled now' } })).who, 'Cody pressed Refuelled now 8 s ago');
});

test('"Use mine" sends the same values with the base moved to theirs for the clashing field only', () => {
	const sent = { id: 'lap-1', lap_ms: 95500, notes: 'mine', base: { lap_ms: 95000, notes: 'old' } };
	const again = C.resolve(conflict(), 'mine', sent);
	assert.deepStrictEqual(again, { id: 'lap-1', lap_ms: 95500, notes: 'mine', base: { lap_ms: 95300, notes: 'old' } });
	assert.strictEqual(sent.base.lap_ms, 95000, 'the sent body is left alone');
	assert.strictEqual(C.resolve(conflict(), 'theirs', sent), null);
});

test('"Use mine" on a nested reading sets that reading in the base', () => {
	const c = conflict({ record: { type: 'run', id: 'r', label: 'Run' }, fields: [{ path: 'start.cold.FL', base: null, mine: 125, theirs: 120 }] });
	const again = C.resolve(c, 'mine', { data: { start: { cold: { FL: 125 } } }, base: { start: {} } });
	assert.deepStrictEqual(again.base, { start: { cold: { FL: 120 } } });
});

test('"Use mine" on a lap logged twice edits their row, from a blank base with their clashing values', () => {
	const c = conflict({ kind: 'insert', record: { type: 'lap', id: 'theirs', label: 'Lap 23' }, rev: 1 });
	const again = C.resolve(c, 'mine', { id: 'mine', seq: 23, lap_ms: 95500 });
	assert.deepStrictEqual(again, { id: 'theirs', seq: 23, lap_ms: 95500, base: { lap_ms: 95300 } });
});

test('"Use mine" on their driver makes the base driver a typed one', () => {
	const c = conflict({ fields: [{ path: 'driver_person_id', base: 'p1', mine: 'p2', theirs: 'p3' }] });
	const again = C.resolve(c, 'mine', { driver_person_id: 'p2', base: { driver_person_id: 'p1', driver_carried: 1 } });
	assert.deepStrictEqual(again.base, { driver_person_id: 'p3' });
});

test('"Use mine" on a fuel press sends it again having seen theirs', () => {
	const c = conflict({ record: { type: 'fuel_command', id: 'cmd-9', label: 'Refuelled now' } });
	assert.deepStrictEqual(C.resolve(c, 'mine', { kind: 'refuel', client_id: 'x', seen: null }), { kind: 'refuel', client_id: 'x', seen: 'cmd-9' });
});

test('a save button says who changed it first and where to answer; other failures get the caller\'s words', () => {
	assert.strictEqual(C.heldText({ conflict: [conflict()] }), 'Not saved: Cody changed it first. Choose above.');
	assert.strictEqual(C.heldText({ conflict: [conflict(), conflict({ by: null }), conflict()] }), 'Not saved: Cody, Someone else changed it first. Choose above.');
	assert.strictEqual(C.heldText(new Error('offline')), null);
	assert.strictEqual(C.heldText('numbers'), null);
});

test('a lap edited again while its save was out: rebased on the stored row, my changes kept, the rest from the row', () => {
	const fields = ['lap_ms', 'notes', 'fuel_added_l', 'stop_data'];
	const oldBase = { lap_ms: 95000, notes: null, fuel_added_l: null, stop_data: null };
	// First edit (in flight): notes "pit". Second edit: notes "pit, fuel" and fuel 20.
	const lap = { id: 'l', seq: 4, lap_ms: 95000, notes: 'pit, fuel', fuel_added_l: 20, stop_data: null, base: oldBase };
	// The first save landed; meanwhile someone else set a stop reading on the same lap.
	const stored = { id: 'l', lap_ms: 95000, notes: 'pit', fuel_added_l: null, stop_data: { tires: { FL: 1 } }, edit_rev: 3 };
	const r = C.rebase(lap, oldBase, stored, fields);
	assert.deepStrictEqual(r.base, { lap_ms: 95000, notes: 'pit', fuel_added_l: null, stop_data: { tires: { FL: 1 } } });
	assert.strictEqual(r.lap.notes, 'pit, fuel');
	assert.strictEqual(r.lap.fuel_added_l, 20);
	assert.deepStrictEqual(r.lap.stop_data, { tires: { FL: 1 } }, 'a field this tab left alone takes the stored value');
	assert.strictEqual(lap.stop_data, null, 'the lap passed in is left alone');
});

test('save: a 409 with conflicts is handed to onConflict and resolves; other failures still fail', async () => {
	let got = null;
	const clash = Object.assign(new Error('x'), { status: 409, data: { conflicts: [conflict()] } });
	const res = await C.save(() => Promise.reject(clash), '/u', { a: 1 }, { onConflict: (list, body) => { got = [list.length, body.a]; } });
	assert.deepStrictEqual(res.conflict.length, 1);
	assert.deepStrictEqual(got, [1, 1]);
	const ok = await C.save(() => Promise.resolve({ ok: true }), '/u', {}, {});
	assert.deepStrictEqual(ok, { ok: true });
	await assert.rejects(C.save(() => Promise.reject(Object.assign(new Error('gone'), { status: 500 })), '/u', {}, {}), /gone/);
	await assert.rejects(C.save(() => Promise.reject(Object.assign(new Error('other'), { status: 409, data: { error: 'not_writer' } })), '/u', {}, {}), /other/);
});

process.on('beforeExit', () => {
	if (!process.exitCode) { console.log(passed + ' conflict-core tests passed'); }
});
