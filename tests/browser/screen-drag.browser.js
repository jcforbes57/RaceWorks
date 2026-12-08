// Browser test for dragging windows on the control screen with a REAL mouse (down, moves in steps, up): a tab dropped on
// the top-edge line of its own group, or on a dock edge line, starts a new row or column. Needs no server: the real
// dockview, screen-drag.js and stylesheets run over a layout shaped like the Race engineer preset. Needs playwright-core
// with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/screen-drag.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, counts } = require('./_lib.js');

const root = path.join(__dirname, '../..');
const read = (f) => fs.readFileSync(path.join(root, 'public', f), 'utf8');
const css = ['vendor/dockview/dockview.css', 'css/rw.css', 'css/screen.css'].map(read).join('\n');
const html = '<!doctype html><style>' + css + '</style><body class="screen-page"><div id="dock" class="screen-dock" style="position:fixed;left:20px;top:60px;right:20px;bottom:20px"></div></body>';

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const context = await browser.newContext({ viewport: { width: 1400, height: 800 }, recordVideo: process.env.RW_VIDEO ? { dir: process.env.RW_VIDEO, size: { width: 1400, height: 800 } } : undefined });
	const page = await context.newPage();
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent(html);
	await page.addScriptTag({ content: read('vendor/dockview/dockview-core.min.js') });
	await page.addScriptTag({ content: read('js/screen-layouts.js') });
	await page.addScriptTag({ content: read('js/screen-drag.js') });
	await page.evaluate(() => {
		const DV = window['dockview-core'];
		const api = DV.createDockview(document.getElementById('dock'), {
			theme: DV.themeDark, defaultRenderer: 'always',
			createComponent: (o) => { const el = document.createElement('div'); el.className = 'dock-body'; el.textContent = o.name; return { element: el, init() {}, dispose() {} }; },
		});
		window.api = api;
		const add = (id, ref, dir) => api.addPanel({ id, component: id, title: id[0].toUpperCase() + id.slice(1), position: ref ? { referencePanel: ref, direction: dir } : undefined });
		add('laps'); add('boxes', 'laps', 'above'); add('timeline', 'boxes', 'below'); add('clock', 'timeline', 'within');
		add('field', 'laps', 'right'); add('flags', 'field', 'below');
		api.getPanel('boxes').group.api.setSize({ height: 150 });
		api.getPanel('timeline').group.api.setSize({ height: 70 });
		window.drag = window.RWScreenDrag.attach({ getApi: () => api, dockEl: document.getElementById('dock'), log: (m) => console.error(m),
			// What screen.js does for a split a drop made: the window gets its natural size.
			onSplit: (g, dir, ref) => { const size = window.RWScreenLayouts.landing(g.panels.map((p) => p.id), dir, { width: document.getElementById('dock').clientWidth, height: document.getElementById('dock').clientHeight }); if (size && size.height) { window.drag.settle(g, ref, size); } else if (size) { g.api.setSize(size); } } });
	});
	const layout = () => page.evaluate(() => api.groups.map((g) => { const r = g.element.getBoundingClientRect(); return { tabs: g.panels.map((p) => p.id).join('/'), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }));
	const tab = (title) => page.locator('.dv-tab', { hasText: title }).first();
	// A real drag: press on the tab, leave in small steps, stop at (x, y), let the zones settle.
	async function dragTo(title, x, y, release) {
		const b = await tab(title).boundingBox();
		await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
		await page.mouse.down();
		await page.mouse.move(b.x + b.width / 2 + 10, b.y + b.height / 2 + 10, { steps: 5 });
		await page.mouse.move(x, y, { steps: 25 });
		await page.mouse.move(x + 1, y);   // Chromium reports the last position of a drag on the next move
		await page.waitForTimeout(250);
		if (release !== false) { await page.mouse.up(); await page.waitForTimeout(500); }
	}
	const group = (gs, id) => gs.find((g) => g.tabs.split('/').includes(id));

	await test('a tab dragged onto the top-edge line of its own group makes a full-width row above it', async () => {
		const before = await layout();
		const tl = group(before, 'timeline');
		assert.strictEqual(tl.tabs, 'timeline/clock');
		await dragTo('Clock', tl.x + tl.w / 2, tl.y + 1, false);
		assert.strictEqual(await page.locator('.row-zone.over').count(), 1, 'the line under the pointer is highlighted');
		assert.match(await page.locator('.row-zone.over span').textContent(), /New row above Timeline/);
		await page.mouse.up();
		await page.waitForTimeout(500);
		const after = await layout();
		const clock = group(after, 'clock'), tl2 = group(after, 'timeline');
		assert.strictEqual(clock.tabs, 'clock', 'the clock has a group of its own');
		assert.strictEqual(tl2.tabs, 'timeline');
		assert.strictEqual(clock.w, tl2.w, 'full width, like the Timeline row');
		assert(clock.y < tl2.y && clock.y >= group(after, 'boxes').y + group(after, 'boxes').h - 2, 'between the Summary row and the Timeline row');
		assert.strictEqual(await page.locator('.row-zone').count(), 0, 'the zones are gone after the drop');
	});
	await test('the Timeline dropped above the Lap list is as tall as a Timeline, and the Lap list keeps the rest', async () => {
		const before = await layout();
		const lap = group(before, 'laps');
		await dragTo('Timeline', lap.x + lap.w / 2, lap.y + 1, false);
		assert.match(await page.locator('.row-zone.over span').textContent(), /New split above Laps/);
		await page.mouse.up();
		await page.waitForTimeout(600);
		const after = await layout();
		const tl = group(after, 'timeline'), lap2 = group(after, 'laps');
		assert.strictEqual(tl.tabs, 'timeline');
		assert(tl.h <= 90 + 10, 'the Timeline is its natural height, not half the Lap list: ' + tl.h);
		assert(lap2.h >= lap.h - tl.h - 12, 'the Lap list keeps the rest: ' + lap2.h + ' of ' + lap.h);
	});
	await test('a line on the top edge of a half-width group says split, not row', async () => {
		const lap = group(await layout(), 'laps');
		await dragTo('Clock', lap.x + lap.w / 2, lap.y + 1, false);
		assert.match(await page.locator('.row-zone.over span').textContent(), /New split above Laps/);
		await page.mouse.up();
		await page.waitForTimeout(400);
	});
	await test('the dock bottom edge makes a new full-width row at the bottom, the left edge a full-height column', async () => {
		const dock = await page.locator('#dock').boundingBox();
		await dragTo('Flags', dock.x + dock.width / 2, dock.y + dock.height - 4, false);
		assert.match(await page.locator('.row-zone.over span').textContent(), /New row at the bottom/);
		await page.mouse.up();
		await page.waitForTimeout(500);
		let gs = await layout();
		const fl = group(gs, 'flags');
		assert(Math.abs(fl.w - dock.width) <= 4, 'full width: ' + fl.w + ' of ' + dock.width);
		assert(fl.y + fl.h >= dock.y + dock.height - 3, 'at the bottom');
		await dragTo('Field', dock.x + 4, dock.y + dock.height / 2, false);
		assert.match(await page.locator('.row-zone.over span').textContent(), /New column at the left/);
		await page.mouse.up();
		await page.waitForTimeout(500);
		gs = await layout();
		const f = group(gs, 'field');
		assert(f.x <= dock.x + 3 && f.h > dock.height / 2, 'the Field is a column at the left: ' + JSON.stringify(f));
	});
	await test('a tab dropped on another group\'s tab bar still joins it (the zones leave the tab bars alone)', async () => {
		const gs = await layout();
		const lap = group(gs, 'laps');
		await dragTo('Clock', lap.x + lap.w / 2, lap.y + 14);
		assert.strictEqual(group(await layout(), 'clock').tabs.split('/').length, 2, 'clock joined a group with another window');
	});
	await context.close();
	await browser.close();
	console.log(counts.passed + ' passed');
})();
