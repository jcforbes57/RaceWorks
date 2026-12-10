// Browser test for RW.anchorOf (public/js/rw.js): the form an in-place reload keeps where it was on screen must be one
// that moves with the page's content. In headless Chromium, because only a real layout gives a closed <details>'s
// contents and a sticky bar their boxes. Needs playwright-core and a Chrome binary:
//   RW_CHROME=/path/to/chrome node tests/rw-anchor-browser.test.js   (NODE_PATH may point at playwright-core)
// Without them it prints SKIP and passes (RW_TEST_STRICT=1 makes that a failure).
'use strict';
const assert = require('assert');
const path = require('path');
let chromium = null;
try { chromium = require('playwright-core').chromium; } catch (e) { /* not installed */ }
const exe = process.env.RW_CHROME;
if (!chromium || !exe) { console.log('SKIP rw.js anchor browser tests (set RW_CHROME and make playwright-core resolvable)'); process.exit(0); }

const root = path.join(__dirname, '..');
const ROWS = Array.from({ length: 40 }, (_, i) => `<li style="height:40px"><form method="post" action="/jobs/j${i}/toggle"><button>tick ${i}</button></form></li>`).join('');

// A page like layout.php's: a sticky top bar holding the name menu (a closed <details> whose panel hangs below the
// bar), an optional second sticky bar, then a long list. extra: markup for the sticky bar under the top bar.
function page(menuPanelTop, extra) {
	return `<!doctype html><meta charset="utf-8"><body style="margin:0">
<div style="position:sticky;top:0;height:40px;background:#222;z-index:2">
 <details class="user-menu" style="position:relative;display:inline-block"><summary>Name</summary>
  <div style="position:absolute;left:0;top:${menuPanelTop}px"><form method="post" action="/logout"><button>Sign out</button></form></div>
 </details>
</div>
${extra || ''}
<div style="height:300px"></div>
<ul style="margin:0;padding:0;list-style:none">${ROWS}</ul>
<div style="height:1200px"></div>`;
}

(async () => {
	const b = await chromium.launch({ executablePath: exe });
	let failed = 0, passed = 0;
	async function test(name, fn) {
		const p = await b.newPage({ viewport: { width: 800, height: 600 } });
		try { await fn(p); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + e.message); }
		await p.close();
	}
	async function load(p, html) {
		await p.setContent(html);
		for (const f of ['nav-core', 'rw']) { await p.addScriptTag({ path: path.join(root, 'public/js', f + '.js') }); }
		// Row 20 sits 120 px down the window, so row 19 (the row above) is at 80.
		await p.evaluate(() => {
			const t = document.querySelector('form[action="/jobs/j20/toggle"]');
			window.scrollTo(0, window.scrollY + t.getBoundingClientRect().top - 120);
		});
	}
	// The anchor for a save of row 20, and the tops of the forms that could be picked.
	const anchorFor = (p, other) => p.evaluate((o) => {
		const top = (a) => { const f = document.querySelector('form[action="' + a + '"]'); return f.getClientRects().length ? Math.round(f.getBoundingClientRect().top) : null; };
		return { anchor: RW.anchorOf(document.querySelector('form[action="/jobs/j20/toggle"]')).key.action, rowAbove: top('/jobs/j19/toggle'), target: top('/jobs/j20/toggle'), other: top(o) };
	}, other);

	// A closed menu's form in the content, just above the saved row: Chrome still gives it a box there.
	async function menuAboveRow(p, open) {
		await p.evaluate((o) => {
			const d = document.querySelector('details.user-menu');
			d.open = o;
			d.querySelector('div').style.top = '0';
			const row = document.querySelector('form[action="/jobs/j20/toggle"]').closest('li');
			row.parentNode.insertBefore(Object.assign(document.createElement('li'), { style: 'height:20px' }), row).appendChild(d);
			window.scrollTo(0, window.scrollY + row.querySelector('form').getBoundingClientRect().top - 120);
		}, open);
	}

	await test('a form in a closed <details> is never the anchor, even nearer the saved row than the row above', async (p) => {
		await load(p, page(0));
		await menuAboveRow(p, false);
		const r = await anchorFor(p, '/logout');
		assert.ok(r.other !== null && r.other > r.rowAbove && r.other < r.target, 'the closed menu\'s form has a box between the row above and the saved row: ' + JSON.stringify(r));
		assert.strictEqual(r.anchor, '/jobs/j19/toggle');
	});

	await test('the name menu in the sticky top bar, closed, is never the anchor', async (p) => {
		await load(p, page(70));
		const r = await anchorFor(p, '/logout');
		assert.ok(r.other !== null && r.other > r.rowAbove && r.other < r.target, 'the closed menu\'s form has a box between the row above and the saved row: ' + JSON.stringify(r));
		assert.strictEqual(r.anchor, '/jobs/j19/toggle');
	});

	await test('a form in a sticky bar is never the anchor: it stays put when the content moves', async (p) => {
		await load(p, page(4, '<div style="position:sticky;top:40px;height:60px;padding-top:50px;box-sizing:border-box;background:#333;z-index:1"><form method="post" action="/pin"><button>Pin</button></form></div>'));
		const r = await anchorFor(p, '/pin');
		assert.ok(r.other !== null && r.other > r.rowAbove && r.other < r.target, 'the sticky bar\'s form sits between the row above and the saved row: ' + JSON.stringify(r));
		assert.strictEqual(r.anchor, '/jobs/j19/toggle');
	});

	await test('a form in an open menu that scrolls with the page can still be the anchor', async (p) => {
		await load(p, page(0));
		await menuAboveRow(p, true);
		const r = await anchorFor(p, '/logout');
		assert.ok(r.other > r.rowAbove && r.other < r.target, JSON.stringify(r));
		assert.strictEqual(r.anchor, '/logout');
	});

	await b.close();
	console.log(passed + ' passed' + (failed ? ', ' + failed + ' failed' : ''));
	if (failed) { process.exitCode = 1; }
})().catch((e) => { console.error('FAIL ' + (e.stack || e.message)); process.exit(1); });
