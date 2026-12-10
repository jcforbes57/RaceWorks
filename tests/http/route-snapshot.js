// Route-response snapshot of the run sheet's server side (the routes under /strategy and the weekend planner), for a change that
// must not change any reply (moving PHP between classes). Against a freshly seeded demo, it signs in, calls every
// route in a fixed order (the reads, then each save with a fixed body built from what /state showed), and writes
// each reply's status, location and body, with what differs run to run (time, form tokens, asset versions, new ids)
// replaced by a stable mark.
//
//   RW_BASE, RW_EMAIL, RW_PASSWORD   the demo app and its sign-in (bin/demo)
//   RW_PLAN, RW_EVENT                a race sheet with laps (the demo's race 2) and its event
//   RW_ROUTE_OUT=<file>              where the snapshot goes
//   RW_ROUTE_BASELINE=<file>         compare with an earlier snapshot: any difference fails, with the first route that differs
//
// The saves write to the database: seed it again (bin/demo seed) before each run, so both runs start equal.
//   node tests/http/route-snapshot.js
'use strict';
const assert = require('assert');
const fs = require('fs');

for (const k of ['RW_BASE', 'RW_EMAIL', 'RW_PASSWORD', 'RW_PLAN', 'RW_EVENT', 'RW_ROUTE_OUT']) {
	if (!process.env[k]) { console.error('FAIL ' + k + ' is not set: this test needs a freshly seeded demo (bin/demo seed)'); process.exit(1); }
}
const BASE = process.env.RW_BASE.replace(/\/$/, '');
const PLAN = process.env.RW_PLAN;
const T0 = Date.now();

// ── A signed-in session ─────────────────────────────────────────────────────
const jar = {};
let csrf = '';
function cookieHeader() { return Object.entries(jar).map(([k, v]) => k + '=' + v).join('; '); }
function keepCookies(res) {
	for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
		const [pair] = c.split(';');
		const i = pair.indexOf('=');
		jar[pair.slice(0, i)] = pair.slice(i + 1);
	}
}
async function call(method, path, opts = {}) {
	const headers = { Cookie: cookieHeader(), Accept: opts.form ? 'text/html' : 'application/json, text/html' };
	let body;
	if (opts.json !== undefined) { headers['Content-Type'] = 'application/json'; headers['X-CSRF-Token'] = csrf; body = JSON.stringify(opts.json); }
	if (opts.form) {
		headers['Content-Type'] = 'application/x-www-form-urlencoded';
		body = new URLSearchParams([['_csrf', csrf], ...opts.form]).toString();
	}
	const res = await fetch(BASE + path, { method, headers, body, redirect: 'manual' });
	keepCookies(res);
	return { status: res.status, location: res.headers.get('location'), type: (res.headers.get('content-type') || '').split(';')[0], text: await res.text() };
}
const tokenIn = (html) => ((html.match(/name="csrf-token" content="([^"]+)"/) || html.match(/name="_csrf" value="([^"]+)"/) || [])[1] || '');

// ── What differs run to run ─────────────────────────────────────────────────
const ids = new Map();
const NEAR = 36 * 3600 * 1000;
function stable(text) {
	return text
		.replace(/(name="(?:csrf-token|_csrf)" (?:content|value)=")[^"]+/g, '$1-')
		.replace(/("_csrf"|"csrf"|'csrf-token'):\s*"[^"]*"/g, '$1:"-"')
		.replace(/(\.(?:css|js|png|svg)\?v=)\d+/g, '$1-')
		// Uuids the server made in this run, numbered by first appearance.
		.replace(/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => (seeded.has(u) ? u : (ids.has(u) || ids.set(u, 'uuid-' + (ids.size + 1)), ids.get(u))))
		// Times near now: the clock, not the code.
		.replace(/\b1[0-9]{12}\b/g, (n) => (Math.abs(Number(n) - T0) < NEAR ? '<now-ms>' : n))
		.replace(/\b(20[0-9]{2}-[01][0-9]-[0-3][0-9])[ T]([0-2][0-9]:[0-5][0-9])(:[0-5][0-9])?(\.[0-9]+)?Z?\b/g, (m, d, t, sec) => (Math.abs(Date.parse(d + 'T' + t + (sec || ':00') + 'Z') - T0) < NEAR ? '<now-dt>' : m));
}
let seeded = new Set();

