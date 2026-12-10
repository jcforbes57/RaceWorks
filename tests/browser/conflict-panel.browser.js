// Browser test for the conflict panel (public/js/conflict-ui.js over conflict-core.js): a save that clashed shows who
// changed what in its window; "Use mine" posts again with the base moved to theirs; "Keep theirs" hands back their
// record; the panel survives the window redrawing itself; a page without that window gets it floating; a save button
// (save-button.js) shows the clash as its error and "Use mine" runs through the button to Saved. Needs no
// server: the real stylesheet and scripts over a fixture window. Needs playwright-core with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/conflict-panel.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, counts } = require('./_lib.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '../../public', p), 'utf8');
const page0 = '<!doctype html><style>' + read('css/rw.css') + '</style><body>'
	+ '<details open data-window="fuel-plan" id="fp"><summary>Fuel plan</summary><div id="fields">Start fuel 50</div></details>'
	+ '<div id="btnrow"></div>'
	+ '<script>' + read('js/rw-time.js') + '</script><script>' + read('js/conflict-core.js') + '</script><script>' + read('js/conflict-ui.js') + '</script><script>' + read('js/save-button.js') + '</script>'
	+ `<script>
	window.posts = [];
	window.answers = [];
	window.clash = { record: { type: 'plan', id: 'p1', label: 'Race 1' }, rev: 7, by: { name: 'Cody' }, at_ms: 1000, now_ms: 9000, kind: 'edit',
		fields: [{ path: 'start_fuel_l', label: 'Start fuel', base: null, mine: 60, theirs: 50 }], current: { start_fuel_l: 50 } };
	window.post = function (url, body) {
		window.posts.push(body);
		if (window.posts.length === 1) { var e = new Error('conflict'); e.status = 409; e.data = { conflicts: [window.clash] }; return Promise.reject(e); }
		return Promise.resolve({ ok: true });
	};
	window.saveNow = function () {
		return RWConflictUI.save(post, 'fuel-plan', '/strategy/p1/fuel-plan', { start_fuel_l: 60, base: { start_fuel_l: null } }, {
			format: function (p, v) { return v + ' L'; },
			done: function () { answers.push('done'); }, held: function () { answers.push('held'); }, theirs: function (c) { answers.push('theirs ' + c.current.start_fuel_l); }
		});
	};
	window.wireButton = function () {
		var b = document.createElement('button');
		b.id = 'sv';
		b.textContent = 'Save fuel plan';
		document.getElementById('btnrow').appendChild(RWSave.row(document, b));
		var h = RWSave.wire(b, {
			key: 'fp-test',
			save: function () {
				return RWConflictUI.saving(post, 'fuel-plan', '/strategy/p1/fuel-plan', { start_fuel_l: 60, base: { start_fuel_l: null } }, {
					retry: function (send) { h.run(send); }
				});
			},
			done: function () { answers.push('done'); },
			error: function (err) { return RWConflict.heldText(err) || 'Could not save.'; }
		});
	};
	</script></body>`;

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME });
	const page = await browser.newPage();
	const fresh = async () => { await page.setContent(page0); };

	await test('a clash shows in its window: who, when, theirs and mine', async () => {
		await fresh();
		await page.evaluate(() => saveNow());
		const panel = page.locator('#fp .rw-conflict');
		assert.strictEqual(await panel.count(), 1);
		assert.strictEqual(await panel.locator('.rw-conflict-who').textContent(), 'Race 1: Cody changed this 8 s ago.');
		assert.strictEqual(await panel.locator('.rw-conflict-theirs').textContent(), '50 L');
		assert.strictEqual(await panel.locator('.rw-conflict-mine').textContent(), '60 L');
		assert.deepStrictEqual(await page.evaluate(() => answers), ['held']);
	});

	await test('"Use mine" posts again over theirs and closes the panel', async () => {
		await page.click('#fp .rw-conflict button:has-text("Use mine")');
		await page.waitForFunction(() => answers.indexOf('done') >= 0);
		const again = await page.evaluate(() => posts[1]);
		assert.deepStrictEqual(again, { start_fuel_l: 60, base: { start_fuel_l: 50 } });
		assert.strictEqual(await page.locator('#fp .rw-conflict').count(), 0);
	});

	await test('"Keep theirs" hands back their record and posts nothing more', async () => {
		await fresh();
		await page.evaluate(() => saveNow());
		await page.click('#fp .rw-conflict button:has-text("Keep theirs")');
		assert.deepStrictEqual(await page.evaluate(() => [answers, posts.length]), [['held', 'theirs 50'], 1]);
		assert.strictEqual(await page.locator('.rw-conflict').count(), 0);
	});

	await test('the panel stays when the window redraws itself, until answered', async () => {
		await fresh();
		await page.evaluate(() => saveNow());
		await page.evaluate(() => { var fp = document.getElementById('fp'); fp.textContent = ''; fp.appendChild(document.createElement('summary')); });
		await page.waitForFunction(() => document.querySelector('#fp .rw-conflict') !== null);
		assert.strictEqual(await page.locator('#fp .rw-conflict').count(), 1);
	});

	await test('with no such window on the page the panel floats over it', async () => {
		await fresh();
		await page.evaluate(() => RWConflictUI.show('no-such-window', clash, {}));
		const box = page.locator('body > .rw-conflict.rw-conflict-float');
		assert.strictEqual(await box.count(), 1);
		assert.strictEqual(await box.evaluate((el) => getComputedStyle(el).position), 'fixed');
	});

	await test('a save button shows the clash as its error; "Use mine" goes through the button to Saved', async () => {
		await fresh();
		await page.evaluate(() => wireButton());
		await page.click('#sv');
		await page.waitForSelector('#fp .rw-conflict');
		const look = () => page.evaluate(() => ({ state: document.getElementById('sv').getAttribute('data-state'), status: document.querySelector('#btnrow .rw-save-status').textContent }));
		assert.deepStrictEqual(await look(), { state: 'error', status: 'Not saved: Cody changed it first. Choose above.' });
		await page.click('#fp .rw-conflict button:has-text("Use mine")');
		await page.waitForFunction(() => answers.indexOf('done') >= 0);
		assert.deepStrictEqual(await look(), { state: 'saved', status: '' });
		assert.deepStrictEqual(await page.evaluate(() => posts[1].base), { start_fuel_l: 50 });
		assert.strictEqual(await page.locator('.rw-conflict').count(), 0);
	});

	await browser.close();
	console.log(counts.passed + ' conflict panel browser tests passed' + (process.exitCode ? ' (some failed, see above)' : ''));
})();
