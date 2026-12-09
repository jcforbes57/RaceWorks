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

	// ── Columns of the lap table (public/js/sheet-columns.js) ───────────────
	var columns = window.RWSheetColumns.create({
		S: S, K: K, U: U, state: state, mode: mode,
		thresholds: function () { return view.lastSummary && view.lastSummary.thresholds; }
	});
	var COL = columns.COL, buildCols = columns.buildCols, fuelBand = columns.fuelBand, lapsBand = columns.lapsBand;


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
		focusIn: focusIn, redrawBlocked: redrawBlocked, holdFields: holdFields, poll: poll,
		lapsBand: lapsBand,
		fuelBand: fuelBand, COL: COL,
		sync: sync
	};

	// What the race is doing now: public/js/sheet-race.js
	Object.assign(P, window.RWSheetParts.race(P));
	function isOnScreen() { return P.isOnScreen.apply(null, arguments); }
	var FLAG_GROUP = P.FLAG_GROUP;
	function expectedLapMs() { return P.expectedLapMs.apply(null, arguments); }
	function greenFlagMs() { return P.greenFlagMs.apply(null, arguments); }
	function lastCrossingMs() { return P.lastCrossingMs.apply(null, arguments); }
	function crossingMsOf() { return P.crossingMsOf.apply(null, arguments); }
	function liveFlagLetter() { return P.liveFlagLetter.apply(null, arguments); }
	function noteOfficialEnd() { return P.noteOfficialEnd.apply(null, arguments); }
	var OVER_WHY = P.OVER_WHY;
	function retiredMark() { return P.retiredMark.apply(null, arguments); }
	function raceOverNow() { return P.raceOverNow.apply(null, arguments); }
	function pnum() { return P.pnum.apply(null, arguments); }
	function ago() { return P.ago.apply(null, arguments); }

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
	// Figures the read-out, timeline and pinned line share: public/js/sheet-figures.js
	Object.assign(P, window.RWSheetParts.figures(P));
	function officialParts() { return P.officialParts.apply(null, arguments); }
	function clockOfDay() { return P.clockOfDay.apply(null, arguments); }
	function stopEstimate() { return P.stopEstimate.apply(null, arguments); }
	function stopTimeParts() { return P.stopTimeParts.apply(null, arguments); }
	function stopsNote() { return P.stopsNote.apply(null, arguments); }
	function paceEstTip() { return P.paceEstTip.apply(null, arguments); }
	function driveParts() { return P.driveParts.apply(null, arguments); }
	function driveStopNote() { return P.driveStopNote.apply(null, arguments); }
	function liveFuelNow() { return P.liveFuelNow.apply(null, arguments); }
	function raceClockParts() { return P.raceClockParts.apply(null, arguments); }
	function finishInfo() { return P.finishInfo.apply(null, arguments); }

	// The Summary window: read-out and race cards: public/js/windows/summary.js
	Object.assign(P, window.RWSheetParts.summary(P));
	function tickStopTime() { return P.tickStopTime.apply(null, arguments); }
	function renderReadout() { return P.renderReadout.apply(null, arguments); }

	// The pinned line: public/js/sheet-pinned.js
	Object.assign(P, window.RWSheetParts.pinned(P));
	function paintPinned() { return P.paintPinned.apply(null, arguments); }
	function pinVisibility() { return P.pinVisibility.apply(null, arguments); }

	// The Tires window: public/js/windows/tires.js
	Object.assign(P, window.RWSheetParts.tires(P));
	function renderTires() { return P.renderTires.apply(null, arguments); }
	function labelled() { return P.labelled.apply(null, arguments); }

	// The Timeline window: public/js/windows/timeline.js
	Object.assign(P, window.RWSheetParts.timeline(P));
	function renderBar() { return P.renderBar.apply(null, arguments); }

	// Practice run records: public/js/sheet-run-records.js
	Object.assign(P, window.RWSheetParts.runRecords(P));
	function runKey() { return P.runKey.apply(null, arguments); }
	function runRecord() { return P.runRecord.apply(null, arguments); }
	function legacyRun() { return P.legacyRun.apply(null, arguments); }
	function markSaved() { return P.markSaved.apply(null, arguments); }
	function savedNote() { return P.savedNote.apply(null, arguments); }
	function readInput() { return P.readInput.apply(null, arguments); }
	function setPath() { return P.setPath.apply(null, arguments); }
	function saveRunInputs() { return P.saveRunInputs.apply(null, arguments); }

	// The Practice runs window: public/js/windows/runs.js
	Object.assign(P, window.RWSheetParts.runs(P));
	function runHeadRow() { return P.runHeadRow.apply(null, arguments); }
	function renderRunPanel() { return P.renderRunPanel.apply(null, arguments); }

	// The Fuel plan window: public/js/windows/fuel-plan.js
	Object.assign(P, window.RWSheetParts.fuelPlan(P));
	function renderFuelPlan() { return P.renderFuelPlan.apply(null, arguments); }

	// The Tire pressures window: public/js/windows/pressures.js
	Object.assign(P, window.RWSheetParts.pressures(P));
	function renderPressures() { return P.renderPressures.apply(null, arguments); }

	// The Lap clock window: public/js/windows/lap-clock.js
	Object.assign(P, window.RWSheetParts.lapClock(P));
	function renderLapClock() { return P.renderLapClock.apply(null, arguments); }
	function tickLapClock() { return P.tickLapClock.apply(null, arguments); }

	// The flag banner: public/js/sheet-flags.js
	Object.assign(P, window.RWSheetParts.flags(P));
	var flagTimeFmt = P.flagTimeFmt;
	function renderFlags() { return P.renderFlags.apply(null, arguments); }
	function tickFlags() { return P.tickFlags.apply(null, arguments); }

	// The top bar: telemetry line, feed lights, menu, pin, problem chips: public/js/sheet-bar.js
	Object.assign(P, window.RWSheetParts.bar(P));
	function renderTelemetry() { return P.renderTelemetry.apply(null, arguments); }
	var fuelPress = P.fuelPress;
	function paintLights() { return P.paintLights.apply(null, arguments); }
	function announcePlan() { return P.announcePlan.apply(null, arguments); }
	function paintRetireItem() { return P.paintRetireItem.apply(null, arguments); }
	function renderProblems() { return P.renderProblems.apply(null, arguments); }

	// Editing a lap in its cell: public/js/sheet-inline.js
	Object.assign(P, window.RWSheetParts.inline(P));
	var inline = P.inline;
	var inlineText = P.inlineText;
	function colKey() { return P.colKey.apply(null, arguments); }
	function saveCell() { return P.saveCell.apply(null, arguments); }
	function savePlannedNote() { return P.savePlannedNote.apply(null, arguments); }
	function dropInline() { return P.dropInline.apply(null, arguments); }
	function mountInline() { return P.mountInline.apply(null, arguments); }
	function placeDashHint() { return P.placeDashHint.apply(null, arguments); }
	function paintNoteCount() { return P.paintNoteCount.apply(null, arguments); }
	function inlineCaret() { return P.inlineCaret.apply(null, arguments); }
	function restoreInline() { return P.restoreInline.apply(null, arguments); }

	// The lap entry form: public/js/lap-entry.js
	Object.assign(P, window.RWSheetParts.lapEntry(P));
	function labelSubmit() { return P.labelSubmit.apply(null, arguments); }
	function renderControl() { return P.renderControl.apply(null, arguments); }
	function fillDrivers() { return P.fillDrivers.apply(null, arguments); }
	function fillTireSet() { return P.fillTireSet.apply(null, arguments); }
	var LAP_BASE = P.LAP_BASE;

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
		var blob = new Blob([window.RWSheetColumns.csv(view.cols, rows)], { type: 'text/csv' });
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
