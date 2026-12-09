#!/usr/bin/env node
// A stand-in for Red Mist and Race Monitor, for an end-to-end check of the run sheet's live timing in a
// browser. It replays a stored session (tests/fixtures/redmist-cota-35.json by default) as the live feeds:
//
//   Red Mist (docs/redmist.md)   GET /status/v2/Events/LoadLiveAndRecentEvents, the snapshot
//                                (GET /status/v2/Events/GetCurrentSessionState, MessagePack) and the hub
//                                (WebSocket /status/event-status: SignalR, MessagePack, session and car patches)
//   Race Monitor (rmonitor.js)   GET /Info/WebRaceList and its WebSocket (/instance/…), RMonitor lines
//
// HTTPS and WSS on one port, so a browser can be pointed at it in place of the real hosts:
//   openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj /CN=fake -keyout key.pem -out cert.pem
//   node tests/redmist-fake-hub.js --cert cert.pem --key key.pem --port 8443 --speed 10 --from-lap 5
//   chromium --ignore-certificate-errors \
//     --host-resolver-rules="MAP api.redmist.racing 127.0.0.1:8443, MAP api.race-monitor.com 127.0.0.1:8443, MAP rm.fake 127.0.0.1:8443"
//
// Options: --speed N (race seconds per real second, default 10), --from-lap N (start at our car's lap N),
// --car N (our car, default 979), --redmist-stall S (Red Mist stops sending after S s: it goes quiet),
// --redmist-down (Red Mist refuses every connection), --no-racemonitor (Race Monitor has nothing live),
// --event N (the Red Mist event id, default 540), --race N (the Race Monitor race, default 123456).
// Every log line starts with an ISO timestamp.
'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const M = require('../public/js/msgpack.js');
const RM = require('../public/js/redmist.js');
const P = require('./redmist-replay.js');

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i < 0 ? dflt : (args[i + 1] === undefined || args[i + 1].startsWith('--') ? true : args[i + 1]); };
const PORT = Number(opt('port', 8443));
const SPEED = Number(opt('speed', 10));
const CAR = String(opt('car', '979'));
const EVENT = Number(opt('event', 540));
const RACE = String(opt('race', '123456'));
const STALL_S = opt('redmist-stall', null) === null ? null : Number(opt('redmist-stall'));
const DOWN = !!opt('redmist-down', false);
const NO_RMON = !!opt('no-racemonitor', false);
const fixture = opt('fixture', path.join(__dirname, 'fixtures', 'redmist-cota-35.json'));
const rows = JSON.parse(fs.readFileSync(fixture, 'utf8')).rows;
const log = (...a) => console.log(new Date().toISOString(), ...a);

const fromLap = Number(opt('from-lap', 1));
const startRow = rows.filter((r) => r.n === CAR && r.llp === fromLap)[0];
const RACE_START_MS = startRow ? P.toMs(startRow.ttm) - 1000 : 0;
const began = Date.now();
const raceNow = () => RACE_START_MS + (Date.now() - began) * SPEED;
const date = (iso) => M.timestamp(Date.parse(iso));
const events = P.replay(rows, { date });
const stalled = () => STALL_S !== null && Date.now() - began > STALL_S * 1000;

// ── A minimal WebSocket server (RFC 6455): enough for one browser ──────────

