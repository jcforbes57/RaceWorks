// Tests for public/js/field-race.js: the competitor windows' numbers (Battle, Gap evolution, Cars closing,
// Pit ghost), on the real COTA fields in tests/fixtures/field-cota-race{1,2}.json. Run: node tests/field-race.test.js
const assert = require('assert');
const R = require('../public/js/rmonitor.js');
const S = require('../public/js/strategy-engine.js');
const FR = require('../public/js/field-race.js');
const FX = require('./field-fixture.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e.stack || e.message)); process.exitCode = 1; }
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= (tol || 1e-6), (msg || '') + ` ${a} vs ${b}`);
const at = (race, lap, car) => FX.raceTimeAt(race, car || '979', lap);
const raw = (race, car) => FX.load(race).cars.find((c) => c.n === car).laps.map((l) => ({ lap: l[0], totalMs: l[1], lapMs: l[2], pit: !!l[3], flag: l[4] }));

// ── One car's laps ──────────────────────────────────────────────────────────

test('laps: Red Mist\'s pit marks and drivers; green racing laps by the shared rule', () => {
	const s = FX.session(1, at(1, 72), { redMist: true });
	const L = FR.laps(s, '979');
	assert.strictEqual(L.source, 'redmist');
	assert.deepStrictEqual(L.stops.map((x) => x.lap), [24, 47, 70]);
	assert.strictEqual(L.stopCount, 3);
	assert.deepStrictEqual([L.sinceStop, L.sinceKnown], [2, true]);
	const lap = (n) => L.laps.find((x) => x.lap === n);
	assert.deepStrictEqual([lap(60).green, lap(65).green], [true, true]);
	assert.deepStrictEqual([46, 47, 48, 49, 70, 71].map((n) => lap(n).green), [false, false, false, false, false, false], 'caution, pit and out-laps');
	assert.strictEqual(lap(66).driver, 'Driver 979-2');
	// With Red Mist's flag at each line: no lap flagged yellow, nor the lap after one (it started under yellow), is green.
	const yellow = new Set(raw(1, '979').filter((x) => x.flag === 2).map((x) => x.lap));
	L.laps.filter((x) => x.green).forEach((x) => assert.ok(!yellow.has(x.lap) && !yellow.has(x.lap - 1), 'lap ' + x.lap + ' ran under yellow'));
	assert.deepStrictEqual([lap(44).flag, lap(45).flag, lap(46).flag, lap(49).flag], ['G', 'GY', 'Y', 'YG']);
	assert.ok(L.laps.filter((x) => x.green).length >= 45);
});

test('laps: Race Monitor only, stops and cautions are inferred and the window is told so', () => {
	const L = FR.laps(FX.session(1, at(1, 72)), '979');
	// Cautions from the field's lap times: every yellow lap Red Mist flagged in a caution of 2+ laps is left out.
	const fl = {};
	raw(1, '979').forEach((x) => { fl[x.lap] = x.flag; });
	L.laps.filter((x) => x.green).forEach((x) => assert.ok(!(fl[x.lap] === 2 && fl[x.lap - 1] === 2), 'lap ' + x.lap + ' ran under yellow'));
	assert.strictEqual(L.source, 'inferred');
	assert.strictEqual(L.laps.find((x) => x.lap === 60).driver, null);
	assert.ok(/inferred|lap times/i.test(FR.sourceNote(L.source)));
	assert.ok(/Red Mist/.test(FR.sourceNote('redmist')));
});

test('green pace: the median of the last 10 green racing laps', () => {
	const s = FX.session(1, at(1, 68), { redMist: true });
	const L = FR.laps(s, '979');
	const greens = L.laps.filter((x) => x.green).slice(-10).map((x) => x.lapMs).sort((a, b) => a - b);
	near(FR.greenPaceMs(L), (greens[4] + greens[5]) / 2, 0.5);
});

// ── Gap evolution ───────────────────────────────────────────────────────────

test('gap series: the rival\'s race time minus ours at each lap count, gain per lap from our side', () => {
	const s = FX.session(1, at(1, 68), { redMist: true });
	const g = FR.gapSeries(s, '979', '14');
	const us = raw(1, '979'), them = raw(1, '14');
	[30, 50, 68].forEach((n) => {
		const p = g.points.find((x) => x.lap === n);
		assert.strictEqual(p.gapMs, them.find((x) => x.lap === n).totalMs - us.find((x) => x.lap === n).totalMs, 'lap ' + n);
		const prev = g.points.find((x) => x.lap === n - 1);
		assert.strictEqual(p.gainMs, p.gapMs - prev.gapMs);
	});
	assert.ok(g.points.find((x) => x.lap === 68).gapMs < 0, '14 is ahead of us');
	// A lap counts toward trends only when it was a green racing lap for both cars.
	assert.strictEqual(g.points.find((x) => x.lap === 46).green, false);
	assert.strictEqual(g.points.find((x) => x.lap === 60).green, true);
});

test('trend: mean gain over the last 5 laps green for both; projection: least squares over the last 10', () => {
	const s = FX.session(1, at(1, 68), { redMist: true });
	const g = FR.gapSeries(s, '979', '14');
	const greens = g.points.filter((x) => x.green);
	const last5 = greens.slice(-5);
	near(g.trendMsPerLap, last5.reduce((a, x) => a + x.gainMs, 0) / 5, 1e-6);
	const last10 = greens.slice(-10);
	const mx = last10.reduce((a, p) => a + p.lap, 0) / 10, my = last10.reduce((a, p) => a + p.gapMs, 0) / 10;
	const slope = last10.reduce((a, p) => a + (p.lap - mx) * (p.gapMs - my), 0) / last10.reduce((a, p) => a + (p.lap - mx) ** 2, 0);
	near(g.projection.msPerLap, slope, 1e-6);
	near(FR.projectGap(g, 78), my + slope * (78 - mx), 1e-6);
	assert.strictEqual(g.projection.laps, 10);
	// 14 is quicker than us (2:24-2:26 vs our 2:31-2:33): the gap grows, we don't close.
	assert.ok(g.trendMsPerLap < -3000 && g.projection.msPerLap < -3000, String(g.trendMsPerLap));
	assert.strictEqual(g.projection.zeroLap, null, 'never closes at this rate');
});

test('gap series is empty for a car not in the session, and trends need laps', () => {
	const s = FX.session(1, at(1, 3), { redMist: true });
	assert.deepStrictEqual(FR.gapSeries(s, '979', 'nope').points, []);
	const g = FR.gapSeries(s, '979', '14');
	assert.strictEqual(g.trendMsPerLap, null);
	assert.strictEqual(g.projection, null);
});

// ── Pace calls (pure) ───────────────────────────────────────────────────────

// A rival 8 s behind us on the lead lap, both on tight laps: ours 150 s, theirs a given mean.
const tight = (mean, n) => Array.from({ length: n || 5 }, (_, i) => mean + (i % 2 ? 0.1 : -0.1));
const base = { gapS: 8, gapLaps: 0, ourLaps: 60, ourGreenS: tight(150), theirGreenS: tight(149), raceLaps: 100, lapsLeft: 40, ourStopIn: null, theirStopIn: null };
const call = (o) => FR.paceCall(Object.assign({}, base, o));

test('paceCall: behind us and quicker over the noise is closing, and defends when the catch is before the flag', () => {
	const p = call({});
	assert.strictEqual(p.kind, 'closing');
	assert.strictEqual(p.call, 'defend');
	near(p.rateS, 1, 1e-9);
	near(p.catchLaps, 8, 1e-9);
	assert.strictEqual(p.catchLap, 68);
	assert.deepStrictEqual(p.horizon, { laps: 40, source: 'finish' });
});

test('paceCall: the edge is judged against 2 standard errors of the difference: exactly 2 is closing, just under is holding', () => {
	// ours has sample variance 4 over 4 laps, theirs none: the error is exactly 1, so an edge of 2 is exactly 2 SE.
	const ours = [147, 151, 151, 151];
	assert.strictEqual(call({ ourGreenS: ours, theirGreenS: [148, 148, 148, 148] }).kind, 'closing');
	assert.strictEqual(call({ ourGreenS: ours, theirGreenS: [148.01, 148.01, 148.01, 148.01] }).kind, 'holding');
	assert.strictEqual(call({ ourGreenS: ours, theirGreenS: [148, 148, 148, 148] }).z, 2);
});

