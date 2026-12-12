// Browser test for the race report's sortable tables (public/js/report-chart.js setUpSort): the Pace table's headings
// sort the cars, best first then reversed, blanks always last, and Rank follows the column sorted on. In headless
// Chromium. Needs playwright-core and a Chrome binary:
//   RW_CHROME=/path/to/chrome node tests/report-sort-browser.test.js   (NODE_PATH may point at playwright-core)
// Without them it prints SKIP and passes (RW_TEST_STRICT=1 makes that a failure).
'use strict';
const assert = require('assert');
const H = require('./_harness.js');
const path = require('path');
let chromium = null;
try { chromium = require('playwright-core').chromium; } catch (e) { /* not installed */ }
const exe = process.env.RW_CHROME;
if (!chromium || !exe) { console.log('SKIP report sort browser tests (set RW_CHROME and make playwright-core resolvable)'); process.exit(0); }

const root = path.join(__dirname, '..');
// Cars as templates/reports/race.php writes them, in its order (best 10 average): [number, best, best10, median, green laps].
const CARS = [['979', 100500, 101000, 102000, 80], ['12', 100200, 101500, 101800, 95], ['7', 99900, 102000, 103000, 60], ['88', 101000, '', '', 3]];
const cell = (v) => `<td class="num" data-v="${v}">${v}</td>`;
const PAGE = `<!doctype html><meta charset="utf-8"><table class="grid compact" data-sortable id="rpt-pace">
<thead><tr><th class="num" data-rank>Rank</th><th data-sort="text">#</th><th class="num" data-sort="num" data-better="low">Best lap</th>
<th class="num" data-sort="num" data-better="low" aria-sort="ascending">Best 10 average</th><th class="num" data-sort="num" data-better="low">Median green</th>
<th class="num" data-sort="num" data-better="high">Green laps</th></tr></thead><tbody>
${CARS.map((c, i) => `<tr><td class="num">${i + 1}</td><td data-v="${c[0]}">${c[0]} <span>P${i + 1}</span></td>${cell(c[1])}${cell(c[2])}${cell(c[3])}${cell(c[4])}</tr>`).join('')}
</tbody></table>`;

(async () => {
	const b = await chromium.launch({ executablePath: exe });
	const p = await b.newPage();
	await p.setContent(PAGE);
	await p.addScriptTag({ path: path.join(root, 'public/js/report-chart.js') });
	const rows = () => p.$$eval('#rpt-pace tbody tr', (trs) => trs.map((tr) => tr.cells[0].textContent + ':' + tr.cells[1].getAttribute('data-v')));
	const sortOf = () => p.$$eval('#rpt-pace th', (ths) => ths.map((th) => th.getAttribute('aria-sort') || ''));
	const click = (n) => p.click(`#rpt-pace th:nth-child(${n}) button`);

	await H.test('the page comes sorted by best 10: its first click reverses it', async () => {
		await click(4);
		assert.deepStrictEqual(await rows(), ['3:7', '2:12', '1:979', '4:88']);
		assert.deepStrictEqual(await sortOf(), ['', '', '', 'descending', '', '']);
		await p.setContent(PAGE);
		await p.addScriptTag({ path: path.join(root, 'public/js/report-chart.js') });
	});

	await H.test('the headings that sort are buttons; Rank is not', async () => {
		assert.strictEqual(await p.$$eval('#rpt-pace th button.th-sort', (bs) => bs.length), 5);
		assert.strictEqual(await p.$eval('#rpt-pace th:nth-child(3) button', (bt) => bt.textContent), 'Best lap');
	});

	await H.test('a column sorts best first, and Rank follows it', async () => {
		await click(3);
		assert.deepStrictEqual(await rows(), ['1:7', '2:12', '3:979', '4:88']);
		assert.deepStrictEqual(await sortOf(), ['', '', 'ascending', '', '', '']);
	});

	await H.test('a second click reverses it; the ranks stay with their cars', async () => {
		await click(3);
		assert.deepStrictEqual(await rows(), ['4:88', '3:979', '2:12', '1:7']);
		assert.deepStrictEqual(await sortOf(), ['', '', 'descending', '', '', '']);
	});

	await H.test('a car with no value goes last either way', async () => {
		await click(5);
		assert.deepStrictEqual(await rows(), ['1:12', '2:979', '3:7', '4:88']);
		await click(5);
		assert.deepStrictEqual(await rows(), ['3:7', '2:979', '1:12', '4:88']);
	});

	await H.test('a column sorted before goes back to best first', async () => {
		await click(4);
		assert.deepStrictEqual(await rows(), ['1:979', '2:12', '3:7', '4:88']);
		await click(4);
		assert.deepStrictEqual(await rows(), ['3:7', '2:12', '1:979', '4:88']);
	});

	await H.test('more is better for lap counts: most green laps first', async () => {
		await click(6);
		assert.deepStrictEqual(await rows(), ['1:12', '2:979', '3:7', '4:88']);
		assert.deepStrictEqual(await sortOf(), ['', '', '', '', '', 'descending']);
	});

	await H.test('car numbers sort as numbers, and leave the ranks alone', async () => {
		await click(2);
		assert.deepStrictEqual(await rows(), ['3:7', '1:12', '4:88', '2:979']);
	});

	await b.close();
	await H.done('report sort browser tests');
})().catch((e) => { console.error('FAIL ' + (e.stack || e.message)); process.exit(1); });
