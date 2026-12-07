// Tests for public/js/timing-source.js (Red Mist first, Race Monitor as the backup). Run: node tests/timing-source.test.js
const assert = require('assert');
const T = require('../public/js/timing-source.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.stack); process.exitCode = 1; }
}

const t0 = 1765000000000;
/** Red Mist delivering at `now` (an update a second ago). */
const rmOk = (now) => ({ configured: true, live: true, state: 'live', lastData: now - 1000 });
const rmon = { configured: true, live: true };

/** Run steps at the given times with input(now): the decisions in order. */
function run(times, input) {
	let prev = null;
	return times.map((now) => (prev = T.step(prev, input(now), now)));
}
const secs = (from, to, every) => { const out = []; for (let s = from; s <= to; s += every || 1) { out.push(t0 + s * 1000); } return out; };

test('Red Mist live and delivering: it is the source, Race Monitor stays closed', () => {
	const d = run(secs(0, 120, 5), (now) => ({ redmist: rmOk(now), racemonitor: rmon }));
	assert.ok(d.every((x) => x.source === 'redmist' && x.reason === 'Red Mist' && !x.wantRaceMonitor && x.wantRedMist));
});

test('no Red Mist event, or not live: Race Monitor, with why', () => {
	let d = T.step(null, { redmist: { configured: false }, racemonitor: rmon }, t0);
	assert.strictEqual(d.source, 'racemonitor');
	assert.strictEqual(d.reason, 'Race Monitor (backup: Red Mist has no event for this race)');
	assert.strictEqual(d.wantRedMist, false);
	assert.strictEqual(d.wantRaceMonitor, true);
	d = T.step(null, { redmist: { configured: true, live: false, state: 'stopped' }, racemonitor: rmon }, t0);
	assert.strictEqual(d.source, 'racemonitor');
	assert.match(d.reason, /isn’t live for this event/);
	assert.strictEqual(d.wantRedMist, false);
	// Neither configured: nothing.
	assert.strictEqual(T.step(null, { redmist: { configured: false }, racemonitor: { configured: false } }, t0).source, null);
	// Red Mist only, not reachable, no backup: Red Mist stays (its own state shows).
	assert.strictEqual(T.step(null, { redmist: { configured: true, live: null, state: 'connecting' }, racemonitor: { configured: false } }, t0).source, 'redmist');
});

test('can\'t connect: Red Mist for 20 s (Race Monitor opened at 10 s, ready), then Race Monitor', () => {
	const d = run(secs(0, 30), () => ({ redmist: { configured: true, live: true, state: 'retrying', lastData: 0 }, racemonitor: rmon }));
	assert.ok(d.slice(0, 10).every((x) => x.source === 'redmist' && !x.wantRaceMonitor), 'no backup socket in the first 10 s');
	assert.ok(d.slice(10, 20).every((x) => x.source === 'redmist' && x.wantRaceMonitor), 'prewarmed');
	assert.strictEqual(d[20].source, 'racemonitor');
	assert.strictEqual(d[20].reason, 'Race Monitor (backup: Red Mist can’t be reached)');
	assert.strictEqual(d[20].probe, true, 'Red Mist keeps being tried, slowly');
});

test('Red Mist goes quiet: fails over only once Race Monitor is live; a quiet Race Monitor means stay', () => {
	// Data stopped at 0 s: stale past 20 s, failover 20 s after that.
	const quiet = () => ({ configured: true, live: true, state: 'live', lastData: t0 });
	let d = run(secs(0, 60), () => ({ redmist: quiet(), racemonitor: { configured: true, live: false } }));
	assert.ok(d.every((x) => x.source === 'redmist'), 'no live backup: stay on Red Mist');
	assert.strictEqual(d[30].problem, 'quiet');
	d = run(secs(0, 60), () => ({ redmist: quiet(), racemonitor: rmon }));
	const first = d.findIndex((x) => x.source === 'racemonitor');
	assert.strictEqual(first, 41, 'stale after 20 s, then 20 s of failing');
	assert.match(d[first].reason, /has gone quiet/);
});

