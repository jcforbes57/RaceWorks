/*
 * Tests for public/js/fuel-anchor.js through the engine (Used dash anchored to
 * typed readings, counter calibrated against them). Run with:
 *
 *     node tests/fuel-anchor.test.js
 */
'use strict';

const assert = require('assert');
const S = require('../public/js/strategy-engine.js');
const A = require('../public/js/fuel-anchor.js');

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

const plan = {
	race_length_ms: 24 * 3600000,
	track_length_km: 3.925,
	tank_capacity_l: 86,
	reserve_l: 4,
	fuel_per_lap_l: 2.9,
	target_lap_ms: 150000,
	required_stops: 0,
};

// Rows from specs: { raw, dash, pit, before, after } with dash defaulting to raw (what telemetry writes).
function rows(specs) {
	return specs.map((x, i) => {
		const r = { id: 'lap-' + i, seq: i + 1, flag: 'G', lap_ms: 150000, driver_person_id: 'cody', is_pit: x.pit ? 1 : 0 };
		r.telemetry_fuel_used_l = x.raw === undefined ? null : x.raw;
		r.dash_fuel_used_l = x.dash !== undefined ? x.dash : (x.raw === undefined ? null : x.raw);
		r.telemetry_fuel_before_l = x.before === undefined ? null : x.before;
		r.telemetry_fuel_after_l = x.after === undefined ? null : x.after;
		r.telemetry_fuel_done = x.done ? 1 : 0;
		r.dash_fuel_source = x.source || null;
		return r;
	});
}
const byLabel = (result, label) => result.rows.find((r) => r.label === String(label));

// Race1: a fill on lap 145, then the counter 2.877 L/lap; lap 158 typed 35.80 where
// the counter said 37.40; laps 157 and 159-161 as telemetry wrote them.
function race1() {
	const specs = [];
	for (let lap = 1; lap <= 161; lap++) {
		if (lap === 145) { specs.push({ pit: true }); continue; }
		const raw = lap < 145 ? null : { 157: 34.52, 158: 37.4, 159: 40.52, 160: 43.42, 161: 46.3 }[lap] || Math.round((lap - 145) * 2.877 * 100) / 100;
		specs.push(lap === 158 ? { raw: raw, dash: 35.8 } : { raw: raw });
	}
	return S.compute(plan, rows(specs));
}

test('Race1: telemetry after a typed reading is typed + its own burn × typed/raw', () => {
	const r = race1();
	const k = 35.8 / 37.4;
	near(byLabel(r, 159).usedDash, 35.8 + (40.52 - 37.4) * k, 0.01, 'lap 159');
	near(byLabel(r, 160).usedDash, 35.8 + (43.42 - 37.4) * k, 0.01, 'lap 160');
	near(byLabel(r, 161).usedDash, 35.8 + (46.3 - 37.4) * k, 0.01, 'lap 161');
	assert.strictEqual(byLabel(r, 158).usedDash, 35.8, 'the typed reading stands');
	assert.strictEqual(byLabel(r, 158).dashAnchor, undefined, 'and is not marked');
	assert.strictEqual(byLabel(r, 158).dash_fuel_used_l, 35.8);
	assert.strictEqual(byLabel(r, 159).dash_fuel_used_l, 40.52, 'the stored value is untouched');
	near(byLabel(r, 157).usedDash, 34.52 * k, 0.01, 'before the reading: the counter scaled');
	near(r.summary.dashCal.k, 0.957, 0.001, 'header k');
	assert.strictEqual(A.describe(byLabel(r, 159).dashAnchor, (v) => v.toFixed(2)),
		'telemetry 40.52, anchored to 35.80 typed on lap 158, ×0.957 calibration');
	assert.strictEqual(A.headerText(r.summary.dashCal).text, 'dash cal ×0.96');
	// Fuel left follows the anchored value: 86 L at the fill minus Used dash.
	near(byLabel(r, 161).fuelLeft, 86 - byLabel(r, 161).usedDash, 0.01, 'fuel left');
});

test('a stint with no typed reading anywhere: the counter as written, no calibration', () => {
	const r = S.compute(plan, rows([{ raw: 2.9 }, { raw: 5.8 }, { raw: 8.7 }]));
	assert.deepStrictEqual(r.rows.map((x) => x.usedDash), [2.9, 5.8, 8.7]);
	assert.ok(r.rows.every((x) => x.dashAnchor === undefined));
	assert.strictEqual(r.summary.dashCal, null);
	assert.strictEqual(A.headerText(null), null);
});

