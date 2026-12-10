/*
 * strategy-session.js: the race session's rules for the strategy engine (strategy-engine.js re-exports them as RWStrategy).
 *
 * Caution and flag kinds, green laps, lap ends and the race clock, when a session is over or ended,
 * red periods, the flag banner and flag spans. Pure: node tests/strategy-engine.test.js and tests/flags.test.js.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./strategy-util.js'), require('./rw-flags.js'));
	} else {
		root.RWStrategySession = factory(root.RWStrategyUtil, root.RWFlags);
	}
})(typeof self !== 'undefined' ? self : this, function (Util, Flags) {
	'use strict';
	var num = Util.num;

	var CAUTION_LAP_FACTOR = 1.4;
	var CAUTION_FUEL_FACTOR = 0.5;
	var CAUTION_LAPS_ASSUMED = 3;
	var GREEN_LAPS_USED = 5;
	var GREEN_LAPS_MIN = 3;
	var CAUTION_LAPS_USED = 5;
	var CAUTION_LAPS_MIN = 2;

	/** True for a flag text that means a full-course caution (Race Monitor's, Red Mist's or the FT200's wording): the flag table's call. */
	function isCautionFlagText(text) {
		return Flags.isCaution(text);
	}

	/** A track flag's kind in the flag table ('red', 'code35', ...), from a Red Mist flag code (a number) or flag text; null for none. */
	function trackFlagKind(flag) {
		return Flags.kind(typeof flag === 'number' ? Flags.redMist(flag) : flag);
	}

	/** The one caution test: a Red Mist flag code or flag text, read through the flag table. */
	function isCautionFlag(flag) {
		return Flags.prop(trackFlagKind(flag), 'caution') === true;
	}

	/**
	 * What a lap's flag letter means, the one table every reader goes through:
	 *   kind     'green', 'yellow', 'yellow-part' (green and yellow in one lap), 'red', 'pace' or 'black'
	 *   group    the laps it is timed with on the lap clock
	 *   caution  a caution lap: GY and YG count, as Y and R do; B does not
	 *   burn     the fuel rate it burns at (ratesFor): racing, caution, the two averaged, or pace
	 * A black flag lap has no rate of its own: it burns at the racing rate, a default the plan cannot set.
	 * No letter is G. A letter not in the table is kind 'other' (never a green lap), timed with green.
	 */
	var LAP_LETTERS = {
		G: { kind: 'green', group: 'green', caution: false, burn: 'racing' },
		Y: { kind: 'yellow', group: 'yellow', caution: true, burn: 'caution' },
		GY: { kind: 'yellow-part', group: 'yellow', caution: true, burn: 'mixed' },
		YG: { kind: 'yellow-part', group: 'yellow', caution: true, burn: 'mixed' },
		R: { kind: 'red', group: 'red', caution: true, burn: 'caution' },
		B: { kind: 'black', group: 'black', caution: false, burn: 'racing' },
		P: { kind: 'pace', group: 'pace', caution: false, burn: 'pace' }
	};
	var OTHER_LETTER = { kind: 'other', group: 'green', caution: false, burn: 'racing' };
	function lapLetter(flag) {
		return flag === null || flag === undefined || flag === '' ? LAP_LETTERS.G : LAP_LETTERS[flag] || OTHER_LETTER;
	}
	function flagKind(flag) {
		return lapLetter(flag).kind;
	}
	/** The group a lap is timed with on the lap clock: 'green', 'yellow', 'red', 'black' or 'pace'. */
	function lapGroup(flag) {
		return lapLetter(flag).group;
	}
	/** A caution lap: Y, GY, YG or R. */
	function isCautionLetter(flag) {
		return lapLetter(flag).caution;
	}

	/**
	 * The colour band a lap's flag reads as on the run sheet, for the table's
	 * rows and the race timeline alike: 'yellow', 'yellow-part', 'red', or
	 * null (green, pace, black).
	 */
	function flagBand(flag) {
		return isCautionLetter(flag) ? flagKind(flag) : null;
	}

	/** The green racing laps rule in words, for the footnote under every rate worked out from them. */
	var GREEN_LAPS_RULE = 'Green racing laps: all green, not lap 1, pit, out, pace or excluded laps.';

	/**
	 * The one rule for a green racing lap, used by every pace and rate on the
	 * sheet and the control screen: lap { lap, flag, lapMs, pit, afterPit,
	 * pace, excluded }, lap being the race lap number. Race lap 1 is the
	 * start, from the grid and behind the pace car until the flag: never a
	 * racing lap. For other cars, whose laps carry no flag, flag is 'Y' on a
	 * lap the field ran slow (strategy-rivals.js) and pit is a seen or
	 * inferred stop.
	 */
	function greenLap(lap) {
		var ms = lap.lapMs;
		return flagKind(lap.flag) === 'green' && lap.lap !== 1 && !lap.pit && !lap.afterPit && !lap.pace && !lap.excluded &&
			ms !== null && ms !== undefined && ms > 0;
	}

	/** greenLap for compute() row i: the lap after a pit row is an out-lap. */
	function rowGreen(rows, i) {
		var r = rows[i];
		return greenLap({ lap: r.raceLap, flag: r.flag, lapMs: num(r.lap_ms), pit: r.isPit, afterPit: i > 0 && !!rows[i - 1].isPit, pace: r.isPace, excluded: r.excluded });
	}

	/**
	 * When each race lap ends in race time, for placing laps on a time axis:
	 * [0, end of lap 1, end of lap 2, …], adding up the lap times of the
	 * laps run, then predicted ones. Pace rows add no race time and are
	 * skipped. A lap with no time takes fallbackMs (the average lap), so a
	 * flag typed on it still shows; without one it adds nothing.
	 */
	function lapEndsMs(rows, fallbackMs) {
		var ends = [0];
		(rows || []).forEach(function (r) {
			if (!r.isPace && r.raceLap > 0) {
				var ms = num(r.lap_ms);
				ends[r.raceLap] = (ends[r.raceLap - 1] || 0) + (ms !== null ? ms : fallbackMs || 0);
			}
		});
		return ends;
	}

	/**
	 * Race time at a (fractional) race lap: lap 3.5 is halfway through lap 4's
	 * time. Past the last lap in ends, laps run at lapMs each.
	 */
	function lapToMs(ends, lap, lapMs) {
		var last = ends.length - 1;
		if (lap >= last) {
			return ends[last] + (lap - last) * (lapMs || 0);
		}
		var n = Math.max(0, Math.floor(lap));
		return ends[n] + (ends[n + 1] - ends[n]) * (Math.max(lap, 0) - n);
	}

	/**
	 * The green flag by the clock, for placing clock times on the race time
	 * axis: the last crossing less the race time of the laps up to it. The
	 * scheduled start (lap 1 can come minutes after it) only before any lap.
	 */
	function raceClockStart(lastCrossingMs, lastLapEndMs, scheduledMs) {
		return lastCrossingMs ? lastCrossingMs - lastLapEndMs : (scheduledMs || null);
	}

	/**
	 * Is the session over (the car has taken the checker, or parked after the
	 * clock ran out)? One rule for every part of the sheet that asks.
	 *
	 * in: { flag (Race Monitor's flag text while live, else ''),
	 *       checkeredAtMs (wall clock when that flag first turned checkered),
	 *       lastCrossingMs (wall clock of our last line crossing, null: none),
	 *       endMs (wall clock when Race Monitor's clock reaches 0, from its
	 *              running time to go in this session; null when not seen),
	 *       timeLeftMs (the sheet's time left at the last crossing),
	 *       nowMs, expectedLapMs }
	 *
	 * official (Race Monitor says so; the sheet may hide what's still coming):
	 *   'checkered'  our crossing after the flag turned checkered, or the
	 *                flag out and no crossing of ours for 2 expected laps
	 *   'checker'    our crossing at or after Race Monitor's clock end
	 * from the sheet alone (only the lap clock may say so: the sheet's clock
	 * adds up lap times, so a red flag that stops the official clock, or a
	 * lap counted twice, puts it ahead):
	 *   'checker'    our crossing at or after the sheet's clock end
	 *   'parked'     past the end and no crossing for 2 expected laps
	 * With the clock run out (or the checkered flag out) and our last lap
	 * still running, it is not over: lastLap is true and the lap clock counts.
	 * Returns { over, official, why, lastLap, endMs }.
	 */
	function sessionOver(inp) {
		var crossing = num(inp.lastCrossingMs);
		var rmEnd = num(inp.endMs);
		var flagAt = num(inp.checkeredAtMs);
		// A feed that has gone quiet after the race sends no flag text, but the time it turned checkered is kept.
		var checkered = flagAt !== null || Flags.kind(inp.flag) === 'checkered';
		var res = function (over, official, why, lastLap, end) { return { over: over, official: official, why: why, lastLap: lastLap, endMs: end }; };
		if (crossing === null) {
			return res(false, false, '', false, rmEnd);
		}
		if (checkered && flagAt !== null && crossing >= flagAt) {
			return res(true, true, 'checkered', false, rmEnd);
		}
		if (rmEnd !== null && crossing >= rmEnd) {
			return res(true, true, 'checker', false, rmEnd);
		}
		var now = num(inp.nowMs);
		var lap = num(inp.expectedLapMs);
		// The flag is out and we haven't crossed for 2 laps (opened after the race, or parked): finished.
		if (checkered && lap > 0 && now !== null && now - crossing > 2 * lap) {
			return res(true, true, 'checkered', false, rmEnd);
		}
		var end = rmEnd;
		if (end === null && num(inp.timeLeftMs) !== null) {
			end = crossing + num(inp.timeLeftMs);
		}
		if (end !== null && rmEnd === null && crossing >= end) {
			return res(true, false, 'checker', false, end);
		}
		var past = end !== null && now !== null && now > end;
		if (past && lap > 0 && now - crossing > 2 * lap) {
			return res(true, false, 'parked', false, end);
		}
		return res(false, false, '', past || checkered, end);
	}

	/**
	 * When the checkered flag fell, from what the page has seen: the leader's last crossing (the flag comes out as
	 * the leader finishes) when it is known, before the sighting and within 3 laps of it, else the sighting itself.
	 * A page opened after the flag fell would otherwise date it by its own load, after our final crossing.
	 */
	function checkeredDroppedAt(seenMs, leaderCrossedMs, expectedLapMs) {
		var seen = num(seenMs), at = num(leaderCrossedMs), lap = num(expectedLapMs);
		if (seen === null || at === null || at > seen || !(lap > 0) || seen - at > 3 * lap) {
			return seen;
		}
		return at;
	}

	/**
	 * Whether the lap clock's tick must draw the sheet again: Race Monitor's
	 * finish came or went since the sheet was drawn ($drawnOver, the
	 * official it was drawn with). A result without official counts as not
	 * finished, so the tick of a sheet that is not over never redraws it.
	 */
	function raceOverChanged(end, drawnOver) {
		return sessionEnded(end) !== !!drawnOver;
	}

	/**
	 * Where the session stands, the one classification every card and
	 * forecast on the sheet maps to its own display:
	 *   'running'   nothing changes: the clock, the stop call and the
	 *               forecast rows as always
	 *   'finished'  Race Monitor's finish (sessionOver official), or both
	 *               the scheduled end (green flag + race length) and the
	 *               sheet's own clock end (last crossing + its time left)
	 *               have passed and the car has been quiet for the end
	 *               window (endQuietMs)
	 *   'retired'   the crew marked the car retired
	 *
	 * in: sessionOver's inputs, plus
	 *   scheduledEndMs  wall clock of the green flag + the race length (null: not set)
	 *   minStopMs       the plan's minimum stop (null: none)
	 *   redStoppedMs    how long the closed red flags lasted (redStoppedMs of
	 *                   the flags log): a red stops the official clock, so
	 *                   the race ends that much later than either clock says
	 *   redFlag         the car is under a red flag now (a red can run past
	 *                   the scheduled end with the official clock stopped)
	 *   retired         { lap, atMs } once the crew marked the car retired, else null
	 *
	 * Mid-race stops and repairs never end the session. The scheduled end
	 * alone proves nothing (a late green, or a red that stopped the official
	 * clock, runs the race past it), so the sheet's clock end must have
	 * passed too: it counts from the laps actually run, which absorbs a late
	 * green. A red's lap time counts on the sheet's clock while the official
	 * one stood still, so both ends move later by the reds' length. With no
	 * time left known there is no such end. A stale or absent live feed
	 * is never taken as a sign of the end; Race Monitor's clock end, when it
	 * is still ahead, and a red flag keep the session running.
	 *
	 * Returns sessionOver's result with state, and why: 'retired',
	 * 'scheduled' or sessionOver's; over is true whenever state is not
	 * running; retiredLap / retiredAtMs when retired.
	 */
	function sessionState(inp) {
		var end = sessionOver(inp);
		var out = { state: 'running', over: end.over, official: end.official, why: end.why, lastLap: end.lastLap, endMs: end.endMs };
		var ended = function (state, why) {
			out.state = state;
			out.why = why;
			out.over = true;
			out.lastLap = false;
			return out;
		};
		var retired = inp.retired;
		if (retired && num(retired.lap) !== null) {
			out.retiredLap = num(retired.lap);
			out.retiredAtMs = num(retired.atMs);
			return ended('retired', 'retired');
		}
		if (end.official) {
			return ended('finished', end.why);
		}
		var crossing = num(inp.lastCrossingMs);
		var sched = num(inp.scheduledEndMs);
		var now = num(inp.nowMs);
		var lap = num(inp.expectedLapMs);
		var rmEnd = num(inp.endMs);
		var left = num(inp.timeLeftMs);
		if (crossing === null || sched === null || now === null || left === null || !(lap > 0) || inp.redFlag) {
			return out;
		}
		var end = Math.max(sched, crossing + left) + Math.max(num(inp.redStoppedMs) || 0, 0);
		if (now > end && now - crossing > endQuietMs(lap, inp.minStopMs)
			&& !(rmEnd !== null && rmEnd > now)) {
			return ended('finished', 'scheduled');
		}
		return out;
	}

	/**
	 * How long the car must have been quiet (no crossing) before the
	 * schedule may end the session: longer than any stop or repair, at
	 * least 2 expected laps, the minimum stop and a lap, and 15 minutes.
	 */
	function endQuietMs(lapMs, minStopMs) {
		return Math.max(2 * lapMs, (num(minStopMs) || 0) + lapMs, 15 * 60000);
	}

	/** How long the track red flags in the flags log lasted, the closed ones only (an open one is redOpen). */
	function redStoppedMs(incidents) {
		return (incidents || []).reduce(function (t, i) {
			var from = num(i.start_ms);
			var to = num(i.end_ms);
			return i.scope === 'track' && i.level === 'red' && from !== null && to !== null && to > from ? t + to - from : t;
		}, 0);
	}

	/** A track red flag in the flags log with no end yet (the flags log's incidents). */
	function redOpen(incidents) {
		return (incidents || []).some(function (i) {
			return i.scope === 'track' && i.level === 'red' && (i.end_ms === null || i.end_ms === undefined);
		});
	}

	/** Whether a sessionState (or a bare sessionOver result) says the session has ended. */
	function sessionEnded(st) {
		if (!st) {
			return false;
		}
		return st.state ? st.state !== 'running' : !!st.official;
	}

	/**
	 * The sheet as a session state draws it: while running, the forecast's
	 * result as it is (the same object); once ended, the real laps only (no
	 * predicted rows), the real rows themselves untouched.
	 */
	function sessionView(result, st) {
		if (!sessionEnded(st)) {
			return result;
		}
		var out = {};
		Object.keys(result).forEach(function (k) { out[k] = result[k]; });
		out.rows = result.rows.filter(function (r) { return !r.predicted; });
		return out;
	}

	/**
	 * The final lap of an ended session, for the Race card: the retired lap
	 * (or the last real lap when that is earlier or not set), its run time
	 * and its row. null with no real laps.
	 */
	function finalLap(rows, st) {
		var real = (rows || []).filter(function (r) { return !r.predicted; });
		if (!real.length) {
			return null;
		}
		var row = real[real.length - 1];
		var want = st && st.state === 'retired' ? num(st.retiredLap) : null;
		if (want !== null) {
			for (var i = real.length - 1; i >= 0; i--) {
				if (real[i].raceLap <= want) {
					row = real[i];
					break;
				}
			}
		}
		return { lap: row.raceLap, elapsedMs: row.elapsedMs, row: row };
	}

	/**
	 * Until when something still going (a flag with no end) counts: now, or
	 * when telemetry was last seen once that is more than staleS ago.
	 */
	function liveUntil(nowMs, lastSeenMs, staleS) {
		return lastSeenMs && nowMs - lastSeenMs > staleS * 1000 ? lastSeenMs : nowMs;
	}

	/** The (fractional) race lap at a race time: the inverse of lapToMs. */
	function msToLap(ends, ms, lapMs) {
		var last = ends.length - 1;
		if (ms <= 0) {
			return 0;
		}
		if (ms >= ends[last]) {
			return last + (lapMs > 0 ? (ms - ends[last]) / lapMs : 0);
		}
		var n = 1;
		while (ends[n] < ms) {
			n++;
		}
		return n - 1 + (ms - ends[n - 1]) / Math.max(ends[n] - ends[n - 1], 1);
	}

	/**
	 * The red flags in the flags log, for the race timeline: [{from, to, ms,
	 * open}] in race laps. Only track-scope reds are red flags (car-scope
	 * "red" levels are the car's own alerts, such as an emergency g event),
	 * the same rule as the server's lap flags. startMs is the green flag by
	 * the clock; a period's race time is its clock time less that, so it lands
	 * by the lap times, not by when rows were typed. A red still out runs to
	 * nowMs, past the last crossing at lapMs a lap; ms is the length drawn.
	 */
	function redPeriods(incidents, ends, startMs, nowMs, lapMs) {
		if (!startMs) {
			return [];
		}
		return (incidents || []).filter(function (i) { return i.scope === 'track' && i.level === 'red'; })
			.map(function (i) {
				var open = i.end_ms === null || i.end_ms === undefined;
				var fromMs = Math.max(i.start_ms - startMs, 0);
				var toMs = (open ? nowMs : i.end_ms) - startMs;
				return toMs <= fromMs ? null
					: { from: msToLap(ends, fromMs, lapMs), to: msToLap(ends, toMs, lapMs), ms: toMs - fromMs, open: open };
			})
			.filter(Boolean);
	}

	/**
	 * The flag the car is running under, as a sheet flag letter ('G', 'Y', 'R') or null: Race Monitor's live flag while it
	 * is live and fresh, else the flag receiver's track flag while its telemetry is fresh, by the flag table's precedence.
	 * o: { official: {live, stale, flag} | null, track: the receiver's track level, trackFresh (RWSheetKit.flagsFresh) }.
	 */
	function liveFlagLetter(o) {
		var off = o.official && o.official.live && !o.official.stale ? o.official.flag : null;
		var track = o.trackFresh ? o.track || null : null;
		return Flags.letter({ official: off, ft200: track, code35: Flags.kind(track) === 'code35' });
	}

	/**
	 * What the flag banner shows, one entry per flag worth shouting about: a track flag other than green while it lasts,
	 * green for greenShownMs after a caution ends, a flag for our car, the flag station's caution, the receiver's warnings.
	 * t: the telemetry status ({flags: {track, car, local, device}, incidents, car}).
	 */
	function flagBannerItems(t, nowMs, greenShownMs) {
		var f = t && t.flags;
		if (!f) { return []; }
		var items = [];
		var tr = f.track;
		var trKind = tr ? Flags.kind(tr.level) : null;
		if (tr && trKind !== null && trKind !== 'green') {
			items.push({ kind: 'track', level: tr.level, label: tr.label, since: tr.start_ms });
		} else if (tr && trKind === 'green' && nowMs - tr.start_ms < greenShownMs &&
			(t.incidents || []).some(function (i) { return i.scope === 'track' && i.end_ms === tr.start_ms; })) {
			items.push({ kind: 'track', level: 'green', label: 'Green', since: tr.start_ms });
		}
		if (f.car && f.car.level !== 'none' && f.car.level !== 'info') {
			items.push({ kind: 'car', level: f.car.level, label: f.car.label + (t.car ? ' · ' + t.car : ''), since: f.car.start_ms, state: f.car.state });
		}
		// The flag station the car is passing: shown while it's a caution, never counted as a caution lap.
		if (f.local && Flags.prop(Flags.kind(f.local.level), 'lapCaution') === true) {
			items.push({ kind: 'local', level: f.local.level, label: f.local.label + ' · flag station', since: f.local.start_ms });
		}
		if (f.device && f.device.level === 'warn') {
			items.push({ kind: 'device', level: 'warn', label: f.device.label, since: f.device.start_ms });
		}
		return items;
	}

	/**
	 * What Race Monitor has shown in this session: when its clock reaches 0 (the end it implies) and when its flag first
	 * turned checkered. prev is the last answer (null for none); returns the new one, or null when Race Monitor isn't live.
	 * o: {live, stale, flag}; key names the session; togoMs is its time to go (null when none); nowMs the server clock; checkeredAtMs when the flag is first seen checkered (default nowMs: the caller may date it by the leader's crossing).
	 */
	function raceEndSeen(prev, o, key, togoMs, nowMs, checkeredAtMs) {
		if (!o || !o.live) { return null; }
		var r = prev && prev.session === key ? prev : { session: key, endMs: null, checkeredAtMs: null };
		if (o.stale) { return r; }
		var next = { session: r.session, endMs: r.endMs, checkeredAtMs: r.checkeredAtMs };
		if (togoMs !== null && togoMs > 0) { next.endMs = nowMs + togoMs; }
		if (Flags.kind(o.flag) === 'checkered') {
			if (next.checkeredAtMs === null) { next.checkeredAtMs = checkeredAtMs === undefined ? nowMs : checkeredAtMs; }
		} else {
			next.checkeredAtMs = null;
		}
		return next;
	}

	/** The clock (seconds) a rival projection counts down: Race Monitor's time to go, else (race not finished, sheet has time) the run sheet's. */
	function raceClockSource(togoS, flag, sheetLeftS, sourceName) {
		var feed = sourceName || 'Race Monitor';
		if (togoS) { return { togo: togoS, clock: feed }; }
		if (Flags.kind(flag) !== 'checkered' && sheetLeftS > 0) { return { togo: sheetLeftS, clock: 'run sheet' }; }
		return { togo: togoS, clock: feed };
	}

	/** Live timing's flag text as a band: 'red', 'yellow' (yellow, FCY, Code 35, Code 60, purple, caution), or null. */
	function liveFlagBand(text) {
		var kind = Flags.kind(text);
		return kind === 'red' ? 'red' : Flags.prop(kind, 'caution') === true ? 'yellow' : null;
	}

	/**
	 * Where the laps run were under yellow or red, for the race timeline:
	 * [{from, to, band}] in race laps (lap n runs from n - 1 to n), with
	 * neighbours of the same band merged. Pace rows aren't race laps and
	 * predicted rows haven't been run, so neither counts. A GY or YG lap is
	 * split at mid-lap in the order of its letters: the sheet doesn't keep
	 * when in the lap the flag changed.
	 */
	function flagSpans(rows) {
		var spans = [];
		var lap = 0;
		(rows || []).forEach(function (r) {
			var flag = r.flag || 'G';
			if (r.predicted || flag === 'P') {
				return;
			}
			var parts = flagBand(flag) === 'yellow-part' ? flag.split('') : [flag];
			parts.forEach(function (part, i) {
				var band = flagBand(part);
				var from = lap + i / parts.length;
				var to = lap + (i + 1) / parts.length;
				var last = spans[spans.length - 1];
				if (band === null) {
					return;
				}
				if (last && last.band === band && last.to === from) {
					last.to = to;
				} else {
					spans.push({ from: from, to: to, band: band });
				}
			});
			lap += 1;
		});
		return spans;
	}

	return {
		CAUTION_LAP_FACTOR: CAUTION_LAP_FACTOR,
		CAUTION_FUEL_FACTOR: CAUTION_FUEL_FACTOR,
		CAUTION_LAPS_ASSUMED: CAUTION_LAPS_ASSUMED,
		GREEN_LAPS_USED: GREEN_LAPS_USED,
		GREEN_LAPS_MIN: GREEN_LAPS_MIN,
		CAUTION_LAPS_USED: CAUTION_LAPS_USED,
		CAUTION_LAPS_MIN: CAUTION_LAPS_MIN,
		isCautionFlagText: isCautionFlagText,
		isCautionFlag: isCautionFlag,
		trackFlagKind: trackFlagKind,
		flagKind: flagKind,
		lapLetter: lapLetter,
		lapGroup: lapGroup,
		isCautionLetter: isCautionLetter,
		flagBand: flagBand,
		GREEN_LAPS_RULE: GREEN_LAPS_RULE,
		greenLap: greenLap,
		rowGreen: rowGreen,
		lapEndsMs: lapEndsMs,
		lapToMs: lapToMs,
		raceClockStart: raceClockStart,
		sessionOver: sessionOver,
		checkeredDroppedAt: checkeredDroppedAt,
		raceOverChanged: raceOverChanged,
		sessionState: sessionState,
		endQuietMs: endQuietMs,
		redStoppedMs: redStoppedMs,
		redOpen: redOpen,
		sessionEnded: sessionEnded,
		sessionView: sessionView,
		finalLap: finalLap,
		liveUntil: liveUntil,
		msToLap: msToLap,
		redPeriods: redPeriods,
		liveFlagLetter: liveFlagLetter,
		flagBannerItems: flagBannerItems,
		raceEndSeen: raceEndSeen,
		raceClockSource: raceClockSource,
		liveFlagBand: liveFlagBand,
		flagSpans: flagSpans
	};
});
