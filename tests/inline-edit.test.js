/*
 * Tests for public/js/inline-edit.js, the pure rules behind editing a lap
 * table cell in place. Run with:
 *
 *     node tests/inline-edit.test.js
 */
'use strict';

const assert = require('assert');
const S = require('../public/js/strategy-engine.js');
const IE = require('../public/js/inline-edit.js');

let passed = 0;
function test(name, fn) {
	try {
		fn();
		passed++;
	} catch (e) {
		console.error('FAIL: ' + name);
		console.error(e.message);
		process.exitCode = 1;
	}
}

// Gallons-free: 1 unit = 1 litre keeps the arithmetic readable.
const ctx = {
	parseMs: S.parseMs,
	toLitres: (t) => { t = String(t || '').trim().replace(',', '.'); if (t === '') { return null; } const v = Number(t); return isFinite(v) ? v : NaN; },
	numOrNull: (t) => { t = String(t || '').trim().replace(',', '.'); if (t === '') { return null; } const v = Number(t); return isFinite(v) ? v : NaN; },
	fuel: (l) => l.toFixed(1)
};
const lap = (o) => Object.assign({ id: 'a', seq: 3, flag: 'G', driver_person_id: 'd1', lap_ms: 95500, is_pit: 0, full_tank: 0, excluded: 0,
	fuel_in_car_l: null, fuel_added_l: null, seconds_plugged: null, dash_fuel_used_l: null, notes: null, stop_data: null }, o || {});

test('lap time accepts 2:31.460 and 151.46', () => {
	assert.strictEqual(IE.applyEdit(lap(), 'lapTime', '2:31.460', ctx).lap.lap_ms, 151460);
	assert.strictEqual(IE.applyEdit(lap(), 'lapTime', '151.46', ctx).lap.lap_ms, 151460);
});

test('lap time that is not a time is refused with the form\'s message', () => {
	const r = IE.applyEdit(lap(), 'lapTime', 'abc', ctx);
	assert.strictEqual(r.lap, undefined);
	assert.strictEqual(r.error, 'Lap time should look like 1:35.500 or 95.5');
});

test('blank lap time is refused except on a pace lap', () => {
	assert.strictEqual(IE.applyEdit(lap(), 'lapTime', ' ', ctx).error, 'Enter the lap time (only pace laps can be left blank).');
	assert.strictEqual(IE.applyEdit(lap({ flag: 'P' }), 'lapTime', '', ctx).lap.lap_ms, null);
});

test('used dash parses a number, blank clears it, text is refused', () => {
	assert.strictEqual(IE.applyEdit(lap(), 'usedDash', '2,5', ctx).lap.dash_fuel_used_l, 2.5);
	assert.strictEqual(IE.applyEdit(lap({ dash_fuel_used_l: 2 }), 'usedDash', '', ctx).lap.dash_fuel_used_l, null);
	assert.strictEqual(IE.applyEdit(lap(), 'usedDash', 'x', ctx).error, 'Fuel and seconds must be numbers.');
});

test('used dash left as it opened saves the stored value: no rounding, no change', () => {
	const stored = lap({ dash_fuel_used_l: '37.42' });
	assert.strictEqual(IE.initialText(stored, 'usedDash', ctx), '37.4');
	const same = IE.applyEdit(stored, 'usedDash', '37.4', ctx);
	assert.strictEqual(same.lap.dash_fuel_used_l, '37.42');
	assert.strictEqual(same.changed, false);
	assert.strictEqual(IE.applyEdit(stored, 'usedDash', ' 37.4 ', ctx).changed, false, 'surrounding spaces');
	assert.strictEqual(IE.applyEdit(stored, 'usedDash', '37.5', ctx).lap.dash_fuel_used_l, 37.5, 'an edit saves what was typed');
});

test('used dash opens on the value the sheet shows (anchored), and an edit of it is what was typed', () => {
	const shown = Object.assign({}, ctx, { shownDash: (l) => (l.id === 'a' ? 38.79 : null) });
	const stored = lap({ dash_fuel_used_l: '40.52' });
	assert.strictEqual(IE.initialText(stored, 'usedDash', shown), '38.8');
	const same = IE.applyEdit(stored, 'usedDash', '38.8', shown);
	assert.strictEqual(same.changed, false, 'leaving the shown value saves nothing');
	assert.strictEqual(same.lap.dash_fuel_used_l, '40.52');
	assert.strictEqual(IE.applyEdit(stored, 'usedDash', '38.6', shown).lap.dash_fuel_used_l, 38.6);
	assert.strictEqual(IE.initialText(stored, 'usedDash', Object.assign({}, ctx, { shownDash: () => null })), '40.5', 'not anchored: the stored value');
});

