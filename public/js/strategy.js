/*
 * strategy.js — the live strategy sheet page.
 *
 * Data flow:
 *   server laps  ─┐
 *                 ├─ merged ─→ RWStrategy.compute() ─→ read-out + table
 *   outbox laps  ─┘
 *
 * "server" holds laps the server has confirmed. "outbox" holds laps typed
 * here but not confirmed yet; it's mirrored to localStorage so a dropped
 * connection, a closed tab or a dead phone battery doesn't lose them. Every
 * few seconds the outbox is sent and the server is polled for changes from
 * whoever is in control.
 *
 * Everything user-typed is written with textContent, never innerHTML, so a
 * note like "<b>" shows as text.
 */
(function () {
	'use strict';

	var S = window.RWStrategy;
	var RW = window.RW;
	var boot = JSON.parse(document.getElementById('strategy-boot').textContent);
	var planId = boot.planId;
	var U = boot.units;
	var OUTBOX_KEY = 'rw-strategy-outbox-' + planId;
	var POLL_VIEW_MS = 4000;
	var POLL_EDIT_MS = 10000;
	var HEARTBEAT_MS = 20000;

	var state = {
		plan: boot.plan,
		server: {},
		outbox: loadOutbox(),
		revision: boot.revision,
		editor: boot.editor,
		editingId: null,
		flag: 'G',
		syncing: false,
		problem: null,
		offline: false
	};
	boot.laps.forEach(function (l) { state.server[l.id] = l; });

	// practice | qualifying | race (older run sheets have no mode: race).
	function mode() { return state.plan.mode || 'race'; }

	var driverNames = {};
	boot.drivers.forEach(function (d) { driverNames[d.id] = d.name; });

	var $ = function (id) { return document.getElementById(id); };
	var form = $('lap-entry');
	var f = {
		driver: $('f-driver'), lap: $('f-lap'), pit: $('f-pit'), full: $('f-full'), incar: $('f-incar'), added: $('f-added'),
		plugged: $('f-plugged'), dash: $('f-dash'), notes: $('f-notes'), submit: $('f-submit'), fs: $('f-fs'),
		del: $('f-delete'), cancel: $('f-cancel'), error: $('f-error')
	};

	// ── Storage ─────────────────────────────────────────────────────────────

	function loadOutbox() {
		try {
			return JSON.parse(localStorage.getItem(OUTBOX_KEY) || '{}') || {};
		} catch (e) {
			return {};
		}
	}

	function saveOutbox() {
		try {
			localStorage.setItem(OUTBOX_KEY, JSON.stringify(state.outbox));
		} catch (e) { /* private mode: the outbox still works until the tab closes */ }
	}

	function merged() {
		var all = Object.assign({}, state.server, state.outbox);
		return Object.keys(all).map(function (k) { return all[k]; }).filter(function (l) { return !l.deleted; });
	}

	function find(id) {
		return state.outbox[id] || state.server[id] || null;
	}

	// ── Formatting ──────────────────────────────────────────────────────────

	function fmt(ms) { return ms === null || ms === undefined ? '' : S.fmtMs(ms, false, 3); }
	function fmtClock(ms) { return ms === null || ms === undefined ? '' : S.fmtMs(ms, true, 0); }
	function n1(v) { return v === null || v === undefined || !isFinite(v) ? '' : v.toFixed(1); }
	function fuel(litres) { return litres === null || litres === undefined ? '' : (litres / U.litresPerUnit).toFixed(1); }
	function toLitres(text) {
		var t = String(text || '').trim().replace(',', '.');
		if (t === '') { return null; }
		var v = Number(t);
		return isFinite(v) ? Math.round(v * U.litresPerUnit * 100) / 100 : NaN;
	}
	function numOrNull(text) {
		var t = String(text || '').trim().replace(',', '.');
		if (t === '') { return null; }
		var v = Number(t);
		return isFinite(v) ? v : NaN;
	}

	// ── Columns of the lap table ────────────────────────────────────────────
	// [heading, value(row), class(row)]. Mirrors the spreadsheet's columns;
	// see docs/strategy-formulas.md for each formula. Jug events swap
	// "Secs to full" for "Jugs to full" and add "Jugs to end".
	// Green above "warn", yellow down to "danger", then shading to red at 0.
	// Returns the fill and a text colour that stays readable on it: white on
	// the deep green and red, near-black on yellow (picked by brightness).
	var BAND_GREEN = [46, 125, 50], BAND_YELLOW = [242, 196, 24], BAND_RED = [198, 40, 40];
	function band(value, warn, danger) {
		if (value === null || value === undefined || !isFinite(value)) {
			return null;
		}
		var c;
		if (value > warn) {
			c = BAND_GREEN;
		} else if (value > danger) {
			c = BAND_YELLOW;
		} else {
			var t = danger > 0 ? Math.max(0, Math.min(1, value / danger)) : 0;
			c = BAND_RED.map(function (to, i) { return Math.round(to + (BAND_YELLOW[i] - to) * t); });
		}
		// Perceived brightness (Rec. 601 weights), 0–255.
		var bright = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
		return { bg: 'rgb(' + c.join(', ') + ')', fg: bright > 140 ? '#111' : '#fff' };
	}
	function th() { return (lastSummary && lastSummary.thresholds) || { fuelWarn: 20, fuelDanger: 10, lapsWarn: 10, lapsDanger: 5 }; }
	function fuelBand(litres) { return band(litres, th().fuelWarn, th().fuelDanger); }
	function lapsBand(laps) { return band(laps, th().lapsWarn, th().lapsDanger); }

	var SOURCE_MARK = { full: ' F', jugs: ' J', typed: '', reading: '', plugged: ' s', assumed: ' ?' };
	function jugs(x) { return x === null || x === undefined ? '' : Math.ceil(x - 1e-9) + ' (' + x.toFixed(1) + ')'; }
	function buildCols(jugMode) {
		return [
			['Lap', function (r) { return r.label; }, function () { return 'l lapno'; }],
			['Driver', function (r) { return driverNames[r.driver_person_id] || ''; }, function () { return 'l'; }],
			['Flag', function (r) { return r.flag + (r.fuelSave ? '·FS' : ''); }, function (r) { return 'flag flag-' + r.flag; }],
			['Lap time', function (r) { return fmt(r.lap_ms); }],
			['Since stop', function (r) { return r.isPit ? 'PIT' : r.sinceStop; }],
			['Added ' + U.fuel, function (r) { return r.isPit ? fuel(r.fuelAdded) + (SOURCE_MARK[r.fuelSource] || '') + (r.fuelOver > 1 ? ' !' : '') : ''; },
				function (r) { return r.fuelOver > 1 ? 'calc over' : (r.fuelSource === 'assumed' ? 'calc assumed' : (r.fuelSource === 'jugs' ? 'calc jugs' : 'calc')); }],
			['Fuel left ' + U.fuel, function (r) { return fuel(r.fuelLeft); }, function () { return 'calc banded'; }, function (r) { return fuelBand(r.fuelLeft); }],
			['Used est', function (r) { return fuel(r.usedEst); }, function () { return 'calc'; }],
			['Used dash', function (r) { return r.usedDash === null || r.usedDash === undefined ? '' : fuel(r.usedDash); },
				function (r) { return 'dash' + (r.dashDelta !== null && Math.abs(r.dashDelta) >= 1 ? ' dash-off' : ''); }, null,
				function (r) { return r.dashRate ? (r.dashRate / U.litresPerUnit).toFixed(2) + ' ' + U.fuel + '/lap average over ' + r.dashLaps + ' laps since the fill' : ''; }],
			['Laps to res.', function (r) { return n1(r.lapsToReserve); }, function () { return 'calc banded'; }, function (r) { return lapsBand(r.lapsToReserve); }],
			['Time to res.', function (r) { return fmtClock(r.timeToReserveMs); }, function () { return 'calc'; }],
			jugMode
				? ['Jugs to full', function (r) { return jugs(r.jugsToFull); }, function () { return 'calc jugs'; }]
				: ['Secs to full', function (r) { return n1(r.secsToFull); }, function () { return 'calc'; }],
			['Avg green', function (r) { return fmt(r.avgGreenMs); }, function () { return 'calc'; }],
			['Elapsed', function (r) { return fmtClock(r.elapsedMs); }, function () { return 'calc'; }],
			['Time left', function (r) { return fmtClock(r.timeLeftMs); }, function () { return 'calc'; }],
			['Laps to go', function (r) { return n1(r.lapsLeftAvg); }, function () { return 'calc'; }],
			['Max laps', function (r) { return n1(r.lapsLeftGreen); }, function () { return 'calc'; }],
			['Stops left', function (r) { return r.tanksLeft === null ? '' : r.stopsLeft + ' (' + r.tanksLeft.toFixed(1) + ')'; }, function () { return 'calc'; }]
		].concat(jugMode ? [['Jugs to end', function (r) { return n1(r.jugsToEnd); }, function () { return 'calc'; }]] : []).concat([
			['Stint', function (r) { return fmtClock(r.stintMs); }, function (r) { return 'stint-' + r.stintState; }],
			['Notes', function (r) { return r.notes || ''; }, function () { return 'notes'; }]
		]);
	}
	var COLS = buildCols(state.plan.fueling === 'jugs');

	function cell(tag, text, cls) {
		var el = document.createElement(tag);
		el.textContent = text === null || text === undefined ? '' : String(text);
		if (cls) { el.className = cls; }
		return el;
	}

	// ── Rendering ───────────────────────────────────────────────────────────

	var lastSummary = null;

	// Each part of the page draws on its own: if one hits a problem (odd data,
	// a stale cached file), the others, and above all the lap entry form,
	// still work, and the problem is shown instead of failing silently.
	var failed = {};
	function safely(name, fn) {
		try {
			fn();
			delete failed[name];
		} catch (e) {
			failed[name] = e && e.message ? e.message : String(e);
			if (window.console) { console.error('Run sheet: ' + name, e); }
		}
		var box = $('sheet-error');
		if (box) {
			var keys = Object.keys(failed);
			box.hidden = !keys.length;
			box.textContent = keys.length ? 'Part of this page could not be drawn (' + keys.map(function (k) { return k + ': ' + failed[k]; }).join('; ') + '). Laps can still be entered; try reloading.' : '';
		}
	}

	function render() {
		safely('control', renderControl);
		var result = null;
		safely('sheet', function () {
			result = S.forecast(state.plan, merged());
			lastSummary = result.summary;
		});
		if (!result) { return null; }
		safely('progress bar', function () { renderBar(result.summary, result.rows); });
		safely('read-out', function () { renderReadout(result.summary); });
		safely('table', function () { renderTable(result.rows); });
		safely('stats', function () { renderStats(S.stats(state.plan, merged())); });
		safely('plan', function () { renderPlan(result.summary.plan); });
		return result;
	}

	function renderTable(rows) {
		COLS = buildCols(state.plan.fueling === 'jugs');
		var head = $('sheet-head');
		if (head.childElementCount !== COLS.length) {
			head.textContent = '';
			COLS.forEach(function (c, i) { head.appendChild(cell('th', c[0], i < 2 ? 'l' : (i === COLS.length - 1 ? 'l' : ''))); });
		}
		var body = $('sheet-body');
		var frag = document.createDocumentFragment();
		var editable = state.editor.is_me;
		var lastReal = null;
		rows.forEach(function (r) {
			var tr = document.createElement('tr');
			var classes = [];
			if (r.isPit) { classes.push('pit'); }
			if (r.predicted) { classes.push('predicted'); }
			if (state.outbox[r.id]) { classes.push('pending'); }
			tr.className = classes.join(' ');
			COLS.forEach(function (c) {
				var td = cell('td', c[1](r), c[2] ? c[2](r) : '');
				var tip = c[4] ? c[4](r) : '';
				if (tip) { td.title = tip; }
				var b = c[3] ? c[3](r) : null;
				if (b) {
					// Data-driven colour, so it can't live in rw.css.
					td.style.background = b.bg;
					td.style.color = b.fg;
				}
				if (editable && !r.predicted) { td.className += ' edit-cell'; }
				tr.appendChild(td);
			});
			if (editable && !r.predicted) {
				tr.addEventListener('click', function () { startEdit(r.id); });
				tr.title = 'Click to edit';
			}
			if (!r.predicted) { lastReal = tr; }
			frag.appendChild(tr);
		});
		body.textContent = '';
		body.appendChild(frag);
		// New laps go at the bottom of the real laps; keep that point in view
		// (only when a lap is added, so we don't fight someone scrolling).
		var realCount = rows.filter(function (r) { return !r.predicted; }).length;
		if (realCount !== state.shownRealCount) {
			state.shownRealCount = realCount;
			var wrap = body.closest('.sheet-wrap');
			if (wrap) {
				if (lastReal) {
					var rowBox = lastReal.getBoundingClientRect();
					var wrapBox = wrap.getBoundingClientRect();
					wrap.scrollTop += rowBox.top - wrapBox.top - wrap.clientHeight * 0.6;
				} else {
					wrap.scrollTop = 0;
				}
			}
		}
		rows = rows.filter(function (r) { return !r.predicted; });
		$('sheet-count').textContent = rows.length ? rows.length + ' rows.' : 'No laps yet.';
	}

	function readoutCell(container, label, value, cls, bg) {
		var div = document.createElement('div');
		if (cls) { div.className = cls; }
		if (bg) { div.style.background = bg.bg; div.style.color = bg.fg; }
		div.appendChild(cell('span', value === '' || value === null || value === undefined ? '—' : value, 'val'));
		div.appendChild(cell('span', label, 'lbl'));
		container.appendChild(div);
	}

	function renderReadout(s) {
		var box = $('readout');
		box.textContent = '';
		var p = s.plan;
		// Live projection once laps are in (same figure as the progress bar),
		// the plan's estimate before that.
		var ofLaps = s.lap > 0 && s.finishLap ? s.finishLap : (p.totalLaps ? Math.round(p.totalLaps) : null);
		readoutCell(box, 'Lap', s.lap + (ofLaps ? ' / ~' + ofLaps : ''));
		readoutCell(box, 'Time left', fmtClock(s.timeLeftMs));
		readoutCell(box, 'Laps left', n1(s.lapsLeftAvg));
		readoutCell(box, 'Fuel left ' + U.fuel, fuel(s.fuelLeft), 'banded', fuelBand(s.fuelLeft));
		readoutCell(box, 'Laps to reserve', n1(s.lapsToReserve), 'banded', lapsBand(s.lapsToReserve));
		readoutCell(box, 'Pit by lap', s.pitByLap);
		if (s.windows.length) {
			var w = s.windows[0];
			readoutCell(box, 'Next stop window', w.earliest === w.latest ? 'lap ' + w.latest : w.earliest + '–' + w.latest, w.earliest <= s.lap + 1 ? 'good' : '');
		}
		var stopsText = s.stopsLeft === null ? '' : String(s.stopsLeft);
		if (s.requiredStopsLeft > (s.stopsLeft || 0)) {
			stopsText += ' (rules ' + s.requiredStopsLeft + ')';
		}
		readoutCell(box, 'Stops left', stopsText);
		readoutCell(box, 'Stint', fmtClock(s.stintMs), { ok: 'good', near: 'warn', over: 'bad' }[s.stintState] || '');
		if (s.minDriveLeftMs !== null) {
			readoutCell(box, 'Min drive left', s.minDriveLeftMs > 0 ? fmtClock(s.minDriveLeftMs) : 'met', s.minDriveLeftMs > 0 ? '' : 'good');
		}
		readoutCell(box, 'Avg green', fmt(s.avgGreenMs));
		readoutCell(box, 'Best lap', fmt(s.bestMs));
		readoutCell(box, 'Last lap', fmt(s.lastMs));
		var jugMode = s.fueling === 'jugs';
		if (jugMode) {
			readoutCell(box, 'Jugs to full', jugs(s.jugsToFull));
			readoutCell(box, 'Jugs to end', n1(s.jugsToEnd));
		}
		if (s.stopsLeft !== null && s.stopsLeft <= 1 && s.fuelToAddToFinish !== null) {
			var finishClass = s.canFinishOnNextFill ? 'good' : '';
			readoutCell(box, 'Add now to finish ' + U.fuel, fuel(s.fuelToAddToFinish), finishClass);
			if (jugMode && s.jugsToFinish !== null) {
				readoutCell(box, 'Jugs to finish', jugs(s.jugsToFinish), finishClass);
			} else if (s.secondsToAddToFinish !== null) {
				readoutCell(box, 'Fill time (s)', n1(s.secondsToAddToFinish), finishClass);
			}
		}
		if (s.measuredRate !== null) {
			readoutCell(box, 'Measured ' + U.fuel + '/lap', (s.measuredRate / U.litresPerUnit).toFixed(2));
		}
		if (s.dashRate !== null) {
			readoutCell(box, 'Dash ' + U.fuel + '/lap', (s.dashRate / U.litresPerUnit).toFixed(2));
		}
	}

	// Progress: laps from the start to the projected flag, where we are, a
	// thin line on every hour of the race clock, stops already made and
	// (race mode) the window for each stop still to make.
	function renderBar(s, rows) {
		var box = $('race-bar');
		if (!box) { return; }
		box.textContent = '';
		var total = Math.max(s.finishLap || 0, s.lap, 1);
		var pct = function (lap) { return Math.max(0, Math.min(100, lap / total * 100)) + '%'; };
		var track = document.createElement('div');
		track.className = 'race-track';
		box.appendChild(track);   // in the page first, so its width can be measured

		var fill = document.createElement('div');
		fill.className = 'race-fill';
		fill.style.width = pct(s.lap);
		track.appendChild(fill);

		hourMarks(s, rows, total).forEach(function (h) {
			var line = document.createElement('div');
			line.className = 'race-hour';
			line.style.left = pct(h.lap);
			line.title = h.hour + 'h at about lap ' + Math.round(h.lap);
			line.appendChild(cell('span', h.hour + 'h', 'race-hour-lbl'));
			track.appendChild(line);
		});

		// Windows share one lane unless neighbours (or their lap numbers) would
		// touch; then odd stops go in a top lane and even stops below.
		var windows = s.windows || [];
		var pxPerLap = track.clientWidth / total;
		var labelPx = 30;
		var crowded = windows.some(function (w, i) {
			var next = windows[i + 1];
			return next && (next.earliest - 1 - w.latest) * pxPerLap < labelPx * 2;
		});
		windows.forEach(function (w) {
			var win = document.createElement('div');
			win.className = 'race-window ' + (crowded ? (w.stop % 2 ? 'lane-a' : 'lane-b') : 'lane-one') + (w.stop === 1 ? ' next' : '');
			win.style.left = pct(w.earliest - 1);
			win.style.width = 'calc(' + pct(w.latest - w.earliest + 1) + ' + 2px)';
			win.title = 'Stop ' + w.stop + ': any lap from ' + w.earliest + ' to ' + w.latest;
			win.appendChild(cell('span', String(w.stop), 'race-window-no'));
			if (w.earliest !== w.latest) { win.appendChild(cell('span', String(w.earliest), 'race-window-from')); }
			win.appendChild(cell('span', String(w.latest), 'race-window-to'));
			track.appendChild(win);
		});
		s.pitLaps.forEach(function (lap) {
			var mark = document.createElement('div');
			mark.className = 'race-pit';
			mark.style.left = pct(lap - 0.5);
			mark.title = 'Stopped on lap ' + lap;
			track.appendChild(mark);
		});
		var now = document.createElement('div');
		now.className = 'race-now';
		now.style.left = pct(s.lap);
		track.appendChild(now);

		var legend = document.createElement('div');
		legend.className = 'race-legend';
		legend.appendChild(cell('span', 'Lap ' + s.lap + ' of ~' + total + ' · ' + fmtClock(s.elapsedMs) + ' run, ' + fmtClock(Math.max(s.timeLeftMs, 0)) + ' left'));
		if (mode() === 'race') {
			var winText = windows.length
				? windows.slice(0, 3).map(function (w) { return 'Stop ' + w.stop + ': laps ' + w.earliest + '–' + w.latest; }).join(' · ')
					+ (windows.length > 3 ? ' · +' + (windows.length - 3) + ' more' : '')
				: (s.timeLeftMs > 0 ? 'Enough fuel to the flag' : 'Race over');
			legend.appendChild(cell('span', winText + ' (at ' + (s.burnRate / U.litresPerUnit).toFixed(2) + ' ' + U.fuel + '/lap)', 'race-windows'));
		}
		box.appendChild(legend);
	}

	// Where each whole hour of the clock falls, in laps: from the laps run
	// (and forecast rows), then at the average green lap past the last row.
	function hourMarks(s, rows, total) {
		var out = [];
		var lengthMs = s.elapsedMs + Math.max(s.timeLeftMs, 0);
		var racing = (rows || []).filter(function (r) { return !r.isPace && r.lap_ms; });
		var avg = s.avgGreenMs || (s.plan && s.plan.targetMs) || null;
		for (var h = 1; h * 3600000 < lengthMs; h++) {
			var at = h * 3600000;
			var lap = null;
			var prevElapsed = 0;
			for (var i = 0; i < racing.length; i++) {
				var r = racing[i];
				if (r.elapsedMs >= at) {
					lap = r.raceLap - 1 + (at - prevElapsed) / Math.max(r.elapsedMs - prevElapsed, 1);
					break;
				}
				prevElapsed = r.elapsedMs;
			}
			if (lap === null && avg) {
				var lastLap = racing.length ? racing[racing.length - 1].raceLap : 0;
				lap = lastLap + (at - prevElapsed) / avg;
			}
			if (lap !== null && lap < total) { out.push({ hour: h, lap: lap }); }
		}
		return out;
	}

	// Stats at the bottom: per driver and overall, from laps actually run.
	function renderStats(st) {
		var body = $('stats-body');
		if (!body) { return; }
		body.textContent = '';
		var line = function (name, d, cls) {
			var tr = document.createElement('tr');
			if (cls) { tr.className = cls; }
			[
				[name, ''],
				[d.laps, 'num'],
				[fmtClock(d.driveMs), 'num'],
				[fmt(d.bestMs), 'num'],
				[fmt(d.avgGreenMs), 'num'],
				[d.fuelPerLap === null ? '' : (d.fuelPerLap / U.litresPerUnit).toFixed(2), 'num'],
				[d.fuelLaps || '', 'num']
			].forEach(function (c) { tr.appendChild(cell('td', c[0], c[1])); });
			body.appendChild(tr);
		};
		st.drivers.forEach(function (d) { line(d.driverId ? (driverNames[d.driverId] || 'Driver') : 'No driver', d); });
		if (st.drivers.length) {
			line('All drivers', st.overall, 'total');
		}
		$('stats-empty').hidden = st.drivers.length > 0;
	}

	function renderPlan(p) {
		var box = $('plan-summary');
		box.textContent = '';
		readoutCell(box, 'Laps per tank', n1(p.lapsPerTank));
		readoutCell(box, 'Time per tank', fmtClock(p.timePerTankMs));
		readoutCell(box, 'Est. total laps', n1(p.totalLaps));
		readoutCell(box, 'Est. total fuel ' + U.fuel, fuel(p.totalFuel));
		readoutCell(box, 'Est. distance ' + U.distance, p.totalKm === null ? '' : (p.totalKm / U.kmPerUnit).toFixed(1));
		readoutCell(box, 'Refuel ' + U.fuel + '/s', p.refuelRate === null ? '' : (p.refuelRate / U.litresPerUnit).toFixed(3));
		readoutCell(box, 'Fuel stops', p.fuelStops === null ? '' : p.fuelStops + ' (' + n1(p.extraTanks) + ' tanks)');
		readoutCell(box, 'Planned stops', p.plannedStops);
		readoutCell(box, 'Full fill', p.fullFillMs === null ? '' : n1(p.fullFillMs / 1000) + 's');
		if (state.plan.fueling === 'jugs' && lastSummary) {
			var src = { plan: 'plan setting', measured: 'measured at the latest stop', 'default': 'default, until a stop is weighed' }[lastSummary.jugFillSource];
			readoutCell(box, 'Fuel per jug ' + U.fuel + ' · ' + src, fuel(lastSummary.jugFill));
		}
	}

	function renderControl() {
		var box = $('control');
		box.textContent = '';
		var e = state.editor;
		var line = document.createElement('span');
		if (e.is_me) {
			line.appendChild(cell('span', 'You are in control', 'who'));
			line.appendChild(document.createTextNode(' — everyone else sees your laps within a few seconds.'));
		} else if (e.active) {
			line.appendChild(cell('span', e.name, 'who'));
			line.appendChild(document.createTextNode(' is entering laps. You are viewing.'));
		} else {
			line.appendChild(document.createTextNode('Nobody is entering laps.'));
		}
		box.appendChild(line);

		if (boot.canEdit) {
			var btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'btn btn-small' + (e.is_me ? '' : ' btn-primary');
			btn.textContent = e.is_me ? 'Hand off' : (e.active ? 'Take over' : 'Take control');
			btn.addEventListener('click', e.is_me ? release : take);
			box.appendChild(btn);
		}

		var pending = Object.keys(state.outbox).length;
		var sync = cell('span', '', 'sync-state');
		if (state.problem) {
			sync.textContent = state.problem;
			sync.className += ' pending';
		} else if (pending) {
			sync.textContent = pending + ' waiting to send';
			sync.className += ' pending';
		} else if (state.offline) {
			sync.textContent = 'Connection lost — retrying';
			sync.className += ' pending';
		} else {
			sync.textContent = e.is_me ? 'All laps saved' : 'Live';
			sync.className += ' ok';
		}
		box.appendChild(sync);

		form.hidden = !e.is_me;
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
		var last = merged().sort(function (a, b) { return b.seq - a.seq; })[0];
		if (last && last.driver_person_id) { f.driver.value = last.driver_person_id; }
	}

	function setFlag(flag) {
		state.flag = flag;
		form.querySelectorAll('[data-flag]').forEach(function (b) {
			b.setAttribute('aria-pressed', b.getAttribute('data-flag') === flag ? 'true' : 'false');
		});
	}

	function showPitFields(on) {
		form.querySelectorAll('.pit-only').forEach(function (el) { el.hidden = !on; });
		// With a full tank the fuel in the car is known, so there's nothing to type.
		if (f.incar && f.full) { f.incar.closest('.field').hidden = !on || f.full.checked; }
	}

	function error(message) {
		f.error.textContent = message || '';
		f.error.hidden = !message;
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
		if (lapText === '' && state.flag !== 'P') {
			error('Enter the lap time (only pace laps can be left blank).');
			return null;
		}
		var values = {
			fuel_in_car_l: f.pit.checked && !f.full.checked ? toLitres(f.incar.value) : null,
			fuel_added_l: f.pit.checked ? toLitres(f.added.value) : null,
			seconds_plugged: f.pit.checked ? numOrNull(f.plugged.value) : null,
			dash_fuel_used_l: toLitres(f.dash.value)
		};
		for (var k in values) {
			if (Number.isNaN(values[k])) {
				error('Fuel and seconds must be numbers.');
				return null;
			}
		}
		var editing = state.editingId ? find(state.editingId) : null;
		return Object.assign({
			id: editing ? editing.id : RW.uuid(),
			seq: editing ? editing.seq : nextSeq(),
			flag: state.flag,
			driver_person_id: f.driver.value || null,
			lap_ms: lapMs,
			is_pit: f.pit.checked ? 1 : 0,
			full_tank: f.pit.checked && f.full.checked ? 1 : 0,
			fuel_save: f.fs.getAttribute('aria-pressed') === 'true' ? 1 : 0,
			notes: f.notes.value.trim() || null
		}, values);
	}

	function queue(lap) {
		lap._v = Date.now() + Math.random();
		state.outbox[lap.id] = lap;
		saveOutbox();
		render();
		sync();
	}

	function resetForm() {
		state.editingId = null;
		f.lap.value = '';
		f.pit.checked = false;
		f.full.checked = true;
		f.incar.value = f.added.value = f.plugged.value = f.dash.value = f.notes.value = '';
		showPitFields(false);
		f.submit.textContent = 'Add lap';
		f.del.hidden = f.cancel.hidden = true;
		error('');
		f.lap.focus();
	}

	function startEdit(id) {
		var lap = find(id);
		if (!lap) { return; }
		state.editingId = id;
		setFlag(lap.flag || 'G');
		f.driver.value = lap.driver_person_id || '';
		f.lap.value = lap.lap_ms === null || lap.lap_ms === undefined ? '' : S.fmtMs(lap.lap_ms, false, 3);
		f.pit.checked = !!Number(lap.is_pit);
		f.full.checked = !Number(lap.is_pit) || !!Number(lap.full_tank);
		f.fs.setAttribute('aria-pressed', Number(lap.fuel_save) ? 'true' : 'false');
		showPitFields(f.pit.checked);
		f.incar.value = lap.fuel_in_car_l === null || lap.fuel_in_car_l === undefined ? '' : fuel(Number(lap.fuel_in_car_l));
		f.added.value = lap.fuel_added_l === null || lap.fuel_added_l === undefined ? '' : fuel(Number(lap.fuel_added_l));
		f.plugged.value = lap.seconds_plugged === null || lap.seconds_plugged === undefined ? '' : lap.seconds_plugged;
		f.dash.value = lap.dash_fuel_used_l === null || lap.dash_fuel_used_l === undefined ? '' : fuel(Number(lap.dash_fuel_used_l));
		f.notes.value = lap.notes || '';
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
	f.pit.addEventListener('change', function () { showPitFields(f.pit.checked); });
	if (f.full) { f.full.addEventListener('change', function () { showPitFields(f.pit.checked); }); }
	form.querySelectorAll('[data-flag]').forEach(function (b) {
		b.addEventListener('click', function () { setFlag(b.getAttribute('data-flag')); f.lap.focus(); });
	});

	// Speed keys while typing a lap time: g / y / p switch the flag, f toggles fuel save.
	f.lap.addEventListener('keydown', function (e) {
		var key = (e.key || '').toLowerCase();
		if (e.ctrlKey || e.metaKey) {
			return;
		}
		var map = { g: 'G', y: 'Y', p: 'P' };
		if (map[key]) {
			e.preventDefault();
			setFlag(map[key]);
		} else if (key === 'f') {
			e.preventDefault();
			f.fs.click();
		}
	});

	// ── Server: sync, poll, control ─────────────────────────────────────────

	function strip(lap) {
		var copy = Object.assign({}, lap);
		delete copy._v;
		return copy;
	}

	function sync() {
		var ids = Object.keys(state.outbox);
		if (!ids.length || state.syncing || !state.editor.is_me) {
			renderControl();
			return;
		}
		state.syncing = true;
		var sent = {};
		ids.forEach(function (id) { sent[id] = state.outbox[id]._v; });
		RW.postJSON('/strategy/' + planId + '/laps', { laps: ids.map(function (id) { return strip(state.outbox[id]); }) })
			.then(function (res) {
				(res.saved || []).forEach(function (id) {
					var lap = state.outbox[id];
					// Only clear it if it wasn't edited again while the request was out.
					if (lap && lap._v === sent[id]) {
						if (lap.deleted) {
							delete state.server[id];
						} else {
							state.server[id] = strip(lap);
						}
						delete state.outbox[id];
					}
				});
				(res.rejected || []).forEach(function (id) { delete state.outbox[id]; });
				if (res.revision > state.revision) { state.revision = res.revision; }
				state.problem = null;
				state.offline = false;
			})
			.catch(function (err) {
				if (err.status === 409 && err.data && err.data.editor) {
					state.editor = err.data.editor;
					state.problem = 'You are no longer in control. Unsent laps are kept on this device.';
				} else if (err.status === 401) {
					state.problem = 'Signed out. Sign in again (in another tab) to send laps.';
				} else if (err.status === 419) {
					state.problem = 'Page expired. Reload to keep sending (unsent laps are kept).';
				} else {
					state.offline = true;
					state.problem = 'Offline. Laps are saved on this device and will send automatically.';
				}
			})
			.then(function () {
				state.syncing = false;
				saveOutbox();
				render();
			});
	}

	function poll() {
		RW.getJSON('/strategy/' + planId + '/state?rev=' + state.revision)
			.then(function (res) {
				var wasMe = state.editor.is_me;
				state.editor = res.editor;
				if (res.laps && res.revision >= state.revision) {
					state.server = {};
					res.laps.forEach(function (l) { state.server[l.id] = l; });
					state.plan = res.plan;
					state.revision = res.revision;
				}
				state.offline = false;
				if (!wasMe && state.editor.is_me) { fillDrivers(); }
				if (state.problem && state.problem.indexOf('Offline') === 0) { state.problem = null; }
				render();
				sync();
			})
			.catch(function () {
				state.offline = true;
				renderControl();
			});
	}

	function take() {
		RW.postJSON('/strategy/' + planId + '/control', { action: 'take' })
			.catch(function (err) {
				if (err.status === 409 && err.data && err.data.editor) {
					if (!window.confirm(err.data.editor.name + ' is entering laps. Take over? They will switch to viewing.')) {
						return null;
					}
					return RW.postJSON('/strategy/' + planId + '/control', { action: 'take', force: true });
				}
				throw err;
			})
			.then(function (res) {
				if (res && res.editor) {
					state.editor = res.editor;
					state.problem = null;
					fillDrivers();
					render();
					sync();
					f.lap.focus();
				}
			})
			.catch(function () { state.problem = 'Could not take control. Check the connection.'; renderControl(); });
	}

	function release() {
		var pending = Object.keys(state.outbox).length;
		if (pending && !window.confirm(pending + ' laps have not been sent yet. Hand off anyway? They stay on this device.')) {
			return;
		}
		RW.postJSON('/strategy/' + planId + '/control', { action: 'release' })
			.then(function (res) { state.editor = res.editor; render(); })
			.catch(function () { state.problem = 'Could not hand off. Check the connection.'; renderControl(); });
	}

	function heartbeat() {
		if (!state.editor.is_me) { return; }
		RW.postJSON('/strategy/' + planId + '/control', { action: 'heartbeat' })
			.catch(function (err) {
				if (err.status === 409 && err.data && err.data.editor) {
					state.editor = err.data.editor;
					state.problem = 'Someone else took control.';
					render();
				}
			});
	}

	// ── CSV of the calculated sheet ─────────────────────────────────────────

	$('download-csv').addEventListener('click', function () {
		var rows = S.compute(state.plan, merged()).rows;
		var quote = function (v) {
			var s = String(v === null || v === undefined ? '' : v);
			return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
		};
		var lines = [COLS.map(function (c) { return quote(c[0]); }).join(',')];
		rows.forEach(function (r) { lines.push(COLS.map(function (c) { return quote(c[1](r)); }).join(',')); });
		var blob = new Blob([lines.join('\n')], { type: 'text/csv' });
		var a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = (state.plan.name || 'strategy') + '.csv';
		document.body.appendChild(a);
		a.click();
		a.remove();
	});

	// ── Start ───────────────────────────────────────────────────────────────

	fillDrivers();
	render();
	sync();
	(function loop() {
		poll();
		setTimeout(loop, state.editor.is_me ? POLL_EDIT_MS : POLL_VIEW_MS);
	})();
	setInterval(heartbeat, HEARTBEAT_MS);
	setInterval(sync, 5000);
	window.addEventListener('online', sync);
})();
