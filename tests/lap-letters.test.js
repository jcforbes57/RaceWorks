// A lap's flag letter means one thing to every reader: the fuel it burns, whether it is a caution lap, the laps it is
// timed with, and whether it can be a green lap. Run: node tests/lap-letters.test.js
'use strict';
const assert = require('assert');
const S = require('../public/js/strategy-engine.js');
const R = require('../public/js/sheet-race-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.stack); process.exitCode = 1; }
}

// Decision 1: GY and YG are caution laps; B is not, and burns at the racing rate. No letter is G.
// An unknown letter is no caution, burns at the racing rate, is timed with green laps but is never a green lap.
const LETTERS = {
	G: { caution: false, burn: 'racing', group: 'green', green: true },
	'': { caution: false, burn: 'racing', group: 'green', green: true },
	Y: { caution: true, burn: 'caution', group: 'yellow', green: false },
	GY: { caution: true, burn: 'mixed', group: 'yellow', green: false },
	YG: { caution: true, burn: 'mixed', group: 'yellow', green: false },
	R: { caution: true, burn: 'caution', group: 'red', green: false },
	B: { caution: false, burn: 'racing', group: 'black', green: false },
	P: { caution: false, burn: 'pace', group: 'pace', green: false },
	X: { caution: false, burn: 'racing', group: 'green', green: false }
};
const plan = S.normalisePlan({ race_length_ms: 7200000, tank_capacity_l: 80, reserve_l: 2, fuel_per_lap_l: 2, fuel_per_lap_caution_l: 1, fuel_per_lap_pace_l: 0.5, target_lap_ms: 100000 });
const BURN = { racing: 2, caution: 1, mixed: 1.5, pace: 0.5 };
const GROUP_LETTER = { green: 'G', yellow: 'Y', red: 'R', black: 'B', pace: 'P' };
const row = (flag, ms) => ({ flag, lap_ms: ms, isPit: false, burn: 2 });
const stopTimeCaution = (flag) => S.stopTime({
	rows: [row('G', 100000), row('G', 100000), row('G', 100000), row(flag, 100000)], windows: [{ stop: 1, earliest: 30, latest: 34 }],
	lap: 20, fuelLeft: 30, reserve: 2, burnRate: 2, paceMs: 100000, timeLeftMs: 10000000, nowMs: 1000000, lastCrossingMs: 980000,
	liveFlag: null, cautionRateKnown: false
}).caution;

Object.keys(LETTERS).forEach((f) => {
	const want = LETTERS[f];
	test('lap letter "' + f + '": every reader agrees', () => {
		assert.strictEqual(S.ratesFor({ flag: f, driver_person_id: null }, plan).burn, BURN[want.burn], 'fuel burnt (ratesFor)');
		assert.strictEqual(stopTimeCaution(f), want.caution, 'a caution for the stop time (stopTime)');
		assert.strictEqual(S.flagBand(f) !== null, want.caution, 'a caution band on the sheet and timeline (flagBand)');
		assert.strictEqual(R.expectedLapMs([row(f, 150000)], GROUP_LETTER[want.group], null), 150000, 'timed with the ' + want.group + ' laps (expectedLapMs)');
		assert.strictEqual(S.greenLap({ lap: 5, flag: f, lapMs: 100000 }), want.green, 'a green lap (greenLap)');
	});
});

console.log(passed + ' lap letter tests passed' + (process.exitCode ? ' (some failed, see above)' : ''));
