// Browser test for the control screen against a running RaceWorks with a race sheet that has data (the demo does): every
// registered window keeps the scroll of its scrollers through redraws, and a "goto" on the sheet's hub opens a closed or
// collapsed window. A window with nothing overflowing is squeezed until it does, as a small window would be.
// Needs playwright-core with a Chromium, and the server and sign-in named in the environment (it fails, not skips, without):
//
//   [RW_BLOCK=scroll-keep.js]  to see which windows reset without the shared scroll layer
//   RW_BASE=http://localhost:8090 RW_EMAIL=... RW_PASSWORD=... RW_PLAN=<race sheet id> \
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/window-scroll.browser.js
'use strict';
const assert = require('assert');
const { chromium } = require('playwright-core');
const { test, counts } = require('./_lib.js');

for (const k of ['RW_BASE', 'RW_EMAIL', 'RW_PASSWORD', 'RW_PLAN']) {
	if (!process.env[k]) { console.error('FAIL ' + k + ' is not set: this test needs a running RaceWorks with a race sheet'); process.exit(1); }
}

// In the page: the scrollers of a window (its dock box, or anything inside it, that overflows), described so they can be found again.
const SCROLLERS = `(id) => {
	const box = document.querySelector('[data-dock="' + id + '"]');
	if (!box) { return null; }
	const out = [];
	const consider = (el) => {
		const cs = getComputedStyle(el);
		const sy = /auto|scroll/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 8;
		const sx = /auto|scroll/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 8;
		if (!sy && !sx) { return; }
		const cls = [...el.classList].filter((c) => /^[A-Za-z_][\\w-]*$/.test(c));
		const sel = el === box ? null : el.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '');
		out.push({ sel, idx: sel ? [...box.querySelectorAll(sel)].indexOf(el) : 0, sy, sx });
	};
	consider(box);
	box.querySelectorAll('*').forEach(consider);
	return out;
}`;
const OFFSETS = `([id, d]) => {
	const box = document.querySelector('[data-dock="' + id + '"]');
	const el = d.sel ? box.querySelectorAll(d.sel)[d.idx] : box;
	return el ? [Math.round(el.scrollLeft), Math.round(el.scrollTop), el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight] : null;
}`;

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
	// RW_BLOCK=<pattern>: abort matching requests, to see the screen without a script (RW_BLOCK=scroll-keep.js shows what resets today).
	if (process.env.RW_BLOCK) { await page.route(new RegExp(process.env.RW_BLOCK), (r) => r.abort()); }
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.goto(process.env.RW_BASE + '/login');
	await page.fill('[name=email]', process.env.RW_EMAIL);
	await page.fill('[name=password]', process.env.RW_PASSWORD);
	await Promise.all([page.waitForNavigation(), page.click('form [type=submit]')]);
	await page.goto(process.env.RW_BASE + '/strategy/' + process.env.RW_PLAN + '/screen');
	await page.waitForFunction(() => window.RWWindows && window.RWHub && document.querySelector('.dv-tab'));
	await page.waitForTimeout(3000);

	const ids = await page.evaluate(() => RWWindows.list().map((d) => d.id).filter((id) => RWWindows.rootOf(id)));
	console.log('windows: ' + ids.join(', '));
	const goto = (id) => page.evaluate((w) => {
		const hub = RWHub.forSheet(JSON.parse(document.getElementById('strategy-boot').textContent).planId);
		hub.publish('goto', { window: w });
	}, id);
	const redraw = () => page.evaluate(() => {
		const hub = RWHub.forSheet(JSON.parse(document.getElementById('strategy-boot').textContent).planId);
		hub.publish('sheet', hub.get('sheet'));
		hub.publish('focus', hub.get('focus'));
		window.dispatchEvent(new Event('resize'));
	});

	const reset = [];
	const notTested = [];
	for (const id of ids) {
		await test('goto opens ' + id + ', and its scrollers keep their place through 3 redraws', async () => {
			await goto(id);
			await page.waitForFunction((w) => RWWindows.isMounted(w) && document.querySelector('[data-dock="' + w + '"]'), id, { timeout: 5000 });
			await page.waitForTimeout(700);
			let found = await page.evaluate(`(${SCROLLERS})(${JSON.stringify(id)})`);
			if (!found.length) {
				await page.evaluate((w) => { const b = document.querySelector('[data-dock="' + w + '"]'); b.style.maxHeight = '90px'; b.style.overflow = 'auto'; }, id);
				found = await page.evaluate(`(${SCROLLERS})(${JSON.stringify(id)})`);
			}
			if (!found.length) { notTested.push(id); return; }
			const want = [];
			for (const d of found) {
				const [, , mx, my] = await page.evaluate(`(${OFFSETS})`, [id, d]);
				const x = d.sx ? Math.min(mx, 60) : 0;
				const y = d.sy ? Math.min(my, 90) : 0;
				await page.evaluate(([w, dd, a, b]) => {
					const box = document.querySelector('[data-dock="' + w + '"]');
					const el = dd.sel ? box.querySelectorAll(dd.sel)[dd.idx] : box;
					el.scrollLeft = a; el.scrollTop = b;
				}, [id, d, x, y]);
				want.push([x, y]);
			}
			await page.waitForTimeout(150);
			for (let i = 0; i < 3; i++) { await redraw(); await page.waitForTimeout(400); }
			const lost = [];
			for (let i = 0; i < found.length; i++) {
				const now = await page.evaluate(`(${OFFSETS})`, [id, found[i]]);
				const [wx, wy] = want[i];
				if (!now || Math.abs(now[0] - wx) > 3 || Math.abs(now[1] - wy) > 3) { lost.push((found[i].sel || 'window box') + ' wanted ' + wx + ',' + wy + ' now ' + (now ? now[0] + ',' + now[1] : 'gone')); }
			}
			if (lost.length) { reset.push(id); }
			assert.deepStrictEqual(lost, []);
		});
	}
	if (notTested.length) { console.log('no scroller even when squeezed: ' + notTested.join(', ')); }
	console.log('windows that lost their scroll: ' + (reset.join(', ') || 'none'));

	await test('goto opens a window that is collapsed, too', async () => {
		const id = ids[ids.length - 1];
		await page.evaluate((w) => {
			const g = document.querySelector('[data-dock="' + w + '"]').closest('.dv-groupview');
			const b = g.querySelector('.dock-act[title^="Collapse"]');
			if (b) { b.click(); }
		}, id);
		await page.waitForTimeout(300);
		const collapsed = await page.evaluate((w) => document.querySelector('[data-dock="' + w + '"]').closest('.dv-groupview').classList.contains('dock-collapsed'), id);
		assert(collapsed, 'the group collapsed');
		await goto(id);
		await page.waitForTimeout(400);
		assert.strictEqual(await page.evaluate((w) => document.querySelector('[data-dock="' + w + '"]').closest('.dv-groupview').classList.contains('dock-collapsed'), id), false);
	});
	await test('goto for a window that does not exist changes nothing and breaks nothing', async () => {
		await goto('no-such-window');
		await page.waitForTimeout(200);
	});

	await browser.close();
	console.log(counts.passed + ' window scroll browser tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
