// Tests for public/js/redmist.js (Red Mist live timing). Run: node tests/redmist.test.js
// Driven by real stored laps from WRL COTA 2026 (tests/fixtures/redmist-cota-35.json, names replaced).
const assert = require('assert');
const R = require('../public/js/rmonitor.js');
const RM = require('../public/js/redmist.js');
const M = require('../public/js/msgpack.js');
const P = require('./redmist-replay.js');
const rows = require('./fixtures/redmist-cota-35.json').rows;

let passed = 0;
const pending = [];
function test(name, fn) {
	try {
		const r = fn();
		if (r && typeof r.then === 'function') {
			pending.push(r.then(() => { passed++; }, (e) => { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }));
			return;
		}
		passed++;
	} catch (e) { console.error('FAIL ' + name + '\n  ' + e.stack); process.exitCode = 1; }
}

const START = Date.UTC(2026, 11, 6, 14, 0, 0);   // the wall clock when race time was 0, for these tests
const rowsOf = (n) => rows.filter((r) => r.n === n).sort((a, b) => a.llp - b.llp);
const row = (n, lap) => rows.find((r) => r.n === n && r.llp === lap);

/** The session at race time atMs: the snapshot then, and the live feed after it up to untilMs. */
function sessionAt(atMs, untilMs) {
	const s = new RM.Session();
	s.applyState(P.snapshotAt(rows, atMs), START + atMs);
	for (const ev of P.replay(rows)) {
		if (ev.atMs <= atMs || ev.atMs > untilMs) { continue; }
		if (ev.session) { s.applySessionPatch(ev.session, START + ev.atMs); } else { s.applyCarPatches(ev.cars, START + ev.atMs); }
	}
	return s;
}

test('the snapshot gives the field: names, classes, laps, times, positions', () => {
	const at = P.toMs(row('979', 5).ttm);
	const s = sessionAt(at, at);
	const us = s.byNumber('979');
	assert.strictEqual(s.name, 'Sunday - 7 hour');
	assert.strictEqual(s.sessionId, '35');
	assert.strictEqual(s.flag, 'Green');
	assert.strictEqual(us.name, 'Team 979');
	assert.strictEqual(us.classId, 'GTO');
	assert.strictEqual(s.classes.GTO, 'GTO');
	assert.strictEqual(us.laps, 5);
	assert.strictEqual(us.totalMs, P.toMs(row('979', 5).ttm));
	assert.strictEqual(us.lastMs, P.toMs(row('979', 5).ltm));
	assert.strictEqual(us.position, row('979', 5).ovp);
	assert.strictEqual(us.driver, 'Driver 979-1');
	assert.ok(us.lat > 30 && us.lat < 30.2 && us.lon < -97.6, 'GPS kept');
	assert.strictEqual(s.order('GTO').length, 5);
	// The lap the snapshot holds is a crossing: it's how a switch of source lines up with laps already sent.
	assert.deepStrictEqual(s.crossings('979').map((x) => x.lap), [5]);
});

test('laps after the snapshot become crossings, history and gaps, matching the stored laps exactly', () => {
	const from = P.toMs(row('979', 3).ttm);
	const to = P.toMs(row('979', 11).ttm);
	const s = sessionAt(from, to);
	const xs = s.crossings('979');
	assert.deepStrictEqual(xs.map((x) => x.lap), [3, 4, 5, 6, 7, 8, 9, 10, 11]);
	xs.forEach((x) => {
		const r = row('979', x.lap);
		assert.strictEqual(x.lapMs, P.toMs(r.ltm), 'lap ' + x.lap + ' time');
		assert.strictEqual(x.totalMs, P.toMs(r.ttm), 'lap ' + x.lap + ' race time');
		assert.strictEqual(x.crossedMs, START + x.totalMs, 'crossed at the start plus its race time');
	});
	// Race gap to another GTO car at a lap both completed: the difference of their race times there.
	const other = s.byNumber('316');
	const lap = Math.min(other.laps, s.byNumber('979').laps);
	const g = R.gap(s.byNumber('979'), other);
	if (P.toMs(row('316', lap).ttm) >= P.toMs(row('979', lap).ttm)) {
		assert.strictEqual(g.ms, P.toMs(row('316', lap).ttm) - P.toMs(row('979', lap).ttm));
	}
	const a = R.around(s, '979');
	assert.strictEqual(a.classSize, 5);
	assert.ok(a.ahead || a.behind, 'a car around us');
});

test('the pit lap: lap included pit, pit count and duration kept; a placeholder pit time is dropped', () => {
	const at = P.toMs(row('979', 12).ttm);
	const s = sessionAt(P.toMs(row('979', 11).ttm), at);
	const us = s.byNumber('979');
	assert.strictEqual(us.laps, 12);
	assert.strictEqual(us.lapIncludedPit, true);
	assert.strictEqual(us.lastPitMs, row('979', 12).lpsd);
	assert.strictEqual(us.pitEntryMs, null, '0001-04-11 is Red Mist\'s placeholder, not a time');
	assert.strictEqual(us.pitStopStartMs, Date.parse(row('979', 12).pst));
});

