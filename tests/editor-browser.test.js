// Browser test for the sector and corner editor (public/js/track-sectors-editor.js) with the COTA outline and its
// predicted corners, in headless Chromium. Needs playwright-core and a Chrome binary:
//   RW_CHROME=/path/to/chrome node tests/editor-browser.test.js   (NODE_PATH may point at playwright-core)
// Without them it prints SKIP and passes. The page is the editor's markup from templates/tracks/sectors.php with a stub RW.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
let chromium = null;
try { chromium = require('playwright-core').chromium; } catch (e) { /* not installed */ }
const exe = process.env.RW_CHROME;
if (!chromium || !exe) { console.log('SKIP editor browser tests (set RW_CHROME and make playwright-core resolvable)'); process.exit(0); }

const root = path.join(__dirname, '..');
const outline = JSON.parse(fs.readFileSync(path.join(root, 'src/tracks/cota.json'), 'utf8')).outline;
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/cota-corners.json'), 'utf8'));
const doc = { outline: outline, boundaries: [], sectors: [], corners: [], version: 'v1',
	predicted_corners: fixture.corners.map((c) => ({ number: c.number, name: null, predicted: true, confirmed: false, lat: c.lat, lon: c.lon, distance_m: c.distance_m, frac: c.frac, turn_deg: c.turn_deg })) };

const html = `<!doctype html><meta charset="utf-8"><body>
<div class="sector-editor" id="sector-editor" data-url="/doc" data-save="/save">
 <div class="se-tools"><button data-tool="select" aria-pressed="true">s</button><button data-tool="sector">l</button><button data-tool="corner">c</button><span id="se-hint"></span></div>
 <div class="tm-stage se-stage" style="width:900px;height:700px"><svg class="tm-svg se-svg" style="width:900px;height:700px" hidden></svg><p id="se-empty"></p></div>
 <span id="se-status"></span><button id="se-save" disabled>Save</button><div id="se-summary"></div>
 <table id="se-sectors"><tbody></tbody></table><p id="se-sectors-empty"></p><div id="se-bounds"></div>
 <div id="se-suggested-box" hidden><div id="se-suggested"></div></div><div id="se-corners"></div>
</div>
<script>
window.RW = { getJSON: function () { return Promise.resolve(${JSON.stringify(doc)}); }, postJSON: function (u, b) { window.posted = b; return Promise.resolve(Object.assign({}, ${JSON.stringify(doc)}, { corners: [] })); },
  uuid: (function () { var n = 0; return function () { n++; return '00000000-0000-4000-8000-' + ('000000000000' + n).slice(-12); }; }()) };
</script>
${['rw-dom', 'track-map-core', 'track-map-draw', 'track-sectors-core', 'track-sectors-editor'].map((f) => `<script src="file://${root}/public/js/${f}.js"></script>`).join('\n')}`;
const page = path.join(os.tmpdir(), 'rw-editor-test-' + process.pid + '.html');
fs.writeFileSync(page, html);

(async () => {
	const b = await chromium.launch({ executablePath: exe });
	let failed = 0, passed = 0;
	async function test(name, fn) {
		const p = await b.newPage({ viewport: { width: 1200, height: 900 } });
		await p.goto('file://' + page);
		await p.waitForSelector('.se-suggest');
		try { await fn(p); passed++; } catch (e) { failed++; console.error('FAIL ' + name + '\n  ' + e.message); }
		await p.close();
	}
	const numbers = (p) => p.evaluate(() => [...document.querySelectorAll('#se-corners .se-row input[type=number]')].map((i) => Number(i.value)).sort((a, b) => a - b));
	const confirmed = (p) => p.evaluate(() => [...document.querySelectorAll('#se-corners .se-row input[type=checkbox]')].map((i) => i.checked));
	async function clickRing(p, n) {
		const bb = await p.locator('.se-suggest[data-number="' + n + '"] .se-ring').boundingBox();
		await p.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
	}

	await test('a real click on a suggested ring accepts it, unconfirmed, with its own number', async (p) => {
		await clickRing(p, 5);
		assert.deepStrictEqual(await numbers(p), [5]);
		assert.deepStrictEqual(await confirmed(p), [false]);
		assert.strictEqual(await p.locator('.se-suggest').count(), fixture.corners.length - 1);
	});

	await test('a corner placed by hand while suggestions show is numbered after them, and Accept all renumbers nothing', async (p) => {
		await p.click('button[data-tool=corner]');
		const bb = await p.locator('.se-svg').boundingBox();
		const ring = await p.locator('.se-suggest[data-number="3"] .se-ring').boundingBox();
		await p.mouse.click(ring.x + ring.width / 2 + 40, ring.y + ring.height / 2);   // on the road near T3? snap goes to the outline
		assert.deepStrictEqual(await numbers(p), [fixture.corners.length + 1]);
		await p.click('#se-suggested >> text=/Accept all/i');
		assert.deepStrictEqual(await numbers(p), Array.from({ length: fixture.corners.length + 1 }, (_, i) => i + 1));
		await p.click('#se-save');
		await p.waitForFunction(() => window.posted);
		const posted = await p.evaluate(() => window.posted.corners.map((c) => [c.number, c.confirmed]));
		assert.ok(posted.every((c) => c[1] === false), 'nothing accepted is confirmed');
	});

	await b.close();
	fs.unlinkSync(page);
	console.log(passed + ' passed' + (failed ? ', ' + failed + ' FAILED' : ''));
	process.exitCode = failed ? 1 : 0;
})();
