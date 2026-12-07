// Browser test for editing lists (public/js/lists.js): swipe, long-press
// select and bulk actions, Undo, tap to open, reorder, on a touch phone and
// with a mouse. Same set-up as nav.browser.js (an EMPTY scratch database):
//
//   RW_URL=... RW_KEY=... NODE_PATH=... RW_CHROME=... [RW_SHOTS=dir] node tests/browser/lists.browser.js
//
// Never point it at a real site: it creates a team and posts forms.
'use strict';
const assert = require('assert');
const { chromium } = require('playwright-core');
const { test, counts, len, submitAndWait, firstRun } = require('./_lib.js');

const BASE = (process.env.RW_URL || '').replace(/\/$/, '');
const KEY = process.env.RW_KEY || '';
const SHOTS = process.env.RW_SHOTS || '';
if (!BASE || !KEY) { console.error('Set RW_URL and RW_KEY'); process.exit(2); }

// A finger: CDP touch events, which Chrome also turns into pointer events.
function finger(page, cdp) {
	const point = (x, y) => [{ x: x, y: y, id: 1 }];
	return {
		async drag(x, y, dx, dy, ms, steps) {
			steps = steps || 8;
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(x, y) });
			for (let i = 1; i <= steps; i++) {
				await page.waitForTimeout(ms / steps);
				await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(x + dx * i / steps, y + dy * i / steps) });
			}
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		},
		async hold(x, y, ms) {
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(x, y) });
			await page.waitForTimeout(ms);
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		},
	};
}
async function centre(locator) {
	const b = await locator.boundingBox();
	return { x: b.x + b.width / 2, y: b.y + b.height / 2, width: b.width };
}
// A marker that only survives if the page was updated in place, not reloaded.
const mark = (page) => page.evaluate(() => { window.__noReload = true; });
const marked = (page) => page.evaluate(() => window.__noReload === true);

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const phone = await browser.newContext({ viewport: { width: 390, height: 760 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
	const page = await phone.newPage();
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	const cdp = await phone.newCDPSession(page);
	const touch = finger(page, cdp);

	await firstRun(page, BASE, KEY);
	await page.goto(BASE + '/job-lists/new');
	await page.fill('[name=title]', 'Brake service – 979');
	await submitAndWait(page, () => page.click('.resource-form [type=submit]'));
	const listUrl = page.url();
	await page.fill('#q-title', Array.from({ length: 8 }, (_, i) => 'Job ' + (i + 1)).join('\n'));
	await submitAndWait(page, () => page.click('.quick-add [type=submit]'));
	// Enough rows for the page to scroll on a phone.
	await page.fill('#q-title', Array.from({ length: 12 }, (_, i) => 'Filler ' + String.fromCharCode(97 + i)).join('\n'));
	await submitAndWait(page, () => page.click('.quick-add [type=submit]'));
	// A heading with two sub-jobs, one of them already done.
	await page.fill('#q-title', 'Heading H');
	await submitAndWait(page, () => page.click('.quick-add [type=submit]'));
	await submitAndWait(page, () => page.click('.job-list > [data-row]:has-text("Heading H") .job-edit'));
	await page.fill('#sub-title', 'Sub C\nSub D');
	await submitAndWait(page, () => page.locator('#sub-title').locator('xpath=ancestor::form').locator('[type=submit]').click());
	await submitAndWait(page, () => page.click('.subjobs [data-row]:has-text("Sub C") .tick'));
	const row = (n) => page.locator('.job-list > [data-row]').filter({ hasText: 'Job ' + n }).first();
	const isDone = async (n) => (await row(n).locator('.tick.on').count()) === 1;

	await test('a full swipe right ticks a job, in place, with no history entry', async () => {
		await page.goto(listUrl);
		await mark(page);
		const before = await len(page);
		const c = await centre(row(1));
		await submitAndWait(page, () => touch.drag(c.x - 120, c.y, 280, 0, 160));
		assert.strictEqual(await isDone(1), true, 'Job 1 is done');
		assert.strictEqual(await marked(page), true, 'no reload');
		assert.strictEqual(await len(page), before, 'no history entry');
		assert.match(await page.textContent('.flash'), /1 job marked done/, 'the flash says what the swipe did');
		await submitAndWait(page, () => page.click('.flash .flash-undo'));
		assert.strictEqual(await isDone(1), false, 'and its Undo takes it back');
		// Done again, for the tests below.
		const c2 = await centre(row(1));
		await submitAndWait(page, () => touch.drag(c2.x - 120, c2.y, 280, 0, 160));
		assert.strictEqual(await isDone(1), true);
	});

	await test('a short fast flick only shows the actions; it never ticks', async () => {
		await page.goto(listUrl);
		const c = await centre(row(3));
		// 30% of the row in about 36 ms: three quick moves, as a real flick.
		await touch.drag(c.x - 60, c.y, c.width * 0.3, 0, 36, 3);
		await page.waitForSelector('.row-sheet');
		await page.waitForTimeout(300);
		assert.strictEqual(await isDone(3), false);
		assert.strictEqual(await page.locator('.flash').count(), 0, 'nothing was sent');
		await page.click('.row-sheet button:text("Cancel")');
	});

	await test('Undo after a heading\'s Done reopens only what that Done changed', async () => {
		await page.goto(listUrl);
		const heading = page.locator('.job-list > [data-row]:has-text("Heading H")');
		const sub = (t) => heading.locator('.job-subs > [data-row]').filter({ hasText: t });
		assert.strictEqual(await sub('Sub C').locator('.tick.on').count(), 1, 'Sub C was done before');
		await page.click('.list-tools button:text("Select")');
		await page.getByRole('checkbox', { name: 'Select Heading H' }).check();
		await submitAndWait(page, () => page.click('.bulk-bar button:text("Done")'));
		assert.strictEqual(await sub('Sub D').locator('.tick.on').count(), 1, 'Done ticked Sub D');
		await submitAndWait(page, () => page.click('.flash .flash-undo'));
		assert.strictEqual(await sub('Sub D').locator('.tick.on').count(), 0, 'Undo reopened Sub D');
		assert.strictEqual(await sub('Sub C').locator('.tick.on').count(), 1, 'Sub C stays done');
		assert.strictEqual(await heading.locator(':scope > .job .tick.on').count(), 0, 'the heading is open again');
	});

	await test('select mode: a checkbox per row, named for it, usable from the keyboard', async () => {
		await page.goto(listUrl);
		await page.click('.list-tools button:text("Select")');
		const boxes = await page.$$eval('.job-list .row-check', (bs) => bs.map((b) => b.getAttribute('aria-label')));
		assert.ok(boxes.includes('Select Job 4') && boxes.includes('Select Sub D'), boxes.join(', '));
		assert.strictEqual(await page.locator('.job-list [aria-selected]').count(), 0, 'no aria-selected on plain rows');
		assert.strictEqual(await page.evaluate(() => document.activeElement.className), 'row-check', 'the first checkbox has the focus');
		const live = await page.$('.bulk-bar .bulk-count');
		await page.keyboard.press('Space');
		assert.match(await page.textContent('.bulk-bar .bulk-count'), /^1 selected$/);
		assert.ok(await live.evaluate((el) => document.body.contains(el)), 'the live count is the same element, updated');
		await page.keyboard.press('Space');
		assert.match(await page.textContent('.bulk-bar .bulk-count'), /^0 selected$/);
		await page.keyboard.press('Escape');
		assert.strictEqual(await page.locator('.row-check').count(), 0, 'Escape leaves select mode');
	});

	await test('a failed bulk action\'s banner sits above the select bar', async () => {
		await page.goto(listUrl);
		await page.route('**/jobs/bulk', (r) => r.abort());
		await page.click('.list-tools button:text("Select")');
		await page.getByRole('checkbox', { name: 'Select Job 4' }).check();
		await page.click('.bulk-bar button:text("Done")');
		await page.waitForSelector('.flash-float');
		const b = (await page.$eval('.flash-float', (el) => el.getBoundingClientRect().bottom));
		const t = (await page.$eval('.bulk-bar', (el) => el.getBoundingClientRect().top));
		assert.ok(b <= t, 'banner bottom ' + b + ' above bar top ' + t);
		await page.unroute('**/jobs/bulk');
		await page.keyboard.press('Escape');
	});

	await test('a vertical drag scrolls and changes nothing', async () => {
		await page.goto(listUrl);
		const c = await centre(row(3));
		const ticks = await page.locator('.job-list .tick.on').count();
		await touch.drag(c.x, c.y, 8, -200, 200);
		await page.waitForTimeout(300);
		assert.strictEqual(await page.locator('.job-list .tick.on').count(), ticks);
		assert.strictEqual(await page.locator('.row-sheet, .bulk-bar').count(), 0);
	});

	await test('a part swipe left offers Delete (it asks first); Cancel closes it', async () => {
		await page.goto(listUrl);
		const c = await centre(row(2));
		await touch.drag(c.x + 60, c.y, -140, 0, 400);
		await page.waitForSelector('.row-sheet');
		const labels = await page.$$eval('.row-sheet button', (bs) => bs.map((b) => b.textContent + (b.dataset.kind ? ':' + b.dataset.kind : '')));
		assert.deepStrictEqual(labels, ['Delete:danger', 'Cancel']);
		if (SHOTS) { await page.screenshot({ path: SHOTS + '/lists-swipe-sheet-phone.png' }); }
		await page.click('.row-sheet button:text("Cancel")');
		assert.strictEqual(await page.locator('.row-sheet').count(), 0);
		assert.ok(await row(2).evaluate((r) => r.contains(document.activeElement)), 'Cancel returns the focus to the row');
		await touch.drag(c.x + 60, c.y, -300, 0, 120);
		await page.waitForSelector('.row-sheet');
		assert.strictEqual(await row(2).count(), 1, 'even a full swipe left only offers Delete');
		page.once('dialog', (d) => d.accept());
		await submitAndWait(page, () => page.click('.row-sheet button:text("Delete")'));
		assert.strictEqual(await row(2).count(), 0, 'Job 2 deleted');
	});

	await test('hold a row to select; tap more; a bulk action, then Undo', async () => {
		await page.goto(listUrl);
		await mark(page);
		const before = await len(page);
		const c3 = await centre(row(3));
		await touch.hold(c3.x, c3.y, 650);
		await page.waitForSelector('.bulk-bar');
		await page.tap('.job-list > [data-row]:has-text("Job 4") .job-title');
		await page.tap('.job-list > [data-row]:has-text("Job 5") .job-title');
		assert.match(await page.textContent('.bulk-bar .bulk-count'), /3 selected/);
		const offered = await page.$$eval('.bulk-bar [data-kind]', (bs) => bs.map((b) => [b.textContent, b.dataset.kind, getComputedStyle(b).color]));
		assert.deepStrictEqual(offered.map((o) => o.slice(0, 2)), [['Done', 'normal'], ['Delete', 'danger']]);
		assert.strictEqual(offered[1][2], 'rgb(255, 82, 82)', 'Delete is red');
		assert.notStrictEqual(offered[0][2], offered[1][2]);
		if (SHOTS) { await page.screenshot({ path: SHOTS + '/lists-select-phone.png' }); }
		await page.evaluate(() => window.scrollTo(0, 120));
		const listTop = () => page.$eval('.job-list', (el) => el.getBoundingClientRect().top);
		const was = await listTop();
		await submitAndWait(page, () => page.click('.bulk-bar button:text("Done")'));
		assert.ok(Math.abs((await listTop()) - was) <= 2, 'the flash appearing above leaves the list where it was: ' + was + ' → ' + (await listTop()));
		assert.deepStrictEqual([await isDone(3), await isDone(4), await isDone(5), await isDone(6)], [true, true, true, false]);
		assert.match(await page.textContent('.flash'), /3 jobs marked done/);
		assert.strictEqual(await page.locator('.bulk-bar').count(), 0, 'select mode ends');
		if (SHOTS) { await page.screenshot({ path: SHOTS + '/lists-undo-phone.png' }); }
		await submitAndWait(page, () => page.click('.flash .flash-undo'));
		assert.deepStrictEqual([await isDone(3), await isDone(4), await isDone(5)], [false, false, false], 'Undo reopens them');
		assert.strictEqual(await marked(page), true, 'all in place');
		assert.strictEqual(await len(page), before, 'no history entries');
	});

	await test('tap a row to open it; a tap on its tick only ticks', async () => {
		await page.goto(listUrl);
		await submitAndWait(page, () => page.tap('.job-list > [data-row]:has-text("Job 6") .tick'));
		assert.strictEqual(page.url(), listUrl);
		await Promise.all([page.waitForURL(/\/jobs\/[0-9a-f-]+\/edit$/), page.tap('.job-list > [data-row]:has-text("Job 7") .job-title')]);
	});

	await test('a job list swipes left to archive, and Undo brings it back', async () => {
		await page.goto(BASE + '/jobs');
		const r = page.locator('tbody[data-list] > tr[data-row]').filter({ hasText: 'Brake service' });
		const c = await centre(r);
		await submitAndWait(page, () => touch.drag(c.x + 100, c.y, -280, 0, 160));
		assert.match(await page.textContent('.flash'), /1 job list archived/);
		assert.strictEqual(await page.locator('details.plan-details').count(), 1, 'it is under Archived');
		await submitAndWait(page, () => page.click('.flash .flash-undo'));
		assert.match(await page.textContent('.flash'), /Undone/);
		assert.strictEqual(await page.locator('details.plan-details').count(), 0);
	});

	await test('on a phone, rows need Reorder before they drag', async () => {
		await page.goto(listUrl);
		assert.strictEqual(await page.locator('.job-list .drag-handle:visible').count(), 0, 'no handles until Reorder');
		await page.tap('.list-tools .reorder-toggle');
		assert.ok(await page.locator('.job-list .drag-handle:visible').count() > 0);
		const h = await page.locator('.job-list .drag-handle:visible').first().boundingBox();
		assert.ok(h.width >= 44, 'the handle is a finger-sized target (' + h.width + ')');
		if (SHOTS) { await page.screenshot({ path: SHOTS + '/lists-reorder-phone.png' }); }
	});

	await test('the tick is a 44 px target on a phone', async () => {
		await page.goto(listUrl);
		const t = await centre(page.locator('.job-list .tick').first());
		const hit = await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el && el.className; }, [t.x + 19, t.y]);
		assert.match(String(hit), /tick/, '19 px right of centre still hits the tick');
	});

	// A mouse: Select and drag handles, no gestures.
	const desk = await browser.newContext({ viewport: { width: 1280, height: 860 }, storageState: await phone.storageState() });
	const dp = await desk.newPage();
	dp.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });

	await test('with a mouse: Select, click rows, Delete asks first', async () => {
		await dp.goto(listUrl);
		await dp.click('.list-tools button:text("Select")');
		await dp.click('.job-list > [data-row]:has-text("Job 7") .job-title');
		await dp.click('.job-list > [data-row]:has-text("Job 8") .job-title');
		assert.match(await dp.textContent('.bulk-bar .bulk-count'), /2 selected/);
		dp.once('dialog', (d) => d.dismiss());
		await dp.click('.bulk-bar button:text("Delete")');
		await dp.waitForTimeout(300);
		assert.strictEqual(await dp.locator('.job-list > [data-row]:has-text("Job 8")').count(), 1, 'dismissed: nothing deleted');
		dp.once('dialog', (d) => d.accept());
		await submitAndWait(dp, () => dp.click('.bulk-bar button:text("Delete")'));
		assert.strictEqual(await dp.locator('.job-list > [data-row]:has-text("Job 7")').count(), 0);
		assert.strictEqual(await dp.locator('.job-list > [data-row]:has-text("Job 8")').count(), 0);
		assert.strictEqual(await dp.locator('.flash .flash-undo').count(), 0, 'Delete offers no Undo');
	});

	await test('with a mouse: drag a handle to reorder; it stays after a reload', async () => {
		await dp.goto(listUrl);
		const titles = () => dp.$$eval('.job-list > [data-row][data-drag] .job-title', (ts) => ts.map((t) => t.textContent));
		const first = (await titles())[0];
		const handles = dp.locator('.job-list > [data-row][data-drag] > .job .drag-handle');
		const a = await handles.nth(0).boundingBox();
		const b = await handles.nth(2).boundingBox();
		const saved = dp.waitForResponse((r) => r.url().endsWith('/order'));
		await dp.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
		await dp.mouse.down();
		await dp.mouse.move(b.x + b.width / 2, b.y + b.height, { steps: 8 });
		await dp.mouse.up();
		await saved;
		const moved = await titles();
		assert.notStrictEqual(moved[0], first);
		await dp.reload();
		assert.deepStrictEqual(await titles(), moved);
	});

	await test('the keyboard: arrow keys on a handle move the row', async () => {
		await dp.goto(listUrl);
		const titles = () => dp.$$eval('.job-list > [data-row][data-drag] .job-title', (ts) => ts.map((t) => t.textContent));
		const was = await titles();
		const saved = dp.waitForResponse((r) => r.url().endsWith('/order'));
		await dp.locator('.job-list > [data-row][data-drag] > .job .drag-handle').first().focus();
		await dp.keyboard.press('ArrowDown');
		await saved;
		await dp.reload();
		const now = await titles();
		assert.deepStrictEqual([now[0], now[1]], [was[1], was[0]]);
	});

	if (SHOTS) {
		await dp.goto(listUrl);
		await dp.click('.list-tools button:text("Select")');
		await dp.click('.job-list > [data-row] .job-title >> nth=0');
		await dp.screenshot({ path: SHOTS + '/lists-select-desktop.png' });
	}

	await browser.close();
	console.log(counts.passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
