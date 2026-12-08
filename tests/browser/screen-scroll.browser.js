// Browser test for the control screen's frame: the lap list is ONE scroller (both axes, header row sticky) with a
// trackpad's sideways wheel moving it, and the Summary cards' headlines staying inside their cards at any window
// width (and wrapping to a second row when narrow). Needs no server: it lays the real
// stylesheets over a fixture shaped like a docked window. Needs playwright-core with a Chromium:
//
//   NODE_PATH=<dir with playwright-core> RW_CHROME=<path to chrome> node tests/browser/screen-scroll.browser.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { test, counts, sharedScripts } = require('./_lib.js');

const css = ['rw.css', 'screen.css'].map((f) => fs.readFileSync(path.join(__dirname, '../../public/css', f), 'utf8')).join('\n');
const row = (n) => '<tr><td>' + n + '</td>' + Array.from({ length: 24 }, (_, i) => '<td style="min-width:90px">c' + i + '</td>').join('') + '</tr>';
const html = '<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark">'
	+ '<div class="dock-body" data-dock="laps" style="width:600px;height:320px"><div class="sheet-wrap" data-window="laps"><table class="sheet">'
	+ '<thead><tr><th>Lap</th>' + Array.from({ length: 24 }, (_, i) => '<th>h' + i + '</th>').join('') + '</tr></thead><tbody>'
	+ Array.from({ length: 80 }, (_, i) => row(i + 1)).join('') + '</tbody></table></div><p class="hint">Legend. '.repeat(1) + 'x</p></div></div></body>';

