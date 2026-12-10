// Browser test for the control screen against a running RaceWorks with a race sheet that has data (the demo does): every
// registered window keeps the scroll of its scrollers through redraws, and a "goto" on the sheet's hub opens a closed or
// collapsed window. A window with nothing overflowing is squeezed until it does, as a small window would be. Setup and
// environment: tests/browser/_live.js.
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/window-scroll.browser.js
'use strict';
const assert = require('assert');
const { test, counts } = require('./_lib.js');
const { openScreen } = require('./_live.js');

// In the page: the scrollers of a window (its dock box, or anything inside it, that overflows), described so they can be found again.
const SCROLLERS = (id) => {
	const box = document.querySelector('[data-dock="' + id + '"]');
	if (!box) { return null; }
	const out = [];
	const consider = (el) => {
		const cs = getComputedStyle(el);
		const sy = /auto|scroll/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 8;
		const sx = /auto|scroll/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 8;
		if (!sy && !sx) { return; }
		const cls = [...el.classList].filter((c) => /^[A-Za-z_][\w-]*$/.test(c));
		const sel = el === box ? null : el.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '');
		out.push({ sel, idx: sel ? [...box.querySelectorAll(sel)].indexOf(el) : 0, sy, sx });
	};
	consider(box);
	box.querySelectorAll('*').forEach(consider);
	return out;
};
const OFFSETS = ([id, d]) => {
	const box = document.querySelector('[data-dock="' + id + '"]');
	const el = d.sel ? box.querySelectorAll(d.sel)[d.idx] : box;
	return el ? [Math.round(el.scrollLeft), Math.round(el.scrollTop), el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight] : null;
};
// In the page: show the live-fuel note with this text and keep it shown. The sheet's redraws hide it while no refuel is
// waiting; a note they hide and the test shows again between two frames never reaches the window's fit.
const PIN_NOTE = (text) => {
	const note = document.getElementById('live-fuel-note');
	note.hidden = false;
	note.textContent = text;
	Object.defineProperty(note, 'hidden', { configurable: true, get: () => false, set: () => {} });
};
const UNPIN_NOTE = () => {
	const note = document.getElementById('live-fuel-note');
	delete note.hidden;
	note.hidden = true;
};

