// Browser test: a goto with a car makes the target window compare with that car alone (window-goto.js -> window-vs.js
// -> the "vs-pick" the screen saves), while a goto without a car, or for the Lap list, picks nothing.
// Needs no server. NODE_PATH=<dir with playwright-core> RW_CHROME=<chrome> node tests/browser/goto-car.browser.js
'use strict';
const assert = require('assert');
const path = require('path');
const { chromium } = require('playwright-core');
const { test } = require('./_lib.js');
const js = (f) => path.join(__dirname, '../../public/js', f);

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage();
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent('<!doctype html><body><div id="x"></div></body>');
	for (const f of ['screen-focus.js', 'window-vs.js', 'window-goto.js']) { await page.addScriptTag({ path: js(f) }); }
	await page.evaluate(() => {
		const handlers = {};
		window.sent = [];
		window.hub = {
			on: (t, f) => { handlers[t] = f; },
			publish: (t, p) => { if (t === 'vs-pick') { window.sent.push(p); } else if (handlers[t]) { handlers[t](p); } },
			get: () => null
		};
		window.RWGoto.attach(window.hub);
	});
	const picks = () => page.evaluate(() => window.sent.map((p) => [p.id, p.set]));
	await test('a link for a car sets that window to the car alone', async () => {
		await page.evaluate(() => window.RWGoto.go({ window: 'battle', car: '44' }));
		assert.deepStrictEqual(await picks(), [['battle', 'car:44']]);
	});
	await test('a keyboard-activated card link does the same', async () => {
		await page.evaluate(() => {
			window.sent = [];
			const el = document.createElement('span');
			document.body.appendChild(el);
			window.RWGoto.cardLink(el, { window: 'battle', car: '7' }, 'tip');
			el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		});
		assert.deepStrictEqual(await picks(), [['battle', 'car:7']]);
	});
	await test('a goto without a car picks nothing', async () => {
		await page.evaluate(() => { window.sent = []; window.RWGoto.go({ window: 'battle' }); window.RWGoto.go({ window: 'field' }); });
		assert.deepStrictEqual(await picks(), []);
	});
	await browser.close();
})();
