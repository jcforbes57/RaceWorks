// Browser test: a link to another page opens in a new tab while the lap form holds an unsaved draft (typed lap, ticked
// pit stop, or a lap being edited), and in place when it holds nothing. Needs no server.
// NODE_PATH=<dir with playwright-core> RW_CHROME=<chrome> node tests/browser/lap-draft-link.browser.js
'use strict';
const assert = require('assert');
const path = require('path');
const { chromium } = require('playwright-core');
const { test } = require('./_lib.js');

const FORM = '<form id="lap-entry"><input id="f-lap" name="lap"><input id="f-notes" name="notes"><input type="checkbox" id="f-pit">'
	+ '<input type="checkbox" id="f-full" checked><button type="button" id="f-cancel" hidden>Cancel</button></form>';

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage();
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent('<!doctype html><body>' + FORM + '<div id="host"></div></body>');
	await page.addScriptTag({ path: path.join(__dirname, '../../public/js/window-goto.js') });
	await page.evaluate(() => {
		const a = window.RWGoto.page('/plans/1/edit#f_reserve_l', 'reserve', 'tip');
		a.addEventListener('click', (e) => e.preventDefault());
		document.getElementById('host').appendChild(a);
	});
	const target = async () => {
		await page.click('#host a');
		return page.evaluate(() => document.querySelector('#host a').getAttribute('target'));
	};
	const set = (js) => page.evaluate(js);
	await test('a form that is closed holds no draft', async () => {
		await set(() => { document.getElementById('lap-entry').hidden = true; document.getElementById('f-lap').value = '1:35.5'; });
		assert.strictEqual(await target(), null);
	});
	await test('an open form with nothing typed (full tank ticked by default) opens in place', async () => {
		await set(() => { const f = document.getElementById('lap-entry'); f.hidden = false; document.getElementById('f-lap').value = ''; });
		assert.strictEqual(await target(), null);
	});
	await test('a typed lap time opens in a new tab', async () => {
		await set(() => { document.getElementById('f-lap').value = '1:35.5'; });
		assert.strictEqual(await target(), '_blank');
	});
	await test('a typed note opens in a new tab', async () => {
		await set(() => { document.getElementById('f-lap').value = ''; document.getElementById('f-notes').value = 'flat spot'; });
		assert.strictEqual(await target(), '_blank');
	});
	await test('a ticked pit stop opens in a new tab', async () => {
		await set(() => { document.getElementById('f-notes').value = ''; document.getElementById('f-pit').checked = true; });
		assert.strictEqual(await target(), '_blank');
	});
	await test('a lap being edited (Cancel showing) opens in a new tab', async () => {
		await set(() => { document.getElementById('f-pit').checked = false; document.getElementById('f-cancel').hidden = false; });
		assert.strictEqual(await target(), '_blank');
	});
	await test('after the draft is cleared the link opens in place again', async () => {
		await set(() => { document.getElementById('f-cancel').hidden = true; });
		assert.strictEqual(await target(), null);
	});
	await browser.close();
})();
