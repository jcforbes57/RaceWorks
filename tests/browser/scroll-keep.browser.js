// Browser test for public/js/scroll-keep.js: a window that redraws keeps its scrollers where the person left them, however
// it redraws: refilling the scroller, replacing it, redrawing the window's own box, or filling it in a later task. No
// server: the real script over a fixture shaped like the dock. Needs playwright-core with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/scroll-keep.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, counts } = require('./_lib.js');

const js = fs.readFileSync(path.join(__dirname, '../../public/js/scroll-keep.js'), 'utf8');
const html = '<!doctype html><body>'
	+ '<div data-dock="a" style="width:300px;height:200px;overflow:auto"><div data-window="a"><div class="table-scroll" style="width:250px;height:120px;overflow:auto"><table id="ta"></table></div>'
	+ '<div class="table-scroll" style="width:250px;height:60px;overflow:auto"><table id="tb"></table></div></div></div>'
	+ '<div data-dock="b" style="width:300px;height:200px;overflow:auto"><div data-window="b" id="wb"></div></div></body>';
const FILL = `window.fill = (host, rows) => { host.textContent = ''; for (let i = 0; i < rows; i++) { const tr = document.createElement('tr'); for (let c = 0; c < 8; c++) { const td = document.createElement('td'); td.style.minWidth = '90px'; td.textContent = 'r' + i + 'c' + c; tr.appendChild(td); } host.appendChild(tr); } };`;

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	const setup = async () => {
		await page.setContent(html);
		await page.addScriptTag({ content: js });
		await page.addScriptTag({ content: FILL });
		await page.evaluate(() => { fill(document.getElementById('ta'), 60); fill(document.getElementById('tb'), 60); });
	};
	const scrollTo = async (sel, x, y) => {
		await page.evaluate(([s, a, b]) => { const e = document.querySelector(s); e.scrollLeft = a; e.scrollTop = b; }, [sel, x, y]);
		// The scroll event goes out with the next frame.
		await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
	};
	const at = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return [e.scrollLeft, e.scrollTop]; }, sel);

	await setup();
	await test('a scroller refilled in place stays where it was, both ways', async () => {
		await scrollTo('[data-window=a] .table-scroll', 120, 300);
		for (let i = 0; i < 3; i++) { await page.evaluate(() => fill(document.getElementById('ta'), 60)); await page.waitForTimeout(30); }
		assert.deepStrictEqual(await at('[data-window=a] .table-scroll'), [120, 300]);
	});
	await test('a scroller replaced by a new one of its kind stays where it was', async () => {
		await page.evaluate(() => {
			const old = document.querySelector('[data-window=a] .table-scroll');
			const n = old.cloneNode(false); n.innerHTML = '<table id="ta"></table>'; old.replaceWith(n); fill(document.getElementById('ta'), 60);
		});
		await page.waitForTimeout(30);
		assert.deepStrictEqual(await at('[data-window=a] .table-scroll'), [120, 300]);
	});
	await test('two scrollers of one kind each keep their own place', async () => {
		await scrollTo('[data-window=a] .table-scroll:nth-of-type(2)', 0, 150);
		await page.evaluate(() => { fill(document.getElementById('ta'), 60); fill(document.getElementById('tb'), 60); });
		await page.waitForTimeout(30);
		assert.deepStrictEqual(await at('[data-window=a] .table-scroll:nth-of-type(1)'), [120, 300]);
		assert.deepStrictEqual(await at('[data-window=a] .table-scroll:nth-of-type(2)'), [0, 150]);
	});
	await test('a window whose own box scrolls keeps it when its markup is rebuilt', async () => {
		await page.evaluate(() => fill(document.getElementById('wb'), 80));
		await scrollTo('[data-dock=b]', 0, 400);
		await page.evaluate(() => fill(document.getElementById('wb'), 80));
		await page.waitForTimeout(30);
		assert.deepStrictEqual(await at('[data-dock=b]'), [0, 400]);
	});
	await test('a refill that arrives in a later task still finds it kept', async () => {
		await scrollTo('[data-window=a] .table-scroll', 0, 250);
		await page.evaluate(() => { document.getElementById('ta').textContent = ''; });
		await page.waitForTimeout(100);
		await page.evaluate(() => fill(document.getElementById('ta'), 60));
		await page.waitForTimeout(30);
		assert.deepStrictEqual(await at('[data-window=a] .table-scroll:nth-of-type(1)'), [0, 250]);
	});
	await test('scrolling back to the top is a choice too: a redraw leaves it there', async () => {
		await scrollTo('[data-window=a] .table-scroll', 0, 0);
		await page.evaluate(() => fill(document.getElementById('ta'), 60));
		await page.waitForTimeout(30);
		assert.deepStrictEqual(await at('[data-window=a] .table-scroll:nth-of-type(1)'), [0, 0]);
	});
	await test('a redraw that leaves less than the old offset ends at the new bottom, not past it', async () => {
		await scrollTo('[data-window=a] .table-scroll', 0, 400);
		await page.evaluate(() => fill(document.getElementById('ta'), 12));
		await page.waitForTimeout(30);
		const [, y] = await at('[data-window=a] .table-scroll:nth-of-type(1)');
		assert(y > 0 && y <= 12 * 20, 'y=' + y);
	});

	await test('a button that had the focus and was replaced by a redraw hands it to the one in its place', async () => {
		await page.evaluate(() => {
			const w = document.querySelector('[data-window=b]');
			w.innerHTML = '<button class="chip">one</button><button class="chip">two</button>';
			w.querySelectorAll('button')[1].focus();
		});
		await page.evaluate(() => { document.querySelector('[data-window=b]').innerHTML = '<button class="chip">one</button><button class="chip">two</button>'; });
		await page.waitForTimeout(30);
		assert.strictEqual(await page.evaluate(() => document.activeElement.textContent), 'two');
	});
	await test('a control taken out of the page and put back keeps the focus', async () => {
		await page.evaluate(() => {
			const w = document.querySelector('[data-window=b]');
			w.innerHTML = '<button class="chip">one</button>';
			w.querySelector('button').focus();
		});
		await page.evaluate(() => { const w = document.querySelector('[data-window=b]'); const b = w.querySelector('button'); b.remove(); w.appendChild(b); });
		await page.waitForTimeout(30);
		assert.strictEqual(await page.evaluate(() => document.activeElement.textContent), 'one');
	});
	await test('the same control taken out and put back again and again (a card redrawn every second) keeps the focus each time', async () => {
		await page.evaluate(() => {
			const w = document.querySelector('[data-window=b]');
			w.innerHTML = '<button class="chip">one</button>';
			w.querySelector('button').focus();
		});
		for (let i = 0; i < 3; i++) {
			await page.evaluate(() => { const w = document.querySelector('[data-window=b]'); const b = w.querySelector('button'); b.remove(); w.appendChild(b); });
			await page.waitForTimeout(60);
			assert.strictEqual(await page.evaluate(() => document.activeElement.textContent), 'one', 'round ' + i);
		}
	});
	await test('a control that was clicked away from is not pulled back, and one still in the page is left alone', async () => {
		await page.evaluate(() => { document.activeElement.blur(); });
		await page.waitForTimeout(30);
		await page.evaluate(() => { document.querySelector('[data-window=b]').innerHTML = '<button class="chip">one</button><button class="chip">two</button>'; });
		await page.waitForTimeout(30);
		assert.strictEqual(await page.evaluate(() => document.activeElement.tagName), 'BODY');
		await page.evaluate(() => { const w = document.querySelector('[data-window=b]'); w.querySelectorAll('button')[0].focus(); w.appendChild(document.createElement('p')); });
		await page.waitForTimeout(30);
		assert.strictEqual(await page.evaluate(() => document.activeElement.textContent), 'one');
	});

	// A box a window rebuilds while a person is in one of its fields (RWScrollKeep.hold).
	const BOX = `window.build = (vals) => { const w = document.querySelector('[data-window=b]'); RWScrollKeep.hold(w); w.textContent = ''; ['a', 'b', 'c'].forEach((k) => { const i = document.createElement('input'); i.dataset.path = k; i.value = vals[k]; w.appendChild(i); }); };`;
	const val = (k) => page.evaluate((p) => document.querySelector('[data-path=' + p + ']').value, k);
	const focusedPath = () => page.evaluate(() => document.activeElement.dataset ? document.activeElement.dataset.path : document.activeElement.tagName);
	await test('a redraw while a field has the focus shows what changed elsewhere and keeps the focused field, caret and typing', async () => {
		await page.addScriptTag({ content: BOX });
		await page.evaluate(() => build({ a: '1', b: '2', c: '3' }));
		await page.click('[data-path=a]');
		await page.keyboard.type('xyz');
		await page.keyboard.press('ArrowLeft');
		await page.evaluate(() => build({ a: '1', b: 'FROM-COLLEAGUE', c: '3' }));
		await page.waitForTimeout(30);
		assert.strictEqual(await val('b'), 'FROM-COLLEAGUE');
		assert.strictEqual(await val('a'), '1xyz');
		assert.strictEqual(await focusedPath(), 'a');
		assert.strictEqual(await page.evaluate(() => document.querySelector('[data-path=a]').selectionStart), 3);
	});
	await test('once typing is committed (the field is left) a redraw shows the saved value again', async () => {
		await page.click('[data-path=c]');
		await page.keyboard.type('!');
		await page.click('[data-path=b]');   // leaving c commits it
		await page.evaluate(() => build({ a: '1', b: 'x', c: 'SERVER' }));
		await page.waitForTimeout(30);
		assert.strictEqual(await val('c'), 'SERVER');
		assert.strictEqual(await focusedPath(), 'b');
	});

	await browser.close();
	console.log(counts.passed + ' scroll keep browser tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