(async () => {
	const { browser, page, ids, goto, redraw, open } = await openScreen();
	console.log('windows: ' + ids.join(', '));

	const reset = [];
	const notTested = [];
	for (const id of ids) {
		await test('goto opens ' + id + ', and its scrollers keep their place through 3 redraws', async () => {
			await open(id);
			let found = await page.evaluate(SCROLLERS, id);
			if (!found.length) {
				await page.evaluate((w) => { const b = document.querySelector('[data-dock="' + w + '"]'); b.style.maxHeight = '90px'; b.style.overflow = 'auto'; }, id);
				found = await page.evaluate(SCROLLERS, id);
			}
			if (!found.length) { notTested.push(id); return; }
			const want = [];
			for (const d of found) {
				const [, , mx, my] = await page.evaluate(OFFSETS, [id, d]);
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
			for (let i = 0; i < 3; i++) { await redraw(id); await page.waitForTimeout(400); }
			await page.waitForTimeout(Number(process.env.RW_LIVE_MS || 0));   // new data arriving on a live sheet
			const lost = [];
			for (let i = 0; i < found.length; i++) {
				const now = await page.evaluate(OFFSETS, [id, found[i]]);
				const [wx, wy] = want[i];
				// A redraw that leaves less to scroll ends at the new end, not past it.
				if (!now || Math.abs(now[0] - Math.min(wx, now[2])) > 3 || Math.abs(now[1] - Math.min(wy, now[3])) > 3) { lost.push((found[i].sel || 'window box') + ' wanted ' + wx + ',' + wy + ' now ' + (now ? now[0] + ',' + now[1] : 'gone')); }
			}
			// The squeeze was only for this window's scrollers: leave the window as it was.
			await page.evaluate((w) => { const b = document.querySelector('[data-dock="' + w + '"]'); b.style.maxHeight = ''; b.style.overflow = ''; }, id);
			if (lost.length) { reset.push(id); }
			assert.deepStrictEqual(lost, []);
		});
	}
	if (notTested.length) { console.log('no scroller even when squeezed: ' + notTested.join(', ')); }
	console.log('windows that lost their scroll: ' + (reset.join(', ') || 'none'));

	await test('goto opens a window that is collapsed, too', async () => {
		const id = ids[1];
		const collapsedCount = () => page.evaluate(() => document.querySelectorAll('.dock-collapsed').length);
		await page.evaluate(() => document.querySelectorAll('.dock-act[title^="Collapse"]').forEach((b) => b.click()));
		await page.waitForTimeout(400);
		const before = await collapsedCount();
		assert(before > 0, 'groups collapsed');
		await goto(id);
		await page.waitForTimeout(500);
		assert.strictEqual(await collapsedCount(), before - 1, 'the group holding ' + id + ' opened again, the others stayed');
	});
	await test('the Summary holds the live-fuel note inside its window, however long it is', async () => {
		await goto('boxes');
		await page.waitForTimeout(700);
		await page.evaluate(PIN_NOTE, 'Refuel seen 11:27:35, waiting for the lap '.repeat(6));
		await page.waitForTimeout(1200);
		const m = await page.evaluate(() => {
			const note = document.getElementById('live-fuel-note');
			const body = document.querySelector('[data-dock="boxes"]');
			const n = note.getBoundingClientRect(), b = body.getBoundingClientRect();
			const cards = document.getElementById('readout');
			return { noteBottom: n.bottom, bodyBottom: b.bottom, noteRight: n.right, bodyRight: b.right, over: body.scrollHeight - body.clientHeight, cardsOver: cards.scrollHeight - cards.clientHeight, shown: n.height > 0 };
		});
		await page.evaluate(UNPIN_NOTE);
		// The window grows to hold the note too: the cards are whole, not scrolled.
		assert(m.shown && m.noteBottom <= m.bodyBottom + 1 && m.noteRight <= m.bodyRight + 1 && m.over <= 1 && m.cardsOver <= 1, JSON.stringify(m));
	});
	await test('a Summary sized smaller by hand keeps the live-fuel note in view, and its cards scroll', async () => {
		// The drag would save the layout as sized by hand: this page's saves go nowhere from here on.
		await page.route('**/me/prefs/**', (r) => (r.request().method() === 'GET' ? r.continue() : r.fulfill({ status: 200, contentType: 'application/json', body: '{}' })));
		await goto('boxes');
		await page.waitForTimeout(700);
		const sash = await page.evaluate(() => {
			const bottom = document.querySelector('[data-dock="boxes"]').getBoundingClientRect().bottom;
			const r = [...document.querySelectorAll('.dv-sash')].map((e) => e.getBoundingClientRect())
				.find((x) => x.width > 200 && Math.abs(x.top + x.height / 2 - bottom) < 30);
			return r ? { x: r.left + 300, y: r.top + r.height / 2 } : null;
		});
		assert(sash, 'the border under the Summary');
		await page.mouse.move(sash.x, sash.y);
		await page.mouse.down();
		await page.mouse.move(sash.x, sash.y - 30, { steps: 5 });
		await page.mouse.up();
		await page.waitForTimeout(500);
		await page.evaluate(PIN_NOTE, 'Refuel seen 11:27:35, waiting for the lap');
		await page.waitForTimeout(1200);
		const m = await page.evaluate(() => {
			const note = document.getElementById('live-fuel-note');
			const body = document.querySelector('[data-dock="boxes"]');
			const cards = document.getElementById('readout');
			const n = note.getBoundingClientRect(), b = body.getBoundingClientRect();
			return { noteBottom: n.bottom, bodyBottom: b.bottom, over: body.scrollHeight - body.clientHeight, cardsScroll: cards.scrollHeight - cards.clientHeight };
		});
		await page.evaluate(UNPIN_NOTE);
		assert(m.noteBottom <= m.bodyBottom + 1 && m.over <= 1 && m.cardsScroll > 0, JSON.stringify(m));
	});
	await test('goto for a window that does not exist changes nothing and breaks nothing', async () => {
		await goto('no-such-window');
		await page.waitForTimeout(200);
	});

	await browser.close();
	console.log(counts.passed + ' window scroll browser tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
