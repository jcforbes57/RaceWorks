// Tests for public/js/pit-ghost-core.js (the Pit ghost window's strip and track ghost). Run: node tests/pit-ghost-core.test.js
const assert = require('assert');
const P = require('../public/js/pit-ghost-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' expected ' + b + ' ±' + tol + ', got ' + a); }
const rel = (...pairs) => pairs.map(([car, s]) => ({ car, gapMs: s * 1000 }));
const ids = (row) => row.items.map((i) => i.kind === 'car' ? i.car : i.kind === 'ghost' ? 'ghost:' + i.id : i.kind);
const G = (id, s) => ({ id, lossMs: s * 1000 });

test('layout: cars sit by time gap, ahead on the left, our car, then each action\'s ghost in time order', () => {
	const r = P.layout(rel(['A', -20], ['B', -5], ['C', 10], ['D', 30], ['E', 90]), [G('now', 60), G('yellow', 25)], null, { minShare: 0 });
	assert.deepStrictEqual(ids(r), ['A', 'B', 'us', 'C', 'ghost:yellow', 'D', 'ghost:now', 'E']);
	const x = (n) => r.items.find((i) => ids({ items: [i] })[0] === n).x;
	assert.ok(x('us') > x('B') && x('C') > x('us'));
	near(x('us') - x('B'), (x('C') - x('us')) * 0.5, 1e-9, 'B is 5 s ahead, C 10 s behind: spacing follows time, not count');
	assert.strictEqual(r.items[0].x, 0);
	assert.strictEqual(r.items[r.items.length - 1].x, 1);
});

test('layout: a car at exactly a ghost\'s time is ahead of it, as pitGhost counts it', () => {
	assert.deepStrictEqual(ids(P.layout(rel(['A', 60]), [G('now', 60)], null)), ['us', 'A', 'ghost:now']);
});

test('layout: about 4 cars ahead; behind us as far as the farthest ghost and 2 more; the rest are counted', () => {
	const many = [];
	for (let i = 1; i <= 10; i++) { many.push([`a${i}`, -i * 3]); many.push([`b${i}`, i * 20]); }
	const r = P.layout(rel(...many), [G('now', 50), G('yellow', 25)], null);
	assert.strictEqual(r.hiddenAhead, 6);
	assert.deepStrictEqual(r.items.filter((i) => i.car[0] === 'a').map((i) => i.car), ['a4', 'a3', 'a2', 'a1'], 'the nearest four, farthest on the left');
	const lastGhost = r.items.map((i) => i.kind).lastIndexOf('ghost');
	assert.strictEqual(r.items.length - 1 - lastGhost, 2, 'b1 and b2 are before the 50 s ghost; two more follow it');
	assert.strictEqual(r.items.filter((i) => i.car[0] === 'b').length + r.hiddenBehind, 10);
});

test('layout: cars a second apart are pushed apart enough to read, in the same order; far ones keep their proportions; no gap is shortened', () => {
	const r = P.layout(rel(['A', -1.0], ['B', -0.5], ['C', 0.5], ['D', 55]), [G('now', 60)], null, { minShare: 0.05 });
	assert.deepStrictEqual(ids(r), ['A', 'B', 'us', 'C', 'D', 'ghost:now']);
	for (let i = 1; i < r.items.length; i++) { if (r.items[i].t - r.items[i - 1].t <= 1) { assert.ok(r.items[i].x - r.items[i - 1].x >= 0.04, 'neighbours ' + i + ' apart'); } }
	assert.ok(r.items[4].x - r.items[3].x > 0.5, 'the 54.5 s gap to D still dominates');
	assert.ok(r.items.every((i) => !('broken' in i)), 'no break marks');
});

test('layout: no cars at all is just us and the ghosts; no ghosts is just the cars', () => {
	assert.deepStrictEqual(ids(P.layout([], [G('now', 60)], null)), ['us', 'ghost:now']);
	assert.deepStrictEqual(ids(P.layout(rel(['A', 3]), [], null)), ['us', 'A']);
});

test('layout: a car due to stop says where its stop drops it back to on the same axis', () => {
	const r = P.layout(rel(['A', 30], ['B', 50], ['C', 110]), [G('now', 60)], { A: 70000, B: 70000 }, { minShare: 0 });
	const a = r.items.find((i) => i.car === 'A'), b = r.items.find((i) => i.car === 'B'), c = r.items.find((i) => i.car === 'C');
	assert.strictEqual(a.due, 70);
	near(a.afterX, c.x - (c.x - b.x) * 0, 0.4, 'A (30 s) + 70 s = 100 s: between B (50) and C (110)');
	assert.ok(a.afterX > b.x && a.afterX < c.x);
	assert.strictEqual(c.due, null);
	assert.strictEqual(c.afterX, undefined, 'a car not due has no after position');
	const far = P.layout(rel(['A', 30], ['C', 110]), [G('now', 60)], { C: 70000 }).items.find((i) => i.car === 'C');
	assert.strictEqual(far.afterX, 1, 'past the last car it is held at the end of the strip');
});

test('dropsBehind: the cars now behind us that a stop leaves us behind, nearest first, three then a count', () => {
	const r = rel(['X', -5], ['A', 4], ['B', 9], ['C', 20], ['D', 31], ['E', 90]);
	assert.deepStrictEqual(P.dropsBehind(r, 60000), { cars: ['A', 'B', 'C'], more: 1 });
	assert.deepStrictEqual(P.dropsBehind(r, 10000), { cars: ['A', 'B'], more: 0 });
	assert.deepStrictEqual(P.dropsBehind(r, 1000), { cars: [], more: 0 }, 'a stop that costs less than the nearest gap loses nothing');
	assert.strictEqual(P.dropsBehind(r, 60000, 3).cars.length + P.dropsBehind(r, 60000, 3).more + 1 + 1, P.placeFor(r, 60000), 'the count agrees with the place: 1 + X ahead + the cars dropped behind');
});

const act = (id, name, place) => ({ id, name, place });

test('verdict: all the same place is a wash, nothing best, and says so', () => {
	const v = P.verdict([act('now', 'Box now', 19), act('yellow', 'Box now under yellow', 19), act('laps', 'Box in 5 laps', 19)]);
	assert.strictEqual(v.kind, 'wash');
	assert.strictEqual(v.best, undefined);
	assert.strictEqual(P.verdictText(v), 'No difference: every option rejoins P19');
});

test('verdict: one better than the rest is best, compared with Box now', () => {
	const v = P.verdict([act('now', 'Box now', 19), act('yellow', 'Box now under yellow', 18), act('laps', 'Box in 5 laps', 19)]);
	assert.deepStrictEqual([v.kind, v.best, v.place, v.gain], ['best', ['yellow'], 18, 1]);
	assert.strictEqual(P.verdictText(v), 'Best: box now under yellow \u2192 P18 (one better than box now)');
});

test('verdict: a tie for best names every one of them; "best" is the place and nothing else', () => {
	const v = P.verdict([act('now', 'Box now', 20), act('yellow', 'Box now under yellow', 18), act('laps', 'Box in 5 laps', 18), act('fuel', 'Fuel only', 19)]);
	assert.deepStrictEqual(v.best, ['yellow', 'laps']);
	assert.strictEqual(P.verdictText(v), 'Best: box now under yellow and box in 5 laps \u2192 P18 (two better than box now)');
});

test('verdict: when Box now is itself best, the others are compared by the worst', () => {
	const v = P.verdict([act('now', 'Box now', 17), act('laps', 'Box in 5 laps', 19), act('fuel', 'Fuel only', 18)]);
	assert.deepStrictEqual([v.best, v.vs, v.gain], [['now'], 'Box in 5 laps', 2]);
});

test('verdict: an action with no place is left out; one action alone is not compared; none is nothing', () => {
	assert.strictEqual(P.verdict([act('now', 'Box now', 19), act('full', 'Full fill', undefined), act('fuel', 'Fuel only', 19)]).kind, 'wash', 'the missing one does not make a difference');
	const one = P.verdict([act('now', 'Box now', 19), { id: 'full', name: 'Full fill', place: null }]);
	assert.strictEqual(one.kind, 'single');
	assert.strictEqual(P.verdictText(one), 'Box now \u2192 rejoin P19');
	assert.strictEqual(P.verdict([]).kind, 'none');
	assert.strictEqual(P.verdictText(P.verdict(null)), '');
});

test('ghost on track: by pace, the lap fraction less the loss over our lap', () => {
	const g = P.ghostFrac({ ourFrac: 0.5, nowMs: 1e6, lossMs: 60000, paceMs: 150000, trail: [] });
	assert.strictEqual(g.method, 'pace');
	near(g.frac, 0.5 - 0.4, 1e-9);
	near(g.laps, 0.4, 1e-9);
});

test('ghost on track: just past the line the ghost is behind it, on the end of the previous lap', () => {
	const g = P.ghostFrac({ ourFrac: 0.1, nowMs: 1e6, lossMs: 60000, paceMs: 150000, trail: [] });
	near(g.frac, 0.7, 1e-9);
	assert.ok(g.frac > 0.1, 'a fraction past ours numerically, but a lap-end behind us');
});

test('ghost on track: a loss of a lap or more is held to just under a lap', () => {
	const g = P.ghostFrac({ ourFrac: 0.3, nowMs: 1e6, lossMs: 400000, paceMs: 150000, trail: [] });
	near(g.laps, 0.999, 1e-9);
});

test('ghost on track: from the trail when it reaches back far enough, across the line', () => {
	// 100 s laps; sampled every 5 s from t=0: fraction = t/100 wrapped. Now t=130 s → 0.3; 60 s ago was t=70 → 0.7.
	let tr = [];
	for (let t = 0; t <= 130; t += 5) { tr = P.pushTrail(tr, t * 1000, (t / 100) % 1); }
	const g = P.ghostFrac({ ourFrac: 0.3, nowMs: 130000, lossMs: 60000, paceMs: 999999, trail: tr });
	assert.strictEqual(g.method, 'trail');
	near(g.frac, 0.7, 1e-9);
	near(g.laps, 0.6, 1e-9);
});

test('ghost on track: the trail shows the car\'s real speed, not an even pace', () => {
	// Slow for the first 100 s (0 → 0.2), quick after (0.2 → 0.5 in 20 s): 60 s ago it was only at 0.12.
	let tr = [];
	for (let t = 0; t <= 100; t += 10) { tr = P.pushTrail(tr, t * 1000, t * 0.002); }
	for (let t = 105; t <= 120; t += 5) { tr = P.pushTrail(tr, t * 1000, 0.2 + (t - 100) * 0.015); }
	const g = P.ghostFrac({ ourFrac: 0.5, nowMs: 120000, lossMs: 60000, paceMs: 100000, trail: tr });
	assert.strictEqual(g.method, 'trail');
	near(g.frac, 0.12, 1e-9);
	near(g.laps, 0.38, 1e-9);
});

test('ghost on track: a short or stale trail falls back to pace; none of either is null', () => {
	let tr = P.pushTrail([], 100000, 0.2);
	tr = P.pushTrail(tr, 105000, 0.21);
	assert.strictEqual(P.ghostFrac({ ourFrac: 0.21, nowMs: 105000, lossMs: 60000, paceMs: 100000, trail: tr }).method, 'pace', 'only 5 s of trail');
	let old = [];
	for (let t = 0; t <= 100; t += 5) { old = P.pushTrail(old, t * 1000, t / 200); }
	assert.strictEqual(P.ghostFrac({ ourFrac: 0.5, nowMs: 200000, lossMs: 60000, paceMs: 100000, trail: old }).method, 'pace', 'trail ended 100 s ago');
	assert.strictEqual(P.ghostFrac({ ourFrac: 0.5, nowMs: 200000, lossMs: 60000, paceMs: null, trail: [] }), null, 'no pace, no trail');
});

test('ghost on track: no GPS fraction or no loss is null', () => {
	assert.strictEqual(P.ghostFrac({ ourFrac: null, nowMs: 1, lossMs: 60000, paceMs: 100000 }), null);
	assert.strictEqual(P.ghostFrac({ ourFrac: NaN, nowMs: 1, lossMs: 60000, paceMs: 100000 }), null);
	assert.strictEqual(P.ghostFrac({ ourFrac: 0.5, nowMs: 1, lossMs: 0, paceMs: 100000 }), null);
	assert.strictEqual(P.ghostFrac(null), null);
});

test('trail: the running total follows the car over the line and keeps only the last five minutes', () => {
	let tr = [];
	[[0, 0.9], [1000, 0.95], [2000, 0.0], [3000, 0.05]].forEach(([t, f]) => { tr = P.pushTrail(tr, t, f); });
	near(tr[3].prog - tr[0].prog, 0.15, 1e-9);
	assert.strictEqual(P.pushTrail(tr, 3000, 0.1), tr, 'a repeated time is ignored');
	tr = P.pushTrail(tr, 400000, 0.2);
	assert.strictEqual(tr.length, 1, 'older than five minutes dropped');
});

test('cars between: those on the arc behind us, nearest first, across the line too', () => {
	const cars = [{ car: 'A', frac: 0.05 }, { car: 'B', frac: 0.95 }, { car: 'C', frac: 0.8 }, { car: 'D', frac: 0.5 }, { car: 'E', frac: 0.2 }];
	assert.deepStrictEqual(P.carsBetween(0.1, 0.85, cars), ['A', 'B'], 'ghost 0.85, us 0.1: A and B are on the way');
	assert.deepStrictEqual(P.carsBetween(0.1, 0.1, cars), [], 'no arc, no cars');
	assert.deepStrictEqual(P.carsBetween(0.6, 0.3, cars), ['D'], 'plain, no wrap');
});

test('direction: read from the car\'s own fixes, either way round, null before it has moved', () => {
	let fwd = [], rev = [];
	for (let t = 0; t <= 20; t += 5) { fwd = P.pushTrail(fwd, t * 1000, 0.2 + t * 0.002); rev = P.pushTrail(rev, t * 1000, 0.2 - t * 0.002); }
	assert.strictEqual(P.direction(fwd), 1);
	assert.strictEqual(P.direction(rev), -1);
	assert.strictEqual(P.direction(P.pushTrail(P.pushTrail([], 0, 0.5), 5000, 0.501)), null, 'barely moved');
	assert.strictEqual(P.direction([]), null);
});

test('outline against the driving direction: the ghost is still behind the car (higher fraction), by trail and by pace', () => {
	// Car drives toward falling fractions: 100 s laps, fraction = 1 - t/100 wrapped. At t=130 it is at 0.7; 60 s ago (t=70) it was at 0.3.
	let tr = [];
	for (let t = 0; t <= 130; t += 5) { tr = P.pushTrail(tr, t * 1000, 1 - ((t / 100) % 1)); }
	const g = P.ghostFrac({ ourFrac: 0.7, nowMs: 130000, lossMs: 60000, paceMs: 100000, trail: tr });
	assert.strictEqual(g.method, 'trail');
	assert.strictEqual(g.dir, -1);
	near(g.frac, 0.3, 1e-9);
	near(g.laps, 0.6, 1e-9);
	const short = P.pushTrail(P.pushTrail([], 0, 0.5), 10000, 0.45);
	const p = P.ghostFrac({ ourFrac: 0.45, nowMs: 10000, lossMs: 60000, paceMs: 100000, trail: short });
	assert.strictEqual(p.method, 'pace');
	assert.strictEqual(p.dir, -1);
		near(p.frac, 0.05, 1e-9);
});

test('outline in the driving direction, pace: behind is lower; direction unknown is taken as forward and says so', () => {
	let tr = [];
	for (let t = 0; t <= 20; t += 5) { tr = P.pushTrail(tr, t * 1000, 0.5 + t * 0.002); }
	const g = P.ghostFrac({ ourFrac: 0.54, nowMs: 20000, lossMs: 60000, paceMs: 100000, trail: tr });
	assert.strictEqual(g.dir, 1);
	assert.strictEqual(g.dirKnown, true);
	near(g.frac, 0.94, 1e-9);
	const u = P.ghostFrac({ ourFrac: 0.5, nowMs: 0, lossMs: 60000, paceMs: 100000, trail: [] });
	assert.strictEqual(u.dir, 1);
	assert.strictEqual(u.dirKnown, false);
});

test('arc and cars between follow the driving direction in both outlines', () => {
	// Driving up the fractions: ghost 0.3, car 0.7: a car at 0.5 is between; 0.9 is not.
	assert.deepStrictEqual(P.carsBetween(0.7, 0.3, [{ car: 'A', frac: 0.5 }, { car: 'B', frac: 0.9 }], 1), ['A']);
	// Driving down the fractions: ghost 0.7, car 0.3 (it came from 0.7): a car at 0.5 is between; 0.1 is not.
	assert.deepStrictEqual(P.carsBetween(0.3, 0.7, [{ car: 'A', frac: 0.5 }, { car: 'B', frac: 0.1 }], -1), ['A']);
	// Across the line in the reversed outline: car 0.9, ghost 0.2 (it came down through 0.0); 0.05 and 0.95 are on the way, 0.5 is not.
	assert.deepStrictEqual(P.carsBetween(0.9, 0.2, [{ car: 'A', frac: 0.05 }, { car: 'B', frac: 0.95 }, { car: 'C', frac: 0.5 }], -1).sort(), ['A', 'B']);
	// The arc runs over the outline from the ghost to the car in driving order: in the outline's order, 0.3 → 0.7 either way.
	assert.deepStrictEqual(P.arcEnds(0.7, 0.3, -1, 0.4), { from: 0.3, to: 0.7, whole: false, usLast: false });
	assert.deepStrictEqual(P.arcEnds(0.3, 0.7, 1, 0.4), { from: 0.3, to: 0.7, whole: false, usLast: true });
	assert.strictEqual(P.arcEnds(0.5, 0.5, 1, 1).whole, true, 'a full lap back is the whole lap');
});


// ── Actions ──
const plan = { greenLossMs: 60000, greenNote: 'the sheet’s pit loss', cautionFactor: 1.6, cautionFromPlan: true, pitLaneMs: 20000, minStopMs: 30000, secsToFull: 50, secsToAdd: 20 };
const byId = (list) => Object.fromEntries(list.map((a) => [a.id, a]));

test('actions: box now costs the green pit loss and says where it came from', () => {
	const a = byId(P.actions(plan));
	assert.strictEqual(a.now.lossMs, 60000);
	assert.ok(/60 s/.test(a.now.source) && /sheet/.test(a.now.source), a.now.source);
});

test('actions: a yellow stop costs less than green, by the plan’s caution factor', () => {
	const a = byId(P.actions(plan));
	assert.strictEqual(a.yellow.lossMs, 60000 / 1.6);
	assert.ok(a.yellow.lossMs < a.now.lossMs);
	assert.ok(/1\.6/.test(a.yellow.source) && /plan/.test(a.yellow.source));
	assert.ok(/default/.test(byId(P.actions(Object.assign({}, plan, { cautionFromPlan: false }))).yellow.source), 'a default factor is said to be a default');
});

test('actions: fuel only is shorter than a full fill, each pit lane + the longer of the minimum stop and the fill', () => {
	const a = byId(P.actions(plan));
	assert.strictEqual(a.fuel.lossMs, 20000 + 30000, '20 s of fuel is under the 30 s minimum stop');
	assert.strictEqual(a.full.lossMs, 20000 + 50000);
	assert.ok(a.fuel.lossMs < a.full.lossMs);
	assert.ok(/minimum stop/.test(a.fuel.source) && /tyres/.test(a.full.source));
});

test('actions: a figure the plan lacks leaves that ghost out and says what to set, never a number', () => {
	let a = byId(P.actions(Object.assign({}, plan, { secsToFull: null, secsToAdd: null })));
	assert.strictEqual(a.full.lossMs, null);
	assert.strictEqual(a.fuel.lossMs, null);
	assert.ok(/^Full fill: set the stop time in the plan/.test(a.full.why), a.full.why);
	assert.strictEqual(a.now.lossMs, 60000, 'the others stand');
	a = byId(P.actions(Object.assign({}, plan, { pitLaneMs: null })));
	assert.strictEqual(a.full.lossMs, null);
	assert.ok(/pit-lane time/.test(a.full.why));
	a = byId(P.actions(Object.assign({}, plan, { greenLossMs: null })));
	assert.deepStrictEqual([a.now.lossMs, a.yellow.lossMs, a.laps.lossMs], [null, null, null]);
	a = byId(P.actions(Object.assign({}, plan, { cautionFactor: null })));
	assert.strictEqual(a.yellow.lossMs, null);
	assert.ok(/caution lap factor/.test(a.yellow.why));
});

test('actions: labels carry N', () => {
	assert.deepStrictEqual(P.actions(plan).map((a) => a.label), ['Now', 'Yellow', '+5 laps', 'Fuel only', 'Full fill']);
	const l = byId(P.actions(Object.assign({}, plan, { laps: 8 }))).laps;
	assert.deepStrictEqual([l.label, l.name, l.laps], ['+8 laps', 'Box in 8 laps', 8]);
});

test('placeFor: a lower loss rejoins ahead of more cars', () => {
	const r = rel(['A', -10], ['B', 20], ['C', 40], ['D', 70]);
	assert.strictEqual(P.placeFor(r, 60000), 4);
	assert.strictEqual(P.placeFor(r, 60000 / 1.6), 3, 'yellow: C is now ahead of us');
	assert.strictEqual(P.placeFor(r, 40000), 4, 'a car at exactly the loss is ahead, as pitGhost counts');
});

test('project: rivals drift by their pace against ours, and a due stop costs them its loss', () => {
	const r = rel(['A', 50], ['B', 30], ['C', 10]);
	const p = P.project(r, { laps: 5, ourPaceMs: 100000, paceMs: { A: 99000, B: 100000 }, due: { B: { inLaps: 3, lossMs: 40000 } } });
	const g = Object.fromEntries(p.rel.map((x) => [x.car, x.gapMs]));
	assert.strictEqual(g.A, 50000 + 5 * -1000, 'A is a second a lap quicker: closes 5 s');
	assert.strictEqual(g.B, 30000 + 40000, 'B holds our pace but stops within the 5 laps');
	assert.strictEqual(g.C, 10000, 'no pace seen: held');
	assert.strictEqual(p.held, 1);
	const late = P.project(rel(['B', 30]), { laps: 5, ourPaceMs: 1, paceMs: { B: 1 }, due: { B: { inLaps: 6, lossMs: 40000 } } });
	assert.strictEqual(late.rel[0].gapMs, 30000, 'a stop due after the N laps is not counted');
});

test('+N laps: the projected field gives a different place from now', () => {
	const r = rel(['A', 50], ['B', 30], ['C', 10]);
	const proj = P.project(r, { laps: 5, ourPaceMs: 100000, paceMs: { A: 99000, B: 100000, C: 100000 }, due: { B: { inLaps: 3, lossMs: 40000 } } }).rel;
	assert.strictEqual(P.placeFor(r, 60000), 4);
	assert.strictEqual(P.placeFor(proj, 60000), 3, 'B has stopped in the meantime: we rejoin ahead of it');
});

test('actions: each ghost is drawn on the map at the loss its strip row uses', () => {
	P.actions(Object.assign({}, plan, { laps: 5 })).forEach((a) => {
		assert.strictEqual(a.offsetMs, a.lossMs, a.id);
	});
	const laps = byId(P.actions(plan)).laps, now = byId(P.actions(plan)).now;
	assert.strictEqual(laps.offsetMs, now.offsetMs, 'a stop in 5 laps is the same stretch of track behind us as a stop now');
	assert.strictEqual(byId(P.actions(Object.assign({}, plan, { secsToFull: null }))).full.offsetMs, null);
});

test('compareItem: the place with the stop loss it was worked at', () => {
	assert.strictEqual(P.compareItem({ label: 'Now', place: 19, lossMs: 52000 }), 'Now P19 (52 s)');
	assert.strictEqual(P.compareItem({ label: 'Yellow', place: 14, lossMs: 31200 }), 'Yellow P14 (31 s)');
});

test('readPick: what a person saved, or the defaults', () => {
	assert.deepStrictEqual(P.readPick(null), { on: ['now', 'yellow', 'laps'], laps: 5 });
	assert.deepStrictEqual(P.readPick({ on: ['full', 'bogus'], laps: 8 }), { on: ['full'], laps: 8 });
	assert.strictEqual(P.readPick({ on: [], laps: 99 }).laps, 5);
});

// ── Edges of the strip, the trail and the plan's numbers ────────────────────

test('layout: a car level with us is behind us; one level with the farthest ghost still counts as within it', () => {
	assert.deepStrictEqual(ids(P.layout(rel(['A', 0]), [G('now', 60)], null)), ['us', 'A', 'ghost:now']);
	// Cars at 10, 20 and 60 s are within the 60 s ghost, so 2 more are kept: 80 and 100; 120 is counted out.
	const r = P.layout(rel(['a', 10], ['b', 20], ['c', 60], ['d', 80], ['e', 100], ['f', 120]), [G('now', 60)], null);
	assert.deepStrictEqual([r.hiddenBehind, r.hiddenAhead], [1, 0]);
});

test('layout: at most 16 cars behind us are shown, by default', () => {
	const many = [];
	for (let i = 1; i <= 20; i++) { many.push([`b${i}`, i]); }
	const r = P.layout(rel(...many), [G('now', 30)], null);
	assert.strictEqual(r.hiddenBehind, 4);
});

test('layout: cars under 5 % of the strip apart are pushed to 5 %; us alone sits in the middle', () => {
	const r = P.layout(rel(['C', 1], ['D', 100]), [], null);
	// Gaps 1 and 99 add to 100, so the minimum is 5: C sits 5 on a strip of 104.
	near(r.items.find((i) => i.car === 'C').x, 5 / 104, 1e-9);
	assert.strictEqual(P.layout([], [], null).items[0].x, 0.5);
});

test('dropsBehind: the cars from level with us to exactly the stop loss behind, nearest first, 3 shown by default', () => {
	const d = P.dropsBehind(rel(['A', 0], ['B', 60], ['C', 61], ['D', -5], ['E', 30], ['F', 40], ['G', 50]), 60000);
	assert.deepStrictEqual(d, { cars: ['A', 'E', 'F'], more: 2 });
	assert.deepStrictEqual(P.dropsBehind(rel(['B', 60]), 60000).cars, ['B']);
});

test('carsBetween: from the ghost up to us, the car on the ghost counted and the one on us not; nearest first', () => {
	const cars = [{ car: 'us', frac: 0.5 }, { car: 'on', frac: 0.3 }, { car: 'mid', frac: 0.4 }, { car: 'out', frac: 0.2 }];
	assert.deepStrictEqual(P.carsBetween(0.5, 0.3, cars, 1), ['mid', 'on']);
});

test('trail: a sample exactly 5 minutes old stays; one older goes', () => {
	let tr = P.pushTrail(null, 0, 0.1);
	assert.strictEqual(P.pushTrail(tr, 300000, 0.2).length, 2);
	assert.strictEqual(P.pushTrail(tr, 300001, 0.2).length, 1);
});

test('direction: 0.03 of a lap of movement settles it, less does not; one fix never does', () => {
	const t = (net) => [{ t: 0, frac: 0, prog: 0 }, { t: 1, frac: net, prog: net }];
	assert.strictEqual(P.direction(t(0.03)), 1);
	assert.strictEqual(P.direction(t(0.02)), null);
	assert.strictEqual(P.direction(t(-0.04)), -1);
	assert.strictEqual(P.direction(t(0.25), { minLaps: 0.25 }), 1);
	assert.strictEqual(P.direction([{ t: 0, frac: 0, prog: 0 }], { minLaps: 0 }), null);
});

test('ghostFrac: the trail stands for the car when it reaches back to the stop and was updated in the last 8 s', () => {
	const tr = [{ t: 0, frac: 0, prog: 0 }, { t: 60000, frac: 0.5, prog: 0.5 }];
	const g = P.ghostFrac({ ourFrac: 0.5, nowMs: 60000, lossMs: 60000, paceMs: null, trail: tr });
	assert.deepStrictEqual([g.method, g.frac, g.laps, g.dir, g.dirKnown], ['trail', 0, 0.5, 1, true], 'the trail starts exactly at the stop');
	assert.strictEqual(P.ghostFrac({ ourFrac: 0.5, nowMs: 68000, lossMs: 68000, paceMs: null, trail: tr }).method, 'trail', 'newest sample exactly 8 s old');
	assert.strictEqual(P.ghostFrac({ ourFrac: 0.5, nowMs: 68001, lossMs: 68001, paceMs: null, trail: tr }), null, 'older than 8 s, and no pace');
	assert.strictEqual(P.ghostFrac({ ourFrac: 0.5, nowMs: 60000, lossMs: 60001, paceMs: null, trail: tr }), null, 'the trail does not reach back far enough');
});

test('ghostFrac: a trail never puts the ghost a whole lap back; one fix is not a trail', () => {
	const far = [{ t: 0, frac: 0, prog: 0 }, { t: 100000, frac: 0.5, prog: 1.5 }];
	assert.strictEqual(P.ghostFrac({ ourFrac: 0.5, nowMs: 100000, lossMs: 100000, paceMs: null, trail: far }).laps, 0.999);
	const g = P.ghostFrac({ ourFrac: 0.5, nowMs: 4000, lossMs: 4000, paceMs: 100000, trail: [{ t: 0, frac: 0.4, prog: 0 }] });
	assert.strictEqual(g.method, 'pace');
	assert.strictEqual(g.dirKnown, false);
	near(g.frac, 0.46, 1e-9);
});

test('actions: costs are rounded to a tenth of a second; a loss that is 0, not finite or not a number is no figure', () => {
	assert.strictEqual(P.actions({ greenLossMs: 75340, greenNote: 'the plan' })[0].source, 'Stop costs 75.3 s.\nFrom the plan.');
	assert.strictEqual(P.actions({ greenLossMs: 75360, greenNote: 'the plan' })[0].source, 'Stop costs 75.4 s.\nFrom the plan.');
	[0, -5, Infinity, NaN, '75000', null].forEach((v) => {
		const a = P.actions({ greenLossMs: v, cautionFactor: 2 });
		assert.strictEqual(a[0].lossMs, null, String(v));
		assert.strictEqual(a[0].why, 'Box now: set the pit loss in the plan.');
	});
});

test('actions: the laps option is rounded; 0 or none is 5', () => {
	const l = (n) => P.actions({ greenLossMs: 70000, laps: n })[2];
	assert.deepStrictEqual([l(2.6).label, l(2.6).name, l(2.6).laps], ['+3 laps', 'Box in 3 laps', 3]);
	assert.strictEqual(l(0).label, '+5 laps');
	assert.strictEqual(l(2.4).label, '+2 laps');
});

test('actions: under yellow needs a caution factor over 1, as a number', () => {
	const y = (f) => P.actions({ greenLossMs: 90000, cautionFactor: f })[1];
	assert.strictEqual(y(2).lossMs, 45000);
	[1, '3', 0.5].forEach((f) => {
		assert.strictEqual(y(f).lossMs, null, String(f));
		assert.strictEqual(y(f).why, 'Box now under yellow: set the caution lap factor in the plan.');
	});
});

test('actions: a fuel or fill stop is the pit lane and the stop; the plan\'s minimum stop only when it is longer', () => {
	const inp = { greenLossMs: 75000, pitLaneMs: 20000, secsToAdd: 20, secsToFull: 40 };
	const by = (o) => { const a = P.actions(Object.assign({}, inp, o)); return { fuel: a[3], full: a[4] }; };
	assert.strictEqual(by({}).fuel.lossMs, 40000);
	assert.strictEqual(by({}).fuel.source, 'Stop costs 40 s.\nPit lane 20 s + stop 20 s (fuel for the finish).\nNot counted: tyres, driver change.');
	assert.strictEqual(by({}).full.source, 'Stop costs 60 s.\nPit lane 20 s + stop 40 s (a fill from the tank now).\nNot counted: tyres, driver change.');
	assert.strictEqual(by({ minStopMs: 30000 }).fuel.lossMs, 50000);
	assert.strictEqual(by({ minStopMs: 30000 }).fuel.source, 'Stop costs 50 s.\nPit lane 20 s + stop 30 s (the plan’s minimum stop).\nNot counted: tyres, driver change.');
	assert.strictEqual(by({ minStopMs: 20000 }).fuel.source.indexOf('minimum'), -1, 'equal is not longer');
	assert.strictEqual(by({ secsToFull: null }).fuel.lossMs, 40000, 'with no time to fill, the fuel for the finish stands alone');
	assert.strictEqual(by({ secsToAdd: 50 }).fuel.lossMs, 60000, 'the tank fills before the finish needs are met: the shorter');
});

test('project: a rival due to stop in exactly the laps moved on loses its stop; one due a lap later does not', () => {
	const o = (inLaps) => ({ laps: 3, ourPaceMs: 100000, paceMs: { A: 100000 }, due: { A: { inLaps, lossMs: 20000 } } });
	assert.strictEqual(P.project([{ car: 'A', gapMs: 10000 }], o(3)).rel[0].gapMs, 30000);
	assert.strictEqual(P.project([{ car: 'A', gapMs: 10000 }], o(4)).rel[0].gapMs, 10000);
});

test('compareItem: the loss is rounded to the second', () => {
	assert.strictEqual(P.compareItem({ label: 'Now', place: 19, lossMs: 59600 }), 'Now P19 (60 s)');
	assert.strictEqual(P.compareItem({ label: 'Now', place: 19, lossMs: 60400 }), 'Now P19 (60 s)');
});

test('readPick: laps from 1 to 50, rounded; anything else is 5; nothing saved is the default three', () => {
	const l = (n) => P.readPick({ on: [], laps: n }).laps;
	assert.deepStrictEqual([l(1), l(50), l(2.5), l(0.9), l(51), l(0)], [1, 50, 3, 5, 5, 5]);
	assert.strictEqual(l(2.4), 2);
	assert.deepStrictEqual(P.readPick({ on: ['now', 'bogus', 'full'] }).on, ['now', 'full']);
	assert.deepStrictEqual(P.readPick(null), { on: ['now', 'yellow', 'laps'], laps: 5 });
	assert.deepStrictEqual(P.readPick({ on: 'now' }), { on: ['now', 'yellow', 'laps'], laps: 5 });
});

console.log(passed + ' passed');