test('each crossing is marked as it stood at the line: track flag, driver, and whether the lap took in a stop', () => {
	const s = sessionAt(P.toMs(row('979', 1).ttm), P.toMs(row('979', 14).ttm));
	const xs = s.crossings('979');
	assert.deepStrictEqual(xs.map((x) => x.lap), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
	assert.deepStrictEqual(xs.filter((x) => x.pit).map((x) => x.lap), [12], 'lap 12 took in the stop');
	assert.deepStrictEqual(xs.map((x) => x.flag), rows.filter((r) => r.n === '979').sort((a, b) => a.llp - b.llp).map((r) => Number(r.flg)));
	assert.strictEqual(xs[3].flag, 2, 'lap 4 crossed under yellow');
	assert.ok(xs.every((x) => x.driver === 'Driver 979-1'));
	// Race Monitor knows none of these: absent, not false.
	const r = new R.Session();
	r.feed(['$A,"5","62","5","Cody","F","USA",1', '$F,9999,"00:50:00","10:10:00","00:10:00","Green"', '$J,"5","00:01:32.100","00:06:10.500"', '$G,3,"5",4,"00:06:10.500"'].join('\n'), START);
	const rx = r.crossings('62');
	assert.ok(rx.length === 1 && !('pit' in rx[0]) && !('flag' in rx[0]) && !('driver' in rx[0]));
});

test('in-class and overall gap texts: cg/og to the car ahead, cd/od to the leader', () => {
	const at = P.toMs(row('316', 8).ttm);
	const s = sessionAt(at, at);
	const c = s.byNumber('316');
	assert.strictEqual(c.classGapText, '0.348');
	assert.strictEqual(((P.toMs(row('316', 8).ttm) - P.toMs(row('979', 8).ttm)) / 1000).toFixed(3), '0.348', 'the gap is to 979, the car just ahead');
	assert.strictEqual(c.classDiffText, '8.645');
	assert.ok(Number(c.classDiffText) > Number(c.classGapText));
});

test('a lap time arriving on its own pairs with the crossing at the race time held', () => {
	const s = new RM.Session();
	const a = new Array(73).fill(null);
	a[2] = '979'; a[4] = 'GTO'; a[15] = 7; a[13] = '01:00:00.000';
	s.applyCarPatches([a], START);
	const b = new Array(73).fill(null);
	b[2] = '979'; b[14] = '00:02:31.500';
	s.applyCarPatches([b], START + 50);
	assert.deepStrictEqual(s.crossings('979').map((x) => [x.lap, x.lapMs, x.totalMs]), [[7, 151500, 3600000]]);
	// A repeat of the same lap count (another field changed) doesn't make a second crossing.
	const c = new Array(73).fill(null);
	c[2] = '979'; c[15] = 7; c[13] = '01:00:00.000'; c[20] = 3;
	s.applyCarPatches([c], START + 900);
	assert.strictEqual(s.crossings('979').length, 1);
	assert.strictEqual(s.byNumber('979').position, 3);
});

test('a patch never changes the session: only the snapshot\'s id does', () => {
	const s = sessionAt(P.toMs(row('979', 4).ttm), P.toMs(row('979', 4).ttm));
	const p = new Array(38).fill(null);
	p[2] = 0; p[15] = 2;
	s.applySessionPatch(p, START);
	const q = new Array(38).fill(null);
	q[2] = 36;
	s.applySessionPatch(q, START);
	assert.strictEqual(s.sessionId, '35');
	assert.strictEqual(s.byNumber('979').laps, 4, 'cars kept');
	assert.strictEqual(s.flag, 'Yellow');
	assert.ok(s.named());
	const none = new Array(38).fill(null);
	none[2] = 0;
	s.applyState(none, START);
	assert.strictEqual(s.sessionId, '35', 'an id of 0 names no session');
	const unnamed = new RM.Session();
	unnamed.applyState(P.snapshotAt(rows, P.toMs(row('979', 4).ttm), { name: '' }), START);
	assert.ok(!unnamed.named());
});

test('a new session id starts afresh; flags read in Race Monitor\'s words; practice orders by best lap', () => {
	const s = sessionAt(P.toMs(row('979', 4).ttm), P.toMs(row('979', 4).ttm));
	const p = new Array(38).fill(null);
	p[2] = 36; p[3] = 'Practice'; p[8] = true; p[15] = 5;
	s.applyState(p, START);
	assert.strictEqual(Object.keys(s.cars).length, 0);
	assert.strictEqual(s.name, 'Practice');
	assert.strictEqual(s.flag, 'Finish');
	assert.strictEqual(s.sortMode, 'qualifying');
	const car = (n, best) => { const a = new Array(73).fill(null); a[2] = n; a[4] = 'GTO'; a[5] = best; return a; };
	s.applyCarPatches([car('1', '00:02:35.000'), car('2', '00:02:31.000'), car('3', '')], START);
	assert.deepStrictEqual(s.order('GTO').map((c) => c.number), ['2', '1', '3']);
	p[15] = 8;
	s.applyState(p, START);
	assert.strictEqual(s.flag, 'Code 60', 'Red Mist\'s codes read as Race Monitor\'s words');
});

test('the race clock gives the session start: the earliest now minus race time', () => {
	const s = new RM.Session();
	const p = (t) => { const a = new Array(38).fill(null); a[2] = 35; a[7] = t; return a; };
	s.applyState(p('01:00:00'), START + 3600000 + 700);
	s.applySessionPatch(p('01:00:01'), START + 3601000 + 200);
	assert.strictEqual(s.startedAt, START + 200);
});

// ── SignalR framing ───────────────────────────────────────────────────────

test('frames: a VarInt length then MessagePack; several to a frame; long ones use more length bytes', () => {
	const a = RM.frame([6]);
	assert.deepStrictEqual(Array.from(a), [2, 0x91, 6]);
	const big = RM.frame([1, {}, null, 'ReceiveCarPatches', [[P.carArray(rows[0])]], []]);
	assert.ok(big[0] & 0x80, 'two length bytes past 127');
	const both = new Uint8Array([...a, ...big]);
	const out = RM.unframe(both);
	assert.strictEqual(out.length, 2);
	assert.deepStrictEqual(out[0], [6]);
	assert.strictEqual(out[1][3], 'ReceiveCarPatches');
	assert.strictEqual(out[1][4][0][0][2], rows[0].n);
	assert.throws(() => RM.unframe(big.subarray(0, big.length - 1)), /past its frame/);
});

test('the handshake reply: {} then the separator, anything after it is messages; an error refuses', () => {
	const ok = new Uint8Array([...Buffer.from('{}\u001e'), ...RM.frame([6])]);
	const r = RM.handshakeReply(ok);
	assert.strictEqual(r.error, null);
	assert.deepStrictEqual(RM.unframe(r.rest), [[6]]);
	assert.strictEqual(RM.handshakeReply(Buffer.from('{"error":"nope"}\u001e')).error, 'nope');
	assert.strictEqual(RM.handshakeReply(Buffer.from('{}')), null, 'not complete yet');
	assert.strictEqual(RM.HANDSHAKE, '{"protocol":"messagepack","version":1}\u001e');
});

// ── Hub and Feed, against a fake socket ───────────────────────────────────

function fakeClock() {
	const c = { t: START, timers: [] };
	c.now = () => c.t;
	c.setTimeout = (fn, ms) => { const id = { fn, at: c.t + ms }; c.timers.push(id); return id; };
	c.clearTimeout = (id) => { c.timers = c.timers.filter((x) => x !== id); };
	c.advance = async (ms) => {
		const end = c.t + ms;
		for (;;) {
			c.timers.sort((x, y) => x.at - y.at);
			const next = c.timers[0];
			if (!next || next.at > end) { break; }
			c.timers.shift();
			c.t = next.at;
			next.fn();
			await flush();
		}
		c.t = end;
		await flush();
	};
	return c;
}
const flush = () => new Promise((r) => setImmediate(r));

/** A WebSocket the test plays the server for. */
function fakeSockets(server) {
	const made = [];
	function FakeWS(url) {
		this.url = url; this.sent = []; this.readyState = 0; made.push(this);
		setImmediate(() => { this.readyState = 1; this.onopen && this.onopen(); });
	}
	FakeWS.prototype.send = function (d) {
		this.sent.push(d);
		if (typeof d === 'string') { server.handshake(this, d); return; }
		RM.unframe(d).forEach((m) => server.message(this, m));
	};
	FakeWS.prototype.close = function () { if (this.readyState === 3) { return; } this.readyState = 3; setImmediate(() => this.onclose && this.onclose({ code: 1000 })); };
	FakeWS.prototype.receive = function (bytes) { this.onmessage && this.onmessage({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }); };
	FakeWS.prototype.drop = function () { this.readyState = 3; this.onclose && this.onclose({ code: 1006 }); };
	return { FakeWS, made };
}

function hubServer(opts) {
	opts = opts || {};
	const s = { subs: [], invocations: [] };
	s.handshake = (ws, text) => {
		s.hello = text;
		setImmediate(() => ws.receive(new Uint8Array(Buffer.from(opts.refuse ? '{"error":"no"}\u001e' : '{}\u001e'))));
	};
	s.message = (ws, m) => {
		if (m[0] === 1) {
			s.invocations.push(m);
			if (m[3] === 'SubscribeToEventV2') { s.subs.push(m[4][0]); }
			setImmediate(() => ws.receive(RM.frame([3, {}, m[2], 2])));
		}
		// The real server keeps the line alive with its own pings (every 15 s): answer each of ours with one.
		if (m[0] === 6 && !opts.mute) { setImmediate(() => ws.receive(RM.frame([6]))); }
	};
	return s;
}

test('the hub: handshake, a call and its completion, server calls dispatched, pings sent, silence closes', async () => {
	const clock = fakeClock();
	const server = hubServer({ mute: true });
	const { FakeWS, made } = fakeSockets(server);
	const hub = new RM.Hub('wss://example.test/hub', { WebSocket: FakeWS, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, now: clock.now });
	const got = [];
	hub.on('ReceiveCarPatches', (p) => got.push(p));
	let closed = null;
	hub.onclose((why) => { closed = why; });
	await hub.start();
	assert.strictEqual(server.hello, RM.HANDSHAKE);
	await hub.invoke('SubscribeToEventV2', [540]);
	assert.deepStrictEqual(server.subs, [540]);
	made[0].receive(RM.frame([1, {}, null, 'ReceiveCarPatches', [[P.carArray(rows[0])]], []]));
	assert.strictEqual(got.length, 1);
	await clock.advance(15000);
	assert.ok(made[0].sent.some((d) => typeof d !== 'string' && d.length === 3 && d[2] === 6), 'a ping');
	assert.strictEqual(closed, null);
	await clock.advance(15001);
	assert.match(String(closed), /no reply from Red Mist for 30 s/);
});

test('the hub: a refused handshake rejects start', async () => {
	const { FakeWS } = fakeSockets(hubServer({ refuse: true }));
	const hub = new RM.Hub('wss://x', { WebSocket: FakeWS });
	await assert.rejects(hub.start(), /refused the connection: no/);
});

function fakeFetch(answer) {
	const calls = [];
	const inits = [];
	const f = (url, init) => {
		calls.push(url);
		inits.push(init);
		const a = answer(url);
		return Promise.resolve({
			status: a.status, ok: a.status >= 200 && a.status < 300,
			arrayBuffer: () => Promise.resolve(a.body ? M.encode(a.body).buffer : new ArrayBuffer(0)),
			json: () => Promise.resolve(a.json),
		});
	};
	f.calls = calls;
	f.inits = inits;
	return f;
}

test('the feed: subscribes, takes the snapshot, then patches (one sent before the snapshot too)', async () => {
	const clock = fakeClock();
	const server = hubServer();
	const { FakeWS, made } = fakeSockets(server);
	const at = P.toMs(row('979', 5).ttm);
	const fetchFn = fakeFetch(() => ({ status: 200, body: P.snapshotAt(rows, at) }));
	const statuses = [];
	const feed = new RM.Feed({ eventId: 540, api: 'https://api.test', hub: 'wss://hub.test', fetch: fetchFn, WebSocket: FakeWS,
		now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, onStatus: (s) => statuses.push(s.state) });
	// A patch the server sends right after the subscribe, before the snapshot is in.
	const origMessage = server.message;
	server.message = (ws, m) => {
		origMessage(ws, m);
		if (m[3] === 'SubscribeToEventV2') {
			const p = P.carArray(row('979', 6));
			setImmediate(() => ws.receive(RM.frame([1, {}, null, 'ReceiveCarPatches', [[p]], []])));
		}
	};
	feed.start();
	await clock.advance(10);
	await flush(); await flush(); await flush(); await flush();
	assert.deepStrictEqual(server.subs, [540]);
	assert.match(fetchFn.calls[0], /GetCurrentSessionState\?eventId=540$/);
	assert.strictEqual(feed.status.state, 'live');
	assert.strictEqual(feed.session.byNumber('979').laps, 6, 'the early patch went on top of the snapshot');
	assert.deepStrictEqual(feed.session.crossings('979').map((x) => x.lap), [5, 6]);
	assert.ok(feed.connected());
	made[0].receive(RM.frame([1, {}, null, 'ReceiveCarPatches', [[P.carArray(row('979', 7))]], []]));
	assert.strictEqual(feed.session.byNumber('979').laps, 7);
	assert.strictEqual(feed.lastData, clock.t);
	// Dropped: retries on the backoff, keeping the session and its history.
	made[0].drop();
	assert.strictEqual(feed.status.state, 'retrying');
	assert.match(feed.status.text, /trying again in 1 s/);
	await clock.advance(1000);
	await flush(); await flush(); await flush(); await flush();
	assert.strictEqual(made.length, 2);
	assert.strictEqual(feed.status.state, 'live');
	assert.deepStrictEqual(feed.session.crossings('979').map((x) => x.lap), [5, 6, 7]);
	// Once the session is named, the snapshot is read again every 15 s.
	const reads = fetchFn.calls.length;
	await clock.advance(14000); await flush(); await flush();
	assert.strictEqual(fetchFn.calls.length, reads);
	await clock.advance(1000); await flush(); await flush();
	assert.strictEqual(fetchFn.calls.length, reads + 1);
	assert.strictEqual(fetchFn.inits[0].headers.Authorization, undefined, 'anonymous without a token');
	feed.stop();
	assert.strictEqual(feed.status.state, 'stopped');
	assert.ok(statuses.includes('connecting'));
});

test('the feed: no live session (404) says so and looks again on the backoff; quiet past 45 s reconnects', async () => {
	const clock = fakeClock();
	const { FakeWS, made } = fakeSockets(hubServer());
	let live = false;
	let down = false;
	const at = P.toMs(row('979', 5).ttm);
	const fetchFn = fakeFetch(() => (down ? { status: 503 } : live ? { status: 200, body: P.snapshotAt(rows, at) } : { status: 404 }));
	const feed = new RM.Feed({ eventId: 540, fetch: fetchFn, WebSocket: FakeWS, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	feed.start();
	await clock.advance(10); await flush(); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'nosession');
	await clock.advance(1000); await flush(); await flush(); await flush();
	assert.strictEqual(made.length, 2);
	assert.strictEqual(feed.status.state, 'nosession');
	assert.strictEqual(feed.attempt, 2, 'two looks so far: the next waits 2 s');
	live = true;
	await clock.advance(2000); await flush(); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'live');
	down = true;
	await clock.advance(51000); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'retrying');
	assert.match(feed.status.text, /no update from Red Mist for 45 s/);
	feed.stop();
});

