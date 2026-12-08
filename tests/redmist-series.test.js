// Red Mist for a series other than WRL: ChampCar (VIR Fall 8hr, 2026-12-05) through the same Session as WRL.
// Real stored laps (tests/fixtures/redmist-vir-46.json). ChampCar's feed has no driver names, GPS or pit
// durations, and one car carries Red Mist's no-class placeholder "0". Run: node tests/redmist-series.test.js
const assert = require('assert');
const RM = require('../public/js/redmist.js');
const P = require('./redmist-replay.js');
const rows = require('./fixtures/redmist-vir-46.json').rows;

let passed = 0;
const pending = [];
function test(name, fn) {
	const fail = (e) => { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; };
	try {
		const r = fn();
		if (r && typeof r.then === 'function') { pending.push(r.then(() => { passed++; }, fail)); return; }
		passed++;
	} catch (e) { fail(e); }
}

const START = Date.UTC(2026, 11, 5, 17, 19, 53);
const rowsOf = (n) => rows.filter((r) => r.n === n).sort((a, b) => a.llp - b.llp);
const row = (n, lap) => rows.find((r) => r.n === n && r.llp === lap);

function sessionAt(atMs, untilMs) {
	const s = new RM.Session();
	s.applyState(P.snapshotAt(rows, atMs, { name: 'TireRack.com VIR Fall 8hr', timeToGo: '07:00:00' }), START + atMs);
	for (const ev of P.replay(rows)) {
		if (ev.atMs <= atMs || ev.atMs > untilMs) { continue; }
		if (ev.session) { s.applySessionPatch(ev.session, START + ev.atMs); } else { s.applyCarPatches(ev.cars, START + ev.atMs); }
	}
	return s;
}
const end = Math.max(...rows.map((r) => P.toMs(r.ttm)));

test('the field: laps, times, positions and class standings read as they do for WRL', () => {
	const at = P.toMs(row('358', 20).ttm);
	const s = sessionAt(at, at);
	const c = s.byNumber('358');
	assert.strictEqual(c.classId, 'C');
	assert.strictEqual(c.laps, 20);
	assert.strictEqual(c.totalMs, P.toMs(row('358', 20).ttm));
	assert.strictEqual(c.lastMs, P.toMs(row('358', 20).ltm));
	assert.strictEqual(c.position, row('358', 20).ovp);
	assert.strictEqual(c.classPosition, row('358', 20).clp);
	assert.strictEqual(s.order('C').length, 5);
});

test('every lap of every car becomes one crossing with its stored lap time and race time', () => {
	const s = sessionAt(0, end + 1);
	for (const n of ['14', '210', '358', '434', '702', '407']) {
		const xs = s.crossings(n);
		assert.deepStrictEqual(xs.map((x) => x.lap), rowsOf(n).map((r) => r.llp), 'car ' + n);
		xs.forEach((x) => {
			const r = row(n, x.lap);
			assert.strictEqual(x.lapMs, P.toMs(r.ltm), n + ' lap ' + x.lap);
			assert.strictEqual(x.totalMs, P.toMs(r.ttm), n + ' lap ' + x.lap + ' race time');
		});
	}
});

test('pit laps come from the lap-included-pit flag alone: ChampCar sends no stop count or duration', () => {
	const s = sessionAt(0, end + 1);
	for (const n of ['14', '210', '358', '434', '702', '407']) {
		const stored = rowsOf(n).filter((r) => r.lip).map((r) => r.llp);
		assert.deepStrictEqual(s.crossings(n).filter((x) => x.pit).map((x) => x.lap), stored, 'car ' + n);
	}
	assert.deepStrictEqual(s.crossings('210').filter((x) => x.pit && x.lap > 1).map((x) => x.lap), [37, 38, 39]);
	const c = s.byNumber('210');
	assert.strictEqual(c.pitCount, null);
	assert.strictEqual(c.pitDurationMs, null);
	assert.strictEqual(c.lastPitMs, null);
});

