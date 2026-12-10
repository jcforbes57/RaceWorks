// DOM snapshot of the run sheet and the control screen, for a change that must not change what they draw (moving code
// between files). The pages load with the clock fixed, sockets closed and every data request answered from a recording,
// so two runs over the same recording draw the same HTML; a change that draws anything differently shows as a diff.
// The live field is a real race's, from tests/fixtures (tests/field-fixture.js): Race Monitor's lines, Red Mist's
// extras and GPS up to a fixed lap, put where field-timing.js keeps its session, so every competitor window draws.
//
//   RW_BASE, RW_EMAIL, RW_PASSWORD as in _live.js; RW_SNAPSHOT_DIR=<dir> holds the recording and the snapshots.
//   RW_PLAN=<id>[,<id>...]     the sheets to draw. With the demo: race 2 live at lap 64 (a pit row with no driver) and
//                              race 1 finished, which between them draw every Summary card.
//   RW_FIELD=<race>:<lap>[,...]  the live field for each sheet in RW_PLAN, in order: fixture race 1 or 2, as it
//                              stood when car 979 finished that lap (default 2:64,1:65, for the demo's two sheets).
//                              Its control screen fails the run if any window there still waits for live timing.
//   RW_SNAPSHOT_RECORD=1         record: load the pages live and save every data reply (and the clock) in the dir
//   RW_SNAPSHOT_NAME=<name>      the snapshot's name (default "snapshot"): <dir>/<name>-sheet.html, <name>-screen.html
//   RW_SNAPSHOT_BASELINE=<name>  compare with that earlier snapshot: any difference fails, with the first line that differs
//
// A run is: record once on the base tree, then replay on the base tree (the baseline), then replay on the changed tree
// with RW_SNAPSHOT_BASELINE. A data request the recording does not hold fails the run. Writes are answered with an empty
// 200 and never reach the server.
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/sheet-snapshot.browser.js
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, counts } = require('./_lib.js');

for (const k of ['RW_BASE', 'RW_EMAIL', 'RW_PASSWORD', 'RW_PLAN', 'RW_SNAPSHOT_DIR']) {
	if (!process.env[k]) { console.error('FAIL ' + k + ' is not set: this test needs a running RaceWorks with a race sheet'); process.exit(1); }
}
const BASE = process.env.RW_BASE.replace(/\/$/, '');
const DIR = process.env.RW_SNAPSHOT_DIR;
const RECORD = !!process.env.RW_SNAPSHOT_RECORD;
const NAME = process.env.RW_SNAPSHOT_NAME || 'snapshot';
const REC_FILE = path.join(DIR, 'recording.json');
const PLANS = process.env.RW_PLAN.split(',');
const FIELDS = (process.env.RW_FIELD || '2:64,1:65').split(',').map((f) => { const [race, lap] = f.split(':').map(Number); return { race, lap }; });
const PAGES = {};
PLANS.forEach((id, i) => {
	const pre = PLANS.length > 1 ? 'plan' + (i + 1) + '-' : '';
	PAGES[pre + 'sheet'] = { path: '/strategy/' + id, field: FIELDS[i] };
	PAGES[pre + 'screen'] = { path: '/strategy/' + id + '/screen', field: FIELDS[i] };
});
const ROOT = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FIXTURE = {
	fx: read('tests/field-fixture.js'),
	races: { 1: JSON.parse(read('tests/fixtures/field-cota-race1.json')), 2: JSON.parse(read('tests/fixtures/field-cota-race2.json')) },
	lane: JSON.parse(read('tests/fixtures/redmist-cota-pitlane.json')),
	outline: JSON.parse(read('src/tracks/cota.json')).outline
};
const WAITING = /Waiting for live timing|No live timing for this event/;
// Files the tree under test serves; everything else is data, answered from the recording.
const ASSET = /\.(js|css|png|svg|jpg|jpeg|gif|webp|ico|woff2?|ttf|map)(\?|$)/;

fs.mkdirSync(DIR, { recursive: true });
const rec = RECORD ? { at: Date.now(), replies: {}, boot: {} } : JSON.parse(fs.readFileSync(REC_FILE, 'utf8'));
const missing = [];

// One key per data request: method and URL, the origin dropped so a recording replays on another port, and the
// page's random client id dropped.
function keyOf(req) {
	const u = new URL(req.url());
	if (u.searchParams.has('client')) { u.searchParams.set('client', '-'); }
	return req.method() + ' ' + (u.origin === new URL(BASE).origin ? '' : u.origin) + u.pathname + u.search;
}