function accept(req, socket, onMessage) {
	const key = req.headers['sec-websocket-key'];
	const acceptKey = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
	socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acceptKey + '\r\n\r\n');
	let buf = Buffer.alloc(0);
	const ws = {
		open: true,
		send(data) {
			if (!ws.open) { return; }
			const bin = typeof data !== 'string';
			const payload = bin ? Buffer.from(data) : Buffer.from(data, 'utf8');
			const n = payload.length;
			const head = n < 126 ? Buffer.from([bin ? 0x82 : 0x81, n]) : n < 65536 ? Buffer.from([bin ? 0x82 : 0x81, 126, n >> 8, n & 0xff])
				: Buffer.concat([Buffer.from([bin ? 0x82 : 0x81, 127, 0, 0, 0, 0]), (() => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; })()]);
			socket.write(Buffer.concat([head, payload]));
		},
		close() { if (ws.open) { ws.open = false; try { socket.write(Buffer.from([0x88, 0])); socket.end(); } catch (e) { /* gone */ } } },
		onclose: null,
	};
	socket.on('data', (chunk) => {
		buf = Buffer.concat([buf, chunk]);
		for (;;) {
			if (buf.length < 2) { return; }
			const op = buf[0] & 0x0f;
			let len = buf[1] & 0x7f;
			let at = 2;
			if (len === 126) { if (buf.length < 4) { return; } len = buf.readUInt16BE(2); at = 4; } else if (len === 127) { if (buf.length < 10) { return; } len = buf.readUInt32BE(6); at = 10; }
			const masked = buf[1] & 0x80;
			const maskAt = at;
			if (masked) { at += 4; }
			if (buf.length < at + len) { return; }
			const payload = Buffer.from(buf.subarray(at, at + len));
			if (masked) { for (let i = 0; i < len; i++) { payload[i] ^= buf[maskAt + (i % 4)]; } }
			buf = buf.subarray(at + len);
			if (op === 8) { ws.open = false; socket.end(); return; }
			if (op === 9) { socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); continue; }
			if (op === 1 || op === 2) { onMessage(op === 1 ? payload.toString('utf8') : new Uint8Array(payload)); }
		}
	});
	const gone = () => { if (ws.open) { ws.open = false; } if (ws.onclose) { const f = ws.onclose; ws.onclose = null; f(); } };
	socket.on('close', gone);
	socket.on('error', gone);
	return ws;
}

// ── Red Mist ─────────────────────────────────────────────────────────────

function redmistHub(req, socket) {
	if (DOWN) { log('redmist: refusing a connection (--redmist-down)'); socket.destroy(); return; }
	let shook = false;
	let cursor = events.findIndex((e) => e.atMs > raceNow());
	let timer = null;
	const ws = accept(req, socket, (data) => {
		if (!shook) {
			const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
			log('redmist: handshake', JSON.stringify(text));
			shook = true;
			ws.send(new Uint8Array(Buffer.from('{}\u001e')));
			return;
		}
		RM.unframe(data).forEach((m) => {
			if (m[0] === 6) { ws.send(RM.frame([6])); return; }
			if (m[0] !== 1) { return; }
			log('redmist: invoke', m[3], JSON.stringify(m[4]));
			ws.send(RM.frame([3, {}, m[2], 2]));
			if (m[3] === 'SubscribeToEventV2' && !timer) {
				cursor = events.findIndex((e) => e.atMs > raceNow());
				timer = setInterval(tick, 100);
			}
		});
	});
	function tick() {
		if (stalled()) { return; }
		const now = raceNow();
		const cars = [];
		let session = null;
		while (cursor >= 0 && cursor < events.length && events[cursor].atMs <= now) {
			const e = events[cursor++];
			if (e.session) { session = e.session; } else { cars.push(...e.cars); }
		}
		if (session) { ws.send(RM.frame([1, {}, null, 'ReceiveSessionPatch', [session], []])); }
		if (cars.length) { ws.send(RM.frame([1, {}, null, 'ReceiveCarPatches', [cars], []])); log('redmist: sent', cars.length, 'car patch(es) at race time', P.hms(now)); }
	}
	ws.onclose = () => { if (timer) { clearInterval(timer); } log('redmist: closed'); };
}

function snapshot(res) {
	if (DOWN) { res.writeHead(503, cors()); res.end(); return; }
	const at = stalled() ? RACE_START_MS + (STALL_S * 1000) * SPEED : raceNow();
	const state = P.snapshotAt(rows, at, { date });
	state[0] = EVENT;
	const body = Buffer.from(M.encode(state));
	res.writeHead(200, Object.assign(cors(), { 'Content-Type': 'application/x-msgpack', 'Content-Length': body.length }));
	res.end(body);
	log('redmist: snapshot at race time', P.hms(at), body.length, 'bytes');
}

function eventList(res) {
	json(res, [
		{ eid: EVENT, oid: 1, on: 'World Racing League', en: 'World Racing League - Circuit of the Americas (replay)', ed: new Date().toISOString().slice(0, 10), l: true, t: 'Circuit of the Americas', priv: false },
		{ eid: 485, oid: 1, on: 'World Racing League', en: 'World Racing League - Sebring International Raceway', ed: '2026-10-16', l: false, t: 'Sebring International Raceway', priv: false },
	]);
}

