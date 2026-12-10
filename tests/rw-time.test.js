/*
 * public/js/rw-time.js (RWTime) and public/js/rw-dom.js (RWDom): how times are written and read, and the throttle.
 *
 *     node tests/rw-time.test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const T = require('../public/js/rw-time.js');
const D = require('../public/js/rw-dom.js');
const S = require('../public/js/strategy-engine.js');
const durations = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/durations.json'), 'utf8'));

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL: ' + name + '\n' + e.message); process.exitCode = 1; }
}

// The copies that write ages, elapsed times and gaps, each against the shared fixture.
const RM = require('../public/js/rmonitor.js');
const SC = require('../public/js/stream-core.js');
const CC = require('../public/js/conflict-core.js');
const K = require('../public/js/sheet-kit.js');
const TM = require('../public/js/track-map-core.js');

test('ages: RWTime and every "3 min ago" read the same way', () => {
	durations.age.forEach((c) => {
		assert.strictEqual(S.shortAge(c.s), c.short, 'shortAge ' + c.s);
		assert.strictEqual(SC.ago(c.s), c.long + ' ago', 'StreamCore.ago ' + c.s);
		if (c.s >= 2) { assert.strictEqual(CC.ago({ at_ms: 1e12, now_ms: 1e12 + c.s * 1000 }), c.long + ' ago', 'RWConflict.ago ' + c.s); }
	});
	durations.age.forEach((c) => {
		assert.strictEqual(T.age(c.s), c.long, 'RWTime.age ' + c.s);
		assert.strictEqual(T.age(c.s, true), c.short, 'RWTime.age short ' + c.s);
	});
	assert.strictEqual(T.age(null), '');
	assert.strictEqual(SC.ago(null), 'never');
});

test('elapsed times: h:mm:ss, or m:ss under an hour, everywhere', () => {
	durations.elapsed.forEach((c) => {
		assert.strictEqual(K.clockLen(c.ms), c.text, 'clockLen ' + c.ms);
		assert.strictEqual(SC.duration(c.ms / 1000), c.text, 'StreamCore.duration ' + c.ms);
		const pit = TM.pitColumn([{ number: '7', classId: 'A', phase: 'in box' }], { nowMs: 1e7 + c.ms, since: { 7: 1e7 }, setting: 'all' });
		assert.strictEqual(pit.rows[0].time, c.text, 'the map\'s pit column ' + c.ms);
	});
	durations.elapsed.forEach((c) => assert.strictEqual(T.elapsed(c.ms), c.text, 'RWTime.elapsed ' + c.ms));
});

test('gaps: zero is 0.0 with no sign, a minute or more is m:ss.d, laps down are signed', () => {
	durations.gap.forEach((c) => assert.strictEqual(RM.fmtGap(c.seconds, c.laps), c.text, JSON.stringify(c)));
	const k = K.create({ units: {} }, S);
	assert.deepStrictEqual([0, 400, -1200, 75200].map(k.delta), ['0.000', '+0.400', '\u22121.200', '+1:15.200'], 'the sheet\'s lap deltas');
});

test('lap text rounds before splitting: 119.96 s is 2:00.0, 69.97 is 1:10.0, 59.96 is 1:00.0', () => {
	assert.deepStrictEqual([119960, 69970, 59960].map((ms) => T.lap(ms, 1)), ['2:00.0', '1:10.0', '1:00.0']);
});

test('every duration in the shared fixture, through RWTime and the engine\'s fmtMs', () => {
	durations.duration.forEach((c) => {
		assert.strictEqual(T.lap(c.ms, c.decimals, c.withHours), c.text, JSON.stringify(c));
		assert.strictEqual(S.fmtMs(c.ms, c.withHours, c.decimals), c.text, JSON.stringify(c));
	});
});

test('about thirty hand-checked values at three decimals', () => {
	const want = { 0: '0:00.000', 1: '0:00.001', 999: '0:00.999', 1000: '0:01.000', 9999: '0:09.999', 10000: '0:10.000', 59999: '0:59.999', 60000: '1:00.000', 60001: '1:00.001',
		69500: '1:09.500', 70000: '1:10.000', 95500: '1:35.500', 119999: '1:59.999', 120000: '2:00.000', 146203: '2:26.203', 599999: '9:59.999', 600000: '10:00.000',
		3599999: '59:59.999', 3600000: '1:00:00.000', 3600001: '1:00:00.001', 3661001: '1:01:01.001', 7200000: '2:00:00.000', 36000000: '10:00:00.000' };
	Object.keys(want).forEach((ms) => assert.strictEqual(T.lap(Number(ms), 3), want[ms], ms));
	assert.strictEqual(T.lap(null), '');
	assert.strictEqual(T.lap(undefined), '');
	assert.strictEqual(T.lap(NaN), '');
	assert.strictEqual(T.lap(-95500), '-1:35.500');
});

test('parse reads the shared fixture, a signed time and phone-pad dots', () => {
	durations.parse.forEach((c) => {
		assert.strictEqual(T.parse(c.text), c.ms, JSON.stringify(c.text));
		assert.strictEqual(S.parseMs(c.text), c.ms, JSON.stringify(c.text));
	});
	assert.strictEqual(T.parse(null), null);
});

test('utcMs reads a zone-less SQL datetime and the same with a zone alike', () => {
	const want = Date.UTC(2026, 11, 6, 14, 0, 0, 250);
	['2026-12-06 14:00:00.250', '2026-12-06T14:00:00.250Z', '2026-12-06 14:00:00.250Z', '2026-12-06T14:00:00.250+00:00'].forEach((t) => assert.strictEqual(T.utcMs(t), want, t));
	assert.deepStrictEqual([T.utcMs(''), T.utcMs(null), T.utcMs('nonsense')], [null, null, null]);
});

test('hms reads Race Monitor\'s h:mm:ss and nothing shorter', () => {
	assert.strictEqual(T.hms('01:02:03'), 3723000);
	assert.strictEqual(T.hms('1:30'), null);
	assert.strictEqual(T.hms(''), null);
});

test('clock cuts the seconds off; hm rounds to the minute', () => {
	assert.strictEqual(T.clock(28430999), '7:53:50');
	assert.strictEqual(T.clock(0), '0:00:00');
	assert.strictEqual(T.hm(11220000), '3:07');
	assert.strictEqual(T.hm(59 * 60000 + 31000), '1:00');
	assert.strictEqual(T.clock(null), '');
});

test('signed seconds: a real minus, a plus, and zero is 0.0 whichever way it got there (D5)', () => {
	assert.deepStrictEqual([T.signed(2.3), T.signed(-2.34), T.signed(0), T.signed(0.04), T.signed(-0.04), T.signed(5, 0), T.signed(null)], ['+2.3', '−2.3', '0.0', '0.0', '0.0', '+5', '']);
});

test('gap text: bare signed seconds under a minute, m:ss.d over, laps down in words', () => {
	assert.deepStrictEqual([2300, -2300, 0, 59940, 59960, 75200, -75200].map((ms) => T.gap(ms)), ['+2.3', '−2.3', '0.0', '+59.9', '+1:00.0', '+1:15.2', '−1:15.2']);
	assert.strictEqual(T.gap(2300, { signed: false }), '2.3');
	assert.strictEqual(T.gap(2345, { decimals: 3 }), '+2.345');
	assert.deepStrictEqual([T.gapText(null, 1), T.gapText(null, -3), T.gapText(2300, 0, false), T.gapText(null, 0), T.gapText(-1500, 0)], ['1 lap', '3 laps', '2.3', '—', '−1.5']);
});

test('split time: seconds under a minute, m:ss.mmm from one', () => {
	assert.deepStrictEqual([34512, 5000, 62341, 59999, 59999.6].map((ms) => T.split(ms)), ['34.512', '5.000', '1:02.341', '59.999', '1:00.000']);
});

test('throttle: the first call runs at once, a burst runs once more at the end, runs are never closer than minMs', () => {
	let now = 0;
	const timers = [];
	const clock = { now: () => now, setTimeout: (fn, ms) => { timers.push({ at: now + ms, fn }); return timers.length; } };
	const runs = [];
	const t = D.throttle(() => runs.push(now), 1000, clock);
	t();
	assert.deepStrictEqual(runs, [0], 'the first call runs at once');
	now = 100; t(); now = 200; t(); now = 300; t();
	assert.strictEqual(runs.length, 1);
	assert.strictEqual(timers.length, 1, 'a burst schedules one more run');
	now = timers[0].at; timers[0].fn();
	assert.deepStrictEqual(runs, [0, 1000], 'the burst runs once more, minMs after the last run');
	now = 5000; t();
	assert.deepStrictEqual(runs, [0, 1000, 5000], 'a call after a quiet spell runs at once');
	for (let i = 1; i < runs.length; i++) { assert.ok(runs[i] - runs[i - 1] >= 1000); }
});

test('throttle with the real timers: a burst runs once now and once more later', () => {
	// A browser's setTimeout throws "Illegal invocation" when it is called as a method of another object.
	const real = global.setTimeout;
	global.setTimeout = function (f, ms) { if (this !== undefined && this !== global) { throw new TypeError('Illegal invocation'); } return real(f, ms); };
	let n = 0;
	const t = D.throttle(() => { n++; }, 20);
	t(); t(); t();
	global.setTimeout = real;
	assert.strictEqual(n, 1);
	setTimeout(() => {
		try { assert.strictEqual(n, 2, 'the burst ran once more'); } catch (e) { console.error('FAIL: throttle later run\n' + e.message); process.exitCode = 1; }
	}, 80);
});

console.log(`${passed} passed`);
