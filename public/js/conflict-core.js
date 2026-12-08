/*
 * conflict-core.js: what every run sheet save does when someone else changed
 * the same thing first. No DOM; the panel is conflict-ui.js.
 *
 *   body.base = RWConflict.baseOf(copy, ['start_fuel_l', ...]);   // what the window started from
 *   RWConflict.save(RW.postJSON, url, body, { onConflict: fn(conflicts, body) })
 *   RWConflict.text(conflict, format)        // { who: 'Cody changed this 8 s ago', rows: [{ label, theirs, mine }] }
 *   RWConflict.resolve(conflict, 'mine', sent)   // the body to send again, or null for 'theirs'
 *   RWConflict.rebase(lap, oldBase, stored, fields)   // a lap edited again while its save was out
 *   RWConflict.heldText(err)                 // a save button's words for a save held by a conflict, else null
 *
 * The server merges field by field (src/Concurrency.php) and answers a clash
 * with conflict objects: { record: {type, id, label}, rev, by: {name} | null,
 * at_ms, now_ms, kind: edit | insert | delete_mine | deleted_theirs,
 * fields: [{ path, label, base, mine, theirs }], current }. "Use mine" sends
 * the same values again with the base moved to theirs for the clashing
 * fields, so only those are overwritten; "Keep theirs" drops the save and
 * the window takes `current`.
 *
 * Tested by `node tests/conflict-core.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWConflict = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

	/** A deep copy of the fields a save sends, as the window got them from the server (all of them with no list). */
	function baseOf(copy, fields) {
		if (!copy) { return {}; }
		if (!fields) { return clone(copy); }
		var out = {};
		fields.forEach(function (f) { out[f] = copy[f] === undefined ? null : clone(copy[f]); });
		return out;
	}

	function setPath(doc, path, value) {
		var parts = String(path).split('.');
		var node = doc;
		for (var i = 0; i < parts.length - 1; i++) {
			if (!node[parts[i]] || typeof node[parts[i]] !== 'object') { node[parts[i]] = {}; }
			node = node[parts[i]];
		}
		node[parts[parts.length - 1]] = clone(value);
	}

	/** "8 s ago", "3 min ago", "just now", on the server's clock (now_ms). */
	function ago(c) {
		if (c.at_ms === null || c.at_ms === undefined) { return ''; }
		var s = Math.max(0, Math.round((c.now_ms - c.at_ms) / 1000));
		if (s < 2) { return 'just now'; }
		if (s < 90) { return s + ' s ago'; }
		if (s < 5400) { return Math.round(s / 60) + ' min ago'; }
		return Math.round(s / 3600) + ' h ago';
	}

	/** What the panel says: who did what when, and each field as theirs and mine. format(path, value) → text. */
	function text(c, format) {
		var name = c.by && c.by.name ? c.by.name : 'Someone else';
		var when = ago(c);
		var who;
		if (c.record && c.record.type === 'fuel_command') {
			who = name + ' pressed ' + c.record.label + (when ? ' ' + when : '');
		} else if (c.kind === 'deleted_theirs') {
			who = name + ' deleted ' + c.record.label + (when ? ' ' + when : '');
		} else if (c.kind === 'delete_mine') {
			who = name + ' changed ' + c.record.label + (when ? ' ' + when : '') + ', after you deleted it';
		} else if (c.kind === 'insert') {
			who = name + ' logged ' + c.record.label + ' too' + (when ? ', ' + when : '');
		} else {
			who = name + ' changed this' + (when ? ' ' + when : '');
		}
		var show = format || function (path, v) { return v === null || v === undefined || v === '' ? '(blank)' : String(v); };
		return {
			who: who,
			rows: (c.fields || []).map(function (f) {
				return { label: f.label || f.path, theirs: show(f.path, f.theirs), mine: show(f.path, f.mine) };
			})
		};
	}

	/**
	 * The body to send again for 'mine' (null for 'theirs'). The base takes their value for each clashing
	 * field, so those fields are now changes of mine over theirs; every other field keeps its own base and
	 * merges as before. A lap logged twice ('insert') becomes an edit of their row.
	 */
	function resolve(c, choice, sent) {
		if (choice !== 'mine') { return null; }
		var out = clone(sent);
		if (c.record && c.record.type === 'fuel_command') {
			out.seen = c.record.id;
			return out;
		}
		var base = out.base && typeof out.base === 'object' ? out.base : {};
		if (c.kind === 'insert') {
			out.id = c.record.id;
			base = {};
		}
		(c.fields || []).forEach(function (f) {
			setPath(base, f.path, f.theirs);
			// A lap's base driver counts only when typed: theirs is a driver someone set.
			if (f.path === 'driver_person_id') { delete base.driver_carried; delete base.driver_prefilled; }
		});
		out.base = base;
		return out;
	}

	/**
	 * A lap edited again while its first save was out, once that save landed: the outbox copy rebased on the row
	 * as stored. A field this tab hadn't changed (still equal to its old base) takes the stored value, which may be
	 * someone else's change since; a field it changed keeps its value. The stored row is the new base.
	 * Returns { lap, base }; the inputs are left alone.
	 */
	function rebase(lap, oldBase, stored, fields) {
		var out = clone(lap);
		var base = baseOf(stored, fields);
		(fields || []).forEach(function (f) {
			var was = oldBase ? oldBase[f] : undefined;
			if (JSON.stringify(out[f] === undefined ? null : out[f]) === JSON.stringify(was === undefined ? null : was)) {
				out[f] = clone(base[f]);
			}
		});
		return { lap: out, base: base };
	}

	/**
	 * Post a save. A 409 with conflicts calls opts.onConflict(conflicts, body) and resolves to { conflict:
	 * conflicts }; any other reply or failure is post's own.
	 */
	function save(post, url, body, opts) {
		return post(url, body).catch(function (err) {
			var list = err && err.status === 409 && err.data && err.data.conflicts;
			if (!list || !list.length) { throw err; }
			if (opts && opts.onConflict) { opts.onConflict(list, body); }
			return { conflict: list };
		});
	}

	/**
	 * A save button's words for a save that failed: for one held by a conflict, who changed it and where to answer;
	 * null for any other failure (the caller's own words).
	 */
	function heldText(err) {
		var list = err && err.conflict;
		if (!list || !list.length) { return null; }
		var names = [];
		list.forEach(function (c) {
			var n = c.by && c.by.name ? c.by.name : 'Someone else';
			if (names.indexOf(n) < 0) { names.push(n); }
		});
		return 'Not saved: ' + names.join(', ') + ' changed it first. Choose above.';
	}

	return { baseOf: baseOf, ago: ago, text: text, resolve: resolve, rebase: rebase, save: save, setPath: setPath, heldText: heldText };
});
