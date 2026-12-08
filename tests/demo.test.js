// Tests for the demo's replay side (demo/hub.js, demo/feed.js) and for Red Mist's base being configuration
// (public/js/redmist.js). Run: node tests/demo.test.js
// The hub replays the real COTA fields (tests/fixtures/field-cota-race*.json); the pit report is Red Mist's own
// (tests/fixtures/redmist-pitstops-35.json, trimmed to three cars).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../public/js/msgpack.js');
const RM = require('../public/js/redmist.js');
const { Client } = require('./ws-server.js');
const { createHub, raceTimeOfLap, RACES } = require('../demo/hub.js');
const feed = require('../demo/feed.js');

let passed = 0;
const queue = [];
const test = (name, fn) => queue.push([name, fn]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url) { const r = await fetch(url); return { status: r.status, body: r.status === 200 ? await r.json() : null }; }

test('the hub lists the event, and its snapshot decodes in Red Mist\'s reader as the recorded field', async () => {
	const hub = await createHub({ race: 1, port: 0, speed: 4 });
	try {
		const base = 'http://127.0.0.1:' + hub.port + '/status';
		const list = await RM.loadEvents(fetch, base);
		const ev = RM.findEvent(list, 540);
		assert.ok(ev, 'event 540 listed');
		assert.strictEqual(ev.live, true);
		const res = await fetch(base + '/v2/Events/GetCurrentSessionState?eventId=540');
		assert.strictEqual(res.headers.get('content-type'), 'application/x-msgpack');
		const s = new RM.Session();
		s.applyState(M.decode(new Uint8Array(await res.arrayBuffer())), Date.now());
		const us = s.cars['979'];
		assert.ok(us, 'our car is in the field');
		// The finished loop runs car 979's laps 58 to 72 by default, so at its start our car has done 57.
		assert.strictEqual(us.laps, 57);
		assert.ok(Object.keys(s.cars).length > 50, 'the whole field: ' + Object.keys(s.cars).length + ' cars');
		assert.ok(s.cars['979'].position >= 1);
	} finally { await hub.close(); }
});

test('a Red Mist feed given the hub as its base goes live and the field\'s laps move on', async () => {
	const hub = await createHub({ race: 1, port: 0, speed: 60 });
	const statuses = [];
	const f = new RM.Feed({ eventId: 540, api: 'http://127.0.0.1:' + hub.port + '/status', WebSocket: Client, onStatus: (st) => statuses.push(st.state) });
	try {
		assert.strictEqual(f.hubUrl, 'ws://127.0.0.1:' + hub.port + '/status/event-status');
		f.start();
		for (let i = 0; i < 40 && !statuses.includes('live'); i++) { await sleep(100); }
		assert.ok(statuses.includes('live'), 'went live: ' + statuses.join(','));
		const lapsAt = () => Object.values(f.session.cars).reduce((n, c) => n + (c.laps || 0), 0);
		const before = lapsAt();
		await sleep(3000);   // three seconds at 60x: three minutes of racing, every car crosses the line
		assert.ok(lapsAt() > before, 'laps went from ' + before + ' to ' + lapsAt());
	} finally { f.stop(); await hub.close(); }
});

