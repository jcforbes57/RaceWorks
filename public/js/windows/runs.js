/*
 * windows/runs.js: the Practice runs window, and each run's heading row in the lap table. A part of the run sheet
 * (strategy.js builds it with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.runs = function (P) {
	'use strict';
	var RWSave = P.RWSave;
	var boot = P.boot;
	var U = P.U;
	var CF = P.CF;
	var TI = P.TI;
	var driverNames = P.driverNames;
	var setLabel = P.setLabel;
	var tiresTitle = P.tiresTitle;
	var pOut = P.pOut;
	var tOut = P.tOut;
	var fmt = P.fmt;
	var fuel = P.fuel;
	var cell = P.cell;
	var state = P.state;
	var view = P.view;
	var render = P.render;
	var redrawBlocked = P.redrawBlocked;
	var holdFields = P.holdFields;
	var $ = P.$;
	var legacyRun = P.legacyRun;
	var markSaved = P.markSaved;
	var runKey = P.runKey;
	var runRecord = P.runRecord;
	var savedNote = P.savedNote;
	var saveRunInputs = P.saveRunInputs;

	function runHeadRow(run) {
		var tr = document.createElement('tr');
		tr.className = 'run-head' + (state.selectedRun === runKey(run) ? ' selected' : '');
		var td = document.createElement('td');
		td.colSpan = view.cols.length;
		var collapsed = !!state.collapsedRuns[runKey(run)];
		td.appendChild(cell('span', (collapsed ? '▸ ' : '▾ ') + 'Run ' + run.no, 'run-no'));
		var bits = ['laps ' + run.firstLabel + '–' + run.lastLabel + (run.open ? ' (out now)' : '')];
		if (driverNames[run.driverId]) { bits.push(driverNames[run.driverId]); }
		if (run.tires && Object.keys(run.tires).length) { bits.push(setLabel(run.tireSetId, run.tires)); }
		if (run.bestMs !== null) { bits.push('best ' + fmt(run.bestMs)); }
		if (run.avgGreenMs !== null) { bits.push('avg ' + fmt(run.avgGreenMs)); }
		if (run.fuelUsed !== null) { bits.push(fuel(run.fuelUsed) + ' ' + U.fuel + ' used'); }
		var rec = runRecord(run);
		if (rec && ((rec.start && Object.keys(rec.start).length) || (rec.end && Object.keys(rec.end).length))) { bits.push('notes ✓'); }
		td.appendChild(cell('span', bits.join(' · '), 'run-info'));
		var btn = cell('button', state.selectedRun === runKey(run) ? 'Showing' : 'Details', 'btn btn-small');
		btn.type = 'button';
		btn.addEventListener('click', function (e) {
			e.stopPropagation();
			state.selectedRun = runKey(run);
			render();
			var panel = $('run-panel');
			if (panel) { panel.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
		});
		td.appendChild(btn);
		tr.appendChild(td);
		tr.addEventListener('click', function () {
			state.collapsedRuns[runKey(run)] = !state.collapsedRuns[runKey(run)];
			render();
		});
		return tr;
	}

	function renderRunPanel(rows) {
		var box = $('run-panel');
		if (!box) { return; }
		var runs = (view.lastSummary && view.lastSummary.runs) || [];
		if (!runs.length) { box.hidden = true; return; }
		box.hidden = false;
		var run = null;
		runs.forEach(function (x) { if (runKey(x) === state.selectedRun) { run = x; } });
		run = run || runs[runs.length - 1];
		var rec = runRecord(run) || legacyRun(run, rows);
		// Don't redraw under someone typing, or when nothing it shows has changed.
		var sig = JSON.stringify([runKey(run), run.lastLabel, run.open, rec, run.tires]);
		if (redrawBlocked(box) || box.dataset.sig === sig) { return; }
		box.dataset.sig = sig;
		holdFields(box);
		box.textContent = '';
		var canEdit = !!boot.canRuns;
		var start = rec.start || {};
		var end = rec.end || {};

		var head = document.createElement('div');
		head.className = 'run-panel-head';
		head.appendChild(cell('h2', 'Run ' + run.no + ' · laps ' + run.firstLabel + '–' + run.lastLabel));
		head.appendChild(cell('span', [driverNames[run.driverId] || '', run.tires && Object.keys(run.tires).length ? setLabel(run.tireSetId, run.tires) + ' (' + tiresTitle(run.tires) + ')' : ''].filter(Boolean).join(' · '), 'muted'));
		box.appendChild(head);

		var cols = document.createElement('div');
		cols.className = 'run-cols';
		var inputs = [];
		function input(path, value, kind, label) {
			var el = document.createElement('input');
			el.inputMode = kind === 'text' ? 'text' : 'decimal';
			el.value = value === undefined || value === null ? '' : (kind === 'p' ? pOut(value) : kind === 't' ? tOut(value) : value);
			el.disabled = !canEdit;
			el.dataset.path = path;
			el.dataset.run = run.afterLapId || '';
			el.dataset.kind = kind;
			el.rwDrawn = value === undefined ? null : value;
			if (label) { el.setAttribute('aria-label', label); }
			inputs.push(el);
			return el;
		}
		function area(path, value, label, rowsN) {
			var wrap = document.createElement('label');
			wrap.className = 'run-text';
			wrap.appendChild(cell('span', label));
			var ta = document.createElement('textarea');
			ta.rows = rowsN || 3;
			ta.value = value || '';
			ta.disabled = !canEdit;
			ta.dataset.path = path;
			ta.dataset.run = run.afterLapId || '';
			ta.dataset.kind = 'text';
			ta.rwDrawn = value === undefined ? null : value;
			inputs.push(ta);
			wrap.appendChild(ta);
			return wrap;
		}

		// Three columns: start conditions, one end-of-run table (pressures,
		// tire temps, brake temps on one row per corner), then comments.
		cols.className = 'run-cols run-cols-practice';

		// Start of run
		var startCol = document.createElement('section');
		startCol.appendChild(cell('h3', 'Start of run', 'run-col-head'));
		var w = start.weather || {};
		var wx = document.createElement('div');
		wx.className = 'run-weather';
		[['Air °' + U.temp, 'start.weather.air_c', w.air_c, 't'], ['Track °' + U.temp, 'start.weather.track_c', w.track_c, 't'], ['Tires °' + U.temp, 'start.weather.tire_c', w.tire_c, 't'],
			['Humidity %', 'start.weather.humidity', w.humidity, 'n'], ['Sky', 'start.weather.sky', w.sky, 'text']].forEach(function (x) {
			var l = document.createElement('label');
			l.appendChild(cell('span', x[0]));
			l.appendChild(input(x[1], x[2], x[3]));
			wx.appendChild(l);
		});
		startCol.appendChild(wx);
		startCol.appendChild(area('start.setup', start.setup, 'Setup changes before this run (one per line)', 4));
		startCol.appendChild(cell('p', 'Cold pressures and the baseline method are in Tire pressures below.', 'muted small'));
		cols.appendChild(startCol);

		// End of run: everything read off the car, corner by corner. Hot and
		// bled-to are the same fields as in Tire pressures below.
		var endCol = document.createElement('section');
		endCol.appendChild(cell('h3', 'End of run' + (run.open ? ' (still out)' : ''), 'run-col-head'));
		var hot = end.hot || {};
		var bled = end.bled || {};
		var br = end.brakes || {};
		var t = document.createElement('table');
		t.className = 'readings-grid run-end-grid';
		var groups = document.createElement('tr');
		[['', 1], ['Pressure (' + U.pressure + ')', 2], ['Tire °' + U.temp, 3], ['Brake °' + U.temp, 2]].forEach(function (g) {
			var th = cell('th', g[0], g[0] ? 'grp' : '');
			th.colSpan = g[1];
			groups.appendChild(th);
		});
		t.appendChild(groups);
		var heads = document.createElement('tr');
		['', 'Hot', 'Bled to', 'In', 'Mid', 'Out', 'Disc', 'Caliper'].forEach(function (x, i) {
			heads.appendChild(cell('th', x, i === 1 || i === 3 || i === 6 ? 'grp-start' : ''));
		});
		t.appendChild(heads);
		TI.positions.forEach(function (pos) {
			var x = hot[pos] || {};
			var b = br[pos] || {};
			var tr = document.createElement('tr');
			tr.appendChild(cell('th', pos));
			[input('end.hot.' + pos + '.kpa', x.kpa, 'p', pos + ' hot pressure'), input('end.bled.' + pos, bled[pos], 'p', pos + ' bled to'),
				input('end.hot.' + pos + '.in_c', x.in_c, 't', pos + ' tire inside'), input('end.hot.' + pos + '.mid_c', x.mid_c, 't', pos + ' tire middle'),
				input('end.hot.' + pos + '.out_c', x.out_c, 't', pos + ' tire outside'),
				input('end.brakes.' + pos + '.disc_c', b.disc_c, 't', pos + ' disc'), input('end.brakes.' + pos + '.caliper_c', b.caliper_c, 't', pos + ' caliper')
			].forEach(function (el, i) {
				var td = document.createElement('td');
				if (i === 0 || i === 2 || i === 5) { td.className = 'grp-start'; }
				td.appendChild(el);
				tr.appendChild(td);
			});
			t.appendChild(tr);
		});
		var scroll = document.createElement('div');
		scroll.className = 'table-scroll';
		scroll.appendChild(t);
		endCol.appendChild(scroll);
		cols.appendChild(endCol);

		// Comments
		var notesCol = document.createElement('section');
		notesCol.appendChild(cell('h3', 'Comments', 'run-col-head'));
		notesCol.appendChild(area('end.driver', end.driver, 'Driver', 3));
		notesCol.appendChild(area('end.engineer', end.engineer, 'Engineer', 3));
		cols.appendChild(notesCol);
		box.appendChild(cols);

		if (!canEdit) { return; }
		var save = cell('button', 'Save run ' + run.no, 'btn rw-save');
		save.type = 'button';
		var msg = savedNote('run:' + runKey(run));
		box.appendChild(RWSave.row(document, save, [], msg));
		var runSave = RWSave.wire(save, {
			key: 'run:' + runKey(run), watch: cols, status: msg,
			save: function () { return saveRunInputs(inputs, true, { windowId: 'runs', retry: function (send) { runSave.run(send); } }); },
			done: function () { markSaved('run:' + runKey(run)); box.dataset.sig = ''; render(); },
			error: function (err) { return err === 'numbers' ? 'Readings must be numbers.' : CF.heldText(err) || 'Could not save. Check the connection.'; }
		});
	}

	return {
		runHeadRow: runHeadRow,
		renderRunPanel: renderRunPanel
	};
};
