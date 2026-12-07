// Browser test for the control screen's frame: the lap list is ONE scroller (both axes, header row sticky) with a
// trackpad's sideways wheel moving it, and the Summary cards' headlines staying inside their cards at any window
// width (and wrapping to a second row when narrow). Needs no server: it lays the real
// stylesheets over a fixture shaped like a docked window. Needs playwright-core with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/screen-scroll.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, counts } = require('./_lib.js');

const css = ['rw.css', 'screen.css'].map((f) => fs.readFileSync(path.join(__dirname, '../../public/css', f), 'utf8')).join('\n');
const row = (n) => '<tr><td>' + n + '</td>' + Array.from({ length: 24 }, (_, i) => '<td style="min-width:90px">c' + i + '</td>').join('') + '</tr>';
const html = '<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark">'
	+ '<div class="dock-body" data-dock="laps" style="width:600px;height:320px"><div class="sheet-wrap" data-window="laps"><table class="sheet">'
	+ '<thead><tr><th>Lap</th>' + Array.from({ length: 24 }, (_, i) => '<th>h' + i + '</th>').join('') + '</tr></thead><tbody>'
	+ Array.from({ length: 80 }, (_, i) => row(i + 1)).join('') + '</tbody></table></div><p class="hint">Legend. '.repeat(1) + 'x</p></div></div></body>';

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent(html);
	const wrap = () => page.evaluate(() => { const w = document.querySelector('.sheet-wrap'); return { x: w.scrollLeft, y: w.scrollTop, ch: w.clientHeight, sh: w.scrollHeight, cw: w.clientWidth, sw: w.scrollWidth, body: document.querySelector('.dock-body').scrollLeft }; });
	const over = async (dx, dy) => {
		const b = await page.locator('.sheet-wrap').boundingBox();
		await page.mouse.move(b.x + 200, b.y + 120);
		await page.mouse.wheel(dx, dy);
		await page.waitForTimeout(250);
	};
	const reset = () => page.evaluate(() => { const w = document.querySelector('.sheet-wrap'); w.scrollLeft = 0; w.scrollTop = 0; });

	await test('the lap list is one scroller: wider and taller than its box, the window itself not scrolling sideways', async () => {
		const m = await wrap();
		assert(m.sw > m.cw && m.sh > m.ch, JSON.stringify(m));
		assert(m.ch <= 320, 'the table is as tall as the window, not its whole length: ' + m.ch);
	});
	await test('a sideways wheel moves the table', async () => {
		await reset(); await over(200, 0);
		const m = await wrap();
		assert(m.x > 0 && m.body === 0, JSON.stringify(m));
	});
	await test('a trackpad swipe with a little vertical noise still moves it sideways', async () => {
		await reset(); await over(120, 6);
		assert((await wrap()).x > 0);
	});
	await test('a vertical wheel still scrolls it', async () => {
		await reset(); await over(0, 200);
		assert((await wrap()).y > 0);
	});
	await test('the header row stays at the top of the table while it scrolls', async () => {
		await reset(); await over(0, 300);
		const d = await page.evaluate(() => document.querySelector('.sheet-wrap thead th').getBoundingClientRect().top - document.querySelector('.sheet-wrap').getBoundingClientRect().top);
		assert(d >= -1 && d <= 3, 'header offset ' + d);
	});

	// The Summary cards at stress text (the longest headlines each card shows), in docks of several widths.
	const cards = '<div class="dock-body" id="cards" style="height:600px">'
		+ '<div class="readout panels" id="readout">'
		+ '<div class="pn race"><div class="lbl">Race</div><div class="big">15:49:27<small>to go</small></div><div class="subs">lap 41 / ~181</div></div>'
		+ '<div class="pn stops"><div class="lbl">Stops</div><div class="big">PIT IN 11<small>laps</small></div><div class="subs">window laps 43-52</div></div>'
		+ '<div class="pn fuel"><div class="lbl">Fuel</div><div class="big"><span class="band">-138.7 L</span><span class="band res">-11.8 laps</span></div><div class="subs">jugs end 19.1</div></div>'
		+ '<div class="pn drv"><div class="lbl">Driver</div><div class="big">12:06:42<small>/ 3:00</small></div><div class="subs">Cody</div></div>'
		+ '<div class="pn pace"><div class="lbl">Pace</div><div class="big">12:31.403</div><div class="subs">avg green</div></div>'
		+ '<div class="pn gaps"><div class="lbl">Gaps</div><div class="big">P21<small>of 32</small></div><div class="subs">ahead #25</div></div>'
		+ '</div></div>';
	await page.setContent('<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark">' + cards + '</div></body>');
	const overflows = (w) => page.evaluate((width) => {
		document.getElementById('cards').style.width = width + 'px';
		const bad = [];
		document.querySelectorAll('#readout > .pn').forEach((pn) => {
			const pr = pn.getBoundingClientRect();
			pn.querySelectorAll('*').forEach((e) => { const r = e.getBoundingClientRect(); if (r.width && r.right > pr.right - 3) { bad.push(pn.className + ' > ' + (e.className || e.tagName) + ' +' + Math.round(r.right - pr.right)); } });
		});
		return bad;
	}, w);
	for (const w of [1400, 1000, 700, 420, 300]) {
		await test('card headlines stay inside their cards in a ' + w + ' px window', async () => {
			assert.deepStrictEqual(await overflows(w), []);
		});
	}
	await test('cards wrap to a second row in a narrow window instead of squeezing', async () => {
		await overflows(420);
		const tops = await page.evaluate(() => [...document.querySelectorAll('#readout > .pn')].map((e) => Math.round(e.getBoundingClientRect().top)));
		assert(new Set(tops).size > 1, tops.join(','));
		await overflows(1400);
		const wide = await page.evaluate(() => new Set([...document.querySelectorAll('#readout > .pn')].map((e) => Math.round(e.getBoundingClientRect().top))).size);
		assert.strictEqual(wide, 1, 'six cards fit in one row at 1400 px');
	});
	await browser.close();
	console.log(counts.passed + ' passed');
})();