test('paceCall: the same mean difference is closing on tight laps and holding on scattered ones', () => {
	assert.strictEqual(call({}).kind, 'closing');
	const loose = [145, 155, 148, 152, 150];
	assert.strictEqual(call({ ourGreenS: loose, theirGreenS: loose.map((x) => x - 1) }).kind, 'holding');
});

test('paceCall: the error is the unpaired one from each car\'s own spread, the same whichever car is the noisy one', () => {
	const noisy = [147, 151, 151, 151], flat = [150, 150, 150, 150];
	const a = call({ ourGreenS: noisy, theirGreenS: flat }), b = call({ ourGreenS: flat, theirGreenS: noisy });
	near(a.seS, 1, 1e-9);
	near(b.seS, 1, 1e-9);
	// Different counts weight each variance by its own n: ours 4 laps at variance 4, theirs 3 laps at variance 3.
	const c = call({ ourGreenS: noisy, theirGreenS: [149, 150, 151] });
	near(c.seS, Math.sqrt(4 / 4 + 1 / 3), 1e-9);
});

test('paceCall: behind us and slower is dropping back, safe; ahead of us and slower is closing-in, push when caught in time', () => {
	const slow = call({ theirGreenS: tight(151) });
	assert.deepStrictEqual([slow.kind, slow.call, slow.level], ['dropping-back', 'safe', 'good']);
	const ahead = call({ gapS: -8, theirGreenS: tight(151) });
	assert.deepStrictEqual([ahead.kind, ahead.call], ['closing-in', 'push']);
	near(ahead.catchLaps, 8, 1e-9);
});

test('paceCall: ahead and quicker is pulling away, out of reach', () => {
	const p = call({ gapS: -8, theirGreenS: tight(149) });
	assert.deepStrictEqual([p.kind, p.call, p.catchLaps], ['pulling-away', 'out-of-reach', null]);
});

test('paceCall: holding is Safe for a car behind us and no call for one ahead', () => {
	assert.deepStrictEqual([call({ theirGreenS: tight(150) }).kind, call({ theirGreenS: tight(150) }).call], ['holding', 'safe']);
	assert.deepStrictEqual([call({ gapS: -8, theirGreenS: tight(150) }).kind, call({ gapS: -8, theirGreenS: tight(150) }).call], ['holding', null]);
});

test('paceCall: each horizon can win, with the catch just inside it a call and just outside it not', () => {
	// Edge 1 s/lap and 8 s apart: the catch takes 8 laps.
	const at = (o) => call(o);
	assert.deepStrictEqual([at({ lapsLeft: 8 }).call, at({ lapsLeft: 8 }).horizon.source], ['defend', 'finish'], 'exactly at the flag counts');
	assert.strictEqual(at({ lapsLeft: 7 }).call, 'safe');
	assert.deepStrictEqual([at({ lapsLeft: 40, ourStopIn: 8 }).call, at({ lapsLeft: 40, ourStopIn: 8 }).horizon.source], ['defend', 'our stop']);
	assert.strictEqual(at({ lapsLeft: 40, ourStopIn: 7 }).call, 'safe');
	assert.deepStrictEqual([at({ lapsLeft: 40, theirStopIn: 8 }).call, at({ lapsLeft: 40, theirStopIn: 8 }).horizon.source], ['defend', 'their stop']);
	assert.strictEqual(at({ lapsLeft: 40, theirStopIn: 7 }).call, 'safe');
	assert.strictEqual(at({ gapS: -8, theirGreenS: tight(151), lapsLeft: 7 }).call, 'out-of-reach');
});

test('paceCall: the horizon is the soonest of the three, and ties go to the finish, then our stop', () => {
	assert.deepStrictEqual(call({ lapsLeft: 12, ourStopIn: 5, theirStopIn: 9 }).horizon, { laps: 5, source: 'our stop' });
	assert.deepStrictEqual(call({ lapsLeft: 12, ourStopIn: 9, theirStopIn: 5 }).horizon, { laps: 5, source: 'their stop' });
	assert.strictEqual(call({ lapsLeft: 5, ourStopIn: 5, theirStopIn: 5 }).horizon.source, 'finish');
	assert.strictEqual(call({ lapsLeft: 9, ourStopIn: 5, theirStopIn: 5 }).horizon.source, 'our stop');
});

test('paceCall: one stop unknown leaves the others; none known, the catch alone decides and says so', () => {
	assert.deepStrictEqual(call({ lapsLeft: null, ourStopIn: 30, theirStopIn: null }).horizon, { laps: 30, source: 'our stop' });
	const none = call({ lapsLeft: null });
	assert.strictEqual(none.horizon, null);
	assert.strictEqual(none.call, 'defend');
	assert.ok(none.reasons.some((x) => /catch alone decides/.test(x)));
});

test('paceCall: a car a lap or more apart is lapped, with no call, whichever way', () => {
	[1, -1, 2].forEach((n) => {
		const p = call({ gapLaps: n });
		assert.deepStrictEqual([p.kind, p.call], ['lapped', null], String(n));
		assert.ok(/lap/.test(p.reasons[0]));
	});
});

test('paceCall: under 3 green laps in the stint for either car is settling, 3 is enough; no gap is unknown', () => {
	const two = [150, 150.1];
	const a = call({ ourGreenS: two }), b = call({ theirGreenS: two });
	[a, b].forEach((p) => { assert.deepStrictEqual([p.kind, p.call], ['settling', null]); assert.ok(/Settling/.test(p.reasons[0])); });
	assert.ok(/we have 2 green laps/.test(a.reasons[0]) && /they have 2 green laps/.test(b.reasons[0]));
	assert.notStrictEqual(call({ ourGreenS: [150, 150.1, 149.9], theirGreenS: [149, 149.1, 148.9] }).kind, 'settling');
	assert.strictEqual(FR.paceCall({ gapS: null }).kind, 'unknown');
	assert.strictEqual(FR.paceCall(null).call, null);
});

test('paceWindow: a tenth of the race, from 3 to 10 laps; the mean is over only that many laps', () => {
	assert.deepStrictEqual([18, 34, 35, 60, 100, 400].map((n) => FR.paceWindow(n)), [3, 3, 4, 6, 10, 10]);
	assert.strictEqual(FR.paceWindow(null), 10);
	// A 45-minute sprint (about 18 laps) judges on its last 3 laps; the same 8 laps would not make 10 in a long race.
	const old = [155, 155, 155, 155, 155, 155, 155];
	const ours = old.concat(tight(150, 3)), theirs = old.concat(tight(149, 3));
	const short = call({ raceLaps: 18, lapsLeft: 8, ourGreenS: ours, theirGreenS: theirs });
	assert.deepStrictEqual([short.window, short.kind, short.nOurs], [3, 'closing', 3], 'the 3 recent laps, not the old ones');
	const long = call({ raceLaps: 400, lapsLeft: 340, ourGreenS: ours, theirGreenS: theirs });
	assert.deepStrictEqual([long.window, long.nOurs], [10, 10]);
	assert.ok(long.kind !== 'closing', 'ten laps with the slow ones in them show no clear edge');
});

test('paceCall: the reasons state the window and race length, the rate with its error, the catch and the horizon', () => {
	const p = call({ raceLaps: 18, lapsLeft: 8, ourStopIn: 6 });
	assert.ok(/last 3 green laps of this stint \(short race, about 18 laps\)/.test(p.reasons.join('|')), p.reasons.join('|'));
	assert.ok(/1\.0 s\/lap ± \d\.\d quicker/.test(p.reasons[0]), p.reasons[0]);
	assert.ok(/they catch us in 8\.0 laps, after our stop in 6/.test(p.reasons.join('|')), p.reasons.join('|'));
	assert.ok(/before the flag in 8/.test(call({ lapsLeft: 8 }).reasons.join('|')));
	assert.ok(/race length not known/.test(call({ raceLaps: null, lapsLeft: null }).reasons.join('|')));
	assert.ok(call({ theirGreenS: tight(150) }).reasons[0].startsWith('Same pace'));
});