(async () => {
	const browser = await chromium.launch({ executablePath: process.env.RW_CHROME || undefined });
	const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
	page.on('pageerror', (e) => { console.error('page error: ' + e.message); process.exitCode = 1; });
	await page.setContent(html);
	const wrap = () => page.evaluate(() => { const w = document.querySelector('.sheet-wrap'); return { x: w.scrollLeft, y: w.scrollTop, ch: w.clientHeight, sh: w.scrollHeight, cw: w.clientWidth, sw: w.scrollWidth, body: document.querySelector('.dock-body').scrollLeft }; });
	const over = async (dx, dy) => {
		const b = await page.locator('.sheet-wrap').boundingBox();
		await page.mouse.move(b.x + 200, b.y + 120);
		await page.mouse.wheel(dx, dy);
		// A wheel scrolls with an animation whose length depends on how busy the machine is: wait until the offsets stop moving.
		await page.evaluate(() => new Promise((done) => {
			const w = document.querySelector('.sheet-wrap');
			let last = null, still = 0;
			const tick = () => {
				const cur = w.scrollLeft + ',' + w.scrollTop;
				still = cur === last ? still + 1 : 0;
				last = cur;
				if (still >= 8) { done(); } else { requestAnimationFrame(tick); }
			};
			requestAnimationFrame(tick);
		}));
	};
	const reset = () => page.evaluate(() => { const w = document.querySelector('.sheet-wrap'); w.scrollLeft = 0; w.scrollTop = 0; });

	await test('the lap list is one scroller: wider and taller than its box, the window itself not scrolling sideways', async () => {
		const m = await wrap();
		assert(m.sw > m.cw && m.sh > m.ch, JSON.stringify(m));
		assert(m.ch <= 320, 'the table is as tall as the window, not its whole length: ' + m.ch);
	});
	await test('a sideways wheel moves the table', async () => {
		await reset(); await over(200, 0);
		const m = await wrap();
		assert(m.x > 0 && m.body === 0, JSON.stringify(m));
	});
	await test('a trackpad swipe with a little vertical noise still moves it sideways', async () => {
		await reset(); await over(120, 6);
		assert((await wrap()).x > 0);
	});
	await test('a vertical wheel still scrolls it', async () => {
		await reset(); await over(0, 200);
		assert((await wrap()).y > 0);
	});
	await test('the header row stays at the top of the table while it scrolls', async () => {
		await reset(); await over(0, 300);
		const d = await page.evaluate(() => document.querySelector('.sheet-wrap thead th').getBoundingClientRect().top - document.querySelector('.sheet-wrap').getBoundingClientRect().top);
		assert(d >= -1 && d <= 3, 'header offset ' + d);
	});

	// The Summary cards at stress text (the longest headlines each card shows), in docks of several widths.
	const cards = '<div class="dock-body" id="cards" style="height:600px">'
		+ '<div class="readout panels" id="readout">'
		+ '<div class="pn race"><div class="lbl">Race</div><div class="big">15:49:27<small>to go</small></div><div class="subs">lap 41 / ~181</div></div>'
		+ '<div class="pn stops"><div class="lbl">Stops</div><div class="big">PIT IN 11<small>laps</small></div><div class="subs">window laps 43-52</div></div>'
		+ '<div class="pn fuel"><div class="lbl">Fuel</div><div class="big"><span class="band">-138.7 L</span><span class="band res">-11.8 laps</span></div><div class="subs">jugs end 19.1</div></div>'
		+ '<div class="pn drv"><div class="lbl">Driver</div><div class="big">12:06:42<small>/ 3:00</small></div><div class="subs">Cody</div></div>'
		+ '<div class="pn pace"><div class="lbl">Pace</div><div class="big">12:31.403</div><div class="subs">avg green</div></div>'
		+ '<div class="pn gaps"><div class="lbl">Gaps</div><div class="big">P21<small>of 32</small></div><div class="subs">ahead #25</div></div>'
		+ '</div></div>';
	await page.setContent('<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark">' + cards + '</div></body>');
	const overflows = (w) => page.evaluate((width) => {
		document.getElementById('cards').style.width = width + 'px';
		const bad = [];
		document.querySelectorAll('#readout > .pn').forEach((pn) => {
			const pr = pn.getBoundingClientRect();
			pn.querySelectorAll('*').forEach((e) => { const r = e.getBoundingClientRect(); if (r.width && r.right > pr.right - 3) { bad.push(pn.className + ' > ' + (e.className || e.tagName) + ' +' + Math.round(r.right - pr.right)); } });
		});
		return bad;
	}, w);
	for (const w of [1400, 1000, 700, 420, 300]) {
		await test('card headlines stay inside their cards in a ' + w + ' px window', async () => {
			assert.deepStrictEqual(await overflows(w), []);
		});
	}
	await test('cards wrap to a second row in a narrow window instead of squeezing', async () => {
		await overflows(420);
		const tops = await page.evaluate(() => [...document.querySelectorAll('#readout > .pn')].map((e) => Math.round(e.getBoundingClientRect().top)));
		assert(new Set(tops).size > 1, tops.join(','));
		await overflows(1400);
		const wide = await page.evaluate(() => new Set([...document.querySelectorAll('#readout > .pn')].map((e) => Math.round(e.getBoundingClientRect().top))).size);
		assert.strictEqual(wide, 1, 'six cards fit in one row at 1400 px');
	});
	// The longest figure lines each card draws (kv() markup): no number is ever cut short, at the narrowest card the grid makes.
	const kv = (k, v) => '<span class="kv">' + (k ? '<span class="k">' + k + '</span> ' : '') + '<span class="v">' + v + '</span></span>';
	const ln = (...xs) => '<div class="ln">' + xs.join('') + '</div>';
	const subs = (...ls) => '<div class="subs">' + ls.join('') + '</div>';
	const real = '<div class="readout panels" id="readout">'
		+ '<div class="pn race"><div class="lbl">Race</div><div class="big">15:49:27<small>to go</small></div>' + subs(ln(kv('lap', '141 / ~181')), ln(kv('laps left', '139.6', true))) + '</div>'
		+ '<div class="pn stops"><div class="lbl">Stops</div><div class="big">PIT IN 11<small>laps</small></div>' + subs(ln(kv('', 'L143–152'), '<span class="stop-time">~18:02–18:27 CST</span>'), ln('<span class="stop-closes">closes in 24:09</span>', kv('left', '4 (rules 5)', true))) + '</div>'
		+ '<div class="pn fuel"><div class="lbl">Fuel</div><div class="big"><span class="band">-138.7 L</span><span class="band res">-11.8 laps</span></div>' + subs(ln(kv('L/lap meas', '3.18'), kv('dash', '2.67')), ln(kv('jugs full', '13 (12.7)'), '<span> · </span>', kv('end', '19.1'))) + '</div>'
		+ '<div class="pn drv"><div class="lbl">Driver</div><div class="big">change?</div>' + subs(ln('<span>pit L163 · Max stayed? 1:38</span>'), ln('<a class="set-fill" href="#">set driver</a>')) + '</div>'
		+ '<div class="pn pace"><div class="lbl">Pace</div><div class="big">12:31.403</div>' + subs(ln(kv('avg', '2:29.140'), kv('best', '2:25.406')), ln(kv('stint', '0:44:14'))) + '</div>'
		+ '<div class="pn tires"><div class="lbl">Tires</div><div class="big">144<small>laps</small></div>' + subs(ln(kv('', '979-T25'), '<span> · Bridgestone</span>'), ln('<span>this race 142 laps</span>')) + '</div>'
		+ '<div class="pn gaps"><div class="lbl">Gaps</div><div class="big">P21<small>of 32</small></div>' + subs(ln('<span class="k">▲</span>', '<span class="who">#314</span>', '<span class="v">105.3 s</span>', '<span class="good">+1.5/lap</span>'), ln('<span class="k">▼</span>', '<span class="who">#117</span>', '<span class="v">104.2 s</span>', '<span class="bad">+13.5/lap</span>')) + '</div>'
		+ '</div>';
	await page.setContent('<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark"><div class="dock-body" id="cards" style="height:600px">' + real + '</div></div></body>');
	for (const w of [1600, 1280, 1100]) {
		await test('no figure in the Summary cards is clipped in a ' + w + ' px window', async () => {
			const clipped = await page.evaluate((width) => {
				document.getElementById('cards').style.width = width + 'px';
				return [...document.querySelectorAll('#readout .subs *')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.closest('.pn').className + ': ' + e.textContent);
			}, w);
			assert.deepStrictEqual(clipped, []);
		});
	}
	await test('seven Summary cards share one row in a 1280 px window', async () => {
		const tops = await page.evaluate(() => { document.getElementById('cards').style.width = '1280px'; return [...document.querySelectorAll('#readout > .pn')].map((e) => Math.round(e.getBoundingClientRect().top)); });
		assert.strictEqual(tops.length, 7);
		assert.strictEqual(new Set(tops).size, 1, tops.join(','));
	});

	// The Timeline: nothing it draws (the flag spans, the live-flag stripe included) reaches outside the bar's own height.
	const flags = '<div class="dock-body hdr" id="tl" style="width:900px"><div class="tl"><div class="race-bar"><div class="race-track">'
		+ '<div class="race-flag yellow" style="left:20%;width:10%"></div><div class="race-flag yellow now" style="left:40%;width:25%"></div><div class="race-flag red now" style="left:70%;width:5%"></div>'
		+ '</div></div></div></div>';
	await page.setContent('<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark">' + flags + '</div></body>');
	await test('the Timeline\'s flag spans, live ones included, stay within the bar', async () => {
		const out = await page.evaluate(() => {
			const t = document.querySelector('.race-track').getBoundingClientRect();
			return [...document.querySelectorAll('.race-flag')].map((e) => [e.className, e.getBoundingClientRect()]).filter(([, r]) => r.top < t.top - 1 || r.bottom > t.bottom + 1).map(([c, r]) => c + ' ' + Math.round(r.top - t.top) + '..' + Math.round(r.bottom - t.bottom));
		});
		assert.deepStrictEqual(out, []);
	});

	// The pace chips in Battle and Cars closing at their longest text: on one line and whole in any window width (the Battle table and the closing list scroll sideways), never cut.
	const chip = (level, text) => '<span class="pace-chip pace-' + level + '" title="detail">' + text + '</span>';
	const longest = '\u25b2 12.8 s/lap faster \u2197 \u00b7 catches us L174';
	const chips = '<div class="dock-body" id="chips" style="height:400px"><div class="competitor-window" data-window="battle"><div class="cw-body">'
		+ '<div class="table-scroll"><table class="grid battle-table"><tbody><tr><td class="mono">#314 GTO</td><td class="num mono">+105.3</td><td class="pace-cell">' + chip('bad', longest) + '</td><td class="num">2:26.6</td></tr></tbody></table></div>'
		+ '<ul class="closing-list"><li class="closing-row closing-red"><strong class="mono">#282</strong><span class="muted">GTO</span><span class="mono">132 s</span><span class="closing-chip">' + chip('bad', longest) + '</span></li></ul>'
		+ '</div></div></div>';
	await page.setContent('<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark">' + chips + '</div></body>');
	for (const w of [1100, 600, 380]) {
		await test('no pace chip is clipped in a ' + w + ' px window', async () => {
			const clipped = await page.evaluate((width) => {
				document.getElementById('chips').style.width = width + 'px';
				const bad = [];
				document.querySelectorAll('.pace-chip').forEach((e) => {
					if (e.scrollWidth > e.clientWidth + 1) { bad.push('overflows itself: ' + e.textContent); }
					// One line, trend arrow and all: a chip taller than a line has wrapped.
					const line = parseFloat(getComputedStyle(e).lineHeight);
					if (e.getBoundingClientRect().height > line * 1.5) { bad.push('wrapped: ' + e.textContent); }
					// In the closing list a chip wider than the window scrolls with the list, which must reach it.
					const list = e.closest('.closing-list');
					if (list && list.scrollWidth + 1 < e.getBoundingClientRect().right - list.getBoundingClientRect().left) { bad.push('out of reach: ' + e.textContent); }
				});
				return bad;
			}, w);
			assert.deepStrictEqual(clipped, []);
		});
	}

	// A map sits in the middle of the room its window has left, tall and narrow or short and wide: the stage ends where
	// the lane line begins, and the drawn outline is centred in it.
	const draw = fs.readFileSync(path.join(__dirname, '../../public/js/track-map-draw.js'), 'utf8');
	for (const [w, h] of [[360, 800], [1000, 300]]) {
		await test('the track map is centred in the free room of a ' + w + ' x ' + h + ' window', async () => {
			await page.setContent('<!doctype html><style>' + css + '</style><body class="screen-page"><div class="dockview-theme-dark"><div class="dock-body" style="width:' + w + 'px;height:' + h + 'px">'
				+ '<details class="track-map" open data-window="track-map"><summary class="tm-head"><h2>Track map</h2></summary>'
				+ '<div class="tm-bar"><div class="tm-classes"><button class="btn btn-small">ALL</button><button class="btn btn-small">GTO</button></div></div>'
				+ '<div class="tm-stage"><svg class="tm-svg"></svg></div><p class="tm-lane muted small">Pit lane: #10 exiting.</p>'
				+ '<div class="rw-help-src" hidden data-help="k"><div class="rw-help-body"><p>' + 'Long help text. '.repeat(80) + '</p></div></div></details></div></div></body>');
			await sharedScripts(page, path.join(__dirname, '../..'));
			await page.addScriptTag({ content: draw });
			await page.evaluate(() => {
				const d = document.querySelector('details.track-map'), svg = d.querySelector('.tm-svg');
				window.TrackMapDraw.drawRoad(svg, { pts: [[0, 0], [400, 0], [400, 100], [0, 100]] });
				window.TrackMapDraw.fitStage(d, d.querySelector('.tm-stage'), 80, () => true);
			});
			await page.waitForTimeout(200);
			const m = await page.evaluate(() => {
				const stage = document.querySelector('.tm-stage').getBoundingClientRect(), svg = document.querySelector('.tm-svg').getBoundingClientRect();
				const lane = document.querySelector('.tm-lane').getBoundingClientRect(), laneEnd = lane.bottom, host = document.querySelector('.dock-body').getBoundingClientRect();
				const vb = document.querySelector('.tm-svg').viewBox.baseVal, sc = Math.min(svg.width / vb.width, svg.height / vb.height);
				const drawnTop = svg.top + (svg.height - vb.height * sc) / 2, drawnBottom = drawnTop + vb.height * sc;
				return { laneEnd, stageBottom: stage.bottom, laneTop: lane.top, hostBottom: host.bottom, above: drawnTop - stage.top, below: stage.bottom - drawnBottom };
			});
			assert(m.laneEnd <= m.hostBottom + 1, 'the lane line is inside the window, so the stage did not take more than its room: ' + JSON.stringify(m));
			assert(Math.abs(m.above - m.below) < 3, 'equal room above and below the outline: ' + JSON.stringify(m));
		});
	}
	await browser.close();
	console.log(counts.passed + ' passed');
})();
