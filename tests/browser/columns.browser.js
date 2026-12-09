// Browser test for the lap table's column controls: the group chips (tap, partial, long press), the header menu and the
// markers where columns are hidden. Needs no server: the real sheet-layout.js and rw-menu.js run over a fixture lap
// table. Needs playwright-core with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/columns.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, sharedScripts } = require('./_lib.js');

const root = path.join(__dirname, '../..');
const css = ['rw.css'].map((f) => fs.readFileSync(path.join(root, 'public/css', f), 'utf8')).join('\n');
const L = require(path.join(root, 'public/js/sheet-layout.js'));
const keys = L.COLUMNS.map((c) => c[0]);
const html = '<!doctype html><style>' + css + '</style><body><script id="strategy-boot" type="application/json">{}</script>'
	+ '<div id="chips"></div><table class="sheet" id="sheet"><thead><tr id="sheet-head">'
	+ L.COLUMNS.map((c) => '<th data-col="' + c[0] + '">' + c[1] + '</th>').join('') + '</tr></thead><tbody id="sheet-body"><tr>'
	+ L.COLUMNS.map((c) => '<td data-col="' + c[0] + '">x</td>').join('') + '</tr></tbody></table></body>';

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage({ viewport: { width: 1400, height: 700 } });
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent(html);
	await sharedScripts(page, root);
	await page.addScriptTag({ path: path.join(root, 'public/js/rw-menu.js') });
	await page.addScriptTag({ path: path.join(root, 'public/js/sheet-windows.js') });
	await page.addScriptTag({ path: path.join(root, 'public/js/sheet-layout.js') });
	await page.evaluate((cols) => {
		window.saved = [];
		RWLayout.setColumns(cols);
		RWLayout.useColumns(null, (list) => window.saved.push(list));
		document.getElementById('chips').appendChild(RWLayout.columnChips());
	}, L.COLUMNS.map((c) => [c[0], c[1]]));
	const shown = (key) => page.evaluate((k) => getComputedStyle(document.querySelector('th[data-col="' + k + '"]')).display !== 'none', key);
	const chip = (name) => page.locator('.col-chip[data-group="' + name.toLowerCase() + '"]');
	const last = () => page.evaluate(() => window.saved[window.saved.length - 1]);

	await test('one chip per group but the always-shown one, all filled to begin with', async () => {
		assert.strictEqual(await page.locator('.col-chip').count(), 6);
		assert.strictEqual(await page.locator('.col-chip.col-all').count(), 6);
	});
	await test('a tap hides a whole group, the chip empties, a second tap shows it again', async () => {
		await chip('Fuel').click();
		assert.strictEqual(await shown('fuelLeft'), false);
		assert.strictEqual(await shown('usedDash'), false);
		assert.strictEqual(await shown('deltaBest'), true);
		assert.strictEqual(await shown('lap'), true);
		assert((await chip('Fuel').textContent()).startsWith('○'), 'empty marker');
		assert.strictEqual(await chip('Fuel').getAttribute('aria-pressed'), 'false');
		assert.deepStrictEqual(await last(), ['added', 'fuelLeft', 'usedEst', 'usedDash', 'lapsToRes', 'timeToRes']);
		await chip('Fuel').click();
		assert.strictEqual(await shown('fuelLeft'), true);
		assert.deepStrictEqual(await last(), []);
	});
	await test('a group with one column hidden is half-filled and tapping shows it all', async () => {
		await page.locator('th[data-col="usedEst"]').click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Hide Used est' }).click();
		assert.strictEqual(await shown('usedEst'), false);
		assert((await chip('Fuel').textContent()).startsWith('◐'), 'half marker');
		assert.strictEqual(await chip('Fuel').getAttribute('aria-pressed'), 'mixed');
		await chip('Fuel').click();
		assert.strictEqual(await shown('usedEst'), true);
		assert((await chip('Fuel').textContent()).startsWith('●'));
	});
	await test('a right click on a chip, and a long press, list the group as checks that stay open', async () => {
		await chip('Refuel').click({ button: 'right' });
		assert.strictEqual(await page.getByRole('menuitemcheckbox').count(), 3);
		await page.getByRole('menuitemcheckbox', { name: 'Secs to full' }).click();
		assert.strictEqual(await shown('secsToFull'), false);
		assert.strictEqual(await page.getByRole('menuitemcheckbox', { name: 'Secs to full' }).getAttribute('aria-checked'), 'false');
		assert.strictEqual(await page.getByRole('menuitemcheckbox').count(), 3, 'the menu stayed open');
		await page.keyboard.press('Escape');
		assert.strictEqual(await page.locator('.ctx-menu').count(), 0);
		await chip('Refuel').click();
		assert.strictEqual(await shown('secsToFull'), true);
		const b = await chip('Pace').boundingBox();
		await page.mouse.move(b.x + 5, b.y + 5);
		await page.mouse.down();
		await page.waitForTimeout(650);
		await page.mouse.up();
		assert.strictEqual(await page.getByRole('menuitemcheckbox').count(), 2, 'a long press opens the group list');
		assert.strictEqual(await shown('deltaBest'), true, 'and does not toggle the group');
		await page.keyboard.press('Escape');
	});
	await test('the header menu: hide this column, show only its group, show all, every column as a check; it fits and scrolls in a short window', async () => {
		await page.setViewportSize({ width: 1400, height: 320 });
		await page.locator('th[data-col="tires"]').click({ button: 'right' });
		const m = await page.locator('.ctx-menu').boundingBox();
		assert(m.y >= 0 && m.y + m.height <= 320, 'the menu is inside the window: ' + JSON.stringify(m));
		assert(await page.locator('.ctx-menu').evaluate((e) => e.scrollHeight > e.clientHeight), 'it scrolls');
		assert.strictEqual(await page.getByRole('menuitem').count(), 3);
		await page.keyboard.press('End');
		const inside = await page.evaluate(() => { const f = document.activeElement.getBoundingClientRect(), b = document.querySelector('.ctx-menu').getBoundingClientRect(); return f.top >= b.top - 1 && f.bottom <= b.bottom + 1; });
		assert(inside, 'End scrolls the last row into view');
		await page.keyboard.press('Home');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');   // "Show only Stint"
		assert.strictEqual(await shown('tires'), true);
		assert.strictEqual(await shown('fuelLeft'), false);
		assert.strictEqual(await shown('driver'), true);
		await page.locator('th[data-col="driver"]').click({ button: 'right' });
		assert.strictEqual(await page.getByRole('menuitem', { name: /^Hide/ }).count(), 0, 'an always-shown column has no Hide');
		await page.getByRole('menuitem', { name: 'Show all columns' }).click();
		assert.strictEqual(await shown('fuelLeft'), true);
		await page.setViewportSize({ width: 1400, height: 700 });
	});
	await test('a marker sits where columns are hidden and a click shows exactly those', async () => {
		await chip('Pace').click();
		assert.strictEqual(await page.locator('.col-gap').count(), 2, 'deltaBest, and avgGreen further along');
		const gap = page.locator('th[data-col="lapTime"] .col-gap');
		assert.strictEqual(await gap.count(), 1);
		assert.match(await gap.getAttribute('title'), /Δ best/);
		await gap.click({ force: true });
		assert.strictEqual(await shown('deltaBest'), true);
		assert.strictEqual(await shown('avgGreen'), false, 'the other run stays hidden');
		assert.strictEqual(await page.locator('.col-gap').count(), 1);
		await page.locator('.col-gap').click({ force: true });
		assert.strictEqual(await page.locator('.col-gap').count(), 0);
	});
	await test('a tab bar with no room shows one Columns chip that opens the full list', async () => {
		await page.evaluate(() => document.querySelector('.col-chips').setCompact(true));
		assert.strictEqual(await page.locator('.col-chip').count(), 1);
		assert.match(await page.locator('.col-chip').textContent(), /Columns/);
		await page.locator('.col-chip').click();
		assert.strictEqual(await page.getByRole('menuitem', { name: 'Show all columns' }).count(), 1);
		await page.getByRole('menuitemcheckbox', { name: 'Tires' }).click();
		assert.strictEqual(await shown('tires'), false);
		assert.match(await page.locator('.col-chip').getAttribute('title'), /1 hidden/);
		await page.getByRole('menuitem', { name: 'Show all columns' }).click();
		assert.strictEqual(await shown('tires'), true);
		await page.evaluate(() => document.querySelector('.col-chips').setCompact(false));
		assert.strictEqual(await page.locator('.col-chip').count(), 6);
	});
	await test('in a pop-out window the chips, the hiding rules, the header menu and the markers all work', async () => {
		const [popup] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => { window.pop = window.open('about:blank', 'pop', 'width=900,height=500'); })]);
		await popup.waitForLoadState();
		popup.on('pageerror', (e) => { console.error('popup error: ' + e.message); process.exitCode = 1; });
		// What dockview does: copy the page's styles in, move the window's element over, tell the registry.
		await page.evaluate(() => {
			const d = window.pop.document;
			document.querySelectorAll('style:not(#layout-css)').forEach((st) => d.head.appendChild(st.cloneNode(true)));
			d.body.appendChild(document.getElementById('chips'));
			d.body.appendChild(document.getElementById('sheet'));
			RWWindows.addDocument(d);
		});
		const pshown = (k) => popup.evaluate((key) => getComputedStyle(document.querySelector('th[data-col="' + key + '"]')).display !== 'none', k);
		await popup.locator('.col-chip[data-group="fuel"]').click();
		assert.strictEqual(await pshown('fuelLeft'), false, 'the chip hides the group in the pop-out');
		await popup.locator('th[data-col="tires"]').click({ button: 'right' });
		assert.strictEqual(await popup.getByRole('menuitem', { name: 'Hide Tires' }).count(), 1, 'the header menu opens in the pop-out');
		assert.strictEqual(await page.locator('.ctx-menu').count(), 0, 'and not in the main window');
		await popup.getByRole('menuitem', { name: 'Hide Tires' }).click();
		assert.strictEqual(await pshown('tires'), false);
		assert(await popup.locator('.col-gap').count() >= 1, 'markers show in the pop-out');
		await popup.locator('.col-gap[title*="Tires"]').click({ force: true });
		assert.strictEqual(await pshown('tires'), true, 'a marker click shows the hidden column in the pop-out');
		await popup.locator('.col-chip[data-group="fuel"]').click();
		assert.strictEqual(await pshown('fuelLeft'), true);
		await popup.close();
	});
	await browser.close();
	console.log(require('./_lib.js').counts.passed + ' passed');
})();
