// Browser test for public/js/keep-view.js: a window body rebuilt every second (the competitor windows on each
// rw:field event) leaves a picker in use alone, and keeps its sideways scroll. Needs no server. Needs
// playwright-core with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/keep-view.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test } = require('./_lib.js');

const css = ['rw.css', 'screen.css'].map((f) => fs.readFileSync(path.join(__dirname, '../../public/css', f), 'utf8')).join('\n');
const js = fs.readFileSync(path.join(__dirname, '../../public/js/keep-view.js'), 'utf8');
const html = '<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark">'
	+ '<div class="dock-body" id="dock" style="width:500px;height:300px;overflow:auto"><div id="body"></div></div></div></body>';

// What a competitor window does on every event: clear the body, build a picker and a wide table.
const setup = () => {
	window.draws = 0;
	window.redraws = 0;
	window.rebuild = function () {
		const body = document.getElementById('body');
		body.textContent = '';
		const sel = document.createElement('select');
		['a', 'b', 'c'].forEach((v) => { const o = document.createElement('option'); o.value = v; o.textContent = '#' + v; sel.appendChild(o); });
		sel.value = window.picked || 'a';
		sel.addEventListener('change', () => { window.picked = sel.value; });
		body.appendChild(sel);
		const wrap = document.createElement('div');
		wrap.className = 'table-scroll';
		wrap.style.cssText = 'width:300px;overflow:auto';
		wrap.innerHTML = '<table><tr>' + Array.from({ length: 30 }, (_, i) => '<td style="min-width:80px">c' + i + '</td>').join('') + '</tr></table>';
		body.appendChild(wrap);
		window.draws++;
	};
	window.tick = (force) => window.RWKeepView.run(document.getElementById('body'), window.rebuild, () => { window.redraws++; window.tick(); }, force);
	window.tick();
};

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent(html);
	await page.addScriptTag({ content: js });
	await page.evaluate(setup);
	const state = () => page.evaluate(() => ({ same: window.__sel === document.querySelector('select'), value: document.querySelector('select').value, focused: document.activeElement === document.querySelector('select'), x: document.querySelector('.table-scroll').scrollLeft, draws: window.draws, redraws: window.redraws }));
	const mark = () => page.evaluate(() => { window.__sel = document.querySelector('select'); });

	await test('a table scrolled sideways keeps its place through a rebuild', async () => {
		await page.evaluate(() => { document.querySelector('.table-scroll').scrollLeft = 400; });
		await page.evaluate(() => window.tick());
		assert.strictEqual((await state()).x, 400);
	});
	await test('a picker in use is left alone: same element, value, focus, scroll, and no rebuild', async () => {
		await page.selectOption('select', 'c');
		await page.focus('select');
		await mark();
		const before = (await state()).draws;
		const drew = await page.evaluate(() => window.tick());
		const s = await state();
		assert.strictEqual(drew, false);
		assert.deepStrictEqual([s.same, s.value, s.focused, s.x, s.draws], [true, 'c', true, 400, before]);
	});
	await test('the rebuild waits for the picker to lose focus, then happens once', async () => {
		await page.evaluate(() => window.tick());
		await page.evaluate(() => document.querySelector('select').blur());
		await page.waitForFunction(() => window.redraws === 1);
		const s = await state();
		assert.deepStrictEqual([s.same, s.value, s.x], [false, 'c', 400], 'drawn fresh with the chosen value, scroll kept');
	});
	await test('a change the person just made draws even while the picker has focus', async () => {
		await page.focus('select');
		const before = (await state()).draws;
		assert.strictEqual(await page.evaluate(() => window.tick(true)), true);
		assert.strictEqual((await state()).draws, before + 1);
	});
	// The Field table's changed-figure tint: it keeps fading when the next render changes nothing, and starts over when the figure changes again.
	await page.setContent('<!doctype html><style>' + css + '</style><table class="ft-table"><tbody id="r"><tr><td id="a">1.0</td><td id="b">2.0</td></tr></tbody></table>');
	await page.addScriptTag({ content: js });
	await page.evaluate(() => {
		const r = document.getElementById('r');
		window.RWKeepView.fadeOut(r, 'ft-chg');
		window.mark = (...ids) => window.RWKeepView.flash(r, ids.map((i) => document.getElementById(i)), 'ft-chg');
		window.anim = (id) => { const a = document.getElementById(id).getAnimations(); return a.length ? a[0].currentTime : null; };
	});
	await test('a changed figure starts its fade and a render with no change leaves it running', async () => {
		await page.evaluate(() => window.mark('a'));
		await page.waitForTimeout(700);
		await page.evaluate(() => window.mark());
		assert.strictEqual(await page.evaluate(() => document.getElementById('a').classList.contains('ft-chg')), true, 'still fading 0.7 s in');
		const t = await page.evaluate(() => window.anim('a'));
		assert(t > 300, 'the fade has run on, not restarted: ' + t);
	});
	await test('a figure that changes again restarts the fade from the beginning', async () => {
		await page.evaluate(() => window.mark('a'));
		const t = await page.evaluate(() => window.anim('a'));
		assert(t < 100, 'restarted: ' + t);
	});
	await test('the class is taken off when the fade has finished', async () => {
		await page.waitForFunction(() => !document.getElementById('a').classList.contains('ft-chg'), null, { timeout: 3000 });
	});
	await browser.close();
	if (process.exitCode) { return; }
	console.log(require('./_lib.js').counts.passed + ' passed');
})();