test('paceCallText: the chip words for each kind, with the lap the gap closes', () => {
	assert.strictEqual(FR.paceCallText(call({})), '▲ 1.0 s/lap faster · catches us L68');
	assert.strictEqual(FR.paceCallText(call({ theirGreenS: tight(151) })), '▼ 1.0 s/lap slower');
	assert.strictEqual(FR.paceCallText(call({ gapS: -8, theirGreenS: tight(151) })), '▼ 1.0 s/lap slower · we catch them L68');
	assert.strictEqual(FR.paceCallText(call({ gapS: -8 })), '▲ 1.0 s/lap faster');
	assert.strictEqual(FR.paceCallText(call({ theirGreenS: tight(150) })), '≈ same pace');
	assert.strictEqual(FR.paceCallText(call({ ourGreenS: [150] })), 'settling');
	assert.strictEqual(FR.paceCallText(call({ gapLaps: 1 })), '');
	assert.strictEqual(FR.paceCallText(null), '');
});

test('callOf: Push and Defend stand; otherwise the picture after everyone\'s stops can say Gains in the pits or Net rival', () => {
	const closing = call({}), safe = call({ lapsLeft: 5 }), outOfReach = call({ gapS: -8, theirGreenS: tight(151), lapsLeft: 5 });
	assert.strictEqual(FR.callOf(closing, -5, false).kind, 'defend', 'a catch in time outranks the picture after the stops');
	assert.strictEqual(FR.callOf(outOfReach, 3, true).kind, 'pit-gain');
	assert.strictEqual(FR.callOf(safe, -3, false).kind, 'net-rival');
	assert.strictEqual(FR.callOf(safe, 3, false).kind, 'safe');
	assert.strictEqual(FR.callOf(outOfReach, -3, true).kind, 'out-of-reach');
	assert.strictEqual(FR.callOf(call({ gapLaps: 1 }), -3, false), null, 'lapped: none');
	assert.strictEqual(FR.callOf(call({ gapS: -8, theirGreenS: tight(150) }), null, true), null, 'holding ahead: none');
});

// ── Battle rows on the real field ───────────────────────────────────────────

test('battle: the comparison set as rows (gap, pace, last lap, driver, stops, laps since stop) with a pace call each', () => {
	const s = FX.session(1, at(1, 66), { redMist: true });
	const set = ['129', '14', '25', '33'].filter((n) => s.byNumber(n));
	const b = FR.battle(s, '979', set, { lapsLeft: 100 });
	assert.strictEqual(b.source, 'redmist');
	assert.strictEqual(b.rows[0].us, true);
	b.rows.forEach((r) => assert.ok(!('trendS' in r) && !('trendLongS' in r) && !('chip' in r), 'one pace per row, from paceCall: #' + r.car));
	const r14 = b.rows.find((r) => r.car === '14');
	const us = raw(1, '979').find((x) => x.lap === 66), them = raw(1, '14').find((x) => x.lap === 66);
	near(r14.gapS, (them.totalMs - us.totalMs) / 1000, 1e-9);
	near(r14.lastS, them.lapMs / 1000, 1e-9);
	assert.strictEqual(r14.driver, 'Driver 14-' + FX.lapOf(1, '14', 66).driver.split('-')[1]);
	assert.deepStrictEqual([r14.stops, r14.sinceStop], [2, 66 - 45], '14 stopped at 25-26 and 44-45');
	b.rows.filter((r) => !r.us && r.callout).forEach((r) => assert.ok(FR.CALLOUTS[r.callout.kind], r.car + ' ' + r.callout.kind));
	assert.ok(/green racing laps/i.test(b.footnote) && b.footnote.includes(S.GREEN_LAPS_RULE));
	assert.ok(b.footnote.slice(1).every((x) => x.length <= 120) && b.footnote[0].length <= 200, 'the footnote is a short lead and bullets: ' + b.footnote.map((x) => x.length));
	assert.ok(FR.sourceItems('redmist').concat(FR.sourceItems('inferred')).every((x) => x.length <= 120));
});

// ── Cars closing ────────────────────────────────────────────────────────────

test('cars closing: who catches us within a lap, seconds to contact, red under 10 s and amber under 30 s', () => {
	// Race 1 as we cross the line at the end of lap 62: #14 (GTO, 7 s a lap quicker, about to lap us) crossed
	// 144 s before us, so it is its lap less 144 s behind us on the road: under a second.
	const t = at(1, 62);
	const s = FX.session(1, t, { redMist: true });
	const c = FR.closing(s, '979', t);
	const c14 = c.cars.find((x) => x.car === '14');
	const crossed14 = FX.raceTimeAt(1, '14', s.byNumber('14').laps);
	near(c14.roadS, (FR.laps(s, '14').greenMs - (t - crossed14)) / 1000, 1e-9);
	assert.ok(c14.roadS > 0 && c14.roadS < 1);
	assert.strictEqual(c14.level, 'amber');
	// A minute on, it has gone by: a car closing 7.5 s a lap from 0.8 s doesn't take 60 s.
	assert.ok(!FR.closing(s, '979', t + 60000).cars.some((x) => x.car === '14' && x.contactS > 30));
	assert.strictEqual(c.hidden, false);
	c.cars.forEach((x) => {
		assert.ok(x.lapsToContact <= 1 && x.lapsToContact >= 0, x.car + ' ' + x.lapsToContact);
		assert.ok(x.closingS > 0);
		assert.strictEqual(x.level, x.contactS < 10 ? 'red' : x.contactS < 30 ? 'amber' : null);
	});
	for (let i = 1; i < c.cars.length; i++) { assert.ok(c.cars[i - 1].contactS <= c.cars[i].contactS, 'soonest first'); }
});

test('cars closing: the road gap behind us from the line crossings', () => {
	// A car that crossed 3 s after us is 3 s behind on the road; one that crossed 10 s before us is its lap less 10 s behind.
	near(FR.roadBehindMs(100000, 103000, 120000), 3000);
	near(FR.roadBehindMs(100000, 90000, 120000), 110000);
});

test('cars closing: hidden under caution, Red Mist\'s Code 35 and Code 60 included (the caution lapFlag reads from its flag codes)', () => {
	const t = at(1, 60);
	const s = FX.session(1, t, { redMist: true });
	s.flag = 'Green';
	assert.strictEqual(FR.closing(s, '979', t + 5000).hidden, false, 'a green lap under green: shown');
	['Yellow', 'Code 35', 'Code 60'].forEach((f) => {
		s.flag = f;
		const c = FR.closing(s, '979', t + 5000);
		assert.strictEqual(c.hidden, true, f);
		assert.deepStrictEqual(c.cars, []);
	});
});

// ── Pit ghost ───────────────────────────────────────────────────────────────

test('pit ghost: rejoin position if we stop this lap is rmonitor.js\'s pitGhost with the sheet\'s pit loss', () => {
	const s = FX.session(1, at(1, 65), { redMist: true });
	const g = FR.ghost(s, '979', 75000, []);
	const want = R.pitGhost(s, '979', 75000);
	assert.strictEqual(g.now.position, want.position);
	assert.strictEqual(g.now.ahead.car.number, want.ahead.car.number);
	assert.strictEqual(g.afterDue, null, 'no rivals due: nothing in brackets');
});

test('pit ghost: the position once rivals due within 10 laps have stopped too', () => {
	const s = FX.session(1, at(1, 65), { redMist: true });
	const now = R.pitGhost(s, '979', 75000);
	// The car we'd rejoin behind is due in 4 laps and loses 70 s: it drops behind us.
	const rows = [{ car: now.ahead.car.number, stopsLeftEst: 3, stintLapsTypical: 24, lapsSinceStop: 20, stopLossS: 70 },
		{ car: '999', stopsLeftEst: 1, stintLapsTypical: 24, lapsSinceStop: 2, stopLossS: 70 }];
	const g = FR.ghost(s, '979', 75000, rows);
	assert.deepStrictEqual(g.afterDue.due, [now.ahead.car.number]);
	assert.strictEqual(g.afterDue.position, now.position - 1);
	assert.strictEqual(s.byNumber(now.ahead.car.number).totalMs, FX.raceTimeAt(1, now.ahead.car.number, s.byNumber(now.ahead.car.number).laps), 'the session is left as it was');
});

test('pit ghost: carries every class car\'s gap to us, and the due cars\' stop loss, for the strip', () => {
	const s = FX.session(1, at(1, 65), { redMist: true });
	const now = R.pitGhost(s, '979', 75000);
	assert.ok(now.rel.length > 5 && now.rel.length <= s.order(s.byNumber('979').classId).length - 1, 'class cars with a time');
	assert.strictEqual(now.rel.filter((r) => r.gapMs <= 75000).length + 1, now.position, 'the strip\'s count at the ghost is pitGhost\'s place');
	const rows = [{ car: now.ahead.car.number, stopsLeftEst: 3, stintLapsTypical: 24, lapsSinceStop: 20, stopLossS: 70 }];
	const g = FR.ghost(s, '979', 75000, rows);
	assert.deepStrictEqual(g.afterDue.lossMs, { [now.ahead.car.number]: 70000 });
	const PG = require('../public/js/pit-ghost-core.js');
	assert.strictEqual(PG.placeFor(g.now.rel, 75000), now.position, 'the ghost\'s place from the strip\'s own numbers is pitGhost\'s');
});