test('the feed as a probe (Race Monitor standing in): a quiet connection goes after 15 s, the next look in 2 minutes', async () => {
	const clock = fakeClock();
	const { FakeWS, made } = fakeSockets(hubServer());
	const at = P.toMs(row('979', 5).ttm);
	let down = false;
	const feed = new RM.Feed({ eventId: 540, fetch: fakeFetch(() => (down ? { status: 503 } : { status: 200, body: P.snapshotAt(rows, at) })), WebSocket: FakeWS,
		now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	feed.setProbe(true);
	feed.start();
	await clock.advance(10); await flush(); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'live');
	down = true;
	await clock.advance(21000); await flush(); await flush();
	assert.match(feed.status.text, /no update from Red Mist for 15 s; trying again in 120 s/);
	await clock.advance(118000); await flush();
	assert.strictEqual(made.length, 1, 'not before 2 minutes');
	await clock.advance(3000); await flush(); await flush(); await flush();
	assert.strictEqual(made.length, 2);
	feed.stop();
});

test('the feed: live only once the snapshot names the session; a failed first read is tried again; an unnamed one goes after 30 s', async () => {
	const clock = fakeClock();
	const { FakeWS, made } = fakeSockets(hubServer());
	const at = P.toMs(row('979', 5).ttm);
	let answer = { status: 429 };
	const fetchFn = fakeFetch(() => answer);
	const feed = new RM.Feed({ eventId: 540, fetch: fetchFn, WebSocket: FakeWS, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	feed.start();
	await clock.advance(10); await flush(); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'connecting', 'a 429 is not "no session", and not live');
	answer = { status: 200, body: P.snapshotAt(rows, at, { name: '' }) };
	await clock.advance(5000); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'connecting', 'a session with no name is not live');
	assert.ok(!feed.connected());
	await clock.advance(25000); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'retrying');
	assert.match(feed.status.text, /no session from Red Mist in 30 s/);
	answer = { status: 200, body: P.snapshotAt(rows, at) };
	await clock.advance(1000); await flush(); await flush(); await flush(); await flush();
	assert.strictEqual(made.length, 2);
	assert.strictEqual(feed.status.state, 'live');
	assert.strictEqual(feed.session.name, 'Sunday - 7 hour');
	feed.stop();
});