async function route(page, label) {
	await page.route('**/*', async (r) => {
		const req = r.request();
		const url = req.url();
		if (url.startsWith('data:')) { return r.continue(); }
		const sameOrigin = new URL(url).origin === new URL(BASE).origin;
		if (sameOrigin && ASSET.test(new URL(url).pathname) && req.method() === 'GET') { return r.continue(); }
		if (req.isNavigationRequest() && sameOrigin) {
			// The page itself comes from the tree under test; only its boot data is the recording's.
			const res = await r.fetch();
			let html = await res.text();
			const m = html.match(/(<script[^>]*id="strategy-boot"[^>]*>)([\s\S]*?)(<\/script>)/);
			if (m && RECORD) { rec.boot[label] = m[2]; }
			if (m && !RECORD && rec.boot[label] != null) { html = html.replace(m[0], () => m[1] + rec.boot[label] + m[3]); }
			return r.fulfill({ response: res, body: html });
		}
		if (req.method() !== 'GET') { return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); }
		const key = keyOf(req);
		if (RECORD) {
			let res;
			try { res = await r.fetch(); } catch (e) { rec.replies[key] = { status: 599, type: 'text/plain', body: '' }; return r.abort(); }
			const body = (await res.body()).toString('base64');
			rec.replies[key] = { status: res.status(), type: res.headers()['content-type'] || 'text/plain', body };
			return r.fulfill({ response: res });
		}
		const got = rec.replies[key];
		if (!got) { missing.push(label + ': ' + key); return r.fulfill({ status: 404, body: '' }); }
		if (got.status === 599) { return r.abort(); }
		return r.fulfill({ status: got.status, contentType: got.type, body: Buffer.from(got.body, 'base64') });
	});
}

// The page as drawn: the body without its scripts, and the values a person typed or picked, which outerHTML leaves out.
const SERIALIZE = () => {
	document.querySelectorAll('input, select, textarea').forEach((el) => {
		el.setAttribute('data-snap-value', el.type === 'checkbox' || el.type === 'radio' ? String(el.checked) : el.value);
	});
	const body = document.body.cloneNode(true);
	// A script tag and the line break after it: the list of scripts is what a move changes, not what the page draws.
	body.querySelectorAll('script').forEach((s) => {
		const next = s.nextSibling;
		if (next && next.nodeType === 3 && !next.textContent.trim()) { next.remove(); }
		s.remove();
	});
	// The track map's car marks animate on frames, drawn only while the map is on screen: where and how faded they are
	// at the moment of the snapshot is not the page's drawing.
	body.querySelectorAll('.tm-car, .tm-pointer').forEach((g) => ['transform', 'style', 'x2', 'y2'].forEach((a) => g.removeAttribute(a)));
	// The same for the field map's car marks, and the pit ghost's arc and ghost marks, drawn from where our mark is on
	// that frame.
	body.querySelectorAll('.fm-car').forEach((g) => ['transform', 'style'].forEach((a) => g.removeAttribute(a)));
	body.querySelectorAll('.pg-arc').forEach((g) => g.removeAttribute('d'));
	body.querySelectorAll('.pg-ghost[transform]').forEach((g) => g.removeAttribute('transform'));
	body.querySelectorAll('input[name=_csrf]').forEach((s) => { s.removeAttribute('value'); s.removeAttribute('data-snap-value'); });
	// Asset links carry the file's version (?v=<mtime>), which differs between two checkouts of the same code.
	return body.outerHTML.replace(/(\.(?:css|js|png|svg)\?v=)\d+/g, '$1-').replace(/></g, '>\n<');
};