test('Race 2 too: laps, a gap series and the ghost work on the other race\'s field', () => {
	const s = FX.session(2, at(2, 50), { redMist: true });
	const L = FR.laps(s, '979');
	assert.deepStrictEqual(L.stops.map((x) => x.lap), [12, 40]);
	const us = s.byNumber('979');
	const rival = s.order(us.classId).find((c) => c !== us);
	assert.ok(FR.gapSeries(s, '979', rival.number).points.length >= 45);
	assert.ok(FR.ghost(s, '979', 75000, []).now.position >= 1);
});

// ── Stints ──────────────────────────────────────────────────────────────────

test('stints: a stint ends on the lap holding its stop (the last of the laps Red Mist marks for it, the sheet\'s pit row); laps, driver, green pace and the fall-off over it (Red Mist)', () => {
	const s = FX.session(1, at(1, 72), { redMist: true });
	const L = FR.laps(s, '979');
	const st = FR.stints(L);
	assert.deepStrictEqual(st.map((x) => [x.n, x.from, x.to, x.laps, x.complete]), [[1, 1, 25, 25, true], [2, 26, 48, 23, true], [3, 49, 70, 22, true], [4, 71, 72, 2, false]]);
	assert.deepStrictEqual(L.stops.map((x) => [x.lap, x.lastLap]), [[24, 25], [47, 48], [70, 70]], 'two stops marked on two laps: the first ends in the pit lane, the second holds the stop');
	assert.deepStrictEqual(st.map((x) => x.driver), ['Driver 979-1', 'Driver 979-1', 'Driver 979-2', 'Driver 979-2']);
	const greens = (x) => L.laps.filter((l) => l.green && l.lap >= x.from && l.lap <= x.to).map((l) => l.lapMs);
	st.forEach((x) => { assert.strictEqual(x.greenLaps, greens(x).length); assert.strictEqual(x.greenMs, greens(x).length ? S.median(greens(x)) : null); });
	st.slice(0, 3).forEach((x) => assert.ok(x.falloffMsPerLap !== null && Math.abs(x.falloffMsPerLap) < 300, 'a real stint drifts by well under 0.3 s a lap: ' + x.falloffMsPerLap));
	assert.strictEqual(st[3].falloffMsPerLap, null, 'too few green laps to say');
});

test('stints (pure): fall-off is the median slope between the stint\'s green laps; pit, caution and out-laps left out; one odd lap barely moves it', () => {
	const lap = (n, ms, green, extra) => Object.assign({ lap: n, lapMs: ms, green, pit: false, driver: n <= 10 ? 'A' : 'B' }, extra);
	const L = { laps: [], stops: [{ lap: 10, lastLap: 10 }] };
	for (let n = 1; n <= 10; n++) { L.laps.push(lap(n, 150000 + n * 200, n !== 1 && n !== 10 && n !== 5, n === 10 ? { pit: true } : {})); }
	L.laps[4].lapMs = 240000;   // a caution lap: not green, not in the slope
	for (let n = 11; n <= 16; n++) { L.laps.push(lap(n, 152000 - (n - 11) * 100, n !== 11)); }
	const st = FR.stints(L);
	assert.deepStrictEqual(st.map((x) => [x.from, x.to, x.driver, x.complete]), [[1, 10, 'A', true], [11, 16, 'B', false]]);
	near(st[0].falloffMsPerLap, 200);
	near(st[1].falloffMsPerLap, -100);
	L.laps[1].lapMs = 210000;   // lap 2 well off the pace (a start, traffic) yet counted green
	near(FR.stints(L)[0].falloffMsPerLap, 200, 60);
	assert.deepStrictEqual(FR.stints(null), []);
});

test('stint table: our car first, then the comparison set in its order, each car\'s stints; unknown cars left out', () => {
	const s = FX.session(1, at(1, 72), { redMist: true });
	const t = FR.stintTable(s, '979', ['25', 'nope', '10']);
	assert.deepStrictEqual(t.map((x) => [x.car, x.us]), [['979', true], ['25', false], ['10', false]]);
	t.forEach((x) => assert.deepStrictEqual(x.stints, FR.stints(FR.laps(s, x.car))));
	assert.strictEqual(t[1].cls, 'GTO');
	assert.deepStrictEqual(FR.stintTable(s, '979', ['979']).map((x) => x.car), ['979'], 'our car once');
});

// ── Pit cycle ───────────────────────────────────────────────────────────────

test('pit cycle: ours from the sheet\'s stop window; theirs from their longest tank so far, floored by the class\'s; each on one race-time line', () => {
	const s = FX.session(1, at(1, 66), { redMist: true });
	const rows = FR.pitCycle(s, '979', ['25', '10'], { earliest: 68, latest: 72 });
	assert.deepStrictEqual(rows.map((r) => r.car), ['979', '25', '10']);
	assert.deepStrictEqual([rows[0].open, rows[0].close, rows[0].basis], [68, 72, 'fuel']);
	const them = rows[1];
	assert.strictEqual(them.basis, 'stints');
	assert.ok(them.open <= them.close && them.close >= them.laps);
	assert.strictEqual(them.sinceStop, FR.laps(s, '25').sinceStop);
	const car = s.byNumber('25'), pace = FR.laps(s, '25').greenMs;
	near(them.startMs, car.totalMs + (them.open - car.laps) * pace);
	near(them.endMs, car.totalMs + (them.close - car.laps + 1) * pace);
	assert.strictEqual(FR.pitCycle(s, '979', [], null)[0].basis, 'class', 'no stop window on the sheet, and our one stop was under a caution: ours from the class range');
	const early = FX.session(1, at(1, 12), { redMist: true });
	assert.strictEqual(FR.pitCycle(early, '979', ['25'], null)[1].why, 'No full tank seen yet.');
});

test('pit cycle against the stops cars made (Red Mist), 10 laps into each stint, class GTO', () => {
	const score = (race) => {
		const doc = FX.load(race);
		const out = { n: 0, inWindow: 0, byClose: 0 };
		doc.cars.filter((c) => c.cls === 'GTO').forEach((c) => {
			const pits = c.laps.filter((l) => l[3] && l[0] > 1).map((l) => l[0]);
			const stops = pits.filter((p, i) => i === 0 || pits[i - 1] !== p - 1);
			stops.forEach((lap, i) => {
				const next = stops[i + 1];
				const t = next && lap + 10 < next ? FX.raceTimeAt(race, c.n, lap + 10) : null;
				if (t === null) { return; }
				const row = FR.pitCycle(FX.session(race, t, { redMist: true }), c.n === '979' ? '1' : '979', [c.n]).find((r) => r.car === c.n);
				if (!row || row.close === null) { return; }
				out.n++;
				if (next <= row.close + 1) { out.byClose++; if (next >= row.open - 1) { out.inWindow++; } }
			});
		});
		return out;
	};
	const r1 = score(1), r2 = score(2);
	console.log('  pit cycle: Race 1 ' + r1.inWindow + '/' + r1.n + ' stopped in the window, ' + r1.byClose + ' by its close; Race 2 ' + r2.inWindow + '/' + r2.n + ', ' + r2.byClose);
	// Measured: Race 1 74/155 in the window and 129 by its close, Race 2 58/87 and 72. Opening every window at the car's
	// shortest stint, caution stops included, gives 78/155 and 56/117 in; a one-lap window at the class range, 43 and 9.
	assert.ok(r1.inWindow >= 74 && r1.byClose >= 129 && r2.inWindow >= 58 && r2.byClose >= 72);
});

// ── Head-to-head ────────────────────────────────────────────────────────────

