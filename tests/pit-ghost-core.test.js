// Tests for public/js/pit-ghost-core.js (the Pit ghost window's strip and track ghost). Run: node tests/pit-ghost-core.test.js
const assert = require('assert');
const P = require('../public/js/pit-ghost-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' expected ' + b + ' ±' + tol + ', got ' + a); }
const rel = (...pairs) => pairs.map(([car, s]) => ({ car, gapMs: s * 1000 }));
const ids = (row) => row.items.map((i) => i.kind === 'car' ? i.car : i.kind);

test('strip: cars sit by time gap, ahead on the left, our car and then the ghost in order', () => {
	const r = P.stripRow(rel(['A', -20], ['B', -5], ['C', 10], ['D', 30], ['E', 90]), 60000, null, false);
	assert.deepStrictEqual(ids(r), ['A', 'B', 'us', 'C', 'D', 'ghost', 'E']);
	assert.strictEqual(r.place, 5, 'ahead of us: A B; between us and the ghost: C D; ghost is 5th');
	const x = Object.fromEntries(r.items.map((i) => [i.kind === 'car' ? i.car : i.kind, i.x]));
	const r0 = P.stripRow(rel(['A', -20], ['B', -5], ['C', 10], ['D', 30], ['E', 90]), 60000, null, false, { minShare: 0 });
	near(r0.items[2].x - r0.items[1].x, (r0.items[3].x - r0.items[2].x) * 0.5, 1e-9, 'B is 5 s ahead, C 10 s behind: spacing follows time, not count');
	assert.ok(x.us > x.B && x.C > x.us);
	assert.strictEqual(r.items[0].x, 0);
	assert.strictEqual(r.items[r.items.length - 1].x, 1);
});

test('strip: a car at exactly the ghost\'s time is ahead of it, as pitGhost counts it', () => {
	const r = P.stripRow(rel(['A', 60]), 60000, null, false);
	assert.deepStrictEqual(ids(r), ['us', 'A', 'ghost']);
	assert.strictEqual(r.place, 2);
});

test('strip: a very long gap is shortened and flagged, not allowed to squash the cars', () => {
	const r = P.stripRow(rel(['A', 5], ['B', 600]), 4000, null, false, { capS: 40, minShare: 0 });
	const b = r.items.find((i) => i.car === 'B');
	assert.strictEqual(b.broken, true);
	assert.strictEqual(r.span, 5 + 40 + 0, 'us→ghost(4)→A(5): 5 s, then B capped to 40 s past A... ghost sits 4 s in');
});

test('strip: at most 6 cars ahead, and 6 behind the ghost; the rest are counted', () => {
	const many = [];
	for (let i = 1; i <= 10; i++) { many.push([`a${i}`, -i * 3]); many.push([`b${i}`, i * 20]); }
	const r = P.stripRow(rel(...many), 50000, null, false);
	assert.strictEqual(r.hiddenAhead, 4);
	assert.strictEqual(r.items.filter((i) => i.car[0] === 'a').length, 6);
	assert.deepStrictEqual(r.items.filter((i) => i.car[0] === 'a').map((i) => i.car), ['a6', 'a5', 'a4', 'a3', 'a2', 'a1'], 'the nearest six, farthest on the left');
	const g = r.items.findIndex((i) => i.kind === 'ghost');
	assert.strictEqual(r.items.length - 1 - g, 6, 'six cars past the ghost');
	assert.strictEqual(r.items.filter((i) => i.car[0] === 'b').length + r.hiddenBehind, 10);
});

test('strip: cars a second apart are pushed apart enough to read, in the same order; far ones keep their proportions', () => {
	const r = P.stripRow(rel(['A', -1.0], ['B', -0.5], ['C', 0.5], ['D', 55]), 60000, null, false, { minShare: 0.05, capS: 100 });
	assert.deepStrictEqual(ids(r), ['A', 'B', 'us', 'C', 'D', 'ghost']);
	for (let i = 1; i < r.items.length; i++) { if (r.items[i].t - r.items[i - 1].t <= 1) { assert.ok(r.items[i].x - r.items[i - 1].x >= 0.04, 'neighbours ' + i + ' apart by ' + (r.items[i].x - r.items[i - 1].x)); } }
	assert.ok(r.items[4].x - r.items[3].x > 0.5, 'the 54.5 s gap to D still dominates');
});

test('strip: no cars at all is just us and the ghost', () => {
	const r = P.stripRow([], 60000, null, false);
	assert.deepStrictEqual(ids(r), ['us', 'ghost']);
	assert.strictEqual(r.place, 1);
});

test('strip: after their stops the due cars move back by their loss, and the ghost may gain places', () => {
	const g = { now: { rel: rel(['A', 30], ['B', 50], ['C', 110]) }, afterDue: { lossMs: { A: 70000, B: 70000 } } };
	const s = P.strip(g, 60000);
	assert.strictEqual(s.now.place, 3, 'A and B are ahead of a ghost at +60 s');
	assert.strictEqual(s.after.place, 1, 'once both lose 70 s they are behind it');
	assert.deepStrictEqual(ids(s.after), ['us', 'ghost', 'A', 'C', 'B']);
	assert.ok(s.now.items.find((i) => i.car === 'A').due, 'marked due in the first row');
	assert.ok(s.after.items.find((i) => i.car === 'A').due);
	assert.strictEqual(s.now.items.find((i) => i.car === 'A').t, 30, 'not moved in the first row');
});

test('strip: nobody due is one row; no ghost numbers is null', () => {
	assert.strictEqual(P.strip({ now: { rel: rel(['A', 3]) }, afterDue: null }, 60000).after, null);
	assert.strictEqual(P.strip({ now: null, afterDue: null }, 60000), null);
	assert.strictEqual(P.strip(null, 60000), null);
});

test('lanes: close labels stagger, spaced ones share a lane', () => {
	assert.deepStrictEqual(P.lanes([0, 0.01, 0.02, 0.5, 0.9], 0.05), [0, 1, 2, 0, 0]);
	assert.deepStrictEqual(P.lanes([0, 0.001, 0.002, 0.003], 0.05, 3), [0, 1, 2, 2], 'never more lanes than allowed');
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

console.log(passed + ' passed');
