#!/usr/bin/env node
// Runs the demo's replay side, started by bin/demo: the Red Mist stand-in (demo/hub.js), our car's telemetry
// (demo/feed.js, when a pack directory is given) and, for a race our car retired from, the sheet's own
// "Mark car retired" request on the replay clock.
//   node demo/run.js --app http://127.0.0.1:8090 --hub-port 8091 [--telemetry DIR] [--cache DIR]
//                    [--sim --race 1|2 --at LAP --speed N --epoch-ms E]
// finished (no --sim): race 1's field loops on the hub; both races' telemetry is sent with its recorded times.
// Every log line starts with an ISO timestamp.
'use strict';
const fs = require('fs');
const path = require('path');
const { createHub, raceTimeOfLap, lastLapTime, RACES } = require('./hub.js');
const feed = require('./feed.js');

const DEMO_EMAIL = 'demo@demo.local';
const DEMO_PASSWORD = 'demo-race-979';
const TELEMETRY_KEY = 'rwt_demo979key';
const log = (...a) => console.log(new Date().toISOString(), ...a);

function args(argv) {
	const o = {};
	for (let i = 0; i < argv.length; i++) {
		const k = argv[i].replace(/^--/, '');
		if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) { o[k] = true; } else { o[k] = argv[++i]; }
	}
	return o;
}
const sheetOf = (race) => JSON.parse(fs.readFileSync(path.join(__dirname, 'data', RACES.races[race].sheet), 'utf8'));

/** Signs in as the demo user: { cookie, csrf } for the app's JSON requests. */
async function signIn(app) {
	const jar = {};
	const keep = (res) => (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); });
	const cookie = () => Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
	const form = await fetch(app + '/login', { redirect: 'manual' });
	keep(form);
	const token = ((await form.text()).match(/name="_csrf" value="([^"]+)"/) || [])[1];
	const body = new URLSearchParams({ _csrf: token || '', email: DEMO_EMAIL, password: DEMO_PASSWORD, next: '/' });
	const res = await fetch(app + '/login', { method: 'POST', body, redirect: 'manual', headers: { Cookie: cookie(), 'Content-Type': 'application/x-www-form-urlencoded' } });
	keep(res);
	if (res.status !== 302 && res.status !== 303) { throw new Error('demo sign-in answered ' + res.status); }
	const page = await (await fetch(app + '/', { headers: { Cookie: cookie() } })).text();
	const csrf = (page.match(/<meta name="csrf-token" content="([^"]+)"/) || [])[1];
	if (!csrf) { throw new Error('no CSRF token after signing in'); }
	return { cookie: cookie(), csrf };
}

/** The sheet's "Mark car retired" (POST /strategy/{id}/retired): the lap is clamped to the laps run, so a high one means its last. */
async function markRetired(app, planId) {
	const s = await signIn(app);
	const res = await fetch(app + '/strategy/' + planId + '/retired', { method: 'POST', body: JSON.stringify({ lap: 5000 }),
		headers: { Cookie: s.cookie, 'X-CSRF-Token': s.csrf, 'Content-Type': 'application/json', Accept: 'application/json' } });
	const out = await res.json().catch(() => ({}));
	if (!res.ok) { throw new Error('retire answered ' + res.status + ' ' + JSON.stringify(out)); }
	return out.plan ? out.plan.retired_lap : null;
}

async function main() {
	const a = args(process.argv.slice(2));
	const app = String(a.app || 'http://127.0.0.1:8090').replace(/\/$/, '');
	const speed = Number(a.speed || 4);
	const sim = !!a.sim;
	const race = Number(a.race || (sim ? 2 : 1));
	const R = RACES.races[race];
	if (!R) { throw new Error('--race is ' + Object.keys(RACES.races).join(' or ')); }
	const at = sim ? Number(a.at || R.atLap) : null;
	const epochMs = Number(a['epoch-ms'] || Date.now());
	const hub = await createHub({ race, port: Number(a['hub-port'] || 8091), speed, simLap: at, epochMs, cacheDir: a.cache || null, log });

	const telDir = a.telemetry && a.telemetry !== true ? String(a.telemetry) : null;
	const races = sim ? [race] : Object.keys(RACES.races).map(Number);
	const packs = races.map((n) => telDir && path.join(telDir, RACES.races[n].telemetry)).filter((f) => f && fs.existsSync(f));
	if (!telDir || packs.length < races.length) {
		log('no telemetry: ' + (telDir ? 'missing ' + races.map((n) => RACES.races[n].telemetry).join(', ') + ' in ' + telDir : 'RW_DEMO_TELEMETRY not set') +
			'; the demo runs on the run sheets and the Red Mist replay only');
	}
	const stops = [];
	(async () => {
		for (const n of telDir ? races : []) {
			const f = path.join(telDir, RACES.races[n].telemetry);
			if (!fs.existsSync(f)) { continue; }
			const timed = feed.itemsOf(feed.loadPack(f), { sim, speed, epochMs, t0: sim ? raceTimeOfLap(n, at) : 0, greenUtcMs: RACES.races[n].greenUtcMs });
			log('telemetry race', n + ':', timed.length, 'items');
			await feed.run(timed, { url: app + '/api/telemetry', key: TELEMETRY_KEY, log, onStop: (f2) => stops.push(f2) });
		}
	})().catch((e) => log('telemetry failed:', e.message));

	if (sim && R.retires) {
		const when = hub.wallOf(lastLapTime(race) + 30000);
		log('car', RACES.car, 'is marked retired at', new Date(when).toISOString(), '(30 s after its last timed lap)');
		setTimeout(() => markRetired(app, sheetOf(race).plan.id).then((lap) => log('marked retired on lap', lap), (e) => log('mark retired failed:', e.message)),
			Math.max(0, when - Date.now()));
	}
	const quit = () => { stops.forEach((f) => f()); hub.close().then(() => process.exit(0)); };
	process.on('SIGTERM', quit);
	process.on('SIGINT', quit);
}

if (require.main === module) { main().catch((e) => { log('demo failed:', e.message); process.exit(1); }); }
module.exports = { signIn, markRetired, DEMO_EMAIL, DEMO_PASSWORD, TELEMETRY_KEY };