async function snapshot(browser, label) {
	const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
	const page = await context.newPage();
	// A page that drew with an error is not a baseline: an uncaught error, a console error (safely() and RWWindows log
	// the part that failed) or the sheet's "could not be drawn" banner fails the run.
	const errors = [];
	page.on('pageerror', (e) => errors.push('page error: ' + e.message));
	// A missing optional file (a sheet with no pit-stops.json answers 404) is the recording's data, not a drawing error.
	page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) { errors.push('console error: ' + m.text().split('\n')[0]); } });
	// A request is answered once its response arrives: a page that never reads a 404's body never finishes the request.
	const waiting = new Set();
	page.on('request', (r) => { waiting.add(r); });
	page.on('response', (r) => { waiting.delete(r.request()); });
	page.on('requestfailed', (r) => { waiting.delete(r); });
	// The page's clock stands still and moves only by settle(): every timer, animation frame and Date.now() fires at the
	// same page time on every run, between the same replies.
	await page.clock.install({ time: rec.at - 1000 });
	await page.clock.pauseAt(rec.at);
	// No live socket: what arrives on one, and when, differs run to run.
	await page.addInitScript(() => {
		window.WebSocket = function () { this.readyState = 0; };
		window.WebSocket.prototype = { send() {}, close() {}, addEventListener() {}, removeEventListener() {} };
		window.WebSocket.CONNECTING = 0; window.WebSocket.OPEN = 1; window.WebSocket.CLOSING = 2; window.WebSocket.CLOSED = 3;
	});
	// The recorded field in its place: once the page's RMonitor and track map are loaded, the fixture builds the
	// session, and window.RWField serves it for good (field-timing.js's own, with no feed, is set aside).
	const field = PAGES[label].field;
	if (field) {
		await page.addInitScript(({ fx, data, race, lap, lane, outline }) => {
			let mine = null;
			const build = () => {
				const mods = {
					'../public/js/rmonitor.js': window.RMonitor, '../public/js/track-map-core.js': window.TrackMapCore,
					'../src/tracks/cota.json': { outline }, './fixtures/redmist-cota-pitlane.json': lane
				};
				const req = (n) => { if (/field-cota-race/.test(n)) { return data; } if (!(n in mods)) { throw new Error('no module ' + n); } return mods[n]; };
				const module = { exports: {} };
				new Function('module', 'require', fx)(module, req);
				const FX = module.exports;
				const atMs = FX.raceTimeAt(race, '979', lap);
				const session = FX.session(race, atMs, { redMist: true, gps: true, startedAt: Date.now() - atMs });
				return { read: () => ({ session, car: '979', ours: ['979'], live: true, stale: false, source: 'redmist', reason: '', sourceName: 'Red Mist' }), session: () => session };
			};
			Object.defineProperty(window, 'RWField', {
				configurable: true,
				get: () => { if (!mine && window.RMonitor && window.TrackMapCore) { mine = build(); } return mine || undefined; },
				set: () => {}
			});
		}, Object.assign({ fx: FIXTURE.fx, data: FIXTURE.races[field.race], lane: FIXTURE.lane, outline: FIXTURE.outline }, field));
	}
	await page.goto(BASE + '/login');
	await page.fill('[name=email]', process.env.RW_EMAIL);
	await page.fill('[name=password]', process.env.RW_PASSWORD);
	await Promise.all([page.waitForNavigation(), page.click('form [type=submit]')]);
	await route(page, label);
	await page.goto(BASE + PAGES[label].path);
	// Page time moves in steps; before each step every request the page has made is answered and handled.
	const settle = async (ms) => {
		for (let t = 0; t <= ms; t += 250) {
			do { await page.waitForTimeout(40); } while (waiting.size > 0);
			await page.waitForTimeout(40);
			if (t < ms) { await page.clock.runFor(250); }
		}
	};
	await page.waitForFunction(() => window.RWWindows && window.RWHub);
	if (field) { await page.evaluate(() => document.dispatchEvent(new CustomEvent('rw:field', { detail: { session: window.RWField.session(), car: '979' } }))); }
	await settle(6000);
	if (label.endsWith('screen')) {
		// Every registered window, opened in turn, so each one's body is in the snapshot.
		const ids = await page.evaluate(() => RWWindows.list().map((d) => d.id));
		for (const id of ids) {
			await page.evaluate((w) => RWHub.forSheet(JSON.parse(document.getElementById('strategy-boot').textContent).planId).publish('goto', { window: w }), id);
			await settle(500);
		}
		await settle(2000);
	}
	const banner = await page.evaluate(() => { const b = document.getElementById('sheet-error'); return b && !b.hidden ? b.textContent : ''; });
	if (banner) { errors.push('banner: ' + banner); }
	const html = await page.evaluate(SERIALIZE);
	if (field && label.endsWith('screen') && WAITING.test(html)) { errors.push('a window waits for live timing: ' + html.match(new RegExp('.*(' + WAITING.source + ').*'))[0].slice(0, 200)); }
	// The field is a race in progress at the page's clock: the Strategy panel's driver paces are lap times, not hours.
	if (field && label.endsWith('screen')) {
		const paces = await page.evaluate(() => [...document.querySelectorAll('#sp-drivers tbody tr')].map((tr) => tr.children[3] ? tr.children[3].textContent : '').filter(Boolean));
		paces.filter((t) => !/^\d{1,2}:\d\d\.\d/.test(t)).forEach((t) => errors.push('Driver choice pace is not a lap time: ' + t));
	}
	await context.close();
	return { html, errors };
}

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	for (const label of Object.keys(PAGES)) {
		await test(label + ': draws ' + (process.env.RW_SNAPSHOT_BASELINE ? 'the same HTML as ' + process.env.RW_SNAPSHOT_BASELINE : 'with no page error'), async () => {
			const { html, errors } = await snapshot(browser, label);
			const file = path.join(DIR, NAME + '-' + label + '.html');
			fs.writeFileSync(file, html);
			console.log(label + ' ' + crypto.createHash('sha256').update(html).digest('hex').slice(0, 16) + ' ' + html.length + ' bytes ' + file);
			assert.deepStrictEqual(errors, []);
			if (process.env.RW_SNAPSHOT_BASELINE) {
				const want = fs.readFileSync(path.join(DIR, process.env.RW_SNAPSHOT_BASELINE + '-' + label + '.html'), 'utf8');
				if (want !== html) {
					const a = want.split('\n'), b = html.split('\n');
					let i = 0;
					while (i < a.length && a[i] === b[i]) { i++; }
					assert.fail('line ' + (i + 1) + ' differs\n  baseline: ' + String(a[i]).slice(0, 300) + '\n  now:      ' + String(b[i]).slice(0, 300));
				}
			}
		});
	}
	if (RECORD) { fs.writeFileSync(REC_FILE, JSON.stringify(rec)); }
	await test('every data request was in the recording', async () => { assert.deepStrictEqual([...new Set(missing)], []); });
	await browser.close();
	console.log(counts.passed + ' passed');
})().catch((e) => { console.error('FAIL ' + (e.stack || e.message)); process.exit(1); });
