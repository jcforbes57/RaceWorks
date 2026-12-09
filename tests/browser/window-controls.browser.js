// Browser test for the control screen against a running RaceWorks with a race sheet that has data (the demo does): a
// control a person has open or is using in any registered window survives redraws. For each window, the first select,
// text field, button (chips) and open <details> in it is focused (details opened), the window is redrawn three times, and it must be the
// same element, still in the page, still focused (still open), and nothing around it hidden or removed on the way:
// a native dropdown closes when its select or any ancestor is re-inserted or hidden. Setup and environment:
// tests/browser/_live.js.
//
//   [RW_ONLY=pressures,boxes]  try only these windows
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/window-controls.browser.js
'use strict';
const assert = require('assert');
const { test, counts } = require('./_lib.js');
const { openScreen } = require('./_live.js');

// In the page: pick the window's controls, mark them, and start recording what happens to them and their ancestors.
const ARM = ([id, only]) => {
	const box = document.querySelector('[data-dock="' + id + '"]');
	const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
	const picks = [];
	const first = (sel, kind) => { const el = [...box.querySelectorAll(sel)].find((x) => visible(x) && !x.disabled && !x.closest('[hidden]')); if (el) { picks.push([kind, el]); } };
	if (only === 'select') { first('select', 'select'); }
	if (only === 'button') { first('button, [role=button]', 'button'); }
	if (only === 'field') { first('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]):not([type=button]):not([type=submit]), textarea', 'field'); }
	const det = only === 'details' ? [...box.querySelectorAll('details')].find((x) => visible(x) && x.querySelector('summary')) : null;
	if (det) { det.open = true; picks.push(['details', det]); }
	window.__ctl = { id, picks: picks.map(([k, el], i) => { el.__ctlMark = id + ':' + i; if (k !== 'details') { el.focus(); } return { kind: k, mark: id + ':' + i, label: el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : '') + (el.id ? '#' + el.id : '') }; }), problems: [] };
	window.__ctlEls = picks.map((p) => p[1]);
	window.__ctlIdx = picks.map((p) => [...box.querySelectorAll('details')].indexOf(p[1]));
	const chain = (el) => { const out = []; for (let n = el; n && n !== document.body; n = n.parentNode) { out.push(n); } return out; };
	window.__ctlObs = new MutationObserver((ms) => ms.forEach((m) => {
		window.__ctlEls.forEach((el, i) => {
			const c = chain(el);
			if (m.type === 'attributes' && m.attributeName === 'hidden' && c.indexOf(m.target) >= 0 && window.__ctl.picks[i].kind !== 'details') { window.__ctl.problems.push(window.__ctl.picks[i].label + ': ' + m.target.className + ' hidden toggled'); }
			if (m.type === 'childList' && !['details', 'button'].includes(window.__ctl.picks[i].kind)) { [...m.removedNodes].forEach((n) => { if (n === el || (n.contains && n.contains(el))) { window.__ctl.problems.push(window.__ctl.picks[i].label + ': removed from the page'); } }); }
		});
	}));
	window.__ctlObs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
	return window.__ctl.picks;
};
const CHECK = () => {
	window.__ctlObs.disconnect();
	return window.__ctlEls.map((el, i) => {
		const p = window.__ctl.picks[i];
		// A <details> in a readout is redrawn with it: what must hold is its state, in whichever element stands there now.
		let cur = el;
		if (p.kind === 'details') { const all = [...document.querySelector('[data-dock="' + window.__ctl.id + '"]').querySelectorAll('details')]; cur = all[window.__ctlIdx[i]] || el; }
		// A button or chip a redraw replaces is fine when the focus went to the one in its place.
		const a = document.activeElement;
		const stand = p.kind === 'button' && a && a.tagName === el.tagName && a.className === el.className && !!a.closest('[data-dock="' + window.__ctl.id + '"]');
		const live = p.kind === 'details' || stand ? true : el.isConnected && el.__ctlMark === p.mark;
		const held = p.kind === 'details' ? cur.open : p.kind === 'button' ? stand || a === el : a === el;
		return { label: p.label, kind: p.kind, live, held, active: document.activeElement ? document.activeElement.tagName + '.' + document.activeElement.className : '', problems: window.__ctl.problems.filter((x) => x.indexOf(p.label + ':') === 0) };
	});
};

(async () => {
	const { browser, page, ids, redraw, open } = await openScreen();
	// New race data (a lap, a run) rebuilds a window for real, and a field rebuilt that way is a new element. A try that saw
	// new data arrive is run again, up to 3 times; a window that loses a control on quiet data fails at once.
	let fresh = 0;
	let lastRuns = null;
	page.on('response', async (res) => {
		if (!/^\/strategy\/[^/]+\/state$/.test(new URL(res.url()).pathname)) { return; }
		let j;
		try { j = await res.json(); } catch (e) { return; }
		const runs = JSON.stringify(j.runs || null);
		if (j.laps || (lastRuns !== null && runs !== lastRuns)) { fresh++; }
		lastRuns = runs;
	});
	const bad = [];
	const none = [];
	const retried = [];
	for (const id of ids.filter((w) => !process.env.RW_ONLY || process.env.RW_ONLY.split(',').includes(w))) {
		await test(id + ': its controls stay as they were through 3 redraws', async () => {
			await open(id);
			const lost = [];
			let tried = 0;
			for (const kind of ['select', 'field', 'button', 'details']) {
				for (let attempt = 1; ; attempt++) {
					const freshBefore = fresh;
					const picks = await page.evaluate(ARM, [id, kind]);
					if (!picks.length) { break; }
					if (attempt === 1) { tried += 1; }
					for (let i = 0; i < 3; i++) { await redraw(id); await page.waitForTimeout(400); }
					await page.waitForTimeout(Number(process.env.RW_LIVE_MS || 0));
					const r = await page.evaluate(CHECK);
					const gone = r.filter((x) => !x.live || !x.held || x.problems.length);
					if (gone.length && fresh !== freshBefore && attempt < 3) { retried.push(id + ' ' + kind); continue; }
					gone.forEach((x) => lost.push(x.label + ' (' + x.kind + '): ' + [!x.live ? 'replaced' : '', !x.held ? (x.kind === 'details' ? 'closed' : 'lost focus (now ' + x.active + ')') : '', ...new Set(x.problems.map((p) => p.split(': ')[1]))].filter(Boolean).join(', ')));
					break;
				}
			}
			if (!tried) { none.push(id); }
			if (lost.length) { bad.push(id); }
			assert.deepStrictEqual(lost, []);
		});
	}
	console.log('windows with no select, field or details to try: ' + (none.join(', ') || 'none'));
	console.log('windows that lost a control: ' + (bad.join(', ') || 'none'));
	console.log('tried again after new race data: ' + (retried.join(', ') || 'none'));
	await browser.close();
	console.log(counts.passed + ' window controls browser tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
