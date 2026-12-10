/*
 * windows/pressures.js: the Tire pressures window (the baseline method; formulas in the engine), and the pressures a
 * run's save carries. A part of the run sheet (strategy.js builds it with the page context P;
 * tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.pressures = function (P) {
	'use strict';
	var S = P.S;
	var RWSave = P.RWSave;
	var boot = P.boot;
	var planId = P.planId;
	var U = P.U;
	var CF = P.CF;
	var TI = P.TI;
	var pOut = P.pOut;
	var tOut = P.tOut;
	var cell = P.cell;
	var $ = P.$;
	var state = P.state;
	var view = P.view;
	var serverNow = P.serverNow;
	var render = P.render;
	var redrawBlocked = P.redrawBlocked;
	var holdFields = P.holdFields;
	var markSaved = P.markSaved;
	var pnum = P.pnum;
	var readInput = P.readInput;
	var runKey = P.runKey;
	var runRecord = P.runRecord;
	var savedNote = P.savedNote;
	var saveRunInputs = P.saveRunInputs;
	var setPath = P.setPath;

	// ── Tire pressures (the baseline method; formulas in the engine) ────────
	var lastRows = [];
	// The runs to show: from the sheet, or a first run waiting for its first lap.
	function pressureRuns() {
		var runs = (view.lastSummary && view.lastSummary.runs) || [];
		return runs.length ? runs : [{ no: 1, afterLapId: null, open: true, lastLabel: '' }];
	}
	// recOf(run) → that run's record ({start, end}); the saved ones by default.
	function pressureOpts(recOf) {
		recOf = recOf || function (run) { return runRecord(run) || {}; };
		var runs = pressureRuns();
		var first = recOf(runs[0]) || {};
		var st = first.start || {};
		var w = st.weather || {};
		var changedAt = {};
		lastRows.forEach(function (r) { if (r.isPit && r.stop_data && r.stop_data.tires) { changedAt[r.id] = r.stop_data.tires; } });
		var p = state.plan;
		return {
			positions: TI.positions,
			baseTireC: pnum(p.tire_base_tire_c), baseTrackC: pnum(p.tire_base_track_c),
			coldMinFront: pnum(p.cold_min_front_kpa), coldMinRear: pnum(p.cold_min_rear_kpa), hotMin: pnum(p.hot_min_kpa),
			start: { baseline: st.baseline || {}, target: st.target || {}, actual: st.cold || {}, tire_c: w.tire_c, track_c: w.track_c },
			stops: runs.map(function (run) {
				var end = (recOf(run) || {}).end || {};
				var hot = {};
				Object.keys(end.hot || {}).forEach(function (pos) { if (end.hot[pos].kpa !== undefined) { hot[pos] = end.hot[pos].kpa; } });
				var changed = {};
				Object.keys((run.endLapId && changedAt[run.endLapId]) || {}).forEach(function (pos) { changed[pos] = true; });
				return { hot: hot, bled: end.bled || {}, changed: changed };
			})
		};
	}
	// What gets saved on the plan: the next run sheet starts from "suggested",
	// and the tire set page lists these.
	function pressureSnapshot() {
		var opts = pressureOpts();
		var res = S.pressureMethod(opts);
		var corners = {};
		TI.positions.forEach(function (pos) {
			var c = res[pos];
			corners[pos] = { baseline: c.baseline, corrected: c.corrected, actual: c.actual, target: c.target,
				last_hot: c.lastHot, hot_eq: c.hotEq, bleed: c.bleed, growth: c.growth, suggested: c.suggested };
		});
		return { at: new Date(serverNow()).toISOString(), tires: (view.lastSummary && view.lastSummary.tires) || state.plan.start_tires && state.plan.start_tires.tires || {},
			conditions: { tire_c: opts.start.tire_c, track_c: opts.start.track_c }, corners: corners };
	}

	// The button that adds a measurement; the label lives here only.
	var LOG_PRESSURES_LABEL = 'Log pressures';
	// Runs whose measurement form is open without a saved measurement yet, and
	// what was typed in fields that haven't been saved, so adding a form never
	// loses typing.
	var pressureLogging = {};
	var pressureDraft = {};
	function hasPressureReading(run) { return S.hasPressureReading((runRecord(run) || {}).end, TI.positions); }
	// Where a measurement was taken: the stop and its lap, or the session so
	// far for the run still out; with the tires changed there.
	function pressureStopTitle(run) {
		var title = run.endLapId ? 'Stop ' + run.no + ' · lap ' + run.lastLabel : (run.lastLabel ? 'End of session (lap ' + run.lastLabel + ' so far)' : 'End of session');
		var changedRow = lastRows.filter(function (r) { return r.id === run.endLapId; })[0];
		if (changedRow && changedRow.stop_data && changedRow.stop_data.tires) { title += ' · tires changed: ' + Object.keys(changedRow.stop_data.tires).join(', '); }
		return title;
	}
	// Saves the pressure inputs' current values (the one place the panel saves).
	// retry: the save button's run, for a conflict's "Use mine".
	function savePressureValues(inputs, retry) {
		var after = function (res) {
			pressureDraft = {}; pressureLogging = {}; markSaved('pressures');
			// A saved stop goes back to the default fold: the newest open, older ones folded.
			if (window.RWLayout && RWLayout.clearTireFolds) { RWLayout.clearTireFolds(planId, 'stop:'); } else { pressureOpenLocal = {}; }
			return res;
		};
		var again = retry ? function (send) { retry(function () { return send().then(after); }); } : null;
		return saveRunInputs(inputs, true, { windowId: 'pressures', retry: again }).then(after);
	}

	// Each measurement area (Start, each logged stop, an open form) folds to one
	// header line. Which are open is kept in this login's prefs (RWLayout,
	// sheet-layout.js), so every device and both pages share it.
	var pressureOpenLocal = {};
	function pressureOpenGet(key) {
		var v = window.RWLayout && RWLayout.tireFold ? RWLayout.tireFold(planId, key) : pressureOpenLocal[key];
		return v === undefined ? undefined : !!v;
	}
	function setPressureOpen(key, open) {
		if (window.RWLayout && RWLayout.setTireFold) { RWLayout.setTireFold(planId, key, open); } else { pressureOpenLocal[key] = open; }
	}
	// body: the section's content (a plain block, hidden while folded); texts: the
	// header line when folded and when open; extras: buttons beside the toggle.
	function pressureSection(key, defOpen, foldedText, openText, body, extras, cls) {
		var wrap = document.createElement('div');
		wrap.className = 'tp-sec' + (cls ? ' ' + cls : '');
		var head = document.createElement('div');
		head.className = 'tp-sec-head';
		var tg = document.createElement('button');
		tg.type = 'button';
		tg.className = 'tp-toggle';
		function isOpen() { var v = pressureOpenGet(key); return v !== undefined ? v : defOpen; }
		function paint() {
			var open = isOpen();
			tg.textContent = (open ? '▾ ' : '▸ ') + (open ? openText : foldedText);
			tg.setAttribute('aria-expanded', open ? 'true' : 'false');
			body.hidden = !open;
		}
		tg.addEventListener('click', function () { setPressureOpen(key, !isOpen()); paint(); });
		head.appendChild(tg);
		(extras || []).forEach(function (el) { head.appendChild(el); });
		wrap.appendChild(head);
		wrap.appendChild(body);
		paint();
		return wrap;
	}
	// "FL 36.5 FR 36.0": the corners with a hot pressure, for a folded header.
	function pressureCornerBits(run) {
		var end = (runRecord(run) || {}).end || {};
		return TI.positions.filter(function (pos) { return pnum(((end.hot || {})[pos] || {}).kpa) !== null; })
			.map(function (pos) { return pos + ' ' + pOut(pnum(end.hot[pos].kpa)); }).join(' ');
	}
	function pressureShortTitle(run) { return pressureStopTitle(run).split(' · tires')[0]; }

	// A plain top-down outline of a rear-engined sports car (nose at the top),
	// the frame the corner values sit around.
	var CAR_SVG_NS = 'http://www.w3.org/2000/svg';
	function carOutline() {
		var C = window.RWTireCar;
		var svg = document.createElementNS(CAR_SVG_NS, 'svg');
		svg.setAttribute('viewBox', C.viewBox);
		svg.setAttribute('class', 'tire-car-outline');
		svg.setAttribute('aria-hidden', 'true');
		svg.setAttribute('focusable', 'false');
		[['car-lines', C.lines], ['car-dark', C.dark]].forEach(function (x) {
			var path = document.createElementNS(CAR_SVG_NS, 'path');
			path.setAttribute('class', x[0]);
			path.setAttribute('fill-rule', 'evenodd');
			path.setAttribute('d', x[1]);
			svg.appendChild(path);
		});
		C.wheels.forEach(function (w) {
			var r = document.createElementNS(CAR_SVG_NS, 'rect');
			r.setAttribute('class', 'car-wheel');
			['x', 'y', 'width', 'height'].forEach(function (k, i) { r.setAttribute(k, w[i]); });
			r.setAttribute('rx', 4);
			svg.appendChild(r);
		});
		return svg;
	}

	// A logged measurement in one compact block: the corners' hot → bled-to
	// pressures and average temperatures. Tapping it opens its entry form.
	function pressureSummary(run, canEdit) {
		var end = (runRecord(run) || {}).end || {};
		var w = end.weather || {};
		var el = document.createElement(canEdit ? 'button' : 'div');
		if (canEdit) { el.type = 'button'; el.title = 'Edit these pressures'; }
		el.className = 'pressure-stop pressure-summary';
		var wx = [];
		if (pnum(w.air_c) !== null) { wx.push('air ' + tOut(pnum(w.air_c)) + '°'); }
		if (pnum(w.track_c) !== null) { wx.push('track ' + tOut(pnum(w.track_c)) + '°'); }
		if (wx.length) { el.appendChild(cell('span', wx.join(' · '), 'ps-head muted')); }
		var grid = cell('span', '', 'ps-corners');
		TI.positions.forEach(function (pos) {
			var h = (end.hot || {})[pos] || {};
			var bits = [];
			if (pnum(h.kpa) !== null) { bits.push(pOut(pnum(h.kpa)) + (pnum((end.bled || {})[pos]) !== null ? ' → ' + pOut(pnum(end.bled[pos])) : '')); }
			else if (pnum((end.bled || {})[pos]) !== null) { bits.push('→ ' + pOut(pnum(end.bled[pos]))); }
			if (pnum(h.avg_c) !== null) { bits.push(tOut(pnum(h.avg_c)) + '°'); }
			var c = cell('span', '', 'ps-corner');
			c.appendChild(cell('i', pos));
			c.appendChild(document.createTextNode(bits.length ? bits.join(' · ') : '—'));
			grid.appendChild(c);
		});
		el.appendChild(grid);
		if (canEdit) {
			el.addEventListener('click', function () { pressureLogging[runKey(run)] = true; setPressureOpen('stop:' + runKey(run), true); el.blur(); $('tire-pressures').dataset.sig = ''; render(); });
		}
		return el;
	}

	function renderPressures(rows) {
		var box = $('tire-pressures');
		if (!box) { return; }
		lastRows = rows.filter(function (r) { return !r.predicted; });
		var runs = pressureRuns();
		var sig = JSON.stringify([runs.map(function (r) { return [runKey(r), r.endLapId, r.lastLabel]; }), state.runs, state.plan.tire_base_tire_c,
			state.plan.tire_base_track_c, state.plan.cold_min_front_kpa, state.plan.cold_min_rear_kpa, state.plan.hot_min_kpa, pressureLogging]);
		if (redrawBlocked(box) || box.dataset.sig === sig) { return; }
		box.dataset.sig = sig;
		holdFields(box);
		box.textContent = '';
		var canEdit = !!boot.canRuns;
		var inputs = [];
		var calc = [];   // functions that refresh calculated cells from the inputs
		function input(run, path, value, kind, label) {
			var el = document.createElement('input');
			el.inputMode = 'decimal';
			el.value = value === undefined || value === null ? '' : (kind === 'p' ? pOut(value) : tOut(value));
			el.disabled = !canEdit;
			el.dataset.run = run.afterLapId || '';
			el.dataset.path = path;
			el.dataset.kind = kind;
			el.rwDrawn = value === undefined ? null : value;
			if (label) { el.setAttribute('aria-label', label); }
			var dk = el.dataset.run + '|' + path;
			if (pressureDraft[dk] !== undefined) { el.value = pressureDraft[dk]; }
			el.addEventListener('input', function () { pressureDraft[dk] = el.value; refresh(); });
			inputs.push(el);
			return el;
		}
		function out(fn) {
			var span = cell('span', '', 'calc-val');
			calc.push(function (res) { fn(span, res); });
			return span;
		}
		// The four corners laid out around a top-down car: fronts above, rears
		// below, each corner's values beside its wheel. DOM order is FL, FR, RL,
		// RR, which is the tab order; the grid places them around the body.
		function table(heads, rowFn, extraFn) {
			var t = document.createElement('div');
			t.className = 'tire-car';
			t.appendChild(carOutline());
			TI.positions.forEach(function (pos) {
				var corner = document.createElement('div');
				corner.className = 'tire-corner-box pos-' + pos.toLowerCase();
				corner.appendChild(cell('span', pos, 'tc-name'));
				rowFn(pos).forEach(function (el, i) {
					var f = document.createElement('label');
					f.className = 'tc-field' + (heads[i] ? '' : ' tc-wide');
					if (heads[i]) { f.appendChild(cell('span', heads[i], 'tc-lab')); }
					f.appendChild(el);
					corner.appendChild(f);
				});
				if (extraFn) { corner.appendChild(extraFn(pos)); }
				t.appendChild(corner);
			});
			return t;
		}
		// A corner's results under its start figures: the suggested new baseline
		// and what it came from (read-only, worked out from the inputs).
		var warnWords = { cold: 'start under legal min', hot: 'hot under legal min', suggested: 'suggestion under legal min' };
		function resultsFor(pos) {
			var c = cell('div', '', 'tc-results');
			c.appendChild(cell('span', 'New', 'tc-lab'));
			var sug = out(function (span, res) {
				var x = res[pos];
				span.textContent = x.suggested === null ? '—' : pOut(x.suggested);
				span.className = 'calc-val res-sug' + (x.warnings.indexOf('suggested') >= 0 ? ' under-min' : '');
			});
			sug.title = 'Suggested new baseline';
			c.appendChild(sug);
			c.appendChild(out(function (span, res) {
				var x = res[pos], bits = [];
				if (x.hotEq !== null) { bits.push('hot ' + pOut(x.hotEq)); }
				if (x.growth !== null) { bits.push('+' + pOut(x.growth)); }
				if (x.bleed) { bits.push('bled ' + pOut(x.bleed)); }
				span.textContent = bits.join(' · ');
				span.className = 'calc-val res-detail';
				span.title = 'Hot (bleeds added back), growth, total bleed';
			}));
			c.appendChild(out(function (span, res) {
				span.textContent = res[pos].warnings.map(function (x) { return warnWords[x]; }).join(', ');
				span.className = 'calc-val warn-text';
			}));
			return c;
		}
		// Current inputs as records, for live results before saving.
		function liveRecOf() {
			var byRun = {};
			inputs.forEach(function (el) {
				var key = el.dataset.run || '';
				if (!byRun[key]) {
					var existing = null;
					state.runs.forEach(function (r) { if ((r.after_lap_id || '') === key) { existing = r.data; } });
					byRun[key] = JSON.parse(JSON.stringify(existing || { start: {}, end: {} }));
				}
				var v = readInput(el);
				setPath(byRun[key], el.dataset.path, Number.isNaN(v) ? null : v);
			});
			return function (run) { return byRun[run.afterLapId || ''] || runRecord(run) || {}; };
		}
		function refresh() {
			var res = S.pressureMethod(pressureOpts(liveRecOf()));
			calc.forEach(function (fn) { fn(res); });
		}

		var first = runs[0];
		var rec1 = runRecord(first) || {};
		var st = rec1.start || {};
		var w = st.weather || {};
		var p = state.plan;

		var head = document.createElement('div');
		head.className = 'run-panel-head';
		head.appendChild(cell('h2', 'Tire pressures'));
		var basis = [];
		if (pnum(p.tire_base_tire_c) !== null) { basis.push('baseline at ' + tOut(pnum(p.tire_base_tire_c)) + '°' + U.temp + ' tires / ' + (pnum(p.tire_base_track_c) !== null ? tOut(pnum(p.tire_base_track_c)) + '°' + U.temp : '—') + ' track'); }
		var mins = [];
		if (pnum(p.cold_min_front_kpa) !== null) { mins.push('cold F ' + pOut(pnum(p.cold_min_front_kpa))); }
		if (pnum(p.cold_min_rear_kpa) !== null) { mins.push('R ' + pOut(pnum(p.cold_min_rear_kpa))); }
		if (pnum(p.hot_min_kpa) !== null) { mins.push('hot ' + pOut(pnum(p.hot_min_kpa))); }
		if (mins.length) { basis.push('legal min ' + mins.join(' · ')); }
		head.appendChild(cell('span', basis.length ? basis.join(' · ') + ' (' + U.pressure + ')' : 'Set the baseline temperatures and legal minimums in Settings.', 'muted'));
		box.appendChild(head);
		if (p.tire_rules) { box.appendChild(cell('p', p.tire_rules, 'muted small pre-line')); }

		// Carry-forward from the previous session for this car.
		var from = boot.baselineFrom;
		if (from && canEdit) {
			var note = document.createElement('p');
			note.className = 'carry';
			note.appendChild(document.createTextNode(from.plan + ' suggested a new baseline: ' + TI.positions.map(function (pos) { return pos + ' ' + pOut(from.baseline[pos]); }).join(' · ') + ' '));
			var use = cell('button', 'Use it', 'btn btn-small');
			use.type = 'button';
			use.addEventListener('click', function () {
				inputs.forEach(function (el) {
					var m = el.dataset.run === '' && el.dataset.path.match(/^start\.(baseline|target)\.(\w+)$/);
					if (!m) { return; }
					var v = m[1] === 'baseline' ? from.baseline[m[2]] : from.target[m[2]];
					if (v !== undefined && (m[1] === 'baseline' || el.value === '')) { el.value = pOut(v); }
				});
				refresh();
			});
			note.appendChild(use);
			box.appendChild(note);
		}

		var cols = document.createElement('div');
		cols.className = 'run-cols';

		var plan = S.pressureLogChoices(runs, hasPressureReading, pressureLogging);
		var formKeys = {};
		plan.forms.forEach(function (run) { formKeys[runKey(run)] = true; });
		var savedKeys = {};
		plan.saved.forEach(function (run) { savedKeys[runKey(run)] = true; });
		// Start of session
		var startCol = document.createElement('section');
		var startBody = document.createElement('div');
		var cond = document.createElement('div');
		cond.className = 'run-weather';
		[['Tires °' + U.temp, 'start.weather.tire_c', w.tire_c], ['Track °' + U.temp, 'start.weather.track_c', w.track_c], ['Air °' + U.temp, 'start.weather.air_c', w.air_c]].forEach(function (x) {
			var l = document.createElement('label');
			l.appendChild(cell('span', x[0]));
			l.appendChild(input(first, x[1], x[2], 't'));
			cond.appendChild(l);
		});
		startBody.appendChild(cond);
		startBody.appendChild(table(['Baseline', 'Corrected', 'Actual', 'Target'], function (pos) {
			var corrected = out(function (span, res) {
				var c = res[pos];
				span.textContent = c.corrected === null ? '—' : pOut(c.corrected);
				span.title = 'Baseline corrected for the tire and track temperature';
			});
			var actual = input(first, 'start.cold.' + pos, st.cold && st.cold[pos], 'p', pos + ' actual start');
			calc.push(function (res) { actual.classList.toggle('under-min', res[pos].warnings.indexOf('cold') >= 0); });
			return [input(first, 'start.baseline.' + pos, st.baseline && st.baseline[pos], 'p', pos + ' baseline'), corrected, actual,
				input(first, 'start.target.' + pos, st.target && st.target[pos], 'p', pos + ' hot target')];
		}, resultsFor));
		var startSet = TI.positions.filter(function (pos) {
			return ['baseline', 'cold', 'target'].some(function (k) { return pnum((st[k] || {})[pos]) !== null; });
		}).length;
		startCol.appendChild(pressureSection('start', !plan.saved.length && !plan.forms.length, 'Start · ' + startSet + ' of ' + TI.positions.length + ' corners set', 'Start', startBody, null, 'tp-start'));
		cols.appendChild(startCol);

		// Stops, then end of session
		var stopsCol = document.createElement('section');
		stopsCol.appendChild(cell('h3', 'Stops', 'run-col-head'));
		var sumWrap = cell('div', '', 'pressure-summaries');
		stopsCol.appendChild(sumWrap);
		runs.forEach(function (run, i) {
			var key = runKey(run);
			var saved = !!savedKeys[key];
			var newest = plan.saved.length && plan.saved[plan.saved.length - 1] === run;
			if (saved && !formKeys[key]) {
				var summ = pressureSummary(run, canEdit);
				var sbody = document.createElement('div');
				sbody.appendChild(summ);
				sumWrap.appendChild(pressureSection('stop:' + key, !!newest, pressureShortTitle(run) + ' · ' + pressureCornerBits(run), pressureShortTitle(run), sbody));
				return;
			}
			if (!formKeys[key]) { return; }
			var end = (runRecord(run) || {}).end || {};
			var ew = end.weather || {};
			var block = document.createElement('div');
			block.className = 'pressure-stop';
			var input0 = inputs.length;
			var bhead = document.createElement('div');
			bhead.className = 'pressure-stop-head';
			var wx = document.createElement('div');
			wx.className = 'run-weather';
			[['Air °' + U.temp, 'end.weather.air_c', ew.air_c], ['Track °' + U.temp, 'end.weather.track_c', ew.track_c]].forEach(function (x) {
				var l = document.createElement('label');
				l.appendChild(cell('span', x[0]));
				l.appendChild(input(run, x[1], x[2], 't'));
				wx.appendChild(l);
			});
			block.appendChild(wx);
			block.appendChild(table(['Hot', 'Bled to', 'Δ', 'Avg °' + U.temp], function (pos) {
				var h = (end.hot && end.hot[pos]) || {};
				var hotIn = input(run, 'end.hot.' + pos + '.kpa', h.kpa, 'p', pos + ' hot');
				calc.push(function (res) {
					var x = res[pos].stops[i];
					hotIn.classList.toggle('under-min', !!(x && x.hot !== null && pnum(p.hot_min_kpa) !== null && x.hot < pnum(p.hot_min_kpa)));
				});
				var delta = out(function (span, res) {
					var x = res[pos].stops[i];
					span.textContent = x && x.delta !== null ? (x.delta > 0 ? '+' : '') + pOut(x.delta) : '';
				});
				var avg = input(run, 'end.hot.' + pos + '.avg_c', h.avg_c, 't', pos + ' average temperature');
				// From inside / middle / outside, when those were entered in the run panel.
				var imo = [h.in_c, h.mid_c, h.out_c].filter(function (v) { return v !== undefined && v !== null; });
				if (imo.length === 3) { avg.placeholder = tOut((imo[0] + imo[1] + imo[2]) / 3); }
				return [hotIn, input(run, 'end.bled.' + pos, end.bled && end.bled[pos], 'p', pos + ' bled to'), delta, avg];
			}));
			var blockInputs = inputs.slice(input0);
			if (canEdit) {
				function close() {
					delete pressureLogging[key];
					blockInputs.forEach(function (el) { delete pressureDraft[el.dataset.run + '|' + el.dataset.path]; });
					box.dataset.sig = '';
					if (document.activeElement && box.contains(document.activeElement)) { document.activeElement.blur(); }
					render();
				}
				var cancel = cell('button', 'Cancel', 'btn btn-small');
				cancel.type = 'button';
				cancel.addEventListener('click', close);
				bhead.appendChild(cancel);
				if (saved) {
					// A saved measurement is deleted by clearing its fields and saving.
					var rm = cell('button', 'Delete', 'btn btn-small');
					rm.type = 'button';
					rm.addEventListener('click', function () {
						if (!window.confirm('Delete the pressures logged for ' + pressureStopTitle(run).split(' · tires')[0] + '?')) { return; }
						blockInputs.forEach(function (el) { el.value = ''; });
						rm.disabled = true;
						saveRunInputs(blockInputs, true).then(close).catch(function () { rm.disabled = false; });
					});
					bhead.appendChild(rm);
				}
			}
			var fbody = document.createElement('div');
			fbody.appendChild(block);
			stopsCol.appendChild(pressureSection('stop:' + key, true, pressureShortTitle(run) + (saved ? ' · ' + pressureCornerBits(run) : ' · new'), pressureStopTitle(run), fbody,
				Array.prototype.slice.call(bhead.children), 'tp-form'));
		});
		if (!plan.saved.length && !plan.forms.length) { stopsCol.appendChild(cell('p', 'No pressures logged at a stop yet.', 'muted small')); }
		if (canEdit && plan.choices.length) {
			var adder = document.createElement('div');
			adder.className = 'pressure-add';
			var pick = document.createElement('select');
			pick.setAttribute('aria-label', 'Where the pressures were taken');
			plan.choices.forEach(function (run) {
				var o = document.createElement('option');
				o.value = runKey(run);
				o.textContent = run.endLapId ? 'Stop ' + run.no + ' · lap ' + run.lastLabel : 'Now (not at a stop)';
				pick.appendChild(o);
			});
			if (plan.defaultKey) { pick.value = plan.defaultKey; }
			var add = cell('button', LOG_PRESSURES_LABEL, 'btn btn-small');
			add.type = 'button';
			add.addEventListener('click', function () {
				pressureLogging[pick.value] = true;
				setPressureOpen('stop:' + pick.value, true);
				add.blur(); pick.blur();
				box.dataset.sig = ''; render();
			});
			adder.appendChild(add);
			adder.appendChild(pick);
			stopsCol.appendChild(adder);
		}
		cols.appendChild(stopsCol);
		box.appendChild(cols);

		refresh();

		if (!canEdit) {
			inputs.forEach(function (el) { el.disabled = true; });
			return;
		}
		var save = cell('button', 'Save tire pressures', 'btn rw-save');
		save.type = 'button';
		var msg = savedNote('pressures');
		box.appendChild(RWSave.row(document, save, [], msg));
		var pSave = RWSave.wire(save, {
			key: 'pressures', watch: cols, status: msg, dirty: Object.keys(pressureDraft).length > 0,
			save: function () { return savePressureValues(inputs, function (send) { pSave.run(send); }); },
			done: function () { box.dataset.sig = ''; render(); },
			error: function (err) { return err === 'numbers' ? 'Pressures and temperatures must be numbers.' : CF.heldText(err) || 'Could not save. Check the connection.'; }
		});
	}

	return {
		pressureSnapshot: pressureSnapshot,
		renderPressures: renderPressures
	};
};