test('in a sim the pit report holds only the stops done by the replay clock, their times on it; none fetched is a 404', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-demo-test-'));
	const report = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/redmist-pitstops-35.json'), 'utf8'));
	fs.writeFileSync(path.join(dir, 'pitstops-35.json'), JSON.stringify(report));
	const epoch = Date.now();
	const hub = await createHub({ race: 2, port: 0, speed: 4, simLap: 45, epochMs: epoch, cacheDir: dir });
	const bare = await createHub({ race: 2, port: 0, speed: 4, simLap: 45, epochMs: epoch });
	try {
		const got = await getJson('http://127.0.0.1:' + hub.port + '/status/Exports/GetPitStops?eventId=540&sessionId=35&format=json');
		assert.strictEqual(got.status, 200);
		// The stops that had ended when our car finished lap 45 in the real race.
		const lap45Utc = RACES.races[2].greenUtcMs + raceTimeOfLap(2, 45);
		const done = report.pitStops.filter((p) => Date.parse(p.pitExitTime) <= lap45Utc);
		assert.ok(done.length > 0 && done.length < report.pitStops.length, 'some stops done, some to come: ' + done.length);
		assert.strictEqual(got.body.pitStops.length, done.length);
		assert.strictEqual(got.body.sessionStillLive, true);
		got.body.pitStops.forEach((p) => assert.ok(Date.parse(p.pitExitTime) <= Date.now(), 'a stop shown has ended on the replay clock'));
		const avail = await getJson('http://127.0.0.1:' + hub.port + '/status/Exports/GetAvailability?eventId=540&sessionId=35');
		assert.deepStrictEqual(avail.body, { sessionCompleted: false, pitReportAvailable: true });
		assert.strictEqual((await getJson('http://127.0.0.1:' + bare.port + '/status/Exports/GetPitStops?eventId=540&sessionId=35&format=json')).status, 404);
	} finally { await hub.close(); await bare.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the hub\'s stored laps are the crossings up to the replay clock, and seed Red Mist\'s reader with our car\'s history', async () => {
	const hub = await createHub({ race: 2, port: 0, speed: 4, simLap: 45, epochMs: Date.now() + 60000 });
	try {
		const got = await getJson('http://127.0.0.1:' + hub.port + '/status/Events/LoadSessionLaps?eventId=540&sessionId=35');
		assert.strictEqual(got.status, 200);
		const ours = got.body.filter((r) => r.n === '979');
		// The replay starts a minute from now, at the moment our car finishes lap 45: laps 1 to 45 are stored, none after.
		assert.deepStrictEqual(ours.map((r) => r.llp), Array.from({ length: 45 }, (_, i) => i + 1));
		const s = new RM.Session();
		s.carNo('979');
		assert.strictEqual(s.seedLaps(got.body), true);
		assert.strictEqual(s.cars['979'].crossings.length, 45);
		assert.strictEqual((await getJson('http://127.0.0.1:' + hub.port + '/status/Events/LoadSessionLaps?eventId=540&sessionId=34')).status, 404);
	} finally { await hub.close(); }
});

test('a sim\'s telemetry lands on the replay clock: the start lap\'s moment at the epoch, at the replay speed', () => {
	const green = 1796565604296, t0 = 600000, epoch = 2000000000000;
	const at = green + t0;
	const pack = { sessions: [{ channels: ['Utc', 'v'], rows: [[at - 3600000, 1], [at, 2], [at + 8000, 3]] }],
		laps: [{ kind: 'lap', lap: 5, start_utc: at - 150000, end_utc: at, fuel: {}, stats: {} }], flags: [] };
	const items = feed.itemsOf(pack, { sim: true, speed: 4, epochMs: epoch, t0, greenUtcMs: green });
	const samples = items.filter((x) => x.item.kind === 'sample');
	// An hour before the start lap is more than 30 minutes before the green: left out.
	assert.deepStrictEqual(samples.map((x) => x.item.data.v), [2, 3]);
	assert.deepStrictEqual(samples.map((x) => x.item.utc), [epoch, epoch + 2000]);
	assert.deepStrictEqual(samples.map((x) => x.item.data.Utc), [epoch, epoch + 2000]);
	assert.strictEqual(items.find((x) => x.item.kind === 'lap').item.end_utc, epoch);
	const finished = feed.itemsOf(pack, { sim: false });
	assert.deepStrictEqual(finished.filter((x) => x.item.kind === 'sample').map((x) => x.item.utc), [at - 3600000, at, at + 8000]);
});

test('redmist.js reads its base from the page\'s rw-redmist-api meta, the hub on the same host; with none, Red Mist itself', () => {
	const file = require.resolve('../public/js/redmist.js');
	const load = (doc) => {
		delete require.cache[file];
		global.document = doc;
		try { return require(file); } finally { delete global.document; delete require.cache[file]; }
	};
	const meta = (content) => ({ querySelector: (sel) => (sel === 'meta[name="rw-redmist-api"]' ? { getAttribute: () => content } : null) });
	const demo = load(meta('http://localhost:8091/status/'));
	assert.strictEqual(demo.API, 'http://localhost:8091/status');
	assert.strictEqual(demo.HUB, 'ws://localhost:8091/status/event-status');
	const real = load({ querySelector: () => null });
	assert.strictEqual(real.API, 'https://api.redmist.racing/status');
	assert.strictEqual(real.HUB, 'wss://api.redmist.racing/status/event-status');
	assert.strictEqual(new real.Feed({ eventId: 1, api: 'https://stand-in.test/status' }).hubUrl, 'wss://stand-in.test/status/event-status');
});

(async () => {
	for (const [name, fn] of queue) {
		try { await fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
	}
	console.log(passed + ' passed' + (process.exitCode ? ', some failed' : ''));
})();