test('head-to-head: each lap side by side, the delta and the running gap, with stint and driver (Race 1, #979 vs #25)', () => {
	const s = FX.session(1, at(1, 72), { redMist: true });
	const h = FR.headToHead(s, '979', '25');
	const r = (n) => h.rows.find((x) => x.lap === n);
	const ours = (n) => FX.lapOf(1, '979', n), theirs = (n) => FX.lapOf(1, '25', n);
	assert.strictEqual(h.rows[0].lap, 1);
	[30, 60, 66].forEach((n) => {
		assert.strictEqual(r(n).us.lapMs, ours(n).lapMs);
		assert.strictEqual(r(n).them.lapMs, theirs(n).lapMs);
		assert.strictEqual(r(n).deltaMs, theirs(n).lapMs - ours(n).lapMs, 'delta: theirs minus ours, + we were quicker');
		assert.strictEqual(r(n).gapMs, theirs(n).totalMs - ours(n).totalMs, 'gap: their race time minus ours, + behind us');
	});
	assert.deepStrictEqual([r(60).us.stint, r(60).us.driver, r(20).us.stint], [3, 'Driver 979-2', 1]);
	assert.deepStrictEqual([r(17).them.pit, r(18).them.stint, r(16).them.stint], [true, 2, 1], '#25 stopped on lap 17');
	const both = h.rows.filter((x) => x.us.green && x.them.green);
	assert.strictEqual(h.greenLaps, both.length);
	near(h.meanGreenDeltaMs, both.reduce((a, x) => a + x.deltaMs, 0) / both.length);
	assert.strictEqual(h.source, 'redmist');
});

test('head-to-head: Race Monitor only, no drivers; unknown or same car, nothing', () => {
	const s = FX.session(1, at(1, 72));
	const h = FR.headToHead(s, '979', '25');
	assert.ok(h.rows.length >= 70 && h.rows.every((x) => x.us.driver === null));
	assert.strictEqual(h.source, 'inferred');
	assert.deepStrictEqual(FR.headToHead(s, '979', '979').rows, []);
	assert.deepStrictEqual(FR.headToHead(s, '979', 'nope').rows, []);
});

test('catch points: where on the lap each closing car reaches us, at our green pace from where we are now', () => {
	const t = at(1, 62) + 5000;
	const s = FX.session(1, t, { gps: true });
	const c = FR.closing(s, '979', t);
	assert.ok(c.cars.length >= 1 && c.ourPaceMs > 0);
	const p = FR.catchPoints(s, '979', t, 0.13);
	assert.deepStrictEqual([p.hidden, p.from, p.ourFrac], [false, 'gps', 0.13]);
	assert.deepStrictEqual(p.points.map((x) => [x.car, x.level, x.contactS]), c.cars.map((x) => [x.car, x.level, x.contactS]));
	p.points.forEach((x, i) => near(x.frac, (0.13 + c.cars[i].contactS * 1000 / c.ourPaceMs) % 1, 1e-9));
	// Round past the line.
	const wrap = FR.catchPoints(s, '979', t, 0.98).points[0];
	near(wrap.frac, (0.98 + c.cars[0].contactS * 1000 / c.ourPaceMs) % 1, 1e-9);
	assert.ok(wrap.frac >= 0 && wrap.frac < 1);
	// No fix for us: where timing puts us, the time since our last crossing over our pace.
	const tp = FR.catchPoints(s, '979', t, null);
	assert.strictEqual(tp.from, 'timing');
	near(tp.ourFrac, 5000 / c.ourPaceMs, 1e-9);
	near(tp.points[0].frac, (5000 + c.cars[0].contactS * 1000) / c.ourPaceMs % 1, 1e-9);
});

test('catch points: none under a caution, nor when nobody closes', () => {
	const t = at(1, 62) + 5000;
	const s = FX.session(1, t, { gps: true });
	s.flag = 'Yellow';
	const y = FR.catchPoints(s, '979', t, 0.1);
	assert.deepStrictEqual([y.hidden, y.points], [true, []]);
	assert.match(y.why, /Caution/);
	s.flag = 'Green';
	assert.deepStrictEqual(FR.catchPoints(s, '14', t, 0.1).points.filter((x) => x.car === '979'), [], 'nobody slower catches the quicker car');
});

// ── Crossing order ─────────────────────────────────────────────────────────

/**
 * Overall (or in-class) position as a car finished a lap: 1 + the cars that had finished that lap before it,
 * that is, finished it or any later lap before then (the fixture holds other classes' laps for part of the race only).
 */
function posAt(race, car, lap, cls) {
	const doc = FX.load(race);
	const me = doc.cars.find((c) => c.n === car);
	const T = me.laps.find((l) => l[0] === lap)[1];
	return 1 + doc.cars.filter((c) => c.n !== car && (!cls || c.cls === me.cls) && c.laps.some((l) => l[0] >= lap && l[1] < T)).length;
}

test('crossing order: the last line crossings across the field, newest first, each with its position then and the change on the lap', () => {
	const t = at(1, 62) + 5000;
	const s = FX.session(1, t, { redMist: true });
	const o = FR.crossingOrder(s, '979', ['14', '25'], 30);
	assert.strictEqual(o.rows.length, 30);
	for (let i = 1; i < o.rows.length; i++) { assert.ok(o.rows[i - 1].totalMs >= o.rows[i].totalMs, 'newest first'); }
	assert.ok(o.rows.every((r) => r.totalMs <= t));
	// The newest crossing: nobody has crossed since, so its position is the car's position now.
	const top = o.rows[0];
	assert.strictEqual(top.position, s.byNumber(top.car).position);
	o.rows.forEach((r) => {
		assert.strictEqual(r.position, posAt(1, r.car, r.lap), '#' + r.car + ' lap ' + r.lap);
		assert.strictEqual(r.classPosition, posAt(1, r.car, r.lap, true), '#' + r.car + ' lap ' + r.lap + ' in class');
		assert.strictEqual(r.change, r.lap > 1 ? posAt(1, r.car, r.lap - 1) - r.position : null);
		assert.strictEqual(r.classChange, r.lap > 1 ? posAt(1, r.car, r.lap - 1, true) - r.classPosition : null);
	});
	assert.ok(o.rows.some((r) => r.change !== 0), 'positions move');
	const r979 = o.rows.find((r) => r.car === '979');
	assert.deepStrictEqual([r979.role, r979.lap, r979.cls], ['us', 62, 'GTO']);
	const r14 = o.rows.find((r) => r.car === '14');
	assert.strictEqual(r14.role, 'set');
	assert.ok(o.rows.filter((r) => r.role === 'other').length > 20);
	near(r979.lapMs, FX.lapOf(1, '979', 62).lapMs, 0);
});

test('crossing order: a lap through the pit lane is marked (Red Mist, or inferred from Race Monitor)', () => {
	const t = at(1, 70) + 500;
	const top = FR.crossingOrder(FX.session(1, t, { redMist: true }), '979', [], 5).rows.find((r) => r.car === '979');
	assert.deepStrictEqual([top.lap, top.pit], [70, true]);
	const rm = FR.crossingOrder(FX.session(1, t), '979', [], 5).rows.find((r) => r.car === '979');
	assert.deepStrictEqual([rm.lap, rm.pit, rm.source], [70, true, 'inferred']);
	assert.strictEqual(FR.crossingOrder(FX.session(1, t), '979', [], 5).source, 'inferred');
});

test('crossing order: no crossings yet, nothing', () => {
	const o = FR.crossingOrder(FX.session(1, 1000), '979', [], 10);
	assert.deepStrictEqual(o.rows, []);
});

// ── Field map (Red Mist GPS) ───────────────────────────────────────────────

const MAP_AT = 11125326;   // Race 1, every class running, eight cars in a stop

test('field map: hidden with Race Monitor alone, which sends no GPS', () => {
	const m = FR.fieldMap(FX.session(1, MAP_AT), '979', ['25']);
	assert.strictEqual(m.hidden, true);
	assert.match(m.why, /no GPS/i);
	assert.match(m.why, /Race Monitor/);
	assert.deepStrictEqual(m.cars, []);
});

