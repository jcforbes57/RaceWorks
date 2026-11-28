/*
 * strategy-engine.js — every calculated number on the strategy sheet.
 *
 * This is the spreadsheet's grey "calculated, don't touch" columns, written
 * as plain functions. It takes the plan (the inputs at the top of the
 * sheet) and the lap rows (what was typed during the race) and returns new
 * rows with every derived column filled in. Nothing here touches the page
 * or the server, which means:
 *
 *   - every viewer computes identical numbers from identical inputs
 *   - it works offline (the browser has everything it needs)
 *   - it can be tested on its own: `node tests/strategy-engine.test.js`
 *
 * Units: fuel in litres, time in milliseconds, distance in km. The page
 * converts for display.
 *
 * docs/strategy-formulas.md maps each spreadsheet column to the formula here
 * and notes where this deliberately differs from the sheet.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWStrategy = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	function num(v) {
		if (v === null || v === undefined || v === '') {
			return null;
		}
		var n = Number(v);
		return isFinite(n) ? n : null;
	}

	/**
	 * Normalise a plan row from the server into numbers with defaults filled in.
	 * Blank caution/pace fuel rates fall back to the next one up
	 * (pace → caution → green), the same way a missing cell would be filled by hand.
	 */
	function normalisePlan(p) {
		var capacity = num(p.tank_capacity_l) || 0;
		var green = num(p.fuel_per_lap_l) || 0;
		var caution = num(p.fuel_per_lap_caution_l);
		if (caution === null) {
			caution = green;
		}
		var pace = num(p.fuel_per_lap_pace_l);
		if (pace === null) {
			pace = caution;
		}
		var fill = num(p.full_fill_seconds);
		return {
			raceMs: num(p.race_length_ms) || 0,
			trackKm: num(p.track_length_km),
			capacity: capacity,
			reserve: num(p.reserve_l) || 0,
			startFuel: num(p.start_fuel_l) !== null ? num(p.start_fuel_l) : capacity,
			rates: { G: green, Y: caution, GY: (green + caution) / 2, YG: (green + caution) / 2, P: pace },
			green: green,
			targetMs: num(p.target_lap_ms) || 0,
			refuelRate: fill && fill > 0 ? capacity / fill : null,   // litres per second
			requiredStops: num(p.required_stops) || 0,
			minStopMs: num(p.min_stop_ms),
			pitLaneMs: num(p.pit_lane_ms),
			minDriveMs: num(p.min_drive_ms),
			maxStintMs: num(p.max_stint_ms)
		};
	}

	/**
	 * The "before the race" numbers from the top of the sheet:
	 * laps per tank, time per tank, estimated total laps/fuel/distance, stops.
	 */
	function planSummary(plan) {
		var p = normalisePlan(plan);
		var usable = Math.max(p.capacity - p.reserve, 0);
		var lapsPerTank = p.green > 0 ? usable / p.green : null;
		var totalLaps = p.targetMs > 0 ? p.raceMs / p.targetMs : null;
		var totalFuel = totalLaps !== null ? totalLaps * p.green : null;
		var startUsable = Math.max(p.startFuel - p.reserve, 0);
		// Fuel still needed after the starting tank runs down to reserve,
		// in tanks. 0.8 means "most of one more tank" → one stop.
		var extraTanks = totalFuel !== null && usable > 0 ? Math.max(totalFuel - startUsable, 0) / usable : null;
		var fuelStops = extraTanks !== null ? Math.ceil(extraTanks - 1e-9) : null;
		return {
			usable: usable,
			lapsPerTank: lapsPerTank,
			timePerTankMs: lapsPerTank !== null ? lapsPerTank * p.targetMs : null,
			totalLaps: totalLaps,
			totalFuel: totalFuel,
			totalKm: totalLaps !== null && p.trackKm ? totalLaps * p.trackKm : null,
			refuelRate: p.refuelRate,
			extraTanks: extraTanks,
			fuelStops: fuelStops,
			plannedStops: fuelStops !== null ? Math.max(fuelStops, p.requiredStops) : p.requiredStops,
			// Time to fill an empty-to-full tank isn't the stop time: the rules'
			// minimum stop time is, if it's longer.
			fullFillMs: p.refuelRate ? (p.capacity / p.refuelRate) * 1000 : null
		};
	}

	/**
	 * Run the lap log. Returns { rows, summary }: each row is the input lap
	 * plus calculated fields; summary is the state after the last lap.
	 */
	function compute(plan, laps) {
		var p = normalisePlan(plan);
		var usable = Math.max(p.capacity - p.reserve, 0);
		var rows = [];

		var fuel = p.startFuel;          // estimated litres in the tank right now
		var stintStartFuel = p.startFuel;
		var usedThisStint = 0;
		var sinceStop = 0;
		var raceLap = 0;
		var paceLap = 0;
		var elapsed = 0;                 // race time from the green flag (pace laps excluded)
		var greenSum = 0;
		var greenCount = 0;
		var bestMs = null;
		var stintMs = 0;
		var stintDriver = null;
		var stops = 0;
		var prevPit = false;
		var dashRate = null;             // measured litres/lap from the latest dash reading

		var ordered = laps.filter(function (l) { return !l.deleted_at && !l.deleted; })
			.slice().sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });

		ordered.forEach(function (lap, index) {
			var flag = lap.flag || 'G';
			var isPace = flag === 'P';
			var isPit = !!Number(lap.is_pit);
			var lapMs = num(lap.lap_ms);
			var row = Object.assign({}, lap);

			// A fuel reading on a non-pit row is the fuel at the start of that lap.
			var inCar = num(lap.fuel_in_car_l);
			if (inCar !== null && !isPit) {
				fuel = inCar;
				stintStartFuel = inCar;
				usedThisStint = 0;
			}

			var burn = p.rates[flag] !== undefined ? p.rates[flag] : p.green;
			fuel -= burn;
			usedThisStint += burn;

			if (isPace) {
				paceLap += 1;
				row.label = 'P' + paceLap;
			} else {
				raceLap += 1;
				row.label = String(raceLap);
				if (lapMs !== null) {
					elapsed += lapMs;
					if (bestMs === null || lapMs < bestMs) {
						bestMs = lapMs;
					}
				}
			}

			// Average green lap leaves out pit (in) laps and out laps, which
			// would drag the average and every "laps left" figure off.
			if (flag === 'G' && !isPit && !prevPit && lapMs !== null) {
				greenSum += lapMs;
				greenCount += 1;
			}

			// Driver stint time: resets when the driver changes at a stop;
			// the pit lap itself isn't counted toward either driver.
			var driver = lap.driver_person_id || null;
			if (isPit && driver !== stintDriver && index > 0) {
				stintMs = 0;
			} else if (driver !== stintDriver && index > 0) {
				stintMs = lapMs || 0;
			} else if (!isPace) {
				stintMs += lapMs || 0;
			}
			stintDriver = driver;

			// Dash reading: actual litres used since the last fill.
			var dashUsed = num(lap.dash_fuel_used_l);
			var dashLeft = null;
			if (dashUsed !== null) {
				dashLeft = stintStartFuel - dashUsed;
				if (sinceStop + 1 > 0) {
					dashRate = dashUsed / (sinceStop + 1);
				}
			}

			var fuelBeforeStop = fuel;
			var added = null;
			if (isPit) {
				stops += 1;
				var addedL = num(lap.fuel_added_l);
				var plugged = num(lap.seconds_plugged);
				if (inCar !== null) {
					fuel = inCar;
				} else if (addedL !== null) {
					fuel = Math.min(p.capacity, fuel + addedL);
				} else if (plugged !== null && p.refuelRate) {
					fuel = Math.min(p.capacity, fuel + plugged * p.refuelRate);
				} else {
					fuel = p.capacity;   // no detail typed: assume filled up
				}
				added = fuel - fuelBeforeStop;
				stintStartFuel = fuel;
				usedThisStint = 0;
				sinceStop = 0;
			} else {
				sinceStop += 1;
			}

			var avgGreen = greenCount > 0 ? greenSum / greenCount : (p.targetMs || null);
			var avgLap = raceLap > 0 && elapsed > 0 ? elapsed / raceLap : null;
			var timeLeft = p.raceMs - elapsed;
			var lapsLeftGreen = avgGreen ? Math.max(timeLeft, 0) / avgGreen : null;
			var lapsLeftAvg = avgLap ? Math.max(timeLeft, 0) / avgLap : lapsLeftGreen;
			var lapsToReserve = p.green > 0 ? (fuel - p.reserve) / p.green : null;
			var fuelToFinish = lapsLeftAvg !== null ? lapsLeftAvg * p.green : null;
			var shortfall = fuelToFinish !== null ? fuelToFinish - (fuel - p.reserve) : null;

			row.flag = flag;
			row.isPace = isPace;
			row.isPit = isPit;
			row.raceLap = raceLap;
			row.sinceStop = sinceStop;
			row.fuelLeft = fuel;
			row.fuelBeforeStop = isPit ? fuelBeforeStop : null;
			row.fuelAdded = added;
			row.usedThisStint = usedThisStint;
			row.lapsToReserve = lapsToReserve;
			row.timeToReserveMs = lapsToReserve !== null && avgGreen ? lapsToReserve * avgGreen : null;
			row.secsToFull = p.refuelRate ? Math.max(p.capacity - fuel, 0) / p.refuelRate : null;
			row.dashLeft = dashLeft;
			row.dashLapsLeft = dashLeft !== null && p.green > 0 ? (dashLeft - p.reserve) / p.green : null;
			row.avgGreenMs = greenCount > 0 ? greenSum / greenCount : null;
			row.avgLapMs = avgLap;
			row.elapsedMs = elapsed;
			row.timeLeftMs = timeLeft;
			row.lapsLeftGreen = lapsLeftGreen;
			row.lapsLeftAvg = lapsLeftAvg;
			row.fuelToFinish = fuelToFinish;
			// Fractional tanks still needed after this one, and the whole stops that means.
			row.tanksLeft = shortfall !== null && usable > 0 ? Math.max(shortfall, 0) / usable : null;
			row.stopsLeft = row.tanksLeft !== null ? Math.ceil(row.tanksLeft - 1e-9) : null;
			row.stintMs = stintMs;
			row.stintState = stintState(stintMs, p);
			row.lowFuel = lapsToReserve !== null && lapsToReserve < 2;
			rows.push(row);
			prevPit = isPit;
		});

		var last = rows.length ? rows[rows.length - 1] : null;
		var summary = {
			plan: planSummary(plan),
			lap: raceLap,
			paceLaps: paceLap,
			stops: stops,
			requiredStopsLeft: Math.max(p.requiredStops - stops, 0),
			elapsedMs: elapsed,
			timeLeftMs: p.raceMs - elapsed,
			fuelLeft: fuel,
			lapsToReserve: last ? last.lapsToReserve : (p.green > 0 ? (fuel - p.reserve) / p.green : null),
			pitByLap: null,
			avgGreenMs: greenCount > 0 ? greenSum / greenCount : null,
			bestMs: bestMs,
			lastMs: last ? num(last.lap_ms) : null,
			lapsLeftGreen: last ? last.lapsLeftGreen : (p.targetMs ? p.raceMs / p.targetMs : null),
			lapsLeftAvg: last ? last.lapsLeftAvg : (p.targetMs ? p.raceMs / p.targetMs : null),
			stopsLeft: last ? last.stopsLeft : planSummary(plan).fuelStops,
			tanksLeft: last ? last.tanksLeft : planSummary(plan).extraTanks,
			stintMs: last ? last.stintMs : 0,
			stintState: last ? last.stintState : 'none',
			minDriveLeftMs: p.minDriveMs !== null ? Math.max(p.minDriveMs - (last ? last.stintMs : 0), 0) : null,
			dashRate: dashRate,
			fuelToAddToFinish: null,
			secondsToAddToFinish: null,
			canFinishOnNextFill: null,
			windowOpensLap: null
		};
		if (summary.lapsToReserve !== null) {
			summary.pitByLap = raceLap + Math.floor(Math.max(summary.lapsToReserve, 0));
		}
		// The final-stint numbers: "stop now and add X litres to finish".
		if (last && last.fuelToFinish !== null) {
			var need = last.fuelToFinish + p.reserve - fuel;
			summary.fuelToAddToFinish = Math.max(need, 0);
			summary.canFinishOnNextFill = need <= Math.max(p.capacity - fuel, 0) + 1e-9;
			summary.secondsToAddToFinish = p.refuelRate ? summary.fuelToAddToFinish / p.refuelRate : null;
			// Pit window for the last stop. At a steady pace the fuel needed
			// to finish doesn't change lap to lap (laps left and fuel left both
			// drop by one lap's worth), while the room in the tank grows. The
			// window opens on the first lap where the room covers the need.
			if (summary.stopsLeft === 1 && p.green > 0) {
				var lapsUntilRoom = (need - (p.capacity - fuel)) / p.green;
				summary.windowOpensLap = raceLap + Math.max(0, Math.ceil(lapsUntilRoom - 1e-9));
			}
		}
		return { rows: rows, summary: summary };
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

	/** 95500 → "1:35.500"; 7200000 → "2:00:00.000" with hours. */
	function fmtMs(ms, withHours, decimals) {
		if (ms === null || ms === undefined || !isFinite(ms)) {
			return '';
		}
		var d = decimals === undefined ? 3 : decimals;
		var sign = ms < 0 ? '-' : '';
		ms = Math.abs(Math.round(ms));
		var h = Math.floor(ms / 3600000);
		var m = Math.floor((ms % 3600000) / 60000);
		var s = (ms % 60000) / 1000;
		var sText = d > 0 ? s.toFixed(d) : String(Math.floor(s));
		if (s < 10) {
			sText = '0' + sText;
		}
		if (withHours || h > 0) {
			return sign + h + ':' + (m < 10 ? '0' : '') + m + ':' + sText;
		}
		return sign + m + ':' + sText;
	}

	/** "1:35.5", "95.5", "2:00:00" → milliseconds (null if it can't be read). */
	function parseMs(text) {
		var t = String(text === undefined || text === null ? '' : text).trim();
		if (t === '') {
			return null;
		}
		var m = /^(-)?(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(t);
		if (!m) {
			return null;
		}
		var hours = 0;
		var minutes = 0;
		if (m[3] !== undefined) {
			hours = Number(m[2]);
			minutes = Number(m[3]);
		} else if (m[2] !== undefined) {
			minutes = Number(m[2]);
		}
		var ms = Math.round((hours * 3600 + minutes * 60 + Number(m[4])) * 1000);
		return m[1] ? -ms : ms;
	}

	return {
		compute: compute,
		planSummary: planSummary,
		normalisePlan: normalisePlan,
		fmtMs: fmtMs,
		parseMs: parseMs
	};
});
