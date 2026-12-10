// Tests for public/js/sheet-race-core.js: the lap clock's expected lap and when laps ended. Run: node tests/sheet-race-core.test.js
'use strict';
const assert = require('assert');
const R = require('../public/js/sheet-race-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const lap = (ms, flag, extra) => Object.assign({ lap_ms: ms, flag: flag || 'G' }, extra || {});

test('the expected lap weights the last three green laps 3, 2, 1, newest first', () => {
	// (3*100 + 2*102 + 1*104) / 6 = 101.333 s; the oldest lap is past the three.
	const rows = [lap(200000), lap(104000), lap(102000), lap(100000)];
	assert.strictEqual(R.expectedLapMs(rows, 'G', 90000), 608000 / 6);
});

test('pit laps, out-laps, excluded and predicted rows do not count', () => {
	const rows = [lap(100000), lap(130000, 'G', { isPit: true }), lap(140000), lap(150000, 'G', { excluded: true }), lap(160000, 'G', { predicted: true })];
	// Only the first lap is left: 140 s is the out-lap after the pit.
	assert.strictEqual(R.expectedLapMs(rows, 'G', 90000), 100000);
});

test('only laps under the same flag group count: GY and YG are yellow', () => {
	const rows = [lap(150000, 'Y'), lap(100000), lap(160000, 'GY'), lap(170000, 'YG')];
	assert.strictEqual(R.expectedLapMs(rows, 'Y', null), (170000 * 3 + 160000 * 2 + 150000) / 6);
	assert.strictEqual(R.expectedLapMs(rows, 'G', null), 100000);
});

test('with no lap under the flag, the pace; with no pace either, null', () => {
	assert.strictEqual(R.expectedLapMs([lap(100000)], 'R', 95000), 95000);
	assert.strictEqual(R.expectedLapMs([], 'G', null), null);
	assert.strictEqual(R.expectedLapMs([lap(null)], 'G', undefined), null);
});

test('a lap ended when its times add up to, from the green flag, if within a minute of when it was typed', () => {
	const green = 1000000;
	assert.strictEqual(R.crossingMsOf({ elapsedMs: 300000, entered_ms: 1359999 }, green), 1300000);
	assert.strictEqual(R.crossingMsOf({ elapsedMs: 300000, entered_ms: 1360000 }, green), 1360000);
	assert.strictEqual(R.crossingMsOf({ elapsedMs: 300000, entered_ms: 1240001 }, green), 1300000);
	assert.strictEqual(R.crossingMsOf({ elapsedMs: 300000 }, green), 1300000);
});

test('without a green flag time, and on a pace lap, a lap ended when it was typed', () => {
	assert.strictEqual(R.crossingMsOf({ elapsedMs: 300000, entered_ms: 1300500 }, null), 1300500);
	assert.strictEqual(R.crossingMsOf({ elapsedMs: 300000, entered_ms: 1300500, isPace: true }, 1000000), 1300500);
	assert.strictEqual(R.crossingMsOf({ elapsedMs: 300000, isPace: true }, 1000000), null);
});

test('the last crossing is the last real lap\'s, and null before the first', () => {
	const rows = [{ elapsedMs: 100000 }, { elapsedMs: 200000 }, { elapsedMs: 300000, predicted: true }];
	assert.strictEqual(R.lastCrossingMs(rows, 5000), 205000);
	assert.strictEqual(R.lastCrossingMs([{ elapsedMs: 100000, predicted: true }], 5000), null);
});

console.log(passed + ' passed');