test('field map: every car with a GPS fix, our car, the comparison set and the rest, our class first', () => {
	const s = FX.session(1, MAP_AT, { gps: true });
	const set = ['25', '117', '246'];
	const m = FR.fieldMap(s, '979', set);
	assert.strictEqual(m.hidden, false);
	const withFix = Object.values(s.cars).filter((c) => c.lat !== null);
	assert.strictEqual(m.cars.length, withFix.length);
	const role = (n) => m.cars.find((c) => c.car === n).role;
	assert.deepStrictEqual(['979', '25', '117', '246', '10'].map(role), ['us', 'set', 'set', 'set', 'other']);
	assert.strictEqual(m.cars[m.cars.length - 1].car, '979', 'our car drawn last, on top');
	const roles = m.cars.map((c) => c.role);
	assert.ok(roles.lastIndexOf('other') < roles.indexOf('set'), 'the set over the rest');
	assert.strictEqual(m.classes[0].id, s.byNumber('979').classId, 'our class first');
	assert.deepStrictEqual(m.classes.map((c) => c.index), m.classes.map((c, i) => i));
	m.cars.forEach((c) => assert.strictEqual(c.classIndex, m.classes.find((k) => k.id === c.classId).index));
	assert.deepStrictEqual(m.noGps.sort(), Object.values(s.cars).filter((c) => c.lat === null).map((c) => c.number).sort());
	const us = m.cars.find((c) => c.car === '979');
	near(us.lat, s.byNumber('979').lat); near(us.lon, s.byNumber('979').lon);
});

test('field map: the pit lane, by Red Mist\'s pit phase, cars in it marked on the map and listed', () => {
	const s = FX.session(1, MAP_AT, { gps: true });
	const m = FR.fieldMap(s, '979', ['117']);
	const inPit = Object.values(s.cars).filter((c) => c.inPit).map((c) => c.number).sort();
	assert.ok(inPit.length >= 3);
	assert.deepStrictEqual(m.pitLane.map((p) => p.car).sort(), inPit);
	assert.deepStrictEqual(m.pitLane.find((p) => p.car === '117'), { car: '117', phase: 'in box', role: 'set' });
	assert.strictEqual(m.cars.find((c) => c.car === '117').pit, 'in box');
	assert.strictEqual(m.cars.find((c) => c.car === '979').pit, null);
	// Out of the lane: "exited" and no in-pit flag; in the pit with no phase: "in pit".
	s.byNumber('117').inPit = false; s.byNumber('117').pitPhase = 'exited';
	s.byNumber('25').inPit = true; s.byNumber('25').pitPhase = '';
	const m2 = FR.fieldMap(s, '979', ['117']);
	assert.strictEqual(m2.cars.find((c) => c.car === '117').pit, null);
	assert.strictEqual(m2.cars.find((c) => c.car === '25').pit, 'in pit');
});

test('field map: a fix at 0,0 or not a number is no fix; a stale car is marked', () => {
	const s = FX.session(1, MAP_AT, { gps: true });
	s.byNumber('25').lat = 0; s.byNumber('25').lon = 0;
	s.byNumber('10').lat = NaN;
	s.byNumber('117').stale = true;
	const m = FR.fieldMap(s, '979', []);
	assert.ok(m.noGps.includes('25') && m.noGps.includes('10'));
	assert.ok(!m.cars.some((c) => c.car === '25' || c.car === '10'));
	assert.strictEqual(m.cars.find((c) => c.car === '117').stale, true);
	assert.strictEqual(m.cars.find((c) => c.car === '979').stale, false);
});

// ── Driver report ───────────────────────────────────────────────────────────

// Oracles: written out here from the lap list, not through field-race.js.
const sorted = (xs) => xs.slice().sort((a, b) => a - b);
const quart = (xs, q) => { const v = sorted(xs); const h = (v.length - 1) * q; const lo = Math.floor(h); return v[lo] + (h - lo) * ((v[lo + 1] === undefined ? v[lo] : v[lo + 1]) - v[lo]); };
const best5 = (ls) => {
	let best = null;
	for (let i = 0; i + 4 < ls.length; i++) {
		const w = ls.slice(i, i + 5);
		if (w[4].lap - w[0].lap === 4 && w.every((x) => x.green)) { const m = w.reduce((a, x) => a + x.lapMs, 0) / 5; if (best === null || m < best) { best = m; } }
	}
	return best;
};

test('driverReport: per driver of our car, from its laps: green median, best 5-lap average, IQR, stints (Race 1)', () => {
	const s = FX.session(1, at(1, 167), { redMist: true });
	const L = FR.laps(s, '979');
	const r = FR.driverReport(L, s, '979');
	const names = [...new Set(L.laps.map((x) => x.driver).filter(Boolean))].sort();
	assert.deepStrictEqual(r.drivers.map((d) => d.driver).sort(), names);
	assert.strictEqual(r.drivers.reduce((a, d) => a + d.laps, 0), L.laps.filter((x) => x.driver).length, 'every lap with a driver is someone\'s');
	const st = FR.stints(L);
	r.drivers.forEach((d) => {
		const mine = L.laps.filter((x) => x.driver === d.driver);
		const g = mine.filter((x) => x.green).map((x) => x.lapMs);
		assert.strictEqual(d.greenLaps, g.length, d.driver);
		assert.strictEqual(d.greenMs, S.median(g), d.driver + ' green median');
		near(d.iqrMs, quart(g, 0.75) - quart(g, 0.25), 1e-6, d.driver + ' IQR');
		near(d.best5Ms, best5(mine), 1e-6, d.driver + ' best 5');
		assert.ok(d.best5Ms < d.greenMs, d.driver + ': a best 5-lap run is quicker than the median');
		assert.strictEqual(d.driveMs, mine.reduce((a, x) => a + x.lapMs, 0));
		assert.strictEqual(d.stints, st.filter((x) => x.driver === d.driver).length);
		const fo = st.filter((x) => x.driver === d.driver && x.falloffMsPerLap !== null).map((x) => x.falloffMsPerLap);
		assert.strictEqual(d.falloffMsPerLap, fo.length ? S.median(fo) : null, d.driver + ' fall-off');
	});
	assert.strictEqual(r.drivers.length, 3);
	assert.strictEqual(r.drivers.reduce((a, d) => a + d.stints, 0), st.length);
});

test('driverReport: Pit in and Pit out are the time a green-flag stop lost against the driver\'s own green pace (Race 1)', () => {
	const s = FX.session(1, at(1, 167), { redMist: true });
	const L = FR.laps(s, '979');
	// Race 1's six stops end on laps 25, 48, 70, 96, 119 and 145. All but lap 96 have a caution on the stop or its out-lap
	// (lap 96 G, out-lap 97 G, both Driver 979-3's), so 96 is the only green-flag stop.
	assert.deepStrictEqual(L.stops.map((p) => p.lastLap), [25, 48, 70, 96, 119, 145]);
	assert.deepStrictEqual([FX.lapOf(1, '979', 96).lapMs, FX.lapOf(1, '979', 97).lapMs], [352414, 150600]);
	const r = FR.driverReport(L, s, '979');
	const d3 = r.drivers.find((d) => d.driver === 'Driver 979-3');
	assert.strictEqual(d3.greenMs, 149677.5, 'Driver 979-3\'s 30 green laps');
	// In: 352414 − 149677.5; out: 150600 − 149677.5.
	assert.deepStrictEqual([d3.inLaps, d3.inLapMs, d3.inLossMs, d3.outLaps, d3.outLapMs, d3.outLossMs], [1, 352414, 202736.5, 1, 150600, 922.5]);
	r.drivers.filter((d) => d !== d3).forEach((d) => {
		assert.deepStrictEqual([d.inLaps, d.inLossMs, d.outLaps, d.outLossMs], [0, null, 0, null], d.driver + ': every stop of theirs had a caution');
	});
	// The car row takes each lap against its own driver's pace, not the car's median green lap.
	assert.notStrictEqual(r.car.greenMs, d3.greenMs);
	assert.deepStrictEqual([r.car.inLaps, r.car.inLossMs, r.car.outLaps, r.car.outLossMs], [1, 202736.5, 1, 922.5]);
});

