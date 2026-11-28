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

test('a fuel reading on a non-pit lap resets the estimate', () => {
	const r = S.compute(imsPlan, laps([['P', '0', 'lance', { fuel_in_car_l: 80.26 }], ['G', '1:35']]));
	near(r.rows[0].fuelLeft, 80.26 - 1.6, 1e-9, 'start-of-lap reading');
	near(r.rows[1].fuelLeft, 80.26 - 1.6 - 1.95, 1e-9, 'continues from the reading');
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

test('average green lap skips pit laps and out laps', () => {
	const r = S.compute(imsPlan, laps([
		['G', '1:35'], ['G', '1:37'],
		['G', '3:12', 'harry', { is_pit: 1 }],   // in lap
		['G', '2:15', 'harry'],                  // out lap
		['G', '1:36', 'harry'],
	]));
	near(r.summary.avgGreenMs, (95000 + 97000 + 96000) / 3, 1e-6, 'avg green');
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
	// 45 laps x 1.95 = 87.75 L to finish, plus 2 L reserve, minus the 21 L
	// aboard = 68.75 L to add. The tank only has room for 58.5 L right now.
	near(s.fuelToAddToFinish, 45 * 1.95 + 2 - 21, 1e-6, 'litres to add at the stop');
	assert.strictEqual(s.canFinishOnNextFill, false, 'stopping now is too early to finish on one fill');
	// Room grows 1.95 L a lap: (68.75 - 58.5) / 1.95 = 5.3 → window opens lap 36.
	assert.strictEqual(s.windowOpensLap, 36, 'pit window opens');

	const later = S.compute(imsPlan, laps(spec.concat(Array(6).fill(['G', '1:36']))));
	assert.strictEqual(later.summary.canFinishOnNextFill, true, 'by lap 36 one fill reaches the flag');
	near(later.summary.fuelToAddToFinish, 68.75, 1e-6, 'need stays constant at a steady pace');
});

test('deleted laps are ignored and rows follow seq, not array order', () => {
	const rows = laps([['G', '1:35'], ['G', '1:36'], ['G', '1:37']]);
	rows[1].deleted_at = '2026-12-05 12:00:00';
	rows.reverse();
	const r = S.compute(imsPlan, rows);
	assert.deepStrictEqual(r.rows.map(x => x.lap_ms), [95000, 97000]);
});

console.log(`${passed} strategy engine tests passed` + (process.exitCode ? ' (some failed, see above)' : ''));
