// Browser test for the extra picks (public/js/extra-picks.js) on the control screen of a running RaceWorks whose race
// sheet has live timing with driver names (the demo's sim does): a driver added to the Driver report and a car added to
// Stints come back after a reload; a picked car already in the comparison set shows once; a picked car the timing no
// longer has shows "no data". It puts the person's picks for the event back to none at the end. Setup and
// environment: tests/browser/_live.js.
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/extra-picks.browser.js
'use strict';
const assert = require('assert');
const { test, counts } = require('./_lib.js');
const { openScreen } = require('./_live.js');

// The screen saves its prefs 1.5 s after a change.
const SAVED_MS = 3000;

(async () => {
	const { browser, page, open: reveal } = await openScreen();
	const errors = [];
	page.on('pageerror', (e) => { errors.push(e.message); });
	const load = async () => {
		await page.reload();
		await page.waitForFunction(() => window.RWWindows && window.RWHub && document.querySelector('.dv-tab'));
		await page.waitForTimeout(2500);
	};
	const hubDo = (fn, arg) => page.evaluate(([f, a]) => {
		const hub = RWHub.forSheet(JSON.parse(document.getElementById('strategy-boot').textContent).planId);
		return new Function('hub', 'a', f)(hub, a);
	}, [fn, arg]);
	const open = async (id) => {
		await reveal(id);
		await page.waitForFunction((w) => document.querySelector('#' + w + '-body .xp-bar'), id, { timeout: 8000 });
		await page.waitForTimeout(800);
	};
	// The options of a window's Add picker, and what it shows: chips and its table's first cells.
	const state = (id) => page.evaluate((w) => {
		const b = document.getElementById(w + '-body');
		return {
			options: [...b.querySelectorAll('.xp-add optgroup option')].map((o) => o.value),
			chips: [...b.querySelectorAll('.xp-chip .xp-name')].map((e) => e.textContent),
			rows: [...b.querySelectorAll('tbody tr')].map((tr) => [...tr.cells].map((td) => td.textContent))
		};
	}, id);
	const pick = async (id, value) => {
		await page.selectOption('#' + id + '-body .xp-add', value);
		await page.waitForTimeout(SAVED_MS);
	};

	await hubDo('hub.publish("picks", { drivers: [], cars: [] });');
	await page.waitForTimeout(SAVED_MS);

	let driverPick = null;
	await test('Driver report: Add driver lists other cars\' drivers; a pick adds a row that is back after a reload', async () => {
		await open('driver-report');
		const before = await state('driver-report');
		assert(before.options.length > 0, 'no drivers offered');
		assert(before.options.every((v) => /^[A-Za-z0-9]+\|.+$/.test(v)), JSON.stringify(before.options.slice(0, 5)));
		driverPick = before.options[0];
		const [car, name] = driverPick.split('|');
		await pick('driver-report', driverPick);
		const label = name + ' (#' + car + ')';
		const after = await state('driver-report');
		assert.deepStrictEqual(after.chips, [label]);
		assert(after.rows.some((r) => r[0] === label && /\d:\d\d\.\d\d/.test(r[4])), 'a row with its green pace: ' + JSON.stringify(after.rows.slice(-2)));
		assert(!after.options.includes(driverPick), 'a picked driver is not offered again');
		await load();
		await open('driver-report');
		const back = await state('driver-report');
		assert.deepStrictEqual(back.chips, [label]);
		assert(back.rows.some((r) => r[0] === label));
	});

	await test('Stints: a picked car shows its stints after a reload, a car in the comparison set once, a car the timing lacks as "no data"', async () => {
		await open('stints');
		const before = await state('stints');
		const shown = before.rows.map((r) => r[0]).filter((x) => x).map((x) => x.split(' ')[0]);
		assert(shown.length >= 2, 'our car and a comparison set: ' + JSON.stringify(shown));
		const inSet = shown[1].slice(1);
		const added = before.options[0];
		assert(added && !shown.includes('#' + added), 'offered cars leave out the ones shown: ' + added);
		await pick('stints', added);
		await hubDo('hub.publish("picks", Object.assign({}, hub.get("picks"), { cars: hub.get("picks").cars.concat(a) }));', [inSet, 'ZZ9']);
		await page.waitForTimeout(SAVED_MS);
		await load();
		await open('stints');
		const back = await state('stints');
		assert.deepStrictEqual(back.chips, ['#' + added, '#' + inSet, '#ZZ9']);
		const heads = back.rows.map((r) => r[0]).filter((x) => x).map((x) => x.split(' ')[0]);
		assert.strictEqual(heads.filter((x) => x === '#' + inSet).length, 1, 'the set car once: ' + JSON.stringify(heads));
		assert(heads.includes('#' + added), 'the picked car\'s stints: ' + JSON.stringify(heads));
		assert(back.rows.some((r) => r[0] === '#ZZ9' && r[1] === 'no data'), 'the unknown car: ' + JSON.stringify(back.rows.slice(-1)));
	});

	await test('remove ×: the pick goes, and stays gone after a reload', async () => {
		await open('driver-report');
		await page.click('#driver-report-body .xp-x');
		await page.waitForTimeout(SAVED_MS);
		await load();
		await open('driver-report');
		assert.deepStrictEqual((await state('driver-report')).chips, []);
	});

	await hubDo('hub.publish("picks", { drivers: [], cars: [] });');
	await page.waitForTimeout(SAVED_MS);
	await test('no script error', async () => { assert.deepStrictEqual(errors, []); });
	await browser.close();
	if (!process.exitCode) { console.log(counts.passed + ' passed'); }
})();
