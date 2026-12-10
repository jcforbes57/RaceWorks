// Browser test for a window's own "vs" choice on the control screen: changing one window's vs changes only that window,
// the choice is saved with the person's screen layout and is there after a reload, and a window that follows the screen
// shows the header's choice. Runs against a served RaceWorks control screen, with a real race's field (tests/fixtures,
// race 1 at lap 34) put in place of live timing. Needs playwright-core with a Chromium:
//
//   RW_BASE=http://127.0.0.1:8093 RW_USER=<email> RW_PASS=<password> RW_SCREEN=/strategy/<plan>/screen \
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/vs-set.browser.js
//
// The saving of the layout is caught in the browser (the POST is answered there, not sent), so nothing is written to the
// server's database; the reload is given the layout that was saved.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test } = require('./_lib.js');

for (const k of ['RW_BASE', 'RW_USER', 'RW_PASS', 'RW_SCREEN']) {
	if (!process.env[k]) { console.error('FAIL cannot run: ' + k + ' is not set'); process.exit(1); }
}
const root = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const SESSION = { race: 1, lap: 34 };

/** Put the fixture's field where field-timing.js's would be: a Race Monitor session for our car #979. */
async function putField(page) {
	await page.evaluate(({ fx, race, lap, data, lane, outline, rawTime }) => {
		const mods = {
			'../public/js/rmonitor.js': window.RMonitor, '../public/js/track-map-core.js': window.TrackMapCore,
			'../src/tracks/cota.json': { outline }, './fixtures/redmist-cota-pitlane.json': lane
		};
		const req = (n) => { if (/field-cota-race/.test(n)) { return data; } if (!(n in mods)) { throw new Error('no module ' + n); } return mods[n]; };
		const module = { exports: {} };
		new Function('module', 'require', fx)(module, req);
		const FX = module.exports;
		const t = FX.raceTimeAt(race, '979', lap);
		window.__session = FX.session(race, t, { redMist: true, gps: true });
		window.RWField = { read: () => ({ session: window.__session, car: '979', stale: false }) };
		const hub = window.RWHub.forSheet(JSON.parse(document.getElementById('strategy-boot').textContent).planId);
		// The sheet is a finished race: keep it running.
		setInterval(() => hub.publish('sheet', Object.assign({}, hub.get('sheet'), { raceOver: false })), 300);
		document.dispatchEvent(new CustomEvent('rw:field'));
	}, {
		fx: read('tests/field-fixture.js'), race: SESSION.race, lap: SESSION.lap,
		data: JSON.parse(read('tests/fixtures/field-cota-race1.json')), lane: JSON.parse(read('tests/fixtures/redmist-cota-pitlane.json')),
		outline: JSON.parse(read('src/tracks/cota.json')).outline
	});
}

