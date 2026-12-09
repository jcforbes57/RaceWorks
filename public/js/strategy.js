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
 * few seconds the outbox is sent and the server is polled for everyone's
 * changes. Everyone who can edit types at once: each save carries the values
 * it started from (base), the server merges field by field, and a clash
 * comes back as a conflict this page asks about (conflict-core.js).
 *
 * Everything user-typed is written with textContent, never innerHTML, so a
 * note like "<b>" shows as text.
 */
(function () {
	'use strict';

	var S = window.RWStrategy;
	var RWTime = window.RWTime;
	var IE = window.RWInlineEdit;
	var RW = window.RW;
	var RWSave = window.RWSave;
	var boot = JSON.parse(document.getElementById('strategy-boot').textContent);
	var planId = boot.planId;
	var U = boot.units;
	// This tab's unsent laps (public/js/sheet-outbox.js): its own key, so other tabs of the sheet never drop them.
	var outboxStore = window.RWOutbox.create(webStorage('localStorage'), planId, null, webStorage('sessionStorage'));
	window.addEventListener('pagehide', outboxStore.release);
	var POLL_MS = 4000;
	var CF = window.RWConflict;
	// This page's id: who is on the sheet (presence) and which tab posts official timing (the writer lease).
	var clientId = RW.uuid();
	var typing = window.PresenceCore.tracker(function () { return Date.now(); });
	// A window's save: says which tab it is, so the server clears this tab's "editing" with it.
	function sheetPost(url, body) {
		body.client = clientId;
		typing.saved();
		return RW.postJSON(url, body);
	}
	/** A flag reading older than this many seconds is stale. */
	var FLAG_STALE_S = 60;

	var state = {
		plan: boot.plan,
		server: {},
		outbox: loadOutbox(),
		revision: boot.revision,
		// Who is on the sheet and who posts official laps, from each poll.
		presence: [],
		writer: null,
		// Outbox laps a merge refused, by lap id: held, not sent again, until someone answers.
		conflicts: {},
		telemetry: boot.telemetry || null,
		editingId: null,
		editSeen: null,
		flag: 'G',
		syncing: false,
		problem: null,
		offline: false,
		runs: boot.runs || [],
		// Notes typed on laps with no row yet, by lap number.
		planned: boot.plannedNotes || {},
		// Server clock minus this device's clock, so every screen's lap clock agrees.
		clockOffset: boot.nowMs ? boot.nowMs - Date.now() : 0,
		collapsedRuns: {},
		selectedRun: null
	};
	function serverNow() { return Date.now() + state.clockOffset; }

	// A save answers with the plan's new revision. If it is exactly one past
	// ours, only this save happened; anything more means another change
	// (telemetry filling a lap, someone's fuel plan) slipped in between, so
	// fetch everything instead of skipping past it.
	function adoptRevision(rev, forcePoll) {
		if (!forcePoll && rev === state.revision + 1) {
			state.revision = rev;
		} else if (rev > state.revision) {
			setTimeout(poll, 0);
		}
	}
	boot.laps.forEach(function (l) { state.server[l.id] = l; });

	// practice | qualifying | race (older run sheets have no mode: race).
	function mode() { return state.plan.mode || 'race'; }


	// By id in this page or a pop-out window it was moved to (public/js/sheet-windows.js).
	var $ = window.RWWindows ? window.RWWindows.byId : function (id) { return document.getElementById(id); };
	// Listeners every document needs: the page's and each pop-out's (public/js/sheet-windows.js).
	var eachDocument = window.RWWindows ? window.RWWindows.eachDocument : function (fn) { fn(document); };
	var form = $('lap-entry');
	var f = {
		driver: $('f-driver'), lap: $('f-lap'), pit: $('f-pit'), full: $('f-full'), incar: $('f-incar'), added: $('f-added'),
		plugged: $('f-plugged'), dash: $('f-dash'), notes: $('f-notes'), submit: $('f-submit'), fs: $('f-fs'),
		del: $('f-delete'), cancel: $('f-cancel'), error: $('f-error'),
		tireset: $('f-tireset'), corners: $('f-corners')
	};

	// ── Formatting, units and the garage's tires (public/js/sheet-kit.js) ───
	var K = window.RWSheetKit.create(boot, S);
	var TI = K.TI, setById = K.setById, driverNames = K.driverNames;
	var serialOf = K.serialOf, setLabel = K.setLabel, tiresTitle = K.tiresTitle, tireSelect = K.tireSelect;
	var pOut = K.pOut, pIn = K.pIn, tOut = K.tOut, tIn = K.tIn, numOrNull = K.numOrNull, toLitres = K.toLitres;
	var fmt = K.fmt, fmtClock = K.fmtClock, n1 = K.n1, fuel = K.fuel, jugs = K.jugs, delta = K.delta, band = K.band;
	var cell = K.cell, readoutCell = K.readoutCell, clockLen = K.clockLen;

	// ── Storage ─────────────────────────────────────────────────────────────

	function webStorage(name) {
		try { return window[name]; } catch (e) { return null; }
	}

	function loadOutbox() {
		return outboxStore.load();
	}

	// Laps another tab took over while this one was frozen drop out here (sheet-outbox.js).
	function saveOutbox() {
		state.outbox = outboxStore.write(state.outbox);
	}

	function merged() {
		var all = Object.assign({}, state.server, state.outbox);
		return Object.keys(all).map(function (k) { return all[k]; }).filter(function (l) { return !l.deleted; });
	}

	function find(id) {
		return state.outbox[id] || state.server[id] || null;
	}

	// ── Formatting ──────────────────────────────────────────────────────────

	/** A Used dash tooltip, with who wrote the reading first (bold in the table when typed). */
	function withDashSource(r, tip) {
		var who = r.dashSource === 'typed' ? 'Typed by hand' : (r.dashSource === 'telemetry' ? 'From the car\u2019s telemetry' : '');
		// Shown from the line the stint counts from; the dash itself counts from the fill.
		if (r.dashOffset && r.usedDash !== null && r.usedDash !== undefined) {
			var line = 'From the line after the fill: ' + fuel(r.dashOffset) + ' ' + U.fuel + ' were used before it ('
				+ fuel(window.RWFuelAnchor.sinceFill(r.usedDash, r.dashOffset)) + ' since the fill'
				+ (r.dashReading !== null && r.dashReading !== undefined ? ', ' + fuel(r.dashReading) + ' on the dash' : '') + ')';
			who = who ? who + '\n' + line : line;
		}
		return who && tip ? who + '\n' + tip : (who || tip);
	}

	// ── Columns of the lap table ────────────────────────────────────────────
	// [heading, value(row), class(row)]. Mirrors the spreadsheet's columns;
	// see docs/strategy-formulas.md for each formula. Jug events swap
	// "Secs to full" for "Jugs to full" and add "Jugs to end".
	// Fuel and laps to reserve are banded green / yellow / red (K.band) at the plan's thresholds.
	function th() { return (view.lastSummary && view.lastSummary.thresholds) || { fuelWarn: 20, fuelDanger: 10, lapsWarn: 10, lapsDanger: 5 }; }
	function fuelBand(litres) { return band(litres, th().fuelWarn, th().fuelDanger); }
	function lapsBand(laps) { return band(laps, th().lapsWarn, th().lapsDanger); }

	var SOURCE_MARK = { full: ' F', jugs: ' J', typed: '', reading: '', plugged: ' s', assumed: ' ?' };
	function stopSummary(r) {
		var st = r.stop_data;
		if (!r.isPit || !st) { return ''; }
		var bits = [];
		if (st.tires) { bits.push('tires'); }
		if (st.readings) { bits.push('readings'); }
		if (st.setup) { bits.push('setup'); }
		return bits.join(', ');
	}
	function stopTitle(r) {
		var st = r.stop_data;
		if (!r.isPit || !st) { return ''; }
		var lines = [];
		if (st.tires) { lines.push('Fitted: ' + setLabel(st.tire_set_id, st.tires) + ' (' + tiresTitle(Object.assign({}, r.tires, st.tires)) + ')'); }
		if (st.readings) {
			TI.positions.forEach(function (pos) {
				var x = st.readings[pos];
				if (x) { lines.push(pos + ': ' + pOut(x.kpa) + ' ' + U.pressure + ', ' + [tOut(x.in_c), tOut(x.mid_c), tOut(x.out_c)].join('/') + ' °' + U.temp); }
			});
		}
		if (st.setup) { lines.push('Setup: ' + st.setup.replace(/\n/g, '; ')); }
		return lines.join('\n');
	}
	// Cells that run on the green pace: before the first green lap they assume
	// the start pace (S.startPace), and look and say so.
	function paceClass(r) { return r.paceFrom ? 'calc est' : 'calc'; }
	function paceTip(r) { return r.paceFrom ? 'Estimated: no green lap yet, so this assumes ' + r.paceNote : ''; }
	// Laps to go runs on the average lap so far; on the pace laps there is none, and it too assumes the start pace.
	function avgLapClass(r) { return r.paceFrom && r.avgLapMs === null ? 'calc est' : 'calc'; }
	function avgLapTip(r) { return r.paceFrom && r.avgLapMs === null ? paceTip(r) : ''; }
	var COL = {
		lap: ['Lap', function (r) { return r.label; }, function () { return 'l lapno'; }],
		incl: ['Incl.', function () { return ''; }, function (r) { return 'incl' + (r.excluded ? ' is-excluded' : ''); }],
		driver: ['Driver', function (r) { return driverNames[r.driver_person_id] || ''; }, function () { return 'l'; }],
		flag: ['Flag', function (r) { return r.flag + (r.fuelSave ? '·FS' : ''); }, function (r) { return 'flag flag-' + r.flag + (Number(r.telemetry_flag) ? ' race-control' : ''); }],
		// Where the time came from: official timing (solid underline), telemetry (dotted), typed (none).
		lapTime: ['Lap time', function (r) { return fmt(r.lap_ms); }, function (r) {
			return (r.isBest ? 'best-lap' : '') + (r.lap_source === 'official' ? ' official' : r.lap_source === 'telemetry' || (!r.lap_source && r.telemetry_lap_id) ? ' tele' : '');
		}],
		// Blank on pit laps: an in-lap's gap to the best says nothing.
		deltaBest: ['Δ best', function (r) { return r.isPit ? '' : (r.isBest && r.deltaBestMs !== null ? 'best' : delta(r.deltaBestMs)); }, function (r) { return r.isBest ? 'calc best-lap' : 'calc'; }],
		// A predicted stop is the plan's, not a pit lap: "stop?", and its fuel marked as planned.
		sinceStop: ['Since stop', function (r) { return { pit: 'PIT', planned: 'stop?' }[S.stopKind(r)] || r.sinceStop; }],
		added: ['Added ' + U.fuel, function (r) {
			var kind = S.stopKind(r);
			return kind === 'planned' ? '~' + fuel(r.fuelAdded) : kind === 'pit' ? fuel(r.fuelAdded) + (SOURCE_MARK[r.fuelSource] || '') + (r.fuelOver > 1 ? ' !' : '') : '';
		},
			function (r) { return r.fuelOver > 1 ? 'calc over' : (r.fuelSource === 'assumed' ? 'calc assumed' : (r.fuelSource === 'jugs' ? 'calc jugs' : 'calc')); }],
		fuelLeft: ['Fuel left ' + U.fuel, function (r) { return fuel(r.fuelLeft) + (r.fuelUncertain ? '?' : ''); }, function () { return 'calc banded'; }, function (r) { return fuelBand(r.fuelLeft); },
			function (r) { return r.fuelUncertain ? 'Stop not ticked? Assuming no fuel added: tick the stop and enter the fill.' : ''; }],
		usedEst: ['Used est', function (r) { return fuel(r.usedEst); }, function () { return 'calc'; }],
		usedDash: ['Used dash', function (r) { return r.usedDash === null || r.usedDash === undefined ? '' : fuel(r.usedDash); },
			function (r) { return 'dash' + (r.dashSource === 'typed' ? ' dash-typed' : '') + (r.dashRestart || (r.dashDelta !== null && Math.abs(r.dashDelta) >= 1) ? ' dash-off' : '') + (!r.dashAnchor ? '' : r.dashAnchor.check ? (r.dashAfterFill ? '' : ' dash-check') : ' dash-anchored'); }, null,
			function (r) { return withDashSource(r, (function () {
				var rate = function (v) { return (v / U.litresPerUnit).toFixed(2); };
				// The burn figures: recent (since an earlier reading) and the stint's,
				// the same whether the reading was typed or came from telemetry.
				var rates = function () {
					if (!r.dashRecent) {
						return rate(r.dashRate) + ' ' + U.fuel + '/lap average over ' + r.dashLaps + ' laps since ' + (r.dashLapsFromLine ? 'the line after the fill' : 'the fill') + ' (stint: too few readings for recent)';
					}
					return rate(r.dashRecent.rate) + ' ' + U.fuel + '/lap since lap ' + r.dashRecent.fromLabel + ' (' + r.dashRecent.laps + ' laps) \u00b7 stint ' + rate(r.dashRate) + ' over ' + r.dashLaps + ' laps' + (r.dashRecent.noisy ? ' (' + (r.dashRecent.cautionLaps ? 'recent includes caution laps' : 'recent differs from stint by ' + (r.dashRecent.diffPct === null ? 'a lot' : r.dashRecent.diffPct + '%') + (r.dashRecent.wholeLitres ? ': whole-litre dash' : '')) + ')' : '');
				};
				var anchorTip = r.dashAnchor && !(r.dashAnchor.check && r.dashAfterFill) ? window.RWFuelAnchor.describe(r.dashAnchor, rate) : '';
				if (anchorTip) { return anchorTip + (r.dashRestart || r.dashAfterFill || !r.dashRate ? '' : '\n' + rates()); }
				if (r.dashRestart) {
					return 'Dash went down from ' + fuel(r.dashRestart.litres) + ' ' + U.fuel + ' (lap ' + r.dashRestart.label + '): stop not ticked? Assuming no fuel added: tick the stop and enter the fill.';
				}
				if (r.dashAfterFill) {
					return 'Read after the fill: the first lap of the new stint.';
				}
				return r.dashRate ? rates() : '';
			}())); }],
		lapsToRes: ['Laps to res.', function (r) { return n1(r.lapsToReserve); }, function () { return 'calc banded'; }, function (r) { return lapsBand(r.lapsToReserve); }],
		timeToRes: ['Time to res.', function (r) { return fmtClock(r.timeToReserveMs); }, paceClass, null, paceTip],
		jugsToFull: ['Jugs to full', function (r) { return jugs(r.jugsToFull); }, function () { return 'calc jugs'; }],
		secsToFull: ['Secs to full', function (r) { return n1(r.secsToFull); }, function () { return 'calc'; }],
		avgGreen: ['Avg green', function (r) { return fmt(r.avgGreenMs); }, function () { return 'calc'; }],
		elapsed: ['Elapsed', function (r) { return fmtClock(r.elapsedMs); }, function () { return 'calc'; }],
		timeLeft: ['Time left', function (r) { return fmtClock(r.timeLeftMs); }, function () { return 'calc'; }],
		lapsToGo: ['Laps to go', function (r) { return n1(r.lapsLeftAvg); }, avgLapClass, null, avgLapTip],
		maxLaps: ['Max laps', function (r) { return n1(r.lapsLeftGreen); }, paceClass, null, paceTip],
		stopsLeft: ['Stops left', function (r) { return r.tanksLeft === null ? '' : r.stopsLeft + ' (' + r.tanksLeft.toFixed(1) + ')'; }, paceClass, null, paceTip],
		jugsToEnd: ['Jugs to end', function (r) { return n1(r.jugsToEnd); }, avgLapClass, null, avgLapTip],
		stint: ['Stint', function (r) { return fmtClock(r.stintMs); }, function (r) { return 'stint-' + r.stintState; }],
		tires: ['Tires', function (r) { return setLabel(r.tireSetId, r.tires); }, function (r) { return 'calc tires' + (r.tireChange ? ' tire-change' : ''); }, null,
			function (r) { return r.tires && Object.keys(r.tires).length ? tiresTitle(r.tires) + ' · lap ' + r.lapsOnTires + ' on these' : ''; }],
		stop: ['Stop', function (r) { return stopSummary(r); }, function () { return 'calc stop-cell'; }, null, function (r) { return stopTitle(r); }],
		notes: ['Notes', function (r) { return r.notes || ''; }, function () { return 'notes'; }, null, function (r) { return r.notes || ''; }]
	};
	function buildCols(jugMode) {
		var names;
		if (mode() === 'qualifying') {
			names = ['lap', 'incl', 'driver', 'flag', 'lapTime', 'deltaBest', 'fuelLeft', 'lapsToRes', 'elapsed', 'timeLeft', 'tires', 'notes'];
		} else if (mode() === 'practice') {
			names = ['lap', 'incl', 'driver', 'flag', 'lapTime', 'deltaBest', 'sinceStop', 'added', 'fuelLeft', 'usedEst', 'usedDash', 'lapsToRes',
				'elapsed', 'timeLeft', 'stint', 'tires', 'stop', 'notes'];
		} else {
			names = ['lap', 'incl', 'driver', 'flag', 'lapTime', 'sinceStop', 'added', 'fuelLeft', 'usedEst', 'usedDash', 'lapsToRes', 'timeToRes',
				'jugsToFull', 'secsToFull', 'avgGreen', 'elapsed', 'timeLeft', 'lapsToGo', 'maxLaps', 'stopsLeft', 'jugsToEnd', 'stint', 'tires', 'notes'];
		}
		names = S.inFueling(names, jugMode ? 'jugs' : 'rig');
		var cols = names.map(function (n) { return COL[n]; });
		// Logger channels chosen on the Logger data page, before Notes.
		var lg = state.plan.logger;
		var extra = (state.plan.data_columns || []).filter(function () { return lg; }).map(function (name) {
			return [name, function (r) {
				var v;
				if (lg.live) {
					// Live: by the telemetry lap the row was filled from.
					v = r.telemetry_lap_id && lg.byTelemetry[r.telemetry_lap_id] ? lg.byTelemetry[r.telemetry_lap_id][name] : undefined;
				} else {
					v = !r.isPace && !r.predicted && lg.laps[String(r.raceLap)] ? lg.laps[String(r.raceLap)][name] : undefined;
				}
				return v === undefined || v === null ? '' : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2));
			}, function () { return 'calc logger'; }];
		});
		if (extra.length) { Array.prototype.splice.apply(cols, [cols.length - 1, 0].concat(extra)); }
		return cols;
	}


	// ── Rendering ───────────────────────────────────────────────────────────

	// What the last redraw drew. Every part of the page reads it here, each part file included (P.view).
	var view = {
		// The lap table's columns; rebuilt with the table, for the fueling mode.
		cols: buildCols(state.plan.fueling === 'jugs'),
		lastSummary: null,
		// The summary the read-out drew: the rows' figures with live fuel in place, when there is a reading.
		readoutSummary: null,
		// The read-out drew live fuel figures.
		readoutLive: false,
		// The run sheet as last drawn, for the stop estimate (the stops panel keeps its own lastRows).
		sheetRows: [],
		lastResult: null,
		// What the race cards worked out for the pinned line: { s, pi, dv, dp }.
		pinData: null,
		// The rows the lap clock draws from.
		clockRows: []
	};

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
		safely('telemetry', renderTelemetry);
		safely('lights', paintLights);
		safely('problems', renderProblems);
		safely('flags', renderFlags);
		safely('lap entry', labelSubmit);
		safely('retire item', paintRetireItem);
		var result = null;
		safely('sheet', function () {
			// Race mode fills in the rest of the race; the others show laps run only.
			result = mode() === 'race' ? S.forecast(state.plan, merged()) : S.compute(state.plan, merged());
			view.lastSummary = result.summary;
			// Once the session has ended (finished or retired) nothing more is coming: no forecast rows.
			state.session = raceOverNow(result.rows);
			state.raceOver = S.sessionEnded(state.session);
			result = S.sessionView(result, state.session);
			result.rows.forEach(function (r) { if (r.predicted) { r.notes = state.planned[r.seq] || null; } });
			view.sheetRows = result.rows;
			view.lastResult = result;
			// The forecast, for the Rivals panel (strategy-rivals.js).
			document.dispatchEvent(new CustomEvent('rw:forecast', { detail: { summary: result.summary, plan: state.plan } }));
		});
		if (!result) { return null; }
		safely('progress bar', function () { renderBar(result.summary, result.rows); });
		safely('read-out', function () { renderReadout(result.summary, liveFuelNow()); pinVisibility(); });
		safely('table', function () { renderTable(result.rows); });
		// The windows that draw from the hub (public/js/windows/*.js) redraw now.
		publishView(result);
		safely('summary', checkSummary);
		safely('tires', function () { renderTires(result.summary); });
		safely('runs', function () { renderRunPanel(result.rows); });
		safely('tire pressures', function () { renderPressures(result.rows); });
		safely('fuel plan', function () { renderFuelPlan(result.summary); });
		safely('lap clock', function () { renderLapClock(result.rows); });
		// The Strategy panel (strategy-panel.js) reads the sheet from here: laps() is only called while it is open.
		safely('strategy panel', function () {
			window.RWSheet = { plan: state.plan, laps: merged, drivers: boot.drivers, tireSets: (boot.tires && boot.tires.sets) || [], paceHistory: boot.paceHistory || null };
			document.dispatchEvent(new CustomEvent('rw:sheet'));
		});
		safely('presence', paintPresence);
		return result;
	}

	// "Cody editing" at the top of each window someone else is typing in (from the poll's presence).
	function paintPresence() {
		window.RWWindows.list().forEach(function (w) {
			var root = window.RWWindows.rootOf(w.id);
			if (!root) { return; }
			var names = window.PresenceCore.editingIn(state.presence, w.id);
			var badge = root.querySelector(':scope > .rw-presence-badge');
			if (!names.length) { if (badge) { badge.remove(); } return; }
			if (!badge) {
				badge = root.ownerDocument.createElement('div');
				badge.className = 'rw-presence-badge';
				badge.setAttribute('role', 'status');
				root.insertBefore(badge, root.firstChild && root.firstChild.tagName === 'SUMMARY' ? root.firstChild.nextSibling : root.firstChild);
			}
			badge.textContent = names.join(', ') + ' editing';
		});
	}

	// This tab's typing, for the poll: the window (and lap) of the focused field, until a minute without a keystroke.
	eachDocument(function (doc) {
		doc.addEventListener('focusin', function (e) {
			var w = e.target.closest ? e.target.closest('[data-window]') : null;
			var lap = e.target.closest ? e.target.closest('[data-lap-id]') : null;
			if (w) { typing.focus(w.getAttribute('data-window'), lap ? lap.getAttribute('data-lap-id') : null); } else { typing.blur(); }
		});
		doc.addEventListener('focusout', function () { typing.blur(); });
		doc.addEventListener('input', function () { typing.typed(); });
	});

	// ── The hub: what the windows read (public/js/sheet-hub.js) ─────────────
	// "sheet": the view after each redraw, for this page's windows (and its
	// pop-outs, which run in this page's script). "conn": the connection to
	// RaceWorks. Every tab polls for itself, as the long page always has.
	var hub = window.RWHub.forSheet(planId);

	// Focus inside node, in whichever document it is now (a popped-out window is in its own).
	function focusIn(node) {
		var d = node && node.ownerDocument;
		return !!d && !!d.activeElement && node.contains(d.activeElement);
	}
	/**
	 * Whether a redraw of node must wait: a dropdown in it has the focus (its open list closes when it is rebuilt). A field
	 * with the focus does not hold a redraw back: holdFields() keeps it, and any typing not yet committed, through it.
	 */
	function redrawBlocked(node) {
		if (!window.RWScrollKeep) { return focusIn(node); }
		var d = node && node.ownerDocument;
		var a = d && d.activeElement;
		return !!a && node.contains(a) && a.tagName === 'SELECT';
	}
	function holdFields(node) { if (window.RWScrollKeep) { window.RWScrollKeep.hold(node); } }
	function publishView(result) {
		var stats = null;
		safely('stats', function () { stats = S.stats(state.plan, merged()); });
		hub.publish('sheet', {
			boot: boot, kit: K, plan: state.plan, mode: mode(), rows: result.rows, summary: result.summary, stats: stats,
			readout: view.readoutSummary, runs: state.runs, telemetry: state.telemetry, official: state.official, presence: state.presence,
			session: state.session, raceOver: state.raceOver, clockOffset: state.clockOffset, chips: state.chips || [], safely: safely
		});
	}

	/** What only one fueling mode has (a menu entry, a sentence of a legend) shows with that mode: data-fuel="jugs" or "rig". */
	function applyFuelMode() {
		var mode = state.plan.fueling === 'jugs' ? 'jugs' : 'rig';
		eachDocument(function (doc) {
			Array.prototype.forEach.call(doc.querySelectorAll('[data-fuel]'), function (el) { el.hidden = el.getAttribute('data-fuel') !== mode; });
		});
	}

	// ── The page context: what each part of the sheet is built with ────────
	// A part is a file (public/js/sheet-*.js, public/js/windows/*.js) that defines RWSheetParts.<name> = function (P).
	// It is created here, in page order, with P: the page's constants, its store (state) and view, and its core
	// functions. What it returns is added to P, for the parts after it and for this file.
	var P = {
		S: S, RWTime: RWTime, IE: IE, RW: RW, RWSave: RWSave, boot: boot, planId: planId, U: U, CF: CF,
		clientId: clientId, typing: typing, sheetPost: sheetPost, FLAG_STALE_S: FLAG_STALE_S,
		K: K, TI: TI, setById: setById, driverNames: driverNames,
		serialOf: serialOf, setLabel: setLabel, tiresTitle: tiresTitle, tireSelect: tireSelect,
		pOut: pOut, pIn: pIn, tOut: tOut, tIn: tIn, numOrNull: numOrNull, toLitres: toLitres,
		fmt: fmt, fmtClock: fmtClock, n1: n1, fuel: fuel, jugs: jugs, delta: delta, band: band,
		cell: cell, readoutCell: readoutCell, clockLen: clockLen,
		$: $, eachDocument: eachDocument, form: form, f: f,
		state: state, view: view, hub: hub, outboxStore: outboxStore,
		serverNow: serverNow, mode: mode, adoptRevision: adoptRevision, merged: merged, find: find, saveOutbox: saveOutbox,
		safely: safely, render: render, redrawSoon: redrawSoon, publishView: publishView,
		focusIn: focusIn, redrawBlocked: redrawBlocked, holdFields: holdFields
	};

	function renderTable(rows) {
		applyFuelMode();
		view.cols = buildCols(state.plan.fueling === 'jugs');
		var head = $('sheet-head');
		var sig = view.cols.map(function (c) { return c[0]; }).join('|');
		if (head.childElementCount !== view.cols.length || head.dataset.sig !== sig) {
			head.dataset.sig = sig;
			head.textContent = '';
			view.cols.forEach(function (c) {
				var th = cell('th', c[0], c === COL.notes ? 'l' : '');
				if (colKey(c)) { th.dataset.col = colKey(c); }
				head.appendChild(th);
			});
		}
		if (window.RWLayout) {
			RWLayout.setColumns(view.cols.filter(colKey).map(function (c) { return [colKey(c), c[0].replace(/ (L|gal|lb|kg)$/, '')]; }));
		}
		var body = $('sheet-body');
		var frag = document.createDocumentFragment();
		var editable = !!boot.canEdit;
		// Building the new row moves the editor's element, which drops its focus: note it first.
		var caret = inlineCaret();
		var lastReal = null;
		// An open inline editor follows its lap through the redraw; a lap that is gone takes it with it.
		var arrived = inline.open && inline.open.el && editable && IE.reanchor(rows, inline.open) < 0
			? IE.arrivedNote(rows, inline.open, inline.open.el.value) : null;
		if (arrived && find(arrived.id)) {
			// The lap in progress completed while its note was being typed: the
			// editor moves onto the new row with the text and the caret, and
			// typing carries on; leaving it merges the typing into the row's notes on the server.
			var moving = inline.open;
			moving.id = arrived.id;
			moving.seen = IE.seenOf(find(arrived.id));
			moving.opening = arrived.opening;
			moving.moved = arrived.moved;
			moving.el.value = arrived.value;
			// The cap is on the typing only: the row's notes in front don't use it up.
			moving.el.maxLength = arrived.offset + IE.NOTE_TYPED_MAX;
			paintNoteCount(moving);
			if (caret) { caret = { start: caret.start + arrived.offset, end: caret.end + arrived.offset }; }
		} else if (inline.open && IE.reanchor(rows, inline.open) < 0) {
			// A forecast lap whose row just arrived: what was typed goes to that lap's notes, not away.
			var gone = inline.open;
			var ahead = /^forecast-(\d+)$/.exec(gone.id);
			var typed = ahead && gone.key === 'notes' && gone.el && editable && gone.el.value.trim() !== String(gone.opening || '').trim() ? gone.el.value : null;
			dropInline();
			if (typed !== null) { setTimeout(function () { savePlannedNote(Number(ahead[1]), typed, null, gone.id); }, 0); }
		}
		var colKeyList = view.cols.map(colKey);
		var runsByNo = {};
		if (mode() === 'practice' && view.lastSummary && view.lastSummary.runs) {
			view.lastSummary.runs.forEach(function (run) { runsByNo[run.no] = run; });
		}
		var shownRun = null;
		rows.forEach(function (r) {
			if (runsByNo[r.runNo] && r.runNo !== shownRun) {
				shownRun = r.runNo;
				frag.appendChild(runHeadRow(runsByNo[r.runNo]));
			}
			var tr = document.createElement('tr');
			var classes = [];
			if (r.runNo && state.collapsedRuns[runKey(runsByNo[r.runNo])]) { classes.push('run-collapsed'); }
			if (r.excluded) { classes.push('excluded'); }
			var stopClass = { pit: 'pit', planned: 'planned-stop' }[S.stopKind(r)];
			if (stopClass) { classes.push(stopClass); }
			var band = S.flagBand(r.flag);
			if (band) { classes.push('lap-' + band); }
			if (r.predicted) { classes.push('predicted'); }
			if (state.outbox[r.id]) { classes.push(state.conflicts[r.id] ? 'conflicted' : 'pending'); }
			tr.className = classes.join(' ');
			tr.dataset.lapId = r.id;
			view.cols.forEach(function (c, ci) {
				var key = colKeyList[ci];
				var td = cell('td', c[1](r), c[2] ? c[2](r) : '');
				if (key) { td.dataset.col = key; }
				var tip = c[4] ? c[4](r) : '';
				if (tip) { td.title = tip; }
				var b = c[3] ? c[3](r) : null;
				if (b) {
					// Data-driven colour, so it can't live in rw.css.
					td.style.background = b.bg;
					td.style.color = b.fg;
				}
				if (c === COL.incl && !r.predicted) {
					// Include tick: the one thing that changes straight from the table.
					var box = document.createElement('input');
					box.type = 'checkbox';
					box.checked = !r.excluded;
					box.disabled = !editable;
					box.title = 'Include in best and average lap times';
					box.addEventListener('click', function (e) { e.stopPropagation(); });
					box.addEventListener('change', function () { saveCell(r.id, 'incl', box.checked); });
					td.appendChild(box);
				}
				if (boot.canEdit && key && IE.kindOf(key, r)) { td.className += ' edit-cell'; }
				if (inline.flash && inline.flash.id === r.id && inline.flash.key === key) { td.className += ' ie-flash'; }
				if (inline.open && inline.open.id === r.id && inline.open.key === key && editable) { mountInline(td, r); }
				if (key === 'lap' && boot.canEdit && !r.predicted) { td.dataset.hint = 'Edit the whole lap'; }
				tr.appendChild(td);
			});
			if (!r.predicted) { lastReal = tr; }
			frag.appendChild(tr);
		});
		// Redrawing empties the table for a moment, which would snap the list
		// (or, on a phone, the page) back to the top: keep where the reader is.
		var wrap = body.closest('.sheet-wrap');
		var keepTop = wrap ? wrap.scrollTop : 0;
		var keepY = window.pageYOffset;
		var shownReal = body.querySelectorAll('tr:not(.predicted):not(.run-head)');
		var following = isOnScreen(shownReal.length ? shownReal[shownReal.length - 1] : null, wrap);
		inline.rendering = true;
		body.textContent = '';
		body.appendChild(frag);
		inline.rendering = false;
		placeDashHint(body);
		inline.flash = null;
		if (wrap) { wrap.scrollTop = keepTop; }
		if (window.pageYOffset !== keepY) { window.scrollTo(window.pageXOffset, keepY); }
		// New laps go at the bottom of the real laps; keep that point in view
		// when a lap is added and the reader was watching the latest lap, so
		// someone scrolled back through the stint stays where they are.
		var realCount = rows.filter(function (r) { return !r.predicted; }).length;
		if (realCount !== state.shownRealCount) {
			var first = state.shownRealCount === undefined;
			state.shownRealCount = realCount;
			if (wrap && (following || first)) {
				if (lastReal) {
					var rowBox = lastReal.getBoundingClientRect();
					var wrapBox = wrap.getBoundingClientRect();
					wrap.scrollTop += rowBox.top - wrapBox.top - wrap.clientHeight * 0.6;
				} else {
					wrap.scrollTop = 0;
				}
			}
		}
		restoreInline(caret);
		rows = rows.filter(function (r) { return !r.predicted; });
		if ($('sheet-count')) { $('sheet-count').textContent = rows.length ? rows.length + ' rows.' : 'No laps yet.'; }
	}


	// ── Official time to go (Race Monitor, via field-timing.js) ────────────
	// Shown beside the sheet's own time left while Race Monitor has a live
	// session. They should agree: more than a minute apart usually means the
	// sheet's green time or session length is off (or a red flag stopped the
	// official clock), so the box turns amber and says by how much.
	state.official = { live: false };
	function officialParts(s) {
		var o = state.official;
		var ms = o.live ? RWTime.hms(o.timeToGo) : null;
		if (ms === null) { return null; }
		var diff = s && s.timeLeftMs !== null && s.timeLeftMs !== undefined ? s.timeLeftMs - ms : null;
		var off = diff !== null && Math.abs(diff) > 60000;
		return {
			text: fmtClock(ms),
			cls: 'official-clock' + (o.stale ? ' stale' : '') + (off ? ' warn' : ''),
			title: (o.sourceName || 'Race Monitor') + '\'s time to go' + (o.session ? ' (' + o.session + ')' : '') + (o.stale ? '\nNot updated lately.' : '')
				+ (off ? '\nThe sheet\'s time left is ' + fmtClock(Math.abs(diff)) + (diff > 0 ? ' more' : ' less') + '.\nCheck the green time and session length in Settings.' : '')
		};
	}
	function officialCell(box, s, extra) {
		var x = officialParts(s);
		if (!x) { return; }
		readoutCell(box, 'Official time to go', x.text, x.cls + (extra ? ' ' + extra : ''));
		var div = box.lastChild;
		div.id = 'ro-official';
		div.title = x.title;
	}
	document.addEventListener('rw:timing', function (e) {
		var was = state.official.live && RWTime.hms(state.official.timeToGo) !== null;
		state.official = e.detail || { live: false };
		noteOfficialEnd(state.official);
		safely('stop time', tickStopTime);
		var o = state.official;
		var liveBand = mode() === 'race' && o.live && !o.stale ? S.liveFlagBand(o.flag) : null;
		if (view.lastSummary && liveBand !== (state.barLiveBand || null)) {
			safely('progress bar', function () { renderBar(view.lastSummary, view.sheetRows); });
		}
		var now = state.official.live && RWTime.hms(state.official.timeToGo) !== null;
		if (mode() === 'race') {
			// The Race panel's clock is in place whichever source it shows: just repaint it.
			if (view.lastSummary) { safely('race clock', function () { paintRaceClock(view.readoutSummary || view.lastSummary); paintPinned(); }); }
			return;
		}
		var div = $('ro-official');
		if (was !== now || (now && !div)) {
			// The box comes or goes: draw the read-out again.
			if (view.lastSummary) { safely('read-out', function () { renderReadout(view.lastSummary, liveFuelNow()); }); }
			return;
		}
		if (!now || !div) { return; }
		// Same box, new time: just change its text (this comes twice a second).
		var x = officialParts(view.lastSummary);
		div.querySelector('.val').textContent = x.text;
		var big = div.classList.contains('big');
		div.className = x.cls + (big ? ' big' : '');
		div.title = x.title;
	});

	function tiresReadout(box, s) {
		if (s.tires && Object.keys(s.tires).length) {
			readoutCell(box, 'Tires · laps on them', setLabel(s.tireSetId, s.tires) + ' · ' + s.lapsOnTires, 'tires-cell');
		}
	}

	// ── Time until the next stop ──────────────────────────────────────────
	// The estimate itself is RWStrategy.stopTime (laps of the stop window at
	// the expected lap time for the flag). The box is redrawn with every read-out
	// and its text changes every second between laps.
	// Clock times are the track's ("14:55 CST"); the browser's zone when the track has none.
	function clockOfDay(ms) { return S.clockText(ms, boot.zone, serverNow()).text; }
	function stopEstimate(s) {
		if (!s || mode() !== 'race' || state.raceOver || !s.windows || !s.windows.length) { return null; }
		var o = state.official || { live: false };
		var official = o.live ? RWTime.hms(o.timeToGo) : null;
		var p = S.normalisePlan(state.plan);
		var driverCaution = Object.keys(p.driverRates).some(function (k) { return pnum(p.driverRates[k].caution_l) !== null; });
		var now = serverNow();
		return S.stopTime({
			rows: view.sheetRows, windows: s.windows, lap: s.lap, fuelLeft: s.fuelLeft, reserve: p.reserve, burnRate: s.burnRate,
			paceMs: s.paceMs, timeLeftMs: official !== null ? official : s.timeLeftMs,
			nowMs: now, lastCrossingMs: lastCrossingMs(view.sheetRows),
			liveFlag: o.live ? { live: true, stale: !!o.stale, flag: o.flag } : null,
			cautionRateKnown: p.cautionExplicit !== null || driverCaution, cautionRateL: p.cautionExplicit,
			lapFactor: p.cautionLapFactor, fuelFactor: p.cautionFuelFactor, cautionLaps: p.cautionLaps
		});
	}
	function stopTimeParts(est) {
		if (!est || est.status === 'none') { return null; }
		// A countdown shows whole seconds left, never rounded up.
		var count = function (ms) { return S.fmtMs(Math.floor(ms / 1000) * 1000, false, 0); };
		var tag = est.caution ? ' (under caution)' : '';
		var parts = {
			cls: est.caution ? 'warn' : '', closes: '', label: 'Pit by time' + tag,
			title: 'Expecting ' + fmt(est.lapMs) + ' laps' + (est.caution ? ' under caution' : ' at green pace') + ', pit by lap ' + est.latestLap
				+ (est.earliestLap !== est.latestLap ? ' (window from lap ' + est.earliestLap + ')' : '')
				+ (est.caution ? '\nAssumes ' + est.cautionLeft + ' more caution lap' + (est.cautionLeft === 1 ? '' : 's') + ', then green.' : '')
		};
		if (est.status === 'finish') {
			return Object.assign(parts, { text: 'No stop needed', sub: 'fuel lasts to the flag', cls: 'good' });
		}
		if (est.status === 'now') {
			return Object.assign(parts, { text: 'Stop now', sub: 'last lap to pit', cls: 'bad' });
		}
		// The window's two ends come from the same lap clock as the by time.
		var wc = S.windowClock(est, boot.zone, serverNow());
		parts.text = '~' + wc.text;
		parts.closes = wc.countdown.kind + ' in ' + count(wc.countdown.ms);
		parts.title += '. The window runs from ' + (wc.open ? 'now' : wc.from) + ' to ' + wc.to + ' ' + wc.zone + (est.caution ? ' if the caution lasts as assumed' : '');
		if (est.status !== 'wait') { parts.cls = est.caution ? 'warn' : 'good'; }
		return parts;
	}
	// The Stops panel's clock line changes every second between laps.
	function tickStopTime() {
		var div = $('ro-stop');
		var s = view.readoutSummary || view.lastSummary;
		if (!div || !s) { return; }
		var x = stopTimeParts(stopEstimate(s));
		if (!x) { return; }
		div.className = 'stop-time ' + x.cls;
		div.title = x.title;
		div.textContent = x.text;
		var closes = $('ro-stop-closes');
		if (closes) { closes.textContent = x.closes; }
		var note = $('ro-stops-note');
		if (note) { note.textContent = stopsNote(stopEstimate(s), s); }
	}
	function stopsNote(est, s) { return est && est.caution ? 'under caution' : (s && s.paceEstimated ? 'next window, estimated' : 'next window'); }
	// The stop plan rests on an assumed pace until the first green lap: say which.
	function paceEstTip(s) { return s.paceEstimated ? 'Estimated: no green lap yet, so this assumes ' + s.paceNote : ''; }

	// ── Stint and driver time ─────────────────────────────────────────────
	// Two different clocks: the stint restarts at every stop (and on a driver
	// change), the driver time only when another driver gets in.
	function stintCell(box, s, cls) {
		readoutCell(box, 'Fuel stint', fmtClock(s.stintMs), cls);
		box.lastChild.title = 'Time since the last pit stop or driver change.\nRestarts at every stop, even when the same driver stays in.\nDriver time counts from when the driver got in.';
	}
	// Under a caution the lap estimate (at green pace) comes too early in the race but too late on the clock: say so.
	function underCaution() {
		var flag = liveFlagLetter();
		if (flag === null) {
			var real = view.sheetRows.filter(function (r) { return !r.predicted; });
			flag = real.length ? real[real.length - 1].flag : null;
		}
		return flag === 'Y' || flag === 'R' || flag === 'YG';
	}
	/** "set driver": takes the Lap list to the pit row nobody has named a driver on. */
	function setDriverLink(label) {
		var a = document.createElement('a');
		a.href = '#';
		a.className = 'set-fill';
		a.textContent = 'set driver';
		a.title = 'Name who got in on the pit row (lap ' + label + ')';
		a.addEventListener('click', function (e) {
			e.preventDefault();
			var rows = $('sheet-body') ? $('sheet-body').querySelectorAll('tr[data-lap-id]') : [];
			for (var i = 0; i < rows.length; i++) {
				var first = rows[i].querySelector('td');
				if (first && first.textContent.trim() === String(label)) {
					var td = rows[i].querySelector('td[data-col="driver"]');
					if (td) { td.scrollIntoView({ block: 'center' }); td.click(); }
					return;
				}
			}
		});
		return a;
	}
	function driveParts(s) {
		var d = s.drive;
		if (!d || !d.laps) { return null; }
		if (d.changeAtPit) {
			// Each row is the car at the line, so a pit row holds the driver who got in: until the crew names them, whose time it is isn't known.
			// name/time/max feed the header's Driver panel and pinned line, as in the normal case below;
			// stayed is the worst case, the driver before having stayed in, and the colour is by it.
			var stayed = d.stayedDriverId ? driverNames[d.stayedDriverId] || 'Driver' : null;
			var worst = stayed ? 'if ' + stayed + ' stayed in: ' + RWTime.hm(d.stayedMs) + (d.maxMs ? ' / ' + RWTime.hm(d.maxMs) : '') : '';
			return {
				text: 'driver change?',
				name: 'Driver?', time: 'change?', max: '', stayed: worst,
				cls: { over: 'bad' }[d.stayedState] || 'warn', sub: 'pit L' + d.changeAtPit + (stayed ? ' · ' + stayed + ' stayed? ' + hoursMinutes(d.stayedMs) : ''), note: 'set driver', noteRow: d.changeAtPit,
				title: 'Lap ' + d.changeAtPit + ' is a pit stop with no driver.\nEnter the driver getting in on its pit row: the drive time picks up from that stop.'
					+ (stayed ? '\nUntil then the time shown is ' + stayed + '’s, if they stayed in.' : '')
			};
		}
		var name = d.driverId ? (driverNames[d.driverId] || 'Driver') : 'Driver?';
		var notes = [];
		if (d.unknown) {
			notes.push(d.blankLaps ? 'no driver on the last ' + d.blankLaps + ' lap' + (d.blankLaps === 1 ? '' : 's') + ': counted as ' + name : 'no driver entered');
		}
		if (d.estimatedLaps) {
			notes.push(d.estimatedLaps + ' lap' + (d.estimatedLaps === 1 ? '' : 's') + ' with no time counted at the average lap');
		}
		var parts = {
			text: name + ' ' + (d.estimatedLaps ? '~' : '') + fmtClock(d.ms) + (d.maxMs ? ' / ' + RWTime.hm(d.maxMs) : ''),
			cls: { near: 'warn', over: 'bad' }[d.state] || '',
			name: name,
			time: (d.estimatedLaps ? '~' : '') + fmtClock(d.ms),
			max: d.maxMs ? RWTime.hm(d.maxMs) : '',
			sub: '',
			note: notes.join('; '),
			title: 'Time since ' + name + ' got in (from lap ' + d.firstLabel + ').\nFuel stops with the same driver don’t restart it.\nPace laps and time in the pits count.'
		};
		if (!d.maxMs) { return parts; }
		if (d.state === 'over') {
			parts.sub = 'over max: change now';
		} else if (d.afterFlag) {
			parts.sub = 'max not reached before the flag';
		} else if (d.changeNow) {
			parts.sub = 'change this lap';
		} else {
			// The deadline is by the clock (last crossing + time left to max), whatever the pace; the lap is an estimate.
			var crossing = lastCrossingMs(view.sheetRows) || serverNow();
			var lap = d.changeLap !== null ? ' (~lap ' + d.changeLap + (underCaution() ? ' if green' : '') + ')' : '';
			parts.sub = 'change by ~' + clockOfDay(crossing + d.leftMs) + lap;
			parts.title += '\nMax is reached at about ' + clockOfDay(crossing + d.leftMs) + ' by the clock.'
				+ (d.changeLap !== null ? '\nLap ' + d.changeLap + ' is the last lap inside it, at the average green lap and with the forecast’s fuel stops.\nUnder a caution the laps are slower, so it comes after the clock time.' : '');
		}
		return parts;
	}
	function driveCell(box, s) {
		var x = driveParts(s);
		if (!x) { return; }
		readoutCell(box, 'Driver time (in car)', x.text, 'drive-time ' + x.cls);
		var div = box.lastChild;
		div.title = x.title;
		div.insertBefore(cell('span', x.sub, 'sub'), div.lastChild);
		div.insertBefore(cell('span', x.note, 'sub opens'), div.lastChild);
	}
	// The stop the driver can't reach inside max: "driver over max before stop 2".
	// w is a forecast window: w.stop matches the drive check (1 = next stop), w.no is the race's stop number shown.
	function driveStopNote(s, w) {
		return s.drive && s.drive.overBeforeStop === w.stop ? 'driver over max before stop ' + w.no : '';
	}

	// The car's live fuel between lap crossings, or null to show the rows' figures.
	function liveFuelNow() {
		var t = state.telemetry;
		return view.lastResult && t && t.live_fuel ? S.liveFuel(state.plan, view.lastResult, t.live_fuel, serverNow()) : null;
	}

	var LIVE_LABELS = /^(Fuel left|Laps to reserve|Laps of fuel|Pit by lap|Next stop window|Stops left)/;

	// The readout with the live fuel figures in place of the rows', each marked "live".
	function renderReadout(rowSummary, live) {
		var box = $('readout');
		var s = live ? Object.assign({}, rowSummary, {
			fuelLeft: live.fuelLeft, lapsToReserve: live.lapsToReserve, pitByLap: live.pitByLap,
			windows: live.windows, stopsLeft: live.stopsLeft
		}) : rowSummary;
		view.readoutSummary = s;
		view.readoutLive = !!live;
		readoutCells(box, s);
		var note = $('live-fuel-note');
		if (note) {
			note.hidden = !(live && live.refuelSeen);
			if (live && live.refuelSeen) {
				var at = new Date(RWTime.utcMs(live.refuelUtc));
				note.textContent = 'Refuel seen ' + at.toLocaleTimeString([], { hour12: false }) + ', waiting for the lap';
			}
		}
		if (!live || mode() === 'race') { return; }
		Array.prototype.forEach.call(box.children, function (div) {
			var lbl = div.querySelector('.lbl');
			if (lbl && LIVE_LABELS.test(lbl.textContent)) {
				lbl.appendChild(cell('span', 'live', 'live-tag'));
			}
		});
	}

	function readoutCells(box, s) {
		box.textContent = '';
		var p = s.plan;
		if (mode() === 'qualifying') {
			// Best lap first and biggest; then the two things that end a run: fuel and the clock.
			readoutCell(box, 'Best lap', fmt(s.bestMs), 'hero');
			readoutCell(box, 'Time left', fmtClock(Math.max(s.timeLeftMs, 0)), 'big');
			officialCell(box, s, 'big');
			readoutCell(box, 'Fuel left ' + U.fuel, fuel(s.fuelLeft), 'banded big', fuelBand(s.fuelLeft));
			readoutCell(box, 'Laps of fuel', n1(s.lapsToReserve), 'banded big', lapsBand(s.lapsToReserve));
			readoutCell(box, 'Last lap', fmt(s.lastMs));
			var lastRow = s.lastMs !== null && s.bestMs !== null ? s.lastMs - s.bestMs : null;
			readoutCell(box, 'Last vs best', lastRow === null ? '' : (lastRow === 0 ? 'best' : delta(lastRow)), lastRow === 0 ? 'good' : '');
			readoutCell(box, 'Laps', s.lap);
			tiresReadout(box, s);
			return;
		}
		if (mode() === 'practice') {
			readoutCell(box, 'Laps', s.lap);
			readoutCell(box, 'Time left', fmtClock(Math.max(s.timeLeftMs, 0)));
			officialCell(box, s);
			readoutCell(box, 'Last lap', fmt(s.lastMs));
			readoutCell(box, 'Best lap', fmt(s.bestMs));
			readoutCell(box, 'Avg green', fmt(s.avgGreenMs));
			readoutCell(box, 'Fuel left ' + U.fuel, fuel(s.fuelLeft), 'banded', fuelBand(s.fuelLeft));
			readoutCell(box, 'Laps to reserve', n1(s.lapsToReserve), 'banded', lapsBand(s.lapsToReserve));
			stintCell(box, s, '');
			if (s.measuredRate !== null) { readoutCell(box, 'Measured ' + U.fuel + '/lap', (s.measuredRate / U.litresPerUnit).toFixed(2)); }
			if (s.dashRate !== null) { readoutCell(box, 'Dash ' + U.fuel + '/lap', (s.dashRate / U.litresPerUnit).toFixed(2)); }
			tiresReadout(box, s);
			return;
		}
		racePanels(box, s);
	}

	// ── Race mode: the five panels ─────────────────────────────────────────
	// Race (the clock), Stops (when to pit), Fuel, Driver (drive time, when the
	// engine reports it) and Pace. Each is a small block: a label, a headline
	// and a few figures.
	function panel(cls, label, note) {
		var pn = document.createElement('div');
		pn.className = 'pn ' + cls;
		var l = cell('div', label, 'lbl');
		if (note !== undefined) { l.appendChild(cell('i', note)); }
		pn.appendChild(l);
		return pn;
	}
	function bigLine(pn, text, small, cls) {
		var d = cell('div', text, 'big' + (cls ? ' ' + cls : ''));
		if (small) { d.appendChild(cell('small', small)); }
		pn.appendChild(d);
		return d;
	}
	/** A span of plain text and key words: seg('lap ', ['117', 'k']) — a pair is [text, class]. */
	function seg() {
		var sp = document.createElement('span');
		Array.prototype.forEach.call(arguments, function (a) {
			if (typeof a === 'string') { sp.appendChild(document.createTextNode(a)); } else if (a.nodeType) { sp.appendChild(a); } else { sp.appendChild(cell('span', a[0], a[1] || 'k')); }
		});
		return sp;
	}
	/**
	 * A figure in a header box's lines, the one style for all of them: the
	 * label in normal weight (.k), the value bold (.v). valueFirst gives
	 * "1.2 laps left" rather than "best 2:27.095"; vcls colours the value,
	 * kcls styles the label (a driver's name is .who).
	 */
	function kv(label, value, valueFirst, vcls, kcls) {
		var sp = document.createElement('span');
		sp.className = 'kv';
		var v = cell('span', value, 'v' + (vcls ? ' ' + vcls : ''));
		var k = label ? cell('span', label, 'k' + (kcls ? ' ' + kcls : '')) : null;
		if (k && !valueFirst) { sp.appendChild(k); sp.appendChild(document.createTextNode(' ')); }
		sp.appendChild(v);
		if (k && valueFirst) { sp.appendChild(document.createTextNode(' ')); sp.appendChild(k); }
		return sp;
	}
	/** Lines of figures, a dot between those on one line. */
	function subLines(pn, lines) {
		var d = document.createElement('div');
		d.className = 'subs';
		lines.forEach(function (line) {
			var ln = document.createElement('div');
			ln.className = 'ln';
			line.forEach(function (sp) { ln.appendChild(sp); });
			d.appendChild(ln);
		});
		pn.appendChild(d);
		return d;
	}
	// ── Links from the cards to the windows and settings behind each figure (window-goto.js) ──
	// A target is { window, ... }; a settings link is the plan form's field (boot.links.plan). Absent helpers or rights: no link.
	var CL = window.CardLinks;
	function toWindow(el, target, tip) {
		if (!el || !window.RWGoto) { return el; }
		window.RWGoto.attach(hub);
		return window.RWGoto.cardLink(el, target, tip);
	}
	function toPlanField(el, field, tip) {
		var base = boot.links && boot.links.plan;
		if (!el || !base || !window.RWGoto) { return el; }
		return window.RWGoto.cardPage(el, base + '#f_' + field, tip);
	}
	/** The id of the last lap run, and of the best one, for linking a figure to its row in the Lap list. */
	function lapRowIds() {
		var done = (view.sheetRows || []).filter(function (r) { return !r.predicted && !r.isPace && num0(r.lap_ms); });
		var best = done.filter(function (r) { return r.isBest; });
		return { last: done.length ? done[done.length - 1].id : null, best: best.length ? best[best.length - 1].id : null };
	}
	function num0(x) { return x !== null && x !== undefined && x !== '' && Number(x) > 0; }
	function liveTag(pn) { if (view.readoutLive) { pn.querySelector('.lbl').appendChild(cell('span', 'live', 'live-tag')); } }

	// The Race panel's clock: Race Monitor's official time to go, or our own
	// clock only while live timing is off.
	function raceClockParts(s) {
		var x = officialParts(s);
		var own = s ? fmtClock(Math.max(s.timeLeftMs, 0)) : '';
		if (!x) { return { text: own, note: 'our clock', cls: '', title: '' }; }
		var o = state.official;
		return {
			text: x.text,
			note: 'official · ' + (!o.stale && S.isCautionFlagText(o.flag) ? 'under caution' : (o.sourceName || 'Race Monitor')) + (o.stale ? ' (no update)' : ''),
			cls: x.cls.replace('official-clock', '').trim(),
			title: x.title + '\nOur own clock: ' + own
		};
	}
	function paintRaceClock(s) {
		var big = $('ro-race-big');
		if (!big || !s) { return; }
		var x = raceClockParts(s);
		big.firstChild.nodeValue = x.text;
		big.className = 'big ' + x.cls;
		$('ro-race-note').textContent = x.note;
		big.parentNode.title = x.title;
	}

	/**
	 * The finish, once the session is over: positions from Race Monitor when
	 * its session is still in memory (not after a reload), laps, best lap,
	 * stops, fuel used and each driver's drive time from the sheet.
	 */
	function finishInfo(s) {
		// The final lap: the retired lap when the crew marked one, else the last lap run.
		var last = S.finalLap(view.sheetRows, state.session);
		var out = { laps: last ? last.lap : s.lap, runMs: last ? last.elapsedMs : null, lastAtMs: last ? crossingMsOf(last.row) : null,
			bestMs: s.bestMs, stops: s.stops, classPos: null, className: '', overall: null, fuelUsed: null, drivers: [] };
		var F = window.RWField && typeof window.RWField.read === 'function' ? window.RWField.read() : null;
		var us = F && F.session && F.car ? F.session.byNumber(F.car) : null;
		if (us && us.position) {
			var list = F.session.order(us.classId);
			out.classPos = list.indexOf(us) + 1;
			out.className = F.session.classes[us.classId] || '';
			// Overall only when there is more than our class on track.
			out.overall = F.session.order().length > list.length ? us.position : null;
		}
		var real = (view.sheetRows || []).filter(function (r) { return !r.predicted; });
		var start = S.normalisePlan(state.plan).startFuel;
		var added = real.reduce(function (t, r) { return t + (Number(r.fuelAdded) || 0); }, 0);
		if (start !== null && s.fuelLeft !== null && s.fuelLeft !== undefined) { out.fuelUsed = start + added - s.fuelLeft; }
		S.stats(state.plan, merged()).drivers.forEach(function (d) {
			if (d.driverId && d.driveMs > 0) { out.drivers.push({ name: driverNames[d.driverId] || 'Driver', ms: d.driveMs }); }
		});
		return out;
	}

	function racePanels(box, s) {
		var p = s.plan;
		var fin = state.raceOver ? finishInfo(s) : null;
		var ofLaps = s.lap > 0 && s.finishLap ? s.finishLap : (p.totalLaps ? Math.round(p.totalLaps) : null);
		box.classList.add('panels');
		box.textContent = '';

		if (fin) {
			// Finished or retired: the result in place of the clock, the stop call, fuel and the driver's time.
			var st0 = state.session || {};
			var done = panel('race fin', 'Race', st0.state === 'retired' && st0.retiredAtMs ? 'marked retired ' + clockOfDay(st0.retiredAtMs) : (OVER_WHY[st0.why] || 'finished'));
			bigLine(done, st0.state === 'retired' ? 'RETIRED' : 'FINISHED');
			var fl = [];
			if (fin.classPos) { fl.push([kv('in ' + (fin.className || 'class') + (fin.overall ? ' (P' + fin.overall + ' overall)' : ''), 'P' + fin.classPos, true)]); }
			fl.push([kv('lap', String(fin.laps)), kv('run', fin.runMs !== null ? fmtClock(fin.runMs) : '—')]);
			fl.push([kv('last lap at', fin.lastAtMs ? clockOfDay(fin.lastAtMs) : '—'), kv('best', fmt(fin.bestMs) || '—')]);
			subLines(done, fl);
			box.appendChild(done);
			var st = panel('stops fin', 'Stops', 'whole race');
			bigLine(st, String(fin.stops), fin.stops === 1 ? 'stop' : 'stops');
			if (fin.fuelUsed !== null) { subLines(st, [[kv('fuel used', fuel(fin.fuelUsed) + ' ' + U.fuel, true)]]); }
			box.appendChild(st);
			if (fin.drivers.length) {
				var dt = panel('drv fin', 'Drive time', 'race total');
				subLines(dt, fin.drivers.map(function (d) { return [kv(d.name, fmtClock(d.ms), false, '', 'who')]; }));
				box.appendChild(dt);
			}
			box.classList.toggle('n4', !fin.drivers.length);
		}
		var race = panel('race', 'Race', '');
		race.querySelector('i').id = 'ro-race-note';
		var rb = bigLine(race, '', 'to go');
		rb.id = 'ro-race-big';
		rb.insertBefore(document.createTextNode(''), rb.firstChild);
		var lapKv = kv('lap', s.lap + ' / ~' + (ofLaps || '?'));
		if (s.paceEstimated) { lapKv.classList.add('est'); lapKv.title = paceEstTip(s); }
		var rows0 = lapRowIds();
		toWindow(lapKv, { window: CL.window.raceLap, lap: rows0.last }, 'Show this lap in the Lap list');
		toWindow(race.querySelector('i'), { window: CL.window.raceNote }, 'Open Race control');
		// Headline and two lines at most: what is left of the minimum drive time is on hover.
		var raceLines = [[lapKv], [kv('laps left', n1(s.lapsLeftAvg), true)]];
		if (s.minDriveLeftMs !== null) { race.title = 'Minimum drive time left: ' + (s.minDriveLeftMs > 0 ? fmtClock(s.minDriveLeftMs) : 'met'); }
		subLines(race, raceLines);
		if (!fin) { box.appendChild(race); paintRaceClock(s); }

		// Stops
		var pi = S.pitIn(s);
		var est = stopEstimate(s);
		var sx = stopTimeParts(est);
		var stops = panel('stops' + (pi.kind === 'now' ? ' now' : (pi.soon && pi.kind === 'in' ? ' soon' : '')), 'Stops', stopsNote(est, s));
		stops.querySelector('i').id = 'ro-stops-note';
		if (s.paceEstimated) { stops.title = paceEstTip(s); }
		var stopsLeft = s.stopsLeft === null ? '' : String(s.stopsLeft) + (s.requiredStopsLeft > (s.stopsLeft || 0) ? ' (rules ' + s.requiredStopsLeft + ')' : '');
		var stopsBig;
		if (pi.kind === 'nopace') {
			stopsBig = bigLine(stops, '—');
			var noPaceLines = [[seg('no pace yet: no green lap, no earlier sheet at this track, no plan target')]];
			if (pi.pitByLap !== null) { noPaceLines.push([kv('pit by lap', String(pi.pitByLap), true)]); }
			subLines(stops, noPaceLines);
		} else if (pi.kind === 'none') {
			stopsBig = bigLine(stops, !s.burnRate ? '—' : (s.timeLeftMs > 0 ? 'NO STOP' : 'RACE OVER'));
			subLines(stops, [[seg(!s.burnRate ? 'no fuel rate yet' : (s.timeLeftMs > 0 ? 'fuel lasts to the flag' : ''))], [kv('stops left', stopsLeft, true)]]);
		} else {
			stopsBig = bigLine(stops, pi.kind === 'now' ? 'PIT NOW' : 'PIT IN ' + pi.laps, pi.kind === 'now' ? '' : (pi.laps === 1 ? 'lap' : 'laps'));
			var w = s.windows[0];
			var winSp = kv('', (w.earliest === w.latest ? 'L' + w.latest : 'L' + w.earliest + '–' + w.latest));
			winSp.title = 'Pit window, laps ' + (w.earliest === w.latest ? w.latest : w.earliest + '–' + w.latest);
			toWindow(winSp, { window: CL.window.stopsWindow }, 'Open Pit cycle');
			var line1 = [winSp];
			if (sx) {
				var clockSp = cell('span', sx.text, 'stop-time ' + sx.cls);
				clockSp.id = 'ro-stop';
				clockSp.title = sx.title;
				line1.push(clockSp);
			}
			var closesSp = cell('span', sx ? sx.closes : '', 'stop-closes');
			closesSp.id = 'ro-stop-closes';
			subLines(stops, [line1, [closesSp, kv('left', stopsLeft, true)]]);
		}
		toWindow(stopsBig, { window: CL.window.stopsHeadline }, 'Open Stops');
		liveTag(stops);
		if (!fin) { box.appendChild(stops); }

		// Fuel: the two bands keep their colours.
		var fuelPn = panel('fuel', 'Fuel', 'laps to reserve');
		var fb = bigLine(fuelPn, '');
		var fuelChip = cell('span', fuel(s.fuelLeft) + ' ' + U.fuel, 'band');
		var fbg = fuelBand(s.fuelLeft);
		if (fbg) { fuelChip.style.background = fbg.bg; fuelChip.style.color = fbg.fg; }
		var lapsChip = cell('span', n1(s.lapsToReserve) + ' laps', 'band res');
		var lbg = lapsBand(s.lapsToReserve);
		if (lbg) { lapsChip.style.background = lbg.bg; lapsChip.style.color = lbg.fg; }
		fb.appendChild(fuelChip);
		fb.appendChild(lapsChip);
		// Headline and two lines at most. Labels are short, each before its value; every figure is also in the card's tooltip.
		var rate = function (v) { return (v / U.litresPerUnit).toFixed(2); };
		var titled = function (sp, title) { sp.title = title; return sp; };
		var dot = function () { return seg(' · '); };
		var perLap = U.fuel + '/lap ';
		var rates = [];
		var tip = [];
		if (s.measuredRate !== null) { rates.push(titled(kv(perLap + 'meas', rate(s.measuredRate)), U.fuel + '/lap measured')); tip.push(perLap + 'measured ' + rate(s.measuredRate)); }
		if (s.dashRate !== null) { rates.push(titled(kv((s.measuredRate !== null ? '' : perLap) + 'dash', rate(s.dashRate)), U.fuel + '/lap from the dash readings')); tip.push(perLap + 'from the dash ' + rate(s.dashRate)); }
		var dashCal = window.RWFuelAnchor.headerText(s.dashCal);
		// The calibration scales the headline figure, so it sits in the box's label line, after "Fuel".
		var lblEl = fuelPn.querySelector('.lbl');
		if (dashCal) {
			lblEl.insertBefore(titled(kv('cal', dashCal.text.replace(/^dash cal /, '')), 'Dash ' + dashCal.text.replace(/^dash /, '') + ': ' + dashCal.title), lblEl.querySelector('i'));
			tip.push(dashCal.text + ': ' + dashCal.title);
		}
		var jugMode = s.fueling === 'jugs';
		// The mode's own figures, one line.
		var modeFigs = [];
		if (jugMode) {
			modeFigs.push(titled(kv('jugs full', jugs(s.jugsToFull)), 'Jugs to full'), titled(kv('end', n1(s.jugsToEnd)), 'Jugs to the end of the race'));
			tip.push('jugs to full ' + jugs(s.jugsToFull), 'jugs to the end ' + n1(s.jugsToEnd));
		} else {
			rigFigures(modeFigs, s, titled, tip);
		}
		// What to add to finish, only when there is something to add: it takes the mode line's place.
		var addFigs = [];
		if (s.stopsLeft !== null && s.stopsLeft <= 1 && s.fuelToAddToFinish !== null && s.fuelToAddToFinish > 0.05) {
			addFigs.push(titled(kv('add', '+' + fuel(s.fuelToAddToFinish) + ' ' + U.fuel), 'Add now to finish'));
			tip.push('add now to finish +' + fuel(s.fuelToAddToFinish) + ' ' + U.fuel);
			if (jugMode && s.jugsToFinish !== null && s.jugsToFinish > 0.05) { addFigs.push(titled(kv('jugs', jugs(s.jugsToFinish)), 'Jugs to add now to finish')); }
			else if (!jugMode && s.secondsToAddToFinish !== null && s.secondsToAddToFinish > 0.05) { addFigs.push(titled(kv('fill', n1(s.secondsToAddToFinish) + ' s'), 'Fill time to finish')); }
		}
		var joined = function (list) { var out = []; list.forEach(function (x, i) { if (i) { out.push(dot()); } out.push(x); }); return out; };
		rates.forEach(function (sp) { toWindow(sp, { window: CL.window.fuelRates }, 'Open Driver fuel rates'); });
		if (jugMode) { modeFigs.forEach(function (sp) { toPlanField(sp, CL.field.jugSize, 'Change the jug size in the plan settings'); }); }
		var fuelLines = [joined(rates), joined(addFigs.length ? addFigs : modeFigs)];
		fuelPn.title = tip.join('\n');
		// The Jugs / Rig switch takes the label line's right end (the badge says what the laps figure is).
		var lblNote = lblEl.querySelector('i');
		if (boot.canFueling) { lblNote.textContent = ''; lblNote.appendChild(fuelSwitch(jugMode)); }
		lapsChip.title = 'Laps to the fuel reserve';
		subLines(fuelPn, fuelLines.filter(function (l) { return l.length; }));
		var fuelCmds = window.RWFuelCmd ? window.RWFuelCmd.pair(document) : null;
		if (fuelCmds) { fuelPn.appendChild(fuelCmds); }
		liveTag(fuelPn);
		if (!fin) { box.appendChild(fuelPn); }

		// Driver: only when the engine reports drive time (summary.drive).
		var dv = fin ? null : S.driverView(s.drive);
		if (dv) {
			var drv = panel('drv ' + dv.state, 'Driver', 'consecutive');
			// The wording (clock deadline, "if green", "~", no-driver notes) is driveParts': one place decides.
			var dp = driveParts(s);
			var drvBig = bigLine(drv, dp.time, dp.max ? '/ ' + dp.max : '');
			if (dp.max) { toPlanField(drvBig.querySelector('small'), CL.field.maxDrive, 'Change the maximum drive time in the plan settings'); }
			drv.title = dp.title;
			if (dv.pct !== null) {
				var bar = document.createElement('div');
				bar.className = 'bar';
				var fill = document.createElement('i');
				fill.style.width = dv.pct + '%';
				bar.appendChild(fill);
				drv.appendChild(bar);
			}
			// A change nobody has named is "change?" up top, so its first line is the pit and the guess.
			var dlines = [dp.noteRow ? [seg(dp.sub)] : [seg([dp.name, 'who'], dp.sub ? ' · ' + dp.sub : '')]];
			if (dp.note) { dlines.push([dp.noteRow ? setDriverLink(dp.noteRow) : seg([dp.note])]); }
			var drvLines = subLines(drv, dlines);
			toWindow(drvLines.querySelector('.who'), { window: CL.window.driverName }, 'Open the Driver report');
			box.appendChild(drv);
		}
		if (!fin) { box.classList.toggle('n4', !dv); }

		// Pace: a collapsible block on a phone.
		var pace = document.createElement('div');
		pace.className = 'pn pace';
		var det = document.createElement('details');
		// The readout is redrawn every second: the block stays open or shut as the person left it.
		if (state.paceOpen) { det.open = true; }
		det.addEventListener('toggle', function () { state.paceOpen = det.open; });
		var sum = document.createElement('summary');
		sum.appendChild(document.createTextNode('Pace '));
		sum.appendChild(cell('b', 'last ' + (fmt(s.lastMs) || '—')));
		det.appendChild(sum);
		var inner = document.createElement('div');
		inner.className = 'inner';
		inner.appendChild(cell('div', 'Pace', 'lbl'));
		inner.lastChild.appendChild(cell('i', 'last lap'));
		inner.appendChild(cell('div', fmt(s.lastMs) || '—', 'big'));
		var stintCls = { ok: 'good', near: 'warn', over: 'bad' }[s.stintState] || '';
		var paceLines = [
			[kv('avg', fmt(s.avgGreenMs)), kv('best', fmt(s.bestMs))],
			[kv('stint', fmtClock(s.stintMs), false, stintCls)]
		];
		pace.title = 'avg = average green-flag lap';
		paceLines[0][1].classList.add('best');
		var rows1 = lapRowIds();
		toWindow(inner.querySelector('.big'), { window: CL.window.paceLast, lap: rows1.last }, 'Show the last lap in the Lap list');
		toWindow(paceLines[0][0], { window: CL.window.paceAvg }, 'Open Stats');
		toWindow(paceLines[0][1], { window: CL.window.paceBest, lap: rows1.best }, 'Show the best lap in the Lap list');
		toWindow(paceLines[1][0], { window: CL.window.paceStint }, 'Open Stints');
		subLines(inner, paceLines);
		det.appendChild(inner);
		if (state.paceOpen === undefined) { state.paceOpen = !(window.matchMedia && window.matchMedia('(max-width: 760px)').matches); }
		det.open = state.paceOpen;
		det.addEventListener('toggle', function () { state.paceOpen = det.open; });
		pace.appendChild(det);
		box.appendChild(pace);
		box.appendChild(tiresCard(s));

		// Gaps: from the live session (public/js/sheet-layout.js), so it draws with the rest.
		if (window.RWLayout) {
			box.appendChild(RWLayout.gapsPanel());
			RWLayout.fit(box);
		}

		view.pinData = { s: s, pi: pi, dv: dv, dp: dv ? driveParts(s) : null };
		paintPinned();
	}

	/** The Jugs / Rig switch, on the Fuel card's last line (its header has no room beside the calibration and the live tag): the current mode in bold, a click asks, then changes the event. */
	var fuelSwitchEl = null, fuelSwitchMode = null;
	function fuelSwitch(jugMode) {
		// One button for the life of the page: the card is redrawn every second, and a press that began on a button
		// removed before it ended would not click.
		if (fuelSwitchEl && fuelSwitchMode === jugMode) { return fuelSwitchEl; }
		var b = fuelSwitchEl = document.createElement('button');
		fuelSwitchMode = jugMode;
		b.type = 'button';
		b.className = 'fuel-mode';
		b.title = 'Fueling for this event: ' + (jugMode ? 'jugs' : 'the fuel rig') + '. Click to switch.';
		[['Jugs', jugMode], ['Rig', !jugMode]].forEach(function (m, i) {
			if (i) { b.appendChild(document.createTextNode(' ⇄ ')); }
			b.appendChild(cell('span', m[0], m[1] ? 'on' : ''));
		});
		b.addEventListener('click', function () {
			if (!window.confirm('Changes fueling for every sheet at ' + boot.eventName + ' to ' + (jugMode ? 'the fuel rig' : 'jugs') + '.')) { return; }
			b.disabled = true;
			RWConflictUI.save(sheetPost, b.closest('[data-window]'), '/strategy/' + planId + '/fueling', { fueling: jugMode ? 'rig' : 'jugs', base: { fueling: jugMode ? 'jugs' : 'rig' } }, {
				format: function (path, v) { return v === 'jugs' ? 'Jugs' : 'Rig'; },
				held: function () { b.disabled = false; },
				theirs: function () { poll(); },
				done: function (res) {
					state.plan = res.plan;
					adoptRevision(res.revision);
					render();
				},
				fail: function () { b.disabled = false; state.problem = 'Could not change the fueling. Check the connection.'; renderControl(); }
			});
		});
		return b;
	}
	/**
	 * The fuel rig's figures for the Fuel card: seconds to fill the tank, and how the latest stop went. A rig with no fill
	 * time cannot work any of them out, so the card says what to set rather than showing blanks.
	 */
	function rigFigures(figs, s, titled, tip) {
		if (!s.plan.refuelRate) {
			var a = document.createElement('a');
			a.href = '/plans/' + planId + '/edit';
			a.className = 'set-fill';
			a.textContent = 'Set the fill time';
			a.title = 'The fuel rig needs the time to fill an empty tank (Plan settings).\nUntil then the seconds figures are blank.';
			figs.push(a);
			return;
		}
		if (s.secsToFull !== null) { figs.push(titled(kv('fill', n1(s.secsToFull) + ' s'), 'Seconds on the rig to fill the tank now')); tip.push('seconds to fill the tank ' + n1(s.secsToFull)); }
		var ls = s.lastStop;
		// The latest stop's plugged time is on hover; its length is the line's second figure.
		if (ls && ls.pluggedS !== null) { tip.push('plugged ' + n1(ls.pluggedS) + ' s at the latest stop'); }
		if (ls && ls.stopMs !== null) { figs.push(titled(kv('stop', fmtClock(ls.stopMs)), 'Length of the latest stop' + (ls.pluggedS !== null ? ' (plugged ' + n1(ls.pluggedS) + ' s)' : ''))); tip.push('latest stop ' + fmtClock(ls.stopMs)); }
	}
	/** Laps on the set: the age most of its corners share (the oldest when they all differ). */
	function setAge(s) {
		var ages = s.cornerLaps ? Object.keys(s.cornerLaps).map(function (p) { return s.cornerLaps[p]; }) : [];
		if (!ages.length) { return s.lapsOnTires; }
		var count = {};
		ages.forEach(function (a) { count[a] = (count[a] || 0) + 1; });
		return ages.reduce(function (best, a) { return count[a] > count[best] || (count[a] === count[best] && a > best) ? a : best; }, ages[0]);
	}
	/**
	 * The Tires card: the set on the car (with its brand), laps on it as the headline, and, only when a corner is not
	 * like the rest, that corner's tire and age. The serials of all four are on hover.
	 */
	function tiresCard(s) {
		var pn = document.createElement('div');
		pn.className = 'pn tires';
		var have = s.tires && Object.keys(s.tires).length;
		var lbl = cell('div', 'Tires', 'lbl');
		lbl.appendChild(cell('i', have ? 'on the car' : ''));
		pn.appendChild(lbl);
		if (!have) {
			var none = cell('div', '—', 'big stale');
			none.appendChild(cell('small', 'no tires recorded'));
			pn.appendChild(none);
			return pn;
		}
		// The set's age is what most of its corners have run (a single swapped tire starts again on its own).
		var age0 = setAge(s);
		var big = cell('div', String(age0), 'big');
		big.appendChild(cell('small', age0 === 1 ? 'lap' : 'laps'));
		toWindow(big, { window: CL.window.tiresLaps }, 'Open Stints');
		pn.appendChild(big);
		var st = s.tireSetId ? setById[s.tireSetId] : null;
		var name = setLabel(s.tireSetId, s.tires);
		var brand = st && st.brand ? st.brand : '';
		var lines = [[seg([name, 'v'], brand ? ' · ' + brand : '')]];
		var race = s.lap ? 'this race ' + s.lap + ' laps' : '';
		// A corner shows only when it differs: another tire than the set's, or a different age than the set's.
		var odd = TI.positions.filter(function (pos) {
			var age = s.cornerLaps ? s.cornerLaps[pos] : undefined;
			var other = st && st.tires[pos] && st.tires[pos] !== s.tires[pos];
			return s.tires[pos] && (other || (age !== undefined && age !== age0));
		});
		// Headline and two lines at most: a corner that is not like the rest is the second line (the first, and how many
		// more); otherwise the second line is the laps this race.
		var oddText = odd.map(function (pos) {
			var age = s.cornerLaps && s.cornerLaps[pos] !== undefined ? s.cornerLaps[pos] : age0;
			return pos + ' ' + serialOf(s.tires[pos]) + ' · ' + age + ' ' + (age === 1 ? 'lap' : 'laps');
		});
		if (oddText.length) { lines.push([seg([oddText[0], 'k'], oddText.length > 1 ? ' +' + (oddText.length - 1) + ' more' : '')]); } else if (race) { lines.push([seg(race)]); }
		pn.title = [tiresTitle(s.tires), race].concat(oddText).filter(Boolean).join('\n');
		var tireLines = subLines(pn, lines);
		toWindow(tireLines.querySelector('.v'), { window: CL.window.tiresSet, set: s.tireSetId }, 'Open Tire pressures');
		return pn;
	}

	// ── The pinned line ────────────────────────────────────────────────────
	// One slim line at the top of the screen once the header has scrolled
	// away: flag, when to pit, fuel, driver time, the clock, the lap, and the
	// feed dots so a problem is never hidden.
	function paintPinned() {
		var box = $('pinned');
		if (!box || box.hidden || document.body.classList.contains('hdr-pinned') || !view.pinData || mode() !== 'race') { return; }
		var s = view.pinData.s;
		var rc = raceClockParts(s);
		box.textContent = '';
		var rmFlag = $('rm-flag');
		if (rmFlag && !rmFlag.hidden && rmFlag.textContent) {
			var chip = cell('span', rmFlag.textContent, rmFlag.className.replace('rm-flag ', 'rm-flag ') + ' pin-flag');
			box.appendChild(chip);
		}
		var pi = view.pinData.pi;
		var pit = cell('span', '', 'pit' + (pi.kind === 'now' ? ' now' : (pi.soon && pi.kind === 'in' ? ' soon' : '')));
		if (state.raceOver) { pit.appendChild(cell('b', state.session && state.session.state === 'retired' ? 'RETIRED' : 'FINISHED')); }
		else if (pi.kind === 'in') {
			pit.appendChild(cell('b', 'PIT IN ' + pi.laps));
			pit.appendChild(document.createTextNode(' '));
			var wcp = S.windowClock(stopEstimate(s), boot.zone, serverNow());
			pit.appendChild(cell('span', '(' + (s.windows[0].earliest === s.windows[0].latest ? 'lap ' : 'laps ') + (s.windows[0].earliest === s.windows[0].latest ? s.windows[0].latest : s.windows[0].earliest + '–' + s.windows[0].latest) + (wcp ? ' · ' + wcp.text : '') + ')', 'lv'));
		}
		else if (pi.kind === 'nopace') {
			pit.appendChild(cell('b', 'no pace yet'));
			if (pi.pitByLap !== null) { pit.appendChild(cell('span', ' (pit by lap ' + pi.pitByLap + ', fuel)', 'lv')); }
		}
		else { pit.appendChild(cell('b', pi.kind === 'now' ? 'PIT NOW' : (s.burnRate ? 'NO STOP' : '—'))); }
		if (pi.estimated) { pit.classList.add('est'); pit.title = paceEstTip(s); }
		box.appendChild(pit);
		var fuelSp = cell('span', '', '');
		fuelSp.appendChild(cell('b', fuel(s.fuelLeft) + ' ' + U.fuel));
		fuelSp.appendChild(document.createTextNode(' / '));
		var res = cell('span', n1(s.lapsToReserve), 'res');
		var lbg = lapsBand(s.lapsToReserve);
		if (lbg) { res.style.background = lbg.bg; res.style.color = lbg.fg; }
		fuelSp.appendChild(res);
		fuelSp.appendChild(cell('span', ' to res', 'u'));
		box.appendChild(fuelSp);
		if (view.pinData.dv) {
			var dp = view.pinData.dp;
			box.appendChild(cell('b', dp.name + ' ' + (dp.time || '').replace(/:\d\d$/, '') + (dp.max ? ' / ' + dp.max : ''), 'dv drv-' + view.pinData.dv.state));
		}
		var go = cell('span', '', '');
		go.appendChild(cell('b', rc.text));
		go.appendChild(document.createTextNode(' to go'));
		box.appendChild(go);
		var lap = cell('span', '', 'opt');
		lap.appendChild(document.createTextNode('lap '));
		lap.appendChild(cell('b', String(s.lap)));
		box.appendChild(lap);
		box.appendChild(cell('span', '', 'sp'));
		var dots = cell('span', '', 'dots opt');
		[['light-telemetry', 'Telem'], ['light-timing', 'Timing']].forEach(function (pair) {
			var light = $(pair[0]);
			var dot = cell('i', '', 'dot');
			dot.setAttribute('data-state', light ? light.getAttribute('data-state') : 'idle');
			dot.setAttribute('data-on', light ? light.getAttribute('data-on') : '0');
			dots.appendChild(dot);
			dots.appendChild(document.createTextNode(' ' + pair[1] + ' '));
		});
		box.appendChild(dots);
	}
	// Shown once the timeline has scrolled off the top.
	function pinVisibility() {
		var box = $('pinned');
		var bar = $('race-bar');
		if (!box || !bar || mode() !== 'race') { return; }
		var wasHidden = box.hidden;
		box.hidden = !(bar.getBoundingClientRect().bottom < 0);
		if (wasHidden && !box.hidden) { paintPinned(); }
		document.body.classList.toggle('pin-on', !box.hidden);
	}
	window.addEventListener('scroll', pinVisibility, { passive: true });
	window.addEventListener('resize', pinVisibility);

	// Tires panel: what's on the car now; starting tires can be set here.
	function renderTires(s) {
		var box = $('tires-panel');
		if (!box || redrawBlocked(box)) { return; }   // don't redraw under someone choosing
		holdFields(box);
		box.textContent = '';
		var head = document.createElement('div');
		head.className = 'tires-now';
		head.appendChild(cell('span', 'Tires', 'lbl'));
		if (s.tires && Object.keys(s.tires).length) {
			head.appendChild(cell('strong', setLabel(s.tireSetId, s.tires)));
			TI.positions.forEach(function (pos) { head.appendChild(cell('span', pos + ' ' + serialOf(s.tires[pos]), 'tire-serial')); });
			head.appendChild(cell('span', s.lapsOnTires + (s.lapsOnTires === 1 ? ' lap' : ' laps') + ' on these', 'muted'));
		} else {
			if (TI.tires.length) { head.appendChild(cell('span', 'None chosen: set the starting tires to count laps against them.', 'muted')); }
		}
		box.appendChild(head);
		if (!TI.tires.length) {
			// Nothing to choose from yet: say where tires come from, and go there.
			var none = document.createElement('p');
			none.className = 'muted small';
			none.appendChild(document.createTextNode('No tires in Parts yet: add tires there to record laps against them. '));
			var gl = cell('a', 'Open Parts', 'btn btn-small');
			gl.href = '/parts';
			none.appendChild(gl);
			box.appendChild(none);
		}
		if (TI.tires.length && !boot.canEdit) { box.appendChild(cell('p', 'View only: someone who can edit sets the starting tires.', 'muted small')); }
		if (!boot.canEdit || !TI.tires.length) { return; }

		var start = state.plan.start_tires || { set_id: null, tires: {} };
		var det = document.createElement('details');
		det.className = 'tires-start';
		if (state.tiresOpen) { det.open = true; }
		det.addEventListener('toggle', function () { state.tiresOpen = det.open; });
		det.appendChild(cell('summary', 'Starting tires'));
		var row = document.createElement('div');
		row.className = 'tire-pick';
		var setSel = document.createElement('select');
		setSel.appendChild(cell('option', 'Choose a set…'));
		setSel.lastChild.value = '';
		TI.sets.forEach(function (st) { var o = cell('option', st.name); o.value = st.id; setSel.appendChild(o); });
		setSel.value = start.set_id || '';
		row.appendChild(labelled('Set', setSel));
		var corners = {};
		TI.positions.forEach(function (pos) {
			corners[pos] = tireSelect(start.tires[pos]);
			row.appendChild(labelled(pos, corners[pos]));
		});
		// Choosing a set fills the four corners; any corner can then be changed.
		setSel.addEventListener('change', function () {
			var st = setById[setSel.value];
			if (st) { TI.positions.forEach(function (pos) { corners[pos].value = st.tires[pos] || ''; }); }
		});
		var save = cell('button', 'Save starting tires', 'btn rw-save');
		save.type = 'button';
		det.appendChild(row);
		det.appendChild(RWSave.row(document, save));
		// The starting tires as this form was drawn: the base its save is merged from.
		var tiresBase = { start_tires: CF.baseOf(state.plan, ['start_tires']).start_tires };
		var tiresSave = RWSave.wire(save, {
			key: 'starting-tires', watch: row,
			save: function () {
				var tires = {};
				TI.positions.forEach(function (pos) { if (corners[pos].value) { tires[pos] = corners[pos].value; } });
				return RWConflictUI.saving(sheetPost, box, '/strategy/' + planId + '/tires', { set_id: setSel.value || null, tires: tires, base: tiresBase }, {
					format: function (path, v) { return v && v.set_id && setById[v.set_id] ? setById[v.set_id].name : (v ? 'Other tires' : 'None'); },
					theirs: function (c) { if (c.current) { state.plan = c.current; render(); } },
					retry: function (send) { tiresSave.run(send); }
				});
			},
			done: function (res) {
				state.plan = res.plan;
				adoptRevision(res.revision);
				state.tiresOpen = false;
				render();
			},
			error: function (err) { return CF.heldText(err) || 'Could not save the tires. Check the connection.'; }
		});
		box.appendChild(det);
	}
	function labelled(text, control) {
		var wrap = document.createElement('label');
		wrap.className = 'tire-corner';
		wrap.appendChild(cell('span', text));
		wrap.appendChild(control);
		return wrap;
	}

	// Progress on a time axis: race time from the start to the projected flag,
	// where we are, a thin line on every hour of the race clock, the flag over
	// the laps run, stops already made and (race mode) the window for each stop
	// still to make. Laps are placed at their race time (the laps run, then the
	// forecast's), so a long lap, such as one with a red-flag stop, is as wide
	// as the time it took.
	function renderBar(s, rows) {
		var box = $('race-bar');
		if (!box) { return; }
		box.textContent = '';
		var total = Math.max(s.finishLap || 0, s.lap, 1);
		var avgMs = s.paceMs || 0;
		var ends = S.lapEndsMs(rows, avgMs);
		var lapMs = function (lap) { return S.lapToMs(ends, lap, avgMs); };
		var axisMs = Math.max(s.elapsedMs + Math.max(s.timeLeftMs, 0), lapMs(total), 1);
		var frac = function (lap) { return Math.max(0, Math.min(1, lapMs(lap) / axisMs)); };
		var pct = function (lap) { return frac(lap) * 100 + '%'; };
		var widthPct = function (from, to) { return (frac(to) - frac(from)) * 100 + '%'; };
		var track = document.createElement('div');
		track.className = 'race-track';
		box.appendChild(track);   // in the page first, so its width can be measured

		var fill = document.createElement('div');
		fill.className = 'race-fill';
		fill.style.width = pct(s.lap);
		track.appendChild(fill);
		// The flag over the laps run (yellow, red), from the same classifier as the table's rows.
		var flagSpan = function (from, to, band, title) {
			var span = document.createElement('div');
			span.className = 'race-flag ' + band;
			span.style.left = pct(from);
			span.style.width = 'calc(' + widthPct(from, to) + ' + 1px)';
			span.title = title;
			track.appendChild(span);
		};
		// A red flag whose time is known (the flags log) is drawn at that time and as long as it lasted,
		// in place of the red laps it falls in; otherwise a red lap is red from crossing to crossing.
		var crossing = s.lap > 0 ? lastCrossingMs(rows) : null;
		var greenAt = S.raceClockStart(crossing, ends[s.lap] || 0, greenFlagMs());
		var reds = S.redPeriods((state.telemetry && state.telemetry.incidents) || [], ends, greenAt, flagsUntil(), avgMs);
		S.flagSpans(rows).forEach(function (f) {
			if (f.band === 'red' && reds.some(function (r) { return r.from < f.to && r.to > f.from; })) { return; }
			var first = Math.floor(f.from) + 1;
			var last = Math.ceil(f.to);
			flagSpan(f.from, Math.min(f.to, s.lap), f.band, (f.band === 'red' ? 'Red flag' : 'Caution') + ', lap ' + first + (last > first ? '–' + last : ''));
		});
		reds.forEach(function (r) {
			flagSpan(r.from, r.to, 'red', 'Red flag, ' + fmtClock(r.ms) + (r.open ? ' (in progress)' : '') + ', lap ' + (Math.floor(r.from) + 1));
		});
		// The lap in progress takes live timing's flag, so a caution shows before the lap completes.
		var o = state.official || {};
		state.barLiveBand = mode() === 'race' && o.live && !o.stale ? S.liveFlagBand(o.flag) : null;
		if (state.barLiveBand && s.lap < total) {
			flagSpan(s.lap, s.lap + 1, state.barLiveBand + ' now', 'Now: ' + o.flag);
		}

		// Not an hour line in the last 2% of the bar, where it would sit on the finish.
		for (var h = 1; h * 3600000 < axisMs * 0.98; h++) {
			var line = document.createElement('div');
			line.className = 'race-hour';
			line.style.left = h * 3600000 / axisMs * 100 + '%';
			line.title = h + 'h of race time';
			line.appendChild(cell('span', h + 'h', 'race-hour-lbl'));
			track.appendChild(line);
		}

		// The stop windows sit on the bar in one lane, labelled "stop·from–to"
		// when the window is wide enough to hold it (the title always has it).
		var windows = mode() === 'race' && !state.raceOver ? (s.windows || []) : [];
		windows.forEach(function (w) {
			var range = w.earliest === w.latest ? String(w.latest) : w.earliest + '–' + w.latest;
			var win = document.createElement('div');
			win.className = 'race-window lane-one' + (w.stop === 1 ? ' next' : '');
			win.style.left = pct(w.earliest - 1);
			win.style.width = 'calc(' + widthPct(w.earliest - 1, w.latest) + ' + 2px)';
			win.title = 'Stop ' + w.no + ': any lap from ' + w.earliest + ' to ' + w.latest;
			if (driveStopNote(s, w)) {
				win.className += ' over-max';
				win.title += ' (' + driveStopNote(s, w) + (s.drive.changeLap !== null && s.drive.changeLap !== undefined ? ', by lap ' + s.drive.changeLap : '') + ')';
			}
			if ((frac(w.latest) - frac(w.earliest - 1)) * track.clientWidth >= range.length * 6 + 8) {
				win.appendChild(cell('span', w.no + '·', 'race-window-no'));
				win.appendChild(document.createTextNode(range));
			}
			track.appendChild(win);
		});
		s.pitLaps.forEach(function (lap, i) {
			var mark = document.createElement('div');
			mark.className = 'race-pit';
			mark.style.left = pct(lap - 0.5);
			mark.title = 'Stop ' + (i + 1) + ', lap ' + lap;
			track.appendChild(mark);
		});
		var now = document.createElement('div');
		now.className = 'race-now';
		now.style.left = pct(s.lap);
		track.appendChild(now);
		// The next-lap marker rides on the now line: "L118 70s" (the lap and its countdown).
		var nowLbl = cell('span', '', 'race-now-lbl');
		nowLbl.style.left = pct(s.lap);
		// Near the right edge the label sits left of the line, inside the bar.
		if (parseFloat(pct(s.lap)) > 85) { nowLbl.classList.add('flip'); }
		track.appendChild(nowLbl);

		var legend = document.createElement('div');
		legend.className = 'race-legend';
		var fin = !!state.raceOver;
		var finWord = state.session && state.session.state === 'retired' ? 'retired' : 'finished';
		// The same final lap as the Race card's (the retired lap when one is marked).
		var finLap = fin ? S.finalLap(rows, state.session) : null;
		legend.appendChild(cell('span', fin ? 'Lap ' + (finLap ? finLap.lap : s.lap) + ' · ' + fmtClock(finLap ? finLap.elapsedMs : s.elapsedMs) + ' run · ' + finWord
			: 'Lap ' + s.lap + ' of ~' + total + ' · ' + fmtClock(s.elapsedMs) + ' run · ' + fmtClock(Math.max(s.timeLeftMs, 0)) + ' left'));
		var right = cell('span', '', 'race-windows');
		right.appendChild(cell('span', '', 'race-expect'));
		right.appendChild(document.createTextNode(
			fin ? '' : (mode() === 'race' && !windows.length ? (s.timeLeftMs > 0 ? ' · enough fuel to the flag' : ' · race over') : '')
			+ (mode() === 'race' && s.burnRate ? ' · ' + (s.burnRate / U.litresPerUnit).toFixed(2) + ' ' + U.fuel + '/lap' : '')));
		var overStops = fin ? [] : windows.map(function (w) { return driveStopNote(s, w); }).filter(Boolean);
		if (overStops.length) { right.appendChild(cell('span', ' · ' + overStops.join(' · '), 'drv-over-note')); }
		legend.appendChild(right);
		box.appendChild(legend);
		tickLapClock();
	}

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

	// ── Tire pressures (the baseline method; formulas in the engine) ────────
	var lastRows = [];
	function pnum(v) { return v === null || v === undefined || v === '' ? null : Number(v); }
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

	// Whether any of el is visible on screen and inside the scrolling box
	// (the box may not scroll, as on a phone, where the page does). True when
	// there is nothing to look at yet.
	function isOnScreen(el, box) {
		if (!el) { return true; }
		var r = el.getBoundingClientRect();
		var top = 0, bottom = window.innerHeight;
		if (box) {
			var b = box.getBoundingClientRect();
			top = Math.max(top, b.top);
			bottom = Math.min(bottom, b.bottom);
		}
		return r.bottom > top && r.top < bottom;
	}

	// ── Lap clock ───────────────────────────────────────────────────────────
	// A dot running along a thin line: where the car should be on the lap it's
	// on now, from when the last lap ended and the expected lap time for the
	// current flag (weighted toward the latest laps).
	var FLAG_GROUP = { G: 'green', Y: 'yellow', GY: 'yellow', YG: 'yellow', R: 'red', B: 'black', P: 'pace' };
	function expectedLapMs(rows, flag) {
		var group = FLAG_GROUP[flag] || 'green';
		var picks = [];
		for (var i = rows.length - 1; i >= 0 && picks.length < 3; i--) {
			var r = rows[i];
			var outLap = i > 0 && rows[i - 1].isPit;
			if (r.predicted || r.isPit || outLap || r.excluded || !r.lap_ms) { continue; }
			if ((FLAG_GROUP[r.flag] || 'green') === group) { picks.push(Number(r.lap_ms)); }
		}
		if (!picks.length) {
			var s = view.lastSummary;
			return s && s.paceMs ? s.paceMs : null;
		}
		// Newest counts most: weights 3, 2, 1.
		var weights = [3, 2, 1];
		var sum = 0, wsum = 0;
		picks.forEach(function (ms, k) { sum += ms * weights[k]; wsum += weights[k]; });
		return sum / wsum;
	}
	// The green flag by the clock (the sheet's green time), or null when not set.
	function greenFlagMs() {
		return state.plan.race_start_at ? RWTime.utcMs(state.plan.race_start_at) : null;
	}
	// When the last lap ended. If the green flag time is set and the lap times
	// add up to within a minute of when the last lap was typed, that's exact;
	// otherwise use when it was typed (a few seconds late, but always there).
	function lastCrossingMs(rows) {
		var real = rows.filter(function (r) { return !r.predicted; });
		return real.length ? crossingMsOf(real[real.length - 1]) : null;
	}
	// When a real lap ended, by the same rule.
	function crossingMsOf(row) {
		var typed = row.entered_ms ? Number(row.entered_ms) : null;
		var start = greenFlagMs();
		if (start && !row.isPace) {
			var byTimes = start + row.elapsedMs;
			if (!typed || Math.abs(byTimes - typed) < 60000) { return byTimes; }
		}
		return typed;
	}
	// The flag the car is running under right now, as a sheet flag letter:
	// Race Monitor's live flag first, else the flag receiver's track flag.
	// Null when neither is known, so the sheet's own flag decides.
	function liveFlagLetter() {
		var t = state.telemetry;
		var tr = t && t.flags && t.flags.track;
		return S.liveFlagLetter({ official: state.official, track: tr ? tr.level : null, telemetryAgeS: t && t.last_seen_at ? ago(t.last_seen_at) : null, staleS: FLAG_STALE_S });
	}
	/**
	 * What Race Monitor has shown in this session: when its clock reaches 0
	 * (from a running time to go; some races send 00:00:00 all race long),
	 * and when its flag first turned checkered. Kept per session (its id) and
	 * dropped when Race Monitor isn't live, so an old session's end never
	 * finishes this one.
	 */
	/** When the overall leader last crossed the line (the session's wall clock), or null. */
	function leaderCrossingMs(F) {
		var session = F && F.session;
		var lead = session && typeof session.order === 'function' ? session.order()[0] : null;
		var crossings = lead ? session.crossings(lead.number) : [];
		return crossings.length ? crossings[crossings.length - 1].crossedMs : null;
	}
	function noteOfficialEnd(o) {
		// Keyed on Race Monitor's session id ($B), the name when that isn't to hand.
		var F = window.RWField && typeof window.RWField.read === 'function' ? window.RWField.read() : null;
		var key = F && F.session && F.session.sessionId ? 'id:' + F.session.sessionId : 'name:' + String(o && o.session || '');
		state.rmEnd = S.raceEndSeen(state.rmEnd, o, key, o ? RWTime.hms(o.timeToGo) : null, serverNow(), S.checkeredDroppedAt(serverNow(), leaderCrossingMs(F), expectedLapMs(view.clockRows, 'G')));
	}
	var OVER_WHY = { checkered: 'checkered flag', checker: 'crossed after the clock ran out', parked: 'the clock ran out and no lap since',
		scheduled: 'the scheduled end has passed', retired: 'marked retired' };
	// The crew's "Mark car retired" (the plan's retired_lap and retired_at), or null.
	function retiredMark() {
		var p = state.plan;
		if (!p || p.retired_lap === null || p.retired_lap === undefined) { return null; }
		return { lap: Number(p.retired_lap), atMs: p.retired_at ? RWTime.utcMs(p.retired_at) : null };
	}
	/**
	 * Where the session stands: RWStrategy.sessionState decides (running,
	 * finished or retired), from Race Monitor's flag (while live), our last
	 * crossing, where the clock ends (Race Monitor's when seen, else the
	 * sheet's), the scheduled end, the expected lap and the crew's retired mark.
	 */
	function raceOverNow(rows) {
		var real = (rows || []).filter(function (r) { return !r.predicted; });
		var retired = retiredMark();
		if (!real.length || !view.lastSummary) {
			return retired ? S.sessionState({ lastCrossingMs: null, retired: retired }) : { state: 'running', over: false, official: false, why: '' };
		}
		var o = state.official;
		var flag = o && o.live && !o.stale ? o.flag : '';
		var last = real[real.length - 1];
		var rm = state.rmEnd || {};
		var green = greenFlagMs();
		var length = Number(state.plan.race_length_ms) || 0;
		return S.sessionState({
			flag: flag,
			checkeredAtMs: rm.checkeredAtMs || null,
			lastCrossingMs: lastCrossingMs(rows),
			endMs: rm.endMs || null,
			timeLeftMs: view.lastSummary.timeLeftMs,
			nowMs: serverNow(),
			expectedLapMs: expectedLapMs(rows, last.flag || 'G'),
			scheduledEndMs: green && length > 0 ? green + length : null,
			minStopMs: state.plan.min_stop_ms,
			redStoppedMs: S.redStoppedMs(state.telemetry && state.telemetry.incidents),
			redFlag: (liveFlagLetter() || last.flag) === 'R' || S.redOpen(state.telemetry && state.telemetry.incidents),
			retired: retired
		});
	}
	/** How the lap so far is going (lap-sectors-core.js paceTone): the car's predicted lap against the clock's expected one. */
	function paceToneNow(expected, group) {
		var LS = window.LapSectors, p = window.RWLapSectors && window.RWLapSectors.pred ? window.RWLapSectors.pred() : null;
		if (!LS || !LS.paceTone || !p) { return 'none'; }
		return LS.paceTone({ predictedMs: p.predictedMs, predictedUtc: p.utc, nowMs: serverNow(), expectedMs: expected, bestMs: view.lastSummary ? view.lastSummary.bestMs : null, group: group });
	}
	/** The lap clock bar's fill, from the lap's start to the dot, coloured by pace; its outline keeps the flag. */
	function paintPaceFill(line, width, tone) {
		var bar = line && line.querySelector('.lap-clock-line');
		if (!bar) { return; }
		var fill = bar.querySelector('.lap-clock-fill');
		if (!fill) { fill = document.createElement('div'); fill.className = 'lap-clock-fill'; bar.insertBefore(fill, bar.firstChild); }
		fill.style.width = width || '0%';
		var cls = 'lap-clock-fill pace-' + tone;
		if (fill.className !== cls) { fill.className = cls; }
		var words = { best: 'on a lap that would beat our best', ahead: 'on or ahead of the expected lap', slow: 'slower than the expected lap', none: 'no live predicted lap to judge by' };
		if (fill.title !== words[tone]) { fill.title = words[tone]; }
	}
	function renderLapClock(rows) { view.clockRows = rows; tickLapClock(); }
	/** The flag the lap in progress is running under, as a sheet flag letter: the live one, else the one set on this sheet, else the last lap's. */
	function clockFlag(real) {
		return liveFlagLetter() || (boot.canEdit ? state.flag : (real.length ? real[real.length - 1].flag : 'G'));
	}
	/**
	 * What each completed lap ran under, for the lap clock to rebuild its green laps from stored GPS after a reload
	 * (public/js/lap-sectors.js): { laps: [{ endMs, group, pit }], current: { group, pit } }, null before the sheet has drawn.
	 * A lap's pit is whether it was an out-lap, as the tick's is for the lap in progress.
	 */
	window.RWLapClockMarks = function () {
		if (!view.lastSummary) { return null; }
		var real = view.clockRows.filter(function (r) { return !r.predicted; });
		var laps = [];
		real.forEach(function (r, i) {
			var endMs = crossingMsOf(r);
			if (endMs !== null && endMs !== undefined) { laps.push({ endMs: endMs, group: FLAG_GROUP[r.flag] || 'green', pit: i > 0 && !!real[i - 1].isPit }); }
		});
		return { laps: laps, current: { group: FLAG_GROUP[clockFlag(real)] || 'green', pit: real.length > 0 && !!real[real.length - 1].isPit } };
	};
	function tickLapClock() {
		// Two views of the same clock: the line under the timeline with the
		// dot (where the car should be on this lap) and the label on the
		// timeline's now line ("L118 70s").
		var line = $('lap-clock');
		var bar = $('race-bar');
		var lbl = bar && bar.querySelector('.race-now-lbl');
		var expectEl = bar && bar.querySelector('.race-expect');
		if (!line && !lbl) { return; }
		if (line && !line.firstChild) {
			line.innerHTML = '<div class="lap-clock-line"><div class="lap-clock-dot"></div></div><div class="lap-clock-text"></div>';
		}
		var dot = line && line.querySelector('.lap-clock-dot');
		var text = line && line.querySelector('.lap-clock-text');
		var real = view.clockRows.filter(function (r) { return !r.predicted; });
		var flag = clockFlag(real);
		var expected = expectedLapMs(view.clockRows, flag);
		var from = lastCrossingMs(view.clockRows);
		var end = raceOverNow(view.clockRows);
		var over = end.over;
		if (S.raceOverChanged(end, state.raceOver)) {
			// The session ended (or started again) with no new lap to trigger a draw: draw the sheet again.
			state.raceOver = S.sessionEnded(end);
			setTimeout(render, 0);
		}
		var ended = S.sessionEnded(end);
		var retired = end.state === 'retired';
		if (!expected || !from || over) {
			// Only an ended session is "Finished" or "Retired"; the sheet's own clock only says it has run out.
			var overText = !over ? '' : (retired ? 'Retired' + (end.retiredLap !== null && end.retiredLap !== undefined ? ' on lap ' + end.retiredLap : '')
				: ended ? (mode() === 'race' ? 'Finished' : 'Session over') + ' (' + OVER_WHY[end.why] + ')'
				: 'Session over by the sheet\u2019s clock (' + OVER_WHY[end.why] + ')');
			if (window.RWLapSectors) { window.RWLapSectors.release(); }
			if (dot) { dot.style.left = '0%'; }
			if (line) { line.classList.remove('due'); }
			paintPaceFill(line, null, 'none');
			if (text) { text.textContent = over ? overText : 'Lap clock starts when the next lap is entered'; }
			if (bar) { bar.classList.remove('due'); }
			if (lbl) {
				lbl.textContent = retired ? 'RET' : (ended ? 'FIN' : '');
				lbl.title = over ? overText : 'The lap clock starts when the next lap is entered';
			}
			if (expectEl) { expectEl.textContent = over ? (ended && mode() === 'race' ? (retired ? 'retired' : 'finished') : 'session over') : ''; }
			return;
		}
		var group = FLAG_GROUP[flag] || 'green';
		var since = serverNow() - from;
		var frac = since / expected;
		var lapNo = (view.lastSummary ? view.lastSummary.lap : 0) + (flag === 'P' ? 0 : 1);
		var left = expected - since;
		var due = left >= 0 ? 'due in ' + Math.ceil(left / 1000) + 's' : 'overdue +' + Math.floor(-left / 1000) + 's';
		if (line) {
			line.classList.remove('flag-green', 'flag-yellow', 'flag-red', 'flag-black', 'flag-pace');
			line.classList.add('flag-' + group);
			dot.style.left = Math.max(0, Math.min(1, frac)) * 100 + '%';
			line.classList.toggle('due', frac >= 1);
			// By distance when the track has sectors and the car's GPS is fresh: the dot and the text are the sector bar's then.
			if (!(window.RWLapSectors && window.RWLapSectors.apply({ nowMs: serverNow(), group: group, pit: real.length > 0 && !!real[real.length - 1].isPit }))) {
				text.textContent = (flag === 'P' ? 'Pace lap' : 'Lap ' + lapNo) + ' ' + due + ' · expecting ' + fmt(expected) + ' (' + group + ')';
			}
		}
		if (line) { paintPaceFill(line, dot.style.left, paceToneNow(expected, group)); }
		if (bar) { bar.classList.toggle('due', since >= expected); }
		if (lbl) {
			lbl.textContent = (flag === 'P' ? 'P' : 'L' + lapNo) + ' ' + (left >= 0 ? Math.ceil(left / 1000) + 's' : '+' + Math.floor(-left / 1000) + 's');
			lbl.title = (flag === 'P' ? 'Pace lap' : 'Lap ' + lapNo) + ' ' + due + ' · expecting ' + fmt(expected) + ' (' + group + ')';
		}
		if (expectEl) { expectEl.textContent = 'next ' + fmt(expected) + ' ' + group; }
	}

	function ago(utc) {
		var t = RWTime.utcMs(utc);
		if (t === null) { return null; }
		return Math.max(0, Math.round((serverNow() - t) / 1000));
	}

	// One line: is the car's telemetry arriving, its last lap, and whether laps fill the log.
	function renderTelemetry() {
		var box = $('telemetry-status');
		var t = state.telemetry;
		if (!box || !t || t.hidden) { return; }
		var text;
		var stale = false;
		if (!t.car) {
			text = 'Telemetry: choose the car for this run sheet to use it.';
		} else if (!t.linked) {
			text = 'Telemetry: set the Podium device on ' + t.car + ' to use it.';
		} else if (!t.last_seen_at) {
			text = 'Telemetry: nothing received from ' + t.car + ' yet.';
		} else {
			var s = ago(t.last_seen_at);
			stale = s !== null && s > 60;
			text = 'Telemetry: ' + t.car;
			if (t.last_lap) {
				text += ', last lap ' + t.last_lap.lap_no + (t.last_lap.lap_ms ? ' ' + fmt(Number(t.last_lap.lap_ms)) : '');
			}
			text += s === null ? '.' : ', data ' + (s < 90 ? s + ' s' : (s < 5400 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h')) + ' ago.';
		}
		if (t.fill) { text += ' Filling the lap log.'; }
		if (t.no_official_lap !== null && t.no_official_lap !== undefined) { text += ' No official lap for #' + t.no_official_lap + ' yet: filling from telemetry.'; }
		if (t.held) { text += ' Waiting for official lap 1: ' + t.held + (t.held === 1 ? ' lap' : ' laps') + ' held.'; }
		if (t.pre_start) { text += ' Lap ' + t.pre_start.lap + ' is a pre-start lap (before the start at ' + flagTimeFmt.format(new Date(t.pre_start.start_ms)) + '): a pace row.'; }
		if (t.fuel_untrusted) {
			text += ' Fuel count not trusted (an outage or a data bridge restart): Dash used waits for the next refuel.';
			stale = true;
		}
		// The bridge's own alarm (e.g. the car is moving but no lap counted) outranks samples arriving.
		if (t.alarm) { text += ' Bridge: ' + t.alarm + '.'; stale = true; }
		if (t.second_bridge) { text += ' A second data bridge is sending for this car: ignored for fuel.'; }
		if (t.logger_import) { text += ' Logger data holds an import (' + t.logger_import + '), so it shows instead of live channels.'; }
		box.textContent = text;
		box.className = stale ? 'stale' : '';
		renderFuelCommands(t);
		// The light: green while data arrives, amber when it's quiet or not trusted.
		var light = $('light-telemetry');
		if (light) {
			var lit = !t.car || !t.linked || !t.last_seen_at ? (t.fill ? 'wait' : 'idle') : (stale ? 'wait' : 'ok');
			light.setAttribute('data-state', lit);
			light.setAttribute('data-detail', text.replace(/^Telemetry: /, ''));
		}
	}

	// ── Refuelled now / Undo last refuel ────────────────────────────────────
	// A press stores a command for the podium-tap bridge, which applies it to the
	// car's fuel counters and says so in its next report (about 30 s at most).
	// The sheet shows the latest one: waiting, applied, or why it failed.

	var FUEL_COMMAND_NAMES = { refuel: 'Refuelled now', undo: 'Undo last refuel' };

	function renderFuelCommands(t) {
		var box = $('fuel-command-status');
		if (!box) { return; }
		var c = t && t.fuel_commands && t.fuel_commands[0];
		if (!c) { box.textContent = ''; box.className = ''; box.hidden = true; return; }
		var s = ago(c.created_at);
		// Only a command still waiting, one that failed, or one applied in the last two minutes is news.
		box.hidden = c.status === 'applied' && s !== null && s > 120;
		var when = s === null ? '' : ' ' + (s < 90 ? s + ' s' : Math.round(s / 60) + ' min') + ' ago';
		var what = FUEL_COMMAND_NAMES[c.kind] || c.kind;
		box.textContent = c.status === 'pending' ? what + when + ': waiting for the bridge to apply it.'
			: c.status === 'applied' ? what + when + ': ' + (c.message || 'applied') + '.'
			: what + when + ' failed: ' + (c.message || 'not applied') + '.';
		box.className = 'fuel-cmd-status ' + (c.status === 'applied' ? '' : (c.status === 'failed' ? 'fuel-cmd-failed' : 'stale'));
	}

	// Each press carries a client id, and a timed-out one holds its button until a poll answers (public/js/fuel-press.js).
	var fuelPress = window.RWFuelPress.create({
		// seen: the newest command this page shows. One pressed meanwhile by someone else is asked about first.
		post: function (url, body) {
			var shown = (state.telemetry && state.telemetry.fuel_commands) || [];
			body.seen = shown.length && shown[0].id ? shown[0].id : null;
			var send = function (b) {
				return RW.postJSON(url, b).catch(function (err) {
					var c = err && err.status === 409 && err.data && err.data.conflicts && err.data.conflicts[0];
					if (!c) { throw err; }
					// Both answers end this press; "Use mine" sends it again as a new one, on purpose.
					RWConflictUI.show(null, c, { onMine: function () { send(CF.resolve(c, 'mine', b)).then(function (res) { if (res.telemetry) { state.telemetry = res.telemetry; } render(); }); } });
					var e = new Error('conflict');
					e.status = 409;
					e.data = { error: CF.text(c).who + '. Not sent again: answer the question on the screen.' };
					throw e;
				});
			};
			return send(body);
		},
		uuid: RW.uuid,
		setBusy: function (kind, busy) {
			Array.prototype.forEach.call(document.querySelectorAll('.fuel-cmd[data-kind="' + kind + '"]'), function (b) { b.disabled = busy; });
		},
		say: function (text) { window.alert(text); },
		onReply: function (res) {
			if (res.telemetry) { state.telemetry = res.telemetry; }
			render();
		}
	});
	window.RWFuelCmd.bind(document, {
		confirm: function (text) { return window.confirm(text); },
		press: function (kind, url) { fuelPress.press(kind, url); }
	});

	// ── Feed lights (telemetry, live timing) ────────────────────────────────
	// Each light is the sheet's switch for one source of lap times: filled dot
	// = on, hollow = off; the colour (data-state) is the connection. Pressing
	// it asks the server to switch; the reply carries the plan, so this screen
	// redraws at once and the others see it on their next poll.

	function paintLights() {
		var t = state.telemetry || {};
		[['light-telemetry', !!t.fill], ['light-timing', !!Number(state.plan && state.plan.timing_fill)]].forEach(function (pair) {
			var light = $(pair[0]);
			if (!light || light.getAttribute('data-busy') || light.getAttribute('data-unset')) { return; }
			light.setAttribute('data-on', pair[1] ? '1' : '0');
			// Telemetry shows how long ago its last data came; the other feed says on or off.
			var age = pair[0] === 'light-telemetry' && pair[1] && t.last_seen_at ? S.shortAge(ago(t.last_seen_at)) : '';
			var word = light.querySelector('.feed-word');
			if (word) { word.textContent = age || (pair[1] ? 'on' : 'off'); }
			var pop = $('pop-' + pair[0]);
			if (pop) {
				var onoff = pop.querySelector('.feed-onoff');
				if (onoff) { onoff.textContent = pair[1] ? 'ON' : 'OFF'; }
				var sw = pop.querySelector('.feed-switch');
				if (sw) { sw.textContent = pair[1] ? 'Turn off' : 'Turn on'; }
				pop.setAttribute('data-on', pair[1] ? '1' : '0');
			}
			feedLightTitle(light);
		});
	}

	/** Hover text: the source, on or off, its connection, and what a click does. */
	function feedLightTitle(light) {
		var on = light.getAttribute('data-on') === '1';
		var detail = light.getAttribute('data-detail') || '';
		light.title = light.getAttribute('data-label') + ' ' + (on ? 'on' : 'off') + (detail ? ': ' + detail : '') + '\nClick for detail' + (boot.canEdit ? ' and the switch' : '') + '.';
	}
	window.RW = window.RW || {};
	RW.feedLightTitle = feedLightTitle;
	// Official laps go to the server from the tab the server elected (field-timing.js asks).
	RW.timingWriter = function () { return !!(state.writer && state.writer.me); };
	RW.sheetClientId = clientId;

	/** Tell the other scripts on the page (field-timing.js) the sheet's settings changed. */
	function announcePlan() {
		if (state.plan) { document.dispatchEvent(new CustomEvent('rw:plan', { detail: state.plan })); }
	}

	function toggleFeed(sw) {
		var light = $(sw.getAttribute('data-light'));
		if (!light || light.getAttribute('data-busy')) { return; }
		var turnOn = light.getAttribute('data-on') !== '1';
		light.setAttribute('data-busy', '1');
		// Someone else switched it first: the server answers that it already is, and leaves a running fill alone.
		RW.postJSON(sw.getAttribute('data-url'), { fill: turnOn ? 1 : 0 })
			.then(function (res) {
				light.removeAttribute('data-busy');
				if (res.telemetry) { state.telemetry = res.telemetry; }
				if (res.plan) { state.plan = res.plan; }
				adoptRevision(res.revision);
				var ts = $('timing-status');
				if (ts && light.id === 'light-timing') { ts.textContent = res.message; ts.className = ''; }
				announcePlan();
				render();
			})
			.catch(function (err) {
				light.removeAttribute('data-busy');
				window.alert((err && err.data && err.data.error) || 'Couldn\u2019t switch ' + light.getAttribute('data-label').toLowerCase() + '. Check the connection.');
			});
	}
	Array.prototype.forEach.call(document.querySelectorAll('.feed-switch[data-url]'), function (sw) {
		sw.addEventListener('click', function () { toggleFeed(sw); });
	});

	// ── Popovers, the ⋯ menu and the problem chips ─────────────────────────
	// One popover open at a time. A feed dot or a problem chip opens its
	// source's popover under itself; a click anywhere else, or Escape, closes it.
	function closePops() {
		Array.prototype.forEach.call(document.querySelectorAll('.feed-pop'), function (p) { p.hidden = true; });
		Array.prototype.forEach.call(document.querySelectorAll('.feed-light, #menubtn'), function (b) { b.setAttribute('aria-expanded', 'false'); });
		var menu = $('menu');
		if (menu) { menu.classList.remove('open'); }
	}
	function openPop(id, anchor) {
		var pop = $(id);
		var wasOpen = pop && !pop.hidden;
		closePops();
		if (!pop || wasOpen) { return; }
		pop.hidden = false;
		var hdr = $('hdr').getBoundingClientRect();
		var a = anchor.getBoundingClientRect();
		pop.style.left = Math.max(0, Math.min(a.left - hdr.left, hdr.width - pop.offsetWidth)) + 'px';
		pop.style.top = (a.bottom - hdr.top + 6) + 'px';
		if (anchor.hasAttribute('aria-expanded')) { anchor.setAttribute('aria-expanded', 'true'); }
	}
	Array.prototype.forEach.call(document.querySelectorAll('.feed-light'), function (light) {
		light.addEventListener('click', function (e) { e.stopPropagation(); openPop(light.getAttribute('data-pop'), light); });
	});
	if ($('menubtn')) {
		$('menubtn').addEventListener('click', function (e) {
			e.stopPropagation();
			var menu = $('menu');
			var wasOpen = menu.classList.contains('open');
			closePops();
			menu.classList.toggle('open', !wasOpen);
			$('menubtn').setAttribute('aria-expanded', wasOpen ? 'false' : 'true');
		});
	}
	eachDocument(function (doc) {
		doc.addEventListener('click', function (e) {
			if (!e.target.closest('.feed-pop, .menu-pop')) { closePops(); }
		});
		doc.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closePops(); } });
	});
	// Starting tires: opens the tires panel under the header.
	if ($('menu-tires')) {
		$('menu-tires').addEventListener('click', function () {
			var panelBox = $('tires-panel');
			panelBox.hidden = !panelBox.hidden;
			state.tiresOpen = !panelBox.hidden;
			if (view.lastSummary) { renderTires(view.lastSummary); }
			closePops();
			if (!panelBox.hidden) { panelBox.scrollIntoView({ block: 'nearest' }); }
		});
	}

	// Mark car retired / Car back in the race: the plan's retired_lap and retired_at, for every sheet.
	function paintRetireItem() {
		var item = $('menu-retire');
		if (item) { item.textContent = retiredMark() ? 'Car back in the race' : 'Mark car retired\u2026'; }
	}
	if ($('menu-retire')) {
		$('menu-retire').addEventListener('click', function () {
			closePops();
			var body;
			if (retiredMark()) {
				if (!window.confirm('Put the car back in the race? The clock, the stop call and the forecast come back.')) { return; }
				body = { lap: null };
			} else {
				var real = view.sheetRows.filter(function (r) { return !r.predicted; });
				var lastLap = real.length ? real[real.length - 1].raceLap : 0;
				var typed = window.prompt('Retired on lap (default: the last lap):', String(lastLap));
				if (typed === null) { return; }
				var lap = typed.trim() === '' ? lastLap : Number(typed.trim());
				if (!Number.isInteger(lap) || lap < 0 || lap > 5000) { window.alert('A lap number, please.'); return; }
				body = { lap: lap };
			}
			body.base = { retired_lap: state.plan.retired_lap === null || state.plan.retired_lap === undefined ? null : Number(state.plan.retired_lap) };
			RWConflictUI.save(sheetPost, 'boxes', '/strategy/' + planId + '/retired', body, {
				format: function (path, v) { return v === null || v === undefined ? 'In the race' : 'Retired on lap ' + v; },
				theirs: function (c) { if (c.current) { state.plan = c.current; render(); } },
				done: function (res) {
					state.plan = res.plan;
					adoptRevision(res.revision);
					render();
				},
				fail: function () { window.alert('Could not save. Check the connection.'); }
			});
		});
	}

	// ── Pin the header ─────────────────────────────────────────────────────
	// ON keeps the whole header (strip, chips, panels, timeline) at the top of
	// the window while the laps scroll under it. The choice is kept per browser;
	// a phone has no room for it, so it is off there whatever was chosen.
	var PIN_KEY = 'rw-header-pinned';
	var phoneQuery = window.matchMedia ? window.matchMedia('(max-width: 760px)') : { matches: false };
	function pinWanted() { try { return localStorage.getItem(PIN_KEY) === '1'; } catch (e) { return false; } }
	function applyPin() {
		var on = pinWanted() && !phoneQuery.matches;
		document.body.classList.toggle('hdr-pinned', on);
		if ($('pinbtn')) { $('pinbtn').setAttribute('aria-pressed', on ? 'true' : 'false'); }
		var item = $('menu-pin');
		if (item) {
			item.textContent = phoneQuery.matches ? item.getAttribute('data-phone-note') : (on ? 'Unpin header' : 'Pin header');
			item.disabled = phoneQuery.matches;
		}
		var hdr = $('hdr');
		document.documentElement.style.setProperty('--hdr-h', on && hdr ? hdr.offsetHeight + 'px' : '0px');
		// A flag banner sticks at the top; the pinned header and the lap box sit below it, pinned or not.
		var ban = $('flag-banner');
		document.documentElement.style.setProperty('--ban-h', ban && !ban.hidden ? ban.offsetHeight + 'px' : '0px');
		// The lap entry line stays on screen under the lap box, pinned or not: the box gives up its height.
		var entry = $('lap-entry');
		document.documentElement.style.setProperty('--entry-h', entry && !entry.hidden ? entry.offsetHeight + 'px' : '0px');
		pinVisibility();
	}
	function togglePin() {
		try { localStorage.setItem(PIN_KEY, pinWanted() ? '0' : '1'); } catch (e) { /* private mode: lasts until reload */ }
		applyPin();
		closePops();
	}
	if ($('pinbtn')) { $('pinbtn').addEventListener('click', togglePin); }
	if ($('menu-pin')) { $('menu-pin').addEventListener('click', togglePin); }
	if (phoneQuery.addEventListener) { phoneQuery.addEventListener('change', applyPin); }
	if (window.ResizeObserver && $('hdr')) {
		var pinWatch = new ResizeObserver(applyPin);
		pinWatch.observe($('hdr'));
		if ($('flag-banner')) { pinWatch.observe($('flag-banner')); }
		if ($('lap-entry')) { pinWatch.observe($('lap-entry')); }
	}
	applyPin();

	// A live session is expected while this sheet's race is on (from half an hour before the green flag to half an hour after the flag).
	function sessionExpected() {
		var start = state.plan.race_start_at ? RWTime.utcMs(state.plan.race_start_at) : null;
		if (!start) { return false; }
		var now = serverNow();
		return now >= start - 1800000 && now <= start + Number(state.plan.race_length_ms || 0) + 1800000;
	}

	// A chip per problem (src/strategy-engine.js problemChips), under the strip.
	var chipSig = '';
	function renderProblems() {
		var row = $('problems');
		if (!row) { return; }
		var t = state.telemetry || {};
		var tel = $('light-telemetry');
		var tim = $('light-timing');
		var chips = S.problemChips({
			telemetry: {
				set: !!tel && !tel.hasAttribute('data-unset') && !t.hidden,
				on: !!t.fill,
				seenAgoS: t.last_seen_at ? ago(t.last_seen_at) : null,
				fuelUntrusted: !!t.fuel_untrusted,
				alarm: t.alarm || null,
				secondBridge: !!t.second_bridge,
				held: Number(t.held) || 0
			},
			timing: {
				set: !!tim && !tim.hasAttribute('data-unset'),
				on: !!tim && tim.getAttribute('data-on') === '1',
				state: tim ? tim.getAttribute('data-state') : 'idle',
				kind: tim ? tim.getAttribute('data-kind') : '',
				ageS: tim && tim.getAttribute('data-age') !== '' ? Number(tim.getAttribute('data-age')) : null,
				rejected: !!tim && tim.hasAttribute('data-reject'),
				note: tim ? (tim.getAttribute('data-note') || '') : '',
				expected: sessionExpected()
			}
		});
		state.chips = chips;
		var cmd = $('fuel-command-status');
		if (cmd && cmd.parentNode !== row) { row.appendChild(cmd); }
		var sig = chips.map(function (c) { return c.id + c.level + c.label; }).join('|');
		if (sig !== chipSig) {
			chipSig = sig;
			hub.publish('chips', chips);
			Array.prototype.forEach.call(row.querySelectorAll('.pchip'), function (n) { row.removeChild(n); });
			chips.forEach(function (c) {
				var wrap = document.createElement('span');
				wrap.className = 'pchip';
				var b = cell('button', '⚠ ' + c.label, c.level);
				b.type = 'button';
				b.addEventListener('click', function (e) { e.stopPropagation(); openPop(c.source === 'timing' ? 'pop-light-timing' : 'pop-light-telemetry', b); });
				wrap.appendChild(b);
				row.insertBefore(wrap, cmd || null);
			});
		}
		row.hidden = !chips.length && !(cmd && !cmd.hidden);
	}
	// Live timing's own script recolours its light; follow it.
	if ($('light-timing') && window.MutationObserver) {
		new MutationObserver(function () { safely('problems', renderProblems); paintPinned(); })
			.observe($('light-timing'), { attributes: true, attributeFilter: ['data-state', 'data-kind', 'data-age', 'data-reject', 'data-note'] });
	}

	// ── Race-control flags (Flagtronics via telemetry) ──────────────────────

	var flagTimeFmt = (function () {
		var opts = { hour: 'numeric', minute: '2-digit', second: '2-digit' };
		try {
			return new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: boot.zone || undefined }, opts));
		} catch (e) {
			return new Intl.DateTimeFormat('en-US', opts);   // a zone this browser doesn't know: its own
		}
	})();


	// What the banner shows (public/js/sheet-kit.js).
	var flagBannerItems = K.flagItems;

	function renderFlags() {
		renderFlagBanner();
	}

	function renderFlagBanner() {
		var box = $('flag-banner');
		if (!box) { return; }
		var t = state.telemetry;
		var items = flagBannerItems(t, serverNow());
		var seen = t && t.last_seen_at ? ago(t.last_seen_at) : null;
		var stale = seen !== null && seen > FLAG_STALE_S;
		// The same flags keep their elements, so an arrival animation plays once, not on every poll (tickFlags updates the times).
		var sig = JSON.stringify([stale, stale ? Math.round(seen / 60) : 0, items.map(function (it) { return [it.level, it.kind, it.state, it.label, it.since]; })]);
		if (box.getAttribute('data-sig') === sig) { return; }
		box.setAttribute('data-sig', sig);
		box.textContent = '';
		items.forEach(function (it) {
			var el = cell('div', null, 'fb fb-' + it.level + ' fb-' + it.kind + (it.state ? ' fb-' + it.state : ''));
			el.appendChild(cell('span', null, 'fb-cloth'));
			el.appendChild(cell('span', it.label, 'fb-label'));
			var time = cell('span', flagLen(it.since), 'fb-time');
			time.setAttribute('data-since', it.since);
			el.appendChild(time);
			box.appendChild(el);
		});
		if (items.length && stale) {
			box.appendChild(cell('div', 'No telemetry for ' + (seen < 5400 ? Math.round(seen / 60) + ' min' : Math.round(seen / 3600) + ' h') + ': flags as last seen.', 'fb-stale-note'));
		}
		box.classList.toggle('stale', stale);
		box.hidden = !items.length;
	}

	// Lengths count up between polls; ongoing ones stop counting once the data is stale.
	function flagsUntil() { return K.flagsUntil(state.telemetry, serverNow()); }
	// How long an ongoing flag has lasted: the one rule for the first draw and every tick.
	function flagLen(since) {
		return clockLen(flagsUntil() - Number(since));
	}
	function tickFlags() {
		var banner = $('flag-banner');
		if (!banner) { return; }
		banner.querySelectorAll('[data-since]').forEach(function (el) {
			el.textContent = flagLen(el.getAttribute('data-since'));
		});
	}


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

	// ── Inline editing ──────────────────────────────────────────────────────
	// Clicking a cell of the lap table edits that cell where it is. Saving goes
	// through queue(), the same outbox the lap entry form feeds, and the rules
	// (checks, messages, which fields a change touches) are in inline-edit.js.

	var FLAG_CHOICES = [['G', 'Green'], ['Y', 'Yellow'], ['GY', 'Green, then yellow'], ['YG', 'Yellow, then green'], ['R', 'Red flag'], ['B', 'Black flag'], ['P', 'Pace lap']];
	// open: the editor's cell {id, key, kind, seen, el, pop, error}. flash: the cell just saved.
	var inline = { open: null, flash: null, rendering: false };
	// Used dash as the editor opens it: the row's reading as the car's dash shows
	// it (anchored to typed readings, counted from the driver's reset), which is
	// what anybody types there. The cell itself shows it from the line.
	function shownDash(lap) {
		var r = sheetRow(lap.id);
		return r && r.dashReading !== null && r.dashReading !== undefined ? r.dashReading : null;
	}
	var inlineCtx = { parseMs: function (t) { return S.parseMs(t); }, toLitres: toLitres, numOrNull: numOrNull, fuel: fuel, shownDash: shownDash };
	var inlineText = { fmtMs: function (ms) { return fmt(ms); }, fuel: fuel, shownDash: shownDash };

	function colKey(c) {
		for (var k in COL) { if (COL[k] === c) { return k; } }
		return null;
	}
	function sheetRow(id) {
		for (var i = 0; i < view.sheetRows.length; i++) { if (view.sheetRows[i].id === id) { return view.sheetRows[i]; } }
		return null;
	}
	function cellEl(id, key) {
		var trs = $('sheet-body').querySelectorAll('tr[data-lap-id]');
		for (var i = 0; i < trs.length; i++) {
			if (trs[i].dataset.lapId === id) { return trs[i].querySelector('td[data-col="' + key + '"]'); }
		}
		return null;
	}

	// Applies one cell's new value to its lap and queues it: {error} when the
	// value is refused, else {saved} (false when nothing changed). `seen` is
	// what the browser had for the flag and pit tick when the editor opened.
	// `before` runs just ahead of the save, whose redraw must not see the editor.
	function saveCell(id, key, value, seen, before, opening) {
		var lap = find(id);
		if (!lap) {
			var ahead = sheetRow(id);
			return ahead && ahead.predicted && key === 'notes' ? savePlannedNote(ahead.seq, value, before, id) : { saved: false };
		}
		var res = IE.applyEdit(lap, key, value, inlineCtx, opening);
		if (res.error) { return { error: res.error }; }
		if (!res.changed) { return { saved: false }; }
		if (before) { before(); }
		inline.flash = { id: id, key: key };
		var sent = IE.withSeen(res.lap, seen || IE.seenOf(lap));
		if (seen && seen.base) { sent.opened = seen.base; }
		queue(sent);
		return { saved: true };
	}

	// A note on a lap with no row yet is saved at once, by lap number; it is not queued with the laps.
	// replaces (a moved editor, IE.movedNoteSave): the lap's row is there, and the
	// server merges the text into its notes in place of that planned text.
	function savePlannedNote(seq, value, before, id, replaces) {
		var text = String(value || '').trim().slice(0, 255);
		var onRow = replaces !== undefined;
		var was = onRow ? replaces : (state.planned[seq] || '');
		if (text === was) { return { saved: false }; }
		if (before) { before(); }
		inline.flash = { id: id, key: 'notes' };
		if (!onRow) {
			if (text) { state.planned[seq] = text; } else { delete state.planned[seq]; }
		}
		render();
		var undo = function () {
			if (!onRow) {
				if (was) { state.planned[seq] = was; } else { delete state.planned[seq]; }
			}
		};
		// base.note: the note as this page had it, so someone else's newer note is asked about, not overwritten.
		var body = onRow ? { seq: seq, note: text, replaces: replaces } : { seq: seq, note: text, base: { note: was || null } };
		body.client = clientId;
		typing.saved();
		RWConflictUI.save(sheetPost, 'laps', '/strategy/' + planId + '/planned-note', body, {
			held: function () { undo(); render(); },
			theirs: function (c) {
				if (c.current && c.current.note) { state.planned[seq] = c.current.note; } else { delete state.planned[seq]; }
				render();
			},
			done: function (res) {
				state.planned = res.planned_notes;
				adoptRevision(res.revision, !!res.appended);
				render();
			},
			fail: function () {
				undo();
				state.problem = 'Offline. That note was not saved.';
				render();
				poll();
			}
		});
		return { saved: true };
	}

	function dropInline() {
		var o = inline.open;
		inline.open = null;
		if (o && o.pop) { o.pop.remove(); }
	}

	// Closes the editor, saving a typed value first. Stays open, showing why, when the value is refused.
	function closeInline(save) {
		var o = inline.open;
		if (!o) { return true; }
		var moved = save && o.el && boot.canEdit && o.moved ? IE.movedNoteSave(o.moved, o.el.value) : null;
		var res = moved ? savePlannedNote(moved.seq, moved.note, dropInline, o.id, moved.replaces)
			: (save && o.el && boot.canEdit ? saveCell(o.id, o.key, o.el.value, o.seen, dropInline, o.opening) : { saved: false });
		if (res.error) {
			o.error = res.error;
			paintInlineError();
			return false;
		}
		if (!res.saved) {
			dropInline();
			render();
		}
		return true;
	}

	function paintInlineError() {
		var o = inline.open;
		var td = o && cellEl(o.id, o.key);
		if (!td) { return; }
		td.classList.toggle('ie-error', !!o.error);
		var msg = td.querySelector('.ie-msg');
		if (msg) { msg.remove(); }
		if (o.error) {
			msg = cell('div', o.error, 'ie-msg');
			msg.setAttribute('role', 'alert');
			td.appendChild(msg);
		}
	}

	function openInline(id, key, kind) {
		if (!closeInline(true)) { return; }
		var lap = find(id) || sheetRow(id);
		if (!lap) { return; }
		inline.open = { id: id, key: key, kind: kind, seen: openedSeen(lap), el: null, pop: null, error: '' };
		render();
		focusInline(true);
	}

	function editNext(dir) {
		var o = inline.open;
		var row = o && sheetRow(o.id);
		var to = row ? IE.nextCell(window.RWLayout ? RWLayout.keysShown(view.cols.map(colKey)) : view.cols.map(colKey), view.sheetRows, o.id, o.key, dir) : null;
		if (!closeInline(true)) { return; }
		if (to) { openInline(to.id, to.key, IE.kindOf(to.key, sheetRow(to.id))); }
	}

	function onEditorKey(e) {
		if (e.key === 'Escape') {
			e.preventDefault();
			dropInline();
			render();
		} else if (e.key === 'Tab') {
			e.preventDefault();
			editNext(e.shiftKey ? -1 : 1);
		} else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
			e.preventDefault();
			closeInline(true);
		}
	}

	// Builds the editor into the cell the redraw just made. The input element is
	// kept across redraws, so a half-typed value survives a live update.
	var DASH_EDIT_HINT = 'Dash used (' + U.fuel + '): as the dash shows, since the driver\u2019s reset';
	function mountInline(td, r) {
		var o = inline.open;
		var lap = find(r.id) || r;
		td.classList.add('ie-active');
		if (o.kind === 'flag' || o.kind === 'pit') {
			if (!o.pop) { o.pop = buildPopover(o, lap); }
			placePopover(o, td);
			if (o.kind === 'pit') { syncPitBoxes(o, lap); }
		} else {
			if (!o.el) { o.el = buildInput(o, lap); o.opening = o.el.value; }
			td.textContent = '';
			td.appendChild(o.el);
			if (o.key === 'usedDash') {
				// The cell shows Used dash from the line; the editor takes the dash's own number.
				td.appendChild(cell('div', DASH_EDIT_HINT, 'ie-hint'));
			}
			if (o.count) { td.appendChild(o.count); paintNoteCount(o); }
			fitTextarea(o.el);
		}
		if (o.error) { paintInlineError(); }
	}

	// The Used dash editor's hint, once the table is in the page: kept inside
	// the box that clips it (the scrolling lap list, or the page), a cell near
	// its right edge pulling the hint left.
	function placeDashHint(root) {
		var hint = root.querySelector('.ie-hint');
		if (!hint) { return; }
		var td = hint.parentNode;
		var clip = td.parentNode;
		while (clip && clip !== document.body) {
			var st = getComputedStyle(clip);
			if (st.overflowX !== 'visible' || st.overflowY !== 'visible') { break; }
			clip = clip.parentNode;
		}
		var box = clip && clip !== document.body ? clip.getBoundingClientRect() : { left: 0, right: document.documentElement.clientWidth };
		hint.style.left = '';
		var over = hint.getBoundingClientRect().right - (box.right - 4);
		if (over > 0) { hint.style.left = -Math.max(0, Math.min(over, td.getBoundingClientRect().left - box.left - 4)) + 'px'; }
	}

	// Near the notes limit, how many characters are left to type (IE.noteLeft).
	function paintNoteCount(o) {
		if (!o.count || !o.el) { return; }
		var row = sheetRow(o.id);
		var left = IE.noteLeft(o.el.value, o.moved, !!(row && row.predicted));
		o.count.hidden = left > 30;
		o.count.textContent = left > 0 ? left + ' left' : 'Limit reached';
	}

	function fitTextarea(el) {
		if (el.tagName !== 'TEXTAREA') { return; }
		el.style.height = 'auto';
		el.style.height = el.scrollHeight + 'px';
	}

	function buildInput(o, lap) {
		var el;
		if (o.kind === 'driver') {
			el = document.createElement('select');
			el.appendChild(cell('option', '—'));
			el.lastChild.value = '';
			boot.drivers.forEach(function (d) {
				var opt = cell('option', d.name + (d.roster ? '' : ' (not on roster)'));
				opt.value = d.id;
				el.appendChild(opt);
			});
			el.value = IE.initialText(lap, 'driver', inlineText);
			// A pick with the mouse or a finger is the whole edit. Arrow keys on a closed
			// select also fire change on every step; those wait for Enter, Tab or leaving.
			el.addEventListener('keydown', function () { el.dataset.keyed = '1'; });
			el.addEventListener('pointerdown', function () { delete el.dataset.keyed; });
			el.addEventListener('change', function () { if (!el.dataset.keyed) { closeInline(true); } });
		} else {
			// Notes wrap onto further lines, so the editor grows in height, never in width.
			el = document.createElement(o.key === 'notes' ? 'textarea' : 'input');
			if (o.key === 'notes') {
				el.rows = 1;
				// A real lap's cell is the whole notes; a forecast lap's note is one typed piece.
				el.maxLength = lap.predicted ? IE.NOTE_TYPED_MAX : IE.NOTE_ROW_MAX;
				o.count = cell('div', '', 'ie-count');
				o.count.hidden = true;
			} else { el.type = 'text'; }
			el.value = IE.initialText(lap, o.key, inlineText);
			if (o.kind === 'fuel') { el.inputMode = 'decimal'; }
			el.setAttribute('enterkeyhint', 'done');
			el.autocomplete = 'off';
			el.spellcheck = false;
			el.addEventListener('input', function () {
				if (o.error) { o.error = ''; paintInlineError(); }
				fitTextarea(el);
				paintNoteCount(o);
			});
		}
		el.className = 'ie-input ie-' + o.key;
		el.setAttribute('aria-label', o.key === 'usedDash' ? DASH_EDIT_HINT : o.key);
		el.addEventListener('keydown', onEditorKey);
		el.addEventListener('blur', function () {
			// A redraw takes the element out and puts it back; only a real move away saves.
			setTimeout(function () {
				if (inline.open && inline.open.el === el && !inline.rendering && !focusIn(el)) { closeInline(true); }
			}, 0);
		});
		return el;
	}

	// Flag buttons and the pit/full-tank ticks sit in a small popover under the cell.
	function buildPopover(o, lap) {
		var pop = document.createElement('div');
		pop.className = 'ie-pop';
		pop.setAttribute('role', 'group');
		if (o.kind === 'flag') {
			FLAG_CHOICES.forEach(function (c) {
				var b = cell('button', c[0], 'ie-flag-btn');
				b.type = 'button';
				b.title = c[1];
				b.setAttribute('aria-pressed', lap.flag === c[0] ? 'true' : 'false');
				b.addEventListener('click', function () {
					if (!saveCell(o.id, 'flag', c[0], o.seen, dropInline).saved) {
						dropInline();
						render();
					}
				});
				pop.appendChild(b);
			});
		} else {
			[['is_pit', 'Pit stop'], ['full_tank', 'Full tank']].forEach(function (c) {
				var label = document.createElement('label');
				var box = document.createElement('input');
				box.type = 'checkbox';
				box.dataset.field = c[0];
				box.addEventListener('change', function () {
					var on = pop.querySelector('[data-field=is_pit]').checked;
					var full = pop.querySelector('[data-field=full_tank]').checked;
					saveCell(o.id, 'pit', { is_pit: on, full_tank: full }, o.seen);
				});
				label.appendChild(box);
				label.appendChild(document.createTextNode(' ' + c[1]));
				pop.appendChild(label);
			});
		}
		pop.addEventListener('keydown', onEditorKey);
		pop.addEventListener('focusout', function () {
			setTimeout(function () {
				if (inline.open && inline.open.pop === pop && !inline.rendering && !focusIn(pop)) { dropInline(); render(); }
			}, 0);
		});
		return pop;
	}
	function syncPitBoxes(o, lap) {
		var on = !!Number(lap.is_pit);
		o.pop.querySelector('[data-field=is_pit]').checked = on;
		var full = o.pop.querySelector('[data-field=full_tank]');
		full.checked = !!Number(lap.full_tank);
		full.disabled = !on;
	}
	// Placed in the cell's own document and window (a popped-out lap list is in another).
	function placePopover(o, td) {
		var pop = o.pop;
		var doc = td.ownerDocument, win = doc.defaultView || window;
		if (pop.parentNode !== doc.body) { doc.body.appendChild(pop); }
		var box = td.getBoundingClientRect();
		pop.style.left = Math.max(4, Math.min(box.left, win.innerWidth - pop.offsetWidth - 4)) + 'px';
		var below = box.bottom + 2;
		pop.style.top = (below + pop.offsetHeight > win.innerHeight && box.top > pop.offsetHeight ? box.top - pop.offsetHeight - 2 : below) + 'px';
	}

	function inlineCaret() {
		var o = inline.open;
		var el = o && o.el;
		if (!el || !focusIn(el)) { return null; }
		return { start: el.selectionStart, end: el.selectionEnd };
	}
	// After a redraw: focus is back where it was, with the same part of the text selected.
	function restoreInline(caret) {
		var o = inline.open;
		if (!o) { return; }
		// The cell was built off the page, where a textarea has no height to fit to: fit it now it is placed.
		if (o.el && o.el.isConnected) { fitTextarea(o.el); }
		var td = o.pop && cellEl(o.id, o.key);
		if (td) { placePopover(o, td); }
		if (caret && o.el && o.el.isConnected) {
			o.el.focus();
			if (caret.start !== undefined && caret.start !== null) {
				try { o.el.setSelectionRange(caret.start, caret.end); } catch (e) { /* select has no caret */ }
			}
		}
	}
	function focusInline(select) {
		var o = inline.open;
		if (!o) { return; }
		if (o.el) {
			o.el.focus();
			if (select && o.el.select) { o.el.select(); }
		} else if (o.pop) {
			var first = o.pop.querySelector('[aria-pressed=true]') || o.pop.querySelector('button, input');
			if (first) { first.focus(); }
		}
	}

	$('sheet-body').addEventListener('click', function (e) {
		var td = e.target.closest ? e.target.closest('td[data-col]') : null;
		var id = td && td.parentNode.dataset.lapId;
		if (!id || !boot.canEdit) { return; }
		var key = td.dataset.col;
		var row = sheetRow(id);
		var kind = row && IE.kindOf(key, row);
		if (!kind) { return; }
		// The tick saves itself on change; a click beside it toggles it.
		if (kind === 'toggle') {
			if (e.target.type !== 'checkbox') { saveCell(id, 'incl', !!row.excluded); }
			return;
		}
		if (inline.open && inline.open.id === id && inline.open.key === key) { return; }
		if (kind === 'form') {
			if (closeInline(true)) { startEdit(id); }
			return;
		}
		openInline(id, key, kind);
	});
	['sheet-body'].forEach(function (id) {
		var wrap = $(id).closest('.sheet-wrap');
		if (wrap) { wrap.addEventListener('scroll', function () {
			var o = inline.open;
			if (o && o.pop) { var td = cellEl(o.id, o.key); if (td) { placePopover(o, td); } }
		}); }
	});

	// ── Server: sync, poll, control ─────────────────────────────────────────

	function strip(lap) {
		var copy = Object.assign({}, lap);
		delete copy._v;
		return copy;
	}

	// Best lap and measured fuel per lap, as in the Stats table, sent with each
	// lap save so the car's history can show them.
	function summary() {
		try {
			var o = S.stats(state.plan, merged()).overall;
			return { best_ms: o.bestMs, avg_green_ms: o.avgGreenMs, fuel_per_lap_l: o.fuelPerLap, fuel_laps: o.fuelLaps };
		} catch (e) {
			return null;
		}
	}

	// Stored summary out of date (sheet made before it was kept, or settings
	// changed the fuel sums)? Send it once; lap saves keep it current after that.
	var summarySent = null;
	function checkSummary() {
		if (!boot.canEdit || Object.keys(state.outbox).length) { return; }
		var now = summary();
		if (!now) { return; }
		var p = state.plan;
		var same = function (a, b, tol) { return (a === null || a === undefined) ? (b === null || b === undefined) : (b !== null && b !== undefined && Math.abs(a - b) <= tol); };
		var stored = function (v) { return v === null || v === undefined || v === '' ? null : Number(v); };
		if (same(now.best_ms, stored(p.summary_best_ms), 0.5) && same(now.avg_green_ms, stored(p.summary_avg_green_ms), 0.5) && same(now.fuel_per_lap_l, stored(p.summary_fuel_per_lap_l), 0.0001)) { return; }
		var key = JSON.stringify(now);
		if (summarySent === key) { return; }
		summarySent = key;
		// rev: the sheet as worked out; the server keeps it only while that is still the sheet's revision.
		RW.postJSON('/strategy/' + planId + '/summary', { summary: now, rev: state.revision }).then(function (res) {
			if (!res.kept) { summarySent = null; return; }
			p.summary_best_ms = now.best_ms;
			p.summary_avg_green_ms = now.avg_green_ms;
			p.summary_fuel_per_lap_l = now.fuel_per_lap_l;
		}).catch(function () { summarySent = null; });
	}

	// A big batch of laps on a slow link takes longer than a poll; a resend is harmless (laps are stored by id).
	var LAPS_TIMEOUT_MS = 60000;

	function sync() {
		var before = Object.keys(state.outbox).length;
		saveOutbox();
		if (Object.keys(state.outbox).length !== before) { render(); }
		// A lap waiting for an answer to a conflict is not sent until it gets one.
		var ids = Object.keys(state.outbox).filter(function (id) { return !state.conflicts[id]; });
		if (!ids.length || state.syncing || !boot.canEdit) {
			renderControl();
			return;
		}
		state.syncing = true;
		var sent = {};
		var bodies = {};
		ids.forEach(function (id) { sent[id] = state.outbox[id]._v; bodies[id] = strip(state.outbox[id]); });
		typing.saved();
		RW.postJSON('/strategy/' + planId + '/laps', { laps: ids.map(function (id) { return strip(state.outbox[id]); }), summary: summary(), summary_rev: state.revision, client: clientId }, { timeoutMs: LAPS_TIMEOUT_MS })
			.then(function (res) {
				// Laps sent unchanged since leave the outbox; one edited again meanwhile is rebased on what landed
				// (or moved to the row it merged into), so it doesn't clash with this tab's own save.
				var settled = CF.settleLaps(state.outbox, res, sent, bodies, LAP_BASE);
				state.outbox = settled.outbox;
				Object.keys(settled.server).forEach(function (id) {
					if (settled.server[id] === null) { delete state.server[id]; } else { state.server[id] = settled.server[id]; }
				});
				(res.rejected || []).forEach(function (id) { delete state.outbox[id]; });
				// Rows telemetry had added for laps just sent: the sent laps replaced them.
				(res.absorbed || []).forEach(function (id) { delete state.server[id]; });
				var mergedInto = res.merged_into || {};
				(res.conflicts || []).forEach(holdLap);
				adoptRevision(res.revision, (res.absorbed || []).length > 0 || Object.keys(mergedInto).length > 0 || (res.conflicts || []).length > 0);
				state.problem = null;
				state.offline = false;
			})
			.catch(function (err) {
				if (err.status === 401) {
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
				publishConn();
				render();
			});
	}

	/**
	 * A lap the server refused because someone else changed the same field (or logged the same lap): held in
	 * the outbox, not sent again, with the question in the Lap list. "Use mine" sends it again over theirs;
	 * "Keep theirs" drops it and takes their row.
	 */
	function holdLap(c) {
		var id = c.sent_id || c.record.id;
		var lap = state.outbox[id];
		if (!lap) { return; }
		state.conflicts[id] = c;
		RWConflictUI.show('laps', c, {
			format: function (path, v) {
				if (v === null || v === undefined || v === '') { return '(blank)'; }
				if (path === 'lap_ms') { return fmt(Number(v)); }
				if (/_l$/.test(path)) { return fuel(Number(v)) + ' ' + U.fuel; }
				if (path === 'driver_person_id') { return driverNames[v] || 'Another driver'; }
				if (/^(is_pit|full_tank|fuel_save|excluded|deleted)$/.test(path)) { return Number(v) ? 'Yes' : 'No'; }
				return typeof v === 'object' ? JSON.stringify(v) : String(v);
			},
			onMine: function () {
				var again = CF.resolve(c, 'mine', state.outbox[id] || lap);
				delete state.conflicts[id];
				delete state.outbox[id];
				again._v = Date.now() + Math.random();
				state.outbox[again.id] = again;
				saveOutbox();
				render();
				sync();
			},
			onTheirs: function () {
				delete state.conflicts[id];
				delete state.outbox[id];
				if (c.current && c.current.id) {
					if (c.current.deleted) { delete state.server[c.current.id]; } else { state.server[c.current.id] = c.current; }
				}
				saveOutbox();
				render();
				poll();
			}
		});
	}

	/** The connection to RaceWorks, for the control screen's alert strip ("conn"): offline, and why. */
	function publishConn() {
		hub.publish('conn', { offline: !!state.offline, problem: state.problem || null });
	}

	function poll() {
		var asked = Date.now();
		// Live logger values: ask only for laps after the newest we have, for the columns we show.
		var lg = state.plan && state.plan.logger;
		var loggerQs = lg && lg.live ? '&logger_after=' + (lg.cursor || 0) + '&logger_cols=' + encodeURIComponent((state.plan.data_columns || []).join('\n')) : '';
		// Who this tab is, where it is typing, and whether it has a live official-timing feed (the writer lease).
		var feed = RW.timingFeedLive && RW.timingFeedLive() ? '&feed=1' : '';
		var editing = typing.param();
		RW.getJSON('/strategy/' + planId + '/state?rev=' + state.revision + '&client=' + clientId + (editing ? '&editing=' + encodeURIComponent(editing) : '') + feed + loggerQs)
			.then(function (res) {
				if (res.nowMs) {
					// Assume the server read its clock halfway through the round trip.
					state.clockOffset = res.nowMs - (asked + Date.now()) / 2;
				}
				if (res.runs) { state.runs = res.runs; }
				if (res.planned_notes) { state.planned = res.planned_notes; }
				state.presence = res.presence || [];
				state.writer = res.writer || null;
				// Every poll, not only those that redraw: someone starting or stopping typing changes no revision.
				safely('presence', paintPresence);
				if (res.telemetry) {
					state.telemetry = res.telemetry;
					fuelPress.seen(res.telemetry.fuel_commands || [], asked);
				}
				if (res.stream) { document.dispatchEvent(new CustomEvent('rw:stream', { detail: res.stream })); }
				if (res.laps && res.revision >= state.revision) {
					state.server = {};
					res.laps.forEach(function (l) { state.server[l.id] = l; });
					var had = state.plan && state.plan.logger;
					var got = res.plan.logger;
					if (got && got.live && got.since > 0 && had && had.live) {
						got.byTelemetry = Object.assign({}, had.byTelemetry, got.byTelemetry);
					}
					var wasTiming = state.plan && state.plan.timing_fill;
					state.plan = res.plan;
					state.revision = res.revision;
					if (Number(wasTiming) !== Number(res.plan.timing_fill)) { announcePlan(); }
				}
				state.offline = false;
				if (state.problem && state.problem.indexOf('Offline') === 0) { state.problem = null; }
				publishConn();
				render();
				sync();
			})
			.catch(function () {
				state.offline = true;
				publishConn();
				renderControl();
			});
	}

	// ── CSV of the calculated sheet ─────────────────────────────────────────

	$('download-csv').addEventListener('click', function () {
		var rows = S.compute(state.plan, merged()).rows;
		var quote = function (v) {
			var s = String(v === null || v === undefined ? '' : v);
			return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
		};
		var lines = [view.cols.map(function (c) { return quote(c[0]); }).join(',')];
		rows.forEach(function (r) { lines.push(view.cols.map(function (c) { return quote(c[1](r)); }).join(',')); });
		var blob = new Blob([lines.join('\n')], { type: 'text/csv' });
		var a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = (state.plan.name || 'strategy') + '.csv';
		document.body.appendChild(a);
		a.click();
		a.remove();
	});

	// ── The windows this file draws (public/js/sheet-windows.js) ───────────
	// Their drawing lives here with the sheet's state; opening one redraws the
	// sheet, since some (the timeline, the lap list) lay out by their size.
	var redrawQueued = false;
	function redrawSoon() {
		if (redrawQueued) { return; }
		redrawQueued = true;
		setTimeout(function () { redrawQueued = false; render(); }, 0);
	}
	var ALL_MODES = ['race', 'practice', 'qualifying'];
	[
		['boxes', 'Summary', ALL_MODES, false, 'hdr'],
		['timeline', 'Timeline', ALL_MODES, false, 'hdr'],
		['lap-clock', 'Lap clock', ALL_MODES, false, 'hdr'],
		['laps', 'Lap list', ALL_MODES, true, ''],
		['tires', 'Tires', ALL_MODES, false, ''],
		['runs', 'Practice runs', ['practice'], true, ''],
		['fuel-plan', 'Fuel plan', ALL_MODES, true, ''],
		['pressures', 'Tire pressures', ALL_MODES, true, '']
	].forEach(function (w) {
		var draw = redrawSoon;
		// The long page opens the Tires panel from its menu; in a window it is simply open.
		if (w[0] === 'tires' && document.getElementById('screen-dock')) {
			draw = function (el) { el.hidden = false; state.tiresOpen = true; redrawSoon(); };
		}
		window.RWWindows.register({ id: w[0], title: w[1], modes: w[2], entry: w[3], wrap: w[4], render: draw });
	});

	// ── Start ───────────────────────────────────────────────────────────────

	fillDrivers();
	fillTireSet();
	render();
	sync();
	(function loop() {
		poll();
		setTimeout(loop, POLL_MS);
	})();
	setInterval(function () { safely('lap clock', tickLapClock); }, 250);
	setInterval(function () { safely('flags', tickFlags); }, 1000);
	setInterval(function () { safely('stop time', tickStopTime); }, 1000);
	setInterval(function () { safely('pinned line', paintPinned); }, 1000);
	setInterval(sync, 5000);
	// Stay "live" to the sheet's other tabs, and take over laps a closed tab left unsent.
	setInterval(function () {
		var before = Object.keys(state.outbox).length;
		state.outbox = outboxStore.adopt(state.outbox);
		saveOutbox();
		if (Object.keys(state.outbox).length !== before) { render(); sync(); }
	}, 30000);
	window.addEventListener('online', sync);
})();