// ── The routes ──────────────────────────────────────────────────────────────
(async () => {
	const login = await call('GET', '/login');
	csrf = tokenIn(login.text);
	const signed = await call('POST', '/login', { form: [['email', process.env.RW_EMAIL], ['password', process.env.RW_PASSWORD]] });
	assert.ok(signed.status === 302 || signed.status === 303, 'signed in (' + signed.status + ')');
	const page = await call('GET', '/strategy/' + PLAN + '?view=sheet');
	csrf = tokenIn(page.text);
	assert.ok(csrf, 'the page carries a form token');
	const first = JSON.parse((await call('GET', '/strategy/' + PLAN + '/state?rev=-1&client=snap-a')).text);
	// Ids that came from the seed stay as they are; only ids made during the run are numbered.
	seeded = new Set((JSON.stringify(first).match(/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g) || []));
	const plan = first.plan;
	const eventId = process.env.RW_EVENT;
	const laps = first.laps.slice().sort((a, b) => a.seq - b.seq);
	const last = laps[laps.length - 1];
	const pit = laps.filter((l) => Number(l.is_pit)).pop();
	const fields = (l) => Object.fromEntries(['flag', 'driver_person_id', 'lap_ms', 'is_pit', 'full_tank', 'fuel_save', 'excluded', 'fuel_in_car_l', 'fuel_added_l', 'notes'].map((k) => [k, l[k] === undefined ? null : l[k]]));

	const steps = [
		['GET', '/strategy'],
		['GET', '/strategy/' + PLAN],
		['GET', '/strategy/' + PLAN + '?view=sheet'],
		['GET', '/strategy/' + PLAN + '/screen'],
		['GET', '/strategy/' + PLAN + '/state?rev=-1&client=snap-a'],
		['GET', '/strategy/' + PLAN + '/state?rev=' + first.revision + '&client=snap-a&editing=laps'],
		['GET', '/strategy/' + PLAN + '/weather'],
		['GET', '/strategy/' + PLAN + '/redmist-token'],
		['GET', '/strategy/' + PLAN + '/pit-stops.json'],
		['GET', '/strategy/' + PLAN + '/race-control'],
		['GET', '/strategy/' + PLAN + '/export'],
		['GET', '/strategy/' + PLAN + '/logger'],
		['GET', '/events/' + eventId + '/weekend'],
		['POST', '/strategy/' + PLAN + '/laps', { json: { client: 'snap-a', summary_rev: first.revision, summary: { best_ms: 100000 },
			laps: [
				Object.assign(fields(last), { id: last.id, seq: last.seq, notes: 'snapshot edit', base: fields(last) }),
				{ id: '01a229e5-0000-7000-8000-000000000001', seq: last.seq + 1, flag: 'G', lap_ms: 150123, is_pit: 0, notes: 'snapshot lap', base: {} },
			] } }],
		['POST', '/strategy/' + PLAN + '/laps', { json: { client: 'snap-b', laps: [Object.assign(fields(last), { id: last.id, seq: last.seq, notes: 'a clash', base: fields(last) })] } }],
		['POST', '/strategy/' + PLAN + '/planned-note', { json: { seq: last.seq + 3, note: 'box for tires', client: 'snap-a' } }],
		['POST', '/strategy/' + PLAN + '/summary', { json: { rev: first.revision, summary: { best_ms: 1 } } }],
		['POST', '/strategy/' + PLAN + '/fuel-plan', { json: { client: 'snap-a', reserve_l: 4, intended_laps: 150, base: { reserve_l: plan.reserve_l, intended_laps: plan.intended_laps } } }],
		['POST', '/strategy/' + PLAN + '/fueling', { json: { fueling: 'rig', base: { fueling: plan.fueling } } }],
		['POST', '/strategy/' + PLAN + '/retired', { json: { lap: 70, base: { retired_lap: plan.retired_lap === undefined ? null : plan.retired_lap } } }],
		['POST', '/strategy/' + PLAN + '/retired', { json: { lap: 'x' } }],
		['POST', '/strategy/' + PLAN + '/tires', { json: { set_id: null, tires: null } }],
		['POST', '/strategy/' + PLAN + '/runs', { json: pit ? { after_lap_id: pit.id, client: 'snap-a', data: { start: { fl: 180 } }, base: {} } : { data: {} } }],
		['POST', '/strategy/' + PLAN + '/fuel-command', { json: { kind: 'refuel', client_id: 'snap-press-1' } }],
		['POST', '/strategy/' + PLAN + '/fuel-command', { json: { kind: 'undo', client_id: 'snap-press-2', seen: null } }],
		['POST', '/strategy/' + PLAN + '/telemetry', { json: { fill: !Number(plan.telemetry_fill) } }],
		['POST', '/strategy/' + PLAN + '/telemetry', { json: { fill: !Number(plan.telemetry_fill) } }],
		['POST', '/strategy/' + PLAN + '/timing-fill', { json: { fill: !Number(plan.timing_fill) } }],
		['GET', '/strategy/' + PLAN + '/state?rev=-1&client=snap-a&feed=1'],
		['POST', '/strategy/' + PLAN + '/timing', { json: { client: 'snap-a', car: '979', sent_ms: T0, session: { key: 'snap-session', name: 'Snapshot' }, laps: [] } }],
		['POST', '/strategy/' + PLAN + '/session', { form: [] }],
		['POST', '/strategy/' + PLAN + '/drivers', { form: [] }],
		['POST', '/strategy/' + PLAN + '/logger', { form: [['show[]', 'Speed']] }],
		['POST', '/strategy/' + PLAN + '/logger/delete', { form: [] }],
		['POST', '/events/' + eventId + '/weekend', { form: [['tank', '86'], ['rate', '2.5'], ['lap', '2:30']] }],
		['GET', '/strategy/' + PLAN + '/state?rev=-1&client=snap-a'],
		['GET', '/strategy/' + PLAN + '/export'],
		// Other pages that use the run sheet's session, car history and field timing.
		['GET', '/strategy/' + PLAN + '/map'],
		['GET', '/events/' + eventId + '/sessions'],
		['GET', '/events/' + eventId + '/strategy'],
		['GET', '/events/' + eventId + '/debrief'],
		['GET', '/garage'],
	];

	const out = [];
	const record = (label, r) => out.push(stable('### ' + label) + '\n' + r.status + ' ' + r.type + (r.location ? ' -> ' + r.location : '') + '\n' + stable(r.text) + '\n');
	for (const [method, path, opts] of steps) {
		const r = await call(method, path, opts || {});
		record(method + ' ' + path + (opts && opts.json ? ' ' + JSON.stringify(opts.json).slice(0, 120) : ''), r);
		// A form save answers with a redirect; the page it leads to shows the message.
		for (let to = r.location, hops = 0; to && hops < 3; hops++) {
			const next = await call('GET', to.replace(/^https?:\/\/[^/]+/, ''));
			record('  followed ' + to, next);
			to = next.location;
		}
		// Each car's page shows its run-sheet history.
		if (path === '/garage') {
			for (const id of [...new Set(r.text.match(/\/garage\/[0-9a-f-]{36}(?=")/g) || [])]) { record('GET ' + id, await call('GET', id)); }
		}
	}
	const text = out.join('\n');
	fs.writeFileSync(process.env.RW_ROUTE_OUT, text);
	console.log(steps.length + ' routes, ' + text.length + ' bytes, ' + process.env.RW_ROUTE_OUT);
	const statuses = out.filter((o) => !o.startsWith('###   followed')).map((o) => o.split('\n')[1].split(' ')[0]);
	console.log('statuses: ' + statuses.join(' '));
	if (process.env.RW_ROUTE_BASELINE) {
		const want = fs.readFileSync(process.env.RW_ROUTE_BASELINE, 'utf8');
		if (want !== text) {
			const a = want.split('\n'), b = text.split('\n');
			let i = 0;
			while (i < a.length && a[i] === b[i]) { i++; }
			let route = '';
			for (let j = i; j >= 0; j--) { if (a[j] && a[j].startsWith('### ')) { route = a[j]; break; } }
			console.error('FAIL differs from ' + process.env.RW_ROUTE_BASELINE + ' at line ' + (i + 1) + ' (' + route + ')\n  baseline: ' + String(a[i]).slice(0, 300) + '\n  now:      ' + String(b[i]).slice(0, 300));
			process.exit(1);
		}
		console.log('ok  every reply is the same as ' + process.env.RW_ROUTE_BASELINE);
	}
})().catch((e) => { console.error('FAIL ' + (e.stack || e.message)); process.exit(1); });
