/*
 * sheet-sync.js: keeping the sheet and RaceWorks in step: the outbox's laps sent (sync), everyone's changes polled
 * (poll), the summary kept current, held laps, and the connection published on the hub ("conn"). A part of the run sheet
 * (strategy.js builds it with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.sync = function (P) {
	'use strict';
	var S = P.S;
	var RW = P.RW;
	var boot = P.boot;
	var planId = P.planId;
	var U = P.U;
	var CF = P.CF;
	var clientId = P.clientId;
	var typing = P.typing;
	var driverNames = P.driverNames;
	var fmt = P.fmt;
	var fuel = P.fuel;
	var state = P.state;
	var hub = P.hub;
	var adoptRevision = P.adoptRevision;
	var merged = P.merged;
	var saveOutbox = P.saveOutbox;
	var safely = P.safely;
	var render = P.render;
	var paintPresence = P.paintPresence;
	var announcePlan = P.announcePlan;
	var fuelPress = P.fuelPress;
	var LAP_BASE = P.LAP_BASE;
	var renderControl = P.renderControl;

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

	return {
		checkSummary: checkSummary,
		sync: sync,
		poll: poll
	};
};