test('used dash compares with the text the editor opened with, not what it would open with now', () => {
	const stored = lap({ dash_fuel_used_l: '40.52' });
	const later = Object.assign({}, ctx, { shownDash: () => 38.6 });  // k moved while the cell was open
	const same = IE.applyEdit(stored, 'usedDash', '38.8', later, '38.8');
	assert.strictEqual(same.changed, false, 'left as opened: nothing saved');
	assert.strictEqual(same.lap.dash_fuel_used_l, '40.52');
	assert.strictEqual(IE.applyEdit(stored, 'usedDash', '38.6', later, '38.8').lap.dash_fuel_used_l, 38.6, 'a change is still what was typed');
});

test('lap form: dashToSave sends the stored value when the text is what the form opened with', () => {
	const stored = lap({ dash_fuel_used_l: '37.42' });
	const opening = IE.dashOpening(stored, ctx);
	assert.strictEqual(IE.dashToSave(stored, '37.4', opening, ctx), '37.42', 'unchanged (a pit row saved for its Fuel added)');
	assert.strictEqual(IE.dashToSave(stored, '36', opening, ctx), 36);
	assert.strictEqual(IE.dashToSave(stored, '', opening, ctx), null, 'cleared');
	assert.strictEqual(IE.dashToSave(null, '12.3', '', ctx), 12.3, 'a new row');
	assert.strictEqual(IE.dashToSave(lap(), '', '', ctx), null, 'blank stays blank');
});

test('Used dash: the editor and the lap form open on the dash reading and store what is typed, new row or not', () => {
	// Lap 71 (seq 73): telemetry stored 19.90 since the fill; the dash reads it as 19.40 (reset 0.50 after the fill).
	const stored = lap({ dash_fuel_used_l: '19.90' });
	const dashCtx = Object.assign({}, ctx, { fuel: (l) => l.toFixed(2), shownDash: () => 19.4 });
	const opening = IE.dashOpening(stored, dashCtx);
	assert.strictEqual(opening, '19.40', 'opens on the dash reading');
	assert.strictEqual(IE.dashToSave(stored, '19.40', opening, dashCtx), '19.90', 'untouched: the stored value, nothing changes');
	assert.strictEqual(IE.dashToSave(stored, '19.2', opening, dashCtx), 19.2, 'the radioed 19.2 is stored as the dash reading');
	assert.strictEqual(IE.dashToSave(null, '19.2', '', dashCtx), 19.2, 'a new row stores the same');
	assert.strictEqual(IE.applyEdit(stored, 'usedDash', '19.2', dashCtx, opening).lap.dash_fuel_used_l, 19.2, 'in-cell edit too');
	assert.strictEqual(IE.applyEdit(stored, 'usedDash', '19.40', dashCtx, opening).changed, false, 'in-cell, untouched: nothing saved');
});

test('added litres edits fuel_added_l', () => {
	assert.strictEqual(IE.applyEdit(lap({ is_pit: 1 }), 'added', '40', ctx).lap.fuel_added_l, 40);
});

test('notes are trimmed, blank becomes null', () => {
	assert.strictEqual(IE.applyEdit(lap(), 'notes', '  box  ', ctx).lap.notes, 'box');
	assert.strictEqual(IE.applyEdit(lap({ notes: 'x' }), 'notes', '   ', ctx).lap.notes, null);
});

test('driver and flag set their fields; blank driver is null', () => {
	assert.strictEqual(IE.applyEdit(lap(), 'driver', 'd2', ctx).lap.driver_person_id, 'd2');
	assert.strictEqual(IE.applyEdit(lap(), 'driver', '', ctx).lap.driver_person_id, null);
	assert.strictEqual(IE.applyEdit(lap(), 'driver', 'd2', ctx).lap.driver_prefilled, 0);
	assert.strictEqual(IE.applyEdit(lap(), 'flag', 'GY', ctx).lap.flag, 'GY');
});