test('several readings: k is the least-squares fit through the origin; each row anchors to the latest', () => {
	const r = S.compute(plan, rows([{ raw: 5 }, { raw: 10, dash: 9.6 }, { raw: 15 }, { raw: 20, dash: 19 }, { raw: 25 }]));
	const k = (10 * 9.6 + 20 * 19) / (10 * 10 + 20 * 20);
	near(r.summary.dashCal.k, k, 1e-9, 'k');
	assert.strictEqual(r.summary.dashCal.pairs, 2);
	near(r.rows[0].usedDash, 5 * k, 0.005, 'before any reading');
	near(r.rows[2].usedDash, 9.6 + 5 * k, 0.005, 'after the first');
	near(r.rows[4].usedDash, 19 + 5 * k, 0.005, 'after the second');
	assert.strictEqual(r.rows[4].dashAnchor.anchor.label, '4');
});

test('a fill resets the stint: the next stint takes k from the last one with readings, not its anchor', () => {
	const r = S.compute(plan, rows([{ raw: 10, dash: 9.5 }, { raw: 20 }, { pit: true, raw: 0.5, dash: 30, before: 30 }, { raw: 3 }, { raw: 6 }]));
	const k = 9.5 / 10;
	near(r.rows[2].usedDash, 9.5 + 20 * k, 0.005, 'the pit row\'s reading before the fill is anchored too');
	near(r.rows[3].usedDash, 3 * k, 0.005, 'new stint: counter × k');
	assert.strictEqual(r.rows[3].dashAnchor.anchor, null);
	assert.strictEqual(r.rows[3].dashAnchor.fromEarlier, true);
	assert.ok(/from an earlier stint/.test(A.describe(r.rows[3].dashAnchor, (v) => v.toFixed(2))));
	assert.strictEqual(r.summary.dashCal.fromEarlier, true);
});

test('the counter falling with no stop ticked starts a new stint too', () => {
	const r = S.compute(plan, rows([{ raw: 30, dash: 28.5 }, { raw: 33 }, { raw: 2 }, { raw: 5 }]));
	near(r.rows[3].usedDash, 5 * 0.95, 0.005, 'counted from the drop, not the old anchor');
});

test('a crew pit row before telemetry\'s refuel lap pairs with that lap\'s reading before the fill', () => {
	const r = S.compute(plan, rows([{ raw: 10, dash: 9 }, { raw: 20 }, { pit: true, raw: 29, dash: 30.2 }, { raw: 1.2, dash: 0.4, before: 30.2, after: 0.4 }, { raw: 3 }]));
	near(r.rows[2].usedDash, 9 + (30.2 - 10) * 0.9, 0.005, 'the pit row holds telemetry\'s reading, anchored');
	assert.strictEqual(r.rows[3].usedDash, 0.4, 'the out-lap\'s after-fill reading stands');
	near(r.summary.dashCal.k, 0.9, 1e-9, 'the pit row is not taken for a typed reading');
});

test('k stays inside [0.85, 1.15]: a reading at the edge calibrates, one past it is not used', () => {
	const edge = S.compute(plan, rows([{ raw: 10, dash: 8.5 }, { raw: 12 }]));
	near(edge.summary.dashCal.k, 0.85, 1e-9, 'at the edge');
	assert.strictEqual(edge.summary.dashCal.clamped, false);
	near(edge.rows[1].usedDash, 8.5 + 2 * 0.85, 0.005, 'anchored');
	const past = S.compute(plan, rows([{ raw: 10, dash: 8.4 }, { raw: 12 }]));
	assert.strictEqual(past.summary.dashCal, null, 'past it: no calibration');
	assert.strictEqual(past.rows[1].usedDash, 12, 'and no anchor');
});

