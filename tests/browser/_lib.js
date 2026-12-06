// Shared by the browser tests: the test runner, waiting for what a submit
// causes, and first-time setup on an empty database.
'use strict';

const counts = { passed: 0 };
async function test(name, fn) {
	try { await fn(); counts.passed++; console.log('ok  ' + name); } catch (e) { console.error('FAIL ' + name + '\n  ' + (e.stack || e.message)); process.exitCode = 1; }
}
const len = (page) => page.evaluate(() => history.length);
// Wait for what a submit causes: a navigation or in-place reload (load), or
// a list's in-place update (lists.js fires rw:updated).
async function submitAndWait(page, click) {
	await page.evaluate(() => {
		window.__rwUpdated = false;
		document.addEventListener('rw:updated', () => { window.__rwUpdated = true; }, { once: true });
	});
	const updated = page.waitForFunction(() => window.__rwUpdated === true);
	updated.catch(() => {});
	await Promise.all([Promise.race([page.waitForEvent('load'), updated]), click()]);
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

// Run first-time setup (a native form) and sign in as its first member.
async function firstRun(page, base, key) {
	await page.goto(base + '/setup');
	await page.fill('[name=team_name]', 'Nav Test Racing');
	await page.fill('[name=name]', 'Pat Crew');
	await page.fill('[name=email]', 'pat@example.test');
	await page.fill('[name=password]', 'correct-horse-9');
	await page.fill('[name=password_confirm]', 'correct-horse-9');
	await page.fill('[name=setup_code]', key.slice(-6));
	await submitAndWait(page, () => page.click('form [type=submit]'));
	if (page.url().includes('/login')) {
		await page.fill('[name=email]', 'pat@example.test');
		await page.fill('[name=password]', 'correct-horse-9');
		await submitAndWait(page, () => page.click('form [type=submit]'));
	}
}

module.exports = { test, counts, len, submitAndWait, save, firstRun };
