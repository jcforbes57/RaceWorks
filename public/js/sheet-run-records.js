/*
 * sheet-run-records.js: what is recorded about each practice run (state.runs, keyed by the pit lap before it), and
 * saving it: run keys and records, older sheets' pit-lap readings, the "Saved" note, and reading and posting the run
 * fields. Shared by the Runs and Tire pressures windows. A part of the run sheet (strategy.js builds it with the page
 * context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.runRecords = function (P) {
	'use strict';
	var planId = P.planId;
	var U = P.U;
	var sheetPost = P.sheetPost;
	var pOut = P.pOut;
	var pIn = P.pIn;
	var tOut = P.tOut;
	var tIn = P.tIn;
	var numOrNull = P.numOrNull;
	var cell = P.cell;
	var state = P.state;
	var serverNow = P.serverNow;
	var adoptRevision = P.adoptRevision;
	function pressureSnapshot() { return P.pressureSnapshot.apply(null, arguments); }
	function poll() { return P.poll.apply(null, arguments); }

	// ── Practice runs ───────────────────────────────────────────────────────
	// A run is worked out from the pit stops (see runsOf in the engine); what's
	// recorded about it lives in state.runs, keyed by the pit lap before it.
	function runKey(run) { return run ? (run.afterLapId || 'first') : ''; }
	function runRecord(run) {
		var key = run.afterLapId || null;
		for (var i = 0; i < state.runs.length; i++) {
			if ((state.runs[i].after_lap_id || null) === key) { return state.runs[i].data || {}; }
		}
		return null;
	}

	// Older practice sheets kept hot readings and setup changes on the pit lap;
	// show those until the run gets its own record.
	function legacyRun(run, rows) {
		var out = { start: {}, end: {} };
		rows.forEach(function (r) {
			var st = r.stop_data;
			if (!st) { return; }
			if (r.id === run.endLapId && st.readings) { out.end.hot = st.readings; }
			if (r.id === run.afterLapId && st.setup) { out.start.setup = st.setup; }
		});
		return out;
	}

	// After a save the panel is drawn afresh, so "Saved" is kept here and
	// shown again by the new panel: proof the readings went in, and that the
	// Stops log below now has them.
	var savedAt = {};
	function markSaved(key) { savedAt[key] = new Date(serverNow()); }
	function savedNote(key) {
		var at = savedAt[key];
		return cell('span', at ? 'Saved at ' + at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '. Shown under Stops.' : '', at ? 'saved-note' : 'muted');
	}

	// ── Saving run records ──────────────────────────────────────────────────
	// The run panel and the tire pressure panel each edit some fields of the
	// same records, so a save starts from the record as it is and changes
	// only the fields that form shows: an emptied field is removed, the rest
	// are kept.
	function readInput(el) {
		if (el.dataset.kind === 'text') { return el.value.trim() || null; }
		if (el.dataset.kind === 'p') { return pIn(el.value); }
		if (el.dataset.kind === 't') { return tIn(el.value); }
		return numOrNull(el.value);
	}
	function setPath(obj, path, v) {
		var parts = path.split('.');
		var node = obj;
		// An empty PHP map arrives as [] — named keys set on an array are lost
		// by JSON.stringify, so anything that isn't a plain object is replaced.
		for (var i = 0; i < parts.length - 1; i++) {
			var next = node[parts[i]];
			node = node[parts[i]] = next && typeof next === 'object' && !Array.isArray(next) ? next : {};
		}
		if (v === null) { delete node[parts[parts.length - 1]]; } else { node[parts[parts.length - 1]] = v; }
	}
	// A run reading as its input shows it, to tell an input nobody touched from a typed one.
	function shownText(el, v) {
		if (v === null || v === undefined || v === '') { return ''; }
		return String(el.dataset.kind === 'p' ? pOut(v) : el.dataset.kind === 't' ? tOut(v) : v).trim();
	}
	function pathValue(doc, path) {
		return path.split('.').reduce(function (n, k) { return n && typeof n === 'object' ? n[k] : undefined; }, doc);
	}
	// inputs: elements with data-run (pit lap id, or '' for run 1) and data-path.
	// Returns a promise; rejects with 'numbers' when a reading isn't a number,
	// and { conflict } when someone else changed one of the same readings (the
	// window shows both; RWConflict.heldText words it). Inputs left as they
	// showed keep the stored reading, so someone else's change to it since
	// stays. opts: { windowId (where the conflict shows), retry (a save
	// button's run, for "Use mine") }.
	function runFormat(path, v) {
		if (v === null || v === undefined || v === '') { return '(blank)'; }
		if (/kpa$|\.(cold|target|baseline|bled)\.\w+$/.test(path)) { return pOut(v) + ' ' + U.pressure; }
		if (/_c$/.test(path)) { return tOut(v) + ' °' + U.temp; }
		return String(v);
	}
	function saveRunInputs(inputs, withSummary, opts) {
		var byRun = {};
		var bases = {};
		var bad = false;
		inputs.forEach(function (el) {
			var v = readInput(el);
			if (Number.isNaN(v)) { bad = true; el.setAttribute('aria-invalid', 'true'); return; }
			el.removeAttribute('aria-invalid');
			var key = el.dataset.run || '';
			if (!byRun[key]) {
				var existing = null;
				state.runs.forEach(function (r) { if ((r.after_lap_id || '') === key) { existing = r.data; } });
				bases[key] = JSON.parse(JSON.stringify(existing || { start: {}, end: {} }));
				byRun[key] = JSON.parse(JSON.stringify(existing || { start: {}, end: {} }));
			}
			// The base of a reading is what its input was drawn with (rwDrawn), so a change someone else saved since
			// is a conflict, not overwritten; an input left as drawn sends nothing of its own.
			var drawn = 'rwDrawn' in el ? el.rwDrawn : pathValue(bases[key], el.dataset.path);
			if (el.value.trim() === shownText(el, drawn)) { return; }
			setPath(bases[key], el.dataset.path, drawn === undefined ? null : drawn);
			setPath(byRun[key], el.dataset.path, v);
		});
		if (bad) { return Promise.reject('numbers'); }
		var keys = Object.keys(byRun);
		// Put the edited records in place first, so the results below use them.
		keys.forEach(function (k) {
			state.runs = state.runs.filter(function (r) { return (r.after_lap_id || '') !== k; })
				.concat([{ after_lap_id: k || null, data: byRun[k] }]);
		});
		var summary = withSummary ? pressureSnapshot() : null;
		var took = function (res) { state.runs = res.runs; adoptRevision(res.revision); return res; };
		var send = { format: runFormat, theirs: function () { poll(); } };
		if (opts && opts.retry) { send.retry = function (again) { opts.retry(function () { return again().then(took); }); }; }
		var chain = Promise.resolve(null);
		keys.forEach(function (key, i) {
			chain = chain.then(function () {
				var payload = { after_lap_id: key || null, data: byRun[key], base: bases[key] };
				if (summary && i === keys.length - 1) { payload.summary = summary; }
				return RWConflictUI.saving(sheetPost, (opts && opts.windowId) || 'pressures', '/strategy/' + planId + '/runs', payload, send).then(took);
			});
		});
		return chain;
	}

	return {
		runKey: runKey,
		runRecord: runRecord,
		legacyRun: legacyRun,
		markSaved: markSaved,
		savedNote: savedNote,
		readInput: readInput,
		setPath: setPath,
		saveRunInputs: saveRunInputs
	};
};