test('the feed: ReceiveReset keeps the cars and reads the snapshot; a new session id there starts afresh', async () => {
	const clock = fakeClock();
	const { FakeWS, made } = fakeSockets(hubServer());
	const at = P.toMs(row('979', 5).ttm);
	let snap = P.snapshotAt(rows, at);
	const fetchFn = fakeFetch(() => ({ status: 200, body: snap }));
	const feed = new RM.Feed({ eventId: 540, fetch: fetchFn, WebSocket: FakeWS, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	feed.start();
	await clock.advance(10); await flush(); await flush(); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'live');
	const reads = fetchFn.calls.length;
	made[0].receive(RM.frame([1, {}, null, 'ReceiveReset', [], []]));
	assert.strictEqual(feed.session.byNumber('979').laps, 5, 'nothing wiped by the reset itself');
	await flush(); await flush();
	assert.strictEqual(fetchFn.calls.length, reads + 1, 'the reset reads the snapshot at once');
	assert.deepStrictEqual(feed.session.crossings('979').map((x) => x.lap), [5], 'same session id: carries on');
	snap = P.snapshotAt(rows, P.toMs(row('979', 2).ttm), { sid: 36, name: 'Race 2' });
	made[0].receive(RM.frame([1, {}, null, 'ReceiveReset', [], []]));
	await flush(); await flush();
	assert.strictEqual(feed.session.sessionId, '36');
	assert.strictEqual(feed.session.byNumber('979').laps, 2);
	assert.deepStrictEqual(feed.session.crossings('979').map((x) => x.lap), [2]);
	feed.stop();
});

test('the feed: a snapshot the same as the last is no news, so a frozen Red Mist goes quiet', async () => {
	const clock = fakeClock();
	const { FakeWS } = fakeSockets(hubServer());
	const frozen = P.snapshotAt(rows, P.toMs(row('979', 5).ttm));
	const texts = [];
	const feed = new RM.Feed({ eventId: 540, fetch: fakeFetch(() => ({ status: 200, body: frozen })), WebSocket: FakeWS,
		now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, onStatus: (st) => texts.push(st.text) });
	feed.start();
	await clock.advance(10); await flush(); await flush(); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'live');
	const first = feed.lastData;
	await clock.advance(20000); await flush(); await flush();
	assert.strictEqual(feed.lastData, first, 'four more identical snapshots change nothing');
	await clock.advance(30000); await flush(); await flush();
	assert.ok(texts.some((t) => /no update from Red Mist for 45 s/.test(t)), 'closed for quiet');
	await clock.advance(6000); await flush(); await flush();
	assert.strictEqual(feed.lastData, first, 'the same frozen state on a new connection is no news either');
	feed.stop();
});

