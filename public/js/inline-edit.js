/*
 * inline-edit.js: the rules behind editing a lap table cell in place.
 *
 * Pure functions, no page access: which cells can be edited, what text an
 * editor opens with, turning typed text into a changed lap (with the same
 * checks and messages as the lap entry form), Tab order along a row, and
 * finding the lap again after the table redraws. strategy.js does the
 * drawing and the saving. Tested by `node tests/inline-edit.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWInlineEdit = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	// Column key -> how it is edited. 'form' cells open the lap entry form
	// (the stop's tires and setup have no in-cell editor).
	var KINDS = {
		lap: 'form', driver: 'driver', flag: 'flag', lapTime: 'time', incl: 'toggle', sinceStop: 'pit',
		added: 'fuel', usedDash: 'fuel', notes: 'text', stop: 'form'
	};
	// The cells Tab visits, in table order.
	var TABBABLE = { driver: 1, flag: 1, lapTime: 1, sinceStop: 1, added: 1, usedDash: 1, notes: 1 };

	function kindOf(key, row) {
		var kind = KINDS[key] || null;
		if (!kind || !row) { return null; }
		// A forecast lap has no row to edit, but its note is kept by lap number and can be typed ahead.
		if (row.predicted) { return key === 'notes' ? kind : null; }
		// Fuel added is typed on a pit lap; on any other lap the Since stop cell turns the stop on.
		if (key === 'added' && !row.isPit) { return null; }
		return kind;
	}

	function tabOrder(keys, row) {
		return keys.filter(function (k) { return TABBABLE[k] && kindOf(k, row); });
	}

	// The next (dir 1) or previous (dir -1) editable cell, or null at the row's end.
	function nextKey(keys, row, current, dir) {
		var order = tabOrder(keys, row);
		var at = order.indexOf(current);
		if (at < 0) {
			// The current cell left the order (a pit lap stopped being one): go by table position.
			var pos = keys.indexOf(current);
			var rest = dir > 0 ? keys.slice(pos + 1) : keys.slice(0, pos).reverse();
			for (var i = 0; i < rest.length; i++) { if (order.indexOf(rest[i]) >= 0) { return rest[i]; } }
			return null;
		}
		return order[at + dir] || null;
	}

	// Tab across rows: the next cell after `key` on lap `id`, spilling into the
	// following (dir 1) or previous (dir -1) editable row. null at the table's ends.
	function nextCell(keys, rows, id, key, dir) {
		var at = -1;
		for (var i = 0; i < rows.length; i++) { if (rows[i].id === id) { at = i; break; } }
		if (at < 0) { return null; }
		var to = nextKey(keys, rows[at], key, dir);
		if (to) { return { id: id, key: to }; }
		for (var j = at + dir; j >= 0 && j < rows.length; j += dir) {
			var order = tabOrder(keys, rows[j]);
			if (order.length) { return { id: rows[j].id, key: dir > 0 ? order[0] : order[order.length - 1] }; }
		}
		return null;
	}

	// A value typed when control was lost: kept apart from the lap, never
	// queued, and good only while the lap is as it was.
	function makeDraft(lap, key, value) { return { id: lap.id, key: key, value: value, sig: JSON.stringify(lap) }; }
	function draftAlive(draft, lap) { return !!(draft && lap && JSON.stringify(lap) === draft.sig); }

	// Index of the editor's lap in the freshly drawn rows, -1 when it is gone.
	function reanchor(rows, editor) {
		if (!editor) { return -1; }
		for (var i = 0; i < rows.length; i++) { if (rows[i].id === editor.id) { return i; } }
		return -1;
	}

	// A planned note merged into a row's notes ("notes · planned") taken back
	// out; '' when nothing is left. Only an exact last segment is taken: the
	// server's merge always keeps the planned note whole at the end, and
	// anything else is the row's own text. The JS twin of
	// PlannedNotes::withoutPlanned (src/PlannedNotes.php); both run the cases
	// in tests/fixtures/without-planned.json.
	var NOTE_JOIN = ' \u00b7 ';
	// A lap's notes hold up to NOTE_ROW_MAX characters; each piece a person
	// types (the lap form, a note on a forecast lap, the typing in a moved
	// editor) up to NOTE_TYPED_MAX. PlannedNotes::MAX / TYPED_MAX on the server.
	var NOTE_ROW_MAX = 1000;
	var NOTE_TYPED_MAX = 255;
	function withoutPlanned(notes, planned) {
		notes = String(notes || '').trim();
		planned = String(planned || '').trim();
		if (!planned) { return notes; }
		if (notes === planned) { return ''; }
		if (notes.slice(-(NOTE_JOIN.length + planned.length)) === NOTE_JOIN + planned) {
			return notes.slice(0, notes.length - NOTE_JOIN.length - planned.length);
		}
		return notes;
	}
	// Characters as the server counts them (code points, not UTF-16 units).
	function noteLength(text) { return Array.from(String(text || '')).length; }

	// How many more characters can be typed in a notes editor. A real lap's
	// cell holds the whole notes (NOTE_ROW_MAX); a forecast lap's note is one
	// typed piece (NOTE_TYPED_MAX). In a moved editor (arrivedNote's moved)
	// only the typing after the row's own notes counts, against NOTE_TYPED_MAX.
	function noteLeft(value, moved, predicted) {
		var v = String(value === null || value === undefined ? '' : value);
		if (moved && v.slice(0, moved.prefix.length) === moved.prefix) {
			return NOTE_TYPED_MAX - noteLength(v.slice(moved.prefix.length));
		}
		return (predicted ? NOTE_TYPED_MAX : NOTE_ROW_MAX) - noteLength(v);
	}

	// A note being typed on a forecast lap whose row has just arrived (the lap
	// in progress completed while typing): the editor moves onto that row and
	// the typing carries on there. The row's notes may already hold other
	// text (a "refuel detected"), and the server folds a saved planned note
	// into it; the planned text the editor opened with is what the typed text
	// replaces. Returns { id, value, offset, opening, moved }: the row, the
	// text the editor holds now (the row's own notes, then the typing, never
	// cut: the server makes room for typed text), how far the typed text
	// moved right (for the caret), the row's notes as they are, and what
	// movedNoteSave needs to save it. null when the editor is not a note on
	// a forecast lap, or its lap has no row yet.
	function arrivedNote(rows, editor, typed) {
		var m = editor && editor.key === 'notes' ? /^forecast-(\d+)$/.exec(String(editor.id)) : null;
		if (!m) { return null; }
		var row = null;
		for (var i = 0; i < rows.length; i++) {
			if (!rows[i].predicted && Number(rows[i].seq) === Number(m[1])) { row = rows[i]; }
		}
		if (!row) { return null; }
		var notes = String(row.notes || '').trim();
		var open = String(editor.opening || '').trim();
		var base = withoutPlanned(notes, open);
		var text = String(typed === null || typed === undefined ? '' : typed);
		var prefix = base ? base + NOTE_JOIN : '';
		return {
			id: row.id,
			value: prefix + (text.trim() ? text : ''),
			offset: prefix.length,
			opening: notes,
			moved: { seq: Number(m[1]), prefix: prefix, replaces: open }
		};
	}

	// Saving a moved note editor (arrivedNote's moved): the typed text after
	// the row's own notes goes to the server as a planned note for the seq,
	// which merges it into the row's notes as they are then (and takes out
	// the planned text it replaces), so a note the server added meanwhile is
	// never overwritten. { seq, note, replaces }; null when the row's own
	// notes in front were edited too: then the whole cell is the edit.
	function movedNoteSave(moved, value) {
		var v = String(value === null || value === undefined ? '' : value);
		if (!moved || v.slice(0, moved.prefix.length) !== moved.prefix) {
			// The separator alone taken off is not an edit of the notes in front.
			if (moved && moved.prefix && v === moved.prefix.slice(0, -NOTE_JOIN.length)) { return { seq: moved.seq, note: '', replaces: moved.replaces }; }
			return null;
		}
		return { seq: moved.seq, note: v.slice(moved.prefix.length).trim(), replaces: moved.replaces };
	}

	var blank = function (v) { return v === null || v === undefined; };

	// Used dash as an editor opens it: the row's reading as the car's dash shows
	// it (ctx.shownDash: anchored, counted from the driver's reset), else the
	// stored one. ctx: { fuel, shownDash? }
	function dashOpening(lap, ctx) {
		var v = ctx.shownDash ? ctx.shownDash(lap) : null;
		v = blank(v) ? lap.dash_fuel_used_l : v;
		return blank(v) ? '' : ctx.fuel(Number(v));
	}

	// Litres to save for Used dash typed as `text` into an editor opened on
	// `opening`: the stored value itself when the text is unchanged, so opening
	// and leaving the editor never rounds it or makes it a typed reading.
	// Anything typed is a dash reading, stored as typed, on a new row and an
	// existing one alike (the editor opens on the row's reading as the dash
	// shows it: ctx.shownDash). lap null: a new row. ctx: { toLitres }
	function dashToSave(lap, text, opening, ctx) {
		if (lap && String(text === null || text === undefined ? '' : text).trim() === String(opening).trim()) {
			return blank(lap.dash_fuel_used_l) ? null : lap.dash_fuel_used_l;
		}
		return ctx.toLitres(text);
	}

	// ctx: { fmtMs(ms), fuel(litres), shownDash?(lap) }
	function initialText(lap, key, ctx) {
		switch (key) {
		case 'lapTime': return blank(lap.lap_ms) ? '' : ctx.fmtMs(lap.lap_ms);
		case 'usedDash': return dashOpening(lap, ctx);
		case 'added': return blank(lap.fuel_added_l) ? '' : ctx.fuel(Number(lap.fuel_added_l));
		case 'notes': return lap.notes || '';
		case 'driver': return lap.driver_person_id || '';
		case 'flag': return lap.flag || 'G';
		}
		return '';
	}

	// The flag, pit tick and Used dash the browser had when the editor opened:
	// the server tells a real change from a copy that predates telemetry's
	// (a blank Used dash clears it only when the browser had seen the value).
	function seenOf(lap) {
		return { flag: lap.flag || null, is_pit: Number(lap.is_pit) || 0, dash: blank(lap.dash_fuel_used_l) ? null : Number(lap.dash_fuel_used_l) };
	}
	function withSeen(lap, seen) {
		return Object.assign({}, lap, { is_pit_seen: seen ? seen.is_pit : null, flag_seen: seen ? seen.flag || null : null,
			dash_seen: seen && seen.dash !== undefined ? seen.dash : null });
	}

	var FUEL_ERROR = 'Fuel and seconds must be numbers.';

	// Typed value -> { lap, changed } or { error }. ctx: { parseMs, toLitres, fuel, shownDash? }.
	// opening: the text the editor opened with (else what it would open with now).
	// The input lap is not modified.
	function applyEdit(lap, key, raw, ctx, opening) {
		var next = Object.assign({}, lap);
		switch (key) {
		case 'lapTime':
			var text = String(raw || '').trim();
			var ms = ctx.parseMs(text);
			if (text !== '' && ms === null) { return { error: 'Lap time should look like 1:35.500 or 95.5' }; }
			if (ms === null && lap.flag !== 'P') { return { error: 'Enter the lap time (only pace laps can be left blank).' }; }
			next.lap_ms = ms;
			break;
		case 'usedDash':
		case 'added':
			var litres = key === 'usedDash' ? dashToSave(lap, raw, opening !== undefined ? opening : dashOpening(lap, ctx), ctx) : ctx.toLitres(raw);
			if (Number.isNaN(litres)) { return { error: FUEL_ERROR }; }
			next[key === 'added' ? 'fuel_added_l' : 'dash_fuel_used_l'] = litres;
			break;
		case 'notes':
			var notes = String(raw || '').trim();
			// Never cut on save: too long is refused, so nothing typed is lost.
			if (noteLength(notes) > NOTE_ROW_MAX) { return { error: 'Notes hold up to ' + NOTE_ROW_MAX + ' characters: ' + (noteLength(notes) - NOTE_ROW_MAX) + ' too many.' }; }
			next.notes = notes || null;
			break;
		// A driver picked in the table is the crew's choice, never a carried-forward pre-fill.
		case 'driver': next.driver_person_id = raw || null; next.driver_prefilled = 0; break;
		case 'flag': next.flag = raw; break;
		case 'incl': next.excluded = raw ? 0 : 1; break;
		case 'pit':
			// Unticking a pit lap drops what only a stop has, as the form does.
			next.is_pit = raw.is_pit ? 1 : 0;
			if (!next.is_pit) {
				next.full_tank = 0;
				next.fuel_in_car_l = next.fuel_added_l = next.seconds_plugged = null;
				next.stop_data = null;
			} else {
				next.full_tank = raw.full_tank ? 1 : 0;
				if (next.full_tank) { next.fuel_in_car_l = null; }
			}
			break;
		default: return { error: 'This cell cannot be edited.' };
		}
		var changed = Object.keys(next).some(function (k) { return JSON.stringify(next[k]) !== JSON.stringify(lap[k]); });
		return { lap: next, changed: changed };
	}

	return { kindOf: kindOf, tabOrder: tabOrder, nextKey: nextKey, nextCell: nextCell, makeDraft: makeDraft, draftAlive: draftAlive, reanchor: reanchor, arrivedNote: arrivedNote, movedNoteSave: movedNoteSave, withoutPlanned: withoutPlanned, noteLeft: noteLeft, NOTE_ROW_MAX: NOTE_ROW_MAX, NOTE_TYPED_MAX: NOTE_TYPED_MAX, initialText: initialText, dashOpening: dashOpening, dashToSave: dashToSave,
		seenOf: seenOf, withSeen: withSeen, applyEdit: applyEdit };
});
