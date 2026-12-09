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
	+ '<div class="dock-body" id="dock" style="width:500px;height:300px;overflow:auto"><section class="competitor-window"><div class="cw-body" id="body"></div></section></div></div></body>';

// What a competitor window does on every event: the picker lives in the top bar (built once, its options brought
// up to date), and the view under it is cleared and rebuilt with a wide table.
const setup = () => {
	window.draws = 0;
	window.cars = ['a', 'b', 'c'];
	window.picked = 'a';
	window.redraw = function () {
		const K = window.RWKeepView, host = document.getElementById('body'), p = K.parts(host);
		p.top.hidden = true;
		K.run(host, () => {
			const bar = K.slot(p.top, 'rival', () => {
				const b = document.createElement('div');
				b.className = 'cw-bar';
				const sel = document.createElement('select');
				sel.addEventListener('change', () => { window.picked = sel.value; window.redraw(); });
				b.appendChild(sel);
				return b;
			});
			K.options(bar.querySelector('select'), window.cars.map((v) => ({ value: v, label: '#' + v })), window.picked);
			p.view.textContent = '';
			const wrap = document.createElement('div');
			wrap.className = 'table-scroll';
			wrap.style.cssText = 'width:300px;overflow:auto';
			wrap.innerHTML = '<table><tr>' + Array.from({ length: 30 }, (_, i) => '<td style="min-width:80px">c' + i + '</td>').join('') + '</tr></table>';
			p.view.appendChild(wrap);
			const tall = document.createElement('div');
			tall.style.height = '900px';
			p.view.appendChild(tall);
			window.draws++;
		});
	};
	window.redraw();
};

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent(html);
	await page.addScriptTag({ content: js });
	await page.evaluate(setup);
	const state = () => page.evaluate(() => {
		const sel = document.querySelector('select');
		return { same: window.__sel === sel, value: sel.value, options: Array.from(sel.options).map((o) => o.value).join(','), focused: document.activeElement === sel, x: document.querySelector('.table-scroll').scrollLeft, draws: window.draws };
	});
	const mark = () => page.evaluate(() => { window.__sel = document.querySelector('select'); });

	await test('a table scrolled sideways keeps its place through a rebuild', async () => {
		await page.evaluate(() => { document.querySelector('.table-scroll').scrollLeft = 400; });
		await page.evaluate(() => window.redraw());
		assert.strictEqual((await state()).x, 400);
	});
	await test('the window scrolled down stays where it is through a rebuild (no re-anchoring)', async () => {
		await page.evaluate(() => { document.getElementById('dock').scrollTop = 80; });
		for (let i = 0; i < 3; i++) { await page.evaluate(() => window.redraw()); await page.waitForTimeout(60); }
		assert.strictEqual(await page.evaluate(() => document.getElementById('dock').scrollTop), 80);
	});
	await test('a select that has focus, with nothing changed, does not stop the window drawing', async () => {
		await page.focus('select');
		await mark();
		const before = (await state()).draws;
		for (let i = 0; i < 3; i++) { await page.evaluate(() => window.redraw()); }
		const s = await state();
		assert.strictEqual(s.draws, before + 3);
		assert.deepStrictEqual([s.same, s.focused, s.x], [true, true, 400]);
	});
	await test('a picked value survives a redraw: same element, value, focus', async () => {
		await page.selectOption('select', 'c');
		await mark();
		await page.evaluate(() => window.redraw());
		const s = await state();
		assert.deepStrictEqual([s.same, s.value, s.focused], [true, 'c', true]);
	});
	await test('the option list follows the field: a car that joins appears, one that leaves goes, the pick and focus stay', async () => {
		await mark();
		await page.evaluate(() => { window.cars = ['a', 'b', 'c', 'd']; window.redraw(); });
		let s = await state();
		assert.deepStrictEqual([s.options, s.value, s.same, s.focused], ['a,b,c,d', 'c', true, true]);
		await page.evaluate(() => { window.cars = ['a', 'c', 'd']; window.redraw(); });
		s = await state();
		assert.deepStrictEqual([s.options, s.value, s.same], ['a,c,d', 'c', true]);
	});
	await test('a bar with nothing in it is hidden', async () => {
		const hidden = await page.evaluate(() => { const h = document.createElement('div'); document.body.appendChild(h); const p = window.RWKeepView.parts(h); return p.top.hidden && getComputedStyle(p.top).display === 'none'; });
		assert.strictEqual(hidden, true);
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
