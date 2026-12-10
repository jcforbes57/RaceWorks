/*
 * windows/fuel-plan.js: the Fuel plan window, for events without fuel stops (sprint, practice, qualifying). A part of
 * the run sheet (strategy.js builds it with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.fuelPlan = function (P) {
	'use strict';
	var S = P.S;
	var RWSave = P.RWSave;
	var boot = P.boot;
	var planId = P.planId;
	var U = P.U;
	var CF = P.CF;
	var sheetPost = P.sheetPost;
	var numOrNull = P.numOrNull;
	var fmt = P.fmt;
	var fmtClock = P.fmtClock;
	var cell = P.cell;
	var $ = P.$;
	var state = P.state;
	var mode = P.mode;
	var adoptRevision = P.adoptRevision;
	var render = P.render;
	var redrawBlocked = P.redrawBlocked;
	var holdFields = P.holdFields;
	function poll() { return P.poll.apply(null, arguments); }
	var pnum = P.pnum;

	// ── Fuel plan (no fuel stops: sprint, practice, qualifying) ─────────────
	// Formulas in the engine (fuelPlan). Litres are stored; the page shows the
	// team's fuel unit and, by weight, the team's weight unit at the event's
	// fuel density, since fuel is often filled and pumped out by weight.
	function renderFuelPlan(s) {
		var box = $('fuel-plan');
		if (!box) { return; }
		var p = state.plan;
		var sig = JSON.stringify([p.logger ? Object.keys(p.logger.laps || p.logger.byTelemetry || {}).length : 0, p.race_length_ms, p.target_lap_ms, p.fuel_per_lap_l, p.reserve_l, p.transit_fuel_l, p.intended_laps, p.tank_capacity_l,
			p.start_fuel_l, p.pumpout_l, p.dash_start_l, p.dash_end_l, p.density, s.lap, s.dashRate, p.previous_fuel, p.odometer, state.fuelPlanNote]);
		if (redrawBlocked(box) || box.dataset.sig === sig) { return; }
		box.dataset.sig = sig;
		holdFields(box);
		box.textContent = '';
		var canEdit = !!boot.canEdit;
		// The server always sends the density: the event's, else the team's.
		var density = pnum(p.density);
		function toUnit(l) { return l === null || l === undefined || !isFinite(l) ? '' : (l / U.litresPerUnit).toFixed(2); }
		function toWeight(l) { return l === null || l === undefined || !isFinite(l) ? '' : (l * density / U.kgPerUnit).toFixed(2); }
		var fields = {};
		function field(key, label, value, kind) {
			var wrap = document.createElement('label');
			wrap.className = 'fp-field';
			wrap.appendChild(cell('span', label));
			var el = document.createElement('input');
			el.inputMode = 'decimal';
			el.disabled = !canEdit;
			// int and odo (odometer, in the car's own unit) are shown as typed; fuel is converted.
			el.value = kind === 'int' || kind === 'odo' ? (value === null || value === undefined ? '' : value) : toUnit(pnum(value));
			el.addEventListener('input', refresh);
			// shown / stored: what the field opened with, so an untouched field sends the stored value back unchanged.
			fields[key] = { el: el, kind: kind || 'fuel', shown: el.value, stored: value === undefined ? null : value };
			wrap.appendChild(el);
			return wrap;
		}
		// Fuel and weight side by side: typing either one fills the other.
		function pair(key, label, value) {
			var row = document.createElement('div');
			row.className = 'fp-pair';
			var l = field(key, label + ' ' + U.fuel, value);
			var w = document.createElement('label');
			w.className = 'fp-field';
			w.appendChild(cell('span', U.weight));
			var we = document.createElement('input');
			we.inputMode = 'decimal';
			we.disabled = !canEdit;
			we.value = toWeight(pnum(value));
			we.addEventListener('input', function () {
				var kg = numOrNull(we.value);
				fields[key].el.value = kg === null || Number.isNaN(kg) ? '' : toUnit(kg * U.kgPerUnit / density);
				refresh();
			});
			fields[key].el.addEventListener('input', function () {
				var v = numOrNull(fields[key].el.value);
				we.value = v === null || Number.isNaN(v) ? '' : toWeight(v * U.litresPerUnit);
			});
			w.appendChild(we);
			row.appendChild(l);
			row.appendChild(w);
			return row;
		}
		function value(key) {
			var f = fields[key];
			var v = numOrNull(f.el.value);
			if (v === null || Number.isNaN(v)) { return null; }
			return f.kind === 'int' ? Math.round(v) : f.kind === 'odo' ? v : v * U.litresPerUnit;
		}
		var outs = {};
		function result(key, label) {
			var d = document.createElement('div');
			d.className = 'fp-out';
			d.appendChild(cell('span', label, 'lbl'));
			outs[key] = cell('span', '', 'val');
			d.appendChild(outs[key]);
			return d;
		}
		function refresh() {
			var r = S.fuelPlan({
				sessionMs: pnum(p.race_length_ms), lapMs: pnum(p.target_lap_ms), rate: value('fuel_per_lap_l'),
				reserve: pnum(p.reserve_l), transit: value('transit_fuel_l'), intendedLaps: value('intended_laps'),
				capacity: pnum(p.tank_capacity_l), installed: value('start_fuel_l'), pumpout: value('pumpout_l'),
				dashStart: value('dash_start_l'), dashEnd: value('dash_end_l'), lapsRun: s.lap
			});
			var both = function (l) { return l === null ? '—' : toUnit(l) + ' ' + U.fuel + ' · ' + toWeight(l) + ' ' + U.weight; };
			outs.maxLaps.textContent = r.maxLaps === null ? '—' : r.maxLaps.toFixed(1);
			outs.maxReq.textContent = both(r.maxReq);
			outs.req.textContent = both(r.req);
			outs.req.parentNode.classList.toggle('bad', r.overCapacity);
			outs.maxReq.parentNode.classList.toggle('bad', !!r.maxOverCapacity);
			outs.maxReq.parentNode.title = r.maxOverCapacity ? 'A full session needs more than the tank holds: plan a stop or fewer laps' : '';
			outs.req.parentNode.title = r.overCapacity ? 'More than the tank holds (' + toUnit(pnum(p.tank_capacity_l)) + ' ' + U.fuel + ')' : '';
			outs.intended.textContent = r.intendedOver ? 'More laps than fit in the session' : '';
			// Blank intended laps: the session maximum, shown as the field's placeholder.
			fields.intended_laps.el.placeholder = r.intendedDefault ? String(r.intended) + ' (max)' : '';
			outs.req.parentNode.firstChild.textContent = r.intendedDefault ? 'Required for ' + r.intended + ' laps (session max)' : 'Required for intended laps';
			var est = value('fuel_per_lap_l');
			var vs = function (rate) { return rate === null ? '—' : toUnit(rate) + ' ' + U.fuel + '/lap' + (est ? ' (' + (rate >= est ? '+' : '') + ((rate / est - 1) * 100).toFixed(0) + '% vs est.)' : ''); };
			outs.pumpUsed.textContent = both(r.pumpUsed);
			outs.pumpRate.textContent = vs(r.pumpRate);
			outs.dashUsed.textContent = r.dashUsed === null ? '—' : toUnit(r.dashUsed) + ' ' + U.fuel;
			outs.dashRate.textContent = vs(r.dashRate);
			if (outs.odoDriven) {
				var a = value('odo_start');
				var b = value('odo_end');
				outs.odoDriven.textContent = a !== null && b !== null ? (b - a).toFixed(1) + ' ' + odo.unit + (s.lap ? ' · ' + ((b - a) / s.lap).toFixed(2) + ' ' + odo.unit + '/lap run' : '') : '—';
			}
		}

		var head = document.createElement('div');
		head.className = 'run-panel-head';
		head.appendChild(cell('h2', mode() === 'race' ? 'Fuel plan (start fill)' : 'Fuel plan'));
		head.appendChild(cell('span', fmtClock(pnum(p.race_length_ms)) + ' session · regular lap ' + fmt(pnum(p.target_lap_ms)) + ' · reserve ' + toUnit(pnum(p.reserve_l)) + ' ' + U.fuel
			+ ' · tank ' + toUnit(pnum(p.tank_capacity_l)) + ' ' + U.fuel + ' · ' + (density / U.kgPerUnit * U.litresPerUnit).toFixed(4) + ' ' + U.weight + '/' + U.fuel
			+ (pnum(p.fuel_per_lap_caution_l) !== null ? ' · FCY ' + toUnit(pnum(p.fuel_per_lap_caution_l)) + ' ' + U.fuel + '/lap' : ''), 'muted'));
		box.appendChild(head);
		var prev = p.previous_fuel;
		if (prev && canEdit) {
			var note = document.createElement('p');
			note.className = 'carry';
			note.appendChild(document.createTextNode(prev.plan + ' measured ' + toUnit(prev.rate) + ' ' + U.fuel + '/lap (' + (prev.how === 'pump' ? 'pumped out' : 'dash') + ') '));
			var use = cell('button', 'Use as est. ' + U.fuel + '/lap', 'btn btn-small');
			use.type = 'button';
			use.addEventListener('click', function () { fields.fuel_per_lap_l.el.value = toUnit(prev.rate); refresh(); });
			note.appendChild(use);
			box.appendChild(note);
		}

		var cols = document.createElement('div');
		cols.className = 'run-cols';
		var before = document.createElement('section');
		before.appendChild(cell('h3', 'Before', 'run-col-head'));
		var inRow = document.createElement('div');
		inRow.className = 'fp-row';
		inRow.appendChild(field('fuel_per_lap_l', 'Est. ' + U.fuel + '/lap', p.fuel_per_lap_l));
		inRow.appendChild(field('transit_fuel_l', 'Transit + warm-up ' + U.fuel, p.transit_fuel_l));
		inRow.appendChild(field('intended_laps', 'Intended laps', p.intended_laps, 'int'));
		before.appendChild(inRow);
		before.appendChild(result('maxLaps', 'Est. max laps'));
		before.appendChild(result('maxReq', 'Max required'));
		before.appendChild(result('req', 'Required for intended laps'));
		outs.intended = cell('p', '', 'warn-text');
		before.appendChild(outs.intended);
		before.appendChild(pair('start_fuel_l', 'Installed', p.start_fuel_l));
		// Readings taken before the session, mirrored by the end readings in After:
		// dash fuel level and odometer (the truth for distance, src/Odometer.php).
		var odo = p.odometer;
		var startRow = document.createElement('div');
		startRow.className = 'fp-row';
		startRow.appendChild(field('dash_start_l', 'Dash level start ' + U.fuel, p.dash_start_l));
		if (odo) { startRow.appendChild(field('odo_start', 'Odometer start ' + odo.unit, odo.start, 'odo')); }
		before.appendChild(startRow);
		cols.appendChild(before);

		var after = document.createElement('section');
		after.appendChild(cell('h3', 'After · ' + s.lap + ' laps run', 'run-col-head'));
		after.appendChild(pair('pumpout_l', 'Pumped out', p.pumpout_l));
		after.appendChild(result('pumpUsed', 'Pump used'));
		after.appendChild(result('pumpRate', 'Pump ' + U.fuel + '/lap'));
		var endRow = document.createElement('div');
		endRow.className = 'fp-row';
		endRow.appendChild(field('dash_end_l', 'Dash level end ' + U.fuel, p.dash_end_l));
		if (odo) { endRow.appendChild(field('odo_end', 'Odometer end ' + odo.unit, odo.end, 'odo')); }
		after.appendChild(endRow);
		after.appendChild(result('dashUsed', 'Dash used'));
		after.appendChild(result('dashRate', 'Dash ' + U.fuel + '/lap'));
		if (odo) { after.appendChild(result('odoDriven', 'Driven')); }
		// From the logger, when its export has a fuel-per-lap channel.
		var lgr = state.plan.logger;
		var fuelCol = lgr && !lgr.live ? lgr.columns.filter(function (c) { return /fuel.?lap|fuellap|fuel.?per.?lap/i.test(c); })[0] : null;
		if (fuelCol) {
			var vals = Object.keys(lgr.laps).map(function (k) { return lgr.laps[k][fuelCol]; }).filter(function (v) { return typeof v === 'number' && v > 0; });
			if (vals.length) {
				var lr = result('loggerRate', 'Logger ' + U.fuel + '/lap (' + fuelCol + ')');
				outs.loggerRate.textContent = toUnit(vals.reduce(function (a, b) { return a + b; }, 0) / vals.length) + ' avg of ' + vals.length + ' laps';
				after.appendChild(lr);
			}
		}
		if (s.dashRate !== null) {
			var lg = result('logDash', 'Lap log dash ' + U.fuel + '/lap');
			outs.logDash.textContent = toUnit(s.dashRate);
			after.appendChild(lg);
		}
		cols.appendChild(after);
		box.appendChild(cols);
		refresh();

		if (!canEdit) { return; }
		var save = cell('button', 'Save fuel plan', 'btn rw-save');
		save.type = 'button';
		if (state.fuelPlanNote) { box.appendChild(cell('p', state.fuelPlanNote, 'warn-text')); }
		box.appendChild(RWSave.row(document, save));
		var fpSave = RWSave.wire(save, {
			key: 'fuel-plan', watch: cols,
			save: function () {
				// Each field as it opened (base) and as it is now; the server keeps anyone else's change to a field left alone.
				var body = { base: {} };
				var bad = false;
				Object.keys(fields).forEach(function (k) {
					var fd = fields[k];
					var raw = numOrNull(fd.el.value);
					if (Number.isNaN(raw)) { bad = true; return; }
					var touched = fd.el.value !== fd.shown;
					if (fd.kind === 'odo') {
						if (touched) { body[k] = value(k); }
						return;
					}
					body.base[k] = fd.stored === null || fd.stored === '' ? null : Number(fd.stored);
					body[k] = touched ? value(k) : body.base[k];
				});
				if (bad) { return Promise.reject('numbers'); }
				return RWConflictUI.saving(sheetPost, box, '/strategy/' + planId + '/fuel-plan', body, {
					format: function (path, v) { return v === null || v === undefined ? '(blank)' : (path === 'intended_laps' ? String(v) : toUnit(Number(v)) + ' ' + U.fuel); },
					theirs: function () { box.dataset.sig = ''; poll(); },
					retry: function (send) { fpSave.run(send); }
				});
			},
			done: function (res) {
				state.plan = res.plan;
				state.fuelPlanNote = res.warning || null;
				adoptRevision(res.revision);
				box.dataset.sig = '';
				render();
			},
			error: function (err) { return err === 'numbers' ? 'Numbers only.' : CF.heldText(err) || 'Could not save. Check the connection.'; }
		});
	}

	return {
		renderFuelPlan: renderFuelPlan
	};
};