test('driverReport: the class reference is the median of the class\'s 5 quickest green paces, each car worked out the same way as our drivers', () => {
	[[1, 167], [2, 119]].forEach(([race, lap]) => {
		const s = FX.session(race, at(race, lap), { redMist: true });
		const r = FR.driverReport(FR.laps(s, '979'), s, '979');
		const paces = FX.load(race).cars.filter((c) => c.cls === 'GTO').map((c) => {
			const g = FR.laps(s, c.n).laps.filter((x) => x.green).map((x) => x.lapMs);
			return { car: c.n, ms: g.length >= 10 ? S.median(g) : null };
		}).filter((x) => x.ms !== null).sort((a, b) => a.ms - b.ms).slice(0, 5);
		assert.strictEqual(r.classRef.cls, 'GTO');
		assert.deepStrictEqual(r.classRef.cars, paces.map((x) => x.car), 'race ' + race + ' top 5');
		assert.strictEqual(r.classRef.greenMs, S.median(paces.map((x) => x.ms)));
		const one = FR.driverReport(FR.laps(s, paces[0].car), s, paces[0].car).car;
		assert.strictEqual(one.greenMs, paces[0].ms, 'a car\'s row is the same sums as a driver\'s');
		const cars = paces.map((p) => FR.driverReport(FR.laps(s, p.car), s, p.car).car);
		const losses = cars.map((c) => c.inLossMs).filter((x) => x !== null);
		assert.strictEqual(r.classRef.inLossMs, losses.length ? S.median(losses) : null, 'race ' + race + ': Pit in over the cars that have one');
		assert.strictEqual(r.classRef.inLaps, cars.reduce((a, c) => a + c.inLaps, 0), 'race ' + race + ': the stops behind it, every car\'s');
		if (race === 2) { assert.ok(losses.length > 0 && r.classRef.inLaps > 0, 'race 2: some class car made a green-flag stop'); }
		assert.ok(r.classRef.best5Ms < r.classRef.greenMs && r.classRef.iqrMs > 0);
		assert.ok(r.car.greenMs > r.classRef.greenMs, 'race ' + race + ': 979 is slower than the class\'s quickest');
	});
});

test('driverReport: without a session no class reference; a driver with few green laps has no IQR or best 5', () => {
	const lap = (n, ms, d, extra) => Object.assign({ lap: n, lapMs: ms, pit: false, afterPit: false, flag: 'G', green: n !== 1, driver: d }, extra);
	const L = { laps: [lap(1, 200000, 'a'), lap(2, 150000, 'a'), lap(3, 151000, 'a'), lap(4, 180000, 'a', { pit: true, green: false }),
		lap(5, 170000, 'b', { afterPit: true, green: false }), lap(6, 149000, 'b'), lap(7, 149500, 'b'), lap(8, 150500, 'b'), lap(9, 148000, 'b'), lap(10, 151000, 'b')],
		stops: [{ lap: 4, lastLap: 4 }] };
	const r = FR.driverReport(L, null, '979');
	assert.strictEqual(r.classRef, null);
	const [a, b] = r.drivers;
	assert.deepStrictEqual([a.driver, a.laps, a.greenLaps, a.iqrMs, a.best5Ms, a.inLaps, a.inLapMs, a.outLaps], ['a', 4, 2, null, null, 1, 180000, 0]);
	assert.deepStrictEqual([b.driver, b.laps, b.greenLaps, b.best5Ms, b.outLapMs, b.stints], ['b', 6, 5, (149000 + 149500 + 150500 + 148000 + 151000) / 5, 170000, 1]);
	// The stop changes driver: a's in-lap against a's pace (median of 150000, 151000), b's out-lap against b's (149500).
	assert.deepStrictEqual([a.inLossMs, a.outLossMs, b.inLossMs, b.outLossMs], [180000 - 150500, null, null, 170000 - 149500]);
	assert.deepStrictEqual([r.car.inLossMs, r.car.outLossMs], [29500, 20500], 'the car row too, not against the car\'s median of 150000');
	// A caution on the out-lap makes it a caution stop: no Pit in or Pit out for anyone.
	const yellow = FR.driverReport({ laps: L.laps.map((x) => (x.lap === 5 ? Object.assign({}, x, { flag: 'GY' }) : x)), stops: L.stops }, null, '979');
	assert.deepStrictEqual([yellow.car.inLaps, yellow.car.inLossMs, yellow.car.outLaps, yellow.car.outLossMs, yellow.drivers[0].inLossMs], [0, null, 0, null, null]);
	const yellowIn = FR.driverReport({ laps: L.laps.map((x) => (x.lap === 4 ? Object.assign({}, x, { flag: 'Y' }) : x)), stops: L.stops }, null, '979');
	assert.deepStrictEqual([yellowIn.car.inLaps, yellowIn.car.outLaps], [0, 0], 'a caution on the pit lap');
	near(b.iqrMs, 150500 - 149000, 1e-6, 'IQR of 148000, 149000, 149500, 150500, 151000');
	assert.ok(b.falloffMsPerLap !== null && a.falloffMsPerLap === null, 'fall-off needs 5 green laps in a stint');
});

test('driverReport: another car\'s driver is worked out as ours are (Race 1, #282\'s Driver 282-3)', () => {
	const s = FX.session(1, at(1, 167), { redMist: true });
	const d = FR.otherDriver(s, '282', 'Driver 282-3');
	// 66 laps, 46 green; the middle two green laps 144478 and 144630.
	assert.deepStrictEqual([d.driver, d.car, d.laps, d.greenLaps, d.greenMs], ['Driver 282-3', '282', 66, 46, 144554]);
	// #282's stops end on 72, 105, 106, 125, 137 and 141. Only 106 (G) with out-lap 107 (G) runs green; it is Driver 282-3's.
	// In: 264209 − 144554. Out: 150455 − 144554.
	assert.deepStrictEqual([d.inLaps, d.inLapMs, d.inLossMs, d.outLaps, d.outLapMs, d.outLossMs], [1, 264209, 119655, 1, 150455, 5901]);
	assert.strictEqual(FR.otherDriver(s, '282', 'Driver 979-1'), null, 'a driver of another car');
	assert.strictEqual(FR.otherDriver(s, '999', 'Driver 282-3'), null, 'a car not in the session: no data, no error');
	assert.strictEqual(FR.otherDriver(null, '282', 'Driver 282-3'), null, 'no live timing');
});

test('driverChoices: other cars\' drivers where the timing names them, in running order; never our car', () => {
	const s = FX.session(1, at(1, 167), { redMist: true });
	const ch = FR.driverChoices(s, '979');
	assert.deepStrictEqual(ch.find((c) => c.car === '282'), { car: '282', cls: 'GTO', drivers: ['Driver 282-1', 'Driver 282-2', 'Driver 282-3'] });
	assert.ok(!ch.some((c) => c.car === '979'), 'our car is the report\'s own rows');
	assert.ok(!ch.some((c) => c.car === '2'), '#2 has no laps');
	assert.deepStrictEqual(ch.map((c) => c.car), s.order().map((c) => String(c.number)).filter((n) => n !== '979' && n !== '2'));
	// Race Monitor alone names no drivers: nothing to pick.
	assert.deepStrictEqual(FR.driverChoices(FX.session(1, at(1, 167)), '979'), []);
	assert.deepStrictEqual(FR.driverChoices(null, '979'), []);
});

test('sheetLaps: the run sheet\'s rows as lap records: pace rows out, the lap after a stop is an out-lap, the shared green rule, the driver who drove it', () => {
	const rows = [
		{ isPace: true, raceLap: 0, flag: 'P', lap_ms: 180000, driver_person_id: 'p1', isPit: false },
		{ raceLap: 1, flag: 'G', lap_ms: 200000, driver_person_id: 'p1', isPit: false },
		{ raceLap: 2, flag: 'G', lap_ms: 150000, driver_person_id: 'p1', isPit: false },
		{ raceLap: 3, flag: 'GY', lap_ms: 240000, driver_person_id: 'p1', isPit: true },
		{ raceLap: 4, flag: 'G', lap_ms: 170000, driver_person_id: 'p2', isPit: false },
		{ raceLap: 5, flag: 'G', lap_ms: 149000, driver_person_id: 'p2', isPit: false, excluded: true },
		{ raceLap: 6, flag: 'G', lap_ms: 149000, driver_person_id: 'p2', isPit: false },
		{ raceLap: 7, flag: 'G', lap_ms: null, driver_person_id: 'p2', isPit: false, predicted: true }
	];
	const L = FR.sheetLaps(rows);
	assert.deepStrictEqual(L.laps.map((x) => [x.lap, x.driver, x.pit, x.afterPit, x.green]),
		[[1, 'p1', false, false, false], [2, 'p1', false, false, true], [3, 'p1', true, false, false], [4, 'p2', false, true, false], [5, 'p2', false, false, false], [6, 'p2', false, false, true]]);
	assert.deepStrictEqual(L.stops, [{ lap: 3, lastLap: 3 }]);
});

