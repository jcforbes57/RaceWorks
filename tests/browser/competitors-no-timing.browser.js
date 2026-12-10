// Browser test: on an event without live timing (no rmonitor.js, so no RMonitor) the competitor windows say so
// instead of staying blank, and the Driver report still draws from the run sheet's own laps. Loads the scripts
// screen.php loads in that case (public/js/windows/competitors.js with keep-view.js, field-race.js and what they
// need) over a page shaped like the docks. Needs no server. Needs playwright-core with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/competitors-no-timing.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, counts, sharedScripts } = require('./_lib.js');

const pub = (f) => fs.readFileSync(path.join(__dirname, '../../public', f), 'utf8');
const css = ['css/rw.css', 'css/screen.css'].map(pub).join('\n');
const WINDOWS = ['battle', 'gap-evolution', 'head-to-head', 'stints', 'pit-cycle', 'cars-closing', 'pit-ghost', 'crossing-order', 'field-map', 'driver-report'];
const html = '<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark">'
	+ WINDOWS.map((w) => '<div class="dock-body" style="width:420px;height:200px;overflow:auto"><section class="competitor-window" data-window="' + w + '"><div class="cw-body" id="' + w + '-body"></div></section></div>').join('')
	+ '<script type="application/json" id="strategy-boot">{"planId":"p1","drivers":[]}</script></div></body>';

// The run sheet's rows for the Driver report: two drivers, a handful of green laps each, and a green-flag stop on lap 4
// where d1 hands over to d2. d1's green laps 2 and 3 (100100, 100200), d2's 6 to 8 (100500 to 100700).
const rows = Array.from({ length: 8 }, (_, i) => ({ raceLap: i + 1, lap_ms: i === 3 ? 160000 : i === 4 ? 130000 : 100000 + i * 100, flag: 'G', driver_person_id: i < 4 ? 'd1' : 'd2', isPit: i === 3 }));

/** A page with the competitor scripts loaded, less the window part named in omit (as when that file fails to load). */
async function load(browser, rows, omit) {
	const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
	const errors = [];
	page.on('pageerror', (e) => { errors.push(e.message); console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent(html);
	await page.evaluate((rows) => {
		window.regs = {};
		window.RWWindows = { byId: (id) => document.getElementById(id), register: (d) => { window.regs[d.id] = d; } };
		window.RWHub = { forSheet: () => ({ get: (k) => (k === 'sheet' ? { rows: rows, summary: null, plan: {} } : null), on: () => {} }) };
	}, rows);
	await sharedScripts(page, path.join(__dirname, '../..'));
	// The window parts (windows/competitors-*.js) load before the file that creates them.
	const parts = fs.readdirSync(path.join(__dirname, '../../public/js/windows')).filter((f) => /^competitors-.+\.js$/.test(f) && f !== 'competitors-' + omit + '.js').sort().map((f) => 'js/windows/' + f);
	for (const f of ['js/strategy-util.js', 'js/strategy-session.js', 'js/strategy-sheet-view.js', 'js/strategy-pressures.js', 'js/strategy-fuel-plan.js', 'js/strategy-drive.js', 'js/strategy-engine.js', 'js/strategy-rivals.js', 'js/track-map-core.js', 'js/field-race.js', 'js/keep-view.js', 'js/extra-picks.js', ...parts, 'js/windows/competitors.js']) {
		await page.addScriptTag({ content: pub(f) });
	}
	await page.evaluate(() => { Object.keys(window.regs).forEach((id) => window.regs[id].render()); });
	return { page, errors, text: (id) => page.evaluate((i) => document.getElementById(i + '-body').textContent, id) };
}

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const { page, errors, text } = await load(browser, rows, null);
	await test('every window that needs live timing says there is none', async () => {
		for (const w of WINDOWS.filter((x) => x !== 'driver-report')) {
			assert(/No live timing/.test(await text(w)), w + ': ' + JSON.stringify(await text(w)));
		}
	});
	await test('the Driver report draws from the sheet alone', async () => {
		const n = await page.evaluate(() => document.querySelectorAll('#driver-report-body table.driver-report tbody tr').length);
		assert(n >= 2, 'driver rows: ' + n);
	});
	await test('the Driver report\'s Pit in and Pit out: seconds lost against the driver\'s own pace, or a dash saying why', async () => {
		const t = await page.evaluate(() => {
			const tab = document.querySelector('#driver-report-body table.driver-report');
			const head = [...tab.querySelectorAll('thead th')].map((x) => x.textContent);
			const at = (i) => head.indexOf(i);
			return { head: head, rows: [...tab.querySelectorAll('tbody tr')].map((tr) => [tr.cells[at('Pit in')], tr.cells[at('Pit out')]].map((td) => [td.textContent, td.title])) };
		});
		// d1's in-lap 160000 − 100150; d2's out-lap 130000 − 100600.
		assert.deepStrictEqual(t.rows, [
			[['+59.9', '1 green-flag stop; median in-lap 2:40.00'], ['—', 'No green-flag stops']],
			[['—', 'No green-flag stops'], ['+29.4', '1 green-flag stop; median out-lap 2:10.00']],
			[['+59.9', '1 green-flag stop; median in-lap 2:40.00'], ['+29.4', '1 green-flag stop; median out-lap 2:10.00']]]);
	});
	await test('the Driver report\'s Add driver says there is no one to add, without live timing', async () => {
		const bar = await page.evaluate(() => { const b = document.querySelector('#driver-report-body .xp-bar'); return b ? [b.querySelector('.xp-add').hidden, b.querySelector('.xp-empty').textContent] : null; });
		assert.deepStrictEqual(bar, [true, 'No other car’s drivers in the timing.']);
	});
	await test('no script error', async () => { assert.deepStrictEqual(errors, []); });
	// One part file that is missing takes only its own window: the others still draw, and RWVsWatch still answers.
	const gone = await load(browser, rows, 'driver-report');
	await test('a missing part file: its window says it could not be drawn, the others work', async () => {
		assert(/Driver report could not be drawn/.test(await gone.text('driver-report')), JSON.stringify(await gone.text('driver-report')));
		for (const w of WINDOWS.filter((x) => x !== 'driver-report')) {
			assert(/No live timing/.test(await gone.text(w)), w + ': ' + JSON.stringify(await gone.text(w)));
		}
		assert.strictEqual(await gone.page.evaluate(() => typeof window.RWVsWatch), 'function');
	});
	await test('a missing part file raises no script error', async () => { assert.deepStrictEqual(gone.errors, []); });
	await browser.close();
	if (!process.exitCode) { console.log(counts.passed + ' passed'); }
})();