test('incl toggle sets excluded', () => {
	assert.strictEqual(IE.applyEdit(lap(), 'incl', false, ctx).lap.excluded, 1);
	assert.strictEqual(IE.applyEdit(lap({ excluded: 1 }), 'incl', true, ctx).lap.excluded, 0);
});

test('pit on keeps full tank; pit off clears the stop fields like the form', () => {
	const on = IE.applyEdit(lap(), 'pit', { is_pit: 1, full_tank: 1 }, ctx).lap;
	assert.deepStrictEqual([on.is_pit, on.full_tank], [1, 1]);
	const off = IE.applyEdit(lap({ is_pit: 1, full_tank: 1, fuel_added_l: 40, fuel_in_car_l: 5, seconds_plugged: 30, stop_data: { setup: 'x' } }), 'pit', { is_pit: 0, full_tank: 1 }, ctx).lap;
	assert.deepStrictEqual([off.is_pit, off.full_tank, off.fuel_added_l, off.fuel_in_car_l, off.seconds_plugged, off.stop_data], [0, 0, null, null, null, null]);
});

test('full tank on clears fuel in car (it is known), off leaves it', () => {
	const r = IE.applyEdit(lap({ is_pit: 1, fuel_in_car_l: 7 }), 'pit', { is_pit: 1, full_tank: 1 }, ctx).lap;
	assert.strictEqual(r.fuel_in_car_l, null);
	const r2 = IE.applyEdit(lap({ is_pit: 1, full_tank: 1, fuel_in_car_l: 7 }), 'pit', { is_pit: 1, full_tank: 0 }, ctx).lap;
	assert.strictEqual(r2.fuel_in_car_l, 7);
});

test('an edit reports whether anything changed, and does not touch other fields', () => {
	const l = lap({ notes: 'n' });
	const same = IE.applyEdit(l, 'lapTime', '1:35.500', ctx);
	assert.strictEqual(same.changed, false);
	const diff = IE.applyEdit(l, 'lapTime', '1:36', ctx);
	assert.strictEqual(diff.changed, true);
	assert.strictEqual(diff.lap.notes, 'n');
	assert.strictEqual(l.lap_ms, 95500);
});

test('seen values are the flag and pit the browser had when the editor opened', () => {
	assert.deepStrictEqual(IE.seenOf(lap({ flag: 'Y', is_pit: 1 })), { flag: 'Y', is_pit: 1, dash: null });
	assert.strictEqual(IE.seenOf(lap({ dash_fuel_used_l: '12.40' })).dash, 12.4, 'the Used dash the browser had');
	const l = IE.withSeen(lap({ flag: 'G' }), { flag: 'Y', is_pit: 0, dash: 12.4 });
	assert.deepStrictEqual([l.flag_seen, l.is_pit_seen, l.dash_seen], ['Y', 0, 12.4]);
});

test('which cells are editable', () => {
	const r = { id: 'a', isPit: false, predicted: false };
	for (const k of ['driver', 'flag', 'lapTime', 'incl', 'sinceStop', 'usedDash', 'notes']) { assert.ok(IE.kindOf(k, r), k); }
	for (const k of ['fuelLeft', 'lapsToRes', 'avgGreen', 'elapsed', 'usedEst', 'tires']) { assert.strictEqual(IE.kindOf(k, r), null, k); }
	assert.strictEqual(IE.kindOf('added', r), null, 'added needs a pit lap');
	assert.ok(IE.kindOf('added', { id: 'a', isPit: true }));
	assert.strictEqual(IE.kindOf('lapTime', { id: 'a', predicted: true }), null);
});

test('stop cell opens the full form (tires and setup are not edited in place)', () => {
	assert.strictEqual(IE.kindOf('stop', { id: 'a' }), 'form');
});

const keys = ['lap', 'incl', 'driver', 'flag', 'lapTime', 'sinceStop', 'added', 'fuelLeft', 'usedDash', 'notes'];
test('tab order skips computed cells and the include tick', () => {
	const r = { isPit: true };
	assert.deepStrictEqual(IE.tabOrder(keys, r), ['driver', 'flag', 'lapTime', 'sinceStop', 'added', 'usedDash', 'notes']);
	assert.deepStrictEqual(IE.tabOrder(keys, { isPit: false }), ['driver', 'flag', 'lapTime', 'sinceStop', 'usedDash', 'notes']);
});