test('an older snapshot never undoes a newer patch: fields it set, a lap count, a new session', () => {
	const at = P.toMs(row('979', 5).ttm);
	const s = new RM.Session();
	s.applyState(P.snapshotAt(rows, at), START);
	const since = s.seq;   // the next snapshot is asked for now…
	const flag = new Array(38).fill(null);
	flag[15] = 2; flag[5] = '05:00:00';
	s.applySessionPatch(flag, START + 1000);   // …and these patches land before it does
	s.applyCarPatches([P.carArray(row('979', 6))], START + 1000);
	const old = P.snapshotAt(rows, at, { name: 'Renamed' });   // still lap 5, green, 06:00:00 to go
	assert.strictEqual(s.applyState(old, START + 2000, since), true);
	assert.strictEqual(s.flag, 'Yellow', 'the patch\'s flag stands');
	assert.strictEqual(s.timeToGo, '05:00:00');
	assert.strictEqual(s.name, 'Renamed', 'a field no patch set since is taken');
	assert.strictEqual(s.byNumber('979').laps, 6, 'the patch\'s lap count stands');
	assert.deepStrictEqual(s.crossings('979').map((x) => x.lap), [5, 6]);
	// Even a snapshot asked for later never lowers a lap count.
	s.applyState(old, START + 3000);
	assert.strictEqual(s.byNumber('979').laps, 6);
	// A patch names session 36: a snapshot of 35 asked for before it is dropped; one of 36 starts the new session.
	const since2 = s.seq;
	const next = new Array(38).fill(null);
	next[2] = 36;
	s.applySessionPatch(next, START + 4000);
	assert.strictEqual(s.sessionId, '35', 'a patch never switches the session itself');
	assert.ok(s.newSessionPending());
	assert.strictEqual(s.applyState(P.snapshotAt(rows, at), START + 5000, since2), false);
	assert.strictEqual(s.byNumber('979').laps, 6);
	assert.strictEqual(s.applyState(P.snapshotAt(rows, P.toMs(row('979', 2).ttm), { sid: 36 }), START + 6000, since2), true);
	assert.strictEqual(s.sessionId, '36');
	assert.ok(!s.newSessionPending());
	assert.strictEqual(s.byNumber('979').laps, 2, 'a new session starts afresh');
});

test('a snapshot built before a crossing and a finish lands after them: neither is undone, and the history keeps each lap once', () => {
	const t9 = P.toMs(row('979', 9).ttm), t10 = P.toMs(row('979', 10).ttm);
	const s = new RM.Session();
	const old = P.snapshotAt(rows, t9 + 1000);
	s.applyState(old, START + t9 + 1000);
	const lap = []; lap[RM.CAR_INDEX.number] = '979'; lap[RM.CAR_INDEX.lastLapCompleted] = 10; lap[RM.CAR_INDEX.totalTime] = row('979', 10).ttm; lap[RM.CAR_INDEX.lastLapTime] = row('979', 10).ltm;
	s.applyCarPatches([lap], START + t10);
	const fin = []; fin[RM.SESSION_INDEX.currentFlag] = 5; fin[RM.SESSION_INDEX.timeToGo] = '00:00:00';
	s.applySessionPatch(fin, START + t10);
	s.applyState(JSON.parse(JSON.stringify(old)), START + t10 + 300);
	const us = s.byNumber('979');
	assert.strictEqual(s.flag, 'Finish');
	assert.strictEqual(s.timeToGo, '00:00:00');
	assert.strictEqual(us.laps, 10);
	s.applyState(P.snapshotAt(rows, t10 + 2000), START + t10 + 5300);
	assert.deepStrictEqual(us.history.map((h) => h.laps), [9, 10], 'each lap once');
	assert.deepStrictEqual(s.crossings('979').slice(-2).map((x) => x.lap), [9, 10]);
});

