/*
 * sheet-columns.js: the run sheet's lap table columns and its CSV export.
 *
 *   var C = RWSheetColumns.create({ S: RWStrategy, K: kit, U: boot.units, state: state, mode: mode, thresholds: fn });
 *   C.buildCols(jugMode) → the columns for the plan's mode, each [heading, value(row), class(row), …]
 *   C.COL, C.fuelBand(litres), C.lapsBand(laps)
 *   RWSheetColumns.csv(cols, rows) → the table as CSV text
 *
 * state is the page's store (state.plan); mode() is the plan's mode; thresholds() is the summary's fuel and laps
 * thresholds, or null for the defaults.
 *
 * Tested by `node tests/sheet-columns.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWSheetColumns = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	function create(c) {
		var S = c.S, K = c.K, U = c.U, state = c.state, mode = c.mode;
		var TI = K.TI, driverNames = K.driverNames, setLabel = K.setLabel, tiresTitle = K.tiresTitle;
		var pOut = K.pOut, tOut = K.tOut, fmt = K.fmt, fmtClock = K.fmtClock, n1 = K.n1, fuel = K.fuel, jugs = K.jugs, delta = K.delta, band = K.band;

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
		function th() { return c.thresholds() || { fuelWarn: 20, fuelDanger: 10, lapsWarn: 10, lapsDanger: 5 }; }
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

		return { COL: COL, buildCols: buildCols, fuelBand: fuelBand, lapsBand: lapsBand };
	}

	/** The rows as CSV under the columns' headings. A value holding a quote, comma or line break is quoted. */
	function csv(cols, rows) {
		var quote = function (v) {
			var s = String(v === null || v === undefined ? '' : v);
			return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
		};
		var lines = [cols.map(function (c) { return quote(c[0]); }).join(',')];
		rows.forEach(function (r) { lines.push(cols.map(function (c) { return quote(c[1](r)); }).join(',')); });
		return lines.join('\n');
	}

	return { create: create, csv: csv };
});
