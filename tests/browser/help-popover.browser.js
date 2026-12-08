// Browser test for the "?" help: a window's explanation opens in a popover under its header, over the content (nothing
// moves), closes on Esc, a click outside or the "?" again, follows the tab that is showing, lists a window's several
// blocks under subheadings, and the ? key opens the one for the window under the pointer. Run sheet pages get the same
// "?" at each section heading. Needs no server: the real stylesheets and rw-help.js over a fixture shaped like the dock.
// Needs playwright-core with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/help-popover.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, counts } = require('./_lib.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '../../public', p), 'utf8');
const css = read('css/rw.css') + '\n' + read('css/screen.css');
const js = read('js/rw-help.js');
const src = (id, lead, items) => '<div class="rw-help-src" hidden data-help="' + id + '"><div class="rw-help-body"><p class="hint">' + lead + '</p><ul>'
	+ items.map((i) => '<li>' + i + '</li>').join('') + '</ul></div></div>';
const long = Array.from({ length: 40 }, (_, i) => 'Bullet number ' + i + ' of a long explanation.');

const dock = '<!doctype html><style>' + css + '</style><body class="screen-page"><div id="screen-dock" class="dockview-theme-dark">'
	+ '<div id="g" style="position:absolute;left:40px;top:60px;width:1200px;height:700px">'
	+ '<div class="dv-tabs-and-actions-container" style="height:32px;display:flex;justify-content:flex-end"><button class="dv-tab" id="tab2" type="button">Map</button><div class="dock-actions"><button class="dock-act dock-act-help" id="hb" type="button">?</button><button class="dock-act" type="button">▁</button></div></div>'
	+ '<div class="dock-body" data-dock="strategy"><div data-window="strategy"><p id="content">Strategy content</p>'
	+ src('driver-choice-help', 'Who should drive.', ['One']) + src('tire-wear-help', 'Lap time against tire age.', ['Two']) + '</div></div>'
	+ '<div class="dock-body" data-dock="map"><div data-window="map"><p>Map content</p>' + src('track-map-key', 'Every car on the outline.', long) + '</div></div>'
	+ '<div class="dock-body" data-dock="plain"><div data-window="plain"><p>No help here</p></div></div>'
	+ '</div></div></body>';

