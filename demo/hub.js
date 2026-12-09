// The demo's stand-in for Red Mist: replays a recorded COTA race's whole field (tests/fixtures/field-cota-race<N>.json,
// Red Mist's stored laps) as Red Mist's REST and live hub, in plain HTTP and WS on one port. RaceWorks reads it
// when config 'redmist.base_url' points here (bin/demo does that). Between laps each car's GPS runs round the COTA
// outline on the maps' corner model, at that car's own lap time.
//   finished (no simLap): car 979's laps fromLap..toLap loop, with the full timing rows in the snapshot
//   sim (simLap):         the race from the moment our car crosses simLap, to the real finish, no loop;
//                         every earlier crossing is sent on subscribe, so each car's history is known
// Stored laps (Events/LoadSessionLaps) are the crossings up to the replay's race time. Pit reports
// (Exports/GetPitStops, GetAvailability) come from cacheDir when bin/demo fetched them from Red Mist;
// in a sim only the stops done by the replay clock, their times moved onto it. Without them those answer 404.
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const M = require(ROOT + '/public/js/msgpack.js');
const RM = require(ROOT + '/public/js/redmist.js');
const T = require(ROOT + '/public/js/track-map-core.js');
const P = require(ROOT + '/tests/redmist-replay.js');
const { accept } = require(ROOT + '/tests/ws-server.js');
const RACES = require('./races.json');

const hmsMs = (ms) => { const p = (n, w) => String(n).padStart(w || 2, '0'); return p(Math.floor(ms / 3600000)) + ':' + p(Math.floor(ms / 60000) % 60) + ':' + p(Math.floor(ms / 1000) % 60) + '.' + p(ms % 1000, 3); };
const secs = (ms) => (ms / 1000).toFixed(3);
const date = (iso) => M.timestamp(Date.parse(iso));
// The pit lane as a line from the entry down to the exit near the line (from Red Mist's pit-phase fixes at COTA).
const PIT = [[30.133806, -97.642189], [30.132576, -97.640182], [30.131876, -97.639603]];

/** The field of a recorded race: per car its laps, with stop counts and best laps worked out. */
function loadField(race) {
	const doc = require(ROOT + '/tests/fixtures/field-cota-race' + race + '.json');
	const cars = doc.cars.map((c) => ({
		n: c.n, cls: c.cls || 'GTO',
		laps: c.laps.map((l) => ({ lap: l[0], total: l[1], ms: l[2], pit: !!l[3], flag: l[4], drv: l[5] })),
	}));
	// A pit lap right after another is the same stop.
	cars.forEach((c) => {
		let n = 0, last = null, prev = false, best = null, bestLap = null;
		c.laps.forEach((l) => { if (l.pit && l.lap > 1) { if (!prev) { n++; } last = l.lap; } prev = l.pit; l.stops = n; l.lastPit = last; });
		c.laps.forEach((l) => { if (l.ms > 0 && (best === null || l.ms < best) && l.lap > 1) { best = l.ms; bestLap = l.lap; } l.best = best; l.bestLap = bestLap; });
	});
	return cars;
}
const lapAt = (c, n) => c.laps.find((l) => l.lap === n);
/** Race time (ms) at which our car finished lap n of the race; null if it never did. */
function raceTimeOfLap(race, n) {
	const us = loadField(race).find((c) => c.n === RACES.car);
	const l = us && lapAt(us, n);
	return l ? l.total : null;
}
/** Race time of our car's last timed lap. */
function lastLapTime(race) {
	const us = loadField(race).find((c) => c.n === RACES.car);
	return us.laps[us.laps.length - 1].total;
}

/**
 * opts: { race: 1|2, port, speed (race seconds per real second), simLap (null: finished loop), epochMs (wall time of
 * the replay's start), fromLap, toLap (the finished loop), cacheDir, log }. Resolves to { port, close(), raceNow() }.
 */