test('sheetLaps: a stop logged on two pit rows in a row is one stop, its in-lap the second; the driver report counts one stint break', () => {
	const row = (n, ms, pit, d) => ({ raceLap: n, flag: 'G', lap_ms: ms, driver_person_id: d, isPit: pit });
	const rows = [row(1, 200000, false, 'a'), row(2, 150000, false, 'a'), row(3, 150500, false, 'a'), row(4, 160000, true, 'a'), row(5, 260000, true, 'b'),
		row(6, 170000, false, 'b'), row(7, 149000, false, 'b')];
	const L = FR.sheetLaps(rows);
	assert.deepStrictEqual(L.stops, [{ lap: 4, lastLap: 5 }]);
	assert.deepStrictEqual(FR.stints(L).map((x) => [x.from, x.to]), [[1, 5], [6, 7]]);
	const r = FR.driverReport(L, null, '');
	assert.deepStrictEqual([r.car.inLaps, r.car.inLapMs, r.car.outLaps, r.car.outLapMs], [1, 260000, 1, 170000]);
	// Both laps are b's: against b's one green lap, 149000.
	assert.deepStrictEqual([r.car.inLossMs, r.car.outLossMs], [111000, 21000]);
});


// ── Pace calls on the real field ──

test('battle: calls on the real field, with the stop horizon from the stop window and never 0 while a window is open', () => {
	// Race 1 as we cross the line at lap 34: #91 is 5.4 s behind and 1.8 s/lap quicker, #14 is 32 s ahead and quicker, #92 is 39 s ahead on our pace.
	const s = FX.session(1, at(1, 34), { redMist: true });
	const ctx = { lapsLeft: 78, raceLaps: 112, rivals: [] };
	const rows = (o) => FR.battle(s, '979', ['91', '14', '92'], Object.assign({}, ctx, o)).rows.filter((r) => !r.us);
	const by = (rs, n) => rs.find((r) => r.car === n);
	const none = rows({});
	// #91's two stops (laps 8 and 24-26) were both under a caution, so it has no tank of its own: its window is the
	// class range, laps 50 to 50 (17 laps on). Ours is too, 15 laps on, and comes first.
	assert.deepStrictEqual([by(none, '91').pace.kind, by(none, '91').pace.call, by(none, '91').callout.kind], ['closing', 'defend', 'defend']);
	assert.deepStrictEqual(by(none, '91').pace.horizon, { laps: 15, source: 'our stop' }, 'no sheet window: our stop from the class range');
	near(by(none, '91').pace.catchLaps, 2.95, 0.01);
	assert.deepStrictEqual([by(none, '14').pace.kind, by(none, '14').pace.call], ['pulling-away', 'out-of-reach']);
	assert.deepStrictEqual([by(none, '92').pace.kind, by(none, '92').pace.call, by(none, '92').callout], ['holding', null, null]);
	// The sheet's window already open (laps 30 to 40, we are on 34): the horizon is its close, 6 laps, not 0.
	const open = rows({ ourWindow: { earliest: 30, latest: 40 } });
	assert.deepStrictEqual([by(open, '91').pace.call, by(open, '91').pace.horizon], ['defend', { laps: 6, source: 'our stop' }]);
	// A window already shut (latest 33 < 34): overdue, so none from our stop; the soonest left is #91's own, 17 laps on.
	const over = rows({ ourWindow: { earliest: 30, latest: 33 } });
	assert.deepStrictEqual([by(over, '91').pace.call, by(over, '91').pace.horizon], ['defend', { laps: 17, source: 'their stop' }]);
	const p91 = FR.pitCycle(s, '979', ['91'], null).find((r) => r.car === '91');
	assert.deepStrictEqual([p91.laps, p91.open, p91.close, p91.basis], [33, 50, 50, 'class'], '#91: 33 laps run, 7 on this tank, the class\'s 24-lap range');
	// Across the whole class at laps 20 to 100: no row has a stop horizon of 0.
	[1, 2].forEach((race) => {
		for (let lap = 20; lap <= 100; lap += 8) {
			const t = FX.raceTimeAt(race, '979', lap);
			if (t === null) { continue; }
			const ss = FX.session(race, t, { redMist: true });
			const set = ss.order(ss.byNumber('979').classId).map((c) => String(c.number)).filter((n) => n !== '979');
			FR.battle(ss, '979', set, { lapsLeft: 112 - lap, raceLaps: 112, rivals: [] }).rows.filter((r) => r.pace && r.pace.horizon).forEach((r) => assert.ok(r.pace.horizon.laps > 0, 'race ' + race + ' lap ' + lap + ' #' + r.car));
		}
	});
	assert.strictEqual(FR.battle(s, '979', ['91'], ctx).rows.filter((r) => r.us)[0].pace, null);
});

function stintGreen(s, n) {
	const L = FR.laps(s, n), from = L.stops.length ? L.stops[L.stops.length - 1].lastLap : 0;
	return L.laps.filter((x) => x.green && x.lapMs && x.lap > from).map((x) => x.lapMs / 1000);
}

test('closing: each car closing carries the paceCall chip, from the same inputs, never a longer window than the race allows', () => {
	const s = FX.session(1, at(1, 65), { redMist: true });
	const r = FR.closing(s, '979', at(1, 65), { raceLaps: 112, lapsLeft: 47 });
	assert.ok(r.cars.length >= 1, 'a car closes on us at lap 65');
	r.cars.forEach((x) => {
		const pc = FR.paceCall({ gapS: x.roadS, gapLaps: 0, ourLaps: s.byNumber('979').laps, ourGreenS: stintGreen(s, '979'), theirGreenS: stintGreen(s, x.car), raceLaps: 112, lapsLeft: 47 });
		assert.deepStrictEqual(x.chip, pc, '#' + x.car);
		assert.strictEqual(FR.paceCallText(x.chip), FR.paceCallText(pc));
	});
});

test('afterEnd: the race over ends every window that looks ahead; our car out ends only those about our car', () => {
	['cars-closing', 'pit-ghost', 'pit-cycle'].forEach((id) => assert.ok(/race is over/.test(FR.afterEnd(id, { state: 'finished' })), id));
	['cars-closing', 'pit-ghost'].forEach((id) => assert.ok(/out of the race/.test(FR.afterEnd(id, { state: 'retired' })), id));
	assert.strictEqual(FR.afterEnd('pit-cycle', { state: 'retired' }), '');
	['cars-closing', 'pit-ghost', 'pit-cycle'].forEach((id) => { assert.strictEqual(FR.afterEnd(id, { state: 'running' }), ''); assert.strictEqual(FR.afterEnd(id, null), ''); });
	['battle', 'gap-evolution', 'stints'].forEach((id) => assert.strictEqual(FR.afterEnd(id, { state: 'finished' }), '', id + ' looks back as well as ahead'));
});

test('classChoices: every other car in our class, nearest first, each with its class place and the gap from ours (+ behind us)', () => {
	[1, 2].forEach((race) => {
		const s = FX.session(race, at(race, 65), { redMist: true });
		const us = s.byNumber('979');
		const cls = s.order(us.classId);
		const r = FR.classChoices(s, '979');
		assert.strictEqual(r.length, cls.length - 1);
		assert.deepStrictEqual(r.map((x) => x.car).sort(), cls.filter((c) => c !== us).map((c) => String(c.number)).sort());
		r.forEach((x) => assert.strictEqual(x.pos, cls.indexOf(s.byNumber(x.car)) + 1));
		const gaps = r.filter((x) => x.gapMs !== null).map((x) => Math.abs(x.gapMs));
		assert.ok(gaps.length > 3, 'gaps known');
		assert.deepStrictEqual(gaps, gaps.slice().sort((a, b) => a - b), 'nearest first');
		const ourPos = cls.indexOf(us) + 1;
		r.filter((x) => x.gapMs !== null && x.pos < ourPos - 1).forEach((x) => assert.ok(x.gapMs < 0, '#' + x.car + ' two or more places ahead has a negative gap'));
		r.filter((x) => x.gapMs !== null && x.pos > ourPos + 1).forEach((x) => assert.ok(x.gapMs > 0, '#' + x.car + ' two or more places behind has a positive gap'));
	});
	assert.deepStrictEqual(FR.classChoices(FX.session(1, at(1, 65), { redMist: true }), 'nope'), []);
});

test('a keep-view list that must hold still keeps the order it has and adds the new values at the end', () => {
	const K = require('../public/js/keep-view.js');
	assert.deepStrictEqual(K.frozenOrder(['11', '22', '33'], ['33', '44', '11']), ['11', '33', '44']);
	assert.deepStrictEqual(K.frozenOrder([], ['a', 'b']), ['a', 'b']);
});

console.log(passed + ' passed');
