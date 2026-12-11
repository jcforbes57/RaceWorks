// Shared by the tests that drive the control screen of a running RaceWorks (the demo): sign in, open the screen, and
// give each registered window a way to be opened (a "goto" on the sheet's hub) and redrawn (what new data and opening do).
// It fails, not skips, when the server or sign-in is not named in the environment:
//
//   RW_BASE=http://localhost:8090 RW_EMAIL=... RW_PASSWORD=... RW_PLAN=<race sheet id>
//   [RW_BLOCK=<pattern>]  abort matching requests, to see the screen without a script (RW_BLOCK=scroll-keep.js)
//   [RW_NO_PREF_WRITES=1] answer preference saves with an empty 200 (the run writes nothing)
//   [RW_LIVE_MS=3000]     wait this long after the forced redraws, for new data on a live sheet
'use strict';
const { launch } = require('./_lib.js');

// Exit with FAIL, not a skip, when one of these environment variables is missing.
function requireEnv(names) {
	for (const k of names) {
		if (!process.env[k]) { console.error('FAIL ' + k + ' is not set: this test needs a running RaceWorks with a race sheet'); process.exit(1); }
	}
}

// Sign in at RW_BASE as RW_EMAIL.
async function login(page) {
	await page.goto(process.env.RW_BASE.replace(/\/$/, '') + '/login');
	await page.fill('[name=email]', process.env.RW_EMAIL);
	await page.fill('[name=password]', process.env.RW_PASSWORD);
	await Promise.all([page.waitForNavigation(), page.click('form [type=submit]')]);
}

async function openScreen() {
	requireEnv(['RW_BASE', 'RW_EMAIL', 'RW_PASSWORD', 'RW_PLAN']);
	const { browser, page, errors } = await launch();
	if (process.env.RW_BLOCK) { await page.route(new RegExp(process.env.RW_BLOCK), (r) => r.abort()); }
	// RW_NO_PREF_WRITES=1: answer every preference save with an empty 200, so a run writes nothing to the person's saved screen.
	if (process.env.RW_NO_PREF_WRITES) { await page.route('**/me/prefs/**', (r) => (r.request().method() === 'GET' ? r.continue() : r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }))); }
	await login(page);
	await page.goto(process.env.RW_BASE + '/strategy/' + process.env.RW_PLAN + '/screen');
	await page.waitForFunction(() => window.RWWindows && window.RWHub && document.querySelector('.dv-tab'));
	await page.waitForTimeout(3000);
	const ids = await page.evaluate(() => RWWindows.list().map((d) => d.id).filter((id) => RWWindows.rootOf(id)));
	const goto = (id) => page.evaluate((w) => {
		RWHub.forSheet(JSON.parse(document.getElementById('strategy-boot').textContent).planId).publish('goto', { window: w });
	}, id);
	// What the screen does on new data, and what opening a window does: the sheet and focus topics, and the window's own render.
	const redraw = (id) => page.evaluate((w) => {
		const hub = RWHub.forSheet(JSON.parse(document.getElementById('strategy-boot').textContent).planId);
		hub.publish('sheet', hub.get('sheet'));
		hub.publish('focus', hub.get('focus'));
		window.dispatchEvent(new Event('resize'));
		RWWindows.get(w).render(RWWindows.rootOf(w), hub);
	}, id);
	const open = async (id) => {
		await goto(id);
		await page.waitForFunction((w) => RWWindows.isMounted(w) && document.querySelector('[data-dock="' + w + '"]'), id, { timeout: 5000 });
		await page.waitForTimeout(700);
	};
	return { browser, page, errors, ids, goto, redraw, open };
}
module.exports = { openScreen, requireEnv, login };
