// DOM snapshot of the run sheet and the control screen, for a change that must not change what they draw (moving code
// between files). The pages load with the clock fixed, sockets closed and every data request answered from a recording,
// so two runs over the same recording draw the same HTML; a change that draws anything differently shows as a diff.
//
//   RW_BASE, RW_EMAIL, RW_PASSWORD, RW_PLAN as in _live.js; RW_SNAPSHOT_DIR=<dir> holds the recording and the snapshots.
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
const PAGES = { sheet: '/strategy/' + process.env.RW_PLAN, screen: '/strategy/' + process.env.RW_PLAN + '/screen' };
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
	body.querySelectorAll('input[name=_csrf]').forEach((s) => { s.removeAttribute('value'); s.removeAttribute('data-snap-value'); });
	// Asset links carry the file's version (?v=<mtime>), which differs between two checkouts of the same code.
	return body.outerHTML.replace(/(\.(?:css|js|png|svg)\?v=)\d+/g, '$1-').replace(/></g, '>\n<');
};

async function snapshot(browser, label) {
	const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (e) => errors.push(e.message));
	let inflight = 0;
	page.on('request', () => { inflight++; });
	page.on('requestfinished', () => { inflight--; });
	page.on('requestfailed', () => { inflight--; });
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
	await page.goto(BASE + '/login');
	await page.fill('[name=email]', process.env.RW_EMAIL);
	await page.fill('[name=password]', process.env.RW_PASSWORD);
	await Promise.all([page.waitForNavigation(), page.click('form [type=submit]')]);
	await route(page, label);
	await page.goto(BASE + PAGES[label]);
	// Page time moves in steps; before each step every request the page has made is answered and handled.
	const settle = async (ms) => {
		for (let t = 0; t <= ms; t += 250) {
			do { await page.waitForTimeout(40); } while (inflight > 0);
			await page.waitForTimeout(40);
			if (t < ms) { await page.clock.runFor(250); }
		}
	};
	await page.waitForFunction(() => window.RWWindows && window.RWHub);
	await settle(6000);
	if (label === 'screen') {
		// Every registered window, opened in turn, so each one's body is in the snapshot.
		const ids = await page.evaluate(() => RWWindows.list().map((d) => d.id));
		for (const id of ids) {
			await page.evaluate((w) => RWHub.forSheet(JSON.parse(document.getElementById('strategy-boot').textContent).planId).publish('goto', { window: w }), id);
			await settle(500);
		}
		await settle(2000);
	}
	const html = await page.evaluate(SERIALIZE);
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
