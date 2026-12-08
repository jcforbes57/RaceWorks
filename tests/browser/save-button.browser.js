// Browser test for public/js/save-button.js: a save is disabled until its form changes, says "Saving…" and then
// "Saved", shows a refusal beside it and can be pressed again, keeps "Saved" on the button a redraw builds, and sits at
// the right of its row after the status and the secondary actions. A plain form post says "Saved" on the page it
// comes back to, unless that page flashes an error. Needs no server:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/save-button.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, counts } = require('./_lib.js');

const pub = (f) => fs.readFileSync(path.join(__dirname, '../../public', f), 'utf8');

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
	const errors = [];
	page.on('pageerror', (e) => { errors.push(e.message); });
	// A data: page has no sessionStorage; this one is served from a route.
	await page.route('http://rw.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><style>' + pub('css/rw.css') + '</style><body><div id="host" style="width:600px"></div></body>' }));
	await page.goto('http://rw.test/');
	await page.addScriptTag({ content: pub('js/save-button.js') });
	// A form drawn as the sheet draws one: a field, then the row with a secondary action and the save.
	const draw = (key) => page.evaluate((k) => {
		const host = document.getElementById('host');
		host.textContent = '';
		const field = document.createElement('input');
		field.id = 'field';
		host.appendChild(field);
		const cancel = document.createElement('button');
		cancel.className = 'btn';
		cancel.textContent = 'Cancel';
		const save = document.createElement('button');
		save.className = 'btn rw-save';
		save.id = 'save';
		save.textContent = 'Save rates';
		host.appendChild(RWSave.row(document, save, [cancel]));
		window.outcome = null;
		RWSave.wire(save, {
			key: k, watch: host,
			save: () => new Promise((ok, no) => { window.outcome = { ok, no }; }),
			error: (e) => 'Refused: ' + e
		});
	}, key);
	const look = () => page.evaluate(() => {
		const b = document.getElementById('save');
		const s = document.querySelector('.rw-save-status');
		return { text: b.textContent, disabled: b.disabled, state: b.getAttribute('data-state'), status: s.textContent, error: s.classList.contains('rw-save-error') };
	});

	await test('disabled until the form changes; a change enables it', async () => {
		await draw('a');
		assert.deepStrictEqual(await look(), { text: 'Save rates', disabled: true, state: 'clean', status: '', error: false });
		await page.fill('#field', '3.1');
		assert.deepStrictEqual(await look(), { text: 'Save rates', disabled: false, state: 'dirty', status: '', error: false });
	});
	await test('saving: disabled with "Saving…"; then "Saved" on the button; then clean again', async () => {
		await page.click('#save');
		assert.deepStrictEqual(await look(), { text: 'Save rates', disabled: true, state: 'saving', status: 'Saving…', error: false });
		await page.evaluate(() => window.outcome.ok());
		await page.waitForTimeout(50);
		assert.deepStrictEqual(await look(), { text: 'Saved', disabled: true, state: 'saved', status: '', error: false });
		await page.waitForTimeout(2100);
		assert.deepStrictEqual(await look(), { text: 'Save rates', disabled: true, state: 'clean', status: '', error: false });
	});
	await test('a refusal shows beside it and the save can be pressed again', async () => {
		await page.fill('#field', '3.2');
		await page.click('#save');
		await page.evaluate(() => window.outcome.no('numbers'));
		await page.waitForTimeout(50);
		assert.deepStrictEqual(await look(), { text: 'Save rates', disabled: false, state: 'error', status: 'Refused: numbers', error: true });
		await page.click('#save');
		assert.strictEqual((await look()).state, 'saving');
		await page.evaluate(() => window.outcome.ok());
	});
	await test('a redraw right after a save keeps "Saved" on the new button', async () => {
		await draw('b');
		await page.fill('#field', '1');
		await page.click('#save');
		await page.evaluate(() => window.outcome.ok());
		await page.waitForTimeout(50);
		await draw('b');
		assert.deepStrictEqual(await look(), { text: 'Saved', disabled: true, state: 'saved', status: '', error: false });
		await draw('other');
		assert.strictEqual((await look()).state, 'clean', 'another form\'s save');
	});
	await test('the save sits at the right of its row, after the status and the secondary action', async () => {
		await draw('c');
		await page.evaluate(() => { RWSave.wire(document.getElementById('save'), {}); });
		const at = await page.evaluate(() => {
			const r = (e) => e.getBoundingClientRect();
			const row = document.querySelector('.rw-save-row');
			return { rowRight: Math.round(r(row).right), saveRight: Math.round(r(document.getElementById('save')).right), cancelRight: Math.round(r(row.querySelector('.btn:not(.rw-save)')).right), saveLeft: Math.round(r(document.getElementById('save')).left) };
		});
		assert.strictEqual(at.saveRight, at.rowRight, JSON.stringify(at));
		assert.ok(at.cancelRight <= at.saveLeft, JSON.stringify(at));
	});
	await test('a plain form post says "Saved" on the page it comes back to, not when that page flashes an error', async () => {
		const form = (flash) => page.evaluate((f) => {
			document.getElementById('host').innerHTML = (f ? '<div class="flash flash-error">No</div>' : '')
				+ '<form action="#" onsubmit="return false"><input id="field"><div class="form-actions rw-save-row"><span class="rw-save-status"></span><button type="submit" class="btn rw-save" id="save" data-save-key="rates">Save rates</button></div></form>';
			RWSave.wireForms(document);
		}, flash);
		await form(false);
		await page.fill('#field', '2');
		await page.click('#save');
		await page.waitForTimeout(50);
		assert.strictEqual((await look()).status, 'Saving…');
		await form(false);
		assert.strictEqual((await look()).state, 'saved', 'after the post');
		await form(false);
		assert.strictEqual((await look()).state, 'clean', 'only once');
		await page.fill('#field', '3');
		await page.click('#save');
		await form(true);
		assert.strictEqual((await look()).state, 'clean', 'the post came back refused');
	});
	await test('no script error', async () => { assert.deepStrictEqual(errors, []); });
	await browser.close();
	if (!process.exitCode) { console.log(counts.passed + ' passed'); }
})();