test('no driver, no GPS: the car shows its team and nothing breaks', () => {
	const s = sessionAt(0, end + 1);
	for (const n of ['14', '210', '407']) {
		const c = s.byNumber(n);
		assert.strictEqual(c.driver, '');
		assert.strictEqual(c.lat, null);
		assert.strictEqual(c.lon, null);
		assert.ok(s.crossings(n).every((x) => x.driver === ''), 'crossings carry no driver');
	}
});

test('each crossing carries the track flag it was taken under', () => {
	const s = sessionAt(0, end + 1);
	const stored = rowsOf('14').map((r) => Number(r.flg));
	assert.deepStrictEqual(s.crossings('14').map((x) => x.flag), stored);
	assert.ok(stored.includes(2), 'the stored race has a yellow in its first 45 laps');
});

test('a car with no class ("0") is in no class; a real class set later is kept and "0" never comes back', () => {
	const s = sessionAt(0, end + 1);
	assert.strictEqual(s.byNumber('407').classId, '');
	assert.deepStrictEqual(Object.keys(s.classes).sort(), ['C']);
	const a = new Array(73).fill(null);
	a[2] = '407'; a[4] = 'EC';
	s.applyCarPatches([a], START + end + 5);
	assert.strictEqual(s.byNumber('407').classId, 'EC');
	const b = new Array(73).fill(null);
	b[2] = '407'; b[4] = '0';
	s.applyCarPatches([b], START + end + 9);
	assert.strictEqual(s.byNumber('407').classId, 'EC');
	assert.deepStrictEqual(Object.keys(s.classes).sort(), ['C', 'EC']);
	assert.deepStrictEqual(s.order('EC').map((c) => c.number), ['407']);
});

const LIST = [
	{ eid: 576, oid: 25, on: 'ChampCar', en: 'TireRack.com VIR Fall 7hr', ed: '2026-12-06', l: false, t: 'VIR' },
	{ eid: 575, oid: 25, on: 'ChampCar', en: 'TireRack.com VIR Fall 8hr', ed: '2026-12-05', l: false, t: 'VIR Full' },
	{ eid: 574, oid: 5, on: 'ChampCar', en: '2026 TireRack.com National Championship', ed: '2026-12-05', l: false, t: 'VIR Full' },
	{ eid: 540, oid: 1, on: 'World Racing League', en: 'World Racing League - Circuit of the Amerias', ed: '2026-12-03', l: false, t: 'Circuit of the Americas' },
	{ eid: 530, oid: 20, on: 'Lucky Dog', en: 'LDRL - 1000 Miles of Thunderhill 2026', ed: '2026-11-14', l: false, t: 'Thunderhill Raceway Park' },
	{ eid: 525, oid: 5, on: 'ChampCar', en: '', ed: '2026-11-08', l: false, t: 'Ozarks' },
];

test('browse: organizations newest first with their counts; one organization\'s events newest first, any series', () => {
	assert.deepStrictEqual(RM.orgs(LIST), [{ name: 'ChampCar', count: 4 }, { name: 'World Racing League', count: 1 }, { name: 'Lucky Dog', count: 1 }]);
	assert.deepStrictEqual(RM.browse(LIST, 'ChampCar').map((e) => e.id), [576, 575, 574, 525]);
	assert.deepStrictEqual(RM.browse(LIST, 'Lucky Dog').map((e) => e.id), [530]);
	assert.deepStrictEqual(RM.browse(LIST, '').map((e) => e.id), [576, 575, 574, 540, 530, 525]);
	assert.deepStrictEqual(RM.browse(LIST, 'Nobody'), []);
	assert.deepStrictEqual(RM.browse([], ''), []);
});

test('suggest finds a ChampCar event by its series and track, and a pasted ChampCar link gives its id', () => {
	const s = RM.suggest(LIST, { start: '2026-12-05', end: '2026-12-06', track: 'Virginia International Raceway (VIR)', series: 'ChampCar Endurance Series' });
	assert.deepStrictEqual(s.slice(0, 3).map((e) => e.id).sort(), [574, 575, 576]);
	assert.ok(s.slice(0, 3).every((e) => e.why.includes('series') && e.why.includes('date')));
	assert.strictEqual(RM.eventIdFrom('https://redmist.racing/event/575'), 575);
});