test('tab moves forward and back, and ends at the row\'s ends', () => {
	const r = { isPit: false };
	assert.strictEqual(IE.nextKey(keys, r, 'usedDash', 1), 'notes');
	assert.strictEqual(IE.nextKey(keys, r, 'usedDash', -1), 'sinceStop');
	assert.strictEqual(IE.nextKey(keys, r, 'notes', 1), null);
	assert.strictEqual(IE.nextKey(keys, r, 'driver', -1), null);
});

test('tab from a cell that has left the order (added on a lap that stopped being a pit) still moves on', () => {
	assert.strictEqual(IE.nextKey(keys, { isPit: false }, 'added', 1), 'usedDash');
});

test('re-anchoring follows the lap by id when rows move', () => {
	const rows = [{ id: 'x' }, { id: 'a' }, { id: 'b' }];
	assert.strictEqual(IE.reanchor(rows, { id: 'a', key: 'notes' }), 1);
	assert.strictEqual(IE.reanchor(rows.slice(2), { id: 'a', key: 'notes' }), -1);
	assert.strictEqual(IE.reanchor(rows, null), -1);
});

// Race1 lap 163: "bug: cant make notes on the current lap". The note is typed on
// the lap in progress (a forecast row) and the lap completes mid-sentence.
const arrived = (rows, editor, typed) => { const a = IE.arrivedNote(rows, editor, typed); return a && { id: a.id, value: a.value, offset: a.offset, opening: a.opening }; };
test('a note typed on the current lap follows it onto its row when the lap completes', () => {
	const ahead = [{ id: 'l163', seq: 163, notes: null }, { id: 'forecast-164', seq: 164, predicted: true, notes: null }];
	const editor = { id: 'forecast-164', key: 'notes', opening: '' };
	assert.strictEqual(IE.arrivedNote(ahead, editor, 'Hit by 120 '), null, 'still in progress: no row yet');
	const done = [{ id: 'l163', seq: 163, notes: null }, { id: 'l164', seq: 164, notes: null }, { id: 'forecast-165', seq: 165, predicted: true }];
	assert.deepStrictEqual(arrived(done, editor, 'Hit by 120 '), { id: 'l164', value: 'Hit by 120 ', offset: 0, opening: '' });
	// The row arrived with its own note: kept, the typing goes after it and the caret moves with it.
	const auto = [{ id: 'l164', seq: 164, notes: 'refuel detected' }];
	assert.deepStrictEqual(arrived(auto, editor, 'Hit by 120 '), { id: 'l164', value: 'refuel detected · Hit by 120 ', offset: 18, opening: 'refuel detected' });
	assert.deepStrictEqual(arrived(auto, editor, ''), { id: 'l164', value: 'refuel detected · ', offset: 18, opening: 'refuel detected' }, 'nothing typed yet: ready to type after the row\'s note');
});

test('a saved planned note the server folded into the arriving row is what the typing replaces', () => {
	const editor = { id: 'forecast-164', key: 'notes', opening: 'box' };
	assert.deepStrictEqual(arrived([{ id: 'l164', seq: 164, notes: 'refuel detected · box' }], editor, 'box now'),
		{ id: 'l164', value: 'refuel detected · box now', offset: 18, opening: 'refuel detected · box' });
	assert.strictEqual(IE.arrivedNote([{ id: 'l164', seq: 164, notes: 'box' }], editor, 'box now').value, 'box now');
	assert.strictEqual(IE.arrivedNote([{ id: 'l164', seq: 164, notes: 'refuel detected · box' }], editor, '').value, 'refuel detected · ', 'cleared: only the row\'s own note left');
});

test('withoutPlanned: the shared case table (the PHP twin runs the same cases)', () => {
	const table = require('./fixtures/without-planned.json');
	table.cases.forEach((c) => assert.strictEqual(IE.withoutPlanned(c.notes, c.planned), c.want, c.why));
});