const sheet = '<!doctype html><style>' + css + '</style><body><section data-window="stats"><h2>Stats</h2><p id="after">Rows</p>'
	+ src('stats-help', 'Each driver\'s totals.', ['Drive time: race laps added up.']) + '</section>'
	+ '<details id="det" class="plan-details" data-window="strategy2"><summary>Strategy</summary><p>Body</p>' + src('one-help', 'One.', ['a']) + '</details></body>';

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	const pop = () => page.locator('.rw-help-pop');
	const box = (sel) => page.locator(sel).first().boundingBox();

	await page.setContent(dock);
	await page.addScriptTag({ content: js });
	// What screen.js does when a group's active tab changes.
	const show = (id) => page.evaluate((w) => {
		document.querySelectorAll('.dock-body').forEach((b) => { b.hidden = b.getAttribute('data-dock') !== w; });
		const hb = document.getElementById('hb');
		RWHelp.attach(hb, w);
		hb.hidden = !RWHelp.has(w, document);
		RWHelp.refresh(hb);
	}, id);
	await show('strategy');

	await test('the "?" opens a popover under the header bar, at most 420 wide, with the window\'s blocks under subheadings', async () => {
		await page.click('#hb');
		assert.strictEqual(await pop().count(), 1);
		const b = await pop().boundingBox();
		const bar = await box('.dv-tabs-and-actions-container');
		assert(b.y >= bar.y + bar.height, 'under the bar: ' + JSON.stringify({ b, bar }));
		assert(b.width <= 420 && b.x + b.width <= 1600, JSON.stringify(b));
		assert.deepStrictEqual(await page.$$eval('.rw-help-pop-title', (n) => n.map((x) => x.textContent)), ['Driver choice', 'Tire wear']);
		assert.strictEqual(await page.getAttribute('#hb', 'aria-expanded'), 'true');
	});
	await test('opening it moves nothing on the page', async () => {
		await page.keyboard.press('Escape');
		const before = await box('#content');
		await page.click('#hb');
		assert.deepStrictEqual(await box('#content'), before);
	});
	await test('Esc closes it', async () => {
		if (!(await pop().count())) { await page.click('#hb'); }
		assert.strictEqual(await pop().count(), 1);
		await page.keyboard.press('Escape');
		assert.strictEqual(await pop().count(), 0);
		assert.strictEqual(await page.getAttribute('#hb', 'aria-expanded'), 'false');
	});
	await test('a click outside closes it, a click inside does not', async () => {
		await page.click('#hb');
		await pop().locator('p').first().click();
		assert.strictEqual(await pop().count(), 1);
		await page.mouse.click(700, 500);
		assert.strictEqual(await pop().count(), 0);
	});
	await test('the "?" again closes it', async () => {
		await page.click('#hb');
		assert.strictEqual(await pop().count(), 1);
		await page.click('#hb');
		assert.strictEqual(await pop().count(), 0);
	});
	await test('switching to another tab swaps the help; one block has no subheading and tall help scrolls inside the screen', async () => {
		await page.click('#hb');
		await show('map');
		assert.strictEqual(await pop().count(), 1);
		const text = await pop().textContent();
		assert(text.includes('Every car on the outline.') && !text.includes('Who should drive'));
		assert.strictEqual(await page.locator('.rw-help-pop-title').count(), 0);
		const m = await page.evaluate(() => { const p = document.querySelector('.rw-help-pop'); return { sh: p.scrollHeight, ch: p.clientHeight, vh: innerHeight, bottom: p.getBoundingClientRect().bottom }; });
		assert(m.sh > m.ch && m.bottom <= m.vh, JSON.stringify(m));
	});
	await test('pressing a tab of the same bar leaves the popover open for the tab switch to swap', async () => {
		await page.keyboard.press('Escape');
		await page.click('#hb');
		await page.click('#tab2');
		assert.strictEqual(await pop().count(), 1);
		await page.keyboard.press('Escape');
	});
	await test('a tab with no help hides the button and closes the popover', async () => {
		await show('plain');
		assert.strictEqual(await pop().count(), 0);
		assert.strictEqual(await page.locator('#hb').isHidden(), true);
	});
	await test('the ? key opens the help of the window under the pointer, and closes it', async () => {
		await show('strategy');
		await page.hover('#content');
		await page.keyboard.press('?');
		assert.strictEqual(await pop().count(), 1);
		assert((await pop().textContent()).includes('Who should drive'));
		await page.keyboard.press('?');
		assert.strictEqual(await pop().count(), 0);
	});

	await page.setContent(sheet);
	await page.addScriptTag({ content: js });
	await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
	await page.waitForSelector('h2 .rw-help-btn');
	await test('a run sheet section gets its "?" at the heading, opening the same popover under it, nothing moving', async () => {
		const before = await box('#after');
		await page.click('h2 .rw-help-btn');
		const b = await pop().boundingBox();
		const h = await box('h2 .rw-help-btn');
		assert(b.y >= h.y + h.height && Math.abs(b.x - h.x) < 2, JSON.stringify({ b, h }));
		assert.deepStrictEqual(await box('#after'), before);
		assert((await pop().textContent()).includes('Drive time'));
		await page.keyboard.press('Escape');
	});
	await test('a "?" in a collapsible heading opens the help without folding the section', async () => {
		await page.click('summary .rw-help-btn');
		assert.strictEqual(await pop().count(), 1);
		assert.strictEqual(await page.evaluate(() => document.getElementById('det').open), false);
	});

	await browser.close();
	console.log(counts.passed + ' help popover browser tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
