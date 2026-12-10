/*
 * strategy-sheet-view.js: what the run sheet's header and strip show, for the strategy engine
 * (strategy-engine.js re-exports these as RWStrategy).
 *
 * The pit-by time and stop kinds, clock and window times, the pit-in count, feed ages and problem chips,
 * and the driver's drive time. Pure: node tests/strategy-engine.test.js.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./strategy-util.js'), require('./strategy-session.js'));
	} else {
		root.RWStrategySheetView = factory(root.RWStrategyUtil, root.RWStrategySession);
	}
})(typeof self !== 'undefined' ? self : this, function (Util, Session) {
	'use strict';
	var num = Util.num, median = Util.median;
	var CAUTION_LAP_FACTOR = Session.CAUTION_LAP_FACTOR, CAUTION_FUEL_FACTOR = Session.CAUTION_FUEL_FACTOR,
		CAUTION_LAPS_ASSUMED = Session.CAUTION_LAPS_ASSUMED, GREEN_LAPS_USED = Session.GREEN_LAPS_USED,
		GREEN_LAPS_MIN = Session.GREEN_LAPS_MIN, CAUTION_LAPS_USED = Session.CAUTION_LAPS_USED,
		CAUTION_LAPS_MIN = Session.CAUTION_LAPS_MIN, isCautionFlagText = Session.isCautionFlagText,
		rowGreen = Session.rowGreen;

	/**
	 * Estimated time until the next fuel stop, for the run sheet.
	 *
	 * Laps until the stop come from the sheet's own stop window (the earliest
	 * and latest lap). Time is those laps at the expected lap time, less what
	 * has already run of the lap in progress.
	 *
	 * Green: lap time = median of the last 5 green laps of the current stint
	 * (3 at least), else the sheet's assumed pace (summary.paceMs).
	 *
	 * Caution (the live flag says so, or with no live flag the latest lap's
	 * flag is Y, GY, YG, R or B): lap time and fuel per lap are the medians of
	 * the sheet's recent Y laps (2 at least; the fuel only when the plan has a
	 * yellow rate). Without them the lap time is the plan's caution factor
	 * (default x1.4) and the fuel is the plan's yellow rate, else its fuel
	 * factor (default x0.5). The caution is assumed to last cautionLaps more
	 * laps (default 3; 1 once it has run longer than that), then green: the
	 * first laps take caution time and fuel, the rest green. "finish" is
	 * decided at green pace, never by the caution assumption.
	 *
	 * in:  rows (compute() rows), windows, lap, fuelLeft, reserve, burnRate,
	 *      paceMs (summary.paceMs: the average green, else the assumed pace), timeLeftMs, nowMs, lastCrossingMs,
	 *      liveFlag ({live, stale, flag} from field timing, or null),
	 *      cautionRateKnown, cautionRateL (the plan's yellow litres per lap or null), lapFactor, fuelFactor,
	 *      cautionLaps
	 * out: { status, caution, cautionLeft, lapMs, earliestMs, latestMs, earliestAt, latestAt,
	 *        earliestLap, latestLap }
	 *   status: 'none' (no window or no lap time) | 'finish' (the fuel lasts to
	 *           the flag) | 'wait' (the stop is ahead) | 'window' (the window is
	 *           open) | 'now' (this lap is the last chance to pit)
	 */
	function stopTime(o) {
		var windows = o.windows || [];
		var none = { status: 'none', caution: false, cautionLeft: 0, lapMs: null, earliestMs: null, latestMs: null, earliestAt: null, latestAt: null, earliestLap: null, latestLap: null };
		if (!windows.length || !(o.burnRate > 0)) {
			return none;
		}
		var rows = (o.rows || []).filter(function (r) { return !r.predicted; });
		var last = rows.length ? rows[rows.length - 1] : null;

		var live = o.liveFlag && o.liveFlag.live && !o.liveFlag.stale ? o.liveFlag : null;
		var caution = live
			? isCautionFlagText(live.flag)
			: !!last && (last.flag === 'Y' || last.flag === 'GY' || last.flag === 'YG' || last.flag === 'R' || last.flag === 'B');

		// A usable lap: not a pit lap, not the lap after one, not excluded.
		var usable = function (r, i) {
			return !r.isPit && !(i > 0 && rows[i - 1].isPit) && !r.excluded && !r.isPace && num(r.lap_ms) !== null && num(r.lap_ms) > 0;
		};
		var stintStart = 0;
		rows.forEach(function (r, i) { if (r.isPit) { stintStart = i + 1; } });
		var greens = [];
		var cautions = [];
		rows.forEach(function (r, i) {
			if (!usable(r, i)) {
				return;
			}
			if (rowGreen(rows, i) && i >= stintStart) {
				greens.push(num(r.lap_ms));
			} else if (r.flag === 'Y') {
				cautions.push(r);
			}
		});
		greens = greens.slice(-GREEN_LAPS_USED);
		cautions = cautions.slice(-CAUTION_LAPS_USED);
		var greenMs = greens.length >= GREEN_LAPS_MIN ? median(greens) : (o.paceMs || null);

		var lapMs = greenMs;
		var burn = o.burnRate;
		if (caution) {
			var lapFactor = o.lapFactor > 0 ? o.lapFactor : CAUTION_LAP_FACTOR;
			var fuelFactor = o.fuelFactor > 0 ? o.fuelFactor : CAUTION_FUEL_FACTOR;
			var enough = cautions.length >= CAUTION_LAPS_MIN;
			lapMs = enough ? median(cautions.map(function (r) { return num(r.lap_ms); })) : (greenMs ? greenMs * lapFactor : null);
			var burns = o.cautionRateKnown ? cautions.map(function (r) { return r.burn; }).filter(function (b) { return b > 0; }) : [];
			if (enough && burns.length) {
				burn = median(burns);
			} else if (o.cautionRateL > 0) {
				burn = o.cautionRateL;
			} else {
				burn = o.burnRate * fuelFactor;
			}
		}
		if (!(lapMs > 0)) {
			return none;
		}

		var w = windows[0];
		var greenMsLap = greenMs || lapMs;
		var since = o.lastCrossingMs ? Math.max(o.nowMs - o.lastCrossingMs, 0) : 0;

		// The caution is assumed to last cautionLaps more laps from now (1 more
		// once it has already run longer than that), then green.
		var cautionLeft = 0;
		if (caution) {
			var run = 0;
			for (var k = rows.length - 1; k >= 0 && (rows[k].flag === 'Y' || rows[k].flag === 'YG'); k--) {
				run++;
			}
			if (live) {
				run++;
			}
			var assumed = o.cautionLaps > 0 ? Math.round(o.cautionLaps) : CAUTION_LAPS_ASSUMED;
			cautionLeft = run > assumed ? 1 : assumed;
		}

		// Time until the end of lap lapNo: what is left of the lap in progress,
		// then whole laps; the first cautionLeft laps at caution pace.
		var until = function (lapNo, cLeft) {
			var m = Math.max(lapNo - o.lap, 1);
			var cLaps = Math.min(m, cLeft);
			if (cLaps === 0) {
				return Math.max(greenMsLap - since, 0) + (m - 1) * greenMsLap;
			}
			return Math.max(lapMs - since, 0) + (cLaps - 1) * lapMs + (m - cLaps) * greenMsLap;
		};

		// The latest lap the fuel allows: caution laps at the caution burn,
		// then green laps at the green burn.
		var latestLap = w.latest;
		var earliestLap = w.earliest;
		var greenLatestLap = w.latest;
		if (cautionLeft > 0) {
			var spare = o.fuelLeft - o.reserve;
			var laps = spare / burn < cautionLeft
				? Math.floor(spare / burn + 1e-9)
				: cautionLeft + Math.floor((spare - cautionLeft * burn) / o.burnRate + 1e-9);
			latestLap = Math.max(o.lap + laps, o.lap + 1);
			earliestLap = Math.min(earliestLap, latestLap);
		}

		var latestMs = until(latestLap, cautionLeft);
		var earliestMs = until(earliestLap, cautionLeft);
		var out = {
			status: 'wait', caution: caution, cautionLeft: cautionLeft, lapMs: lapMs,
			earliestMs: earliestMs, latestMs: latestMs,
			earliestAt: o.nowMs + earliestMs, latestAt: o.nowMs + latestMs,
			earliestLap: earliestLap, latestLap: latestLap
		};
		// "No stop needed" is a green-pace fact: a caution assumption alone never says it.
		if (o.timeLeftMs > 0 && until(greenLatestLap, 0) >= o.timeLeftMs) {
			out.status = 'finish';
		} else if (latestLap <= o.lap + 1) {
			out.status = 'now';
		} else if (earliestLap <= o.lap + 1) {
			out.status = 'window';
		}
		return out;
	}

	/**
	 * What kind of stop a sheet row is: 'pit' for a lap the car pitted on,
	 * 'planned' for a stop the forecast predicts (a future lap: the plan, not
	 * a pit), or null for no stop.
	 */
	function stopKind(row) {
		if (!row || !row.isPit) {
			return null;
		}
		return row.predicted ? 'planned' : 'pit';
	}

	// ── Run sheet header ───────────────────────────────────────────────────

	/**
	 * A clock time in the track's time zone with its label ("14:55 CST").
	 * An unset or unknown zone falls back to the browser's, still labelled. Given
	 * a reference time (now), a time on a later local day than it carries "+1".
	 */
	function clockText(ms, zone, refMs) {
		var opts = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' };
		var fmt = function (at, o) {
			try {
				return new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: zone || undefined }, o)).formatToParts(new Date(at));
			} catch (e) {
				return new Intl.DateTimeFormat('en-US', o).formatToParts(new Date(at));
			}
		};
		var get = function (parts, type) {
			for (var i = 0; i < parts.length; i++) { if (parts[i].type === type) { return parts[i].value; } }
			return '';
		};
		var parts = fmt(ms, opts);
		var clock = get(parts, 'hour') + ':' + get(parts, 'minute');
		var label = get(parts, 'timeZoneName');
		var day = '';
		if (refMs !== undefined && refMs !== null) {
			var dayOf = function (at) {
				var p = fmt(at, { year: 'numeric', month: '2-digit', day: '2-digit' });
				return get(p, 'year') + get(p, 'month') + get(p, 'day');
			};
			day = dayOf(ms) > dayOf(refMs) ? ' +1' : '';
		}
		return { clock: clock, zone: label, text: clock + ' ' + label + day };
	}

	/**
	 * The stop window as a clock range, for the same laps as the lap window:
	 * both ends come from stopTime's lap clock (the pace and caution rules of
	 * the "by" time). An open window starts now. The day marker is on the end
	 * ("23:50–00:13 CST +1"). Null when there is no window to show.
	 */
	function windowClock(est, zone, nowMs) {
		if (!est || (est.status !== 'wait' && est.status !== 'window')) { return null; }
		var open = est.status === 'window';
		var from = clockText(open ? nowMs : est.earliestAt, zone, nowMs);
		var to = clockText(est.latestAt, zone, nowMs);
		return {
			open: open, caution: !!est.caution,
			from: from.clock, to: to.clock, zone: to.zone,
			text: from.clock + '–' + to.clock + ' ' + to.zone + to.text.slice(to.clock.length + 1 + to.zone.length),
			opensMs: open ? 0 : est.earliestMs, closesMs: est.latestMs,
			countdown: open ? { kind: 'closes', ms: est.latestMs } : { kind: 'opens', ms: est.earliestMs }
		};
	}

	/**
	 * "PIT IN 6": laps from the last lap done to the last lap of the next stop
	 * window; kind 'nopace' in the race with no pace to plan on (summary.noPace),
	 * with pitByLap, the last lap the fuel reaches (fuel only, no pace needed), or null.
	 */
	function pitIn(s) {
		if (s && s.noPace) {
			var by = s.pitByLap === null || s.pitByLap === undefined ? null : s.pitByLap;
			return { kind: 'nopace', laps: null, soon: false, open: false, estimated: false, pitByLap: by };
		}
		var w = s && s.windows && s.windows.length ? s.windows[0] : null;
		if (!w || s.pitByLap === null || s.pitByLap === undefined) {
			return { kind: 'none', laps: null, soon: false, open: false, estimated: !!(s && s.paceEstimated) };
		}
		var laps = s.pitByLap - s.lap;
		return {
			kind: laps <= 0 ? 'now' : 'in',
			laps: Math.max(laps, 0),
			soon: laps <= 3,
			open: w.earliest <= s.lap + 1,
			// The windows rest on an assumed pace (no green lap yet).
			estimated: !!s.paceEstimated
		};
	}

	/** An age in seconds as the short text beside a feed dot: 35s, 4m, 2h. */
	function shortAge(s) {
		if (s === null || s === undefined || !isFinite(s)) { return ''; }
		return s < 90 ? Math.round(s) + 's' : (s < 5400 ? Math.round(s / 60) + 'm' : Math.round(s / 3600) + 'h');
	}

	var TELEMETRY_STALE_S = 60;

	/**
	 * The problems worth a chip under the status strip. A feed that is fine
	 * shows only its green dot; each problem here carries the source whose
	 * full text a click opens. Telemetry that is off or not set up is the
	 * crew's choice, not a problem; fuel untrusted and a bridge alarm are
	 * about the car's data and show regardless.
	 */
	function problemChips(feeds) {
		var chips = [];
		var t = feeds && feeds.telemetry;
		if (t && t.set) {
			if (t.on && (t.seenAgoS === null || t.seenAgoS === undefined)) {
				chips.push({ id: 'telemetry', level: 'amber', label: 'Telem: no data yet', source: 'telemetry' });
			} else if (t.on && t.seenAgoS > TELEMETRY_STALE_S) {
				var s = t.seenAgoS;
				chips.push({ id: 'telemetry', level: 'amber', label: 'Telem: no data ' + (s < 90 ? Math.round(s) + ' s' : (s < 5400 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h')), source: 'telemetry' });
			}
			if (t.fuelUntrusted) { chips.push({ id: 'fuel', level: 'red', label: 'Fuel untrusted', source: 'telemetry' }); }
			if (t.alarm) { chips.push({ id: 'bridge', level: 'red', label: 'Bridge: ' + t.alarm, source: 'telemetry' }); }
			if (t.secondBridge) { chips.push({ id: 'second', level: 'amber', label: 'Second bridge', source: 'telemetry' }); }
		}
		if (t && t.set && t.held > 0) {
			chips.push({ id: 'held', level: 'amber', label: 'Waiting for official lap 1 (' + t.held + ' held)', source: 'telemetry' });
		}
		var l = feeds && feeds.timing;
		if (l && l.set && l.on) {
			if (l.note) {
				chips.push({ id: 'timing-note', level: 'amber', label: 'Timing: ' + (l.note.length > 40 ? l.note.slice(0, 39) + '…' : l.note), source: 'timing' });
			}
			if (l.rejected) {
				chips.push({ id: 'timing-rejected', level: 'red', label: 'Timing: laps rejected', source: 'timing' });
			} else if (l.state === 'bad') {
				chips.push({ id: 'timing', level: 'red', label: 'Timing: no connection', source: 'timing' });
			} else if (l.state === 'wait') {
				if (l.kind === 'stale') {
					chips.push({ id: 'timing', level: 'amber', label: 'Timing: stale ' + shortAge(l.ageS), source: 'timing' });
				} else if (l.kind === 'nosession') {
					// Between sessions is normal; it is a problem only when this sheet's session should be live.
					if (l.expected) { chips.push({ id: 'timing', level: 'amber', label: 'Timing: no session', source: 'timing' }); }
				} else {
					chips.push({ id: 'timing', level: 'amber', label: 'Timing: connecting', source: 'timing' });
				}
			}
		}
		return chips;
	}

	var DRIVE_NEAR_MS = 30 * 60000;

	/**
	 * The DRIVER panel from the engine's summary.drive (drive time branch), or
	 * null when there is none. The colour is the engine's own state when it
	 * gives one, else amber within 30 minutes of the max and red at it.
	 */
	function driverView(drive) {
		if (!drive || !drive.laps) { return null; }
		var max = drive.maxMs || 0;
		if (drive.changeAtPit && drive.stayedState) {
			// Whose time it is isn't known until the crew names the driver: the worst case, the driver before staying in, sets the colour and the bar.
			var sm = drive.stayedMs;
			return {
				state: drive.stayedState === 'near' || drive.stayedState === 'over' ? drive.stayedState : 'ok',
				pct: max && sm !== null && sm !== undefined ? Math.min(100, sm / max * 100) : null
			};
		}
		var state = drive.state === 'near' || drive.state === 'over' ? drive.state : 'ok';
		if (drive.state === undefined && max) {
			state = drive.ms >= max ? 'over' : (max - drive.ms <= DRIVE_NEAR_MS ? 'near' : 'ok');
		}
		return { state: state, pct: max ? Math.min(100, drive.ms / max * 100) : null };
	}

	return {
		stopTime: stopTime,
		stopKind: stopKind,
		clockText: clockText,
		windowClock: windowClock,
		pitIn: pitIn,
		shortAge: shortAge,
		problemChips: problemChips,
		driverView: driverView
	};
});