// Text a person typed is never cut or dropped: the server makes room for it (PlannedNotes::appendTyped).
test('a moved note keeps the typed text whole, whatever the row already holds', () => {
	const typed = 'T'.repeat(250);
	const a = IE.arrivedNote([{ id: 'l164', seq: 164, notes: 'refuel detected' }], { id: 'forecast-164', key: 'notes', opening: '' }, typed);
	assert.strictEqual(a.value, 'refuel detected · ' + typed, 'the editor holds the row\'s note and all 250 typed');
	assert.deepStrictEqual(IE.movedNoteSave(a.moved, a.value), { seq: 164, note: typed, replaces: '' }, 'all 250 go to the server');
	// The row is already at 255 (a long note, or an older fold cut at 255).
	const full = 'r'.repeat(250) + ' · bo';
	const b = IE.arrivedNote([{ id: 'l164', seq: 164, notes: full }], { id: 'forecast-164', key: 'notes', opening: 'box now' }, 'Hit by 120');
	assert.strictEqual(b.value, full + ' · Hit by 120');
	assert.strictEqual(b.offset, full.length + 3, 'the caret stays inside the value');
	assert.deepStrictEqual(IE.movedNoteSave(b.moved, b.value + ' this lap'), { seq: 164, note: 'Hit by 120 this lap', replaces: 'box now' });
});

test('noteLeft: a typed piece is capped at 255, a lap\'s whole notes at 1000, in code points', () => {
	assert.strictEqual(IE.noteLeft('x'.repeat(250), null, true), 5, 'a forecast lap\'s note: one typed piece');
	assert.strictEqual(IE.noteLeft('\u{1F3C1}'.repeat(250), null, true), 5, 'emoji count one each');
	assert.strictEqual(IE.noteLeft('x'.repeat(250), null, false), 750, 'a real lap\'s cell: the whole notes');
	const b = IE.arrivedNote([{ id: 'l164', seq: 164, notes: 'r'.repeat(250) }], { id: 'forecast-164', key: 'notes', opening: '' }, 'abc');
	assert.strictEqual(IE.noteLeft(b.value, b.moved, false), 252, 'moved: only the typing counts, the row\'s 250 in front use none of it');
	assert.strictEqual(IE.noteLeft('', null, false), 1000);
});

// Review round 4 (notes4): the crew corrects the row's own note in a moved editor, so the save is a whole-cell edit.
test('a moved editor whose row note is edited too saves the whole cell with every typed character', () => {
	const typed = 'T'.repeat(249) + 'END';
	const a = IE.arrivedNote([{ id: 'l5', seq: 5, notes: 'refuel detected' }], { id: 'forecast-5', key: 'notes', opening: '' }, typed);
	const edited = a.value.replace('refuel detected', 'refuel ok');
	assert.strictEqual(IE.movedNoteSave(a.moved, edited), null, 'a whole-cell edit');
	const res = IE.applyEdit(lap({ notes: 'refuel detected' }), 'notes', edited, ctx);
	assert.strictEqual(res.lap.notes, 'refuel ok · ' + typed, 'all of it, END included');
});

test('notes over 1000 characters are refused, never cut', () => {
	const res = IE.applyEdit(lap({ notes: null }), 'notes', 'x'.repeat(1001), ctx);
	assert.ok(res.error && /1 too many/.test(res.error), res.error);
	assert.strictEqual(IE.applyEdit(lap({ notes: null }), 'notes', '\u{1F3C1}'.repeat(1000), ctx).lap.notes.length, 2000, '1000 emoji fit');
});

test('arrivedNote: only a note editor on a forecast lap moves', () => {
	const rows = [{ id: 'l164', seq: 164, notes: null }];
	assert.strictEqual(IE.arrivedNote(rows, { id: 'forecast-164', key: 'lapTime', opening: '' }, '1:40'), null);
	assert.strictEqual(IE.arrivedNote(rows, { id: 'l163', key: 'notes', opening: '' }, 'x'), null);
	assert.strictEqual(IE.arrivedNote(rows, null, 'x'), null);
	assert.strictEqual(IE.arrivedNote([{ id: 'forecast-164', seq: 164, predicted: true }], { id: 'forecast-164', key: 'notes', opening: '' }, 'x'), null);
});

