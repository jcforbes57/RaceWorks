// Browser test for the fuel commands: the card's pair of buttons and the ⋯ menu's both ask first, then press the
// same command (same kind and url); a card pair is drawn only when the menu has the commands.
// Needs no server. Needs playwright-core with a Chromium:
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/fuel-cmd.browser.js
'use strict';
const assert = require('assert');
const path = require('path');
const { chromium } = require('playwright-core');
const { test } = require('./_lib.js');

const menu = '<div class="menu-pop"><button type="button" class="mi fuel-cmd" id="fuel-refuel" data-kind="refuel" data-card-label="Refuelled now" data-url="/s/p1/fuel-command" title="refuel tip">Refuelled now</button>'
	+ '<button type="button" class="mi fuel-cmd" id="fuel-undo" data-kind="undo" data-card-label="Undo refuel" data-url="/s/p1/fuel-command" title="undo tip">Undo refuel</button></div><div id="card"></div>';

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage();
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent('<!doctype html><body>' + menu + '</body>');
	await page.addScriptTag({ path: path.join(__dirname, '../../public/js/fuel-cmd.js') });
	await page.evaluate(() => {
		window.pressed = []; window.asked = []; window.answer = false;
		window.RWFuelCmd.bind(document, { confirm: (t) => { window.asked.push(t); return window.answer; }, press: (k, u) => window.pressed.push([k, u]) });
		document.getElementById('card').appendChild(window.RWFuelCmd.pair(document));
	});
	const state = () => page.evaluate(() => ({ pressed: window.pressed.slice(), asked: window.asked.length }));
	const reset = () => page.evaluate(() => { window.pressed = []; window.asked = []; });
	await test('the card has the pair, named Refuelled now and Undo refuel', async () => {
		assert.deepStrictEqual(await page.$$eval('#card .fuel-cmd', (b) => b.map((x) => x.textContent)), ['Refuelled now', 'Undo refuel']);
	});
	for (const where of ['#card', '.menu-pop']) {
		for (const [kind, label] of [['refuel', 'Refuelled now'], ['undo', 'Undo refuel']]) {
			await test(where + ' ' + label + ': nothing is pressed until the question is answered yes', async () => {
				await reset();
				await page.evaluate(() => { window.answer = false; });
				await page.locator(where + ' .fuel-cmd[data-kind=' + kind + ']').click();
				assert.deepStrictEqual(await state(), { pressed: [], asked: 1 });
				await page.evaluate(() => { window.answer = true; });
				await page.locator(where + ' .fuel-cmd[data-kind=' + kind + ']').click();
				assert.deepStrictEqual((await state()).pressed, [[kind, '/s/p1/fuel-command']]);
			});
		}
	}
	await test('undo asks about undoing, refuel about refuelling', async () => {
		const [a, b] = await page.evaluate(() => [window.RWFuelCmd.SURE.undo, window.RWFuelCmd.SURE.refuel]);
		assert.ok(/^Undo/.test(a) && /refuelled now/.test(b));
	});
	await test('no commands in the menu, no pair on the card', async () => {
		await page.evaluate(() => { document.querySelector('.menu-pop').remove(); });
		assert.strictEqual(await page.evaluate(() => window.RWFuelCmd.pair(document)), null);
	});
	await browser.close();
})();
