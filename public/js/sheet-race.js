/*
 * sheet-race.js: what the race is doing now, from the laps, official timing and telemetry: the expected lap, when the
 * car last crossed the line, the live flag, whether the session is over. A part of the run sheet (strategy.js builds it
 * with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.race = function (P) {
	'use strict';
	var S = P.S;
	var RWTime = P.RWTime;
	var FLAG_STALE_S = P.FLAG_STALE_S;
	var state = P.state;
	var view = P.view;
	var serverNow = P.serverNow;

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

	var R = window.RWSheetRace;
	var FLAG_GROUP = R.FLAG_GROUP;
	// The expected lap under a flag (sheet-race-core.js), falling back to the summary's pace.
	function expectedLapMs(rows, flag) {
		var s = view.lastSummary;
		return R.expectedLapMs(rows, flag, s && s.paceMs ? s.paceMs : null);
	}
	// The green flag by the clock (the sheet's green time), or null when not set.
	function greenFlagMs() {
		return state.plan.race_start_at ? RWTime.utcMs(state.plan.race_start_at) : null;
	}
	// When the last lap ended, and when a real lap ended: by the lap times from the green flag when they agree with
	// when the lap was typed, else when it was typed (sheet-race-core.js).
	function lastCrossingMs(rows) { return R.lastCrossingMs(rows, greenFlagMs()); }
	function crossingMsOf(row) { return R.crossingMsOf(row, greenFlagMs()); }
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

	function pnum(v) { return v === null || v === undefined || v === '' ? null : Number(v); }

	function ago(utc) {
		var t = RWTime.utcMs(utc);
		if (t === null) { return null; }
		return Math.max(0, Math.round((serverNow() - t) / 1000));
	}

	return {
		isOnScreen: isOnScreen,
		FLAG_GROUP: FLAG_GROUP,
		expectedLapMs: expectedLapMs,
		greenFlagMs: greenFlagMs,
		lastCrossingMs: lastCrossingMs,
		crossingMsOf: crossingMsOf,
		liveFlagLetter: liveFlagLetter,
		noteOfficialEnd: noteOfficialEnd,
		OVER_WHY: OVER_WHY,
		retiredMark: retiredMark,
		raceOverNow: raceOverNow,
		pnum: pnum,
		ago: ago
	};
};
