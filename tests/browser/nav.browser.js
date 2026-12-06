// Browser test for forms without history (public/js/nav-core.js + rw.js) and
// the page header's up-link. Needs a running RaceWorks on an EMPTY scratch
// database (it runs first-time setup) and playwright-core with a Chromium:
//
//   RW_URL=http://127.0.0.1:8099 RW_KEY=<config app_key> NODE_PATH=<dir with playwright-core> \
//   RW_CHROME=<path to chrome> [RW_SHOTS=<dir for screenshots>] node tests/browser/nav.browser.js
//
// Never point it at a real site: it creates a team and posts forms.
'use strict';
const assert = require('assert');
const { chromium } = require('playwright-core');

const BASE = (process.env.RW_URL || '').replace(/\/$/, '');
const KEY = process.env.RW_KEY || '';
const SHOTS = process.env.RW_SHOTS || '';
if (!BASE || !KEY) { console.error('Set RW_URL and RW_KEY'); process.exit(2); }

let passed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('ok  ' + name); } catch (e) { console.error('FAIL ' + name + '\n  ' + (e.stack || e.message)); process.exitCode = 1; }
}
const len = (page) => page.evaluate(() => history.length);
// Wait for the in-place reload (or navigation) a submit causes.
async function submitAndWait(page, click) {
	await Promise.all([page.waitForEvent('load'), click()]);
}
// Save a resource form while setting up; say which fields it refused.
async function save(page) {
	await Promise.all([
		Promise.race([page.waitForEvent('load'), page.waitForSelector('.notice-error')]),
		page.click('.resource-form [type=submit]'),
	]);
	if (await page.locator('.notice-error').count()) {
		const why = await page.$$eval('.field-error, .error, [class*=error]', (els) => els.map((x) => x.textContent.trim()).filter(Boolean));
		throw new Error('form refused at ' + page.url() + ': ' + why.join(' | '));
	}
}

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const ctx = await browser.newContext({ viewport: { width: 390, height: 700 }, deviceScaleFactor: 2 });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });

	// First-time setup (a native form) and the data the tests use.
	await page.goto(BASE + '/setup');
	await page.fill('[name=team_name]', 'Nav Test Racing');
	await page.fill('[name=name]', 'Pat Crew');
	await page.fill('[name=email]', 'pat@example.test');
	await page.fill('[name=password]', 'correct-horse-9');
	await page.fill('[name=password_confirm]', 'correct-horse-9');
	await page.fill('[name=setup_code]', KEY.slice(-6));
	await submitAndWait(page, () => page.click('form [type=submit]'));
	if (page.url().includes('/login')) {
		await page.fill('[name=email]', 'pat@example.test');
		await page.fill('[name=password]', 'correct-horse-9');
		await submitAndWait(page, () => page.click('form [type=submit]'));
	}

	await page.goto(BASE + '/job-lists/new');
	await page.fill('[name=title]', 'Brake service – 979');
	await submitAndWait(page, () => page.click('.resource-form [type=submit]'));
	const listUrl = page.url();
	assert.match(listUrl, /\/job-lists\/[0-9a-f-]+$/, 'a new list opens on its own page');
	const jobs = Array.from({ length: 16 }, (_, i) => 'Job ' + (i + 1) + ': check the pads and rotors on corner ' + (i % 4 + 1));
	await page.fill('#q-title', jobs.join('\n'));
	await submitAndWait(page, () => page.click('.quick-add [type=submit]'));

	await test('the list page has one up-link, to Jobs', async () => {
		const up = await page.$$eval('.nav-up a.parent', (as) => as.map((a) => [a.textContent, a.getAttribute('href')]));
		assert.deepStrictEqual(up, [['Jobs', '/jobs']]);
	});

	await test('5 ticks and 2 adds leave history alone; one Back leaves the list', async () => {
		await page.goto(BASE + '/jobs');
		await submitAndWait(page, () => page.click('table.grid a[href^="/job-lists/"]'));
		const before = await len(page);
		for (let i = 0; i < 5; i++) {
			await submitAndWait(page, () => page.locator('.job-list .tick:not(.on)').first().click());
		}
		for (const t of ['Bleed the brakes', 'Torque the wheels']) {
			await page.fill('#q-title', t);
			await submitAndWait(page, () => page.click('.quick-add [type=submit]'));
		}
		assert.strictEqual(await len(page), before, 'history.length unchanged');
		assert.strictEqual(await page.locator('.job-list .tick.on').count(), 5, 'the ticks were saved');
		assert.strictEqual(await page.locator('.job-title', { hasText: 'Torque the wheels' }).count(), 1, 'the add was saved');
		await page.goBack();
		assert.ok(page.url().endsWith('/jobs'), 'Back goes to Jobs, got ' + page.url());
	});

	await test('a tick far down the page keeps the rows where they were, and the focus', async () => {
		// A flash showing now and gone after the tick moves the content by its height.
		await page.goto(listUrl);
		await submitAndWait(page, () => page.locator('.job-edit').nth(2).click());
		await submitAndWait(page, () => page.click('.resource-form [type=submit]'));
		assert.strictEqual(await page.locator('.flash').count(), 1, 'a flash is showing');
		const ticks = page.locator('.job-list .tick:not(.on)');
		const tick = ticks.nth((await ticks.count()) - 2);
		await tick.scrollIntoViewIfNeeded();
		await page.evaluate(() => window.scrollBy(0, 120));
		assert.ok(await page.evaluate(() => window.scrollY) > 300, 'the page is scrolled');
		// The row above the ticked one (the ticked job itself moves to the bottom).
		const above = await tick.evaluate((b) => b.closest('li').previousElementSibling.querySelector('form').getAttribute('action'));
		const topOf = () => page.evaluate((a) => document.querySelector('form[action="' + a + '"]').getBoundingClientRect().top, above);
		const before = await topOf();
		await tick.focus();
		await submitAndWait(page, () => page.keyboard.press('Enter'));
		await page.waitForTimeout(200);
		assert.strictEqual(await page.locator('.flash').count(), 0, 'the flash is gone');
		const after = await topOf();
		assert.ok(Math.abs(after - before) <= 2, 'the row above moved ' + before + ' → ' + after);
		const focused = await page.evaluate(() => document.activeElement && document.activeElement.className);
		assert.match(String(focused), /tick/, 'focus is back on a tick');
	});

	await test('a save that goes to another page is a normal navigation, with its flash shown once', async () => {
		await page.goto(listUrl);
		const before = await len(page);
		await submitAndWait(page, () => page.locator('.job-edit').first().click());
		await page.fill('[name=title]', 'Job 1: renamed');
		await submitAndWait(page, () => page.click('.resource-form [type=submit]'));
		assert.strictEqual(page.url(), listUrl);
		assert.strictEqual(await len(page), before + 2, 'edit page + list page');
		assert.match(await page.textContent('.flash'), /Job saved/);
		await submitAndWait(page, () => page.locator('.job-list .tick:not(.on)').first().click());
		assert.strictEqual(await page.locator('.flash').count(), 0, 'the flash is gone after the next action');
	});

	await test('a dismissed confirm sends nothing; an accepted one deletes', async () => {
		await page.goto(listUrl);
		await submitAndWait(page, () => page.locator('.job-edit').first().click());
		const editUrl = page.url();
		page.once('dialog', (d) => d.dismiss());
		await page.click('.danger-zone [type=submit]');
		await page.waitForTimeout(400);
		assert.strictEqual(page.url(), editUrl);
		page.once('dialog', (d) => d.accept());
		await submitAndWait(page, () => page.click('.danger-zone [type=submit]'));
		assert.strictEqual(page.url(), listUrl);
		assert.match(await page.textContent('.flash'), /Job deleted/);
	});

	await test('form errors show at the same address with no new history entry', async () => {
		await page.goto(BASE + '/tracks/new');
		const before = await len(page);
		// The page with the errors replaces this one's content (no load event).
		await page.click('.resource-form [type=submit]');
		await page.waitForSelector('.notice-error');
		assert.ok(page.url().endsWith('/tracks/new'));
		assert.strictEqual(await len(page), before);
		await page.fill('[name=name]', 'Virginia International Raceway');
		await submitAndWait(page, () => page.click('.resource-form [type=submit]'));
		assert.match(page.url(), /\/tracks\/[0-9a-f-]+$/, 'the fixed form saves: ' + page.url());
		assert.strictEqual(await page.locator('.page-head h1').textContent(), 'Virginia International Raceway');
	});

	// The banner must be on screen where the button is, even at the bottom of a long page.
	const inView = (sel) => page.$eval(sel, (el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; });

	await test('no connection: a banner in view, the button back, nothing resubmitted', async () => {
		await page.goto(listUrl);
		const done = await page.locator('.job-list .tick.on').count();
		await page.route('**/toggle', (r) => r.abort());
		const tick = page.locator('.job-list .tick:not(.on)').last();
		await tick.scrollIntoViewIfNeeded();
		await tick.click();
		await page.waitForSelector('.flash-error[role=alert]');
		assert.match(await page.textContent('.flash-error'), /No connection/);
		assert.strictEqual(await inView('.flash-error'), true, 'the banner is on screen');
		assert.strictEqual(await page.locator('.flash-error button', { hasText: 'Reload' }).count(), 0, 'no Reload offered offline');
		assert.strictEqual(await page.locator('.job-list .tick:not(.on)').last().isDisabled(), false);
		await page.unroute('**/toggle');
		await page.reload();
		assert.strictEqual(await page.locator('.job-list .tick.on').count(), done);
	});

	await test('an error reply (expired form, server error) keeps the page and says so', async () => {
		await page.goto(listUrl);
		await page.evaluate(() => { window.__stillHere = true; });
		const before = await len(page);
		const tick = page.locator('.job-list .tick:not(.on)').last();
		await tick.scrollIntoViewIfNeeded();
		await tick.evaluate((b) => { b.form.querySelector('[name=_csrf]').value = 'expired'; });
		await tick.click();
		await page.waitForSelector('.flash-error[role=alert]');
		assert.match(await page.textContent('.flash-error'), /expired/);
		assert.strictEqual(await inView('.flash-error'), true);
		assert.strictEqual(await page.evaluate(() => window.__stillHere), true, 'the page was not replaced');
		assert.strictEqual(await len(page), before);
		assert.strictEqual(await tick.isDisabled(), false, 'the button works again');
		await page.route('**/toggle', (r) => r.fulfill({ status: 500, contentType: 'text/html', body: '' }));
		await page.locator('.job-list .tick:not(.on)').first().click();
		await page.waitForFunction(() => /\(500\)/.test((document.querySelector('.flash-error') || {}).textContent || ''));
		assert.strictEqual(await page.evaluate(() => window.__stillHere), true, 'an empty 500 is not a blank page');
		await page.unroute('**/toggle');
		await submitAndWait(page, () => page.click('.flash-error button:text("Reload")'));
		assert.strictEqual(await page.locator('.flash-error').count(), 0);
	});

	await test('a filtered page stays one history entry after an action', async () => {
		await page.goto(BASE + '/events/new');
		await page.fill('[name=name]', 'Notes test');
		await page.fill('[name=start_date]', '2026-12-04');
		await page.fill('[name=end_date]', '2026-12-06');
		await save(page);
		const notesUrl = page.url().replace(/[?#].*$/, '') + '/notes';
		for (const b of ['Note one', 'Note two']) {
			await page.goto(notesUrl);
			await page.fill('.note-form textarea[name=body]', b);
			await submitAndWait(page, () => page.click('.note-form [type=submit]'));
		}
		await page.goto(notesUrl);
		await Promise.all([page.waitForURL(/show=open/), page.selectOption('select[name=show]', 'open')]);
		const before = await len(page);
		await submitAndWait(page, () => page.locator('form button', { hasText: 'Mark reviewed' }).first().click());
		assert.strictEqual(await len(page), before, 'no new entry');
		await page.goBack();
		assert.ok(!/show=open/.test(page.url()), 'one Back undoes the filter: ' + page.url());
	});

	await test('GET filters are new addresses', async () => {
		await page.goto(BASE + '/garage');
		const before = await len(page);
		await Promise.all([page.waitForURL(/status=/), page.selectOption('select[name=status]', 'all')]);
		assert.strictEqual(await len(page), before + 1, 'a filter is a new address');
	});



	if (SHOTS) {
		await page.goto(BASE + '/sets/new');
		await page.fill('[name=name]', 'Front set A');
		await page.selectOption('[name=part_type_id]', { index: 1 });
		await page.selectOption('[name=axle]', 'front');
		await save(page);
		const setUrl = page.url();
		await page.goto(BASE + '/events/new');
		await page.fill('[name=name]', 'WRL @ VIR 2026');
		await page.fill('[name=start_date]', '2026-12-04');
		await page.fill('[name=end_date]', '2026-12-06');
		await save(page);
		const eventUrl = page.url();
		const eventId = eventUrl.split('/').pop();
		await page.goto(BASE + '/plans/new?event_id=' + eventId);
		await page.fill('[name=name]', 'Race 1');
		await page.fill('[name=target_lap_ms]', '2:05.000');
		await page.fill('[name=tank_capacity_l]', '86');
		await page.fill('[name=fuel_per_lap_l]', '3.1');
		await save(page);
		const sheetUrl = page.url();
		const pages = [
			['jobs', '/jobs'], ['job-list', listUrl], ['set', setUrl], ['event-roster', eventUrl + '/roster'],
			['run-sheet', sheetUrl], ['edit-job', null], ['settings', '/settings/members'], ['garage', '/garage'],
		];
		for (const [w, h] of [[1280, 860], [390, 760]]) {
			await page.setViewportSize({ width: w, height: h });
			for (const [name, href] of pages) {
				if (href === null) {
					await page.goto(listUrl);
					await page.locator('.job-edit').first().click();
					await page.waitForLoadState('load');
				} else {
					await page.goto(href.startsWith('http') ? href : BASE + href);
				}
				await page.screenshot({ path: SHOTS + '/' + name + '-' + (w > 600 ? 'desktop' : 'phone') + '.png' });
			}
		}
	}

	// Last: it signs out.
	await test('sign-out goes to the sign-in page', async () => {
		await page.goto(BASE + '/jobs');
		await submitAndWait(page, () => page.click('form[action$="/logout"] [type=submit]'));
		assert.match(page.url(), /\/login/);
		assert.strictEqual(await page.locator('form [name=password]').count(), 1, 'the sign-in form');
		await page.goto(BASE + '/jobs');
		assert.match(page.url(), /\/login/, 'signed out for real');
	});

	await browser.close();
	console.log(passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
