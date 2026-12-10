// A rival's stints, tanks and stint driver read the same in every window: Rivals (strategy-rivals.js), the
// competitor windows (field-race.js: Pit cycle, Stints, Battle) and the sheet's stint chart (strategy-model.js).
'use strict';
const assert = require('assert');
const RV = require('../public/js/strategy-rivals.js');
const FR = require('../public/js/field-race.js');
const M = require('../public/js/strategy-model.js');
const S = require('../public/js/strategy-engine.js');
const FX = require('./field-fixture.js');

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e.stack || e.message)); process.exitCode = 1; }
}
const median = (xs) => S.median(xs);

test('stint bounds: pit-out lap to the lap holding the stop, both counted; a start not seen is not a tank', () => {
	const shape = (b) => b.stints.map((x) => [x.from, x.to, x.laps, x.complete, x.known]);
	// A one-lap stop on lap 30, and Red Mist's two-lap stop on 30-31 (the second holds the stop): 30 and 31 laps.
	assert.deepStrictEqual(shape(RV.stintBounds([{ lap: 30, lastLap: 30 }], 1, 40)), [[1, 30, 30, true, true], [31, 40, 10, false, true]]);
	assert.deepStrictEqual(shape(RV.stintBounds([{ lap: 30, lastLap: 31 }], 1, 40)), [[1, 31, 31, true, true], [32, 40, 9, false, true]]);
	// First seen on lap 20: the stint to the first stop is not whole, and before any stop "since" is a lower bound.
	const late = RV.stintBounds([{ lap: 30, lastLap: 30 }, { lap: 45, lastLap: 46 }], 20, 50);
	assert.deepStrictEqual(shape(late), [[20, 30, 11, true, false], [31, 46, 16, true, true], [47, 50, 4, false, true]]);
	assert.deepStrictEqual(RV.tankLengths(late), [16]);
	assert.deepStrictEqual([RV.stintBounds([], 20, 25).since, RV.stintBounds([], 20, 25).sinceKnown], [6, false]);
	// Just in from a stop: nothing run on the new tank yet.
	assert.deepStrictEqual([RV.stintBounds([{ lap: 30, lastLap: 31 }], 1, 31).since, RV.stintBounds([{ lap: 30, lastLap: 31 }], 1, 31).sinceKnown], [0, true]);
});

test('Rivals and the competitor windows give every car of the class the same stints, tanks and laps since its stop (both races, Red Mist)', () => {
	[[1, 60], [1, 100], [2, 70]].forEach(([race, lap]) => {
		const s = FX.session(race, FX.raceTimeAt(race, '979', lap), { redMist: true });
		const rows = RV.analyse(s, '979', 0, 0, {});
		assert.ok(rows.length > 3, 'race ' + race + ': a class to compare');
		rows.forEach((r) => {
			const L = FR.laps(s, r.car);
			const tanks = FR.stints(L).filter((x) => x.complete && x.known !== false && x.greenEnd !== false && x.laps >= RV.MIN_TANK_LAPS).map((x) => x.laps);
			const at = 'race ' + race + ' lap ' + lap + ' #' + r.car;
			assert.deepStrictEqual([r.stintsSeen, r.stintLapsTypical], [tanks.length, tanks.length ? median(tanks) : null], at + ': Rivals\' whole tanks are the Stints window\'s');
			if (L.sinceStop !== null) { assert.deepStrictEqual([r.lapsSinceStop, r.sinceKnown], [L.sinceStop, L.sinceKnown], at + ': laps since the stop'); }
			const pc = FR.pitCycle(s, '979', [r.car], null).find((x) => x.car === r.car);
			if (pc && pc.basis === 'stints' && tanks.length) { assert.ok(pc.tankLaps >= Math.max(...tanks), at + ': Pit cycle\'s range is at least its longest tank'); }
		});
	});
});

test('a stint\'s driver is whoever drove most of it, a tie going to the one who got there first, in the windows and the stint chart alike', () => {
	const order = ['b', 'a', 'a', 'b'];
	const L = { laps: order.map((d, i) => ({ lap: i + 1, lapMs: 150000, green: true, pit: false, driver: d })), stops: [] };
	const chart = M.stints(order.map((d, i) => ({ driverId: d, stint: 1, tireAge: i + 1, fuelLaps: i + 1, lapS: 150, label: 'L' + i })), 0);
	assert.deepStrictEqual([FR.stints(L)[0].driver, chart[0].driverId], ['a', 'a'], 'b, a, a, b: a reached 2 laps first');
	assert.strictEqual(S.mostOf(['b', 'a', 'a']), 'a');
	assert.strictEqual(S.mostOf([null, '', undefined]), null);
});

console.log(passed + ' passed');