test('a typed reading outside the band (a typo) stands on its row, flagged to check, and anchors nothing', () => {
	// 15 laps at 2.9 L/lap; lap 10 typed 18.7 where the counter read 29.0 (meant 27.8).
	const specs = [];
	for (let n = 1; n <= 15; n++) { specs.push(n === 10 ? { raw: 29.0, dash: 18.7, source: 'typed' } : { raw: Math.round(n * 2.9 * 100) / 100, source: 'telemetry' }); }
	const r = S.compute(plan, rows(specs));
	assert.strictEqual(r.rows[9].usedDash, 18.7, 'the typed value stands');
	assert.strictEqual(r.rows[9].dashAnchor.check, true, 'flagged');
	assert.ok(/^Check reading: typed 18\.70 against the counter's 29\.00, \u00d70\.645, outside 0\.85\u20131\.15/.test(A.describe(r.rows[9].dashAnchor, (v) => v.toFixed(2))));
	assert.strictEqual(r.rows[14].usedDash, 43.5, 'later telemetry is the counter, not anchored on the typo');
	const clean = S.compute(plan, rows(specs.map((x, i) => (i === 9 ? { raw: 29.0, source: 'telemetry' } : x))));
	assert.deepStrictEqual(r.rows.slice(10).map((x) => x.usedDash), clean.rows.slice(10).map((x) => x.usedDash), 'later Used dash as if the typo were never typed');
	assert.strictEqual(r.summary.dashCal, null);
	const zero = S.compute(plan, rows([{ raw: 10, dash: 1 }, { raw: 12 }]));
	assert.strictEqual(zero.rows[0].usedDash, 1);
	assert.strictEqual(zero.rows[0].dashAnchor.check, true);
	assert.strictEqual(zero.rows[1].usedDash, 12);
});

test('a typed reading in a link hole anchors to the counter interpolated by lap between readings either side', () => {
	const r = S.compute(plan, rows([{ raw: 10 }, { raw: 20 }, { dash: 28 }, {}, { raw: 40 }, { raw: 50 }]));
	const raw2 = 20 + (40 - 20) * 1 / 3;
	const k = 28 / raw2;
	assert.strictEqual(r.rows[2].usedDash, 28, 'the typed reading stands');
	near(r.summary.dashCal.k, k, 1e-9, 'k from the estimated counter');
	near(r.rows[4].usedDash, 28 + (40 - raw2) * k, 0.005, 'telemetry resumes from the typed reading');
	near(r.rows[5].usedDash, 28 + (50 - raw2) * k, 0.005, 'and carries on from it');
	assert.strictEqual(A.describe(r.rows[4].dashAnchor, (v) => v.toFixed(2)),
		'telemetry 40.00, anchored to 28.00 typed on lap 3 (raw at lap 3 estimated: 26.67), \u00d71.050 calibration');
});

test('a typed reading in a link hole with counter readings only after it extrapolates back at their burn per lap', () => {
	const r = S.compute(plan, rows([{ dash: 9.5 }, { raw: 20 }, { raw: 30 }]));
	near(r.summary.dashCal.k, 0.95, 1e-9, 'counter estimated at 10 on lap 1');
	near(r.rows[1].usedDash, 9.5 + 10 * 0.95, 0.005, 'lap 2');
	near(r.rows[2].usedDash, 9.5 + 20 * 0.95, 0.005, 'lap 3');
	assert.ok(/raw at lap 1 estimated: 10\.00/.test(A.describe(r.rows[2].dashAnchor, (v) => v.toFixed(2))));
	const one = S.compute(plan, rows([{ dash: 9.5 }, {}, { raw: 30 }]));
	near(one.summary.dashCal.k, 0.95, 1e-9, 'one reading after: from the 0 at the fill');
});

test('a typed reading in a stint with no counter at all stands, and calibrates nothing', () => {
	const r = S.compute(plan, rows([{ raw: 10, dash: 9.5 }, { pit: true, dash: 20 }, { dash: 3 }, { dash: 6 }]));
	assert.deepStrictEqual(r.rows.slice(2).map((x) => x.usedDash), [3, 6]);
	assert.ok(r.rows.slice(2).every((x) => x.dashAnchor === undefined));
});

test('rows telemetry filled before the counter was kept (done, no counter) are telemetry, not typed', () => {
	const r = S.compute(plan, rows([{ dash: 10, done: true }, { dash: 20, done: true }, { dash: 30, done: true }]));
	assert.deepStrictEqual(r.rows.map((x) => x.usedDash), [10, 20, 30]);
	assert.ok(r.rows.every((x) => x.dashAnchor === undefined));
	assert.strictEqual(r.summary.dashCal, null, 'nothing to calibrate against');
	// A typed reading among them (telemetry never filled its fuel) pairs with their counter.
	const t = S.compute(plan, rows([{ dash: 10, done: true }, { dash: 20, done: true }, { dash: 30, done: true }, { dash: 38 }, { dash: 50, done: true }]));
	near(t.summary.dashCal.k, 38 / 40, 1e-9, 'k from the counter interpolated at the typed lap');
	near(t.rows[4].usedDash, 38 + 10 * 0.95, 0.005, 'the later telemetry row is anchored');
	assert.strictEqual(t.rows[3].usedDash, 38, 'the typed reading stands');
});

test('dash_fuel_source decides: typed over a telemetry-filled row with no counter is typed; telemetry is telemetry', () => {
	// Lap 3 typed on a lap telemetry filled (done) without a trusted counter: typed, counter estimated.
	const r = S.compute(plan, rows([{ raw: 10, source: 'telemetry' }, { raw: 20, source: 'telemetry' }, { dash: 28, done: true, source: 'typed' }, { raw: 40, source: 'telemetry' }]));
	near(r.summary.dashCal.k, 28 / 30, 1e-9, 'pairs with the interpolated counter');
	near(r.rows[3].usedDash, 28 + 10 * 28 / 30, 0.005, 'anchored to it');
	// A typed value equal to the counter is still typed.
	const eq = S.compute(plan, rows([{ raw: 10, dash: 10, source: 'typed' }, { raw: 20, source: 'telemetry' }]));
	assert.strictEqual(eq.summary.dashCal.k, 1);
	assert.strictEqual(eq.rows[1].usedDash, 20, 'k 1: anchoring on it changes no value');
	assert.strictEqual(eq.rows[1].dashAnchor.anchor.typed, 10);
	// Telemetry's value that differs from the kept counter (a pit row's reading before the fill) is not a typed reading.
	const tel = S.compute(plan, rows([{ raw: 10, dash: 9, source: 'typed' }, { raw: 20, source: 'telemetry' }, { pit: true, raw: 0.5, dash: 30, source: 'telemetry' }]));
	near(tel.summary.dashCal.k, 0.9, 1e-9, 'only the typed row pairs');
	near(tel.rows[2].usedDash, 9 + 20 * 0.9, 0.005, 'the pit row is anchored as telemetry');
});

test('legacy rows (no source): the value decides, as before', () => {
	const r = S.compute(plan, rows([{ raw: 10, dash: 9.5 }, { raw: 20 }, { dash: 28, done: true }]));
	near(r.summary.dashCal.k, 0.95, 1e-9, 'a value off its counter is typed; done with no counter is telemetry');
	near(r.rows[2].usedDash, 9.5 + 18 * 0.95, 0.005, 'telemetry with its own value as the counter');
});

test('rows without the kept counter (older sheets) stand as stored', () => {
	const r = S.compute(plan, rows([{ dash: 3 }, { dash: 6 }, { dash: 9 }]));
	assert.deepStrictEqual(r.rows.map((x) => x.usedDash), [3, 6, 9]);
	assert.strictEqual(r.summary.dashCal, null);
});

test('dashSource: who wrote each Used dash, for the bold typed cells (Race1 laps 157-159)', () => {
	const result = race1();
	assert.strictEqual(byLabel(result, 158).dashSource, 'typed', 'lap 158 was typed (35.80 vs the counter 37.40)');
	assert.strictEqual(byLabel(result, 157).dashSource, 'telemetry');
	assert.strictEqual(byLabel(result, 159).dashSource, 'telemetry');
	assert.strictEqual(byLabel(result, 100).dashSource, null, 'no reading');
	// dash_fuel_source decides when it is set, whatever the counter says.
	const marked = S.compute(plan, rows([{ raw: 3, dash: 3, source: 'typed' }, { raw: 6, dash: 5, source: 'telemetry' }]));
	assert.deepStrictEqual(marked.rows.map((r) => r.dashSource), ['typed', 'telemetry']);
	assert.deepStrictEqual(A.sourceOf({ dash_fuel_used_l: null }, null), { kind: null, rawIsDash: false, sure: true });
	// An old row with no source and no counter: typed for the maths, but the sheet makes no claim.
	const old = S.compute(plan, [{ id: 'x', seq: 1, flag: 'G', lap_ms: 150000, is_pit: 0, dash_fuel_used_l: 3 }]);
	assert.strictEqual(old.rows[0].dashSource, null);
});

// A stop the crew ticked that the bridge didn't see: its counter carries on
// from the in-lap (30 L) instead of going back near 0.
function missedFill(after) {
	const specs = [];
	for (let lap = 1; lap <= 10; lap++) { specs.push({ raw: Math.round(lap * 3 * 100) / 100, pit: lap === 10 }); }
	for (let lap = 11; lap <= 14; lap++) { specs.push({ raw: after(lap - 10) }); }
	return S.compute(plan, rows(specs));
}

test('a missed fill: the next stint counts from the in-lap reading, not from 0', () => {
	const r = missedFill((n) => 30 + n * 3);
	near(byLabel(r, 11).usedDash, 3, 0.01, 'first lap after the stop');
	near(byLabel(r, 14).usedDash, 12, 0.01, 'four laps after the stop');
	near(byLabel(r, 14).fuelLeft, 86 - 12, 0.01, 'fuel left from a full tank at the stop');
	assert.strictEqual(byLabel(r, 14).dashAnchor.carried, 30, 'marked as carried from the in-lap');
	assert.ok(/didn\u2019t restart at the stop/.test(A.describe(byLabel(r, 14).dashAnchor, (v) => v.toFixed(2))), 'and says so');
	assert.strictEqual(byLabel(r, 14).dash_fuel_used_l, 42, 'the stored counter is untouched');
});

test('a fill the bridge saw (the count went back near 0) is left as it is', () => {
	const r = missedFill((n) => n * 3);
	near(byLabel(r, 14).usedDash, 12, 0.01, 'counter as sent');
	assert.strictEqual(byLabel(r, 14).dashAnchor, undefined, 'nothing carried');
});

test('a typed reading after a missed fill pairs with the counter from the in-lap', () => {
	const specs = [];
	for (let lap = 1; lap <= 10; lap++) { specs.push({ raw: lap * 3, pit: lap === 10 }); }
	specs.push({ raw: 33 }, { raw: 36, dash: 5.9, source: 'typed' }, { raw: 39 });
	const r = S.compute(plan, rows(specs));
	assert.ok(!byLabel(r, 12).dashAnchor || !byLabel(r, 12).dashAnchor.check, 'the typed 5.9 against 6 since the in-lap is not a "check" reading');
	near(byLabel(r, 13).usedDash, 5.9 + 3 * (5.9 / 6), 0.02, 'telemetry after it anchors to it');
});

test('live fuel after a missed fill counts from the in-lap reading', () => {
	const specs = [];
	for (let lap = 1; lap <= 10; lap++) { specs.push({ raw: lap * 3, pit: lap === 10 }); }
	const r = S.compute(plan, rows(specs));    // on the out-lap: the stop is the newest row
	const live = S.liveFuel(plan, r, { utc: '2026-12-05 20:00:00', used_l: 31.5, refuels: 1, trusted: 1, lap_refuels: 1 }, Date.parse('2026-12-05T20:00:10Z'));
	near(live.fuelLeft, r.summary.stintStartFuel - 1.5, 0.01, '1.5 L since the in-lap, not 31.5');
	const r2 = S.compute(plan, rows(specs.concat([{ raw: 33 }])));   // a lap into the new stint
	const live2 = S.liveFuel(plan, r2, { utc: '2026-12-05 20:00:00', used_l: 34.2, refuels: 1, trusted: 1, lap_refuels: 1 }, Date.parse('2026-12-05T20:00:10Z'));
	near(live2.fuelLeft, r2.summary.stintStartFuel - 4.2, 0.01, 'still counted from the in-lap');
	const ok = S.liveFuel(plan, r, { utc: '2026-12-05 20:00:00', used_l: 1.5, refuels: 1, trusted: 1, lap_refuels: 1 }, Date.parse('2026-12-05T20:00:10Z'));
	near(ok.fuelLeft, r.summary.stintStartFuel - 1.5, 0.01, 'a count that did restart is taken as it is');
});

// WRL COTA Race 2, laps 65-66: the bridge saw the fill on pit lap 65, 61.49 L
// used before it and 2.51 L from the fill to the line; lap 66's counter read
// 5.46 L since the fill. Laps 1-20 here stand for the stint before, lap 21 is
// lap 65 and lap 22 is lap 66.
function lineStint(extra) {
	const specs = [];
	for (let lap = 1; lap <= 20; lap++) { specs.push({ raw: lap * 3 }); }
	specs.push({ pit: true, raw: 2.51, dash: 61.49, source: 'telemetry', before: 61.49, after: 2.51, done: true });
	return specs.concat(extra);
}

test('after a fill the bridge saw, the stint counts from the line: lap 66 reads 2.95, fuel left as before', () => {
	const r = S.compute(plan, rows(lineStint([{ raw: 5.46, source: 'telemetry', done: true }, { raw: 8.4, source: 'telemetry', done: true }])));
	const pit = byLabel(r, 21);
	near(pit.usedDash, 61.49, 0.001, 'the pit lap keeps the reading before the fill');
	near(pit.fuelLeft, 86 - 2.51, 0.001, 'fuel at the end of the pit lap: the fill less the 2.51 L to the line');
	near(pit.lineAfter, 2.51, 0.001, 'the fill-to-line burn stays on the pit lap');
	const l66 = byLabel(r, 22);
	near(l66.usedDash, 2.95, 0.001, 'Used dash counts from the line');
		near(l66.usedThisStint, 2.95, 0.001, 'stint used');
	near(l66.dashRate, 2.95, 0.001, 'one lap since the line at 2.95 L');
	assert.strictEqual(l66.dashLaps, 1, 'one lap');
	near(l66.fuelLeft, 86 - 5.46, 0.001, 'fuel left: the fill less all 5.46 L since it, as before');
	const l67 = byLabel(r, 23);
	near(l67.usedDash, 5.89, 0.001, 'lap 67 from the line');
	near(l67.fuelLeft, 86 - 8.4, 0.001, 'lap 67 fuel left');
	near(r.summary.dashRate, 2.945, 0.001, 'header burn per lap from the line');
	near(r.summary.fuelLeft, 86 - 8.4, 0.001, 'header fuel left');
	near(r.summary.stintStartFuel, 86, 0.001, 'the stint starts from the fill');
	const live = S.liveFuel(plan, r, { utc: '2026-12-05 20:00:00', used_l: 10, refuels: 2, trusted: 1, lap_refuels: 2 }, Date.parse('2026-12-05T20:00:10Z'));
	near(live.fuelLeft, 86 - 10, 0.01, 'live fuel between laps: the counter since the fill');
});

test('a typed reading after a fill the bridge saw: stored since the fill, shown from the calibrated line', () => {
	const r = S.compute(plan, rows(lineStint([{ raw: 5.46, dash: 4.8, source: 'typed' }, { raw: 8.4, source: 'telemetry', done: true }])));
	const k = 4.8 / 5.46;
	const offset = Math.round(2.51 * k * 100) / 100;
	near(byLabel(r, 21).lineAfter, offset, 0.001, 'the fill-to-line litres in the dash\'s frame');
	near(byLabel(r, 21).fuelLeft, 86 - offset, 0.001, 'the pit lap leaves the line with the fill less them');
	const l66 = byLabel(r, 22);
	near(l66.usedDash, 4.8 - offset, 0.001, 'shown from the line, like its neighbours');
	near(l66.dashOffset, offset, 0.001, 'what the editor adds back');
	near(A.sinceFill(l66.usedDash, l66.dashOffset), 4.8, 0.001, 'which is the typed reading');
	near(l66.fuelLeft, 86 - 4.8, 0.001, 'fuel left from the typed reading, as before');
	near(l66.dashRate, 4.8 - offset, 0.001, 'burn from the line');
	const fill67 = Math.round((4.8 + (8.4 - 5.46) * k) * 100) / 100;
	const l67 = byLabel(r, 23);
	near(l67.fuelLeft, 86 - fill67, 0.001, 'telemetry anchored to the typed reading, fuel left as before');
	near(l67.usedDash, fill67 - offset, 0.001, 'shown from the line');
});

test('a fill the bridge missed (no reading after it) keeps counting from the fill', () => {
	const specs = lineStint([{ raw: 5.46, source: 'telemetry', done: true }]);
	specs[20].after = undefined;
	const r = S.compute(plan, rows(specs));
	const l66 = byLabel(r, 22);
	near(l66.usedDash, 5.46, 0.001, 'counter as sent');
	near(l66.dashRate, 5.46, 0.001, 'rate from the fill');
	near(l66.fuelLeft, 86 - 5.46, 0.001, 'fuel left');
	assert.strictEqual(byLabel(r, 21).lineAfter, null, 'nothing known after the fill');
});

test('a refuel the crew typed (no bridge readings) keeps counting from the fill', () => {
	const specs = lineStint([{ raw: 5.46, source: 'telemetry', done: true }]);
	specs[20] = { pit: true };
	const rs = rows(specs);
	rs[20].fuel_added_l = 58;
	const r = S.compute(plan, rs);
	const l66 = byLabel(r, 22);
	near(l66.usedDash, 5.46, 0.001, 'counter as sent');
	near(l66.dashRate, 5.46, 0.001, 'rate from the fill');
	near(l66.fuelLeft, r.summary.stintStartFuel - 5.46, 0.001, 'fuel left from the fill');
});

test('the crew\'s in-lap with the fill on the out-lap: the stint counts from the out-lap\'s line', () => {
	const specs = [];
	for (let lap = 1; lap <= 20; lap++) { specs.push({ raw: lap * 3 }); }
	specs.push({ pit: true, dash: 61.49, source: 'telemetry', done: true });
	specs.push({ raw: 2.51, before: 61.49, after: 2.51, source: 'telemetry', done: true });
	specs.push({ raw: 5.46, source: 'telemetry', done: true });
	const r = S.compute(plan, rows(specs));
	near(byLabel(r, 22).usedDash, 2.51, 0.001, 'the out-lap keeps the fill-to-line burn');
	near(byLabel(r, 22).fuelLeft, 86 - 2.51, 0.001, 'out-lap fuel left');
	const l = byLabel(r, 23);
	near(l.usedDash, 2.95, 0.001, 'counts from the out-lap\'s line');
	near(l.dashRate, 2.95, 0.001, 'one lap at 2.95');
	near(l.fuelLeft, 86 - 5.46, 0.001, 'fuel left as before');
	assert.ok(!l.dashRestart, 'not taken for a stop nobody ticked');
});

test('stats: the fill-to-line burn is the pit lap\'s, the next stint\'s L/lap counts from the line', () => {
	const rs = rows(lineStint([{ raw: 5.46, source: 'telemetry', done: true }, { raw: 8.4, source: 'telemetry', done: true }]));
	rs[21].driver_person_id = 'preston';
	rs[22].driver_person_id = 'preston';
	const st = S.stats(plan, rs);
	near(st.drivers.find((d) => d.driverId === 'cody').fuelPerLap, (61.49 + 2.51) / 21, 0.001, 'the stint to the line after the fill');
	near(st.drivers.find((d) => d.driverId === 'preston').fuelPerLap, (8.4 - 2.51) / 2, 0.001, 'from the line');
});

test('a top-off on a pace row: lap 1 counts from the pace row\'s line, fuel left from the fill', () => {
	const rs = rows([{ raw: 0.8, dash: 3, before: 3, after: 0.8, source: 'telemetry', done: true }, { raw: 3.7, source: 'telemetry', done: true }]);
	rs[0].flag = 'P';
	const r = S.compute(plan, rs);
	const l1 = byLabel(r, 1);
	near(l1.usedDash, 2.9, 0.001, 'lap 1 from the line');
	near(l1.fuelLeft, r.summary.stintStartFuel - 3.7, 0.001, 'the start fuel less everything since the fill');
	assert.ok(!l1.dashRestart, 'not taken for a stop nobody ticked');
});

test('a telemetry stop the crew unticked (a false refuel under red) is no line: the drop restarts the count, as before', () => {
	const p3 = { mode: 'race', tank_capacity_l: 86, reserve_l: 4, start_fuel_l: 86, fuel_per_lap_l: 3, fuel_per_lap_caution_l: 1.5, race_length_ms: 7 * 3600e3, target_lap_ms: 150000 };
	const lap = (seq, o) => Object.assign({ id: 'l' + seq, seq, flag: 'G', is_pit: 0, lap_ms: 150000, telemetry_fuel_done: 1, telemetry_lap_id: 't' + seq }, o);
	const ls = [];
	for (let i = 1; i <= 10; i++) { ls.push(lap(i, { dash_fuel_used_l: 3 * i, dash_fuel_source: 'telemetry', telemetry_fuel_used_l: 3 * i })); }
	// The bridge counted a refuel on lap 11 (stopped under red); the crew unticked it: no fuel went in.
	ls.push(lap(11, { flag: 'R', telemetry_pit: 1, telemetry_pit_crew: 1, dash_fuel_used_l: 32, dash_fuel_source: 'telemetry', telemetry_fuel_before_l: 32, telemetry_fuel_after_l: 1, telemetry_fuel_used_l: 1 }));
	for (let i = 12; i <= 15; i++) { ls.push(lap(i, { dash_fuel_used_l: 1 + 3 * (i - 11), dash_fuel_source: 'telemetry', telemetry_fuel_used_l: 1 + 3 * (i - 11) })); }
	const r = S.compute(p3, ls);
	assert.ok(!r.rows[10].lineRestart, 'lap 11 starts no line');
	assert.ok(r.rows[11].dashRestart, 'lap 12\'s drop is a restart');
	near(r.rows[14].fuelLeft, 42, 0.001, 'lap 15: no fuel taken as added (truth 41)');
	near(r.rows[14].lapsToReserve, 38 / 3, 0.001, 'laps to reserve');
	const live = S.liveFuel(p3, r, { utc: '2026-12-06 18:00:00', used_l: 14, refuels: 3, lap_refuels: 3, trusted: 1 }, Date.parse('2026-12-06T18:00:05Z'));
	near(live.fuelLeft, 41, 0.001, 'live fuel');
});

test('a restart after a stint counted from the line shows its own reading', () => {
	const specs = [{ raw: 3 }, { pit: true, raw: 2.5, dash: 6, source: 'telemetry', before: 6, after: 2.5, done: true }];
	for (let lap = 3; lap <= 10; lap++) { specs.push({ raw: 2.5 + 3 * (lap - 2), source: 'telemetry', done: true }); }
	specs.push({ raw: 3, source: 'telemetry', done: true }, { raw: 6, source: 'telemetry', done: true });   // a fill nobody saw before lap 11's line
	const r = S.compute(plan, rows(specs));
	assert.ok(byLabel(r, 11).dashRestart, 'restart');
	near(byLabel(r, 11).usedDash, 3, 0.001, 'the reading itself, not 0.5');
	near(byLabel(r, 12).usedDash, 6, 0.001, 'the next row');
	assert.strictEqual(byLabel(r, 11).dashOffset, 0, 'nothing to add back when edited');
});

test('stats: a stint measured at its stop (fill to fill) and one from the dash (line to line) lose and double nothing', () => {
	// Race 2: the stop on lap 41 was measured by jugs and the bridge read 3.02 L from that fill to the
	// line; the stint after it ran on the dash to the stop on lap 65 (61.49 before the fill, 2.51 after).
	const specs = [];
	for (let lap = 1; lap <= 40; lap++) { specs.push({ raw: lap * 2 }); }
	specs.push({ pit: true, raw: 3.02, dash: 82, source: 'telemetry', before: 82, after: 3.02, done: true });
	for (let lap = 42; lap <= 64; lap++) { specs.push({ raw: Math.round((3.02 + (lap - 41) * 2.5) * 100) / 100, source: 'telemetry', done: true }); }
	specs.push({ pit: true, raw: 2.51, dash: 61.49, source: 'telemetry', before: 61.49, after: 2.51, done: true });
	specs.push({ raw: 5.46, source: 'telemetry', done: true });
	const rs = rows(specs);
	rs[40].fuel_added_l = 84;   // the jugs: the whole stint from the start, the fill-to-line part included
	const bigPlan = Object.assign({}, plan, { start_fuel_l: 86 });
	rs.forEach((x, i) => { x.driver_person_id = i < 41 ? 'cody' : 'preston'; });
	const st = S.stats(bigPlan, rs);
	const r = S.compute(bigPlan, rs);
	near(r.rows[40].measuredRate * 41, 84, 0.001, 'measured over the stint');
	// Line to line: the first stint is the jugs; the second from lap 41's line to lap 65's;
	// lap 66 from lap 65's line. Total: everything that left the tank.
	const total = 84 + 61.49 + 5.46;
	near(st.overall.fuelPerLap * st.overall.fuelLaps, total, 0.01, 'every litre credited once');
	near(st.drivers.find((d) => d.driverId === 'cody').fuelPerLap, (84 + 3.02) / 41, 0.001, 'cody: the jugs and lap 41\'s fill-to-line litres');
	near(st.drivers.find((d) => d.driverId === 'preston').fuelPerLap, (61.49 - 3.02 + 2.51 + 2.95) / 25, 0.001, 'preston: from lap 41\'s line');
});

test('a typed reading counts from the driver\'s dash reset (stop 3: MRK at 0.505 L after the fill)', () => {
	const specs = lineStint([{ raw: 5.46, dash: 4.8, source: 'typed' }, { raw: 8.4, source: 'telemetry', done: true }]);
	const rs = rows(specs);
	rs[20].telemetry_dash_reset_l = '0.505';
	const r = S.compute(plan, rs);
	const k = 4.8 / (5.46 - 0.505);   // the typed reading pairs with the counter since the reset
	const resetK = Math.round(0.505 * k * 100) / 100;
	const lineK = Math.round(2.51 * k * 100) / 100;
	const l66 = byLabel(r, 22);
	near(l66.fuelLeft, 86 - (4.8 + resetK), 0.001, 'fuel left: the fill less the typed reading plus the litres before the reset');
	near(l66.usedDash, 4.8 + resetK - lineK, 0.001, 'shown from the line');
	near(l66.dashReading, 4.8, 0.001, 'the editor opens on what the dash read');
	const fill67 = Math.round((4.8 + resetK + (8.4 - 5.46) * k) * 100) / 100;
	const l67 = byLabel(r, 23);
	near(l67.fuelLeft, 86 - fill67, 0.001, 'telemetry anchored to it');
	near(l67.dashReading, fill67 - resetK, 0.001, 'telemetry as the dash would read it');
	assert.ok(!l66.dashAnchor || !l66.dashAnchor.check, 'not a check reading');
	// The same sheet with no reset point: the reset is taken to be at the fill.
	const plain = S.compute(plan, rows(specs));
	near(byLabel(plain, 22).fuelLeft, 86 - 4.8, 0.001, 'no press seen: the dash counts from the fill, as before');
	near(byLabel(plain, 22).dashReading, 4.8, 0.001, 'and opens on what was typed');
});

test('a reset point on a stop whose fill the bridge missed is not used', () => {
	const specs = lineStint([{ raw: 5.46, dash: 4.8, source: 'typed' }]);
	specs[20].after = undefined;
	const rs = rows(specs);
	rs[20].telemetry_dash_reset_l = '0.505';
	near(byLabel(S.compute(plan, rs), 22).fuelLeft, byLabel(S.compute(plan, rows(specs)), 22).fuelLeft, 1e-9, 'as with none');
});

test('a press just before the fill counted (a small negative reset) is still the reset', () => {
	const rs = rows(lineStint([{ raw: 5.46, dash: 5.5, source: 'typed' }]));
	rs[20].telemetry_dash_reset_l = '-0.02';
	const r = S.compute(plan, rs);
	const k = 5.5 / (5.46 + 0.02);
	near(byLabel(r, 22).fuelLeft, 86 - (5.5 + Math.round(-0.02 * k * 100) / 100), 0.001, 'typed less the litres before the fill counted');
	near(byLabel(r, 22).dashReading, 5.5, 0.001, 'opens on what was typed');
});

test('the crew\'s in-lap with the stop record (and its reset) on the out-lap: the out-lap counts from that reset too', () => {
	const specs = [];
	for (let lap = 1; lap <= 20; lap++) { specs.push({ raw: lap * 3 }); }
	specs.push({ pit: true, dash: 61.49, source: 'telemetry', done: true });
	specs.push({ raw: 2.51, before: 61.49, after: 2.51, source: 'telemetry', done: true });
	specs.push({ raw: 5.46, dash: 4.8, source: 'typed' });
	const rs = rows(specs);
	rs[21].telemetry_dash_reset_l = '0.5';
	const r = S.compute(plan, rs);
	near(byLabel(r, 22).dashReading, 2.01, 0.001, 'the out-lap as the dash read it: 2.51 less the 0.5 before the reset');
	const k = 4.8 / (5.46 - 0.5);
	near(byLabel(r, 23).fuelLeft, 86 - (4.8 + Math.round(0.5 * k * 100) / 100), 0.001, 'the lap after counts from the same reset');
	// A dash reading typed on the out-lap itself counts from the reset as well.
	const typed = rows(specs.slice(0, 21).concat([{ raw: 2.51, dash: 2.0, before: 61.49, after: 2.51, source: 'typed' }]));
	typed[21].telemetry_dash_reset_l = '0.5';
	near(byLabel(S.compute(plan, typed), 22).fuelLeft, 86 - 2.5, 0.001, 'typed 2.0 on the out-lap: 2.5 since the fill');
});

console.log(`${passed} fuel anchor tests passed` + (process.exitCode ? ' (some failed, see above)' : ''));
