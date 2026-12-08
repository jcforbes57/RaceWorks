// Tests for public/js/plan-inputs-core.js: the inputs listed for each Plan numbers figure are the plan fields that
// change it. Run: node tests/plan-inputs.test.js
const assert = require('assert');
const S = require('../public/js/strategy-engine.js');
const PI = require('../public/js/plan-inputs-core.js');
const fixture = require('./fixtures/stops-race2.json');

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

// Each figure's value in planSummary, and a plan where every input has a value to change.
const READ = {
	lapsPerTank: (s) => s.lapsPerTank, timePerTank: (s) => s.timePerTankMs, totalLaps: (s) => s.totalLaps, totalFuel: (s) => s.totalFuel,
	distance: (s) => s.totalKm, refuelRate: (s) => s.refuelRate, fuelStops: (s) => s.fuelStops, plannedStops: (s) => s.plannedStops,
	fullFill: (s) => s.fullFillMs,
};
const base = Object.assign({}, fixture.plan, {
	race_length_ms: 8 * 3600000, target_lap_ms: 150000, fuel_per_lap_l: 3, tank_capacity_l: 80, reserve_l: 4, track_length_km: 5.5,
	full_fill_seconds: 40, start_fuel_l: 70, required_stops: 3, mode: 'race',
});
const FIELDS = ['tank_capacity_l', 'reserve_l', 'fuel_per_lap_l', 'race_length_ms', 'target_lap_ms', 'track_length_km', 'full_fill_seconds', 'start_fuel_l', 'required_stops'];

function changes(figure, field) {
	const was = READ[figure](S.planSummary(base));
	const bigger = Object.assign({}, base, { [field]: Number(base[field]) * 2 });
	const smaller = Object.assign({}, base, { [field]: Number(base[field]) / 3 });
	return READ[figure](S.planSummary(bigger)) !== was || READ[figure](S.planSummary(smaller)) !== was;
}

Object.keys(READ).forEach((figure) => {
	test(figure + ': every field that changes it is listed, and every listed field exists', () => {
		const listed = PI.inputsFor(figure).map((i) => i.field);
		FIELDS.filter((f) => changes(figure, f)).forEach((f) => assert.ok(listed.includes(f), f + ' changes ' + figure + ' but is not listed'));
		listed.forEach((f) => assert.ok(FIELDS.includes(f), f + ' is not a plan field the engine reads'));
	});
});

['lapsPerTank', 'timePerTank', 'totalLaps', 'totalFuel', 'distance', 'refuelRate', 'fullFill'].forEach((figure) => {
	test(figure + ': every listed field changes it', () => {
		PI.inputsFor(figure).forEach((i) => assert.ok(changes(figure, i.field), i.field + ' is listed for ' + figure + ' but does nothing'));
	});
});

test('planned stops are the fuel stops\' inputs plus the required stops', () => {
	const fuel = PI.inputsFor('fuelStops').map((i) => i.field);
	const planned = PI.inputsFor('plannedStops').map((i) => i.field);
	fuel.forEach((f) => assert.ok(planned.includes(f)));
	assert.ok(planned.includes('required_stops') && !fuel.includes('required_stops'));
});

console.log(passed + ' passed');