// ── Race Monitor ─────────────────────────────────────────────────────────

const classIds = {};
rows.forEach((r) => { if (!classIds[r.class]) { classIds[r.class] = String(Object.keys(classIds).length + 1); } });

function rmonLines(row) {
	return ['$G,' + row.ovp + ',"' + row.n + '",' + row.llp + ',"' + row.ttm + '"', '$J,"' + row.n + '","' + row.ltm + '","' + row.ttm + '"'];
}

function raceMonitorSocket(req, socket) {
	let timer = null;
	let last = 0;
	const ws = accept(req, socket, (data) => {
		if (String(data).startsWith('$JOIN')) {
			log('racemonitor: join');
			const now = raceNow();
			const lines = ['$B,35,"Sunday - 7 hour"', '$RMS,"race"'];
			Object.entries(classIds).forEach(([name, id]) => lines.push('$C,' + id + ',"' + name + '"'));
			const latest = {};
			rows.forEach((r) => { if (P.toMs(r.ttm) <= now && (!latest[r.n] || latest[r.n].llp < r.llp)) { latest[r.n] = r; } });
			[...new Set(rows.map((r) => r.n))].forEach((n) => {
				const any = rows.find((r) => r.n === n);
				lines.push('$COMP,"' + n + '","' + n + '",' + classIds[any.class] + ',"Team ' + n + '","","USA",""');
			});
			Object.values(latest).forEach((r) => lines.push(...rmonLines(r)));
			ws.send(lines.join('\n'));
			last = now;
			timer = setInterval(() => {
				const t = raceNow();
				const out = ['$F,9999,"06:00:00","12:00:00","' + P.hms(t) + '","Green"'];
				rows.filter((r) => P.toMs(r.ttm) > last && P.toMs(r.ttm) <= t).forEach((r) => out.push(...rmonLines(r)));
				last = t;
				ws.send(out.join('\n'));
			}, 500);
		}
	});
	ws.onclose = () => { if (timer) { clearInterval(timer); } log('racemonitor: closed'); };
}

function webRaceList(res) {
	json(res, {
		Restrictions: '',
		LiveTimingHost: 'rm.fake',
		LiveTimingToken: 'faketoken',
		CurrentRaces: NO_RMON ? [] : [{ ID: Number(RACE), Instance: 'fake-instance', ReceivingData: true, Name: 'Sunday - 7 hour' }],
	});
}

// ── HTTP ─────────────────────────────────────────────────────────────────

function cors() { return { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Cache-Control': 'no-store' }; }
function json(res, body) {
	const b = Buffer.from(JSON.stringify(body));
	res.writeHead(200, Object.assign(cors(), { 'Content-Type': 'application/json', 'Content-Length': b.length }));
	res.end(b);
}

const server = https.createServer({ cert: fs.readFileSync(opt('cert')), key: fs.readFileSync(opt('key')) }, (req, res) => {
	const url = new URL(req.url, 'https://' + req.headers.host);
	if (req.method === 'OPTIONS') { res.writeHead(204, cors()); res.end(); return; }
	if (url.pathname === '/status/v2/Events/LoadLiveAndRecentEvents') { eventList(res); return; }
	if (url.pathname === '/status/v2/Events/GetCurrentSessionState') { snapshot(res); return; }
	if (url.pathname === '/Info/WebRaceList') { webRaceList(res); return; }
	res.writeHead(404, cors());
	res.end();
});
server.on('upgrade', (req, socket) => {
	log('upgrade', req.headers.host, req.url);
	if (req.url.startsWith('/status/event-status')) { redmistHub(req, socket); } else if (req.url.startsWith('/instance/')) { raceMonitorSocket(req, socket); } else { socket.destroy(); }
});
server.listen(PORT, () => log('fake hub on', PORT, 'car', CAR, 'from lap', fromLap, 'speed', SPEED + 'x', STALL_S !== null ? 'Red Mist stalls after ' + STALL_S + ' s' : '', DOWN ? 'Red Mist down' : '', NO_RMON ? 'no Race Monitor' : ''));