test('the feed: one snapshot read at a time; a reset during a slow read reads again as soon as it returns, and the old session never comes back', async () => {
	const clock = fakeClock();
	const { FakeWS, made } = fakeSockets(hubServer());
	const old35 = P.snapshotAt(rows, P.toMs(row('979', 5).ttm), { flag: 5 });
	const new36 = P.snapshotAt(rows, P.toMs(row('979', 2).ttm), { sid: 36, name: 'Race 2' });
	let mode = 'old';
	const held = [];
	let out = 0, most = 0;
	const reply = (body) => { out--; return { status: 200, ok: true, arrayBuffer: () => Promise.resolve(M.encode(body).buffer) }; };
	const fetchFn = () => {
		out++; most = Math.max(most, out);
		return mode === 'hold' ? new Promise((r) => held.push(() => r(reply(old35)))) : Promise.resolve(reply(mode === 'old' ? old35 : new36));
	};
	const feed = new RM.Feed({ eventId: 540, fetch: fetchFn, WebSocket: FakeWS, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	feed.start();
	await clock.advance(10); for (let i = 0; i < 6; i++) { await flush(); }
	assert.strictEqual(feed.session.sessionId, '35');
	mode = 'hold';
	await clock.advance(15000); await flush();
	assert.strictEqual(held.length, 1, 'the periodic read is out');
	mode = 'new';
	made[0].receive(RM.frame([1, {}, null, 'ReceiveReset', [], []]));
	made[0].receive(RM.frame([1, {}, null, 'ReceiveReset', [], []]));
	for (let i = 0; i < 6; i++) { await flush(); }
	assert.strictEqual(most, 1, 'no second read while one is out');
	held[0]();
	for (let i = 0; i < 6; i++) { await flush(); }
	await clock.advance(1); for (let i = 0; i < 6; i++) { await flush(); }
	assert.strictEqual(feed.session.sessionId, '36', 'the reset\'s read went as soon as the slow one returned');
	assert.strictEqual(feed.session.flag, 'Green');
	assert.strictEqual(feed.session.name, 'Race 2');
	assert.strictEqual(most, 1);
	feed.stop();
});

test('the feed: a session id named by patches gets one read at once, then the 5 s pace; given up after 3 snapshots that don\'t confirm it', async () => {
	const clock = fakeClock();
	const { FakeWS, made } = fakeSockets(hubServer());
	const snap35 = P.snapshotAt(rows, P.toMs(row('979', 5).ttm));
	let reads = 0;
	const fetchFn = fakeFetch(() => { reads++; return { status: 200, body: snap35 }; });
	const feed = new RM.Feed({ eventId: 540, fetch: fetchFn, WebSocket: FakeWS, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	feed.start();
	await clock.advance(10); for (let i = 0; i < 6; i++) { await flush(); }
	assert.strictEqual(feed.status.state, 'live');
	const before = reads;
	for (let i = 0; i < 10; i++) {
		const p = new Array(38).fill(null);
		p[2] = 36; p[7] = '00:00:0' + i;
		made[0].receive(RM.frame([1, {}, null, 'ReceiveSessionPatch', [p], []]));
		await flush(); await flush(); await flush();
		await clock.advance(1000);
	}
	// One at once, then every 5 s: at 0, 5 and 10 s. Three misses and 36 is given up.
	assert.strictEqual(reads - before, 3, String(reads - before));
	assert.strictEqual(feed.session.sessionId, '35');
	assert.ok(!feed.session.newSessionPending(), 'given up after 3 snapshots of 35');
	const after = reads;
	await clock.advance(14000); await flush();
	assert.strictEqual(reads, after, 'back to the 15 s pace');
	feed.stop();
});

test('the feed: a 429 on the snapshot doubles the wait, up to a minute; a read that works goes back to 15 s', async () => {
	const clock = fakeClock();
	const { FakeWS, made } = fakeSockets(hubServer());
	const snap = P.snapshotAt(rows, P.toMs(row('979', 5).ttm));
	let limited = false;
	const fetchFn = fakeFetch(() => (limited ? { status: 429 } : { status: 200, body: snap }));
	const feed = new RM.Feed({ eventId: 540, fetch: fetchFn, WebSocket: FakeWS, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	feed.start();
	await clock.advance(10); await flush(); await flush(); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'live');
	limited = true;
	const times = [];
	const orig = fetchFn.calls.push.bind(fetchFn.calls);
	fetchFn.calls.push = (u) => { times.push(clock.t - START); return orig(u); };
	// Patches keep coming meanwhile, so the connection stays up.
	const tick = async (secs) => {
		for (let i = 0; i < secs / 10; i++) {
			made[0].receive(RM.frame([1, {}, null, 'ReceiveCarPatches', [[P.carArray(row('979', 6 + (i % 2)))]], []]));
			await clock.advance(10000); await flush();
		}
	};
	await tick(200);
	assert.strictEqual(made.length, 1);
	const gaps = times.slice(1).map((t, i) => Math.round((t - times[i]) / 1000));
	assert.deepStrictEqual([Math.round(times[0] / 1000)].concat(gaps).slice(0, 5), [15, 15, 30, 60, 60]);
	limited = false;
	const n = times.length;
	await tick(140);
	const after = times.slice(n - 1).map((t, i, all) => (i ? Math.round((t - all[i - 1]) / 1000) : null)).slice(2);
	assert.ok(after.length >= 2 && after.every((g) => g === 15), String(after));
	feed.stop();
});

test('an access token never shows in a status or error text', async () => {
	function Refusing(url) { throw new Error('Failed to construct WebSocket: ' + url + ' is invalid'); }
	const feed = new RM.Feed({ eventId: 540, hub: 'wss://hub.test/x', WebSocket: Refusing, token: () => Promise.resolve('SECRET-TOKEN'),
		fetch: fakeFetch(() => ({ status: 404 })), setTimeout: () => 0, clearTimeout: () => {} });
	feed.start();
	await flush(); await flush(); await flush();
	assert.strictEqual(feed.status.state, 'retrying');
	assert.ok(!/SECRET-TOKEN/.test(feed.status.text), feed.status.text);
	assert.match(feed.status.text, /access_token=…/);
	feed.stop();
});

test('the feed with a token: Bearer on the snapshot, access_token on the hub, as Red Mist\'s web client sends them', async () => {
	const clock = fakeClock();
	const { FakeWS, made } = fakeSockets(hubServer());
	const fetchFn = fakeFetch(() => ({ status: 200, body: P.snapshotAt(rows, P.toMs(row('979', 5).ttm)) }));
	const feed = new RM.Feed({ eventId: 540, hub: 'wss://hub.test/status/event-status', fetch: fetchFn, WebSocket: FakeWS, token: () => Promise.resolve('tok.en/1'),
		now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	feed.start();
	await clock.advance(10); await flush(); await flush(); await flush(); await flush();
	assert.strictEqual(made[0].url, 'wss://hub.test/status/event-status?access_token=tok.en%2F1');
	assert.strictEqual(fetchFn.inits[0].headers.Authorization, 'Bearer tok.en/1');
	assert.strictEqual(feed.status.state, 'live');
	feed.stop();
});

// ── Events ────────────────────────────────────────────────────────────────

const LIST = [
	{ eid: 576, oid: 25, on: 'ChampCar', en: 'TireRack.com VIR Fall 7hr', ed: '2026-12-06', l: false, t: 'VIR' },
	{ eid: 540, oid: 1, on: 'World Racing League', en: 'World Racing League - Circuit of the Amerias', ed: '2026-12-03', l: true, t: 'Circuit of the Americas' },
	{ eid: 534, oid: 84, on: 'PCA Club Racing', en: '', ed: '2026-11-23', l: false, t: 'Orbits Simulator' },
	{ eid: 530, oid: 20, on: 'Lucky Dog', en: 'LDRL - 1000 Miles of Thunderhill 2026', ed: '2026-11-14', l: false, t: 'Thunderhill Raceway Park' },
];

test('events: find ours and whether it is live; suggest by date, track and series; read a pasted link', () => {
	assert.deepStrictEqual(RM.findEvent(LIST, 540), { id: 540, orgId: 1, live: true, name: 'World Racing League - Circuit of the Amerias', org: 'World Racing League', date: '2026-12-03', track: 'Circuit of the Americas', private: false });
	assert.strictEqual(RM.findEvent(LIST, '576').live, false);
	assert.strictEqual(RM.findEvent(LIST, 1), null);
	const s = RM.suggest(LIST, { start: '2026-12-03', end: '2026-12-06', track: 'COTA - Circuit of the Americas', series: 'World Racing League' });
	assert.deepStrictEqual(s.map((e) => e.id), [540, 576]);
	assert.deepStrictEqual(s[0].why, ['date', 'track', 'series']);
	assert.deepStrictEqual(RM.suggest(LIST, { start: '2026-10-01', end: '2026-10-02' }), []);
	assert.strictEqual(RM.eventIdFrom('https://redmist.racing/event/540'), 540);
	assert.strictEqual(RM.eventIdFrom(' 485 '), 485);
	assert.strictEqual(RM.eventIdFrom('cota'), null);
});

// A car patch holding only the fields given (index: value), nil elsewhere.
const carPatch = (no, fields) => { const a = new Array(73).fill(null); a[2] = no; Object.keys(fields).forEach((k) => { a[k] = fields[k]; }); return a; };

test('a session id given up on after 3 snapshots that never named it is not waited for again', () => {
	const s = new RM.Session();
	const at = P.toMs(row('979', 5).ttm);
	s.applyState(P.snapshotAt(rows, at), START);
	const next = new Array(38).fill(null);
	next[2] = 36;
	s.applySessionPatch(next, START + 1000);
	assert.ok(s.newSessionPending());
	for (let i = 0; i < 3; i++) { s.applyState(P.snapshotAt(rows, at), START + 2000 + i); }
	assert.ok(!s.newSessionPending(), 'given up');
	s.applySessionPatch(next, START + 9000);
	assert.ok(!s.newSessionPending(), 'the same id again is not taken up');
	const other = new Array(38).fill(null);
	other[2] = 37;
	s.applySessionPatch(other, START + 10000);
	assert.ok(s.newSessionPending(), 'another id is');
});

test('a repeated lap count is no new lap: one crossing and one history entry each', () => {
	const s = new RM.Session();
	s.applyState(P.snapshotAt(rows, P.toMs(row('979', 5).ttm)), START);
	const six = P.carArray(row('979', 6));
	s.applyCarPatches([six], START + 1000);
	s.applyCarPatches([six], START + 2000);
	s.applyCarPatches([carPatch('979', { 15: 6 })], START + 3000);
	s.applyCarPatches([carPatch('979', { 15: 6, 13: '00:18:20.846', 14: '00:03:08.760' })], START + 4000);
	assert.strictEqual(s.byNumber('979').totalMs, P.toMs('00:18:20.846'), 'a later race time for the same lap is taken, as the same lap');
	assert.deepStrictEqual(s.crossings('979').map((x) => x.lap), [5, 6]);
	assert.deepStrictEqual(s.byNumber('979').history.map((h) => h.laps), [5, 6]);
});

test('a stop flag that arrives after the lap was counted still marks that lap, and only that one', () => {
	const s = new RM.Session();
	s.applyState(P.snapshotAt(rows, P.toMs(row('979', 5).ttm)), START);
	const six = P.carArray(row('979', 6));
	six[35] = false;
	s.applyCarPatches([six], START + 1000);
	assert.strictEqual(s.crossings('979')[1].pit, false);
	s.applyCarPatches([carPatch('979', { 35: true })], START + 1500);
	assert.deepStrictEqual(s.crossings('979').map((x) => x.pit), [false, true], 'lap 6 took in the stop; lap 5 is as it was');
});

test('pit phases: exiting is 3 and exited is 4', () => {
	const s = new RM.Session();
	s.applyState(P.snapshotAt(rows, P.toMs(row('979', 5).ttm)), START);
	const phase = (n) => { s.applyCarPatches([carPatch('979', { 69: n })], START + 1000 + n); return s.byNumber('979').pitPhase; };
	assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 9].map(phase), ['', 'entered', 'in box', 'exiting', 'exited', 'in pit', '']);
});

test('the feed: joining mid-race reads the stored laps once, anonymously, and the cars\' histories reach back to lap 1', async () => {
	const clock = fakeClock();
	const { FakeWS } = fakeSockets(hubServer());
	const at = P.toMs(row('979', 9).ttm);
	let lapsStatus = 200;
	const fetchFn = fakeFetch((url) => (/LoadSessionLaps/.test(url) ? { status: lapsStatus, json: { rows } } : { status: 200, body: P.snapshotAt(rows, at) }));
	let changes = 0;
	const feed = new RM.Feed({ eventId: 540, api: 'https://api.test', fetch: fetchFn, WebSocket: FakeWS, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, onChange: () => { changes++; } });
	feed.start();
	await clock.advance(10);
	for (let i = 0; i < 8; i++) { await flush(); }
	const laps = fetchFn.calls.filter((u) => /LoadSessionLaps/.test(u));
	assert.deepStrictEqual(laps, ['https://api.test/Events/LoadSessionLaps?eventId=540&sessionId=35']);
	const lapsInit = fetchFn.inits[fetchFn.calls.indexOf(laps[0])];
	assert.ok(!lapsInit.headers.Authorization, 'the public read sends no token');
	assert.deepStrictEqual(feed.session.byNumber('246').history.map((h) => h.laps), Array.from({ length: 14 }, (_, k) => k + 1).filter((l) => rows.some((r) => r.n === '246' && r.llp === l)));
	assert.ok(feed.session.crossings('246').length > 1);
	await clock.advance(16000);
	for (let i = 0; i < 8; i++) { await flush(); }
	assert.strictEqual(fetchFn.calls.filter((u) => /LoadSessionLaps/.test(u)).length, 1, 'not read again on the next snapshot');
	assert.ok(changes >= 1);
	feed.stop();
});

test('the feed: a failed read of the stored laps is tried again on a later snapshot, three times at most, and never stops the live feed', async () => {
	const clock = fakeClock();
	const { FakeWS } = fakeSockets(hubServer());
	const at = P.toMs(row('979', 9).ttm);
	const fetchFn = fakeFetch((url) => (/LoadSessionLaps/.test(url) ? { status: 503 } : { status: 200, body: P.snapshotAt(rows, at) }));
	const feed = new RM.Feed({ eventId: 540, api: 'https://api.test', fetch: fetchFn, WebSocket: FakeWS, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	feed.start();
	await clock.advance(10);
	for (let i = 0; i < 6; i++) { await flush(); }
	for (let k = 0; k < 5; k++) { await clock.advance(16000); for (let i = 0; i < 6; i++) { await flush(); } }
	assert.strictEqual(fetchFn.calls.filter((u) => /LoadSessionLaps/.test(u)).length, 3);
	assert.strictEqual(feed.status.state, 'live');
	assert.strictEqual(feed.session.byNumber('246').history.length, 1, 'only the snapshot\'s lap');
	feed.stop();
});

// ── A reload: the stored laps fill in what the page missed ────────────────

const allMs = rows.map((r) => P.toMs(r.ttm));
const firstMs = Math.min(...allMs);
const lastMs = Math.max(...allMs);
const strip = (s, n) => ({ history: s.byNumber(n).history, crossings: s.byNumber(n).crossings });

test('a page that joined mid-race and was given the stored laps has the same history and crossings as one open since the start', () => {
	const open = sessionAt(firstMs, lastMs);
	const joined = sessionAt(P.toMs(row('979', 9).ttm), lastMs);
	assert.ok(joined.byNumber('246').history.length < open.byNumber('246').history.length, 'the joined page starts short');
	assert.strictEqual(joined.seedLaps(rows), true);
	['117', '246', '979', '316', '314'].forEach((n) => assert.deepStrictEqual(strip(joined, n), strip(open, n), 'car ' + n));
	assert.strictEqual(joined.seedLaps(rows), false, 'seeding twice adds nothing');
});

test('seeding leaves what the live feed set: the current lap count, times and position', () => {
	const at = P.toMs(row('979', 9).ttm);
	const joined = sessionAt(at, at);
	const before = JSON.stringify([joined.byNumber('979').laps, joined.byNumber('979').totalMs, joined.byNumber('979').lastMs, joined.byNumber('979').position]);
	joined.seedLaps(rows);
	assert.strictEqual(JSON.stringify([joined.byNumber('979').laps, joined.byNumber('979').totalMs, joined.byNumber('979').lastMs, joined.byNumber('979').position]), before);
});

test('cars the live session does not know are skipped, and rows with no race time are ignored', () => {
	const at = P.toMs(row('979', 9).ttm);
	const joined = sessionAt(at, at);
	const n = Object.keys(joined.cars).length;
	joined.seedLaps(rows.concat([{ n: '999', ttm: '00:10:00.000', llp: 3 }, { n: '979', ttm: null, llp: 99 }, null]));
	assert.strictEqual(Object.keys(joined.cars).length, n);
	assert.ok(!joined.byNumber('979').history.some((h) => h.laps === 99));
});

test('Rivals reads the same from a joined page once seeded, and no longer marks stints as seen only since connecting', () => {
	const Rv = require('../public/js/strategy-rivals.js');
	const now = START + lastMs;
	// Rivals keeps a 5 s cache per session: each read is a few seconds on, as the page's are.
	const view = (s, at) => Rv.analyse(s, '979', at).map((r) => Object.assign({}, r, { name: '' }));
	const open = view(sessionAt(firstMs, lastMs), now);
	const joined = sessionAt(P.toMs(row('979', 9).ttm), lastMs);
	const before = view(joined, now + 10_000);
	joined.seedLaps(rows);
	const after = view(joined, now + 20_000);
	assert.deepStrictEqual(after, open);
	assert.ok(before.some((r) => !r.sinceKnown), 'unseeded, a rival\'s stint is only a lower bound');
	assert.ok(after.every((r) => r.sinceKnown), 'seeded, every stint is known');
});

test('a 2-second best from the feed is never the class best (real COTA field, one car\'s best corrupted)', () => {
	const at = P.toMs(rows[rows.length - 1].ttm);
	const clean = new RM.Session();
	clean.applyState(P.snapshotAt(rows, at), START + at);
	const us = clean.byNumber('979');
	const realBest = Math.min.apply(null, clean.order(us.classId).map((c) => c.bestMs || Infinity));
	const other = clean.order(us.classId).find((c) => c.number !== '979' && c.bestMs);
	// The same moment, with the feed reporting a 0:02.000 best for another car in our class.
	const bad = rows.map((r) => (r.n === other.number ? Object.assign({}, r, { bt: '00:00:02.000' }) : r));
	const s = new RM.Session();
	s.applyState(P.snapshotAt(bad, at), START + at);
	const glitched = s.byNumber(other.number);
	assert.strictEqual(glitched.feedBestMs, 2000);
	assert.ok(glitched.bestMs === null || glitched.bestMs > 100000, 'its best is a believable lap or none: ' + glitched.bestMs);
	const classBest = Math.min.apply(null, s.order(us.classId).map((c) => c.bestMs || Infinity));
	assert.ok(classBest > 100000 && classBest >= realBest, 'class best ' + classBest + ' is a real lap');
	assert.deepStrictEqual(clean.order().map((c) => c.bestMs), clean.order().map((c) => c.feedBestMs), 'a clean field is left as the feed said');
});

Promise.all(pending).then(() => console.log('redmist: ' + passed + ' passed'));
