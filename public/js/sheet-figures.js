/*
 * sheet-figures.js: the text and numbers the Summary, the timeline and the pinned line share: the official clock, the
 * next stop's time, drive time, live fuel, the race clock and the finish. A part of the run sheet (strategy.js builds it
 * with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.figures = function (P) {
	'use strict';
	var S = P.S;
	var RWTime = P.RWTime;
	var boot = P.boot;
	var driverNames = P.driverNames;
	var fmt = P.fmt;
	var fmtClock = P.fmtClock;
	var state = P.state;
	var view = P.view;
	var serverNow = P.serverNow;
	var mode = P.mode;
	var merged = P.merged;
	var crossingMsOf = P.crossingMsOf;
	var lastCrossingMs = P.lastCrossingMs;
	var liveFlagLetter = P.liveFlagLetter;
	var pnum = P.pnum;

	var FC = window.RWSheetFigures.create({ S: S, fmt: fmt, fmtClock: fmtClock, hm: RWTime.hm, zone: boot.zone, driverNames: driverNames });

	// The official time to go, shown beside the sheet's own time left while Race Monitor has a live session. They should
	// agree: more than a minute apart usually means the sheet's green time or session length is off (or a red flag
	// stopped the official clock), so the box turns amber and says by how much.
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
	// The Pit-by-time box (sheet-figures-core.js).
	function stopTimeParts(est) { return FC.stopTimeParts(est, serverNow()); }

	function stopsNote(est, s) { return est && est.caution ? 'under caution' : (s && s.paceEstimated ? 'next window, estimated' : 'next window'); }
	// The stop plan rests on an assumed pace until the first green lap: say which.
	function paceEstTip(s) { return s.paceEstimated ? 'Estimated: no green lap yet, so this assumes ' + s.paceNote : ''; }

	// Under a caution the lap estimate (at green pace) comes too early in the race but too late on the clock: say so.
	function underCaution() {
		var flag = liveFlagLetter();
		if (flag === null) {
			var real = view.sheetRows.filter(function (r) { return !r.predicted; });
			flag = real.length ? real[real.length - 1].flag : null;
		}
		return flag === 'Y' || flag === 'R' || flag === 'YG';
	}

	// The driver's time against the max (sheet-figures-core.js): the change-by time is from the last crossing.
	function driveParts(s) {
		return FC.driveParts(s, {
			nowMs: serverNow(),
			crossingMs: function () { return lastCrossingMs(view.sheetRows) || serverNow(); },
			caution: underCaution
		});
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

	return {
		officialParts: officialParts,
		clockOfDay: clockOfDay,
		stopEstimate: stopEstimate,
		stopTimeParts: stopTimeParts,
		stopsNote: stopsNote,
		paceEstTip: paceEstTip,
		driveParts: driveParts,
		driveStopNote: driveStopNote,
		liveFuelNow: liveFuelNow,
		raceClockParts: raceClockParts,
		finishInfo: finishInfo
	};
};