test('recovery: back to Red Mist only after 60 s delivering, and never flapping', () => {
	// 0–40 s Red Mist dead (failover at 20 s), then it flickers (ok 10 s, dead 10 s) until 200 s, then steady.
	const okAt = (s) => s >= 200 || (s >= 40 && Math.floor((s - 40) / 10) % 2 === 0);
	const d = run(secs(0, 400), (now) => {
		const s = (now - t0) / 1000;
		return { redmist: okAt(s) ? rmOk(now) : { configured: true, live: true, state: 'retrying', lastData: 0 }, racemonitor: rmon };
	});
	const switches = d.filter((x, i) => i > 0 && x.source !== d[i - 1].source).map((x) => [(x.since - t0) / 1000, x.source]);
	assert.deepStrictEqual(switches, [[20, 'racemonitor'], [260, 'redmist']]);
	assert.match(d[220].reason, /is back, switching shortly/);
	assert.strictEqual(d[260].wantRaceMonitor, false, 'the backup closes at the switch');
	assert.strictEqual(d[260].probe, false);
});

test('the backup with nothing live while Red Mist has an event: Red Mist shows its own state', () => {
	let prev = T.step(null, { redmist: { configured: true, live: true, state: 'retrying' }, racemonitor: rmon }, t0);
	prev = T.step(prev, { redmist: { configured: true, live: true, state: 'retrying' }, racemonitor: rmon }, t0 + 25000);
	assert.strictEqual(prev.source, 'racemonitor');
	// Race Monitor says it has nothing: only after FAILOVER_MS of that does Red Mist show its own state.
	const empty = { configured: true, live: false };
	prev = T.step(prev, { redmist: { configured: true, live: true, state: 'nosession' }, racemonitor: empty }, t0 + 30000);
	assert.strictEqual(prev.source, 'racemonitor', 'one "no session" from Race Monitor is not enough');
	prev = T.step(prev, { redmist: { configured: true, live: true, state: 'nosession' }, racemonitor: empty }, t0 + 49000);
	assert.strictEqual(prev.source, 'racemonitor');
	prev = T.step(prev, { redmist: { configured: true, live: true, state: 'nosession' }, racemonitor: empty }, t0 + 50000);
	assert.strictEqual(prev.source, 'redmist');
	// Red Mist's event ends (not live any more, and its feed has been failing) and Race Monitor is live: Race Monitor straight away.
	prev = T.step(prev, { redmist: { configured: true, live: false, state: 'nosession' }, racemonitor: rmon }, t0 + 51000);
	assert.strictEqual(prev.source, 'racemonitor');
	assert.match(prev.reason, /isn’t live/);
});

test('a Red Mist session with cars but none of ours is a wrong event: Race Monitor takes over after the failover time', () => {
	const noCar = (now) => Object.assign(rmOk(now), { ourCar: false });
	const d = run(secs(0, 60, 2), (now) => ({ redmist: noCar(now), racemonitor: rmon }));
	assert.strictEqual(d[0].source, 'redmist');
	const at = d.findIndex((x) => x.source === 'racemonitor');
	assert.strictEqual(at, 10, 'after FAILOVER_MS (20 s)');
	assert.strictEqual(d[at].reason, 'Race Monitor (backup: Red Mist doesn’t list our car)');
	assert.ok(d[at - 1].wantRaceMonitor, 'prewarmed');
	// No cars yet, or no car of ours to look for: not counted against it.
	assert.ok(run(secs(0, 60, 2), (now) => ({ redmist: Object.assign(rmOk(now), { ourCar: null }), racemonitor: rmon })).every((x) => x.source === 'redmist'));
});

test('the event list saying "not live" never stops a delivering feed; it stops a failing one after the failover time, and keeps a stopped one stopped', () => {
	let d = run(secs(0, 300, 2), (now) => ({ redmist: Object.assign(rmOk(now), { live: false }), racemonitor: rmon }));
	assert.ok(d.every((x) => x.source === 'redmist' && x.wantRedMist && !x.wantRaceMonitor), 'delivering: the list is ignored');
	d = run(secs(0, 30, 2), (now) => ({ redmist: { configured: true, live: false, state: 'retrying', lastData: 0 }, racemonitor: rmon }));
	assert.ok(d[0].wantRedMist && d[9].wantRedMist, 'still trying for 20 s');
	assert.ok(!d[10].wantRedMist && d[10].source === 'racemonitor');
	assert.strictEqual(T.step(null, { redmist: { configured: true, live: false, state: 'stopped' }, racemonitor: rmon }, t0).wantRedMist, false, 'not started over a "not live" list');
});

console.log('timing-source: ' + passed + ' passed');