async function open(browser, saved) {
	const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
	// Before the page's scripts, as the screen has it when it has a timing feed: field-race.js takes it up as it loads.
	await page.addInitScript({ content: read('public/js/rmonitor.js') });
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.route('**/me/prefs/sheet-screen', (r) => {
		if (r.request().method() === 'POST') { saved.layout = r.request().postDataJSON().layout; return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); }
		return r.continue();
	});
	// A reload is given the layout the page saved, as the server would render it.
	await page.route((u) => u.pathname === process.env.RW_SCREEN, async (r) => {
		const res = await r.fetch();
		let body = await res.text();
		if (saved.layout) {
			body = body.replace(/(<script type="application\/json" id="strategy-boot">)(.*?)(<\/script>)/s, (m, a, json, c) => {
				const boot = JSON.parse(json);
				boot.screen = Object.assign({}, boot.screen || {}, saved.layout);
				return a + JSON.stringify(boot).replace(/</g, '\\u003c') + c;
			});
		}
		return r.fulfill({ response: res, body });
	});
	return page;
}

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const saved = {};
	let page = await open(browser, saved);
	await page.goto(process.env.RW_BASE + '/login');
	await page.fill('[name=email]', process.env.RW_USER);
	await page.fill('[name=password]', process.env.RW_PASS);
	await Promise.all([page.waitForNavigation(), page.click('form [type=submit]')]);
	const go = async () => {
		await page.goto(process.env.RW_BASE + process.env.RW_SCREEN);
		await page.waitForSelector('#battle-body', { state: 'attached' });
		await putField(page);
		await page.waitForSelector('#battle-body .cw-vs-select', { state: 'attached', timeout: 10000 });
	};
	await go();
	// The windows the tests compare (Battle and Stints) are both in the Strategy layout; the person's own may lack them.
	// Choosing it is saved with the layout, so the reload builds it too.
	await page.selectOption('#screen-preset', 'strategy');
	for (const id of ['battle', 'stints']) {
		await page.waitForSelector('#' + id + '-body .cw-vs-select', { state: 'attached', timeout: 10000 });
	}
	// The save is sent 1.5 s after the last change: wait for it to arrive, not a fixed time.
	const until = async (fn, ms = 15000) => {
		const end = Date.now() + ms;
		while (Date.now() < end) { if (fn()) { return; } await page.waitForTimeout(100); }
	};
	const sel = (id) => page.locator('#' + id + '-body .cw-vs-select');
	// Windows sharing a tab group are not all on show: pick through the select's own change event.
	const pick = (id, v) => page.evaluate(([i, val]) => { const s = document.querySelector('#' + i + '-body .cw-vs-select'); s.value = val; s.dispatchEvent(new Event('change', { bubbles: true })); }, [id, v]);
	// The cars Battle lists besides ours, in its table.
	const battleCars = () => page.$$eval('#battle-body tbody tr strong, #battle-body tbody tr td.mono:first-child', (els) => els.map((e) => e.textContent.trim()).filter((t) => /^#?\d/.test(t)));

	await test('every window that follows the screen starts on "Screen" and names the header\'s choice', async () => {
		for (const id of ['battle', 'cars-closing', 'stints']) {
			if (!(await sel(id).count())) { continue; }
			assert.strictEqual(await sel(id).inputValue(), 'screen', id);
			assert.match(await sel(id).locator('option').first().textContent(), /2 ahead \+ 2 behind/);
		}
	});
	const before = await page.locator('#battle-body .cw-view').textContent();
	await test('changing the header changes the label of the Screen option', async () => {
		await page.selectOption('#focus-set', 'class');
		await page.waitForTimeout(1500);
		assert.match(await sel('battle').locator('option').first().textContent(), /Its class/);
		await page.selectOption('#focus-set', 'near');
		await page.waitForTimeout(1500);
	});
	await test('changing one window\'s vs changes that window only', async () => {
		const cmp = await page.locator('#stints-body .cw-view').textContent();
		await pick('battle', 'none');
		await page.waitForTimeout(1500);
		const after = await page.locator('#battle-body .cw-view').textContent();
		assert.notStrictEqual(after, before, 'Battle follows its own choice');
		assert.strictEqual(await page.locator('#stints-body .cw-view').textContent(), cmp, 'Stints still follows the screen');
		assert.strictEqual(await sel('battle').inputValue(), 'none');
		assert.strictEqual(await sel('stints').inputValue(), 'screen');
		await page.selectOption('#focus-set', 'field');
		await page.waitForTimeout(1500);
		assert.strictEqual(await page.locator('#battle-body .cw-view').textContent(), after, 'Battle ignores the header now');
		assert.notStrictEqual(await page.locator('#stints-body .cw-view').textContent(), cmp, 'Stints follows the header');
		await page.selectOption('#focus-set', 'near');
		await page.waitForTimeout(1500);
	});
	await test('the header\'s tooltip lists the windows following the screen, not the one that chose', async () => {
		const t = await page.getAttribute('#focus-set', 'title');
		assert.match(t, /Stints/);
		assert.doesNotMatch(t, /Battle/);
	});
	await test('the choice is saved with the layout and is there after a reload', async () => {
		await until(() => saved.layout && saved.layout.vs && saved.layout.vs.battle === 'none');
		assert.deepStrictEqual(saved.layout.vs, { battle: 'none' });
		await go();
		assert.strictEqual(await sel('battle').inputValue(), 'none');
		assert.strictEqual(await sel('stints').inputValue(), 'screen');
	});
	const battleNone = page.locator('#battle-body .cw-view').textContent();
	await test('choosing Screen again forgets the window\'s own choice', async () => {
		await pick('battle', 'screen');
		assert.strictEqual(await sel('battle').inputValue(), 'screen');
		await until(() => saved.layout && saved.layout.vs === undefined);
		assert.strictEqual(saved.layout.vs, undefined);
		// It follows the header again: Battle changes with it.
		await page.selectOption('#focus-set', 'field');
		await page.waitForTimeout(1500);
		assert.match(await sel('battle').locator('option').first().textContent(), /The whole field/);
		assert.notStrictEqual(await page.locator('#battle-body .cw-view').textContent(), await battleNone, 'Battle follows the header again');
		await page.selectOption('#focus-set', 'near');
	});
	await browser.close();
})();