function createHub(opts) {
	const race = Number(opts.race || 1);
	const R = RACES.races[race];
	if (!R) { throw new Error('no race ' + race + ' in demo/races.json'); }
	const EVENT = RACES.event, SID = R.session, OURS = RACES.car;
	const SPEED = Number(opts.speed || 4);
	const SIM = opts.simLap ? Number(opts.simLap) : null;
	const EPOCH_MS = opts.epochMs || Date.now();
	const RACE_MS = R.hours * 3600000;
	const log = opts.log || (() => {});
	const cars = loadField(race);
	const us = cars.find((c) => c.n === OURS);
	if (SIM && !lapAt(us, SIM)) { throw new Error('car ' + OURS + ' has no lap ' + SIM + ' in race ' + race); }
	const fromLap = Number(opts.fromLap || 58), toLap = Number(opts.toLap || 72);
	const endOfRace = Math.max(...cars.map((c) => c.laps[c.laps.length - 1].total));
	const T0 = SIM ? lapAt(us, SIM).total : (lapAt(us, fromLap) || us.laps[0]).total - 30000;
	const T1 = SIM ? endOfRace : (lapAt(us, toLap) || us.laps[us.laps.length - 1]).total + 30000;
	const LOOP = T1 - T0;
	const track = T.build(require(ROOT + '/src/tracks/cota.json').outline);
	const corners = T.motion && T.cornerSpeeds ? T.motion(T.cornerSpeeds(track)) : null;
	const doneAt = (c, t) => { let k = 0; while (k < c.laps.length && c.laps[k].total <= t) { k++; } return k; };

	/** Overall and class order at race time t: laps done, then who got there first. */
	function order(t) {
		const st = cars.map((c) => { const k = doneAt(c, t); return { c, k, at: k ? c.laps[k - 1].total : 0 }; }).filter((x) => x.k > 0);
		st.sort((a, b) => b.k - a.k || a.at - b.at);
		const clsCount = {};
		st.forEach((x, i) => { x.ovp = i + 1; x.clp = clsCount[x.c.cls] = (clsCount[x.c.cls] || 0) + 1; });
		return st;
	}
	function gapText(x, ref) {
		if (!ref || ref === x) { return ''; }
		if (ref.k > x.k) { return (ref.k - x.k) + ' L'; }
		const a = x.c.laps[x.k - 1], b = lapAt(ref.c, a.lap);
		return b ? secs(Math.max(0, a.total - b.total)) : '';
	}
	// The track flag: yellow when most cars' latest crossing (within 5 minutes) was a yellow lap.
	const flagAt = (t) => {
		let y = 0, n = 0;
		cars.forEach((c) => { const k = doneAt(c, t); if (k && t - c.laps[k - 1].total < 300000) { n++; if (c.laps[k - 1].flag === 2) { y++; } } });
		return n && y * 2 >= n ? 2 : 1;
	};
	function along(u) {
		const len = [Math.hypot(PIT[1][0] - PIT[0][0], PIT[1][1] - PIT[0][1]), Math.hypot(PIT[2][0] - PIT[1][0], PIT[2][1] - PIT[1][1])];
		let d = u * (len[0] + len[1]);
		const k = d <= len[0] ? 0 : 1;
		if (k === 1) { d -= len[0]; }
		const r = Math.min(1, d / len[k]);
		return [PIT[k][0] + (PIT[k + 1][0] - PIT[k][0]) * r, PIT[k][1] + (PIT[k + 1][1] - PIT[k][1]) * r];
	}
	// A car in a stop sits at its own spot along the lane, so a busy stop doesn't pile on one point.
	function pitLanePoint(c, phase) {
		const i = cars.indexOf(c), jit = ((i * 0.6180339) % 1);
		const u = phase === 'entered' ? 0.02 + 0.12 * jit : phase === 'exiting' ? 0.88 + 0.1 * jit : 0.2 + 0.65 * jit;
		const p = along(u);
		const side = (((i * 7) % 5) - 2) * 0.000012;
		return [p[0] + side, p[1] - side];
	}
	function gpsFields(c, t) {
		const k = doneAt(c, t);
		const next = c.laps[k];
		if (!next || !(next.ms > 0)) { return null; }
		const ran = t - (k ? c.laps[k - 1].total : 0);
		const green = c.laps.slice(0, k).filter((l) => !l.pit && l.flag === 1 && l.lap > 1).map((l) => l.ms).sort((a, b) => a - b);
		const greenMs = green.length ? green[green.length >> 1] : next.ms;
		if (next.pit && next.lap > 1 && ran >= greenMs * 0.95) {
			const inMs = ran - greenMs * 0.95;
			const phase = next.total - t < 20000 ? 'exiting' : inMs < 15000 ? 'entered' : 'in box';
			const f = pitLanePoint(c, phase);
			return { lat: f[0], lon: f[1], spd: phase === 'in box' ? 0 : 35, lapposp: 96, ip: true, pph: { entered: 1, 'in box': 2, exiting: 3 }[phase] };
		}
		const lapMs = next.pit ? greenMs : next.ms, done = Math.min(ran / lapMs, 0.999);
		const frac = corners ? corners.frac(done) : done;
		const [lat, lon] = T.toLatLon(track, ...T.pointAt(track, frac));
		return { lat, lon, spd: Math.round(track.length / (lapMs / 1000) / (corners ? corners.rate(frac) : 1) * 2.23694), lapposp: Math.round(frac * 100), ip: false, pph: 0 };
	}
	function crossingRow(x, st) {
		const l = x.c.laps[x.k - 1];
		const i = st.indexOf(x);
		const classAhead = st.slice(0, i).filter((y) => y.c.cls === x.c.cls).pop();
		const classLeader = st.find((y) => y.c.cls === x.c.cls);
		// The car's fix at the crossing when its stored laps cover it; otherwise none, as Red Mist sends for a car with no fix.
		const g = gpsFields(x.c, l.total) || { lat: null, lon: null, spd: null, lapposp: null, ip: false, pph: 0 };
		return {
			eid: String(EVENT), sid: String(SID), n: x.c.n, class: x.c.cls, bt: l.best ? hmsMs(l.best) : '', bl: l.bestLap,
			cg: gapText(x, classLeader), cd: gapText(x, classAhead), og: gapText(x, st[0]), od: gapText(x, st[i - 1]),
			ttm: hmsMs(l.total), ltm: hmsMs(l.ms), llp: l.lap, psc: l.stops, lastLapPitted: l.lastPit,
			ovp: x.ovp, clp: x.clp, ip: g.ip, lip: l.pit, st: false, flg: l.flag, plt: 0,
			dn: l.drv ? 'Driver ' + x.c.n + '-' + l.drv : '', did: '', lat: g.lat, lon: g.lon, spd: g.spd, lapposp: g.lapposp, pph: g.pph,
		};
	}

	// ── The timeline: crossings and position ticks, as CarPosition patches ──
	const TICK = SIM ? 5000 : 2000;
	const last = {}, rowOf = {}, events = [], crossings = [];
	cars.forEach((c) => c.laps.forEach((l) => { if (l.total > T0 && l.total <= T1) { crossings.push({ at: l.total, c }); } }));
	crossings.sort((a, b) => a.at - b.at);
	order(T0).forEach((x, _, st) => { const row = crossingRow(x, st); rowOf[x.c.n] = row; last[x.c.n] = P.carArray(row, date); });
	let ci = 0;
	for (let t = T0 + TICK; t <= T1; t += TICK) {
		const out = [];
		for (; ci < crossings.length && crossings[ci].at <= t; ci++) {
			const cr = crossings[ci];
			const st = order(cr.at);
			const row = crossingRow(st.find((y) => y.c === cr.c), st);
			rowOf[cr.c.n] = row;
			const full = P.carArray(row, date);
			out.push(P.patch(last[cr.c.n] || null, full));
			last[cr.c.n] = full;
		}
		cars.forEach((c) => {
			const base = rowOf[c.n];
			const g = base && gpsFields(c, t);
			if (!g) { return; }
			const full = P.carArray(Object.assign({}, base, g), date);
			out.push(P.patch(last[c.n], full));
			last[c.n] = full;
		});
		events.push({ at: t, cars: out });
	}
	// Sim: every crossing from the green on, as patches, sent on subscribe.
	const hist = [];
	if (SIM) {
		const lastH = {}, all = [];
		cars.forEach((c) => c.laps.forEach((l) => { if (l.total <= T1) { all.push({ at: l.total, c }); } }));
		all.sort((a, b) => a.at - b.at);
		all.forEach((cr) => {
			const st = order(cr.at);
			const full = P.carArray(crossingRow(st.find((y) => y.c === cr.c), st), date);
			hist.push({ at: cr.at, patch: P.patch(lastH[cr.c.n] || null, full) });
			lastH[cr.c.n] = full;
		});
	}
	log('race', race, 'timeline', events.length, 'ticks,', cars.length, 'cars, race time', P.hms(T0), 'to', P.hms(T1), SIM ? 'sim, no loop' : 'loops every ' + Math.round(LOOP / SPEED / 1000) + ' s', 'at', SPEED + 'x');

	// ── The clock ──
	const elapsed = () => Math.max(0, Date.now() - EPOCH_MS) * SPEED;
	const raceNow = () => SIM ? Math.min(T1, T0 + elapsed()) : T0 + elapsed() % LOOP;
	const loopNo = () => SIM ? 0 : Math.floor(elapsed() / LOOP);
	/** Wall time (ms) at which the replay reaches race time t (sim: on the replay clock; finished: as it happened). */
	const wallOf = (t) => SIM ? EPOCH_MS + (t - T0) / SPEED : R.greenUtcMs + t;
	const sockets = new Set();

	function hub(req, socket) {
		let shook = false, timer = null, cursor = 0, sec = -1, myLoop = loopNo(), flag = null;
		const ws = accept(req, socket, (data) => {
			if (!shook) { shook = true; ws.send(new Uint8Array(Buffer.from('{}\u001e'))); return; }
			RM.unframe(data).forEach((m) => {
				if (m[0] === 6) { ws.send(RM.frame([6])); return; }
				if (m[0] !== 1) { return; }
				log('invoke', m[3], JSON.stringify(m[4]));
				ws.send(RM.frame([3, {}, m[2], 2]));
				if (m[3] === 'SubscribeToEventV2' && !timer) {
					const nowAt = raceNow();
					cursor = events.findIndex((e) => e.at > nowAt);
					if (SIM) {
						const past = hist.filter((h) => h.at <= nowAt).map((h) => h.patch);
						for (let i = 0; i < past.length; i += 150) { ws.send(RM.frame([1, {}, null, 'ReceiveCarPatches', [past.slice(i, i + 150)], []])); }
					}
					timer = setInterval(tick, 200);
				}
			});
		});
		function tick() {
			if (loopNo() !== myLoop) { log('loop wrapped: closing so the client resubscribes'); ws.close(); return; }
			const now = raceNow();
			const cs = [];
			while (cursor >= 0 && cursor < events.length && events[cursor].at <= now) { cs.push(...events[cursor++].cars); }
			const s = Math.floor(now / 1000);
			const fl = flagAt(now);
			const fields = {};
			if (s !== sec) { sec = s; fields[7] = P.hms(now); fields[5] = P.hms(Math.max(0, RACE_MS - now)); }
			if (fl !== flag) { flag = fl; fields[15] = fl; }
			if (Object.keys(fields).length) { ws.send(RM.frame([1, {}, null, 'ReceiveSessionPatch', [sessionArray(fields)], []])); }
			if (cs.length) { ws.send(RM.frame([1, {}, null, 'ReceiveCarPatches', [cs], []])); }
		}
		ws.onclose = () => { if (timer) { clearInterval(timer); } };
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
	}
	const sessionArray = (f) => { const a = new Array(38).fill(null); Object.entries(f).forEach(([i, v]) => { a[Number(i)] = v; }); return a; };

	function snapshot(res) {
		const at = raceNow();
		const st = order(at);
		const rows = SIM ? cars.map((c) => ({ eid: String(EVENT), sid: String(SID), n: c.n, class: c.cls })) : st.map((x) => crossingRow(x, st));
		const state = P.snapshotAt(rows, at, { date, name: R.name + ' (demo replay)', timeToGo: P.hms(Math.max(0, RACE_MS - at)), flag: flagAt(at), sid: SID });
		state[0] = EVENT;
		const byN = {};
		state[14].forEach((a) => { byN[a[2]] = a; });
		const idx = { lat: 47, lon: 48, spd: 54, lapposp: 66, ip: 34, pph: 69 };
		cars.forEach((c) => { const a = byN[c.n], g = gpsFields(c, at); if (a && g) { Object.keys(idx).forEach((k) => { a[idx[k]] = g[k]; }); } });
		send(res, 200, 'application/x-msgpack', Buffer.from(M.encode(state)));
	}
	/** The recorded pit report, or in a sim the stops done by now with their times on the replay clock; null when not fetched. */
	function pitReport() {
		const file = opts.cacheDir && path.join(opts.cacheDir, 'pitstops-' + SID + '.json');
		if (!file || !fs.existsSync(file)) { return null; }
		const rep = JSON.parse(fs.readFileSync(file, 'utf8'));
		if (!SIM) { return rep; }
		const moved = (iso) => iso ? new Date(wallOf(Date.parse(iso) - R.greenUtcMs)).toISOString() : iso;
		const now = Date.now();
		const stops = (rep.pitStops || []).filter((p) => p.pitExitTime && wallOf(Date.parse(p.pitExitTime) - R.greenUtcMs) <= now)
			.map((p) => Object.assign({}, p, { pitEntryTime: moved(p.pitEntryTime), pitExitTime: moved(p.pitExitTime) }));
		return Object.assign({}, rep, { sessionStillLive: raceNow() < T1, pitStops: stops, pitStopCount: stops.length });
	}
	// Every crossing of the race as Red Mist stores it (LoadSessionLaps rows), worked out on first ask.
	let stored = null;
	function storedLaps() {
		if (!stored) {
			const all = [];
			cars.forEach((c) => c.laps.forEach((l) => all.push({ at: l.total, c })));
			all.sort((a, b) => a.at - b.at);
			stored = all.map((cr) => { const st = order(cr.at); return { at: cr.at, row: crossingRow(st.find((y) => y.c === cr.c), st) }; });
		}
		const now = raceNow();
		return stored.filter((x) => x.at <= now).map((x) => x.row);
	}
	const cors = () => ({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Cache-Control': 'no-store' });
	function send(res, status, type, body) { res.writeHead(status, Object.assign(cors(), { 'Content-Type': type, 'Content-Length': body.length })); res.end(body); }
	const json = (res, body) => send(res, 200, 'application/json', Buffer.from(JSON.stringify(body)));

	const server = http.createServer((req, res) => {
		const url = new URL(req.url, 'http://x');
		const p = url.pathname;
		if (req.method === 'OPTIONS') { res.writeHead(204, cors()); res.end(); return; }
		if (p === '/status/v2/Events/GetCurrentSessionState') { snapshot(res); return; }
		if (p === '/status/v2/Events/LoadLiveAndRecentEvents') {
			json(res, [{ eid: EVENT, oid: 1, on: 'World Racing League', en: 'WRL @ COTA (demo replay)', ed: new Date().toISOString().slice(0, 10), l: true, t: 'Circuit of the Americas', priv: false }]);
			return;
		}
		if (p === '/status/Events/LoadSessionLaps' && Number(url.searchParams.get('sessionId')) === SID) { json(res, storedLaps()); return; }
		if ((p === '/status/Exports/GetPitStops' || p === '/status/Exports/GetAvailability') && Number(url.searchParams.get('sessionId')) === SID) {
			const rep = pitReport();
			if (rep === null) { send(res, 404, 'text/plain', Buffer.from('no pit report fetched')); return; }
			json(res, p.endsWith('GetPitStops') ? rep : { sessionCompleted: !rep.sessionStillLive, pitReportAvailable: true });
			return;
		}
		send(res, 404, 'text/plain', Buffer.from('not in the demo replay'));
	});
	server.on('upgrade', (req, socket) => { if (req.url.startsWith('/status/event-status')) { hub(req, socket); } else { socket.destroy(); } });
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(opts.port || 0, '127.0.0.1', () => {
			const port = server.address().port;
			log('demo hub on', port, 'race', race, SIM ? 'sim from lap ' + SIM : 'finished loop', SPEED + 'x');
			resolve({ port, raceNow, wallOf, close: () => new Promise((r) => { sockets.forEach((s) => s.destroy()); server.close(() => r()); }) });
		});
	});
}

module.exports = { createHub, raceTimeOfLap, lastLapTime, RACES };
