// Tests for public/js/sheet-figures-core.js: the stop time and drive time texts. Run: node tests/sheet-figures-core.test.js
'use strict';
const assert = require('assert');
const F = require('../public/js/sheet-figures-core.js');
const K = require('../public/js/sheet-kit.js');
const S = require('../public/js/strategy-engine.js');
const RWTime = require('../public/js/rw-time.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const boot = { units: { fuel: 'L', litresPerUnit: 1, pressure: 'kPa', kpaPerUnit: 1, temp: 'C' }, drivers: [], tires: { positions: [], sets: [], tires: [] } };
const k = K.create(boot, S);
const figures = F.create({ S, fmt: k.fmt, fmtClock: k.fmtClock, hm: RWTime.hm, zone: 'America/Chicago', driverNames: { p1: 'Max', p2: 'Ann' } });
// 2026-12-09 14:30:00 CST.
const NOW = Date.UTC(2026, 11, 9, 20, 30, 0);
const MIN = 60000;

test('the next stop: the window by the track\'s clock, and the countdown to its end in whole seconds', () => {
	const est = { status: 'window', lapMs: 120000, latestLap: 30, earliestLap: 28, latestAt: NOW + 25 * MIN, latestMs: 12 * MIN + 30999, caution: false };
	const x = figures.stopTimeParts(est, NOW);
	assert.strictEqual(x.text, '~14:30–14:55 CST');
	assert.strictEqual(x.closes, 'closes in 12:30');
	assert.strictEqual(x.label, 'Pit by time');
	assert.strictEqual(x.cls, 'good');
	assert.ok(x.title.startsWith('Expecting 2:00.000 laps at green pace, pit by lap 30 (window from lap 28). The window runs from now to 14:55 CST'), x.title);
});

test('a window not open yet counts down to its opening and is not coloured', () => {
	const est = { status: 'wait', lapMs: 120000, latestLap: 30, earliestLap: 30, earliestAt: NOW + 10 * MIN, latestAt: NOW + 20 * MIN, earliestMs: 10 * MIN, latestMs: 20 * MIN, caution: true, cautionLeft: 1 };
	const x = figures.stopTimeParts(est, NOW);
	assert.strictEqual(x.text, '~14:40–14:50 CST');
	assert.strictEqual(x.closes, 'opens in 10:00');
	assert.strictEqual(x.cls, 'warn');
	assert.strictEqual(x.label, 'Pit by time (under caution)');
	assert.ok(x.title.includes('\nAssumes 1 more caution lap, then green.'), x.title);
});

test('fuel to the flag, stop now, and no estimate', () => {
	assert.deepStrictEqual([figures.stopTimeParts({ status: 'finish', lapMs: 1, latestLap: 1, earliestLap: 1 }, NOW)].map((x) => [x.text, x.sub, x.cls]), [['No stop needed', 'fuel lasts to the flag', 'good']]);
	assert.deepStrictEqual([figures.stopTimeParts({ status: 'now', lapMs: 1, latestLap: 1, earliestLap: 1 }, NOW)].map((x) => [x.text, x.sub, x.cls]), [['Stop now', 'last lap to pit', 'bad']]);
	assert.strictEqual(figures.stopTimeParts({ status: 'none' }, NOW), null);
	assert.strictEqual(figures.stopTimeParts(null, NOW), null);
});

const at = (caution) => ({ nowMs: NOW, crossingMs: () => NOW - 30000, caution: () => caution });

test('a driver over the max stint is flagged to change now', () => {
	const x = figures.driveParts({ drive: { laps: 40, driverId: 'p1', ms: 2 * 3600000 + 5 * MIN, maxMs: 2 * 3600000, state: 'over', firstLabel: '12' } }, at(false));
	assert.strictEqual(x.text, 'Max 2:05:00 / 2:00');
	assert.strictEqual(x.cls, 'bad');
	assert.strictEqual(x.sub, 'over max: change now');
});

test('under the max, the change-by time is the last crossing plus the time left, by the track\'s clock', () => {
	const s = { drive: { laps: 30, driverId: 'p2', ms: 90 * MIN, maxMs: 120 * MIN, leftMs: 30 * MIN, state: 'near', changeLap: 44, firstLabel: '3' } };
	const x = figures.driveParts(s, at(false));
	assert.strictEqual(x.cls, 'warn');
	assert.strictEqual(x.sub, 'change by ~14:59 CST (~lap 44)');
	assert.ok(x.title.includes('\nMax is reached at about 14:59 CST by the clock.'), x.title);
	assert.strictEqual(figures.driveParts(s, at(true)).sub, 'change by ~14:59 CST (~lap 44 if green)');
	assert.ok(x.title.includes('\nLap 44 is the last lap inside it'), x.title);
	const noLap = figures.driveParts({ drive: Object.assign({}, s.drive, { changeLap: null }) }, at(false));
	assert.strictEqual(noLap.sub, 'change by ~14:59 CST');
	assert.ok(!noLap.title.includes('is the last lap inside it'), noLap.title);
});

test('a pit row with no driver asks who got in', () => {
	const x = figures.driveParts({ drive: { laps: 30, changeAtPit: 31 } }, at(false));
	assert.strictEqual(x.text, 'driver change?');
	assert.strictEqual(x.cls, 'warn');
	assert.strictEqual(x.sub, 'pit L31');
	assert.strictEqual(x.noteRow, 31);
});

test('a pit row with no driver, while the driver before may have stayed in: their time, coloured by it', () => {
	const x = figures.driveParts({ drive: { laps: 30, changeAtPit: 31, stayedDriverId: 'p1', stayedMs: 92 * MIN, stayedState: 'over', maxMs: 90 * MIN } }, at(false));
	assert.strictEqual(x.sub, 'pit L31 · Max stayed? 1:32');
	assert.strictEqual(x.stayed, 'if Max stayed in: 1:32 / 1:30');
	assert.strictEqual(x.cls, 'bad');
});

test('no laps, no drive figures; no max, no change-by line', () => {
	assert.strictEqual(figures.driveParts({ drive: { laps: 0 } }, at(false)), null);
	assert.strictEqual(figures.driveParts({}, at(false)), null);
	const x = figures.driveParts({ drive: { laps: 5, driverId: null, unknown: true, blankLaps: 2, estimatedLaps: 1, ms: 10 * MIN, firstLabel: '1' } }, at(false));
	assert.strictEqual(x.text, 'Driver? ~0:10:00');
	assert.strictEqual(x.sub, '');
	assert.strictEqual(x.note, 'no driver on the last 2 laps: counted as Driver?; 1 lap with no time counted at the average lap');
});

console.log(passed + ' passed');