// The review's S3: the row arrives with no notes, telemetry writes "refuel detected" on it while the note is
// still being typed. The save must merge into the notes as they are then (server side), never overwrite them.
test('saving a moved note sends only the typing, to be merged on the server, never the whole cell', () => {
	const a = IE.arrivedNote([{ id: 'l164', seq: 164, notes: null }], { id: 'forecast-164', key: 'notes', opening: '' }, 'Hit by 120 ');
	assert.deepStrictEqual(IE.movedNoteSave(a.moved, 'Hit by 120 this lap'), { seq: 164, note: 'Hit by 120 this lap', replaces: '' });
	const b = IE.arrivedNote([{ id: 'l164', seq: 164, notes: 'refuel detected · box' }], { id: 'forecast-164', key: 'notes', opening: 'box' }, 'box now');
	assert.deepStrictEqual(IE.movedNoteSave(b.moved, 'refuel detected · box now, nose damage'), { seq: 164, note: 'box now, nose damage', replaces: 'box' });
	assert.deepStrictEqual(IE.movedNoteSave(b.moved, 'refuel detected · '), { seq: 164, note: '', replaces: 'box' });
	assert.deepStrictEqual(IE.movedNoteSave(b.moved, 'refuel detected'), { seq: 164, note: '', replaces: 'box' }, 'the separator taken off too');
	assert.strictEqual(IE.movedNoteSave(b.moved, 'fuel ok · box now'), null, 'the row\'s own note edited: a whole-cell edit');
	assert.strictEqual(IE.movedNoteSave(null, 'x'), null);
});

test('initial text of each editable cell', () => {
	const c = { fmtMs: (ms) => S.fmtMs(ms, false, 3), fuel: (l) => (l === null || l === undefined ? '' : l.toFixed(1)) };
	const l = lap({ lap_ms: 151460, dash_fuel_used_l: 2.56, fuel_added_l: 40, notes: 'hi' });
	assert.strictEqual(IE.initialText(l, 'lapTime', c), '2:31.460');
	assert.strictEqual(IE.initialText(l, 'usedDash', c), '2.6');
	assert.strictEqual(IE.initialText(l, 'added', c), '40.0');
	assert.strictEqual(IE.initialText(l, 'notes', c), 'hi');
	assert.strictEqual(IE.initialText(lap({ lap_ms: null }), 'lapTime', c), '');
});

test('the Lap number cell opens the whole lap form, in every mode, on real rows only', () => {
	assert.strictEqual(IE.kindOf('lap', { id: 'a' }), 'form');
	assert.strictEqual(IE.kindOf('lap', { id: 'a', predicted: true }), null);
	assert.ok(!IE.tabOrder(['lap', 'notes'], { id: 'a' }).includes('lap'));
});

test('a forecast lap can be given a note and nothing else', () => {
	const row = { id: 'forecast-9', predicted: true };
	assert.strictEqual(IE.kindOf('notes', row), 'text');
	['lap', 'driver', 'flag', 'lapTime', 'sinceStop', 'added', 'usedDash', 'incl', 'stop'].forEach((k) => assert.strictEqual(IE.kindOf(k, row), null, k));
});

test('tab past the last cell of a row goes to the next row\'s first, and back to the previous row\'s last', () => {
	const rows = [{ id: 'a', isPit: false }, { id: 'b', isPit: true }, { id: 'p', predicted: true }];
	const ks = ['lap', 'driver', 'notes'];
	assert.deepStrictEqual(IE.nextCell(ks, rows, 'a', 'driver', 1), { id: 'a', key: 'notes' });
	assert.deepStrictEqual(IE.nextCell(ks, rows, 'a', 'notes', 1), { id: 'b', key: 'driver' });
	assert.deepStrictEqual(IE.nextCell(ks, rows, 'b', 'driver', -1), { id: 'a', key: 'notes' });
	assert.deepStrictEqual(IE.nextCell(ks, rows, 'b', 'notes', 1), { id: 'p', key: 'notes' }, 'a forecast row only has its notes to edit');
	assert.strictEqual(IE.nextCell(ks, rows, 'p', 'notes', 1), null);
	assert.strictEqual(IE.nextCell(ks, rows, 'a', 'driver', -1), null);
});

test('a draft kept after losing control lives only while the row is unchanged', () => {
	const l = lap();
	const d = IE.makeDraft(l, 'notes', 'typed');
	assert.deepStrictEqual([d.id, d.key, d.value], ['a', 'notes', 'typed']);
	assert.strictEqual(IE.draftAlive(d, lap()), true);
	assert.strictEqual(IE.draftAlive(d, lap({ notes: 'someone else' })), false);
	assert.strictEqual(IE.draftAlive(d, null), false);
});

console.log(`${passed} inline edit tests passed` + (process.exitCode ? ' (some failed, see above)' : ''));
