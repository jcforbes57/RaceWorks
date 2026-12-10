/*
 * lap-entry.js: the lap entry form: drivers and tire sets to pick, the pit fields, reading and checking a typed lap,
 * queueing it to send, editing a lap, and the submit button's label. A part of the run sheet (strategy.js builds it with
 * the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.lapEntry = function (P) {
	'use strict';
	var S = P.S;
	var IE = P.IE;
	var RW = P.RW;
	var boot = P.boot;
	var CF = P.CF;
	var TI = P.TI;
	var setById = P.setById;
	var tireSelect = P.tireSelect;
	var numOrNull = P.numOrNull;
	var toLitres = P.toLitres;
	var fmt = P.fmt;
	var fuel = P.fuel;
	var cell = P.cell;
	var $ = P.$;
	var form = P.form;
	var f = P.f;
	var state = P.state;
	var view = P.view;
	var serverNow = P.serverNow;
	var merged = P.merged;
	var find = P.find;
	var saveOutbox = P.saveOutbox;
	var render = P.render;
	function sync() { return P.sync.apply(null, arguments); }
	var inlineText = P.inlineText;
	var labelled = P.labelled;

	// The submit button says when "Add lap" will complete a telemetry row.
	function labelSubmit() {
		if (state.editingId || !f.submit) { return; }
		var w = waitingTelemetryRow();
		f.submit.textContent = !w ? 'Add lap'
			: (Number(w.telemetry_placeholder) || w.lap_ms === null ? 'Fill in missed lap'
				: 'Complete lap (' + fmt(Number(w.lap_ms)) + (w.lap_source === 'official' ? ' official' : ' from telemetry') + ')');
	}

	// The header line: who is on the sheet, and this page's sending state.
	function renderControl() {
		var box = $('control');
		box.textContent = '';
		var line = cell('span', window.PresenceCore.header(state.presence), 'edit');
		line.title = 'Everyone with this sheet open. Anyone who can edit types at once; a clash on one value asks which to keep.';
		box.appendChild(line);

		var pending = Object.keys(state.outbox).length;
		var held = Object.keys(state.conflicts).length;
		var sync = cell('span', '', 'sync-state');
		if (held) {
			sync.textContent = held + (held === 1 ? ' lap needs' : ' laps need') + ' an answer (Lap list)';
			sync.className += ' pending';
		} else if (state.problem) {
			sync.textContent = state.problem;
			sync.className += ' pending';
		} else if (pending) {
			sync.textContent = pending + ' waiting to send';
			sync.className += ' pending';
		} else if (state.offline) {
			sync.textContent = 'Connection lost — retrying';
			sync.className += ' pending';
		} else {
			sync.textContent = boot.canEdit ? 'All laps saved' : 'Live';
			sync.className += ' ok';
		}
		box.appendChild(sync);

		form.hidden = !boot.canEdit;
	}

	// ── Lap entry ───────────────────────────────────────────────────────────

	function fillDrivers() {
		f.driver.textContent = '';
		f.driver.appendChild(cell('option', '—'));
		f.driver.lastChild.value = '';
		boot.drivers.forEach(function (d) {
			var o = cell('option', d.name + (d.roster ? '' : ' (not on roster)'));
			o.value = d.id;
			f.driver.appendChild(o);
		});
		prefillDriver();
	}

	// The add-lap form's driver. A row holds the data as the car crosses the
	// line, so a pit stop row is the incoming driver's: left blank for the crew
	// to name. Any other row takes the row before it, a pit stop row included.
	// What the form fills in itself is marked (driverPrefilled) so the server
	// stores it as a carried copy, not as the crew's choice.
	var driverPrefilled = null;
	function defaultDriver() {
		var waiting = waitingTelemetryRow();
		if (waiting && waiting.driver_person_id) { return waiting.driver_person_id; }
		if (f.pit.checked || (waiting && Number(waiting.is_pit))) { return ''; }
		var before = waiting ? waiting.seq : nextSeq();
		var prev = merged().filter(function (r) { return r.seq < before; })
			.sort(function (a, b) { return b.seq - a.seq; })[0];
		return prev && prev.driver_person_id ? prev.driver_person_id : '';
	}
	function prefillDriver() {
		f.driver.value = defaultDriver();
		driverPrefilled = f.driver.value || null;
	}

	function setFlag(flag) {
		state.flag = flag;
		form.querySelectorAll('[data-flag]').forEach(function (b) {
			b.setAttribute('aria-pressed', b.getAttribute('data-flag') === flag ? 'true' : 'false');
		});
	}

	// Pit stop tires: "No change", "Change single tires…" or a set. A set
	// fills all four corners; any corner can then be swapped for any tire.
	function fillTireSet() {
		if (!f.tireset) { return; }
		f.tireset.textContent = '';
		[['', 'No change'], ['_each', 'Change single tires…']].concat(TI.sets.map(function (st) { return [st.id, st.name]; }))
			.forEach(function (o) { var opt = cell('option', o[1]); opt.value = o[0]; f.tireset.appendChild(opt); });
		f.tireset.closest('.field').dataset.empty = TI.tires.length ? '' : '1';
	}
	function currentTires() { return (view.lastSummary && view.lastSummary.tires) || {}; }
	function showCorners(tires) {
		f.corners.textContent = '';
		TI.positions.forEach(function (pos) {
			var sel = tireSelect(tires[pos], 'corner-' + pos);
			sel.dataset.pos = pos;
			f.corners.appendChild(labelled(pos, sel));
		});
	}
	function cornersVisible() { return f.pit.checked && f.tireset && f.tireset.value !== ''; }
	function readStop(existing) {
		var stop = Object.assign({}, existing || {});
		delete stop.tires;
		delete stop.tire_set_id;
		if (cornersVisible()) {
			var tires = {};
			f.corners.querySelectorAll('select').forEach(function (sel) { if (sel.value) { tires[sel.dataset.pos] = sel.value; } });
			// Only the corners that actually change are a change.
			var now = currentTiresAt(state.editingId);
			var changed = {};
			Object.keys(tires).forEach(function (pos) { if (tires[pos] !== now[pos]) { changed[pos] = tires[pos]; } });
			if (Object.keys(changed).length) {
				stop.tires = f.tireset.value === '_each' ? changed : tires;
				stop.tire_set_id = f.tireset.value === '_each' ? (view.lastSummary && view.lastSummary.tireSetId) || null : f.tireset.value;
			}
		}
		return Object.keys(stop).length ? stop : null;
	}
	// Tires on the car going into a given lap (the latest, for a new lap).
	function currentTiresAt(lapId) {
		if (!lapId) { return currentTires(); }
		var rows = S.compute(state.plan, merged()).rows;
		for (var i = 0; i < rows.length; i++) { if (rows[i].id === lapId) { return rows[i].tires || {}; } }
		return currentTires();
	}
	function fillStop(lap) {
		var st = lap && lap.stop_data;
		if (f.tireset) {
			if (st && st.tires) {
				var set = st.tire_set_id && setById[st.tire_set_id];
				var full = TI.positions.every(function (pos) { return st.tires[pos]; });
				f.tireset.value = set && full ? st.tire_set_id : '_each';
				showCorners(Object.assign({}, currentTiresAt(lap.id), st.tires));
			} else {
				f.tireset.value = '';
				f.corners.textContent = '';
			}
		}
	}

	function showPitFields(on) {
		form.querySelectorAll('.pit-only').forEach(function (el) { el.hidden = !on; });
		if (f.tireset) {
			f.tireset.closest('.field').hidden = !on || !TI.tires.length;
			f.corners.hidden = !cornersVisible();
		}
		// With a full tank the fuel in the car is known, so there's nothing to type.
		if (f.incar && f.full) { f.incar.closest('.field').hidden = !on || f.full.checked; }
	}

	function error(message) {
		f.error.textContent = message || '';
		f.error.hidden = !message;
	}

	// While the sheet fills from official timing or telemetry, "Add lap"
	// completes the earliest row they added that nobody has saved yet,
	// instead of adding another row for the same lap.
	function waitingTelemetryRow() {
		if (!(state.telemetry && state.telemetry.fill) && !Number(state.plan.timing_fill)) { return null; }
		// Pace rows (the grid and formation laps) are never the lap being entered.
		return merged().filter(function (l) { return Number(l.telemetry_unclaimed) && l.flag !== 'P' && !state.outbox[l.id]; })
			.sort(function (a, b) { return a.seq - b.seq; })[0] || null;
	}

	function nextSeq() {
		var all = Object.assign({}, state.server, state.outbox);
		var max = 0;
		Object.keys(all).forEach(function (k) { if (all[k].seq > max) { max = all[k].seq; } });
		return max + 1;
	}

	function readForm() {
		var lapText = f.lap.value.trim();
		var lapMs = S.parseMs(lapText);
		if (lapText !== '' && lapMs === null) {
			error('Lap time should look like 1:35.500 or 95.5');
			return null;
		}
		var waiting = state.editingId ? null : waitingTelemetryRow();
		// Official timing's or the logger's lap time wins over a typed one on their row.
		if (waiting && waiting.lap_ms !== null && waiting.lap_ms !== undefined) {
			lapMs = Number(waiting.lap_ms);
		}
		if (lapMs === null && state.flag !== 'P') {
			error('Enter the lap time (only pace laps can be left blank).');
			return null;
		}
		var values = {
			fuel_in_car_l: f.pit.checked && !f.full.checked ? toLitres(f.incar.value) : null,
			fuel_added_l: f.pit.checked ? toLitres(f.added.value) : null,
			seconds_plugged: f.pit.checked ? numOrNull(f.plugged.value) : null,
			dash_fuel_used_l: null
		};
		var editingLap = state.editingId ? find(state.editingId) : null;
		values.dash_fuel_used_l = IE.dashToSave(editingLap, f.dash.value, state.editDashText || '', { toLitres: toLitres });
		var stop = f.pit.checked ? readStop(editingLap && editingLap.stop_data) : null;
		values.stop_data = stop;
		for (var k in values) {
			if (Number.isNaN(values[k])) {
				error('Fuel and seconds must be numbers.');
				return null;
			}
		}
		var editing = state.editingId ? find(state.editingId) : waiting;
		// What the form was opened with (an edit) or the waiting row as this
		// browser has it: the server tells a real change from a copy that
		// predates telemetry's from these.
		var seen = state.editingId ? state.editSeen : (waiting ? { flag: waiting.flag, is_pit: Number(waiting.is_pit) || 0 } : null);
		// Completing telemetry's row keeps what it filled: Dash used, the stop it
		// ticked for a refuel, its note.
		var pit = f.pit.checked || !!(waiting && Number(waiting.is_pit));
		if (waiting && values.dash_fuel_used_l === null) { values.dash_fuel_used_l = waiting.dash_fuel_used_l; }
		var built = IE.withSeen(Object.assign({
			id: editing ? editing.id : RW.uuid(),
			seq: editing ? editing.seq : nextSeq(),
			// Completing a waiting row keeps the flag race control showed over
			// that lap, not the one the flag buttons were left on.
			flag: !state.editingId && waiting && Number(waiting.telemetry_flag) && state.flag !== 'P' ? waiting.flag : state.flag,
			driver_person_id: f.driver.value || null,
			driver_prefilled: !state.editingId && driverPrefilled !== null && f.driver.value === driverPrefilled ? 1 : 0,
			lap_ms: lapMs,
			is_pit: pit ? 1 : 0,
			full_tank: f.pit.checked ? (f.full.checked ? 1 : 0) : (pit ? Number(waiting.full_tank) || 0 : 0),
			fuel_save: f.fs.getAttribute('aria-pressed') === 'true' ? 1 : 0,
			excluded: editing ? (editing.excluded || 0) : 0,
			// When it was typed, on the server's clock: the lap clock starts here.
			entered_ms: editing && editing.entered_ms ? editing.entered_ms : serverNow(),
			notes: f.notes.value.trim() || (waiting ? waiting.notes : null) || null
		}, values), seen);
		if (state.editingId && seen && seen.base) { built.opened = seen.base; }
		return built;
	}

	// The lap fields a save sends its base for: the row as this page last had it from the server.
	var LAP_BASE = ['flag', 'driver_person_id', 'driver_carried', 'lap_ms', 'is_pit', 'full_tank', 'fuel_save', 'excluded',
		'fuel_in_car_l', 'fuel_added_l', 'seconds_plugged', 'dash_fuel_used_l', 'notes', 'stop_data', 'deleted'];

	// What an editor (a cell, or the lap form on a row) opened with: the flags the server checks, and the row as
	// the server had it then, the base its save is merged from. A change someone else saves while it is open is
	// then a conflict, not overwritten.
	function openedSeen(lap) {
		var seen = IE.seenOf(lap);
		var stored = state.server[lap.id];
		if (stored) { seen.base = CF.baseOf(stored, LAP_BASE); }
		return seen;
	}

	function queue(lap) {
		// The base is taken at the first edit (when its editor opened) and kept through later edits until the
		// server confirms the lap.
		var prev = state.outbox[lap.id];
		var stored = state.server[lap.id];
		var opened = lap.opened;
		delete lap.opened;
		lap.base = CF.lapBase(prev, opened, stored, LAP_BASE);
		delete state.conflicts[lap.id];
		lap._v = Date.now() + Math.random();
		state.outbox[lap.id] = lap;
		saveOutbox();
		render();
		sync();
	}

	function resetForm() {
		state.editingId = null;
		state.editSeen = null;
		prefillDriver();
		f.lap.value = '';
		f.pit.checked = false;
		f.full.checked = true;
		f.incar.value = f.added.value = f.plugged.value = f.dash.value = f.notes.value = '';
		f.notes.maxLength = IE.NOTE_TYPED_MAX;
		fillStop(null);
		showPitFields(false);
		f.submit.textContent = 'Add lap';
		f.del.hidden = f.cancel.hidden = true;
		labelSubmit();
		error('');
		f.lap.focus();
	}

	function startEdit(id) {
		var lap = find(id);
		if (!lap) { return; }
		state.editingId = id;
		state.editSeen = openedSeen(lap);
		setFlag(lap.flag || 'G');
		f.driver.value = lap.driver_person_id || '';
		driverPrefilled = null;
		f.lap.value = lap.lap_ms === null || lap.lap_ms === undefined ? '' : S.fmtMs(lap.lap_ms, false, 3);
		f.pit.checked = !!Number(lap.is_pit);
		f.full.checked = !Number(lap.is_pit) || !!Number(lap.full_tank);
		f.fs.setAttribute('aria-pressed', Number(lap.fuel_save) ? 'true' : 'false');
		showPitFields(f.pit.checked);
		f.incar.value = lap.fuel_in_car_l === null || lap.fuel_in_car_l === undefined ? '' : fuel(Number(lap.fuel_in_car_l));
		f.added.value = lap.fuel_added_l === null || lap.fuel_added_l === undefined ? '' : fuel(Number(lap.fuel_added_l));
		f.plugged.value = lap.seconds_plugged === null || lap.seconds_plugged === undefined ? '' : lap.seconds_plugged;
		f.dash.value = state.editDashText = IE.dashOpening(lap, inlineText);
		f.notes.value = lap.notes || '';
		// Editing a lap's notes in the form is the whole notes; a new lap's note is one typed piece.
		f.notes.maxLength = IE.NOTE_ROW_MAX;
		fillStop(lap);
		showPitFields(f.pit.checked);
		f.submit.textContent = 'Update lap';
		f.del.hidden = f.cancel.hidden = false;
		form.scrollIntoView({ block: 'nearest' });
		f.lap.focus();
	}

	form.addEventListener('submit', function (e) {
		e.preventDefault();
		var lap = readForm();
		if (!lap) { return; }
		queue(lap);
		resetForm();
	});

	f.del.addEventListener('click', function () {
		var lap = state.editingId ? find(state.editingId) : null;
		if (lap && window.confirm('Delete this lap?')) {
			queue(Object.assign({}, lap, { deleted: true }));
			resetForm();
		}
	});

	f.cancel.addEventListener('click', resetForm);
	// Fuel save stays on lap after lap until it's switched off, like the flag.
	f.fs.addEventListener('click', function () {
		f.fs.setAttribute('aria-pressed', f.fs.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
		f.lap.focus();
	});
	f.driver.addEventListener('change', function () { driverPrefilled = null; });
	f.pit.addEventListener('change', function () {
		showPitFields(f.pit.checked);
		if (!state.editingId && driverPrefilled === (f.driver.value || null)) { prefillDriver(); }
	});
	if (f.full) { f.full.addEventListener('change', function () { showPitFields(f.pit.checked); }); }
	if (f.tireset) {
		f.tireset.addEventListener('change', function () {
			var st = setById[f.tireset.value];
			showCorners(st ? Object.assign({}, currentTiresAt(state.editingId), st.tires) : currentTiresAt(state.editingId));
			showPitFields(f.pit.checked);
		});
	}
	form.querySelectorAll('[data-flag]').forEach(function (b) {
		b.addEventListener('click', function () { setFlag(b.getAttribute('data-flag')); f.lap.focus(); });
	});

	// Speed keys while typing a lap time: g / y / r / b / p switch the flag, f toggles fuel save.
	f.lap.addEventListener('keydown', function (e) {
		var key = (e.key || '').toLowerCase();
		if (e.ctrlKey || e.metaKey) {
			return;
		}
		var map = { g: 'G', y: 'Y', r: 'R', b: 'B', p: 'P' };
		if (map[key]) {
			e.preventDefault();
			setFlag(map[key]);
		} else if (key === 'f') {
			e.preventDefault();
			f.fs.click();
		}
	});

	return {
		labelSubmit: labelSubmit,
		renderControl: renderControl,
		fillDrivers: fillDrivers,
		fillTireSet: fillTireSet,
		LAP_BASE: LAP_BASE,
		openedSeen: openedSeen,
		queue: queue,
		startEdit: startEdit
	};
};
