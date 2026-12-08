// Tests for public/js/lap-sectors-core.js: the run sheet's lap timeline split at the track's sector boundaries
// (projecting GPS fixes onto the outline, split times, and when to fall back to the time-based bar). Run: node tests/lap-sectors.test.js
const assert = require('assert');
const T = require('../public/js/track-map-core.js');
const LS = require('../public/js/lap-sectors-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' expected ' + b + ' ±' + tol + ', got ' + a); }

// A 1000 m × 500 m rectangle on the equator, 3000 m round, line at the south-west corner, running east first.
const deg = 1 / 111320;
const rect = [[0, 0], [0, 1000 * deg], [500 * deg, 1000 * deg], [500 * deg, 0]];
const track = T.build(rect);
const FR = [1 / 3, 2 / 3];   // boundaries at 1000 m and 2000 m

// Drive a car round the rect at constant speed, one fix per second, feeding the tracker. Returns the tracker.
function drive(tracker, { laps = 1, speed = 30, startFrac = 0, t0 = 1_000_000, stepMs = 1000 } = {}) {
	let t = t0, f = startFrac;
	const end = startFrac + laps;
	while (f < end) {
		tracker.feed(f % 1, t);
		f += speed * stepMs / 1000 / track.length;
		t += stepMs;
	}
	return tracker;
}

test('edges: N boundaries make N+1 sectors from the line round to the line', () => {
	const e = LS.sectorEdges(FR);
	assert.deepStrictEqual(e.map((s) => [s.start, s.end]), [[0, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 1]]);
	assert.deepStrictEqual(LS.sectorEdges([]).map((s) => [s.start, s.end]), [[0, 1]]);
});

test('edges: boundaries are put in lap order and bad ones dropped', () => {
	assert.deepStrictEqual(LS.cleanFracs([0.7, 0.2, 0, 1, NaN, null, 0.2, 1.5, -1]), [0.2, 0.7]);
});

test('a crossing is timed by interpolating between the two fixes either side of the boundary', () => {
	const tr = LS.createTracker([0.5]);
	tr.feed(0.9, 1000);       // the lap's start is not seen: it is discarded
	tr.feed(0.1, 5000);       // 0.9 -> 1.1: the line is halfway, 3000 ms
	tr.feed(0.4, 9000);
	tr.feed(0.6, 13_000);     // boundary at 0.5: halfway between 9 s and 13 s
	const v = tr.view(13_000);
	near(v.startMs, 3000, 1e-6);
	near(v.crossings[0], 11_000, 1e-6);
	near(v.sectors[0].splitMs, 8000, 1e-6, 'sector 1 split');
	assert.strictEqual(v.sectors[0].state, 'done');
	assert.strictEqual(v.sectors[1].state, 'current');
	near(v.sectors[1].elapsedMs, 2000, 1e-6);
});

test('a lap completes at the line: its splits add up to its total, and it is kept', () => {
	const tr = LS.createTracker(FR);
	// 30 m/s round 3000 m is a 100 s lap, 33.333 s a sector. Start 100 m before the line so the tracker sees the lap begin.
	drive(tr, { laps: 2.5, speed: 30, startFrac: 0.97 });
	const laps = tr.laps();
	assert.strictEqual(laps.length, 2, 'the partial first lap is not kept; laps two and three... two whole laps seen');
	laps.forEach((l) => {
		near(l.totalMs, 100_000, 5, 'lap');
		assert.strictEqual(l.splits.length, 3);
		near(l.splits[0] + l.splits[1] + l.splits[2], l.totalMs, 1e-6);
		l.splits.forEach((s) => near(s, 33_333, 5));
	});
});

test('a lap joined part-way is not kept; the first full lap after it is', () => {
	const tr = LS.createTracker(FR);
	drive(tr, { laps: 1.2, speed: 30, startFrac: 0.5 });
	assert.strictEqual(tr.laps().length, 0);
	const v = tr.view(1_000_000 + 60_000);
	assert.ok(v.startMs !== null);
});

test('view: done, current and ahead sectors, with the time in the current one', () => {
	const tr = LS.createTracker(FR);
	drive(tr, { laps: 0.55, speed: 30, startFrac: 0.97 });
	// The line was passed 100 m... the car has since run 0.55 - 0.03 = 0.52 of a lap: sector 1 done, sector 2 current.
	const last = 1_000_000 + Math.floor(0.55 * 3000 / 30) * 1000;
	const v = tr.view(last);
	assert.deepStrictEqual(v.sectors.map((s) => s.state), ['done', 'current', 'ahead']);
	near(v.sectors[0].splitMs, 33_333, 5);
	assert.ok(v.sectors[1].elapsedMs > 0 && v.sectors[1].elapsedMs < 33_333);
	assert.strictEqual(v.sectors[0].cls, '', 'no earlier lap: no colour');
});

// One lap with whole-second sector times, a fix every second, the line passed at t0 (ms). Returns the time the lap ends.
function runLap(tr, t0, secs) {
	const knots = [[0, 0], [secs[0], 1 / 3], [secs[0] + secs[1], 2 / 3], [secs[0] + secs[1] + secs[2], 1]];
	const total = knots[3][0];
	for (let s = 0; s <= total; s++) {
		let k = 1;
		while (knots[k][0] < s) { k++; }
		const [s0, f0] = knots[k - 1], [s1, f1] = knots[k];
		const f = f0 + (f1 - f0) * (s - s0) / (s1 - s0);
		tr.feed(s === total ? 0 : f, t0 + s * 1000);
	}
	return t0 + total * 1000;
}
const T0 = 1_000_000;
function started() { const tr = LS.createTracker(FR); tr.feed(0.97, T0 - 1000); return tr; }

test('whole-second laps give exact splits, and the lap total is their sum', () => {
	const tr = started();
	runLap(tr, T0, [30, 32, 28]);
	const l = tr.laps()[0];
	assert.deepStrictEqual(l.splits, [30000, 32000, 28000]);
	assert.strictEqual(l.totalMs, 90000);
	assert.deepStrictEqual(l.rated.map((r) => r.cls), ['', '', ''], 'the first lap has nothing to compare with');
});

test('colours: purple is our best sector, green is within our usual, amber is slower; two green laps first', () => {
	const tr = started();
	let t = runLap(tr, T0, [30, 32, 28]);          // A
	t = runLap(tr, t, [31, 31, 29]);               // B
	assert.deepStrictEqual(tr.laps()[1].rated.map((r) => r.cls), ['', '', ''], 'one earlier lap is too few to go by');
	// A and B: our usual (median) is 30.5 / 31.5 / 28.5 s, our best 30 / 31 / 28 s.
	runLap(tr, t, [29, 32, 28]);                   // C: S1 beats our best, S2 is over 1.5% above the usual, S3 is on it
	const c = tr.lastLap().rated;
	assert.deepStrictEqual(c.map((r) => r.cls), ['purple', 'amber', 'green']);
	assert.deepStrictEqual(c.map((r) => r.deltaMs), [-1500, 500, -500], 'the delta is to the median');
});

test('green holds up to 1.5% above the usual and amber begins beyond it', () => {
	const tr = started();
	let t = runLap(tr, T0, [100, 100, 100]);
	t = runLap(tr, t, [100, 100, 100]);            // our usual is 100 s a sector, best 100 s
	runLap(tr, t, [101, 102, 99]);
	assert.deepStrictEqual(tr.lastLap().rated.map((r) => r.cls), ['green', 'amber', 'purple'], '101 s is +1% (green), 102 s +2% (amber), 99 s beats our best');
});

test('a lap run under a caution, or an out-lap, sets no best, enters no median and is not coloured', () => {
	const tr = started();
	let t = runLap(tr, T0, [30, 32, 28]);
	t = runLap(tr, t, [30, 32, 28]);
	tr.mark('yellow');
	t = runLap(tr, t, [20, 20, 20]);               // fast, but under yellow
	assert.strictEqual(tr.lastLap().green, false);
	assert.deepStrictEqual(tr.lastLap().rated.map((r) => r.cls), ['', '', ''], 'its own sectors are not coloured');
	assert.strictEqual(tr.laps().length, 2, 'it is not one of our green laps');
	tr.mark('green', true);                        // out-lap
	t = runLap(tr, t, [25, 25, 25]);
	assert.strictEqual(tr.lastLap().green, false);
	runLap(tr, t, [29, 32, 28]);                   // the best is still 30 / 32 / 28, not 20 or 25
	assert.deepStrictEqual(tr.lastLap().rated.map((r) => r.cls), ['purple', 'green', 'green']);
});

test('a lap far slower than our usual (an in-lap) is not a green racing lap even under a green flag', () => {
	const tr = started();
	let t = runLap(tr, T0, [30, 32, 28]);
	t = runLap(tr, t, [30, 32, 28]);
	t = runLap(tr, t, [30, 52, 28]);               // 110 s against a 90 s median: over 10% slower
	assert.strictEqual(tr.lastLap().green, false);
	assert.strictEqual(tr.laps().length, 2);
	runLap(tr, t, [30, 32, 28]);
	assert.deepStrictEqual(tr.lastLap().rated.map((r) => r.cls), ['green', 'green', 'green'], 'the slow sector did not drag the usual up');
});

test('a caution seen at any time in the lap spoils it; later green does not undo that', () => {
	const tr = started();
	let t = runLap(tr, T0, [30, 32, 28]);
	t = runLap(tr, t, [30, 32, 28]);
	tr.mark('green'); tr.mark('yellow'); tr.mark('green');
	runLap(tr, t, [30, 32, 28]);
	assert.strictEqual(tr.lastLap().green, false);
});

test('view in the middle of a lap rates the sectors done so far against our usual', () => {
	const tr = started();
	let t = runLap(tr, T0, [30, 32, 28]);
	t = runLap(tr, t, [30, 32, 28]);
	// Next lap: S1 in 29 s (done), now 5 s into S2.
	for (let s = 0; s <= 34; s++) {
		const f = s <= 29 ? s / 29 / 3 : 1 / 3 + (s - 29) / 32 / 3;
		tr.feed(f, t + s * 1000);
	}
	const v = tr.view(t + 34_000);
	assert.deepStrictEqual(v.sectors.map((s) => s.state), ['done', 'current', 'ahead']);
	assert.strictEqual(v.sectors[0].splitMs, 29000);
	assert.strictEqual(v.sectors[0].deltaMs, -1000);
	assert.strictEqual(v.sectors[0].cls, 'purple');
	assert.deepStrictEqual(v.usual.medians, [30000, 32000, 28000]);
	near(v.sectors[1].elapsedMs, 5000, 1);
	near(v.lapMs, 34_000, 1);
	tr.mark('yellow');
	assert.strictEqual(tr.view(t + 34_000).sectors[0].cls, '', 'a caution seen now un-colours the sectors of this lap');
});

test('our usual carries across stints: there is nothing to reset', () => {
	const tr = started();
	assert.strictEqual(tr.setStint, undefined);
	runLap(tr, T0, [30, 32, 28]);
	assert.strictEqual(tr.laps().length, 1);
});

test('a fix that jumps (off, pit, GPS glitch) spoils the lap in progress but not the next', () => {
	const tr = started();
	let t = runLap(tr, T0, [30, 32, 28]);
	tr.feed(0.2, t + 1000);
	tr.feed(0.9, t + 2000);                       // a jump of 0.7 of a lap in a second
	assert.strictEqual(tr.view(t + 2000).valid, false);
	tr.feed(0.001, t + 3000);                     // through the line: the lap is not kept
	assert.strictEqual(tr.laps().length, 1);
	assert.strictEqual(tr.view(t + 3000).valid, true);
});

test('a hole between fixes spoils the lap in progress: no interpolating through it', () => {
	const tr = started();
	let t = runLap(tr, T0, [30, 32, 28]);
	tr.feed(0.2, t + 1000);
	tr.feed(0.25, t + 106000);                    // 105 s without a fix, a quarter of a lap further
	assert.strictEqual(tr.view(t + 106000).valid, false);
	tr.feed(0.9, t + 120000);
	tr.feed(0.001, t + 125000);                   // through the line: this lap is not kept
	assert.strictEqual(tr.laps().length, 1);
	assert.strictEqual(tr.view(t + 125000).valid, true, 'the next lap starts clean');
});

test('a hole that ends back past where it began records no lap and no sector', () => {
	const tr = started();
	tr.feed(0.30, T0 + 1000);
	tr.feed(0.35, T0 + 106000);                   // the car stopped and the link was down
	tr.feed(0.9, T0 + 108000);
	tr.feed(0.01, T0 + 110000);
	assert.strictEqual(tr.laps().length, 0);
});

test('a hidden tab (no fixes for seconds) is a hole; a normal 2 s gap is not', () => {
	const tr = started();
	tr.feed(0.10, T0 + 1000);
	tr.feed(0.11, T0 + 3000);
	assert.strictEqual(tr.view(T0 + 3000).valid, true);
	tr.feed(0.13, T0 + 3000 + LS.MAX_FIX_GAP_MS + 1);
	assert.strictEqual(tr.view(T0 + 13000).valid, false);
});

test('noise on a stopped car neither invalidates the lap nor re-crosses a boundary', () => {
	const tr = started();
	tr.feed(0.0, T0);
	tr.feed(0.15, T0 + 4000);
	tr.feed(0.33, T0 + 8000);
	tr.feed(0.34, T0 + 9000);
	tr.feed(0.332, T0 + 10_000);
	tr.feed(0.345, T0 + 11_000);
	const v = tr.view(T0 + 11_000);
	assert.strictEqual(v.valid, true);
	assert.strictEqual(v.crossings.length, 1);
});

test('fixes out of order or repeated are ignored', () => {
	const tr = started();
	tr.feed(0.0, T0);
	tr.feed(0.2, T0 + 4000);
	tr.feed(0.1, T0 + 2000);
	tr.feed(0.2, T0 + 4000);
	tr.feed(0.5, T0 + 8000);
	const v = tr.view(T0 + 8000);
	assert.strictEqual(v.crossings.length, 1);
	assert.strictEqual(v.valid, true);
});

test('with no boundaries the lap is one sector and laps still time round', () => {
	const tr = LS.createTracker([]);
	tr.feed(0.97, T0 - 1000);
	tr.feed(0.0, T0);
	for (let s = 4; s <= 96; s += 4) { tr.feed(s / 100, T0 + s * 1000); }
	tr.feed(0.99, T0 + 99_000);
	tr.feed(0.01, T0 + 101_000);
	assert.strictEqual(tr.laps()[0].totalMs, 100_000);
	assert.deepStrictEqual(tr.laps()[0].splits, [100_000]);
});

test('progress: the fix projected onto the outline and moved on by its speed over its age', () => {
	const fix = { lat: 3 * deg, lon: 500 * deg, utc: 10_000, speed_mps: 50 };
	const p = LS.progress(T, track, fix, 10_000);
	near(p.frac, 1 / 6, 1e-6);
	near(p.offsetM, 3, 1e-6);
	near(LS.progress(T, track, fix, 12_000).frac, 1 / 6 + 100 / 3000, 1e-6, 'two seconds on at 50 m/s');
	near(LS.progress(T, track, fix, 60_000).frac, 1 / 6 + 400 / 3000, 1e-6, 'at most 8 s of age is made up');
	near(LS.progress(T, track, { lat: 3 * deg, lon: 500 * deg, utc: 10_000 }, 12_000).frac, 1 / 6, 1e-6, 'no speed: where the fix was');
});

const cornerFixture = JSON.parse(require('fs').readFileSync(__dirname + '/fixtures/cota-corners.json', 'utf8'));
const cotaCorners = cornerFixture.corners.map((c) => ({ number: c.number, name: null, frac: c.frac, confirmed: false, predicted: true }));
const base = { on: true, boundaries: 2, hasOutline: true, fix: { utc: 100_000 }, nowMs: 102_000, offsetM: 4 };
test('mode: sectors only with the choice on, boundaries, an outline and a fresh fix on the track', () => {
	assert.deepStrictEqual(LS.mode(base), { mode: 'sectors', reason: null });
	assert.deepStrictEqual([
		LS.mode({ ...base, on: false }), LS.mode({ ...base, boundaries: 0 }), LS.mode({ ...base, hasOutline: false }),
		LS.mode({ ...base, fix: null }), LS.mode({ ...base, nowMs: 100_000 + LS.FIX_FRESH_MS + 1 }), LS.mode({ ...base, offsetM: LS.OFF_TRACK_M + 1 })
	].map((m) => m.mode + ':' + m.reason), ['time:off', 'time:no-sectors', 'time:no-outline', 'time:no-gps', 'time:stale', 'time:off-track']);
	assert.strictEqual(LS.mode({ ...base, nowMs: 100_000 + LS.FIX_FRESH_MS }).mode, 'sectors', 'exactly at the limit is still fresh');
});

test('corners but no sector lines: no sector bar (the time-based bar stays), the ticks are still the same', () => {
	assert.deepStrictEqual(LS.mode({ ...base, boundaries: 0 }), { mode: 'time', reason: 'no-sectors' });
	assert.strictEqual(LS.cornerTicks(cotaCorners, 0).length, cornerFixture.corners.length, 'every corner is ticked whichever bar shows');
});

test('a tracker with no boundaries records the lap as its one sector', () => {
	const tr = LS.createTracker([]);
	tr.feed(0.97, T0 - 1000);
	tr.feed(0.0, T0);
	for (let s = 4; s <= 96; s += 4) { tr.feed(s / 100, T0 + s * 1000); }
	tr.feed(0.99, T0 + 99_000);
	tr.feed(0.01, T0 + 101_000);
	assert.strictEqual(tr.laps().length, 1);
	assert.strictEqual(tr.view(T0 + 101_000).lastLap.totalMs, 100_000);
	assert.strictEqual(tr.view(T0 + 101_000).sectors.length, 1);
});

test('formatting', () => {
	assert.strictEqual(LS.fmtSplit(34512), '34.512');
	assert.strictEqual(LS.fmtSplit(62341), '1:02.341');
	assert.strictEqual(LS.fmtSplit(5000), '5.000');
	assert.strictEqual(LS.fmtSplit(null), '\u2013');
	assert.strictEqual(LS.fmtDelta(123), '+0.123');
	assert.strictEqual(LS.fmtDelta(-1500), '\u22121.500');
	assert.strictEqual(LS.fmtDelta(0), '+0.000');
	assert.strictEqual(LS.fmtDelta(null), '');
});

// The distances the server works out (src/TrackSectors.php) are the ones this reads off the same outline.
test('the bundled COTA outline: the server\'s lap length and the browser\'s agree', () => {
	const cota = JSON.parse(require('fs').readFileSync(__dirname + '/../src/tracks/cota.json', 'utf8')).outline;
	const t = T.build(cota);
	const fixture = JSON.parse(require('fs').readFileSync(__dirname + '/fixtures/cota-sectors.json', 'utf8'));
	near(t.length, fixture.length_m, 0.1, 'lap length');
	fixture.boundaries.forEach((b) => {
		const xy = T.toXY(t, b.lat, b.lon);
		near(T.project(t, xy[0], xy[1]).frac * t.length, b.distance_m, 0.6, 'boundary ' + b.n);
	});
});

// Corner ticks on the lap bar.

test('COTA\'s predicted corners (the server\'s detection, tests/fixtures/cota-corners.json) come out numbered in lap order, one tick each', () => {
	const ticks = LS.cornerTicks(cotaCorners.slice().reverse(), 0);
	assert.strictEqual(ticks.length, cornerFixture.corners.length);
	assert.ok(ticks.length >= 14 && ticks.length <= 22, 'a lap of COTA has about 20 turns: ' + ticks.length);
	assert.deepStrictEqual(ticks.map((t) => t.number), ticks.map((t, i) => i + 1));
	ticks.forEach((t, i) => { if (i) { assert.ok(t.frac > ticks[i - 1].frac); } });
});

test('the browser reads the corners at the same places along the outline as the server found them', () => {
	const cota = JSON.parse(require('fs').readFileSync(__dirname + '/../src/tracks/cota.json', 'utf8')).outline;
	const t = T.build(cota);
	cornerFixture.corners.forEach((c) => {
		const xy = T.toXY(t, c.lat, c.lon);
		near(T.project(t, xy[0], xy[1]).frac * t.length, c.distance_m, 1.5, 'corner ' + c.number);
	});
});

test('labels are thinned where they would collide: each shown label is at least minGap after the last shown one', () => {
	const gap = 0.03;
	const ticks = LS.cornerTicks(cotaCorners, gap);
	const shown = ticks.filter((t) => t.label);
	assert.ok(shown.length > 0 && shown.length < ticks.length, 'some, but not all, are written');
	shown.forEach((t, i) => { if (i) { assert.ok(t.frac - shown[i - 1].frac >= gap - 1e-12); } });
	ticks.filter((t) => !t.label).forEach((t) => assert.ok(shown.some((s) => s.frac < t.frac && t.frac - s.frac < gap), 'a dropped label is always near a shown one before it'));
	assert.strictEqual(ticks[0].label, true, 'the first is always written');
	ticks.forEach((t) => assert.ok(/^Turn \d+/.test(t.title)), 'every tick keeps its full number in the title');
});

test('with room for all, every corner is labelled; packed ones keep the first and each later one clear of the last shown', () => {
	assert.ok(LS.cornerTicks(cotaCorners, 0).every((t) => t.label));
	const packed = [0.10, 0.11, 0.125, 0.13, 0.20].map((f, i) => ({ number: i + 1, frac: f }));
	assert.deepStrictEqual(LS.cornerTicks(packed, 0.02).map((t) => t.label), [true, false, true, false, true]);
});

test('corner ticks: confirmed and suggested are told apart, the title carries the name, junk is ignored', () => {
	const ticks = LS.cornerTicks([
		{ number: 1, name: 'The Esses', frac: 0.1, confirmed: true, predicted: false },
		{ number: 2, frac: 0.2, confirmed: false, predicted: true },
		{ number: 3, frac: 0.3, confirmed: false, predicted: false },
		{ number: 3, frac: 0.35 }, { number: 9, frac: 1 }, { number: 10, frac: NaN }, null
	], 0);
	assert.deepStrictEqual(ticks.map((t) => t.number), [1, 2, 3]);
	assert.strictEqual(ticks[0].title, 'Turn 1 · The Esses');
	assert.ok(/suggested/.test(ticks[1].title) && /not confirmed/.test(ticks[2].title));
	assert.deepStrictEqual(ticks.map((t) => t.confirmed), [true, false, false]);
	assert.deepStrictEqual(LS.cornerTicks(null, 0.1), []);
});


// The lap clock's pace fill: one decision, with a dead band so a lap on the line does not flicker.
{
	const base = { predictedMs: 147000, predictedUtc: 100000, nowMs: 101000, expectedMs: 147000, bestMs: 145000, group: 'green' };
	const tone = (o) => LS.paceTone(Object.assign({}, base, o));
	test('paceTone: on the expected lap is ahead (green), inside the band either side', () => {
		assert.strictEqual(tone({}), 'ahead');
		assert.strictEqual(tone({ predictedMs: 147300 }), 'ahead', 'the band edge is still on pace');
		assert.strictEqual(tone({ predictedMs: 146500 }), 'ahead');
	});
	test('paceTone: more than the band slower than expected is slow (amber)', () => {
		assert.strictEqual(tone({ predictedMs: 147301 }), 'slow');
		assert.strictEqual(tone({ predictedMs: 150000 }), 'slow');
	});
	test('paceTone: a predicted lap that beats our best this race is best (purple), only under green', () => {
		assert.strictEqual(tone({ predictedMs: 144900 }), 'best');
		assert.strictEqual(tone({ predictedMs: 145000 }), 'ahead', 'equal to the best does not beat it');
		assert.strictEqual(tone({ predictedMs: 144900, group: 'yellow', expectedMs: 190000 }), 'ahead', 'under a caution the comparison is with the caution lap');
		assert.strictEqual(tone({ predictedMs: 144900, bestMs: null }), 'ahead', 'no best yet');
	});
	test('paceTone: nothing to judge by is none: no prediction, a stale one, no expected lap, red or black', () => {
		assert.strictEqual(tone({ predictedMs: null }), 'none');
		assert.strictEqual(tone({ predictedMs: 0 }), 'none');
		assert.strictEqual(tone({ nowMs: 100000 + LS.PRED_FRESH_MS + 1 }), 'none');
		assert.strictEqual(tone({ nowMs: 100000 + LS.PRED_FRESH_MS }), 'ahead');
		assert.strictEqual(tone({ expectedMs: null }), 'none');
		assert.strictEqual(tone({ predictedUtc: null }), 'none');
		assert.strictEqual(tone({ group: 'red' }), 'none');
		assert.strictEqual(tone({ group: 'black' }), 'none');
		assert.strictEqual(LS.paceTone(null), 'none');
	});
}


// ── A reload rebuilds what the open page had learned ───────────────────────

/** Fixes of a car round the rect, one a second, each lap at its own steady speed; with each lap's start and end time. */
function runLaps(speeds, t0 = 1_000_000) {
	const fixes = [], laps = [];
	let t = t0, d = 0, lap = 0, start = t0;
	while (lap < speeds.length) {
		fixes.push({ frac: (d / track.length) % 1, utc: t });
		const next = d + speeds[lap];
		if (next >= (lap + 1) * track.length) {
			const end = t + ((lap + 1) * track.length - d) / speeds[lap] * 1000;
			laps.push({ start, end });
			start = end;
			lap += 1;
		}
		d = next;
		t += 1000;
	}
	return { fixes, laps };
}

/** What the page knows about the flag at time t, and the sheet's rows built from the same events afterwards. */
function scenario() {
	const { fixes, laps } = runLaps([30, 31, 30, 32, 30, 33, 30, 31, 30, 32, 31]);
	const yellow = [laps[3].start + 40_000, laps[3].start + 70_000];   // a caution inside lap 4
	const pitLap = 6;                                                   // lap 7 (index 6) ends in the pits
	const inYellow = (t) => t >= yellow[0] && t <= yellow[1];
	const rows = laps.map((l, i) => ({ endMs: l.end, flag: laps[i] && (inYellow(l.start) || inYellow(l.end) || (l.start < yellow[0] && l.end > yellow[1])) ? 'Y' : 'G', isPit: i === pitLap }));
	const spec = {
		laps: rows.map((r, i) => ({ endMs: r.endMs, group: r.flag === 'G' ? 'green' : 'yellow', pit: i > 0 && rows[i - 1].isPit })),
		current: { group: 'green', pit: rows[rows.length - 1].isPit }
	};
	return { fixes, laps, rows, spec, inYellow };
}

test('reload: a tracker rebuilt from the stored fixes has the usual, bests and laps of one that watched them live', () => {
	const sc = scenario();
	const live = LS.createTracker(FR);
	sc.fixes.forEach((f) => {
		live.feed(f.frac, f.utc);
		const done = sc.rows.filter((r) => r.endMs < f.utc);
		live.mark(sc.inYellow(f.utc) ? 'yellow' : 'green', done.length > 0 && done[done.length - 1].isPit);
	});
	const reloaded = LS.createTracker(FR);
	LS.replay(reloaded, sc.fixes, sc.spec);
	const now = sc.fixes[sc.fixes.length - 1].utc;
	assert.deepStrictEqual(reloaded.laps(), live.laps());
	assert.deepStrictEqual(reloaded.view(now), live.view(now));
	// The scenario is not trivial: the caution lap and the out-lap were left out, the rest kept.
	assert.strictEqual(live.laps().length, 7, 'of the 9 laps the tracker saw whole: all but the caution lap and the out-lap');
	assert.ok(live.view(now).usual && live.view(now).usual.laps === 7);
});

test('reload: without the sheet\'s flags a caution lap would count as green (the marks are what make the replay match)', () => {
	const sc = scenario();
	const blind = LS.createTracker(FR);
	LS.replay(blind, sc.fixes, { laps: [], current: { group: 'green', pit: false } });
	assert.ok(blind.laps().length > 7);
});

test('reload: the lap a time falls in decides its flag; after the last lap it is the current one', () => {
	const spec = { laps: [{ endMs: 100, group: 'green', pit: false }, { endMs: 200, group: 'yellow', pit: false }], current: { group: 'red', pit: true } };
	assert.strictEqual(LS.markAt(spec, 50).group, 'green');
	assert.strictEqual(LS.markAt(spec, 100).group, 'green');
	assert.strictEqual(LS.markAt(spec, 101).group, 'yellow');
	assert.strictEqual(LS.markAt(spec, 201).group, 'red');
	assert.deepStrictEqual(LS.markAt(null, 5), { group: 'green', pit: false });
});

console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
