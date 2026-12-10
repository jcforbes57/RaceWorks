/*
 * strategy-drive.js: drive time, the dash, stops and windows, for the strategy engine (strategy-engine.js re-exports
 * some of these as RWStrategy, and compute and forecast use the rest).
 *
 * Drive stretches and state, the driver now, stint state, dash expectations, a stop's split and the last stop,
 * fueling keys, runs, and the finish, tanks and stop windows. Pure: node tests/strategy-engine.test.js.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./strategy-util.js'), require('./strategy-session.js'));
	} else {
		root.RWStrategyDrive = factory(root.RWStrategyUtil, root.RWStrategySession);
	}
})(typeof self !== 'undefined' ? self : this, function (Util, Session) {
	'use strict';
	var num = Util.num;
	var rowGreen = Session.rowGreen;

	/** Driver time turns amber this long before the max, unless the plan says otherwise. */
	var DRIVE_WARN_MS = 30 * 60000;

	/**
	 * Unbroken time in the car, per driver: each stretch runs from the lap a
	 * driver got in to the lap they got out. Unlike the stint, a fuel stop
	 * where the same driver stays in doesn't end it, and the time in the pits
	 * counts. ms is time in the car, pace laps included (the max drive time
	 * rule); raceMs leaves them out (the stats' drive time, race time only).
	 * rows lists the indexes of the rows it covers.
	 *
	 * A pit row holds the driver getting in (each row is the car as it
	 * crosses the line). With the stop's time known (pitSplit) the lap is
	 * split: up to the stop for the driver before, the stop and the rest for
	 * the one getting in, whose lap it is. Without it, the whole lap is the
	 * driver getting in's.
	 *
	 * A pit row with no driver is a change nobody has named yet: it and the
	 * rows after it with no driver, or with a copy of the driver before
	 * (driver_carried not 0), go to the next driver the crew names. Until
	 * then they are a stretch of their own with driverId null and
	 * changeAtPit, the pit row's lap.
	 *
	 * Other rows with no driver are the driver before's (the first driver's,
	 * at the start); blankLaps counts such rows at the end. Takes compute()
	 * rows; predicted rows are left out. A row with no lap time (a timing
	 * dropout) counts at fallbackMs, the average lap: estimatedLaps counts those.
	 */
	function driveStretches(rows, fallbackMs) {
		var out = [];
		var cur = null;
		var lead = [];             // rows with no driver before the first one named
		var open = null;           // a change at a pit row with no driver: { pitLabel, parts }
		var add = function (st, r, ms, lap) {
			st.ms += ms;
			st.raceMs += r.isPace ? 0 : ms;
			st.laps += lap ? 1 : 0;
			st.estimatedLaps += lap && r.estimated ? 1 : 0;
			st.rows.push(r.index);
			st.firstLabel = st.firstLabel === null ? r.label : st.firstLabel;
			st.lastLabel = r.label;
		};
		var start = function (driverId) {
			cur = { driverId: driverId, ms: 0, raceMs: 0, laps: 0, firstLabel: null, lastLabel: null, blankLaps: 0, estimatedLaps: 0, rows: [] };
			out.push(cur);
			lead.forEach(function (p) { add(cur, p.r, p.ms, true); });
			lead = [];
		};
		// The open change's rows as a stretch of nobody's, at its pit row.
		var closeOpen = function () {
			var pitLabel = open.pitLabel;
			var parts = open.parts;
			open = null;
			start(null);
			parts.forEach(function (p) { add(cur, p.r, p.ms, true); });
			cur.changeAtPit = pitLabel;
		};
		rows.forEach(function (row, index) {
			if (row.predicted) {
				return;
			}
			var ms = num(row.lap_ms);
			var r = { index: index, isPace: row.isPace, label: row.label, estimated: ms === null };
			ms = ms === null ? (fallbackMs || 0) : ms;
			var d = row.driver_person_id || null;
			// A copy of the driver before, after a change nobody has named, names nobody.
			if (open && cur && d === cur.driverId && Number(row.driver_carried) !== 0) {
				d = null;
			}
			var split = row.isPit ? pitSplit(row) : null;
			var mine = split ? split.stoppedMs + split.afterMs : ms;
			if (row.isPit && (!cur || d !== cur.driverId)) {
				if (open && d !== null) {
					// Named at the next stop while the last change is still open: that one stays unnamed.
					closeOpen();
				}
				// A change at this stop: the driver getting out keeps the lap up to it.
				if (cur && split && !open) {
					add(cur, r, split.beforeMs, false);
				}
				if (d === null) {
					open = open || { pitLabel: r.label, parts: [] };
					open.parts.push({ r: r, ms: mine });
					return;
				}
				start(d);
				add(cur, r, mine, true);
				return;
			}
			if (d === null) {
				if (open) {
					open.parts.push({ r: r, ms: ms });
				} else if (cur) {
					add(cur, r, ms, true);
					cur.blankLaps += 1;
				} else {
					lead.push({ r: r, ms: ms });
				}
				return;
			}
			if (open) {
				// The crew named who got in at the open change: theirs from the pit row on.
				var parts = open.parts;
				open = null;
				if (!cur || d !== cur.driverId) {
					start(d);
				}
				parts.forEach(function (p) { add(cur, p.r, p.ms, true); });
			} else if (!cur || d !== cur.driverId) {
				start(d);
			}
			cur.blankLaps = 0;
			add(cur, r, ms, true);
		});
		if (open) {
			closeOpen();
		} else if (lead.length) {
			start(null);
		}
		return out;
	}

	/** Time in the car against the max: 'none' with no max, 'ok', 'near' within the warning, 'over' at or past it. */
	function driveState(ms, p) {
		if (!p.maxDriveMs) {
			return 'none';
		}
		return ms >= p.maxDriveMs ? 'over' : (p.maxDriveMs - ms <= p.driveWarnMs ? 'near' : 'ok');
	}

	/** The lap time to assume (summary.paceMs), else 0. */
	function paceMs(s) {
		return Math.round(s.paceMs || 0);
	}

	/**
	 * The current driver's time, its colour state ('none' with no max or
	 * with changeAtPit, a driver change at that pit row nobody has named;
	 * 'ok', 'near' within the warning, 'over' at or past max) and, with a
	 * max, when to change:
	 * - leftMs, the time to max: by the clock, the deadline is the last
	 *   crossing plus leftMs whatever the pace. afterFlag when that is after
	 *   the flag.
	 * - changeLap, an estimate: the last lap the driver can finish inside max
	 *   at the forecast's pace (average green lap, plus the stop time at the
	 *   latest lap of each window, the driver staying in); changeInMs how long
	 *   after the latest row that lap ends. changeNow when not even the next
	 *   lap fits. Null with no pace yet.
	 * - A stop whose window opens after that lap is overBeforeStop; one whose
	 *   window holds it is inWindowStop.
	 * - With changeAtPit, the worst case: stayedMs, the driver before's time
	 *   had they stayed in (stayedDriverId), and its stayedState.
	 */
	function driveNow(rows, s, p) {
		var all = driveStretches(rows, paceMs(s));
		var cur = all.length ? all[all.length - 1] : { driverId: null, ms: 0, laps: 0, firstLabel: null, lastLabel: null, blankLaps: 0, estimatedLaps: 0 };
		var max = p.maxDriveMs;
		var d = {
			driverId: cur.driverId, ms: cur.ms, laps: cur.laps, firstLabel: cur.firstLabel,
			blankLaps: cur.blankLaps, unknown: cur.blankLaps > 0 || cur.driverId === null, estimatedLaps: cur.estimatedLaps,
			changeAtPit: cur.changeAtPit || null, stayedDriverId: null, stayedMs: null, stayedState: null,
			maxMs: max, warnMs: p.driveWarnMs, leftMs: null, afterFlag: false, state: 'none',
			changeLap: null, changeInMs: null, changeNow: false, overBeforeStop: null, inWindowStop: null
		};
		// A change at a stop nobody has named yet: whose time it is isn't
		// known. The worst case stays in view: the driver before stayed in.
		if (d.changeAtPit && all.length > 1) {
			var prev = all[all.length - 2];
			d.stayedDriverId = prev.driverId;
			d.stayedMs = prev.ms + cur.ms;
			d.stayedState = driveState(d.stayedMs, p);
		}
		if (!max || d.changeAtPit) {
			return d;
		}
		d.leftMs = Math.max(max - cur.ms, 0);
		d.afterFlag = d.leftMs >= s.timeLeftMs;
		d.state = driveState(cur.ms, p);
		var lapMs = paceMs(s);
		if (d.state === 'over' || d.afterFlag || !lapMs) {
			return d;
		}
		var pits = {};
		(s.windows || []).forEach(function (w) { pits[w.latest] = true; });
		var ms = cur.ms;
		var ahead = 0;
		for (var lap = s.lap + 1; lap <= s.finishLap; lap++) {
			var next = lapMs + (pits[lap] ? p.stopCostMs || 0 : 0);
			if (ms + next > max) {
				break;
			}
			ms += next;
			ahead += next;
			d.changeLap = lap;
			d.changeInMs = ahead;
		}
		d.changeNow = d.changeLap === null;
		var by = d.changeNow ? s.lap : d.changeLap;
		(s.windows || []).some(function (w) {
			if (w.earliest > by) {
				d.overBeforeStop = w.stop;
				return true;
			}
			if (w.latest >= by) {
				d.inWindowStop = w.stop;
				return true;
			}
			return false;
		});
		return d;
	}

	/** A dash reading this many litres below the stint's highest, off a pit row, is a stop nobody ticked; less is rounding or a typo. */
	var DASH_DROP_L = 5;

	/**
	 * Whether a pit row's dash reading was taken after the fill. A row is the car
	 * as it crosses the line; when the box is past the line, the pit row's reading
	 * is after the fill and belongs to the new stint. It shows as a reading below
	 * the stint's highest by more than DASH_DROP_L (or below half of it, for a
	 * short stint); one that continues the rising count is the
	 * in-lap's, before the fill. Nothing to compare with means in-lap.
	 */
	/**
	 * Whether a dash reading is about what the laps run since the count started
	 * should have burnt (the plan's rates): within the larger of DASH_DROP_L and
	 * a quarter of it. Used to tell which of two readings is the odd one when the
	 * count goes down.
	 */
	/**
	 * What the dash should read at lap count atN of the stint's count: this
	 * stint's own rate from the readings before lap count beforeN (at least 2),
	 * else the plan's rates (planEst, litres since the count began).
	 */
	function dashExpected(readings, beforeN, atN, planEst) {
		var earlier = readings.filter(function (r) { return r.n < beforeN; });
		if (earlier.length < 2) { return planEst; }
		var first = earlier[0];
		var last = earlier[earlier.length - 1];
		if (last.n <= first.n) { return planEst; }
		return last.used + (last.used - first.used) / (last.n - first.n) * (atN - last.n);
	}

	function dashFitsLaps(litres, estimated) {
		return Math.abs(litres - estimated) <= Math.max(DASH_DROP_L, 0.25 * estimated);
	}

	function dashReadingIsAfterFill(isPit, litres, stintHigh) {
		return !!isPit && stintHigh !== null && (litres < stintHigh - DASH_DROP_L || litres < stintHigh / 2);
	}

	/**
	 * A pit row's lap split at the stop, from the stop time telemetry put on
	 * it: {beforeMs (lap start to the car stopping), stoppedMs, afterMs
	 * (driving off to the crossing)}. Null on other rows, or with no stop time
	 * inside the lap (a crew tick on its own).
	 */
	// The lap table columns that belong to one fueling mode: jug counts with jugs, the rig's seconds with the rig. Every
	// other column, and every column of the other session modes, is in both. The only place this is decided.
	var FUEL_ONLY = { jugsToFull: 'jugs', jugsToEnd: 'jugs', secsToFull: 'rig' };
	/** The column keys that exist when the event fuels this way ('jugs', else the rig). */
	function inFueling(keys, fueling) {
		var mode = fueling === 'jugs' ? 'jugs' : 'rig';
		return keys.filter(function (k) { return !FUEL_ONLY[k] || FUEL_ONLY[k] === mode; });
	}
	/** The latest stop's own figures: seconds plugged in the fuel rig and the stop's length; null before the first stop. */
	function lastStopOf(rows) {
		for (var i = rows.length - 1; i >= 0; i--) {
			var r = rows[i];
			if (r.isPit && !r.predicted) {
				var plugged = num(r.seconds_plugged), stop = num(r.stop_ms);
				return { stopNo: r.stopNo || null, pluggedS: plugged, stopMs: stop !== null && stop > 0 ? stop : null };
			}
		}
		return null;
	}
	function pitSplit(row) {
		var lapMs = num(row.lap_ms);
		var before = num(row.stop_offset_ms);
		if (!Number(row.is_pit) || lapMs === null || before === null || before < 0 || before > lapMs) {
			return null;
		}
		var stopped = Math.min(Math.max(num(row.stop_ms) || 0, 0), lapMs - before);
		return { beforeMs: before, stoppedMs: stopped, afterMs: lapMs - before - stopped };
	}

	/**
	 * Practice runs: the laps from the out-lap to the next in-lap. Run 1
	 * starts with the first lap; each pit lap ends a run and the next lap
	 * starts another. Each run is keyed by the pit lap before it (null for
	 * run 1), which is how its start/end record is stored. Sets row.runNo.
	 */
	function runsOf(rows, p) {
		var runs = [];
		var run = null;
		var fuelAtStart = p.startFuel;
		rows.forEach(function (r, i) {
			if (!run) {
				run = { no: runs.length + 1, afterLapId: i > 0 ? rows[i - 1].id : null, first: i, last: i, laps: 0,
					driverId: r.driver_person_id || null, tires: r.tires, tireSetId: r.tireSetId,
					bestMs: null, greenSum: 0, greenCount: 0, fuelStart: fuelAtStart, firstLabel: r.label };
				runs.push(run);
			}
			r.runNo = run.no;
			run.last = i;
			run.lastLabel = r.label;
			if (!r.isPace) { run.laps += 1; }
			var ms = num(r.lap_ms);
			var outLap = i === run.first && i > 0;
			if (ms !== null && !r.isPace && !r.excluded && !r.isPit && !outLap) {
				if (run.bestMs === null || ms < run.bestMs) { run.bestMs = ms; }
				if (rowGreen(rows, i)) { run.greenSum += ms; run.greenCount += 1; }
			}
			if (r.isPit) {
				run.fuelEnd = r.fuelBeforeStop;
				run.endLapId = r.id;
				fuelAtStart = r.fuelLeft;
				run = null;
			} else {
				run.fuelEnd = r.fuelLeft;
				fuelAtStart = r.fuelLeft;
			}
		});
		runs.forEach(function (x) {
			x.avgGreenMs = x.greenCount ? x.greenSum / x.greenCount : null;
			x.fuelUsed = x.fuelStart !== null && x.fuelEnd !== null && x.fuelEnd !== undefined ? x.fuelStart - x.fuelEnd : null;
			x.open = !x.endLapId;
		});
		return runs;
	}

	/**
	 * Laps still to run before the flag: time left at the average green lap,
	 * less the time the fuel stops still to make will cost. The stop count
	 * depends on the lap count, so settle it in a few passes.
	 */
	function finishLaps(p, lap, fuel, rate, timeLeftMs, avgG) {
		if (!(timeLeftMs > 0) || !avgG) {
			return 0;
		}
		var n = Math.ceil(timeLeftMs / avgG - 1e-9);
		if (!p.stopCostMs) {
			return n;
		}
		for (var i = 0; i < 4; i++) {
			var stops = stopWindows(p, lap, fuel, rate, lap + n).length;
			var next = Math.max(Math.ceil((timeLeftMs - stops * p.stopCostMs) / avgG - 1e-9), 0);
			if (next === n) {
				break;
			}
			n = next;
		}
		return n;
	}

	/** Litres a full tank holds above the reserve. */
	function usableL(p) {
		return Math.max(p.capacity - p.reserve, 0);
	}

	/** Laps the fuel aboard lasts before the reserve at rate litres a lap; null with no rate. */
	function lapsToReserve(p, fuel, rate) {
		return rate > 0 ? (fuel - p.reserve) / rate : null;
	}

	/**
	 * The latest lap to pit by, toReserve laps of fuel after lap: the last lap the fuel
	 * runs above the reserve. Once it is done, the call is BOX NOW. Never before lap.
	 */
	function lastFuelLap(lap, toReserve) {
		return lap + Math.floor(Math.max(toReserve, 0) + 1e-9);
	}

	/**
	 * Full tanks still needed to reach the flag: laps the fuel aboard won't
	 * cover (down to reserve) ÷ laps per tank. 0 when it'll make it; null
	 * when there's no rate or tank to work from.
	 */
	function tanksNeeded(p, lap, fuel, rate, finishLap) {
		var usable = usableL(p);
		if (!(rate > 0) || usable <= 0) {
			return null;
		}
		var uncovered = (finishLap - lap) - lapsToReserve(p, fuel, rate);
		return uncovered > 1e-9 ? uncovered / (usable / rate) : 0;
	}

	/**
	 * Fuel stop windows for the rest of the race.
	 *
	 * latest   (forward from now): run to reserve, then a full tank per stop
	 *          → lastFuelLap(lap, laps to reserve + (k − 1) × laps per tank);
	 *          the first is the summary's pitByLap, the lap BOX NOW comes after
	 * earliest (backward from the flag): every later stint is a full tank
	 *          → finish lap − (stops still to make from this one) × laps per tank
	 *
	 * Stop k can be made anywhere from earliest to latest and still reach the
	 * flag on the fuel stops that are left. no is its number in the race,
	 * after the `done` stops already made.
	 */
	function stopWindows(p, lap, fuel, rate, finishLap, done) {
		var tanks = tanksNeeded(p, lap, fuel, rate, finishLap);
		if (!tanks) {
			return [];
		}
		var perTank = usableL(p) / rate;
		var toReserve = lapsToReserve(p, fuel, rate);
		var stops = Math.ceil(tanks - 1e-9);
		var out = [];
		for (var k = 1; k <= stops; k++) {
			var latest = lastFuelLap(lap, toReserve + (k - 1) * perTank);
			var earliest = Math.ceil(finishLap - (stops - k + 1) * perTank - 1e-9);
			earliest = Math.max(earliest, lap + 1);
			if (earliest > latest) {
				earliest = latest;
			}
			out.push({ stop: k, no: (done || 0) + k, earliest: earliest, latest: latest });
		}
		return out;
	}

	/** 'none' | 'short' (well under min drive) | 'near' (within 5 min) | 'ok' (min met) | 'over' (past max stint) */
	function stintState(ms, p) {
		if (p.maxStintMs && ms > p.maxStintMs) {
			return 'over';
		}
		if (p.minDriveMs) {
			if (ms >= p.minDriveMs) {
				return 'ok';
			}
			if (ms >= p.minDriveMs - 5 * 60 * 1000) {
				return 'near';
			}
			return 'short';
		}
		return 'none';
	}

	return {
		DRIVE_WARN_MS: DRIVE_WARN_MS,
		driveStretches: driveStretches,
		paceMs: paceMs,
		driveNow: driveNow,
		DASH_DROP_L: DASH_DROP_L,
		dashExpected: dashExpected,
		dashFitsLaps: dashFitsLaps,
		dashReadingIsAfterFill: dashReadingIsAfterFill,
		FUEL_ONLY: FUEL_ONLY,
		inFueling: inFueling,
		lastStopOf: lastStopOf,
		pitSplit: pitSplit,
		runsOf: runsOf,
		finishLaps: finishLaps,
		usableL: usableL,
		lapsToReserve: lapsToReserve,
		lastFuelLap: lastFuelLap,
		tanksNeeded: tanksNeeded,
		stopWindows: stopWindows,
		stintState: stintState
	};
});
