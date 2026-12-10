/*
 * Tests for public/js/strategy-engine.js. Run with:
 *
 *     node tests/strategy-engine.test.js
 *
 * The plan below is the one from the IMS strategy spreadsheet (2 hour race,
 * 79.5 L usable, 2.0 L reserve, 1.95 L/lap, 1:35.500 target, 52 s fill),
 * so the "before the race" numbers can be checked against the sheet's
 * top rows directly.
 */
'use strict';

const assert = require('assert');
const S = require('../public/js/strategy-engine.js');

let passed = 0;
function test(name, fn) {
	try {
		fn();
		passed++;
	} catch (e) {
		console.error('FAIL: ' + name);
		console.error(e.message);
		process.exitCode = 1;
	}
}
const near = (actual, expected, tolerance, label) =>
	assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected}, got ${actual}`);

const imsPlan = {
	race_length_ms: 7200000,
	track_length_km: 3.925,
	tank_capacity_l: 79.5,
	reserve_l: 2.0,
	start_fuel_l: null,
	fuel_per_lap_l: 1.95,
	fuel_per_lap_caution_l: null,
	fuel_per_lap_pace_l: 1.6,
	target_lap_ms: 95500,
	full_fill_seconds: 52,
	required_stops: 0,
	min_drive_ms: 40 * 60000,
	max_stint_ms: 60 * 60000,
};

// Build lap rows: [flag, lap time "1:35.2", options]
function laps(spec) {
	return spec.map((s, i) => Object.assign({
		id: 'lap-' + i,
		seq: i + 1,
		flag: s[0],
		lap_ms: S.parseMs(s[1]),
		driver_person_id: s[2] || 'lance',
		is_pit: 0,
	}, s[3] || {}));
}

test('plan summary matches the spreadsheet header', () => {
	const p = S.planSummary(imsPlan);
	near(p.lapsPerTank, 39.7, 0.05, 'Est. laps/tank');
	near(p.timePerTankMs / 1000, 3795.6, 0.5, 'Est. time/tank (1:03:15.6)');
	near(p.totalLaps, 75.4, 0.05, 'Est. total green laps');
	near(p.totalFuel, 147.0, 0.05, 'Est. total fuel');
	near(p.totalKm, 295.9, 0.05, 'Est. total distance');
	near(p.refuelRate, 1.53, 0.002, 'Refuel L/s (sheet shows 79.5 / 52 rounded)');
	assert.strictEqual(p.fuelStops, 1, 'one fuel stop needed for 147 L with a 79.5 L tank');
});

test('durations parse and format both ways', () => {
	assert.strictEqual(S.parseMs('1:35.5'), 95500);
	assert.strictEqual(S.parseMs('95.5'), 95500);
	assert.strictEqual(S.parseMs('2:00:00'), 7200000);
	assert.strictEqual(S.parseMs('0:40:00.000'), 2400000);
	assert.strictEqual(S.parseMs('nonsense'), null);
	assert.strictEqual(S.fmtMs(95500), '1:35.500');
	assert.strictEqual(S.fmtMs(7200000, true), '2:00:00.000');
	assert.strictEqual(S.fmtMs(65432, false, 1), '1:05.4');
});

test('fuel burns at the flag rate and pace laps are numbered separately', () => {
	const r = S.compute(imsPlan, laps([['P', '0'], ['P', '0'], ['G', '2:07.434'], ['Y', '1:44.354']]));
	assert.deepStrictEqual(r.rows.map(x => x.label), ['P1', 'P2', '1', '2']);
	near(r.rows[1].fuelLeft, 79.5 - 1.6 * 2, 1e-9, 'after two pace laps');
	near(r.rows[3].fuelLeft, 79.5 - 3.2 - 1.95 * 2, 1e-9, 'yellow uses the green rate when no caution rate is set');
	assert.strictEqual(r.summary.lap, 2);
	assert.strictEqual(r.summary.elapsedMs, 127434 + 104354, 'pace laps do not count toward race time');
});

test('a red flag lap burns at the caution rate, a black flag lap at the racing rate; neither is a green lap', () => {
	const plan = Object.assign({}, imsPlan, { fuel_per_lap_caution_l: 1 });
	const r = S.compute(plan, laps([['G', '2:00'], ['R', '9:00'], ['B', '3:00'], ['G', '2:02']]));
	near(r.rows[1].fuelLeft - r.rows[2].fuelLeft, 1.95, 1e-9, 'black flag lap at the racing rate');
	near(r.rows[0].fuelLeft - r.rows[1].fuelLeft, 1, 1e-9, 'red flag lap at the caution rate');
	assert.strictEqual(r.summary.avgGreenMs, 122000, 'the average green lap leaves out red and black laps, and lap 1 (the start)');
	assert.deepStrictEqual(r.rows.map(x => x.flag), ['G', 'R', 'B', 'G']);
});

test('a fuel reading is the fuel at the end of that lap, as in the sheet (F = M)', () => {
	const r = S.compute(imsPlan, laps([['P', '0', 'lance', { fuel_in_car_l: 80.26 }], ['G', '1:35']]));
	near(r.rows[0].fuelLeft, 80.26, 1e-9, 'row with the reading');
	near(r.rows[1].fuelLeft, 80.26 - 1.95, 1e-9, 'continues from the reading');
});

test('replays the IMS sheet rows 6-9 with the driver table (Lance 1.95, LanceY 1.6)', () => {
	const plan = Object.assign({}, imsPlan, { fuel_per_lap_pace_l: null, driver_rates: { lance: { green_l: 1.95, caution_l: 1.6 } } });
	const r = S.compute(plan, laps([
		['P', '0:01', 'lance', { fuel_in_car_l: 80.26 }],   // F6 = M6
		['P', '0', 'lance'],                                // F7 = F6 - LanceY
		['G', '2:07.434', 'lance'],                         // F8 = F7 - Lance
		['G', '1:34.729', 'lance'],                         // F9
	]));
	near(r.rows[1].fuelLeft, 78.66, 0.005, 'F7 (sheet 78.7)');
	near(r.rows[2].fuelLeft, 76.71, 0.005, 'F8 (sheet 76.7)');
	near(r.rows[3].fuelLeft, 74.76, 0.005, 'F9 (sheet 74.8)');
	near(r.rows[3].lapsToReserve, (74.76 - 2) / 1.95, 0.01, 'I9 Fuel Laps 2go (sheet 37.3)');
	near(r.rows[3].secsToFull, (79.5 - 74.76) / (79.5 / 52), 0.01, 'H9 Secs2Full (sheet 3.1)');
});

test('pit stop refuels from fuel in car, litres added, seconds plugged or a full fill', () => {
	const base = [['G', '1:35'], ['G', '1:35']];
	const inCar = S.compute(imsPlan, laps(base.concat([['G', '3:12', 'harry', { is_pit: 1, fuel_in_car_l: 79 }]])));
	near(inCar.summary.fuelLeft, 79, 1e-9, 'fuel in car wins');
	near(inCar.rows[2].fuelBeforeStop, 79.5 - 1.95 * 3, 1e-9, 'fuel before the stop is kept for reference');

	const added = S.compute(imsPlan, laps(base.concat([['G', '3:12', 'harry', { is_pit: 1, fuel_added_l: 3 }]])));
	near(added.summary.fuelLeft, 79.5 - 1.95 * 3 + 3, 1e-9, 'litres added');

	const plugged = S.compute(imsPlan, laps(base.concat([['G', '3:12', 'harry', { is_pit: 1, seconds_plugged: 2 }]])));
	near(plugged.summary.fuelLeft, 79.5 - 1.95 * 3 + 2 * (79.5 / 52), 1e-9, 'seconds plugged x refuel rate');

	const full = S.compute(imsPlan, laps(base.concat([['G', '3:12', 'harry', { is_pit: 1 }]])));
	near(full.summary.fuelLeft, 79.5, 1e-9, 'no detail means filled up');
	assert.strictEqual(full.rows[2].sinceStop, 0, 'laps since stop resets on the pit lap');
	assert.strictEqual(full.summary.stops, 1);
});

// The pit lap's burn split at the stop: before it from the old fuel, after the fill from the new.
const pitLap = (extra) => laps([['G', '1:40'], ['G', '1:40'], ['G', '1:40'], ['G', '3:20', null, Object.assign({ is_pit: 1, full_tank: 1 }, extra)]]);

test('pit lap split: box past the line, nearly the whole long lap is after the fill', () => {
	const r = S.compute(imsPlan, pitLap({ stop_offset_ms: 5000, stop_ms: 60000 }));
	const pit = r.rows[3];
	near(pit.fuelBeforeStop, 79.5 - 3 * 1.95 - 1.95 * 5 / 140, 1e-9, 'before the stop: 5 s of 140 s moving');
	near(pit.fuelLeft, 79.5 - 1.95 * 135 / 140, 1e-9, 'at the crossing: full less the 135 s driven after the fill');
	near(r.summary.lapsToReserve, (79.5 - 1.95 * 135 / 140 - 2) / 1.95, 1e-9);
});

test('pit lap split: box before the line, nearly the whole lap is before the stop', () => {
	const pit = S.compute(imsPlan, pitLap({ stop_offset_ms: 130000, stop_ms: 60000 })).rows[3];
	near(pit.fuelBeforeStop, 79.5 - 3 * 1.95 - 1.95 * 130 / 140, 1e-9);
	near(pit.fuelLeft, 79.5 - 1.95 * 10 / 140, 1e-9, 'about full at the crossing');
});

test('pit lap split: the measured L/lap counts only the laps driven since the fill', () => {
	const rows = laps([['G', '1:40'], ['G', '3:20', null, { is_pit: 1, full_tank: 1, stop_offset_ms: 5000, stop_ms: 60000 }],
		['G', '1:40'], ['G', '1:40'], ['G', '3:20', null, { is_pit: 1, fuel_added_l: 9, stop_offset_ms: 70000, stop_ms: 60000 }]]);
	const r = S.compute(imsPlan, rows);
	near(r.rows[4].measuredRate, 9 / (135 / 140 + 2 + 70 / 140), 1e-9, 'after the first fill 135 of 140 s, two laps, then 70 of 140 s to the stop');
});

test('pit lap split: a typed fuel in car on the pit row is the fuel at the line', () => {
	const pit = S.compute(imsPlan, pitLap({ full_tank: 0, fuel_in_car_l: 60, stop_offset_ms: 5000, stop_ms: 60000 })).rows[3];
	assert.strictEqual(pit.fuelLeft, 60);
});

test('pit lap split: a dash reading after the fill on the pit row is the measurement at the line', () => {
	const rows = laps([['G', '1:40', null, { dash_fuel_used_l: 1.9 }], ['G', '1:40', null, { dash_fuel_used_l: 3.9 }], ['G', '1:40', null, { dash_fuel_used_l: 5.8 }],
		['G', '3:20', null, { is_pit: 1, full_tank: 1, stop_offset_ms: 5000, stop_ms: 60000, dash_fuel_used_l: 1.5 }]]);
	assert.strictEqual(S.compute(imsPlan, rows).rows[3].fuelLeft, 79.5 - 1.5);
});

test('pit lap split: no stop time (a crew tick only) keeps the whole lap before the fill', () => {
	const pit = S.compute(imsPlan, pitLap({})).rows[3];
	near(pit.fuelBeforeStop, 79.5 - 4 * 1.95, 1e-9);
	assert.strictEqual(pit.fuelLeft, 79.5);
	assert.strictEqual(S.pitSplit(pit), null);
	assert.deepStrictEqual(S.pitSplit({ is_pit: 1, lap_ms: 200000, stop_offset_ms: 5000, stop_ms: 60000 }), { beforeMs: 5000, stoppedMs: 60000, afterMs: 135000 });
	assert.strictEqual(S.pitSplit({ is_pit: 1, lap_ms: 200000, stop_offset_ms: 250000 }), null, 'a stop time outside the lap is not used');
	assert.strictEqual(S.pitSplit({ is_pit: 0, lap_ms: 200000, stop_offset_ms: 5000 }), null, 'only on a pit row');
});

test('average green lap skips pit laps and out laps', () => {
	const r = S.compute(imsPlan, laps([
		['G', '1:35'], ['G', '1:37'],
		['G', '3:12', 'harry', { is_pit: 1 }],   // in lap
		['G', '2:15', 'harry'],                  // out lap
		['G', '1:36', 'harry'],
	]));
	near(r.summary.avgGreenMs, (97000 + 96000) / 2, 1e-6, 'avg green: lap 1 (the start), the in-lap and the out-lap left out');
});

test('driver stint time resets at a driver change in the pits', () => {
	const r = S.compute(imsPlan, laps([
		['G', '20:00', 'lance'], ['G', '20:00', 'lance'],
		['G', '3:00', 'harry', { is_pit: 1 }],
		['G', '2:00', 'harry'],
	]));
	assert.strictEqual(r.rows[1].stintMs, 40 * 60000);
	assert.strictEqual(r.rows[1].stintState, 'ok', '40:00 meets the 40 min minimum');
	assert.strictEqual(r.rows[2].stintMs, 0, 'pit lap counts for nobody');
	assert.strictEqual(r.rows[3].stintMs, 2 * 60000);
	assert.strictEqual(r.rows[3].stintState, 'short');
});

test('stint warnings: near the minimum, and past the maximum', () => {
	const near35 = S.compute(imsPlan, laps([['G', '36:00']]));
	assert.strictEqual(near35.summary.stintState, 'near', 'within 5 min of the minimum');
	const over = S.compute(imsPlan, laps([['G', '61:00']]));
	assert.strictEqual(over.summary.stintState, 'over');
});

test('laps left, stops left and the pit window', () => {
	// 30 green laps at 1:36: 48 minutes gone, 72 left.
	const spec = [];
	for (let i = 0; i < 30; i++) {
		spec.push(['G', '1:36']);
	}
	const r = S.compute(imsPlan, laps(spec));
	const s = r.summary;
	near(s.timeLeftMs, 7200000 - 30 * 96000, 1e-6, 'time left');
	near(s.lapsLeftGreen, (7200000 - 30 * 96000) / 96000, 1e-6, 'laps left at green pace');
	near(s.fuelLeft, 79.5 - 30 * 1.95, 1e-9, 'fuel left');
	near(s.lapsToReserve, (79.5 - 58.5 - 2) / 1.95, 1e-9, 'laps to reserve');
	assert.strictEqual(s.pitByLap, 30 + Math.floor((79.5 - 58.5 - 2) / 1.95), 'pit by lap');
	assert.strictEqual(s.stopsLeft, 1, 'one more stop');
	// Sheet FuelLiters2End: ((max laps x L/lap + one more lap) - fuel) + reserve
	// = (45 + 1) x 1.95 - 21 + 2 = 70.7 L. The tank only has room for 58.5 L now.
	near(s.fuelToAddToFinish, 46 * 1.95 - 21 + 2, 1e-6, 'litres to add at the stop');
	near(s.secondsToAddToFinish, 70.7 / (79.5 / 52), 1e-6, 'sheet FuelS2End');
	assert.strictEqual(s.canFinishOnNextFill, false, 'stopping now is too early to finish on one fill');
	// Room grows 1.95 L a lap: (70.7 - 58.5) / 1.95 = 6.3 → window opens lap 37.
	assert.strictEqual(s.windowOpensLap, 37, 'pit window opens');
	near(s.lapsLeftAvg, 45 + 1, 1e-6, 'laps to go includes the lap in progress at the flag (sheet Lap2Go +1)');
	near(s.lapsLeftGreen, 45, 1e-6, 'max laps (sheet MaxL2Go) has no +1');

	const later = S.compute(imsPlan, laps(spec.concat(Array(7).fill(['G', '1:36']))));
	assert.strictEqual(later.summary.canFinishOnNextFill, true, 'by lap 37 one fill reaches the flag');
	near(later.summary.fuelToAddToFinish, 70.7, 1e-6, 'need stays constant at a steady pace');
});

test('after the flag, nothing is left to run', () => {
	const spec = [];
	for (let i = 0; i < 80; i++) {
		spec.push(['G', '1:36']);
	}
	const r = S.compute(imsPlan, laps(spec));
	assert.strictEqual(r.summary.lapsLeftAvg, 0);
	assert.strictEqual(r.summary.lapsLeftGreen, 0);
	assert.strictEqual(r.summary.fuelToAddToFinish, 0);
});

test('driver rates and fuel-save laps (Harry 1.95 / HarryY 1.6 / HarryFS 1.75)', () => {
	const plan = Object.assign({}, imsPlan, { driver_rates: { harry: { green_l: 1.95, caution_l: 1.6, save_l: 1.75 } }, fuel_per_lap_pace_l: null });
	const r = S.compute(plan, laps([
		['G', '1:35', 'harry'],
		['G', '1:36', 'harry', { fuel_save: 1 }],
		['Y', '2:50', 'harry'],
		['G', '1:35', 'other'],   // no own rates → the plan's 1.95
	]));
	assert.deepStrictEqual(r.rows.map(x => Math.round(x.burn * 100) / 100), [1.95, 1.75, 1.6, 1.95]);
	near(r.rows[1].lapsToReserve, r.rows[1].fuelLeft / 1.75 - 2 / 1.75, 1e-9, 'laps to reserve at the fuel-save rate while saving');
});

test('jugs: weighed fuel goes to the matching pit stop; typed litres and fuel readings still win', () => {
	const plan = Object.assign({}, imsPlan, { fueling: 'jugs', fuel_stops: [{ stop_no: 1, litres: 65.74 }, { stop_no: 2, litres: 50 }] });
	const base = [['G', '1:35'], ['G', '1:35']];
	const r = S.compute(plan, laps(base.concat([
		['G', '3:12', 'harry', { is_pit: 1 }],
		['G', '1:35'],
		['G', '3:12', 'harry', { is_pit: 1, fuel_added_l: 40 }],
	])));
	const before1 = 79.5 - 3 * 1.95;
	near(r.rows[2].fuelLeft, Math.min(79.5, before1 + 65.74), 1e-9, 'stop 1 from the jugs');
	assert.strictEqual(r.rows[2].fuelSource, 'jugs');
	near(r.rows[2].fuelAdded, 65.74, 1e-9, 'the weighed litres are shown as measured, not capped');
	near(r.rows[2].fuelOver, 65.74 - (79.5 - before1), 1e-9, 'how far the estimate under-counted');
	near(r.rows[2].measuredRate, 65.74 / 3, 1e-9, 'measured L/lap for the stint (full tank at the start)');
	assert.strictEqual(r.rows[4].fuelSource, 'typed', 'typed litres beat the weighed number');
});

test('jugs to full and jugs to end use the fuel per jug (22 L unless set or measured)', () => {
	const spec = [];
	for (let i = 0; i < 10; i++) {
		spec.push(['G', '1:36']);
	}
	const def = S.compute(Object.assign({}, imsPlan, { fueling: 'jugs' }), laps(spec));
	near(def.summary.jugsToFull, (10 * 1.95) / 22, 1e-9, 'default 22 L per jug, as the sheet');
	assert.strictEqual(def.summary.jugFillSource, 'default');
	const measured = S.compute(Object.assign({}, imsPlan, { fueling: 'jugs', measured_jug_fill_l: 22.8 }), laps(spec));
	near(measured.summary.jugsToFull, 19.5 / 22.8, 1e-9, 'measured average fill');
	const set = S.compute(Object.assign({}, imsPlan, { fueling: 'jugs', jug_fill_l: 20, measured_jug_fill_l: 22.8 }), laps(spec));
	near(set.summary.jugsToFull, 19.5 / 20, 1e-9, 'the plan\'s value wins');
	near(set.summary.jugsToEnd, set.summary.lapsLeftAvg * 1.95 / 20, 1e-9, 'sheet jugs2End = laps to go x L/lap / jug');
});

test('stint time resets at every pit stop, even without a driver change', () => {
	const r = S.compute(imsPlan, laps([
		['G', '20:00', 'lance'], ['G', '3:00', 'lance', { is_pit: 1 }], ['G', '2:00', 'lance'],
	]));
	assert.strictEqual(r.rows[1].stintMs, 0);
	assert.strictEqual(r.rows[2].stintMs, 2 * 60000);
});

test('deleted laps are ignored and rows follow seq, not array order', () => {
	const rows = laps([['G', '1:35'], ['G', '1:36'], ['G', '1:37']]);
	rows[1].deleted_at = '2026-12-05 12:00:00';
	rows.reverse();
	const r = S.compute(imsPlan, rows);
	assert.deepStrictEqual(r.rows.map(x => x.lap_ms), [95000, 97000]);
});

test('stop windows: latest forward from now, earliest backward from the flag', () => {
	const spec = [];
	for (let i = 0; i < 30; i++) {
		spec.push(['G', '1:36']);
	}
	const s = S.compute(imsPlan, laps(spec)).summary;
	// 72 min left at 1:36 = 45 laps → flag at lap 75. Fuel 21 L, reserve 2, 1.95 L/lap.
	assert.strictEqual(s.finishLap, 75);
	assert.strictEqual(s.windows.length, 1);
	assert.strictEqual(s.windows[0].latest, 30 + Math.floor(19 / 1.95), 'latest = lap + laps to reserve');
	assert.strictEqual(s.windows[0].earliest, Math.ceil(75 - 77.5 / 1.95), 'earliest = flag - one full tank');
});

test('two-stop race: windows chain one full tank apart', () => {
	const plan = Object.assign({}, imsPlan, { race_length_ms: 3 * 3600000 });
	const s = S.compute(plan, []).summary;
	// 3 h at 1:35.5 → 114 laps, less two stops' fill time (2 × 52 s) → 112 laps
	// to the flag; 39.7 laps per tank, 39.7 to reserve from the start.
	assert.strictEqual(s.finishLap, 112);
	assert.strictEqual(s.windows.length, 2);
	const perTank = 77.5 / 1.95;
	assert.strictEqual(s.windows[0].latest, Math.floor(perTank));
	assert.strictEqual(s.windows[1].latest, Math.floor(2 * perTank));
	assert.strictEqual(s.windows[1].earliest, Math.ceil(112 - perTank));
	assert.ok(s.windows[0].earliest <= s.windows[0].latest && s.windows[1].earliest <= s.windows[1].latest);
});

test('forecast fills the race with predicted laps and stops that reach the flag', () => {
	const spec = [];
	for (let i = 0; i < 30; i++) {
		spec.push(['G', '1:36']);
	}
	const f = S.forecast(imsPlan, laps(spec));
	const predicted = f.rows.filter(r => r.predicted);
	assert.strictEqual(f.rows.length - predicted.length, 30, 'real laps first');
	assert.strictEqual(predicted.length, 45, 'predicted to the flag');
	assert.ok(predicted.every(r => r.id === 'forecast-' + r.seq), 'a forecast row\'s id follows its lap number, so an open editor stays on that lap as laps arrive');
	const pit = predicted.find(r => r.isPit);
	assert.strictEqual(pit.raceLap, f.summary.windows[0].latest, 'predicted stop at the latest lap of the window');
	assert.ok(f.rows[f.rows.length - 1].fuelLeft >= 2, 'still above reserve at the flag');
	assert.strictEqual(f.summary.lap, 30, 'summary is from real laps only');
	const before = S.forecast(imsPlan, []);
	assert.ok(before.rows.length >= 75 && before.rows.every(r => r.predicted), 'before the start, the whole race is predicted');
});

test('a dash reading replaces the estimate and everything after counts down from it', () => {
	const spec = [];
	for (let i = 0; i < 8; i++) {
		spec.push(['G', '1:36', null, i === 4 ? { dash_fuel_used_l: 12.0 } : {}]);
	}
	const rows = S.compute(imsPlan, laps(spec)).rows;
	near(rows[4].usedEst, 5 * 1.95, 0.001, 'Used est on the dash lap is what the rates said');
	assert.strictEqual(rows[4].usedDash, 12.0);
	near(rows[4].fuelLeft, 79.5 - 12.0, 0.001, 'fuel left comes from the dash');
	near(rows[4].lapsToReserve, (79.5 - 12.0 - 2.0) / 1.95, 0.001, 'laps to reserve follows');
	near(rows[5].fuelLeft, 79.5 - 12.0 - 1.95, 0.001, 'next lap counts down from the dash figure');
	near(rows[5].usedEst, 12.0 + 1.95, 0.001, 'and the estimate carries on from it');
	// A pit-lap dash reading sets the fuel before the fill.
	const pitSpec = spec.slice(0, 7).concat([['G', '2:10', null, { is_pit: 1, dash_fuel_used_l: 20.0, fuel_added_l: 20.0 }]]);
	const pit = S.compute(imsPlan, laps(pitSpec)).rows[7];
	near(pit.fuelBeforeStop, 79.5 - 20.0, 0.001, 'in-lap dash sets the fuel before the stop');
	near(pit.fuelLeft, 79.5, 0.001, 'and the 20 L added fills it back up');
});

test('full tank: fuel comes from capacity, litres added are information only', () => {
	const spec = [];
	for (let i = 0; i < 10; i++) {
		spec.push(['G', '1:36']);
	}
	// 10 laps at 1.95 = 19.5 used; 25 L "added" (more than fits) on a full fill.
	spec.push(['G', '2:10', null, { is_pit: 1, full_tank: 1, fuel_added_l: 25.0 }]);
	spec.push(['G', '1:36']);
	const rows = S.compute(imsPlan, laps(spec)).rows;
	near(rows[10].fuelLeft, 79.5, 0.001, 'full tank leaves with the usable capacity');
	assert.strictEqual(rows[10].fuelSource, 'full');
	assert.strictEqual(rows[10].fuelAdded, 25.0, 'added is shown as typed');
	near(rows[10].measuredRate, 25.0 / 11, 0.001, 'and still measures the stint');
	near(rows[11].fuelLeft, 79.5 - 1.95, 0.001, 'next lap counts down from full');
	// Not ticked: remaining + added (a short fill on purpose).
	spec[10] = ['G', '2:10', null, { is_pit: 1, full_tank: 0, fuel_added_l: 10.0 }];
	const short = S.compute(imsPlan, laps(spec)).rows;
	near(short[10].fuelLeft, 79.5 - 11 * 1.95 + 10.0, 0.001, 'short fill: remaining + added');
});

test('pace laps never count toward lap averages or race time, however long', () => {
	const green = [['G', '1:36'], ['G', '1:35'], ['G', '1:37']];
	const base = S.compute(imsPlan, laps(green)).summary;
	const withPace = S.compute(imsPlan, laps([['P', '5:00'], ['P', '9:59']].concat(green))).summary;
	assert.strictEqual(withPace.avgGreenMs, base.avgGreenMs, 'avg green');
	assert.strictEqual(withPace.elapsedMs, base.elapsedMs, 'race time');
	assert.strictEqual(withPace.lap, base.lap, 'race lap count');
	assert.strictEqual(withPace.finishLap, base.finishLap, 'projected finish');
});

test('pre-start pace rows from telemetry count for fuel, not as race laps', () => {
	// A 37-minute grid lap and the formation lap, then laps 1 and 2, each with Dash used as telemetry fills it.
	const r = S.compute(imsPlan, laps([['P', '37:00', null, { dash_fuel_used_l: 3.0 }], ['P', '4:10', null, { dash_fuel_used_l: 4.2 }],
		['G', '1:36', null, { dash_fuel_used_l: 6.1 }], ['G', '1:35', null, { dash_fuel_used_l: 8.0 }]]));
	assert.deepStrictEqual(r.rows.map(x => x.label), ['P1', 'P2', '1', '2']);
	near(r.rows[3].fuelLeft, 79.5 - 8.0, 1e-9, 'fuel left counts what the pace rows burned');
	assert.strictEqual(r.summary.lap, 2, 'race lap count');
	assert.strictEqual(r.summary.avgGreenMs, S.parseMs('1:35'), 'avg green: race lap 1 is the first after the pace rows, and is the start');
	assert.strictEqual(r.summary.elapsedMs, S.parseMs('1:36') + S.parseMs('1:35'), 'race time');
});

test('a predicted stop is a planned stop, not a pit lap; fuel still resets there', () => {
	const plan = Object.assign({}, imsPlan, { race_length_ms: 3 * 3600000 });
	const real = laps(Array.from({ length: 30 }, () => ['G', '1:36']));
	const rows = S.forecast(plan, real).rows;
	const planned = rows.filter(r => r.predicted && r.isPit);
	assert.ok(planned.length > 0, 'the forecast has a stop');
	assert.ok(planned.every(r => S.stopKind(r) === 'planned'), 'predicted stops are planned');
	assert.ok(rows.every(r => S.stopKind(r) !== 'pit' || !r.predicted), 'no predicted row is a pit lap');
	const at = rows.indexOf(planned[0]);
	assert.ok(rows[at].fuelLeft > rows[at - 1].fuelLeft, 'fuel resets at the planned stop for the laps after it');
	assert.strictEqual(S.stopKind({ isPit: true }), 'pit');
	assert.strictEqual(S.stopKind({ isPit: false, predicted: true }), null);
});

test('flag bands: one classifier for the table rows and the timeline', () => {
	assert.deepStrictEqual(['G', 'Y', 'GY', 'YG', 'R', 'B', 'P', null].map(S.flagBand), [null, 'yellow', 'yellow-part', 'yellow-part', 'red', null, null, null]);
});

test('flag spans over race laps: pace and predicted rows left out, GY/YG split at mid-lap, neighbours merged', () => {
	const rows = laps([['P', '5:00'], ['G', '1:36'], ['Y', '2:10'], ['Y', '2:10'], ['YG', '1:50'], ['G', '1:36'], ['GY', '1:40'], ['R', '9:00'], ['R', '9:00'], ['G', '1:36']])
		.concat([{ flag: 'Y', predicted: true }]);
	assert.deepStrictEqual(S.flagSpans(rows), [
		{ from: 1, to: 3.5, band: 'yellow' },
		{ from: 5.5, to: 6, band: 'yellow' },
		{ from: 6, to: 8, band: 'red' },
	]);
	assert.deepStrictEqual(S.flagSpans(laps([['G', '1:36'], ['B', '1:36']])), [], 'green and black flag laps make no span');
});

test('race laps on a time axis: a long red-flag lap takes its real time', () => {
	const rows = S.compute(imsPlan, laps([['P', '5:00'], ['G', '2:00'], ['R', '18:40'], ['Y', '4:00']])).rows;
	const ends = S.lapEndsMs(rows);
	assert.deepStrictEqual(ends, [0, 120000, 1240000, 1480000], 'pace rows add no race time');
	assert.strictEqual(S.lapToMs(ends, 1.5, 100000), 120000 + 560000, 'mid-lap is halfway through the lap\'s time');
	assert.strictEqual(S.lapToMs(ends, 5, 100000), 1480000 + 2 * 100000, 'past the last known lap, laps run at the given lap time');
	assert.strictEqual(S.lapToMs(ends, 0, 100000), 0);
});

test('a lap with no lap time takes the fallback lap time on the axis, so its flag shows', () => {
	const rows = S.compute(imsPlan, laps([['G', '2:00'], ['Y', ''], ['G', '2:00']])).rows;
	assert.deepStrictEqual(S.lapEndsMs(rows, 100000), [0, 120000, 220000, 340000]);
	assert.deepStrictEqual(S.lapEndsMs(rows), [0, 120000, 120000, 240000], 'no fallback: as the race clock adds up');
});

test('race time back to laps: the inverse of lapToMs, past the end at the given lap time', () => {
	const ends = [0, 120000, 1240000, 1480000];
	assert.strictEqual(S.msToLap(ends, 680000, 100000), 1.5);
	assert.strictEqual(S.msToLap(ends, 1480000 + 200000, 100000), 5);
	assert.strictEqual(S.msToLap(ends, 0, 100000), 0);
	assert.strictEqual(S.msToLap(ends, -5000, 100000), 0, 'before the green flag: lap 0');
});

test('red flags from the flags log: track scope only, at their race time and as long as they lasted', () => {
	const ends = [0, 120000, 1240000, 1480000];
	const start = Date.parse('2026-12-05T15:00:00Z');   // green flag by the clock
	const red = { scope: 'track', level: 'red', start_ms: start + 180000, end_ms: start + 180000 + 898000 };
	const car = { scope: 'car', level: 'red', label: 'Emergency 25 g', start_ms: start + 1300000, end_ms: null };
	const yellow = { scope: 'track', level: 'yellow', start_ms: start + 1300000, end_ms: start + 1400000 };
	const out = S.redPeriods([red, car, yellow], ends, start, start + 1500000, 100000);
	assert.strictEqual(out.length, 1, 'a car-scope red (emergency g) and a yellow are not red flags');
	near(out[0].from, 1 + 60000 / 1120000, 1e-9, 'starts a minute into lap 2');
	near(out[0].to, 1 + 958000 / 1120000, 1e-9, 'ends 14:58 later');
	assert.deepStrictEqual([out[0].ms, out[0].open], [898000, false]);
});

test('a red flag still out runs from its start to now, past the last crossing', () => {
	const ends = [0, 120000, 240000];
	const start = Date.parse('2026-12-05T15:00:00Z');
	const out = S.redPeriods([{ scope: 'track', level: 'red', start_ms: start + 300000, end_ms: null }], ends, start, start + 600000, 100000);
	assert.strictEqual(out.length, 1);
	near(out[0].from, 2.6, 1e-9, 'a minute after the lap 2 crossing');
	near(out[0].to, 5.6, 1e-9, 'to now, at the fallback lap time');
	assert.deepStrictEqual([out[0].ms, out[0].open], [300000, true]);
});

test('red flags are anchored on the last crossing; the scheduled start only before any lap', () => {
	const sched = Date.parse('2026-12-05T15:00:00Z');
	const crossing = sched + 600000 + 1480000;     // green came 10 min late; 1480 s of laps since
	assert.strictEqual(S.raceClockStart(crossing, 1480000, sched), sched + 600000);
	assert.strictEqual(S.raceClockStart(null, 0, sched), sched, 'no lap yet: the scheduled start');
	assert.strictEqual(S.raceClockStart(null, 0, null), null);
});

test('a flag still out counts to when telemetry was last seen once it is stale', () => {
	const now = Date.parse('2026-12-06T12:00:00Z');
	assert.strictEqual(S.liveUntil(now, now - 30000, 60), now, 'fresh: now');
	assert.strictEqual(S.liveUntil(now, now - 3600000, 60), now - 3600000, 'stale: last seen');
	assert.strictEqual(S.liveUntil(now, null, 60), now, 'never seen: now');
});

test('red flags: one before the green flag is cut at the start; none without a clock anchor', () => {
	const start = Date.parse('2026-12-05T15:00:00Z');
	const out = S.redPeriods([{ scope: 'track', level: 'red', start_ms: start - 60000, end_ms: start + 60000 }], [0, 120000], start, start + 200000, 100000);
	assert.deepStrictEqual([out[0].from, out[0].ms], [0, 60000]);
	assert.deepStrictEqual(S.redPeriods([{ scope: 'track', level: 'red', start_ms: start - 90000, end_ms: start - 60000 }], [0, 120000], start, start + 200000, 100000), []);
	assert.deepStrictEqual(S.redPeriods([{ scope: 'track', level: 'red', start_ms: 1, end_ms: 2 }], [0, 120000], null, 3, 100000), []);
});

test('stops are numbered once: the done stops in order, the forecast ones carrying on from them', () => {
	// No green lap (lap 1, in-laps and out-laps): the pace is the car's last at the track.
	const plan = Object.assign({}, imsPlan, { race_length_ms: 6 * 3600000, prior_pace: { avg_green_ms: 100000, best_ms: 99000, plan: 'Race 1', event: null } });
	const r = S.compute(plan, laps([['G', '1:40'], ['G', '2:40', null, { is_pit: 1 }], ['G', '1:40'], ['G', '2:40', null, { is_pit: 1 }], ['G', '1:40']]));
	assert.deepStrictEqual(r.rows.filter((x) => x.isPit).map((x) => x.stopNo), [1, 2]);
	assert.strictEqual(r.summary.stops, 2);
	assert.deepStrictEqual(r.summary.windows.map((w) => [w.stop, w.no]), r.summary.windows.map((w, i) => [i + 1, i + 3]), 'the next stop is stop 3');
	const live = S.liveFuel(plan, r, { utc: '2026-12-05 20:00:00', used_l: 1, refuels: 3, trusted: 1, lap_refuels: 2 }, Date.parse('2026-12-05T20:00:10Z'));
	assert.strictEqual(live.windows[0].no, 4, 'a refuel seen live, not on a row yet, is stop 3: the next is 4');
});

// Race1: dash readings up to 69.6 L on lap 23, then 2.30 typed on the pit row (read after the fill).
const race1Dash = () => {
	const spec = [];
	for (let i = 1; i <= 23; i++) { spec.push(['G', '2:30', 'cody', i % 4 === 0 || i === 23 ? { dash_fuel_used_l: i === 23 ? 69.6 : i * 3 } : {}]); }
	spec.push(['G', '2:30', 'cody']);
	spec.push(['Y', '4:47', 'cody', { is_pit: 1, full_tank: 1, dash_fuel_used_l: 2.3 }]);
	for (let i = 0; i < 10; i++) { spec.push(['G', '2:30', 'cody', i === 9 ? { dash_fuel_used_l: 30.0 } : {}]); }
	return laps(spec);
};
// n green laps with dash readings at the given lap numbers.
const dashAt = (n, at) => laps(Array.from({ length: n }, (_, i) => ['G', '2:30', 'cody', at[i + 1] !== undefined ? { dash_fuel_used_l: at[i + 1] } : {}]));
const bigTank = Object.assign({}, imsPlan, { tank_capacity_l: 100, race_length_ms: 6 * 3600000 });

test('a pit row\'s reading, lower than the stint\'s, was read after the fill: it starts the new stint', () => {
	const r = S.compute(bigTank, race1Dash());
	const pitRow = r.rows[24];
	assert.strictEqual(pitRow.dashAfterFill, true);
	assert.strictEqual(pitRow.usedDash, 2.3, 'still shown');
	assert.strictEqual(pitRow.dashRestart, undefined);
	near(pitRow.fuelBeforeStop, 100 - 69.6 - 2 * 1.95, 0.001, 'fuel before the stop from lap 23\'s reading on, not from 2.3');
	near(pitRow.fuelLeft, 100 - 2.3, 0.001, 'the car leaves the line with the fill less 2.3 L');
	near(pitRow.dashRate, 2.3, 1e-9, 'the new stint\'s first lap');
	assert.ok(!r.rows.slice(0, 24).some((x) => x.dashAfterFill || x.dashRestart), 'the rising readings before it are kept');
});

test('the readings after that stop count from the new stint', () => {
	const r = S.compute(bigTank, race1Dash());
	near(r.rows[34].fuelLeft, 100 - 30, 0.001);
	near(r.rows[34].dashRate, 30 / 11, 1e-9, '30 L over the pit row\'s lap and 10 more');
});

test('stats L/lap credits the after-fill reading to the new stint', () => {
	const st = S.stats(bigTank, race1Dash());
	const c = st.drivers.find((d) => d.driverId === 'cody');
	near(c.fuelPerLap, (69.6 + 30) / 34, 0.001, 'stint 1: 69.6 L over 23 laps; stint 2: 30 L over 11');
});

test('a pit row\'s reading that continues the stint\'s rising count is the in-lap\'s, before the fill', () => {
	const spec = [['G', '2:30', null, { dash_fuel_used_l: 6 }], ['G', '2:30', null, { dash_fuel_used_l: 9, is_pit: 1 }], ['G', '2:30']];
	const r = S.compute(bigTank, laps(spec));
	assert.strictEqual(r.rows[1].dashAfterFill, undefined);
	near(r.rows[1].dashRate, 9 / 2, 1e-9);
	assert.strictEqual(S.dashReadingIsAfterFill(true, 2.3, 69.6), true);
	assert.strictEqual(S.dashReadingIsAfterFill(true, 70, 69.6), false);
	assert.strictEqual(S.dashReadingIsAfterFill(true, 2.3, null), false, 'no earlier reading: nothing to compare with');
	assert.strictEqual(S.dashReadingIsAfterFill(false, 2.3, 69.6), false, 'only pit rows');
	assert.strictEqual(S.dashReadingIsAfterFill(true, 69, 69.6), false, 'a typed 69 after the bridge\'s 69.6 is still before the fill');
	assert.strictEqual(S.dashReadingIsAfterFill(true, 65, 69.6), false, 'within DASH_DROP_L');
	assert.strictEqual(S.dashReadingIsAfterFill(true, 3, 8), true, 'a short stint: below half the high');
	assert.strictEqual(S.dashReadingIsAfterFill(true, 5, 8), false);
});

test('a drop of more than 5 L on a row that is not a stop restarts the count and is flagged', () => {
	const spec = dashAt(23, { 10: 20, 20: 40, 21: 3, 22: 5, 23: 7 });
	const r = S.compute(bigTank, spec);
	assert.deepStrictEqual(r.rows[20].dashRestart, { label: '20', litres: 40 });
	assert.ok(r.rows[20].fuelLeft <= r.rows[19].fuelLeft, 'no fuel is assumed added: never above the fuel before the drop');
	assert.ok(r.rows[19].fuelLeft - r.rows[20].fuelLeft < 5, 'one lap of burn');
	assert.strictEqual(r.rows[20].fuelUncertain, true);
	assert.strictEqual(r.rows[22].fuelUncertain, true, 'stays uncertain until a stop is ticked');
	assert.ok(!r.rows[19].fuelUncertain);
	assert.strictEqual(r.rows[20].dashRate, undefined, 'no laps since the restart yet');
	assert.strictEqual(r.rows[21].dashRestart, undefined);
	near(r.rows[21].dashRate, 2, 1e-9);
	near(r.rows[22].dashRate, 2, 1e-9, 'laps and litres counted since the restart');
	near(r.rows[22].fuelLeft, r.rows[21].fuelLeft - 2, 1e-9, 'later readings count the burn from the restart');
	const c = S.stats(bigTank, spec).drivers[0];
	near(c.fuelPerLap, (40 + 4) / 22, 1e-9, '40 L over the first 20 laps, then 4 L over the 2 laps after the restart');
	assert.strictEqual(c.fuelLaps, 22);
});

test('a splash missed at 40 L used never reads above the truth, and is not a full tank', () => {
	const plan = Object.assign({}, bigTank, { start_fuel_l: 100 });
	const r = S.compute(plan, dashAt(21, { 10: 20, 20: 40, 21: 3 })).rows;
	const truth = 100 - 40 + 10 - 3;
	assert.ok(r[20].fuelLeft <= truth, 'reads ' + r[20].fuelLeft + ', truth ' + truth);
	assert.ok(r[20].fuelLeft < 100 - 3 - 20, 'nowhere near the full-tank assumption');
});

test('a high outlier earlier in the stint is not mistaken for a missed stop when the next reading fits the laps run', () => {
	const spec = dashAt(10, { 5: 40, 10: 20 });
	const rows = S.compute(bigTank, spec).rows;
	assert.strictEqual(rows[9].dashRestart, undefined);
	assert.ok(!rows[9].fuelUncertain);
	near(rows[9].dashRate, 2, 1e-9, '20 L over 10 laps');
	assert.ok(S.stats(bigTank, spec).drivers[0].fuelPerLap < 4, 'not 40-odd L credited to a few laps');
});

test('outlier branch, a car burning far over the plan: a low typo never raises fuel left', () => {
	const plan = Object.assign({}, bigTank, { fuel_per_lap_l: 2.5, start_fuel_l: 100 });
	const r = S.compute(plan, dashAt(11, { 5: 17.5, 10: 35, 11: 25 })).rows;
	assert.strictEqual(r[10].dashRestart, undefined);
	assert.ok(r[10].fuelLeft <= r[9].fuelLeft, 'fuel left ' + r[10].fuelLeft + ' after ' + r[9].fuelLeft);
});

test('a high outlier in a car burning far over the plan is judged by the stint\'s own dash rate, not a restart', () => {
	const plan = Object.assign({}, bigTank, { fuel_per_lap_l: 2.5, start_fuel_l: 100 });
	const r = S.compute(plan, dashAt(10, { 3: 10.5, 6: 21, 9: 60, 10: 35 })).rows;
	assert.strictEqual(r[9].dashRestart, undefined);
	assert.ok(!r[9].fuelUncertain);
});

test('a drop of 5 L or less is kept as data and does not lower the high', () => {
	const spec = [['G', '2:30', null, { dash_fuel_used_l: 40 }], ['G', '2:30', null, { dash_fuel_used_l: 37 }], ['G', '2:30', null, { dash_fuel_used_l: 36 }], ['G', '2:30', null, { dash_fuel_used_l: 34.5 }]];
	const r = S.compute(bigTank, laps(spec));
	assert.strictEqual(r.rows[1].dashRestart, undefined);
	near(r.rows[1].fuelLeft, 100 - 37, 0.001, 'used as the reading');
	assert.strictEqual(r.rows[2].dashRestart, undefined, '4 below the high of 40, not 1 below 37');
	assert.deepStrictEqual(r.rows[3].dashRestart, { label: '1', litres: 40 }, '5.5 below the high of 40');
});

test('dash rows carry the average L/lap since the fill', () => {
	const spec = [['G', '1:36'], ['G', '1:36'], ['G', '1:36', null, { dash_fuel_used_l: 6.3 }]];
	const r = S.compute(imsPlan, laps(spec)).rows[2];
	near(r.dashRate, 2.1, 0.001, 'dash L/lap');
	assert.strictEqual(r.dashLaps, 3);
});

test('recent dash rate: the last 3 laps from consecutive readings', () => {
	const spec = [['G', '1:36', null, { dash_fuel_used_l: 3 }], ['G', '1:36', null, { dash_fuel_used_l: 6 }], ['G', '1:36', null, { dash_fuel_used_l: 9 }], ['G', '1:36', null, { dash_fuel_used_l: 13 }]];
	const rows = S.compute(imsPlan, laps(spec)).rows;
	assert.strictEqual(rows[1].dashRecent, null, 'two readings are not 2 laps apart');
	near(rows[3].dashRecent.rate, 10 / 3, 1e-9, 'recent rate over 3 laps');
	assert.strictEqual(rows[3].dashRecent.laps, 3);
	assert.strictEqual(rows[3].dashRecent.fromLabel, '1');
	near(rows[3].dashRate, 13 / 4, 1e-9, 'stint average unchanged');
});

test('recent dash rate: sparse readings use the reading nearest 3 laps back, at least 2', () => {
	const spec = [['G', '1:36', null, { dash_fuel_used_l: 3 }], ['G', '1:36'], ['G', '1:36'], ['G', '1:36'], ['G', '1:36', null, { dash_fuel_used_l: 12 }], ['G', '1:36', null, { dash_fuel_used_l: 15 }], ['G', '1:36'], ['G', '1:36', null, { dash_fuel_used_l: 21 }]];
	const rows = S.compute(imsPlan, laps(spec)).rows;
	near(rows[4].dashRecent.rate, 9 / 4, 1e-9, 'the only earlier reading is 4 back');
	near(rows[5].dashRecent.rate, 12 / 5, 1e-9, 'the reading 1 lap back is too close; the next is 5 back');
	near(rows[7].dashRecent.rate, 3, 1e-9, 'of 2 and 3 laps back, the one at 3 is used');
	assert.strictEqual(rows[7].dashRecent.laps, 3);
});

test('recent dash rate: no reading 2 or more laps back in the stint means none', () => {
	const rows = S.compute(imsPlan, laps([['G', '1:36'], ['G', '1:36', null, { dash_fuel_used_l: 6 }], ['G', '1:36', null, { dash_fuel_used_l: 9 }]])).rows;
	assert.strictEqual(rows[2].dashRecent, null);
	assert.ok(rows[2].dashRate > 0);
});

test('recent dash rate: a reading lower than an earlier one is skipped as a baseline', () => {
	const spec = [['G', '1:36', null, { dash_fuel_used_l: 3 }], ['G', '1:36', null, { dash_fuel_used_l: 9 }], ['G', '1:36', null, { dash_fuel_used_l: 6 }], ['G', '1:36', null, { dash_fuel_used_l: 9 }], ['G', '1:36', null, { dash_fuel_used_l: 12 }]];
	const rows = S.compute(imsPlan, laps(spec)).rows;
	near(rows[2].dashRecent.rate, 1.5, 1e-9, 'the lower reading skips the higher one before it');
	near(rows[4].dashRecent.rate, 1, 1e-9, '3 laps back is the 9 at lap 2');
	assert.strictEqual(rows[4].dashRecent.fromLabel, '2');
});

test('recent dash rate: an earlier reading more than 5 laps back is too far', () => {
	const spec = [['G', '1:36', null, { dash_fuel_used_l: 3 }], ['G', '1:36'], ['G', '1:36'], ['G', '1:36'], ['G', '1:36'], ['G', '1:36'], ['G', '1:36', null, { dash_fuel_used_l: 21 }]];
	const rows = S.compute(imsPlan, laps(spec)).rows;
	assert.strictEqual(rows[6].dashRecent, null, '6 laps back');
});

test('recent dash rate: a pit row\'s after-fill reading is the new stint\'s first reading', () => {
	const spec = [['G', '2:30', null, { dash_fuel_used_l: 3 }], ['G', '2:30', null, { dash_fuel_used_l: 6 }], ['G', '2:30', null, { dash_fuel_used_l: 9 }],
		['G', '2:30', null, { is_pit: 1, dash_fuel_used_l: 2.3 }], ['G', '2:30', null, { dash_fuel_used_l: 5.3 }], ['G', '2:30', null, { dash_fuel_used_l: 8.3 }], ['G', '2:30', null, { dash_fuel_used_l: 11.3 }]];
	const rows = S.compute(bigTank, laps(spec)).rows;
	assert.ok(!rows[3].dashRecent, 'the pit row itself has no earlier reading');
	assert.strictEqual(rows[4].dashRecent, null, 'one lap after the pit row');
	near(rows[5].dashRecent.rate, 3, 1e-9);
	assert.strictEqual(rows[5].dashRecent.fromLabel, '4', 'the pit row is the baseline, not the old stint\'s lap 3');
	near(rows[6].dashRecent.rate, 3, 1e-9);
	assert.strictEqual(rows[6].dashRecent.laps, 3);
});

test('recent dash rate: noisy when it differs from the stint rate by more than 25%, with the percentage and the cause', () => {
	const spec = [['G', '1:36', null, { dash_fuel_used_l: 30 }], ['G', '1:36'], ['G', '1:36'], ['G', '1:36', null, { dash_fuel_used_l: 36 }], ['G', '1:36', null, { dash_fuel_used_l: 40 }]];
	const rec = S.compute(imsPlan, laps(spec)).rows[3].dashRecent;
	assert.strictEqual(rec.noisy, true, '2 L/lap recent against 9 stint');
	assert.strictEqual(rec.diffPct, 78);
	assert.strictEqual(rec.cautionLaps, false);
	assert.strictEqual(rec.wholeLitres, true);
	const even = S.compute(imsPlan, laps([['G', '1:36', null, { dash_fuel_used_l: 3 }], ['G', '1:36', null, { dash_fuel_used_l: 6 }], ['G', '1:36', null, { dash_fuel_used_l: 9 }]])).rows;
	assert.strictEqual(even[2].dashRecent.noisy, false);
	const yel = S.compute(imsPlan, laps([['G', '1:36', null, { dash_fuel_used_l: 6 }], ['Y', '1:36'], ['Y', '1:36', null, { dash_fuel_used_l: 8.5 }], ['Y', '1:36', null, { dash_fuel_used_l: 9.7 }]])).rows;
	assert.strictEqual(yel[3].dashRecent.cautionLaps, true, 'a caution lap in the window');
	assert.strictEqual(yel[3].dashRecent.wholeLitres, false);
});

test('recent dash rate: readings do not cross a stop', () => {
	const spec = [['G', '1:36', null, { dash_fuel_used_l: 3 }], ['G', '1:36', null, { dash_fuel_used_l: 6 }], ['G', '1:36', null, { dash_fuel_used_l: 9, is_pit: 1 }], ['G', '1:36', null, { dash_fuel_used_l: 3 }], ['G', '1:36', null, { dash_fuel_used_l: 6 }]];
	const rows = S.compute(imsPlan, laps(spec)).rows;
	assert.strictEqual(rows[4].dashRecent, null, 'only one earlier reading in the new stint');
	near(rows[2].dashRecent.rate, 3, 1e-9, 'the in-lap reads against the stint before it');
});

// Suggested L/lap from pairs of consecutive dash readings in a stint.
const dashLaps = (list) => laps(list.map((x) => [x.flag || 'G', '2:30', x.driver || 'cody', Object.assign(x.dash !== undefined ? { dash_fuel_used_l: x.dash } : {}, x.extra || {})]));

test('suggested L/lap: pairs of consecutive readings with the same flag all the way, pooled', () => {
	const r = S.stats(bigTank, dashLaps([{}, { dash: 6 }, {}, { dash: 12 }, {}, { dash: 18 }, {}, { dash: 24 }, {}, { dash: 30 }]));
	const g = r.drivers[0].suggest.green;
	near(g.rate, 3, 1e-9);
	assert.strictEqual(g.laps, 8);
	assert.strictEqual(g.samples.length, 4);
	assert.deepStrictEqual(g.samples[0], { from: '2', to: '4', laps: 2, litres: 6 });
	assert.strictEqual(g.check, false, 'agrees with the measured stint figure');
	assert.strictEqual(r.drivers[0].suggest.yellow.rate, null);
});

test('suggested L/lap: a green suggestion more than 20% from the measured figure is marked to check', () => {
	const g = S.stats(bigTank, dashLaps([{}, { dash: 20 }, {}, { dash: 26 }, {}, { dash: 32 }, {}, { dash: 38 }, {}, { dash: 44 }])).drivers[0].suggest.green;
	near(g.rate, 3, 1e-9);
	assert.strictEqual(g.check, true, 'measured 4.4 over the stint');
});

test('suggested L/lap: yellow laps give a yellow suggestion; a mixed GY stretch is left out', () => {
	const spec = [{ dash: 3 }, ...Array.from({ length: 8 }, (_, i) => ({ flag: 'Y', dash: i % 2 === 0 ? undefined : 3 + (i + 1) })), { flag: 'GY' }, { flag: 'GY', dash: 40 }];
	const r = S.stats(bigTank, dashLaps(spec));
	const y = r.drivers[0].suggest.yellow;
	near(y.rate, 1, 1e-9);
	assert.strictEqual(y.laps, 8);
	assert.strictEqual(r.drivers[0].suggest.green.rate, null, 'the GY pair is not a sample');
});

test('suggested L/lap: too little data says what is missing', () => {
	const r = S.stats(bigTank, dashLaps([{}, { dash: 6 }, {}, { dash: 12 }, {}, { dash: 18 }]));
	const g = r.drivers[0].suggest.green;
	assert.strictEqual(g.rate, null, '2 samples but only 4 laps');
	assert.ok(/2 samples/.test(g.missing) && /4 laps/.test(g.missing) && /8 laps/.test(g.missing), g.missing);
});

test('suggested L/lap: a sample over more than 6 laps is dropped and counted', () => {
	const spec = [{ dash: 3 }, {}, {}, {}, {}, {}, {}, { dash: 24 }, { dash: 27 }, { dash: 30 }, { dash: 33 }, { dash: 36 }, { dash: 39 }, { dash: 42 }, { dash: 45 }, { dash: 48 }];
	const g = S.stats(bigTank, dashLaps(spec)).drivers[0].suggest.green;
	assert.strictEqual(g.dropped, 1, 'the 7-lap pair');
	assert.deepStrictEqual(g.samples.map((s) => s.from + '-' + s.to), ['8-9', '9-10', '10-11', '11-12', '12-13', '13-14', '14-15', '15-16']);
	near(g.rate, 3, 1e-9);
	const six = S.stats(bigTank, dashLaps([{ dash: 3 }, {}, {}, {}, {}, {}, { dash: 21 }, { dash: 24 }])).drivers[0].suggest.green;
	assert.strictEqual(six.dropped, 0, 'six laps is allowed');
	assert.strictEqual(six.samples.length, 2);
});

test('suggested L/lap: a repeated reading is not a 0 L sample, and a pair that starts at an odd reading is skipped', () => {
	const key = (s) => s.from + '-' + s.to;
	const rep = S.stats(bigTank, dashLaps([{ dash: 3 }, { dash: 6 }, { dash: 6 }, { dash: 9 }, { dash: 12 }])).drivers[0].suggest.green;
	assert.deepStrictEqual(rep.samples.map(key), ['1-2', '3-4', '4-5'], 'no 2-3 pair of 0 L');
	const odd = S.stats(bigTank, dashLaps([{ dash: 3 }, { dash: 6 }, { dash: 9 }, { dash: 5 }, { dash: 8 }, { dash: 11 }])).drivers[0].suggest.green;
	assert.deepStrictEqual(odd.samples.map(key), ['1-2', '2-3', '5-6'], 'the 4 (a typo drop) and the pair from it are left out');
});

test('suggested L/lap: the lap before a pit row is not a sample lap', () => {
	const spec = [{ dash: 3 }, { dash: 6 }, { dash: 9 }, { extra: { is_pit: 1 } }];
	const g = S.stats(bigTank, dashLaps(spec)).drivers[0].suggest.green;
	assert.deepStrictEqual(g.samples.map((s) => s.from + '-' + s.to), ['1-2'], 'lap 3 is the in-lap before the pit row');
	const pre = S.stats(bigTank, dashLaps([{ dash: 3 }, { dash: 6 }, { dash: 9, extra: { is_pit: 0 } }, { dash: 12 }, { extra: { is_pit: 1 } }])).drivers[0].suggest.green;
	assert.ok(!pre.samples.some((s) => s.to === '4'), 'lap 4 is the in-lap');
});

test('suggested L/lap: a yellow suggestion more than 20% from the plan\'s yellow rate is marked to check', () => {
	const spec = [{ dash: 3 }, ...Array.from({ length: 8 }, (_, i) => ({ flag: 'Y', dash: i % 2 === 0 ? undefined : 3 + (i + 1) })), {}];
	const y = S.stats(bigTank, dashLaps(spec)).drivers[0].suggest.yellow;
	near(y.rate, 1, 1e-9);
	assert.strictEqual(y.check, true, 'plan yellow is the green rate 1.95 when none is set');
	const near2 = S.stats(Object.assign({}, bigTank, { fuel_per_lap_caution_l: 1.05 }), dashLaps(spec)).drivers[0].suggest.yellow;
	assert.strictEqual(near2.check, false);
});

test('suggested L/lap: no sample spans a stop, a pit lap, or a driver change', () => {
	const spec = [{ dash: 3 }, { dash: 6 }, { dash: 9, extra: { is_pit: 1 } }, { dash: 3 }, { dash: 6 }, { dash: 9 }, { dash: 4 }, {}, { dash: 10, driver: 'ann' }, { dash: 13, driver: 'ann' }];
	const r = S.stats(bigTank, dashLaps(spec));
	const cody = r.drivers.find((d) => d.driverId === 'cody').suggest.green;
	const key = (s) => s.from + '-' + s.to;
	assert.deepStrictEqual(cody.samples.map(key), ['4-5', '5-6']);
	const ann = r.drivers.find((d) => d.driverId === 'ann').suggest.green;
	assert.deepStrictEqual(ann.samples.map(key), ['9-10'], 'the 7-9 pair mixes two drivers');
	assert.strictEqual(ann.rate, null, 'one sample is not enough');
});

test('your 8 h sheet: a 4-lap swing in the finish flips 10 stops to 11', () => {
	// 80 L tank, 2 L reserve, 2.5 L/lap → 31.2 laps per tank; no stop time set.
	const plan = Object.assign({}, imsPlan, { race_length_ms: 8 * 3600000, tank_capacity_l: 80, fuel_per_lap_l: 2.5, full_fill_seconds: null });
	const w = (lap, finish) => S.stopWindows(S.normalisePlan(plan), lap, 70.5, 2.5, finish);
	const green = w(4, 342);
	assert.strictEqual(green.length, 10);
	assert.ok(green[0].latest - green[0].earliest <= 1, 'needs 9.96 tanks: 1 spare lap, narrow windows');
	const pace = w(3, 346);
	assert.strictEqual(pace.length, 11);
	assert.ok(pace[0].latest - pace[0].earliest >= 25, 'needs 10.1 tanks: the 11th stop leaves ~27 spare laps');
});

test('stats: best and average green per driver, measured fuel credited to who drove', () => {
	const spec = [
		['P', '3:00', 'lance'],
		['G', '1:36', 'lance'],
		['G', '1:34', 'lance'],
		['Y', '2:10', 'lance'],
		['G', '2:20', 'lance', { is_pit: 1, full_tank: 1, fuel_added_l: 10.0 }],   // 5 laps in the stint → 2.0 L/lap
		['G', '1:50', 'pat'],                                                       // out-lap: not in avg green
		['G', '1:38', 'pat'],
		['G', '1:36', 'pat', { dash_fuel_used_l: 6.6 }],                            // 3 laps → 2.2 L/lap
		['G', '1:37', 'pat']                                                        // after the last reading: unmeasured
	];
	const st = S.stats(imsPlan, laps(spec));
	const lance = st.drivers.find(d => d.driverId === 'lance');
	const pat = st.drivers.find(d => d.driverId === 'pat');
	assert.strictEqual(lance.laps, 4, 'pace lap not counted as a lap');
	assert.strictEqual(lance.bestMs, S.parseMs('1:34'));
	assert.strictEqual(lance.avgGreenMs, S.parseMs('1:34'), 'green, not lap 1 (the start), no yellow, no in-lap');
	near(lance.fuelPerLap, 2.0, 0.001, 'Lance L/lap from the full-to-full stop');
	assert.strictEqual(lance.fuelLaps, 5, 'pace lap burned fuel, so it is in the stint');
	assert.strictEqual(pat.avgGreenMs, (S.parseMs('1:38') + S.parseMs('1:36')) / 2, 'out-lap left out');
	near(pat.fuelPerLap, 2.2, 0.001, 'Pat L/lap from the dash');
	assert.strictEqual(pat.fuelLaps, 3);
	near(st.overall.fuelPerLap, (10 + 6.6) / 8, 0.001, 'overall');
	assert.strictEqual(st.overall.bestMs, S.parseMs('1:34'));
});

test('stops left in the table matches the windows on the bar', () => {
	const spec = [];
	for (let i = 0; i < 6; i++) { spec.push(['G', '1:36']); }
	const plan = Object.assign({}, imsPlan, { race_length_ms: 8 * 3600000 });
	const r = S.compute(plan, laps(spec));
	assert.strictEqual(r.summary.stopsLeft, r.summary.windows.length);
});

test('tires: start set, change at a stop from the next lap, single tire swap', () => {
	const plan = Object.assign({}, imsPlan, { start_tires: { set_id: 'set1', tires: { FL: 'a1', FR: 'a2', RL: 'a3', RR: 'a4' } } });
	const spec = [
		['G', '1:36'],
		['G', '2:10', null, { is_pit: 1, stop_data: { tire_set_id: 'set2', tires: { FL: 'b1', FR: 'b2', RL: 'b3', RR: 'b4' } } }],
		['G', '1:37'],
		['G', '2:05', null, { is_pit: 1, stop_data: { tire_set_id: 'set2', tires: { FR: 'x9' } } }],   // failed tire replaced
		['G', '1:36']
	];
	const r = S.compute(plan, laps(spec));
	assert.strictEqual(r.rows[1].tires.FL, 'a1', 'in-lap still on the old set');
	assert.strictEqual(r.rows[1].tireChange, true);
	assert.strictEqual(r.rows[2].tires.FL, 'b1', 'new set from the next lap');
	assert.strictEqual(r.rows[2].tireSetId, 'set2');
	assert.strictEqual(r.rows[4].tires.FR, 'x9', 'single swap');
	assert.strictEqual(r.rows[4].tires.FL, 'b1', 'the other three stay');
	assert.strictEqual(r.summary.lapsOnTires, 1);
	assert.deepStrictEqual(r.summary.cornerLaps, { FL: 3, FR: 1, RL: 3, RR: 3 }, 'each corner counts its own laps: only the swapped tire starts again');
});

test('qualifying helpers: delta to best and new-best flag', () => {
	const r = S.compute(imsPlan, laps([['G', '1:36'], ['G', '1:35'], ['G', '1:35.5']])).rows;
	assert.strictEqual(r[1].isBest, true);
	assert.strictEqual(r[1].deltaBestMs, -1000);
	assert.strictEqual(r[2].deltaBestMs, 500);
	assert.ok(!r[2].isBest);
});

test('include off: the lap leaves best, average and stats but still counts for fuel and time', () => {
	const spec = [['G', '1:36'], ['G', '1:30', null, { excluded: 1 }], ['G', '1:35']];
	const r = S.compute(imsPlan, laps(spec));
	assert.strictEqual(r.summary.bestMs, S.parseMs('1:35'), 'a cut lap cannot be the best');
	assert.strictEqual(r.summary.avgGreenMs, S.parseMs('1:35'), 'lap 1 is the start; lap 2 is cut');
	assert.strictEqual(r.summary.elapsedMs, S.parseMs('1:36') + S.parseMs('1:30') + S.parseMs('1:35'), 'race time still counts it');
	near(r.summary.fuelLeft, 79.5 - 3 * 1.95, 0.001, 'fuel still counts it');
	const st = S.stats(imsPlan, laps(spec));
	assert.strictEqual(st.overall.bestMs, S.parseMs('1:35'));
	assert.strictEqual(st.overall.laps, 3, 'still a lap driven');
});

test('runs: split at pit laps, keyed by the pit lap before them', () => {
	const spec = [
		['G', '1:40'], ['G', '1:35'], ['G', '1:34'], ['G', '2:20', null, { is_pit: 1, full_tank: 1 }],
		['G', '1:50'], ['G', '1:33'], ['G', '1:36']
	];
	const r = S.compute(imsPlan, laps(spec));
	const runs = r.summary.runs;
	assert.strictEqual(runs.length, 2);
	assert.strictEqual(runs[0].afterLapId, null);
	assert.strictEqual(runs[0].laps, 4, 'run 1 includes its in-lap');
	assert.strictEqual(runs[0].endLapId, 'lap-3');
	assert.strictEqual(runs[1].afterLapId, 'lap-3', 'run 2 is keyed by the stop before it');
	assert.strictEqual(runs[1].bestMs, S.parseMs('1:33'), 'out-lap is not a run best');
	assert.strictEqual(runs[1].avgGreenMs, (S.parseMs('1:33') + S.parseMs('1:36')) / 2);
	near(runs[0].fuelUsed, 4 * 1.95, 0.001, 'run fuel used, up to the stop');
	assert.ok(runs[1].open, 'the run still going has no end lap');
	assert.strictEqual(r.rows[4].runNo, 2);
});

// The tire workbook (2024 GMG PSCNA, R02 UMC, T1 → T2), in psi and °F.
const PSI = 6.894757293;
const fToC = f => (f - 32) * 5 / 9;
const kpa = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v * PSI]));
const T1 = {
	positions: ['FL', 'FR', 'RL', 'RR'],
	baseTireC: fToC(87), baseTrackC: fToC(87),
	coldMinFront: 18 * PSI, coldMinRear: 17 * PSI, hotMin: 28 * PSI,
	start: { baseline: kpa({ FL: 18.18, FR: 17.9, RL: 17.11, RR: 16.55 }), target: kpa({ FL: 26, FR: 26, RL: 26, RR: 26 }),
		tire_c: fToC(56), track_c: fToC(60) },
	stops: [{ hot: kpa({ FL: 25.37, FR: 25.51, RL: 26.17, RR: 25.41 }) }]
};

test('tire method: suggested new baseline matches the workbook (T1 → T2)', () => {
	const r = S.pressureMethod(T1);
	// The workbook's T2 baselines were these suggestions.
	near(r.FL.suggested / PSI, 18.631454473787937, 1e-9, 'FL');
	near(r.FR.suggested / PSI, 18.2438259506076, 1e-9, 'FR');
	near(r.RL.suggested / PSI, 16.99885364921666, 1e-9, 'RL');
	near(r.RR.suggested / PSI, 16.934277843368754, 1e-9, 'RR');
	near(r.FL.growth / PSI, 25.37 - 18.18, 1e-9, 'growth = hot − baseline with no bleeds');
});

test('tire method: corrected start for tire and track temperature', () => {
	const r = S.pressureMethod(T1);
	// 18.18 + (56 − 87) × 0.06 − (60 − 87) / 20 = 17.67
	near(r.FL.corrected / PSI, 17.67, 1e-9, 'FL corrected start');
});

test('tire method: bleeds before the last hot reading are added back (workbook formula)', () => {
	const opts = Object.assign({}, T1, {
		start: Object.assign({}, T1.start, { baseline: kpa({ FL: 18 }) }),
		positions: ['FL'],
		stops: [
			{ hot: kpa({ FL: 27 }), bled: kpa({ FL: 26 }) },
			{ hot: kpa({ FL: 27.5 }), bled: kpa({ FL: 26.5 }) },
			{ hot: kpa({ FL: 28 }), bled: kpa({ FL: 26 }) }      // end of session: bled after the reading
		]
	});
	const r = S.pressureMethod(opts).FL;
	// Workbook: growth = (27 + 27.5 + 28) − (26 + 26.5) − 18 = 12; the EOS bleed doesn't count.
	near(r.growth / PSI, 12, 1e-9, 'growth');
	near(r.hotEq / PSI, 30, 1e-9, 'hot equivalent');
	near(r.bleed / PSI, 1 + 1 + 2, 1e-9, 'total bleed counts every stop');
	near(r.suggested / PSI, 18 + (26 - 30) * 18 / 30, 1e-9, 'suggested');
});

test('tire method: a tire change starts that corner over; legal minimums warn', () => {
	const opts = Object.assign({}, T1, {
		stops: [
			{ hot: kpa({ FL: 25.4, FR: 25.5, RL: 26.2, RR: 25.4 }), changed: { FL: true } },
			{ hot: kpa({ FL: 27.0, FR: 25.9, RL: 26.4, RR: 25.6 }) }
		]
	});
	opts.start = Object.assign({}, T1.start, { actual: kpa({ FL: 17.5, FR: 18.2, RL: 16.9, RR: 17.2 }) });
	const r = S.pressureMethod(opts);
	near(r.FL.lastHot / PSI, 27.0, 1e-9, 'FL uses the new tire only');
	near(r.FR.lastHot / PSI, 25.9, 1e-9);
	assert.ok(r.FL.warnings.includes('cold'), 'FL actual start 17.5 < 18 front minimum');
	assert.ok(r.RL.warnings.includes('cold'), 'RL 16.9 < 17 rear minimum');
	assert.ok(!r.FR.warnings.includes('cold'));
	assert.ok(r.FL.warnings.includes('hot'), 'hots under 28 warn');
});

test('sprint fuel plan: the workbook Fuel tab (P1)', () => {
	// P1: 30 min, regular lap 133 s, 3.0 L/lap, 14 laps intended, reserve 10 L, transit 4 L.
	const density = 0.7614;
	const f = S.fuelPlan({ sessionMs: 30 * 60000, lapMs: 133000, rate: 3.0, reserve: 10, transit: 4, intendedLaps: 14, capacity: 110,
		installed: 45 / density, pumpout: 10 / density, dashStart: 59, dashEnd: 15, lapsRun: 14 });
	near(f.maxLaps, 30 / (133 / 60), 1e-9, 'est max laps = session ÷ lap');
	near(f.maxReq, 3.0 * (30 / (133 / 60)) + 10 + 4, 1e-9, 'max required L');
	near(f.req, 3.0 * 14 + 10 + 4, 1e-9, 'required L for the laps intended = 56');
	near(f.req * density, 56 * density, 1e-9, 'and in kg');
	assert.strictEqual(f.overCapacity, false);
	near(f.pumpUsed * density, 35, 1e-9, 'pump used = installed − pumped out (kg)');
	near(f.pumpRate, (35 / density) / 14, 1e-9, 'pump L/lap');
	near(f.dashRate, 44 / 14, 1e-9, 'dash L/lap');
	assert.strictEqual(S.fuelPlan({ sessionMs: 3600000, lapMs: 90000, rate: 3, reserve: 10, transit: 4, capacity: 100 }).maxOverCapacity, true, '40 laps × 3 + 14 > 100 L tank');
	assert.strictEqual(S.fuelPlan({ sessionMs: 3600000, lapMs: 90000, rate: 3, reserve: 10, transit: 4, capacity: 100, intendedLaps: 20 }).overCapacity, false, '20 laps fit');
});

test('sprint fuel plan: blank intended laps use the session maximum, rounded up', () => {
	const f = S.fuelPlan({ sessionMs: 30 * 60000, lapMs: 133000, rate: 3.0, reserve: 10, transit: 4 });
	assert.strictEqual(f.intended, 14, '30:00 ÷ 2:13 = 13.5 → 14 (the lap under way at the flag is run)');
	assert.strictEqual(f.intendedDefault, true);
	near(f.req, 3.0 * 14 + 14, 1e-9, 'required for 14 laps');
	const exact = S.fuelPlan({ sessionMs: 3600000, lapMs: 90000, rate: 3 });
	assert.strictEqual(exact.intended, 40, 'an exact fit is not rounded up a lap');
	const typed = S.fuelPlan({ sessionMs: 30 * 60000, lapMs: 133000, rate: 3.0, intendedLaps: 10 });
	assert.strictEqual(typed.intended, 10);
	assert.strictEqual(typed.intendedDefault, false, 'a typed value wins');
});

test('lap times typed on a phone number pad (no colon key)', () => {
	assert.strictEqual(S.parseMs('1.35.500'), 95500, 'two dots: minutes.seconds.thousandths');
	assert.strictEqual(S.parseMs('1,35,5'), 95500, 'commas, as some phones show');
	assert.strictEqual(S.parseMs('95,5'), 95500, 'one comma is the decimal point');
	assert.strictEqual(S.parseMs('95.5'), 95500, 'one dot stays seconds');
	assert.strictEqual(S.parseMs('1:35.500'), 95500, 'colons still work');
	assert.strictEqual(S.parseMs('2.00.00.0'), 7200000, 'three dots: hours.minutes.seconds');
	assert.strictEqual(S.parseMs('1.35.5x'), null, 'still rejects junk');
});

// ── Time until the next stop (stopTime) ────────────────────────────────────

const lapRow = (flag, ms, extra) => Object.assign({ flag, lap_ms: ms, isPit: false, burn: flag === 'Y' ? 1.0 : 2.0 }, extra);
const stopIn = (over) => Object.assign({
	rows: [lapRow('G', 99000), lapRow('G', 101000), lapRow('G', 100000), lapRow('G', 100000), lapRow('G', 100000)],
	windows: [{ stop: 1, earliest: 30, latest: 34 }],
	lap: 20, fuelLeft: 30, reserve: 2, burnRate: 2.0,
	paceMs: 104000, timeLeftMs: 10000000,
	nowMs: 1000000, lastCrossingMs: 980000,
	liveFlag: null, cautionRateKnown: true, lapFactor: null, fuelFactor: null
}, over || {});

test('stop time under green: window laps at the median of the last 5 green laps', () => {
	const r = S.stopTime(stopIn());
	assert.strictEqual(r.status, 'wait');
	assert.strictEqual(r.caution, false);
	assert.strictEqual(r.lapMs, 100000);
	// 80 s left of lap 20, then whole laps: lap 30 ends 9 laps later, lap 34 13.
	assert.strictEqual(r.earliestMs, 80000 + 9 * 100000);
	assert.strictEqual(r.latestMs, 80000 + 13 * 100000);
	assert.strictEqual(r.latestAt, 1000000 + r.latestMs);
});

test('stop time counts down between laps and restarts when a lap lands', () => {
	const a = S.stopTime(stopIn({ nowMs: 1010000 }));
	assert.strictEqual(a.latestMs, 70000 + 13 * 100000);
	const b = S.stopTime(stopIn({ nowMs: 1100000, lastCrossingMs: 1100000, lap: 21 }));
	assert.strictEqual(b.latestMs, 100000 + 12 * 100000);
});

test('stop time never goes negative on an overdue lap', () => {
	const r = S.stopTime(stopIn({ nowMs: 1500000 }));
	assert.strictEqual(r.latestMs, 13 * 100000);
	assert.ok(r.earliestMs >= 0);
});

test('stop time uses the median of the last 5 green laps of the stint only', () => {
	const rows = [lapRow('G', 90000), lapRow('G', 90000), lapRow('G', 90000, { isPit: true }),
		lapRow('G', 110000), lapRow('G', 130000), lapRow('G', 120000), lapRow('Y', 200000), lapRow('G', 500000, { excluded: true })];
	const r = S.stopTime(stopIn({ rows }));
	// Stint after the pit: the out-lap (110000) is skipped; 130000 and 120000 are only 2 laps, so the sheet's average green lap is used.
	assert.strictEqual(r.lapMs, 104000);
	const more = rows.concat([lapRow('G', 125000), lapRow('G', 121000)]);
	assert.strictEqual(S.stopTime(stopIn({ rows: more })).lapMs, 123000, 'median of 130000, 120000, 125000, 121000');
});

test('stop time with too few green laps on the rows uses the sheet\'s assumed pace', () => {
	assert.strictEqual(S.stopTime(stopIn({ rows: [], paceMs: 105000 })).lapMs, 105000);
});

test('stop time under caution with caution laps on the sheet uses their medians', () => {
	const rows = stopIn().rows.concat([lapRow('Y', 150000), lapRow('Y', 170000), lapRow('Y', 160000)]);
	const r = S.stopTime(stopIn({ rows }));
	assert.strictEqual(r.caution, true);
	assert.strictEqual(r.lapMs, 160000);
	// The 3 yellow laps already run are not more than the assumed 3, so 3 more:
	// 3 laps at 1.0 L, then 25 L left at 2.0 L is 12 green laps: latest lap 35.
	assert.strictEqual(r.cautionLeft, 3);
	assert.strictEqual(r.latestLap, 35);
	assert.strictEqual(r.earliestLap, 30);
	assert.strictEqual(r.earliestMs, 140000 + 2 * 160000 + 7 * 100000);
	assert.strictEqual(r.latestMs, 140000 + 2 * 160000 + 12 * 100000);
});

test('stop time under caution with no caution laps uses the factors (1.4 lap time, 0.5 fuel by default)', () => {
	const r = S.stopTime(stopIn({ liveFlag: { live: true, stale: false, flag: 'Yellow' } }));
	assert.strictEqual(r.caution, true);
	assert.strictEqual(r.lapMs, 140000);
	assert.strictEqual(r.cautionLeft, 3);
	assert.strictEqual(r.latestLap, 35);
	assert.strictEqual(r.earliestMs, 120000 + 2 * 140000 + 7 * 100000);
	assert.strictEqual(r.latestMs, 120000 + 2 * 140000 + 12 * 100000);
	['Code 60', 'Purple'].forEach((f) => assert.strictEqual(S.stopTime(stopIn({ liveFlag: { live: true, stale: false, flag: f } })).caution, true, f + ' is a caution for the stop window'));
	assert.strictEqual(S.stopTime(stopIn({ liveFlag: { live: true, stale: false, flag: 'Red' } })).caution, false, 'under red the cars are stopped: the caution lap and fuel factors are a guess, so none apply');
	['Green', 'Checkered', 'Finish', 'Black'].forEach((f) => assert.strictEqual(S.stopTime(stopIn({ liveFlag: { live: true, stale: false, flag: f } })).caution, false, f + ' is not'));
	const custom = S.stopTime(stopIn({ liveFlag: { live: true, flag: 'Code 35' }, lapFactor: 2, fuelFactor: 0.8 }));
	assert.strictEqual(custom.lapMs, 200000);
	assert.strictEqual(custom.latestLap, 34, '3 laps at 1.6 L, then 23.2 L at 2.0 L is 11 green laps');
});

test('stop time under caution with no caution laps uses the plan\'s yellow fuel rate over the factor', () => {
	const r = S.stopTime(stopIn({ liveFlag: { live: true, flag: 'Yellow' }, cautionRateL: 1.6 }));
	assert.strictEqual(r.lapMs, 140000);
	assert.strictEqual(r.latestLap, 34);
});

test('stop time assumes a set number of caution laps, then 1 more once a caution has run longer', () => {
	const live = { live: true, stale: false, flag: 'Yellow' };
	assert.strictEqual(S.stopTime(stopIn({ liveFlag: live, cautionLaps: 5 })).cautionLeft, 5);
	assert.strictEqual(S.stopTime(stopIn({ liveFlag: live })).cautionLeft, 3, 'default is 3');
	const longRun = stopIn().rows.concat([lapRow('Y', 150000), lapRow('YG', 170000), lapRow('Y', 160000), lapRow('Y', 160000)]);
	const r = S.stopTime(stopIn({ rows: longRun, liveFlag: live }));
	assert.strictEqual(r.cautionLeft, 1, '4 yellow laps plus the live one is more than 3');
	// One more caution lap (160 s, 20 s of it run), then green laps.
	assert.strictEqual(r.latestMs, 140000 + (r.latestLap - 21) * 100000);
});

test('stop time with caution laps but no yellow fuel rate uses the fuel factor', () => {
	const rows = stopIn().rows.concat([lapRow('Y', 150000, { burn: 2.0 }), lapRow('Y', 170000, { burn: 2.0 })]);
	const r = S.stopTime(stopIn({ rows, cautionRateKnown: false }));
	assert.strictEqual(r.lapMs, 160000);
	assert.strictEqual(r.latestLap, 35);
});

test('stop time returns to green pace once the caution ends', () => {
	const rows = stopIn().rows.concat([lapRow('Y', 150000), lapRow('Y', 170000)]);
	const lastRowYellow = S.stopTime(stopIn({ rows }));
	assert.strictEqual(lastRowYellow.caution, true, 'no live flag: the latest lap decides');
	const live = S.stopTime(stopIn({ rows, liveFlag: { live: true, stale: false, flag: 'Green' } }));
	assert.strictEqual(live.caution, false, 'a live green wins over the yellow lap');
	assert.strictEqual(live.latestLap, 34);
	const stale = S.stopTime(stopIn({ rows, liveFlag: { live: true, stale: true, flag: 'Green' } }));
	assert.strictEqual(stale.caution, true, 'a stale live flag is ignored');
	const greenRows = rows.concat([lapRow('G', 101000)]);
	assert.strictEqual(S.stopTime(stopIn({ rows: greenRows })).caution, false);
});

test('stop time: in the window and stop now', () => {
	assert.strictEqual(S.stopTime(stopIn({ windows: [{ stop: 1, earliest: 21, latest: 25 }] })).status, 'window');
	assert.strictEqual(S.stopTime(stopIn({ windows: [{ stop: 1, earliest: 21, latest: 21 }] })).status, 'now');
});

test('stop time: the finish comes before the stop', () => {
	const r = S.stopTime(stopIn({ timeLeftMs: 1000000 }));
	assert.strictEqual(r.status, 'finish');
	const slow = S.stopTime(stopIn({ liveFlag: { live: true, flag: 'FCY' }, timeLeftMs: 1800000 }));
	assert.strictEqual(slow.status, 'wait', 'a caution assumption alone never says no stop needed');
});

test('stop time: nothing to say without a window', () => {
	assert.strictEqual(S.stopTime(stopIn({ windows: [] })).status, 'none');
	assert.strictEqual(S.stopTime(stopIn({ burnRate: 0 })).status, 'none');
});

test('caution flag wording', () => {
	['Yellow', 'FCY', 'Full Course Yellow', 'Code 35', 'caution', 'Code 60', 'code60', 'Purple'].forEach((t) => assert.ok(S.isCautionFlagText(t), t));
	assert.deepStrictEqual([S.isCautionFlag('Code 60'), S.isCautionFlag(null), S.isCautionFlag(0)], [true, false, false]);
	['Green', 'Checkered', 'Black', 'Red', 'Red Flag', 'Debris', '', null].forEach((t) => assert.ok(!S.isCautionFlagText(t), String(t)));
});

// ── Live fuel between lap crossings ─────────────────────────────────────
const NOW = Date.parse('2026-12-05T16:22:50Z');
const liveSample = (o) => Object.assign({ utc: '2026-12-05 16:22:45', used_l: 3.0, refuels: 1, trusted: 1, lap_refuels: 1 }, o || {});
function liveRun(sample, extra) {
	const spec = [['G', '1:36'], ['G', '1:36'], ['G', '1:36', null, { dash_fuel_used_l: 6.0 }]];
	const result = S.compute(imsPlan, laps(spec));
	return { result, live: S.liveFuel(imsPlan, result, sample, NOW, extra) };
}

// ── Driver time: time since the current driver got in ─────────────────
const lance = (n, t, opts) => Array.from({ length: n }, () => ['G', t || '1:40', 'lance', opts]);
const blank = { driver_person_id: null };
const pit = { is_pit: 1 };
const driveOf = (plan, spec) => S.compute(plan, laps(spec)).summary.drive;

test('driver time survives a fuel stop where the same driver stays in, and the stop lap counts', () => {
	const r = S.compute(imsPlan, laps([...lance(3), ['G', '3:00', 'lance', pit], ...lance(2)]));
	assert.strictEqual(r.summary.drive.driverId, 'lance');
	assert.strictEqual(r.summary.drive.ms, 5 * 100000 + 180000);
	assert.strictEqual(r.summary.drive.laps, 6);
	assert.strictEqual(r.summary.stintMs, 2 * 100000, 'the stint still resets at the stop');
});

test('driver time restarts when a new driver comes out of a stop', () => {
	const d = driveOf(imsPlan, [...lance(3), ['G', '3:00', 'lance', pit], ['G', '1:50', 'cody'], ['G', '1:41', 'cody']]);
	assert.strictEqual(d.driverId, 'cody');
	assert.strictEqual(d.ms, 110000 + 101000);
	assert.strictEqual(d.firstLabel, '5');
	assert.strictEqual(d.unknown, false);
});

test('driver time restarts on a driver change without a stop', () => {
	const d = driveOf(imsPlan, [...lance(3), ['G', '1:41', 'cody']]);
	assert.deepStrictEqual([d.driverId, d.ms, d.laps], ['cody', 101000, 1]);
});

test('pace laps count when that driver is in the car', () => {
	const d = driveOf(imsPlan, [['P', '2:30', 'lance'], ['P', '2:30', 'lance'], ...lance(2)]);
	assert.strictEqual(d.ms, 2 * 150000 + 2 * 100000);
	assert.strictEqual(d.firstLabel, 'P1');
});

test('a pit row with no driver and the blank rows after it belong to the next driver entered', () => {
	const d = driveOf(imsPlan, [...lance(2), ['G', '3:00', null, { is_pit: 1, driver_person_id: null }],
		['G', '1:50', null, blank], ['G', '1:40', null, blank], ['G', '1:40', 'cody']]);
	assert.deepStrictEqual([d.driverId, d.ms, d.laps, d.firstLabel], ['cody', 180000 + 110000 + 2 * 100000, 4, '3']);
});

test('blank rows after a pit row naming the same driver are that driver\'s', () => {
	const d = driveOf(imsPlan, [...lance(2), ['G', '3:00', 'lance', pit], ['G', '1:50', null, blank], ['G', '1:40', 'cody']]);
	assert.deepStrictEqual([d.driverId, d.ms, d.firstLabel], ['cody', 100000, '5']);
});

test('blank rows within one driver\'s run are that driver\'s', () => {
	const d = driveOf(imsPlan, [...lance(2), ['G', '1:40', null, blank], ...lance(1)]);
	assert.deepStrictEqual([d.driverId, d.ms, d.unknown], ['lance', 400000, false]);
});

test('rows with no driver before the first one entered are that driver\'s', () => {
	const d = driveOf(imsPlan, [['P', '2:30', null, blank], ['G', '1:40', null, blank], ...lance(1)]);
	assert.deepStrictEqual([d.driverId, d.ms, d.firstLabel], ['lance', 350000, 'P1']);
	assert.strictEqual(S.driveStretches(S.compute(imsPlan, laps([['G', '1:40', null, blank], ...lance(1)])).rows).length, 1);
});

test('no driver on the latest rows: counts from the last known change and says so', () => {
	const d = driveOf(imsPlan, [...lance(2), ['G', '3:00', 'lance', pit], ['G', '1:50', null, blank], ['G', '1:40', null, blank]]);
	assert.strictEqual(d.driverId, 'lance');
	assert.strictEqual(d.ms, 2 * 100000 + 180000 + 110000 + 100000);
	assert.strictEqual(d.unknown, true);
	assert.strictEqual(d.blankLaps, 2);
});

test('no driver anywhere: time from the first row, driver unknown', () => {
	const d = driveOf(imsPlan, [['G', '1:40', null, blank], ['G', '1:40', null, blank]]);
	assert.deepStrictEqual([d.driverId, d.ms, d.unknown], [null, 200000, true]);
});

// Cody's rule: a pit row holds the driver getting in. Until the crew names one, the change is unknown.
const maxPlan = Object.assign({}, imsPlan, { max_drive_ms: 240000, drive_warn_ms: 60000 });
const blankPit = { is_pit: 1, driver_person_id: null };
const carried = { driver_carried: 1 };

test('a blank pit row and the carried rows after it are nobody\'s yet: driver change? at that pit', () => {
	const rows = [...lance(3), ['G', '3:20', null, blankPit], ['G', '1:40', 'lance', carried]];
	const d = driveOf(maxPlan, rows);
	assert.deepStrictEqual([d.driverId, d.changeAtPit, d.state, d.ms], [null, '4', 'none', 300000], 'no "over max" for a driver who probably got out');
	const st = S.driveStretches(S.compute(maxPlan, laps(rows)).rows);
	assert.deepStrictEqual(st.map((x) => [x.driverId, x.ms, x.laps]), [['lance', 300000, 3], [null, 300000, 2]]);
	assert.strictEqual(st[1].changeAtPit, '4');
	assert.strictEqual(S.driveStretches(S.compute(maxPlan, laps([...lance(3), ['G', '3:20', null, blankPit], ['G', '1:40', 'lance']])).rows).length, 2,
		'a row with no carried flag after a blank pit row is a copy too');
});

test('a change still unnamed at the next named stop stays nobody\'s', () => {
	const st = S.driveStretches(S.compute(maxPlan, laps([...lance(2), ['G', '3:20', null, blankPit], ['G', '1:40', 'lance', carried],
		['G', '3:20', 'max', pit], ['G', '1:40', 'max']])).rows);
	assert.deepStrictEqual(st.map((x) => [x.driverId, x.ms, x.changeAtPit || null]), [['lance', 200000, null], [null, 300000, '3'], ['max', 300000, null]]);
});

test('driver change?: the worst case, the driver before having stayed in, stays visible against the max', () => {
	const d = driveOf(maxPlan, [...lance(3), ['G', '3:20', null, blankPit], ['G', '1:40', 'lance', carried]]);
	assert.deepStrictEqual([d.changeAtPit, d.stayedDriverId, d.stayedMs, d.stayedState], ['4', 'lance', 600000, 'over']);
	const near = driveOf(Object.assign({}, maxPlan, { max_drive_ms: 540000 }), [...lance(3), ['G', '3:20', null, blankPit]]);
	assert.deepStrictEqual([near.stayedMs, near.stayedState], [500000, 'near']);
	const none = driveOf(imsPlan, [...lance(3), ['G', '3:20', null, blankPit]]);
	assert.deepStrictEqual([none.stayedDriverId, none.stayedMs, none.stayedState], ['lance', 500000, 'none']);
});

test('the driver named on the pit row is the one who got in', () => {
	const st = S.driveStretches(S.compute(maxPlan, laps([...lance(3), ['G', '3:20', 'cody', pit], ['G', '1:40', 'cody']])).rows);
	assert.deepStrictEqual(st.map((x) => [x.driverId, x.ms]), [['lance', 300000], ['cody', 300000]]);
});

test('a driver the crew names after a blank pit row takes the pit row and the copies between', () => {
	const st = S.driveStretches(S.compute(maxPlan, laps([...lance(3), ['G', '3:20', null, blankPit], ['G', '1:40', 'lance', carried],
		['G', '1:40', 'cody', { driver_carried: 0 }]])).rows);
	assert.deepStrictEqual(st.map((x) => [x.driverId, x.ms, x.firstLabel]), [['lance', 300000, '1'], ['cody', 400000, '4']]);
});

test('the crew confirming the same driver after a blank pit row: they stayed in, one stretch', () => {
	const st = S.driveStretches(S.compute(maxPlan, laps([...lance(3), ['G', '3:20', null, blankPit], ['G', '1:40', 'lance', { driver_carried: 0 }]])).rows);
	assert.deepStrictEqual(st.map((x) => [x.driverId, x.ms]), [['lance', 600000]]);
});

test('with the stop time known, the pit lap is split: up to the stop for the driver getting out, the rest for the one getting in', () => {
	const stop = { is_pit: 1, stop_offset_ms: 5000, stop_ms: 60000 };
	const st = S.driveStretches(S.compute(maxPlan, laps([...lance(3), ['G', '3:20', 'cody', stop], ['G', '1:40', 'cody']])).rows);
	assert.deepStrictEqual(st.map((x) => [x.driverId, x.ms, x.laps]), [['lance', 305000, 3], ['cody', 295000, 2]]);
	const box = S.driveStretches(S.compute(maxPlan, laps([...lance(3), ['G', '3:20', 'cody', Object.assign({}, stop, { stop_offset_ms: 130000 })]])).rows);
	assert.deepStrictEqual(box.map((x) => [x.driverId, x.ms]), [['lance', 430000], ['cody', 70000]], 'box before the line: nearly the whole lap is the outgoing driver\'s');
	const open = S.driveStretches(S.compute(maxPlan, laps([...lance(3), ['G', '3:20', null, Object.assign({}, blankPit, { stop_offset_ms: 5000, stop_ms: 60000 })]])).rows);
	assert.deepStrictEqual(open.map((x) => [x.driverId, x.ms]), [['lance', 305000], [null, 195000]]);
	const stays = S.driveStretches(S.compute(maxPlan, laps([...lance(3), ['G', '3:20', 'lance', stop]])).rows);
	assert.deepStrictEqual(stays.map((x) => [x.driverId, x.ms]), [['lance', 500000]], 'the same driver staying in keeps the whole lap');
	assert.strictEqual(S.pitSplit({ is_pit: 1, lap_ms: 200000, stop_offset_ms: 5000, stop_ms: 60000 }).afterMs, 135000);
});

test('every driver\'s longest unbroken stretch', () => {
	const r = S.compute(imsPlan, laps([...lance(2), ['G', '3:00', 'lance', pit], ['G', '1:40', 'cody'], ['G', '3:00', 'cody', pit], ...lance(1)]));
	const st = S.driveStretches(r.rows);
	assert.deepStrictEqual(st.map((x) => [x.driverId, x.ms]), [['lance', 380000], ['cody', 280000], ['lance', 100000]]);
});

test('a stretch keeps its race time apart (pace laps left out) and the rows it covers', () => {
	const r = S.compute(imsPlan, laps([['P', '2:30', 'lance'], ...lance(2), ['G', '1:50', 'cody']]));
	const st = S.driveStretches(r.rows);
	assert.deepStrictEqual(st.map((x) => [x.ms, x.raceMs, x.rows]), [[350000, 200000, [0, 1, 2]], [110000, 110000, [3]]]);
});

test('stats drive time is the sum of the driver\'s stretches; longest and current stretch beside it', () => {
	const spec = [['P', '2:30', 'lance'], ...lance(2), ['G', '3:00', 'lance', pit], ['G', '1:50', 'cody'], ['G', '3:00', 'cody', pit],
		...lance(1), ['G', '1:40', null, blank]];
	const st = S.stats(imsPlan, laps(spec));
	const l = st.drivers.find((d) => d.driverId === 'lance');
	const c = st.drivers.find((d) => d.driverId === 'cody');
	assert.strictEqual(l.driveMs, 200000 + 180000 + 200000, 'race time: pace lap left out, the row with no driver is lance\'s');
	assert.strictEqual(l.laps, 5);
	assert.strictEqual(l.longestMs, 150000 + 380000, 'longest stretch in the car, pace lap in');
	assert.strictEqual(l.currentMs, 200000, 'lance is in the car now');
	assert.deepStrictEqual([c.driveMs, c.longestMs, c.currentMs], [290000, 290000, null]);
	assert.ok(!st.drivers.some((d) => d.driverId === null), 'no "No driver" line when the rows can be placed');
	assert.strictEqual(st.overall.driveMs, 200000 + 180000 + 200000 + 290000);
	assert.strictEqual(S.compute(imsPlan, laps(spec)).summary.drive.ms, l.currentMs, 'the card and the stats agree');
});

test('a lap with no lap time counts at the average lap, and the time says it is estimated', () => {
	const d = driveOf(imsPlan, [...lance(5), ...Array.from({ length: 3 }, () => ['G', '', 'lance'])]);
	assert.strictEqual(d.ms, 8 * 100000);
	assert.strictEqual(d.estimatedLaps, 3);
	assert.strictEqual(driveOf(imsPlan, lance(2)).estimatedLaps, 0);
});

test('driver time with a max but no pace yet: the deadline by the clock still stands', () => {
	const plan = Object.assign({}, imsPlan, { target_lap_ms: null, max_drive_ms: 3600000 });
	const d = driveOf(plan, [['Y', '2:30', 'lance'], ['Y', '2:30', 'lance'], ['Y', '2:30', 'lance']]);
	assert.strictEqual(d.leftMs, 3600000 - 450000);
	assert.strictEqual(d.afterFlag, false, 'not "after the flag" just because there is no pace');
	assert.strictEqual(d.changeLap, null);
});

test('driver time: the max past the flag, by the clock', () => {
	assert.strictEqual(driveOf(Object.assign({ max_drive_ms: 3 * 3600000 }, imsPlan), lance(3)).afterFlag, true);
	assert.strictEqual(driveOf(Object.assign({ max_drive_ms: 3600000 }, imsPlan), lance(3)).afterFlag, false);
});

test('driver time: when not even the next lap fits, change this lap', () => {
	const d = driveOf(Object.assign({ max_drive_ms: 10 * 100000 + 50000 }, imsPlan), lance(10));
	assert.deepStrictEqual([d.changeNow, d.changeLap, d.leftMs], [true, null, 50000]);
	assert.strictEqual(driveOf(Object.assign({ max_drive_ms: 10 * 60000 }, imsPlan), lance(3)).changeNow, false);
});

test('driver time state: off without a max, amber within the warning, red at max', () => {
	const at = (ms, extra) => driveOf(Object.assign({}, imsPlan, extra), [['G', S.fmtMs(ms, true), 'lance']]);
	assert.strictEqual(at(3600000, {}).state, 'none');
	assert.strictEqual(at(3600000, {}).maxMs, null);
	const max = { max_drive_ms: 3 * 3600000 };
	assert.strictEqual(at(2.4 * 3600000, max).state, 'ok');
	assert.strictEqual(at(2.6 * 3600000, max).state, 'near', 'default warning is 30 min');
	assert.strictEqual(at(3 * 3600000, max).state, 'over', 'at max is red');
	assert.strictEqual(at(2.6 * 3600000, Object.assign({ drive_warn_ms: 10 * 60000 }, max)).state, 'ok');
	assert.strictEqual(at(2.6 * 3600000, max).leftMs, 0.4 * 3600000);
});

test('driver time forecast: the last lap the driver finishes inside max, and how far off it is', () => {
	const d = driveOf(Object.assign({ max_drive_ms: 10 * 60000 }, imsPlan), lance(3));
	assert.strictEqual(d.changeLap, 6);
	assert.strictEqual(d.changeInMs, 300000);
});

test('driver time forecast: a stop window after max is marked, one with max inside it too', () => {
	const r = S.compute(Object.assign({ max_drive_ms: 30 * 60000 }, imsPlan), laps(lance(3)));
	const w = r.summary.windows[0];
	assert.ok(w.earliest > 18, 'window opens after lap 18');
	assert.strictEqual(r.summary.drive.changeLap, 18);
	assert.strictEqual(r.summary.drive.overBeforeStop, 1);
	assert.strictEqual(r.summary.drive.inWindowStop, null);
	const mid = Math.round((w.earliest + w.latest) / 2);
	const inside = S.compute(Object.assign({ max_drive_ms: mid * 100000 }, imsPlan), laps(lance(3))).summary.drive;
	assert.strictEqual(inside.changeLap, mid);
	assert.strictEqual(inside.overBeforeStop, null);
	assert.strictEqual(inside.inWindowStop, 1);
	const opening = S.compute(Object.assign({ max_drive_ms: w.earliest * 100000 }, imsPlan), laps(lance(3))).summary.drive;
	assert.deepStrictEqual([opening.changeLap, opening.inWindowStop, opening.overBeforeStop], [w.earliest, 1, null], 'max on the lap the window opens');
});

test('driver time forecast: a same-driver stop on the way adds its stop time', () => {
	const long = Object.assign({}, imsPlan, { race_length_ms: 6 * 3600000 });
	const w = S.compute(long, laps(lance(3))).summary.windows[0];
	assert.strictEqual(S.normalisePlan(long).stopCostMs, 52000);
	// 3 laps past the stop at 100 s a lap; the 52 s stop costs one of them.
	const d = driveOf(Object.assign({ max_drive_ms: (w.latest + 3) * 100000 }, long), lance(3));
	assert.strictEqual(d.changeLap, w.latest + 2);
});

test('driver time forecast: none past the flag, none once over', () => {
	assert.strictEqual(driveOf(Object.assign({ max_drive_ms: 3 * 3600000 }, imsPlan), lance(3)).changeLap, null);
	const over = driveOf(Object.assign({ max_drive_ms: 4 * 60000 }, imsPlan), lance(3));
	assert.deepStrictEqual([over.state, over.changeLap, over.leftMs], ['over', null, 0]);
});

test('live: a refuel newer than the last row reads capacity minus litres used since', () => {
	const { result, live } = liveRun(liveSample({ refuels: 2, lap_refuels: 1, used_l: 3.0 }));
	assert.ok(live, 'a live reading');
	assert.strictEqual(live.refuelSeen, true);
	assert.strictEqual(live.refuelUtc, '2026-12-05 16:22:45');
	near(live.fuelLeft, 79.5 - 3.0, 1e-9, 'fuel left');
	near(live.lapsToReserve, (79.5 - 3.0 - 2.0) / result.summary.burnRate, 1e-9, 'laps to reserve');
	assert.strictEqual(live.pitByLap, result.summary.lap + Math.floor(live.lapsToReserve));
	assert.ok(Array.isArray(live.windows), 'windows follow');
	assert.ok(live.fuelLeft > result.summary.fuelLeft, 'higher than the pre-stop row figure');
});

test('live: litres the crew entered for the coming stop are added to the fuel left, not capacity', () => {
	const plan = Object.assign({}, imsPlan, { start_fuel_l: 20, fuel_stops: [{ stop_no: 1, litres: 30 }] });
	const result = S.compute(plan, laps([['G', '1:36']]));
	const live = S.liveFuel(plan, result, liveSample({ refuels: 2, lap_refuels: 1, used_l: 1 }), NOW);
	near(live.fuelLeft, result.summary.fuelLeft + 30 - 1, 1e-9, 'row fuel + entered litres - used');
});

test('live: untrusted gives null', () => {
	const { live } = liveRun(liveSample({ refuels: 2, lap_refuels: 1, trusted: 0 }));
	assert.strictEqual(live, null);
});

test('live: same stint reads the stint start minus litres used', () => {
	const { result, live } = liveRun(liveSample({ refuels: 1, lap_refuels: 1, used_l: 8.5 }));
	assert.ok(live);
	assert.strictEqual(live.refuelSeen, false);
	near(live.fuelLeft, 79.5 - 8.5, 1e-9, 'start fuel (full tank) minus used');
	assert.ok(result.summary.stintStartFuel !== undefined);
});

test('live: a stale sample gives null', () => {
	const { live } = liveRun(liveSample({ utc: '2026-12-05 16:21:30' }));
	assert.strictEqual(live, null);
});

test('live: no sample, or no laps yet, gives null', () => {
	assert.strictEqual(S.liveFuel(imsPlan, S.compute(imsPlan, laps([['G', '1:36']])), null, NOW), null);
	assert.strictEqual(S.liveFuel(imsPlan, S.compute(imsPlan, []), liveSample(), NOW), null);
});

// ── Run sheet header: clock in the track's zone, PIT IN, problem chips, driver panel ──

test('clockText: the clock of day in the track zone, with its label', () => {
	const ms = Date.UTC(2026, 11, 5, 20, 55, 20);
	assert.deepStrictEqual(S.clockText(ms, 'America/Chicago'), { clock: '14:55', zone: 'CST', text: '14:55 CST' });
	assert.strictEqual(S.clockText(Date.UTC(2026, 6, 5, 20, 55, 20), 'America/Chicago').text, '15:55 CDT');
	assert.strictEqual(S.clockText(Date.UTC(2026, 11, 5, 5, 3, 0), 'America/Chicago').clock, '23:03');
});

test('clockText: midnight is 00:xx, never 24:xx', () => {
	assert.strictEqual(S.clockText(Date.UTC(2026, 11, 5, 6, 5, 0), 'America/Chicago').clock, '00:05');
});

test('clockText: an unset or unknown zone uses the browser zone and still labels it', () => {
	const ms = Date.UTC(2026, 11, 5, 20, 55, 20);
	const d = new Date(ms);
	const local = (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
	[undefined, null, '', 'Not/AZone'].forEach((z) => {
		const t = S.clockText(ms, z);
		assert.strictEqual(t.clock, local, 'zone ' + z);
		assert.ok(t.zone.length > 0 && t.text === t.clock + ' ' + t.zone);
	});
});

test('pitIn: laps from the last lap done to the last lap of the next window', () => {
	const s = { lap: 117, pitByLap: 123, windows: [{ stop: 1, earliest: 118, latest: 123 }] };
	assert.deepStrictEqual(S.pitIn(s), { kind: 'in', laps: 6, soon: false, open: true, estimated: false });
	assert.strictEqual(S.pitIn({ lap: 120, pitByLap: 123, windows: [{ earliest: 118, latest: 123 }] }).soon, true);
	assert.strictEqual(S.pitIn({ lap: 100, pitByLap: 123, windows: [{ earliest: 118, latest: 123 }] }).open, false);
});

test('pitIn: at or past the last lap is now; no window is no stop', () => {
	assert.strictEqual(S.pitIn({ lap: 123, pitByLap: 123, windows: [{ earliest: 118, latest: 123 }] }).kind, 'now');
	assert.strictEqual(S.pitIn({ lap: 125, pitByLap: 123, windows: [{ earliest: 118, latest: 123 }] }).kind, 'now');
	assert.strictEqual(S.pitIn({ lap: 117, pitByLap: null, windows: [] }).kind, 'none');
	assert.strictEqual(S.pitIn(null).kind, 'none');
});

test('shortAge: seconds, minutes, hours', () => {
	assert.strictEqual(S.shortAge(35), '35s');
	assert.strictEqual(S.shortAge(89), '89s');
	assert.strictEqual(S.shortAge(240), '4m');
	assert.strictEqual(S.shortAge(7300), '2h');
	assert.strictEqual(S.shortAge(null), '');
});

const okFeeds = () => ({
	telemetry: { set: true, on: true, seenAgoS: 35, fuelUntrusted: false, alarm: null, secondBridge: false },
	timing: { set: true, on: true, state: 'ok' }
});

test('problemChips: nothing when every feed is fine', () => {
	assert.deepStrictEqual(S.problemChips(okFeeds()), []);
});

test('problemChips: stale telemetry is an amber chip that opens the telemetry text', () => {
	const f = okFeeds();
	f.telemetry.seenAgoS = 240;
	assert.deepStrictEqual(S.problemChips(f), [{ id: 'telemetry', level: 'amber', label: 'Telem: no data 4 min', source: 'telemetry' }]);
});

test('problemChips: fuel untrusted is red; a bridge alarm is red; both can show', () => {
	const f = okFeeds();
	f.telemetry.fuelUntrusted = true;
	f.telemetry.alarm = 'moving, no lap counted';
	const chips = S.problemChips(f);
	assert.deepStrictEqual(chips.map((c) => [c.id, c.level]), [['fuel', 'red'], ['bridge', 'red']]);
	assert.ok(chips.every((c) => c.source === 'telemetry'));
});

test('problemChips: telemetry that is off or not set up is not a problem, but fuel untrusted still is', () => {
	const f = okFeeds();
	f.telemetry.on = false;
	f.telemetry.seenAgoS = 9999;
	assert.deepStrictEqual(S.problemChips(f), []);
	f.telemetry.fuelUntrusted = true;
	assert.strictEqual(S.problemChips(f).length, 1);
	const g = okFeeds();
	g.telemetry = { set: false };
	assert.deepStrictEqual(S.problemChips(g), []);
});

test('problemChips: telemetry on with nothing received yet is amber', () => {
	const f = okFeeds();
	f.telemetry.seenAgoS = null;
	assert.deepStrictEqual(S.problemChips(f).map((c) => [c.id, c.level, c.label]), [['telemetry', 'amber', 'Telem: no data yet']]);
});

test('problemChips: a stale live timing feed says how stale', () => {
	const f = okFeeds();
	f.timing.state = 'wait';
	f.timing.kind = 'stale';
	f.timing.ageS = 45;
	assert.deepStrictEqual(S.problemChips(f), [{ id: 'timing', level: 'amber', label: 'Timing: stale 45s', source: 'timing' }]);
});

test('problemChips: no live session is a chip only when a session is expected', () => {
	const f = okFeeds();
	f.timing.state = 'wait';
	f.timing.kind = 'nosession';
	f.timing.expected = false;
	assert.deepStrictEqual(S.problemChips(f), []);
	f.timing.expected = true;
	assert.deepStrictEqual(S.problemChips(f), [{ id: 'timing', level: 'amber', label: 'Timing: no session', source: 'timing' }]);
});

test('problemChips: live timing that cannot be reached is red; connecting is amber', () => {
	const f = okFeeds();
	f.timing.state = 'bad';
	assert.deepStrictEqual(S.problemChips(f).map((c) => [c.level, c.label]), [['red', 'Timing: no connection']]);
	f.timing.state = 'wait';
	assert.deepStrictEqual(S.problemChips(f).map((c) => [c.level, c.label]), [['amber', 'Timing: connecting']]);
});

test('problemChips: live timing rejecting our laps is red even with data arriving', () => {
	const f = okFeeds();
	f.timing.rejected = true;
	assert.deepStrictEqual(S.problemChips(f), [{ id: 'timing-rejected', level: 'red', label: 'Timing: laps rejected', source: 'timing' }]);
});

test('problemChips: live timing that is off or not set up gives no chip', () => {
	const f = okFeeds();
	f.timing.state = 'bad';
	f.timing.on = false;
	assert.deepStrictEqual(S.problemChips(f), []);
	f.timing = { set: false };
	assert.deepStrictEqual(S.problemChips(f), []);
});

test('problemChips: laps held waiting for official lap 1 is amber, whatever the feed state', () => {
	const f = okFeeds();
	f.telemetry.held = 3;
	assert.deepStrictEqual(S.problemChips(f), [{ id: 'held', level: 'amber', label: 'Waiting for official lap 1 (3 held)', source: 'telemetry' }]);
	f.telemetry.held = 0;
	assert.deepStrictEqual(S.problemChips(f), []);
});

test('clockText: a time on a later day than the reference carries +1', () => {
	const now = Date.UTC(2026, 11, 5, 22, 0, 0);   // 16:00 CST on the 5th
	const later = Date.UTC(2026, 11, 6, 7, 5, 0);  // 01:05 CST on the 6th
	assert.strictEqual(S.clockText(later, 'America/Chicago', now).text, '01:05 CST +1');
	assert.strictEqual(S.clockText(now + 3600000, 'America/Chicago', now).text, '17:00 CST');
	assert.strictEqual(S.clockText(later, 'America/Chicago').text, '01:05 CST');
});

test('driverView: absent drive time hides the panel', () => {
	assert.strictEqual(S.driverView(null), null);
	assert.strictEqual(S.driverView(undefined), null);
	assert.strictEqual(S.driverView({ laps: 0 }), null);
});

test('driverView: progress against the max, and the colour from the engine\'s drive state (the plan\'s warning time)', () => {
	const plan = Object.assign({}, imsPlan, { max_drive_ms: 3 * 3600000, drive_warn_ms: 45 * 60000 });
	const view = (n) => S.driverView(driveOf(plan, lance(n, '1:40')));
	const ok = view(34);
	assert.strictEqual(ok.state, 'ok');
	near(ok.pct, 3400 / 10800 * 100, 0.1, 'pct');
	assert.strictEqual(view(84).state, 'near', '2:20 in, 40 min to the max: inside the plan\'s 45');
	assert.strictEqual(view(108).state, 'over');
	assert.strictEqual(view(110).pct, 100);
});

test('driverView: an unnamed driver change is coloured and measured by the worst case when the engine gives one', () => {
	const mk = (stayedMs, stayedState) => ({ laps: 3, ms: 600000, maxMs: 10800000, state: 'none', changeAtPit: 120, stayedMs, stayedState });
	const over = S.driverView(mk(11000000, 'over'));
	assert.strictEqual(over.state, 'over');
	assert.strictEqual(over.pct, 100);
	assert.strictEqual(S.driverView(mk(8160000, 'ok')).state, 'ok');
	assert.strictEqual(Math.round(S.driverView(mk(8160000, 'ok')).pct), 76);
	assert.strictEqual(S.driverView(mk(10000000, 'near')).state, 'near');
	// Without the worst case (older summaries) the view is as before.
	assert.strictEqual(S.driverView({ laps: 3, ms: 600000, maxMs: 10800000, state: 'none', changeAtPit: 120 }).state, 'ok');
});

test('driverView: the engine own state wins when it gives one; no max means no bar', () => {
	assert.strictEqual(S.driverView({ laps: 5, ms: 1000, maxMs: 10800000, state: 'near' }).state, 'near');
	const free = S.driverView({ laps: 5, ms: 1000, maxMs: 0 });
	assert.strictEqual(free.pct, null);
	assert.strictEqual(free.state, 'ok');
});

// ── The pit window as a clock range ─────────────────────────────────────────

test('windowClock: the window laps as a clock range in the track zone, from the same lap clock as the by time', () => {
	const now = Date.UTC(2026, 11, 5, 20, 0, 0);   // 14:00 CST
	const est = S.stopTime(stopIn({ nowMs: now, lastCrossingMs: now - 20000 }));
	const w = S.windowClock(est, 'America/Chicago', now);
	assert.strictEqual(w.from, S.clockText(est.earliestAt, 'America/Chicago', now).clock);
	assert.strictEqual(w.to, S.clockText(est.latestAt, 'America/Chicago', now).clock);
	assert.strictEqual(w.opensMs, est.earliestMs);
	assert.strictEqual(w.closesMs, est.latestMs);
	assert.strictEqual(w.open, false);
	assert.strictEqual(w.text, w.from + '–' + w.to + ' CST');
});

test('windowClock: an open window starts now', () => {
	const now = Date.UTC(2026, 11, 5, 20, 0, 0);
	const est = S.stopTime(stopIn({ nowMs: now, lastCrossingMs: now - 20000, windows: [{ stop: 1, earliest: 20, latest: 24 }] }));
	assert.strictEqual(est.status, 'window');
	const w = S.windowClock(est, 'America/Chicago', now);
	assert.strictEqual(w.open, true);
	assert.strictEqual(w.from, '14:00');
});

test('windowClock: across midnight the later end carries +1', () => {
	const now = Date.UTC(2026, 11, 6, 5, 50, 0);   // 23:50 CST on the 5th
	const est = S.stopTime(stopIn({ nowMs: now, lastCrossingMs: now - 20000 }));
	const w = S.windowClock(est, 'America/Chicago', now);
	assert.strictEqual(w.from, '00:06');
	assert.ok(w.text.endsWith('CST +1'), w.text);
	assert.strictEqual(w.text, '00:06–00:13 CST +1');
});

test('windowClock: under caution the range uses the caution laps, later than green', () => {
	const now = Date.UTC(2026, 11, 5, 20, 0, 0);
	const green = S.stopTime(stopIn({ nowMs: now, lastCrossingMs: now - 20000 }));
	const caution = S.stopTime(stopIn({ nowMs: now, lastCrossingMs: now - 20000, liveFlag: { live: true, stale: false, flag: 'Yellow' } }));
	const g = S.windowClock(green, 'America/Chicago', now);
	const c = S.windowClock(caution, 'America/Chicago', now);
	assert.strictEqual(c.caution, true);
	assert.ok(c.closesMs > g.closesMs && c.opensMs > g.opensMs);
	assert.strictEqual(c.closesMs, caution.latestMs);
});

test('windowClock: one countdown, to the opening before the window opens and to the close after', () => {
	const now = Date.UTC(2026, 11, 5, 20, 0, 0);
	const wait = S.windowClock(S.stopTime(stopIn({ nowMs: now, lastCrossingMs: now - 20000 })), 'America/Chicago', now);
	assert.deepStrictEqual(wait.countdown, { kind: 'opens', ms: wait.opensMs });
	const open = S.windowClock(S.stopTime(stopIn({ nowMs: now, lastCrossingMs: now - 20000, windows: [{ stop: 1, earliest: 20, latest: 24 }] })), 'America/Chicago', now);
	assert.deepStrictEqual(open.countdown, { kind: 'closes', ms: open.closesMs });
});

test('windowClock: nothing for a finish, a stop now or no estimate', () => {
	assert.strictEqual(S.windowClock(null, 'America/Chicago', 0), null);
	assert.strictEqual(S.windowClock({ status: 'finish' }, 'America/Chicago', 0), null);
	assert.strictEqual(S.windowClock({ status: 'none' }, 'America/Chicago', 0), null);
});

test('problemChips: a note from the server about our laps is an amber chip', () => {
	const f = okFeeds();
	f.timing.note = 'Lap 12 is missing from official timing';
	assert.deepStrictEqual(S.problemChips(f), [{ id: 'timing-note', level: 'amber', label: 'Timing: Lap 12 is missing from official timing', source: 'timing' }]);
	f.timing.note = 'x'.repeat(80);
	assert.ok(S.problemChips(f)[0].label.length <= 50);
});

// ── Session over (sessionOver) ─────────────────────────────────────────

// The run sheet's draw and lap clock tick (strategy.js render / tickLapClock):
// a draw notes official, and a tick that sees it change schedules another draw.
function ticksRedraw(end, ticks) {
	let drawn = !!end.official;   // the draw
	let redraws = 0;
	for (let i = 0; i < ticks; i++) {
		if (S.raceOverChanged(end, drawn)) {
			redraws++;
			drawn = !!end.official;   // the scheduled draw
		}
	}
	return redraws;
}

test('raceOverChanged: a sheet with only predicted rows (no official in the result) never redraws from the lap clock', () => {
	assert.strictEqual(ticksRedraw({ over: false, official: false, why: '' }, 50), 0);
	assert.strictEqual(ticksRedraw({ over: false, why: '' }, 50), 0);
	assert.strictEqual(S.raceOverChanged({ over: false, why: '' }, undefined), false);
});

test('raceOverChanged: Race Monitor\'s finish arriving or going redraws once', () => {
	assert.strictEqual(S.raceOverChanged({ over: true, official: true, why: 'checkered' }, false), true);
	assert.strictEqual(S.raceOverChanged({ over: false, official: false, why: '' }, true), true);
	assert.strictEqual(S.raceOverChanged({ over: true, official: true, why: 'checkered' }, true), false);
	let drawn = false;
	let redraws = 0;
	for (const end of [{ official: false }, { official: true }, { official: true }, { official: true }]) {
		if (S.raceOverChanged(end, drawn)) { redraws++; drawn = !!end.official; }
	}
	assert.strictEqual(redraws, 1);
});

test('sessionOver: checkered flag counts once OUR car crosses after it turned checkered', () => {
	const flagAt = 5e6;
	// The leader took it; we are still on our last lap: not over, the lap clock counts.
	const running = S.sessionOver({ flag: 'Finish', checkeredAtMs: flagAt, lastCrossingMs: flagAt - 60000, timeLeftMs: 20000, nowMs: flagAt + 30000, expectedLapMs: 150000 });
	assert.strictEqual(running.over, false);
	assert.strictEqual(running.lastLap, true);
	const done = S.sessionOver({ flag: 'Checkered ', checkeredAtMs: flagAt, lastCrossingMs: flagAt + 90000, timeLeftMs: 0, nowMs: flagAt + 91000, expectedLapMs: 150000 });
	assert.deepStrictEqual([done.over, done.official, done.why], [true, true, 'checkered']);
	// Opened after the race: the flag is out and our last crossing was long ago.
	const late = S.sessionOver({ flag: 'Finish', checkeredAtMs: flagAt, lastCrossingMs: flagAt - 3600000, timeLeftMs: 33000, nowMs: flagAt + 1000, expectedLapMs: 150000 });
	assert.deepStrictEqual([late.over, late.official, late.why], [true, true, 'checkered']);
	// A checkered flag with no time it turned is not enough.
	assert.strictEqual(S.sessionOver({ flag: 'Finish', checkeredAtMs: null, lastCrossingMs: 1e6, timeLeftMs: 600000, nowMs: 1e6 + 1000, expectedLapMs: 150000 }).official, false);
});

test('sessionOver: the flag that turned checkered stays checkered when the feed goes quiet after the race', () => {
	const flagAt = 5e6;
	// The feed stops sending once the session is over: no flag text any more, but the time it turned is kept.
	const done = S.sessionOver({ flag: '', checkeredAtMs: flagAt, lastCrossingMs: flagAt + 40000, timeLeftMs: 60000, nowMs: flagAt + 70000, expectedLapMs: 150000 });
	assert.deepStrictEqual([done.over, done.official, done.why], [true, true, 'checkered']);
	const lastLap = S.sessionOver({ flag: '', checkeredAtMs: flagAt, lastCrossingMs: flagAt - 60000, timeLeftMs: 60000, nowMs: flagAt + 30000, expectedLapMs: 150000 });
	assert.deepStrictEqual([lastLap.over, lastLap.lastLap], [false, true], 'still on the last lap');
});

test('checkeredDroppedAt: a page opened after the flag fell dates it by the leader\'s last crossing, within reason', () => {
	const seen = 5e6, lap = 150000;
	assert.strictEqual(S.checkeredDroppedAt(seen, seen - 60000, lap), seen - 60000);
	assert.strictEqual(S.checkeredDroppedAt(seen, null, lap), seen, 'no leader crossing known');
	assert.strictEqual(S.checkeredDroppedAt(seen, seen + 5000, lap), seen, 'a crossing after the sighting is not the flag');
	assert.strictEqual(S.checkeredDroppedAt(seen, seen - 3 * lap - 1, lap), seen, 'a leader gone quiet for over 3 laps did not bring the flag out');
	// Our car crossed 30 s ago, after the leader: opened now, the sheet knows it finished.
	const crossing = seen - 30000;
	const was = S.sessionState({ flag: 'Finish', checkeredAtMs: seen, lastCrossingMs: crossing, timeLeftMs: 60000, nowMs: seen, expectedLapMs: lap });
	assert.strictEqual(was.over, false, 'dated by the sighting, the lap clock keeps counting');
	const now = S.sessionState({ flag: 'Finish', checkeredAtMs: S.checkeredDroppedAt(seen, seen - 60000, lap), lastCrossingMs: crossing, timeLeftMs: 60000, nowMs: seen, expectedLapMs: lap });
	assert.deepStrictEqual([now.state, now.why], ['finished', 'checkered']);
	// A car that has not crossed since the leader still has its last lap to run.
	const behind = S.sessionState({ flag: 'Finish', checkeredAtMs: S.checkeredDroppedAt(seen, seen - 60000, lap), lastCrossingMs: seen - 90000, timeLeftMs: 60000, nowMs: seen, expectedLapMs: lap });
	assert.deepStrictEqual([behind.state, behind.lastLap], ['running', true]);
});

test('sessionOver: crossing at or after Race Monitor\'s clock end is the official finish', () => {
	// Race1: the laps add up to 33 s left, but Race Monitor's clock ended 83 s before our crossing.
	const r = S.sessionOver({ lastCrossingMs: 5e6, endMs: 5e6 - 83000, timeLeftMs: 33000, nowMs: 5e6 + 5000, expectedLapMs: 150000 });
	assert.deepStrictEqual([r.over, r.official, r.why], [true, true, 'checker']);
});

test('sessionOver: from the sheet\'s clock alone it is over but never official', () => {
	const r = S.sessionOver({ lastCrossingMs: 1e6, timeLeftMs: -78000, nowMs: 1e6 + 1000, expectedLapMs: 150000 });
	assert.deepStrictEqual([r.over, r.official, r.why], [true, false, 'checker']);
	const parked = S.sessionOver({ lastCrossingMs: 1e6, timeLeftMs: 33000, nowMs: 1e6 + 301000, expectedLapMs: 150000 });
	assert.deepStrictEqual([parked.over, parked.official, parked.why], [true, false, 'parked']);
});

test('sessionOver: time ran out but the last lap is still running: not over, the lap clock counts', () => {
	const r = S.sessionOver({ lastCrossingMs: 1e6, timeLeftMs: 33000, nowMs: 1e6 + 140000, expectedLapMs: 150000 });
	assert.strictEqual(r.over, false);
	assert.strictEqual(r.lastLap, true, 'on the last lap');
	assert.strictEqual(S.sessionOver({ lastCrossingMs: 1e6, timeLeftMs: 600000, nowMs: 1e6 + 140000, expectedLapMs: 150000 }).lastLap, false, 'clock still running');
	// The same silence mid-race is not over: a long stop.
	assert.strictEqual(S.sessionOver({ lastCrossingMs: 1e6, timeLeftMs: 3600000, nowMs: 1e6 + 900000, expectedLapMs: 150000 }).over, false);
	assert.strictEqual(S.sessionOver({ lastCrossingMs: null, timeLeftMs: 0, nowMs: 5 }).over, false, 'no laps: never over');
});

test('sessionOver: a 30-min red that stops the official clock never makes an official finish early', () => {
	// 4 h race of 150 s laps; lap 50 is a red flag lap of 30 min + 150 s. The official clock stops for the red,
	// so the real end is 30 min later than the lap sum says.
	const start = 1e9, raceMs = 4 * 3600000, lapMs = 150000, redMs = 1800000;
	const realEnd = start + raceMs + redMs;
	let elapsed = 0, firstSheet = null, firstOfficial = null, officialWithRm = null;
	for (let lap = 1; lap <= 200 && elapsed < raceMs + redMs + lapMs; lap++) {
		elapsed += lap === 50 ? lapMs + redMs : lapMs;
		const crossing = start + elapsed;
		for (let now = crossing + 1000; now < crossing + lapMs; now += 5000) {
			const sheet = S.sessionOver({ flag: '', lastCrossingMs: crossing, endMs: null, timeLeftMs: raceMs - elapsed, nowMs: now, expectedLapMs: lapMs });
			if (sheet.over && firstSheet === null) { firstSheet = crossing; }
			if (sheet.official && firstOfficial === null) { firstOfficial = crossing; }
			const rm = S.sessionOver({ flag: '', lastCrossingMs: crossing, endMs: realEnd, timeLeftMs: raceMs - elapsed, nowMs: now, expectedLapMs: lapMs });
			if (rm.official && officialWithRm === null) { officialWithRm = crossing; }
		}
	}
	assert.ok(firstSheet !== null && firstSheet < realEnd - 25 * 60000, 'the sheet\'s clock runs out about 30 min early');
	assert.strictEqual(firstOfficial, null, 'but that is never official: nothing is hidden');
	assert.ok(officialWithRm >= realEnd && officialWithRm < realEnd + lapMs, 'with Race Monitor\'s end: the first crossing after it');
});

// ── Session state (sessionState: running / finished / retired) ─────────

// Race2: 7 h race, green 8:00, car hit and parked after lap 119 at 5:44 in; the sheet opened at 6 PM.
const race2 = (over) => Object.assign({
	flag: '', checkeredAtMs: null, endMs: null,
	lastCrossingMs: 1e9 + 20645000, timeLeftMs: 4554000,
	scheduledEndMs: 1e9 + 7 * 3600000, nowMs: 1e9 + 10 * 3600000, expectedLapMs: 150000,
	redFlag: false, retired: null
}, over);

test('sessionState: Race2 opened hours after the scheduled end: finished, with nothing from Race Monitor', () => {
	const st = S.sessionState(race2());
	assert.deepStrictEqual([st.state, st.why, st.over, st.lastLap], ['finished', 'scheduled', true, false]);
	assert.strictEqual(S.sessionEnded(st), true);
});

test('sessionState: before the scheduled end a car that has gone quiet is still running (a long stop)', () => {
	const st = S.sessionState(race2({ nowMs: 1e9 + 6 * 3600000 }));
	assert.strictEqual(st.state, 'running');
	assert.strictEqual(S.sessionEnded(st), false);
});

test('sessionState: past the scheduled end, a car still crossing, a red flag or Race Monitor\'s clock still running keep it running', () => {
	const sched = 1e9 + 7 * 3600000;
	assert.strictEqual(S.sessionState(race2({ lastCrossingMs: sched + 60000, nowMs: sched + 120000 })).state, 'running', 'crossed a lap ago');
	assert.strictEqual(S.sessionState(race2({ redFlag: true })).state, 'running', 'red flag');
	assert.strictEqual(S.sessionState(race2({ endMs: 1e9 + 11 * 3600000 })).state, 'running', 'Race Monitor still counting');
	assert.strictEqual(S.sessionState(race2({ scheduledEndMs: null })).state, 'running', 'no green time on the sheet');
	assert.strictEqual(S.sessionState(race2({ expectedLapMs: null })).state, 'running', 'no expected lap');
	assert.strictEqual(S.sessionState(race2({ lastCrossingMs: null })).state, 'running', 'no laps');
});

test('sessionState: a red that stopped the official clock: running until the car has been quiet for the end window after the real end', () => {
	const start = 1e9, raceMs = 4 * 3600000, lapMs = 150000, redMs = 1800000;
	const realEnd = start + raceMs + redMs;
	let elapsed = 0, firstEnded = null, lastCrossing = null;
	for (let lap = 1; lap <= 200 && elapsed < raceMs + redMs; lap++) {
		elapsed += lap === 50 ? lapMs + redMs : lapMs;
		const crossing = start + elapsed;
		lastCrossing = crossing;
		for (let now = crossing + 1000; now < crossing + lapMs; now += 5000) {
			const st = S.sessionState({ lastCrossingMs: crossing, timeLeftMs: raceMs - elapsed, nowMs: now, expectedLapMs: lapMs, scheduledEndMs: start + raceMs });
			if (st.state !== 'running' && firstEnded === null) { firstEnded = now; }
		}
	}
	assert.strictEqual(firstEnded, null, 'never ended while the car laps past the scheduled end');
	assert.ok(lastCrossing >= realEnd);
	const after = (quietMs) => S.sessionState({ lastCrossingMs: lastCrossing, timeLeftMs: -redMs, nowMs: lastCrossing + quietMs, expectedLapMs: lapMs, scheduledEndMs: start + raceMs }).state;
	assert.strictEqual(after(2 * lapMs + 1000), 'running', '2 laps quiet after the checker is not yet the end');
	assert.strictEqual(after(15 * 60000 - 1000), 'running');
	assert.strictEqual(after(15 * 60000 + 1000), 'finished', 'quiet for 15 minutes after the checker');
});

// The review's cases (Preston: mid-race repairs must never end things). 4 h race, 2-min laps, no Race Monitor clock end.
const MIN = 60000;
const sched4h = Date.UTC(2026, 11, 6, 14, 0, 0) + 4 * 60 * MIN;
const late = (over) => S.sessionState(Object.assign({ flag: 'green', endMs: null, expectedLapMs: 2 * MIN, scheduledEndMs: sched4h, redFlag: false, retired: null }, over));

test('sessionState: a 20-min late green, a 5-min stop 10 min past the schedule: running (the sheet\'s clock has 12 min left)', () => {
	assert.strictEqual(late({ lastCrossingMs: sched4h + 8 * MIN, timeLeftMs: 12 * MIN, nowMs: sched4h + 13 * MIN }).state, 'running');
	// Even a stop long enough to pass the sheet's clock end stays running inside the 15-min window.
	assert.strictEqual(late({ lastCrossingMs: sched4h + 8 * MIN, timeLeftMs: 12 * MIN, nowMs: sched4h + 22 * MIN }).state, 'running');
});

test('sessionState: a red flag now past the schedule with no live flag feed (last row green): running', () => {
	assert.strictEqual(late({ flag: '', lastCrossingMs: sched4h - MIN, timeLeftMs: 30 * MIN, nowMs: sched4h + 10 * MIN }).state, 'running');
});

test('sessionState: an earlier red stopped the clock, a 6-min repair 15 min past the schedule: running, and still when the lap arrives', () => {
	assert.strictEqual(late({ lastCrossingMs: sched4h + 15 * MIN, timeLeftMs: 15 * MIN, nowMs: sched4h + 21 * MIN }).state, 'running');
	assert.strictEqual(late({ lastCrossingMs: sched4h + 22 * MIN, timeLeftMs: 13 * MIN, nowMs: sched4h + 22.5 * MIN }).state, 'running');
});

// Review round 2: an on-time green, a 30-min red that stopped the official clock (its lap time counts on the
// sheet's clock), then a 16-min repair 10 min past the schedule. The real end is the schedule + 30 min.
test('sessionState: a red that stopped the clock moves both ends later by its length: a repair after it stays running', () => {
	const repair = (over) => late(Object.assign({ lastCrossingMs: sched4h + 10 * MIN, timeLeftMs: -10 * MIN, minStopMs: 5 * MIN,
		redStoppedMs: S.redStoppedMs([{ scope: 'track', level: 'red', start_ms: 1e9, end_ms: 1e9 + 30 * MIN }]) }, over));
	assert.strictEqual(repair({ nowMs: sched4h + 26 * MIN }).state, 'running', '16-min repair 10 min past the schedule');
	assert.strictEqual(repair({ nowMs: sched4h + 29 * MIN }).state, 'running', '19 min quiet, past the quiet window but inside the 30 min the red added');
	assert.strictEqual(repair({ nowMs: sched4h + 30 * MIN + 1000, lastCrossingMs: sched4h + 30 * MIN - 1000, timeLeftMs: -30 * MIN }).state, 'running', 'the checker lap at the real end');
	assert.strictEqual(repair({ nowMs: sched4h + 46 * MIN, lastCrossingMs: sched4h + 30 * MIN, timeLeftMs: -30 * MIN }).state, 'finished', 'quiet 16 min after the real end');
	assert.strictEqual(repair({ nowMs: sched4h + 26 * MIN, redStoppedMs: 0 }).state, 'finished', 'without the red\'s time it would end mid-repair');
});

test('redStoppedMs: the closed track reds\' length; an open one, a car alert or a yellow adds nothing', () => {
	assert.strictEqual(S.redStoppedMs([
		{ scope: 'track', level: 'red', start_ms: 0, end_ms: 30 * MIN },
		{ scope: 'track', level: 'red', start_ms: 40 * MIN, end_ms: 45 * MIN },
		{ scope: 'track', level: 'red', start_ms: 50 * MIN, end_ms: null },
		{ scope: 'car', level: 'red', start_ms: 0, end_ms: MIN },
		{ scope: 'track', level: 'yellow', start_ms: 0, end_ms: MIN }
	]), 35 * MIN);
	assert.strictEqual(S.redStoppedMs(null), 0);
});

test('sessionState: no time left known: the schedule alone never ends it', () => {
	assert.strictEqual(late({ lastCrossingMs: sched4h - 10 * MIN, timeLeftMs: null, nowMs: sched4h + 3 * 60 * MIN }).state, 'running');
});

test('endQuietMs: longer than any stop: 2 laps, the minimum stop and a lap, and 15 minutes', () => {
	assert.strictEqual(S.endQuietMs(150000, null), 15 * MIN);
	assert.strictEqual(S.endQuietMs(10 * MIN, null), 20 * MIN);
	assert.strictEqual(S.endQuietMs(150000, 20 * MIN), 20 * MIN + 150000);
});

test('redOpen: a track red in the flags log with no end yet', () => {
	assert.strictEqual(S.redOpen([{ scope: 'track', level: 'red', start_ms: 1, end_ms: null }]), true);
	assert.strictEqual(S.redOpen([{ scope: 'track', level: 'red', start_ms: 1, end_ms: 5 }]), false);
	assert.strictEqual(S.redOpen([{ scope: 'car', level: 'red', start_ms: 1, end_ms: null }]), false, 'the car\'s own alert is not a red flag');
	assert.strictEqual(S.redOpen(null), false);
});

test('sessionState: Race Monitor\'s official finish is finished, with its reason', () => {
	const flagAt = 5e6;
	const st = S.sessionState({ flag: 'Finish', checkeredAtMs: flagAt, lastCrossingMs: flagAt + 90000, timeLeftMs: 0, nowMs: flagAt + 91000, expectedLapMs: 150000 });
	assert.deepStrictEqual([st.state, st.why, st.official], ['finished', 'checkered', true]);
	// The leader took the flag, we are on our last lap: running, the lap clock counts.
	const last = S.sessionState({ flag: 'Finish', checkeredAtMs: flagAt, lastCrossingMs: flagAt - 60000, timeLeftMs: 20000, nowMs: flagAt + 30000, expectedLapMs: 150000 });
	assert.deepStrictEqual([last.state, last.lastLap], ['running', true]);
});

test('sessionState: the sheet\'s own clock running out is not an end (the lap clock alone says so)', () => {
	const st = S.sessionState({ lastCrossingMs: 1e6, timeLeftMs: 33000, nowMs: 1e6 + 301000, expectedLapMs: 150000 });
	assert.deepStrictEqual([st.state, st.over, st.official, st.why], ['running', true, false, 'parked']);
	assert.strictEqual(S.sessionEnded(st), false);
});

test('sessionState: the crew\'s retired mark wins, mid-race or with no laps; taken back, the sheet runs again', () => {
	const mid = race2({ nowMs: 1e9 + 20645000 + 60000 });
	assert.strictEqual(S.sessionState(mid).state, 'running');
	const st = S.sessionState(Object.assign({}, mid, { retired: { lap: 119, atMs: 1e9 + 21000000 } }));
	assert.deepStrictEqual([st.state, st.why, st.retiredLap, st.retiredAtMs, st.over], ['retired', 'retired', 119, 1e9 + 21000000, true]);
	assert.strictEqual(S.sessionState({ lastCrossingMs: null, retired: { lap: 0, atMs: null } }).state, 'retired');
	assert.strictEqual(S.sessionState(Object.assign({}, mid, { retired: null })).state, 'running');
	assert.strictEqual(S.sessionState(Object.assign({}, mid, { retired: { lap: null } })).state, 'running', 'no lap: not a mark');
});

test('raceOverChanged: a session state ending or coming back redraws once, running never does', () => {
	const running = S.sessionState(race2({ nowMs: 1e9 + 6 * 3600000 }));
	const ended = S.sessionState(race2());
	assert.strictEqual(S.raceOverChanged(running, false), false);
	assert.strictEqual(S.raceOverChanged(ended, false), true);
	assert.strictEqual(S.raceOverChanged(ended, true), false);
	assert.strictEqual(S.raceOverChanged(running, true), true);
});

test('sessionView: a running sheet is the forecast exactly as it was; an ended one keeps its real rows untouched and drops the forecast', () => {
	const spec = Array.from({ length: 12 }, (_, i) => ['G', '1:36', null, i === 7 ? { is_pit: 1, full_tank: 1 } : undefined]);
	const result = S.forecast(imsPlan, laps(spec));
	const snapshot = JSON.stringify(result);
	assert.ok(result.rows.some((r) => r.predicted), 'the fixture has forecast rows');
	const running = S.sessionView(result, { state: 'running', over: false, official: false });
	assert.strictEqual(running, result, 'the same object');
	assert.strictEqual(JSON.stringify(running), snapshot, 'nothing changed in it');
	const ended = S.sessionView(result, { state: 'finished' });
	assert.strictEqual(ended.rows.length, 12);
	assert.ok(ended.rows.every((r, i) => r === result.rows[i]), 'the real rows are the same objects');
	assert.strictEqual(ended.summary, result.summary);
	assert.strictEqual(JSON.stringify(result), snapshot, 'the forecast itself is left alone');
	assert.strictEqual(S.sessionView(result, { state: 'retired' }).rows.length, 12);
});

test('finalLap: the last lap run, or the retired lap with its own run time', () => {
	const rows = S.forecast(imsPlan, laps(Array.from({ length: 10 }, () => ['G', '1:40']))).rows;
	const fin = S.finalLap(rows, { state: 'finished' });
	assert.deepStrictEqual([fin.lap, fin.elapsedMs], [10, 1000000]);
	const ret = S.finalLap(rows, { state: 'retired', retiredLap: 6 });
	assert.deepStrictEqual([ret.lap, ret.elapsedMs], [6, 600000]);
	assert.strictEqual(S.finalLap(rows, { state: 'retired', retiredLap: 40 }).lap, 10, 'a lap not run yet: the last lap run');
	assert.strictEqual(S.finalLap([], { state: 'finished' }), null);
});

test('one rule for a green racing lap: green flag, not race lap 1, not pace, not a pit lap or the lap after one, not excluded, timed', () => {
	const ok = { flag: 'G', lapMs: 150000 };
	assert.strictEqual(S.greenLap(ok), true);
	assert.strictEqual(S.greenLap({ lapMs: 150000 }), true, 'no flag typed reads as green');
	['Y', 'GY', 'YG', 'R', 'P', 'B'].forEach((f) => assert.strictEqual(S.greenLap(Object.assign({}, ok, { flag: f })), false, f));
	assert.strictEqual(S.greenLap(Object.assign({}, ok, { pit: true })), false, 'in-lap');
	assert.strictEqual(S.greenLap(Object.assign({}, ok, { afterPit: true })), false, 'out-lap');
	assert.strictEqual(S.greenLap(Object.assign({}, ok, { pace: true })), false, 'pace row');
	assert.strictEqual(S.greenLap(Object.assign({}, ok, { excluded: true })), false, 'excluded');
	assert.strictEqual(S.greenLap({ flag: 'G', lapMs: null }), false, 'untimed');
	assert.strictEqual(S.greenLap(Object.assign({}, ok, { lap: 1 })), false, 'race lap 1, the start');
	assert.strictEqual(S.greenLap(Object.assign({}, ok, { lap: 2 })), true);
	assert.ok(/green/i.test(S.GREEN_LAPS_RULE) && /pit/i.test(S.GREEN_LAPS_RULE) && /lap 1/.test(S.GREEN_LAPS_RULE), 'the footnote text names the rule');
});

test('flagBand and greenLap read flags from one table', () => {
	const flags = ['G', 'Y', 'GY', 'YG', 'R', 'P', 'B', '', null];
	assert.deepStrictEqual(flags.map((f) => S.flagKind(f)), ['green', 'yellow', 'yellow-part', 'yellow-part', 'red', 'pace', 'black', 'green', 'green']);
	assert.deepStrictEqual(flags.map((f) => S.flagBand(f)), [null, 'yellow', 'yellow-part', 'yellow-part', 'red', null, null, null, null]);
	assert.strictEqual(S.flagKind('X'), 'other');
	assert.strictEqual(S.flagBand('X'), null);
});


// Row 1 (no green lap yet): the pace the pace-dependent cells assume.
const priorAvg = { avg_green_ms: S.parseMs('1:36.0'), best_ms: S.parseMs('1:34.8'), plan: 'Race 1', event: 'IMS' };
const startLaps = () => laps([['G', '3:10.0'], ['G', '1:36.2'], ['G', '1:35.8']]);

test('startPace: this car\'s last average green at the track first, else the plan target when it is 0-5% over that sheet\'s best, else none', () => {
	assert.deepStrictEqual(S.startPace(Object.assign({}, imsPlan, { prior_pace: priorAvg })), { ms: S.parseMs('1:36.0'), from: 'prior', note: 'avg green at Race 1 (IMS)' });
	const bestOnly = { avg_green_ms: null, best_ms: S.parseMs('1:34.0'), plan: 'Race 1', event: 'IMS' };
	assert.deepStrictEqual(S.startPace(Object.assign({}, imsPlan, { prior_pace: bestOnly })), { ms: 95500, from: 'target', note: 'the plan target (1:35.500)' });
	assert.strictEqual(S.startPace(Object.assign({}, imsPlan, { target_lap_ms: 85000, prior_pace: bestOnly })), null, 'a target 10% off the best is a leftover');
	assert.strictEqual(S.startPace(Object.assign({}, imsPlan, { target_lap_ms: 110000, prior_pace: bestOnly })), null, 'nor 17% slow');
	assert.strictEqual(S.startPace(Object.assign({}, imsPlan, { target_lap_ms: 93500, prior_pace: bestOnly })), null, 'nor faster than the best lap: no average is');
	assert.strictEqual(S.startPace(Object.assign({}, imsPlan, { target_lap_ms: 94000 * 1.05, prior_pace: bestOnly })).from, 'target', '5% over is the edge');
	assert.strictEqual(S.startPace(imsPlan), null, 'no earlier sheet at the track: nothing to check the target against');
	assert.strictEqual(S.startPace(Object.assign({}, imsPlan, { target_lap_ms: null, prior_pace: bestOnly })), null);
});

test('row 1 assumes the start pace, says where it came from, and later rows use their own green laps', () => {
	const r = S.compute(Object.assign({}, imsPlan, { prior_pace: priorAvg }), startLaps());
	const [one, two] = r.rows;
	assert.strictEqual(one.paceFrom, 'prior');
	assert.strictEqual(one.avgGreenMs, null, 'avg green itself stays blank: no green lap yet');
	near(one.timeToReserveMs, one.lapsToReserve * 96000, 1e-6, 'time to reserve at the prior pace');
	near(one.lapsLeftGreen, one.timeLeftMs / 96000, 1e-9, 'max laps at the prior pace');
	assert.ok(one.stopsLeft !== null && one.tanksLeft !== null);
	assert.strictEqual(two.paceFrom, null, 'lap 2 is green: its own average');
	near(two.lapsLeftGreen, two.timeLeftMs / S.parseMs('1:36.2'), 1e-9, 'max laps');
	assert.strictEqual(r.summary.paceMs, (S.parseMs('1:36.2') + S.parseMs('1:35.8')) / 2);
});

test('row 1 with no believable pace leaves the pace-dependent cells blank instead of using a leftover target', () => {
	const plan = Object.assign({}, imsPlan, { target_lap_ms: 85000 });
	const r = S.compute(plan, startLaps().slice(0, 1));
	const one = r.rows[0];
	assert.strictEqual(one.paceFrom, null);
	assert.strictEqual(one.timeToReserveMs, null);
	assert.strictEqual(one.lapsLeftGreen, null);
	assert.strictEqual(one.fuelToEnd, null);
	assert.strictEqual(one.tanksLeft, null);
	assert.strictEqual(one.stopsLeft, null);
	assert.ok(one.lapsToReserve > 0, 'fuel figures are not pace: still shown');
	assert.ok(one.lapsLeftAvg > 0, 'laps to go runs on the average lap so far, not an assumed pace');
	assert.deepStrictEqual([r.summary.paceMs, r.summary.paceFrom, r.summary.paceEstimated], [85000, 'plan', true], 'stop planning falls back to the unchecked target, as an estimate; the rows do not');
});

test('before the race the plan target is still the plan\'s pace', () => {
	const r = S.compute(Object.assign({}, imsPlan, { target_lap_ms: 85000 }), []);
	assert.strictEqual(r.summary.paceMs, 85000);
	near(r.summary.lapsLeftGreen, 7200000 / 85000, 1e-9, 'max laps');
});

// Stop planning before the first green lap: the start pace, else the plan target as a last resort (estimated), else "no pace yet".
const sixHour = Object.assign({}, imsPlan, { race_length_ms: 6 * 3600000 });
const openingLaps = (flags) => flags.map((f, i) => ({ id: 'o' + i, seq: i + 1, flag: f, lap_ms: i === 0 ? 190000 : 120000, driver_person_id: 'lance', is_pit: 0 }));

test('no green lap, no earlier sheet, a plan target: the stops are planned on the target, marked estimated; the row cells stay blank', () => {
	['G', 'GYYY'].forEach((fl) => {
		const r = S.compute(sixHour, openingLaps(fl.split('')));
		const s = r.summary;
		assert.deepStrictEqual([s.paceMs, s.paceFrom, s.paceEstimated], [95500, 'plan', true], fl);
		const lap = fl.length;
		assert.strictEqual(s.finishLap, lap + s.lapsToFinish, fl);
		near(s.lapsToFinish, Math.ceil((s.timeLeftMs - s.windows.length * S.normalisePlan(sixHour).stopCostMs) / 95500 - 1e-9), 1, fl + ' laps to the flag at the target, net of the stops');
		assert.ok(s.windows.length >= 2, fl + ': stop windows');
		const pi = S.pitIn(s);
		assert.strictEqual(pi.kind, 'in', fl);
		assert.strictEqual(pi.estimated, true, fl);
		assert.ok(s.stopsLeft >= 2, fl + ': stops left');
		const last = r.rows[r.rows.length - 1];
		assert.deepStrictEqual([last.lapsLeftGreen, last.stopsLeft, last.paceFrom], [null, null, null], fl + ': the unchecked target never fills a row');
	});
});

test('no green lap, no earlier sheet, no target: no pace yet, never NO STOP', () => {
	const r = S.compute(Object.assign({}, sixHour, { target_lap_ms: null }), openingLaps(['G', 'Y']));
	const s = r.summary;
	assert.deepStrictEqual([s.paceMs, s.finishLap, s.lapsToFinish, s.windows.length, s.stopsLeft, s.noPace], [null, null, null, 0, null, true]);
	assert.deepStrictEqual([S.pitIn(s).kind, S.pitIn(s).pitByLap], ['nopace', s.pitByLap]);
	assert.strictEqual(s.pitByLap, 2 + Math.floor((79.5 - 2 * 1.95 - 2) / 1.95), 'pit by lap is fuel only: shown with no pace');
	const live = S.liveFuel(Object.assign({}, sixHour, { target_lap_ms: null }), r, { utc: '2026-12-05 20:00:00', used_l: 1, refuels: 0, trusted: 1, lap_refuels: 0 }, Date.parse('2026-12-05T20:00:10Z'));
	assert.deepStrictEqual([live.windows.length, live.stopsLeft], [0, null], 'live fuel has no pace either');
});

test('no green lap, an earlier sheet: the stops are planned on its average green, estimated', () => {
	const plan = Object.assign({}, sixHour, { prior_pace: { avg_green_ms: 120000, best_ms: 118000, plan: 'Race 1', event: null } });
	const s = S.compute(plan, openingLaps(['G'])).summary;
	assert.deepStrictEqual([s.paceMs, s.paceFrom, s.paceEstimated], [120000, 'prior', true]);
	assert.ok(s.windows.length >= 1 && S.pitIn(s).kind === 'in');
	const green = S.compute(plan, openingLaps(['G', 'G'])).summary;
	assert.deepStrictEqual([green.paceMs, green.paceFrom, green.paceEstimated, S.pitIn(green).estimated], [120000, 'green', false, false], 'a green lap: measured');
});

test('stint averages and the stop time\'s green median use the one green-lap rule: race lap 1 is not green', () => {
	const r = S.compute(sixHour, laps([['G', '3:10'], ['G', '1:36'], ['G', '1:37'], ['G', '1:38']]));
	assert.strictEqual(r.summary.avgGreenMs, 97000);
	assert.strictEqual(r.summary.runs[0].avgGreenMs, 97000, 'the stint agrees with Avg green');
	const st = S.stopTime({ rows: r.rows, windows: [{ stop: 1, earliest: 30, latest: 34 }], lap: 4, fuelLeft: 60, reserve: 2, burnRate: 2, paceMs: 99000,
		timeLeftMs: 1e7, nowMs: 1e6, lastCrossingMs: 1e6, liveFlag: null, cautionRateKnown: true });
	assert.strictEqual(st.lapMs, 97000, 'median of the 3 green racing laps (with the start lap it would be 97.5 s)');
});

test('pressure readings: any hot, bled, average or weather value counts; empty does not', () => {
	const P = ['FL', 'FR', 'RL', 'RR'];
	assert.strictEqual(S.hasPressureReading(null, P), false);
	assert.strictEqual(S.hasPressureReading({ hot: { FL: {} }, bled: {}, weather: {} }, P), false);
	assert.strictEqual(S.hasPressureReading({ hot: { FL: { in_c: 90 } } }, P), false, 'tire temps from the run panel alone are not a pressure reading');
	assert.strictEqual(S.hasPressureReading({ hot: { RR: { kpa: 240 } } }, P), true);
	assert.strictEqual(S.hasPressureReading({ hot: { FR: { avg_c: 80 } } }, P), true);
	assert.strictEqual(S.hasPressureReading({ bled: { RL: 230 } }, P), true);
	assert.strictEqual(S.hasPressureReading({ weather: { track_c: 40 } }, P), true);
	assert.strictEqual(S.hasPressureReading({ hot: { FL: { kpa: 0 } } }, P), true, 'zero is a reading');
});

test('Log pressures: lists stops with readings, offers the latest stop without one', () => {
	const runs = [{ afterLapId: null, endLapId: 'a' }, { afterLapId: 'a', endLapId: 'b' }, { afterLapId: 'b', endLapId: 'c' }, { afterLapId: 'c', endLapId: null }];
	const done = { first: true, b: true };
	const has = (r) => !!done[r.afterLapId || 'first'];
	let r = S.pressureLogChoices(runs, has, {});
	assert.deepStrictEqual(r.saved.map((x) => x.afterLapId), [null, 'b']);
	assert.deepStrictEqual(r.forms, []);
	assert.deepStrictEqual(r.choices.map((x) => x.afterLapId), ['a', 'c']);
	assert.strictEqual(r.defaultKey, 'a', 'the latest stop without a measurement (not the run still out)');
	r = S.pressureLogChoices(runs, has, { c: true });
	assert.deepStrictEqual(r.forms.map((x) => x.afterLapId), ['c']);
	assert.deepStrictEqual(r.choices.map((x) => x.afterLapId), ['a'], 'a run with its form open is not offered again');
	r = S.pressureLogChoices(runs, has, { a: true, c: true, b: true });
	assert.deepStrictEqual(r.forms.map((x) => x.afterLapId), ['a', 'b', 'c'], 'saved ones open for editing are forms too');
	assert.deepStrictEqual(r.choices, []);
	assert.strictEqual(r.defaultKey, null);
	r = S.pressureLogChoices([{ afterLapId: null, endLapId: null }], () => false, {});
	assert.strictEqual(r.defaultKey, 'first', 'only the run still out: now');
	assert.strictEqual(S.pressureLogChoices([{ afterLapId: null, endLapId: 'a' }, { afterLapId: 'a', endLapId: null }], () => false, {}).defaultKey, 'first', 'a stop is preferred to now');
	assert.strictEqual(S.pressureLogChoices(runs, () => true, {}).defaultKey, null, 'everything logged: nothing to offer');
});

test('fueling mode decides the lap table columns: jug counts with jugs, seconds with the rig, the rest in both', () => {
	const all = ['lap', 'jugsToFull', 'secsToFull', 'avgGreen', 'jugsToEnd', 'notes'];
	assert.deepStrictEqual(S.inFueling(all, 'jugs'), ['lap', 'jugsToFull', 'avgGreen', 'jugsToEnd', 'notes']);
	assert.deepStrictEqual(S.inFueling(all, 'rig'), ['lap', 'secsToFull', 'avgGreen', 'notes']);
	assert.deepStrictEqual(S.inFueling(all, undefined), S.inFueling(all, 'rig'), 'no mode is the rig, as the plan payload says');
	assert.deepStrictEqual(Object.keys(S.FUEL_ONLY).sort(), ['jugsToEnd', 'jugsToFull', 'secsToFull']);
});

test('the summary has the rig figures: seconds to a full tank, and the latest stop\'s plugged time and length', () => {
	const plan = Object.assign({}, imsPlan, { full_fill_seconds: 40, tank_capacity_l: 80 });
	const r = S.compute(plan, laps([['G', '1:36'], ['G', '2:10', null, { is_pit: 1, seconds_plugged: 32, stop_ms: 55000 }], ['G', '1:37']]));
	assert.ok(r.summary.secsToFull > 0 && r.summary.secsToFull <= 40);
	assert.strictEqual(r.summary.lastStop.pluggedS, 32);
	assert.strictEqual(r.summary.lastStop.stopMs, 55000);
	assert.strictEqual(S.compute(plan, laps([['G', '1:36']])).summary.lastStop, null, 'no stop yet');
	assert.strictEqual(S.compute(Object.assign({}, plan, { full_fill_seconds: null }), laps([['G', '1:36']])).summary.secsToFull, null, 'no fill time: no figure');
});

// ── The latest lap to stop: one number for BOX NOW and the stop window ─────────

test('the next stop window closes on the lap BOX NOW comes after, for any fuel left (sheet, live and forecast)', () => {
	const run = openingLaps(['G', 'G', 'G']);
	let seen = 0, due = 0;
	for (let f = 0; f <= 80; f += 0.25) {
		const plan = Object.assign({}, sixHour, { start_fuel_l: f });
		const r = S.compute(plan, run);
		const s = r.summary;
		if (!s.windows.length) { continue; }
		seen++;
		const at = 'start fuel ' + f + ', ' + s.lapsToReserve.toFixed(3) + ' laps to reserve';
		assert.strictEqual(s.windows[0].latest, s.pitByLap, at + ': the window\'s latest is pit-by');
		assert.strictEqual(S.pitIn(s).kind === 'now', s.windows[0].latest <= s.lap, at + ': BOX NOW once the latest lap is run');
		if (s.windows[0].latest <= s.lap) {
			due++;
			const next = S.forecast(plan, run).rows.find((x) => x.predicted && x.is_pit);
			assert.ok(next && next.seq === run.length + 1, at + ': a stop already due is forecast on the next lap');
		}
		const live = S.liveFuel(plan, r, { utc: '2026-12-05 20:00:00', used_l: 0.5, refuels: 0, trusted: 1, lap_refuels: 0 }, Date.parse('2026-12-05T20:00:10Z'));
		if (live && live.windows.length) { assert.strictEqual(live.windows[0].latest, live.pitByLap, at + ': live'); }
	}
	assert.ok(seen > 100 && due > 0, 'the sweep reaches both a stop to come and one already due (' + seen + ', ' + due + ')');
});

test('laps to reserve a hair under a whole number (float error) still reaches that lap', () => {
	// 3 laps of 0.1 L above the reserve: (0.3 + 0.2 - 0.2) / 0.1 is 2.9999999999999996 in floating point.
	const p = S.normalisePlan(Object.assign({}, sixHour, { reserve_l: 0.2, tank_capacity_l: 1 }));
	assert.strictEqual(S.stopWindows(p, 10, 0.1 + 0.2 + 0.2, 0.1, 40, 0)[0].latest, 13);
	assert.strictEqual(S.lastFuelLap(10, (0.1 + 0.2 + 0.2 - 0.2) / 0.1), 13);
});

// ── Money rules: fuel, stops and the flag-change lap (hand-worked) ───────────
// One plan the numbers below are worked on: a 50 L tank with 4 L reserve (46 L usable), 2.0 L per green lap, 100 s laps.
const moneyPlan = (over) => Object.assign({
	race_length_ms: 3600000, tank_capacity_l: 50, reserve_l: 4, start_fuel_l: 50, fuel_per_lap_l: 2.0,
	fuel_per_lap_caution_l: 1.0, target_lap_ms: 100000, required_stops: 0
}, over || {});
const greenLap = (ms, extra) => Object.assign({ flag: 'G', lap_ms: ms, seq: 1, driver_person_id: 'a', is_pit: 0 }, extra);
// Race lap 1 is the start and sets no pace, so a test that needs a pace runs lap 1 first (100 s, 2 L) and the lap under test as lap 2.
const afterStart = (ms) => [greenLap(100000, { seq: 1 }), greenLap(ms, { seq: 2 })];

test('laps to the flag round a part lap up', () => {
	// 3,700,000 - 100,000 - 104,000 = 3,496,000 ms left at a 104 s lap is 33.6 laps: 34 more laps, not 33.
	const r = S.compute(moneyPlan({ race_length_ms: 3700000 }), afterStart(104000));
	assert.strictEqual(r.summary.lapsToFinish, 34);
	assert.strictEqual(r.summary.finishLap, 36);
	// A whole number of laps stays whole: 3,500,000 ms at 100 s is exactly 35.
	assert.strictEqual(S.compute(moneyPlan({ race_length_ms: 3700000 }), afterStart(100000)).summary.lapsToFinish, 35);
});

test('fuel below the reserve is not usable: it takes one more tank', () => {
	// 50 L tank, 4 L reserve, 2 L a lap: 23 laps a tank. At the reserve itself nothing is usable, so 23 laps to go is one stop, 24 is two.
	const p = S.normalisePlan(moneyPlan());
	const stops = (fuel, finish) => S.stopWindows(p, 0, fuel, 2.0, finish, 0).length;
	assert.strictEqual(stops(4, 23), 1);
	assert.strictEqual(stops(4, 24), 2);
	// 3 L is below the reserve: the 1 L short counts against the fuel, half a lap.
	assert.strictEqual(stops(3, 22.4), 1);
	assert.strictEqual(stops(3, 22.6), 2);
	// Fuel that reaches the flag on its own makes no stop.
	assert.strictEqual(stops(30, 10), 0);
});

test('a stop window that rounds inside one lap opens no later than it closes', () => {
	// 45 L tank: 41 L usable, 20.5 laps a tank. 25.8 L aboard is 10.9 laps to reserve, so the stop can wait to lap 10;
	// to reach lap 31 on one more tank it must be by lap 10.5, which rounds up to 11. The window is [10, 10], not [11, 10].
	const p = S.normalisePlan(moneyPlan({ tank_capacity_l: 45 }));
	assert.deepStrictEqual(S.stopWindows(p, 0, 25.8, 2.0, 31, 0), [{ stop: 1, no: 1, earliest: 10, latest: 10 }]);
});

test('planned stops: 1.2 extra tanks is 2 stops, and a series\' required stops win when higher', () => {
	// 5,060,000 ms at 100 s is 50.6 laps = 101.2 L; the first 46 L are the starting tank, 55.2 L is 1.2 tanks more.
	const long = moneyPlan({ race_length_ms: 5060000 });
	const a = S.planSummary(long);
	near(a.extraTanks, 1.2, 1e-9, 'extra tanks');
	assert.strictEqual(a.fuelStops, 2);
	assert.strictEqual(a.plannedStops, 2);
	assert.strictEqual(S.planSummary(Object.assign({}, long, { required_stops: 3 })).plannedStops, 3, 'a required 3 beats the fuel\'s 2');
	assert.strictEqual(S.planSummary(Object.assign({}, long, { required_stops: 1 })).plannedStops, 2, 'a required 1 does not lower the fuel\'s 2');
});

test('stops left round up: 1.2 tanks to go is 2 stops', () => {
	// After lap 1 and one 100 s green lap, from 52 L: 48 L, 22 laps to reserve, 50 laps to the flag, so 28 laps uncovered of 23 a tank.
	const r = S.compute(moneyPlan({ race_length_ms: 5160000, start_fuel_l: 52 }), afterStart(100000));
	near(r.rows[1].tanksLeft, 28 / 23, 1e-9, 'tanks left');
	assert.strictEqual(r.rows[1].stopsLeft, 2);
	assert.strictEqual(r.summary.stopsLeft, 2);
});

test('the forecast\'s pit laps carry the stop\'s time loss', () => {
	// A stop costs 20 s in the lane plus the 30 s minimum: every predicted pit lap is 50 s longer than a green one.
	const plan = moneyPlan({ race_length_ms: 5060000, pit_lane_ms: 20000, min_stop_ms: 30000 });
	const f = S.forecast(plan, [greenLap(100000, { seq: 1 }), greenLap(100000, { seq: 2 })]);
	const predicted = f.rows.filter((r) => r.predicted);
	const pits = predicted.filter((r) => r.isPit);
	assert.ok(pits.length >= 1, 'the forecast makes at least one stop');
	pits.forEach((r) => assert.strictEqual(Number(r.lap_ms), 150000));
	predicted.filter((r) => !r.isPit).forEach((r) => assert.strictEqual(Number(r.lap_ms), 100000));
});

test('a GY or YG lap burns halfway between racing and caution', () => {
	const p = S.normalisePlan(moneyPlan({ fuel_per_lap_caution_l: 1.0, fuel_per_lap_save_l: 1.6 }));
	['GY', 'YG'].forEach((flag) => assert.strictEqual(S.ratesFor({ flag }, p).burn, 1.5, flag + ' is (2.0 + 1.0) / 2'));
	assert.strictEqual(S.ratesFor({ flag: 'GY', fuel_save: 1 }, p).burn, 1.3, 'in fuel save the racing rate is the save rate: (1.6 + 1.0) / 2');
	assert.strictEqual(S.ratesFor({ flag: 'Y' }, p).burn, 1.0);
	assert.strictEqual(S.ratesFor({ flag: 'G' }, p).burn, 2.0);
});

test('stop time: a Y, GY, YG or R last row is a caution when there is no live flag; G, P and B are not', () => {
	['Y', 'GY', 'YG', 'R'].forEach((f) => {
		assert.strictEqual(S.stopTime(stopIn({ rows: [lapRow('G', 100000), lapRow(f, 150000)] })).caution, true, f);
	});
	['G', 'P', 'B'].forEach((f) => {
		assert.strictEqual(S.stopTime(stopIn({ rows: [lapRow('G', 100000), lapRow(f, 100000)] })).caution, false, f);
	});
});

test('can finish on the next fill when the room in the tank exactly covers the need', () => {
	// 2,400,000 ms race, lap 1 and one 100 s lap: 22 laps left, (22 + 1) x 2 L = 46 L, plus 4 L reserve, less 48 L aboard is 2 L; the room is 2 L.
	const exact = S.compute(moneyPlan({ race_length_ms: 2400000, start_fuel_l: 52 }), afterStart(100000)).summary;
	assert.strictEqual(exact.fuelToAddToFinish, 2);
	assert.strictEqual(exact.canFinishOnNextFill, true);
	// One more lap's worth of race: 2 L more is needed than fits.
	assert.strictEqual(S.compute(moneyPlan({ race_length_ms: 2500000, start_fuel_l: 52 }), afterStart(100000)).summary.canFinishOnNextFill, false);
});

test('parked: the race is over only after two laps without a crossing past the end', () => {
	const base = { flag: '', checkeredAtMs: null, lastCrossingMs: 1000000, timeLeftMs: 100000, expectedLapMs: 200000 };
	// The clock ran out at 1,100,000. 1.5 laps after the last crossing the car may still be coming round.
	const wait = S.sessionOver(Object.assign({}, base, { nowMs: 1300000 }));
	assert.deepStrictEqual([wait.over, wait.lastLap], [false, true]);
	const parked = S.sessionOver(Object.assign({}, base, { nowMs: 1500000 }));
	assert.deepStrictEqual([parked.over, parked.why], [true, 'parked']);
});

// The summary the sheet keeps for the debrief (tests/fixtures/debrief-summary.json; run.php shows it on the debrief).
test('the summary a sheet sends for the debrief: per driver, in the order they drove, worked out as the Stats table', () => {
	const fx = require('./fixtures/debrief-summary.json');
	const rows = fx.laps.map((l) => ({ id: 'lap-' + l.seq, seq: l.seq, flag: l.flag, lap_ms: l.lap_ms, driver_person_id: l.driver, is_pit: 0, excluded: l.excluded || 0 }));
	assert.deepStrictEqual(S.sheetSummary(fx.plan, rows), fx.summary);
});

console.log(`${passed} strategy engine tests passed` + (process.exitCode ? ' (some failed, see above)' : ''));
