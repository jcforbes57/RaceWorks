// Browser test for the Plan numbers window: at a narrow window width no figure's value or label is clipped
// (every cell's scrollWidth is within its clientWidth), and each figure lists the settings that set it as links.
// Needs no server: it draws the real window module over the real stylesheets. Needs playwright-core with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/plan-numbers.browser.js
//   RW_SHOT=<png> writes a screenshot of the 300 px window; RW_ROOT=<dir> tests another checkout.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, sharedScripts } = require('./_lib.js');

const root = process.env.RW_ROOT || path.join(__dirname, '../..');
const css = ['rw.css', 'screen.css'].map((f) => fs.readFileSync(path.join(root, 'public/css', f), 'utf8')).join('\n');
const scripts = ['strategy-util.js', 'strategy-session.js', 'strategy-sheet-view.js', 'strategy-pressures.js', 'strategy-fuel-plan.js', 'strategy-drive.js', 'strategy-engine.js', 'rw-units.js', 'sheet-kit.js', 'sheet-windows.js', 'plan-inputs-core.js', 'window-goto.js', 'windows/sheet-panels.js']
	.map((f) => path.join(root, 'public/js', f)).filter((f) => fs.existsSync(f));
const html = '<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark"><div class="dock-body" id="box" style="width:300px">'
	+ '<details class="plan-details" data-window="plan-numbers" open><summary>Plan numbers</summary><div class="readout" id="plan-summary"></div></details></div></div></body>';
const boot = { units: { fuel: 'L', litresPerUnit: 1, pressure: 'kPa', kpaPerUnit: 1, temp: 'C', distance: 'km', kmPerUnit: 1 }, tires: { positions: ['FL', 'FR', 'RL', 'RR'], sets: [], tires: [] }, drivers: [] };
const plan = { race_length_ms: 8 * 3600000, target_lap_ms: 150000, fuel_per_lap_l: 3.2, tank_capacity_l: 86, reserve_l: 4, track_length_km: 5.5, full_fill_seconds: 40, start_fuel_l: 70, required_stops: 3, mode: 'race', fueling: 'jugs' };

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent(html);
	await sharedScripts(page, root);
	for (const f of scripts) { await page.addScriptTag({ path: f }); }
	await page.evaluate(({ boot, plan }) => {
		const S = window.RWStrategy;
		const handlers = {};
		const hub = { on(name, fn) { handlers[name] = fn; return () => {}; }, publish() {} };
		const el = document.querySelector('[data-window="plan-numbers"]');
		window.RWWindows.get('plan-numbers').render(el, hub);
		handlers.sheet({ kit: window.RWSheetKit.create(boot, S), summary: { plan: S.planSummary(plan), jugFill: 22, jugFillSource: 'plan' }, plan: { fueling: 'jugs' }, boot: { links: { plan: '/plans/p1/edit' } } });
	}, { boot, plan });

	const clipped = (w) => page.evaluate((width) => {
		document.getElementById('box').style.width = width + 'px';
		return Array.from(document.querySelectorAll('#plan-summary > div, #plan-summary .val, #plan-summary .lbl'))
			.filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent.slice(0, 30) + ' ' + c.scrollWidth + '>' + c.clientWidth);
	}, w);
	if (process.env.RW_SHOT) { await clipped(300); await page.locator('#box').screenshot({ path: process.env.RW_SHOT }); }

	for (const w of [300, 220, 480, 900]) {
		await test('no cell is clipped at ' + w + ' px', async () => { assert.deepStrictEqual(await clipped(w), []); });
	}
	await test('every figure has cells', async () => { assert((await page.locator('#plan-summary > div').count()) >= 9); });
	await test('figures list the settings that set them as links to the plan form', async () => {
		await clipped(480);
		const links = await page.$$eval('#plan-summary a', (a) => a.map((x) => x.getAttribute('href')));
		assert(links.length > 0 && links.every((h) => /^\/plans\/p1\/edit#f_[a-z_]+$/.test(h)), JSON.stringify(links));
		assert(links.includes('/plans/p1/edit#f_reserve_l') && links.includes('/plans/p1/edit#f_jug_fill_l'));
	});
	await browser.close();
})();
