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

const LAPF = ['lap_ms', 'notes', 'fuel_added_l', 'stop_data'];

test('a lap edited again while its save was out: rebased on the stored row, my changes kept, the rest from the row', () => {
	const oldBase = { lap_ms: 95000, notes: null, fuel_added_l: null, stop_data: null };
	const sent = { id: 'l', lap_ms: 95000, notes: 'pit', fuel_added_l: null, stop_data: null };
	// The second edit: notes "pit, fuel" and fuel 20.
	const lap = { id: 'l', seq: 4, lap_ms: 95000, notes: 'pit, fuel', fuel_added_l: 20, stop_data: null, base: oldBase };
	// The first save landed; someone else had set a stop reading meanwhile.
	const stored = { id: 'l', lap_ms: '95000', notes: 'pit', fuel_added_l: null, stop_data: { tires: { FL: 1 } } };
	const r = C.rebase(lap, oldBase, sent, stored, LAPF);
	assert.deepStrictEqual(r.base, { lap_ms: '95000', notes: 'pit', fuel_added_l: null, stop_data: { tires: { FL: 1 } } });
	assert.strictEqual(r.lap.notes, 'pit, fuel');
	assert.strictEqual(r.lap.fuel_added_l, 20);
	assert.deepStrictEqual(r.lap.stop_data, { tires: { FL: 1 } }, 'a field this tab left alone takes the stored value');
	assert.strictEqual(r.lap.seq, 4);
	assert.strictEqual(lap.stop_data, null, 'the lap passed in is left alone');
});

test('rebase keeps a real clash: a field I changed that someone else changed before my save landed keeps its old base', () => {
	const oldBase = { lap_ms: 95000, notes: null, fuel_added_l: null, stop_data: null };
	const sent = { lap_ms: 95000, notes: 'pit', fuel_added_l: null, stop_data: null };
	const lap = { lap_ms: 95000, notes: 'pit', fuel_added_l: 25, stop_data: null };
	const stored = { lap_ms: 95000, notes: 'pit', fuel_added_l: '20.00', stop_data: null };
	const r = C.rebase(lap, oldBase, sent, stored, LAPF);
	assert.strictEqual(r.lap.fuel_added_l, 25);
	assert.strictEqual(r.base.fuel_added_l, null, 'base stays what I started from, so the server sees their 20 against my 25');
	assert.strictEqual(r.base.notes, 'pit', 'my own landed change is the new base');
});

test('rebase sends an undo: a change cleared while its save was out goes back, with the landed value as base', () => {
	const oldBase = { lap_ms: 1, notes: null, fuel_added_l: 15, stop_data: null };
	const sent = { lap_ms: 1, notes: 'pit', fuel_added_l: 20, stop_data: { readings: { FL: { kpa: 180 } } } };
	const lap = { lap_ms: 1, notes: null, fuel_added_l: 15, stop_data: null };
	const stored = { lap_ms: 1, notes: 'pit', fuel_added_l: '20.00', stop_data: { readings: { FL: { kpa: 180 } } } };
	const r = C.rebase(lap, oldBase, sent, stored, LAPF);
	assert.ok(!(r.lap.stop_data && r.lap.stop_data.readings && r.lap.stop_data.readings.FL), 'the reading removed stays removed');
	assert.strictEqual(r.base.stop_data.readings.FL.kpa, 180);
	assert.strictEqual(r.lap.notes, null);
	assert.strictEqual(r.base.notes, 'pit');
	assert.strictEqual(r.lap.fuel_added_l, 15);
	assert.strictEqual(r.base.fuel_added_l, '20.00');
});

test('rebase reads the stored "20.00" as the 20 this tab sent: the next change to it does not clash with itself', () => {
	const oldBase = { lap_ms: 1, notes: null, fuel_added_l: null, stop_data: null };
	const sent = { lap_ms: 1, notes: null, fuel_added_l: 20, stop_data: null };
	const lap = { lap_ms: 1, notes: null, fuel_added_l: 25, stop_data: null };
	const stored = { lap_ms: 1, notes: null, fuel_added_l: '20.00', stop_data: null };
	const r = C.rebase(lap, oldBase, sent, stored, LAPF);
	assert.strictEqual(r.lap.fuel_added_l, 25);
	assert.strictEqual(r.base.fuel_added_l, '20.00');
});