const meta = require('./fixtures/redmist-vir-575-meta.json');
const wrl = require('./fixtures/redmist-cota-35.json').rows;

/** A fetch answering what Red Mist stored for event 575: sessions, availability, and one fixture car's laps for any car asked. */
function fakeFetch(calls) {
	return (url) => {
		calls.push(url);
		const u = new URL(url);
		let body = null;
		if (u.pathname.endsWith('/Events/LoadSessions')) { body = meta.sessions; }
		if (u.pathname.endsWith('/Exports/GetAvailability')) { body = meta.availability[u.searchParams.get('sessionId')]; }
		if (u.pathname.endsWith('/Events/LoadCarLaps')) { body = rows.filter((r) => r.n === '14'); }
		return Promise.resolve({ ok: body !== null, status: body === null ? 404 : 200, json: () => Promise.resolve(body) });
	};
}

test('features: ChampCar laps carry no drivers, GPS or pit durations; WRL laps carry all three', () => {
	assert.deepStrictEqual(RM.featuresOf(rows), { drivers: false, gps: false, pitStats: false });
	assert.deepStrictEqual(RM.featuresOf(wrl), { drivers: true, gps: true, pitStats: true });
	assert.deepStrictEqual(RM.featuresOf([]), { drivers: false, gps: false, pitStats: false });
});

test('capability: one lead line, then what the feed lacks; a full feed lacks nothing', () => {
	const champ = RM.capability({ sessions: 3, cars: 77, lapData: true, pitReport: false, features: RM.featuresOf(rows) });
	assert.strictEqual(champ.lead, 'This feed: laps, gaps, classes and flags.');
	assert.deepStrictEqual(champ.lacks.map((t) => t.split(':')[0]), ['No driver names', 'No GPS', 'No pit durations', 'No pit report']);
	assert.ok(champ.lacks.every((t) => t.split(/\s+/).length <= 15));
	const full = RM.capability({ sessions: 2, cars: 88, lapData: true, pitReport: true, features: RM.featuresOf(wrl) });
	assert.strictEqual(full.lead, 'This feed: laps, gaps, classes and flags, driver names, GPS, pit durations.');
	assert.deepStrictEqual(full.lacks, []);
	assert.deepStrictEqual(RM.capability(null).lacks, []);
	assert.ok(RM.capability({ sessions: 1, cars: 0, lapData: false, pitReport: false, features: RM.featuresOf([]) }).lacks[0].startsWith('No stored laps'));
});

test('probe: the session with the most cars, its car count and one car\'s laps; never a session\'s laps', async () => {
	const calls = [];
	const info = await RM.probe(fakeFetch(calls), 575);
	assert.strictEqual(info.session.id, 46, 'the session with the most cars');
	assert.strictEqual(info.sessions, 3);
	assert.strictEqual(info.cars, 77);
	assert.strictEqual(info.pitReport, false);
	assert.deepStrictEqual(info.features, { drivers: false, gps: false, pitStats: false });
	assert.ok(!calls.some((u) => /LoadSessionLaps/.test(u)));
	assert.strictEqual(calls.length, 5, 'sessions, availability of each of 3, one car');
});

test('twins: events of two organizations on one day at one track; a lone event is not one', () => {
	const two = [
		{ eid: 575, oid: 25, ed: '2026-12-05', t: 'VIR Full' }, { eid: 574, oid: 5, ed: '2026-12-05', t: 'VIR Full' },
		{ eid: 576, oid: 25, ed: '2026-12-06', t: 'VIR' }, { eid: 540, oid: 1, ed: '2026-12-03', t: 'Circuit of the Americas' },
	];
	assert.deepStrictEqual(Object.keys(RM.twins(two)).sort(), ['574', '575']);
	assert.deepStrictEqual(RM.twins([]), {});
});

Promise.all(pending).then(() => console.log('redmist-series: ' + passed + ' passed'));