test('rebase goes leaf by leaf through a stop: another person\'s reading stays beside mine', () => {
	const oldBase = { lap_ms: 1, notes: null, fuel_added_l: null, stop_data: null };
	const sent = { lap_ms: 1, notes: 'pit', fuel_added_l: null, stop_data: null };
	const lap = { lap_ms: 1, notes: 'pit', fuel_added_l: null, stop_data: { readings: { FR: { kpa: 175 } } } };
	const stored = { lap_ms: 1, notes: 'pit', fuel_added_l: null, stop_data: { readings: { FL: { kpa: 180 } } } };
	const r = C.rebase(lap, oldBase, sent, stored, LAPF);
	assert.deepStrictEqual(r.lap.stop_data, { readings: { FL: { kpa: 180 }, FR: { kpa: 175 } } });
	assert.deepStrictEqual(r.base.stop_data, { readings: { FL: { kpa: 180 } } });
});

test('the base a lap is queued with: an earlier queued edit\'s, else as its editor opened, else this page\'s row, else {} for a new lap', () => {
	const row = { id: 'l', lap_ms: 95000, notes: 'x', fuel_added_l: null, stop_data: null, edit_rev: 2 };
	assert.deepStrictEqual(C.lapBase({ base: { notes: 'first' } }, { notes: 'opened' }, row, LAPF), { notes: 'first' });
	assert.deepStrictEqual(C.lapBase(null, { notes: 'opened' }, row, LAPF), { notes: 'opened' });
	assert.deepStrictEqual(C.lapBase(null, null, row, LAPF), { lap_ms: 95000, notes: 'x', fuel_added_l: null, stop_data: null });
	assert.deepStrictEqual(C.lapBase(null, null, undefined, LAPF), {});
});

test('after a batch lands: a lap unchanged since it was sent leaves the outbox and its stored row becomes the copy', () => {
	const box = { a: { id: 'a', notes: 'pit', _v: 1, base: {} }, d: { id: 'd', deleted: true, _v: 5, base: {} } };
	const res = { saved: ['a', 'd'], laps: [{ id: 'a', notes: 'pit', lap_ms: 1 }] };
	const r = C.settleLaps(box, res, { a: 1, d: 5 }, { a: { id: 'a', notes: 'pit' }, d: { id: 'd', deleted: true } }, LAPF);
	assert.deepStrictEqual(r.outbox, {});
	assert.deepStrictEqual(r.server, { a: { id: 'a', notes: 'pit', lap_ms: 1 }, d: null });
	assert.ok(box.a, 'the outbox passed in is left alone');
});

test('after a batch lands: a lap edited again meanwhile stays queued, rebased on what landed', () => {
	const oldBase = { lap_ms: 95000, notes: null, fuel_added_l: null, stop_data: null };
	const box = { a: { id: 'a', lap_ms: 95000, notes: 'pit, fuel', fuel_added_l: null, stop_data: null, _v: 2, base: oldBase } };
	const res = { saved: ['a'], laps: [{ id: 'a', lap_ms: 95000, notes: 'pit', fuel_added_l: null, stop_data: null }] };
	const r = C.settleLaps(box, res, { a: 1 }, { a: { id: 'a', lap_ms: 95000, notes: 'pit', fuel_added_l: null, stop_data: null } }, LAPF);
	assert.strictEqual(r.outbox.a.notes, 'pit, fuel');
	assert.strictEqual(r.outbox.a.base.notes, 'pit', 'its base is my landed note, so the resend does not clash with it');
	assert.strictEqual(r.outbox.a._v, 2);
});

test('after a batch lands: a new lap merged into someone\'s row and edited again moves to that row, rebased', () => {
	const box = { mine: { id: 'mine', seq: 11, lap_ms: null, notes: 'pit, fuel', fuel_added_l: null, stop_data: null, _v: 2, base: {} } };
	const res = { saved: ['theirs'], merged_into: { mine: 'theirs' }, laps: [{ id: 'theirs', seq: 11, lap_ms: 96000, notes: 'pit', fuel_added_l: null, stop_data: null }] };
	const r = C.settleLaps(box, res, { mine: 1 }, { mine: { id: 'mine', seq: 11, lap_ms: null, notes: 'pit', fuel_added_l: null, stop_data: null } }, LAPF);
	assert.deepStrictEqual(Object.keys(r.outbox), ['theirs']);
	assert.strictEqual(r.outbox.theirs.id, 'theirs');
	assert.strictEqual(r.outbox.theirs.notes, 'pit, fuel');
	assert.strictEqual(r.outbox.theirs.lap_ms, 96000, 'their lap time, which I left blank');
	assert.strictEqual(r.outbox.theirs.base.notes, 'pit');
	assert.strictEqual(r.server.theirs.lap_ms, 96000);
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
	await assert.rejects(C.save(() => Promise.reject(Object.assign(new Error('other'), { status: 409, data: { error: 'Another screen or the bridge is sending this car\'s official laps.', code: 'not_writer' } })), '/u', {}, {}), /other/);
});

process.on('beforeExit', () => {
	if (!process.exitCode) { console.log(passed + ' conflict-core tests passed'); }
});
