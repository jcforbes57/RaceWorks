'use strict';
// public/js/lap-sectors.js after a reload: it fetches the car's stored fixes, replays them into the tracker with the
// sheet's flags, and only then feeds live fixes. The page is faked just enough to run the script. Run: node tests/lap-sectors-reload.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const T = require('../public/js/track-map-core.js');
const LS = require('../public/js/lap-sectors-core.js');

let passed = 0;
async function test(name, fn) {
	try { await fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const deg = 1 / 111320;
const outline = [[0, 0], [0, 1000 * deg], [500 * deg, 1000 * deg], [500 * deg, 0]];
const track = T.build(outline);
const toLatLon = (frac) => {
	const m = (frac % 1) * track.length;
	const [x, y] = m < 1000 ? [m, 0] : m < 1500 ? [1000, m - 1000] : m < 2500 ? [1000 - (m - 1500), 500] : [0, 500 - (m - 2500)];
	return [y * deg, x * deg];   // build() lays lat as y, lon as x on the equator
};

/** Run lap-sectors.js against a fake page; returns the hooks it registered and the tracker it made. */
function load(fixesBody, marks, fail) {
	const calls = { fetched: [], tracker: null };
	const box = { getAttribute: () => '/strategy/p1/map.json', querySelector: () => null, offsetParent: {}, classList: { add() {}, remove() {}, toggle() {} } };
	let feed = null;
	const win = {
		TrackMapCore: T,
		LapSectors: Object.assign({}, LS, { createTracker: (f) => { calls.tracker = LS.createTracker(f); return calls.tracker; } }),
		RWMapFeed: { subscribe: (url, o) => { feed = o; }, poll() {} },
		RWLapClockMarks: marks,
		RWDom: require('../public/js/rw-dom.js'),
		RWTime: require('../public/js/rw-time.js')
	};
	const doc = { getElementById: (id) => (id === 'lap-clock' ? box : null), addEventListener() {}, hidden: false };
	const fetchStub = (url) => { calls.fetched.push(url); return fail ? Promise.reject(new Error('down')) : Promise.resolve({ ok: true, json: () => Promise.resolve(fixesBody) }); };
	new Function('window', 'document', 'fetch', fs.readFileSync(path.join(__dirname, '../public/js/lap-sectors.js'), 'utf8'))(win, doc, fetchStub);
	return { calls, onData: (d) => feed.onData(d, null) };
}

const map = (car) => ({ outline, sectors: { boundaries: [{ frac: 1 / 3 }, { frac: 2 / 3 }] }, corners: [], car });
const tick = () => new Promise((r) => setImmediate(r));

// 100 s laps at 30 m/s, one fix a second, from the line: the first lap is not seen from its start, so lap 1 is the first one kept.
const fixes = [];
for (let i = 0; i <= 330; i++) {
	const [lat, lon] = toLatLon((i * 30 / track.length) % 1);
	fixes.push([1_000_000 + i * 1000, lat, lon]);
}
const green = { laps: [], current: { group: 'green', pit: false } };

(async () => {
	await test('a reload asks for the stored fixes and learns the laps in them before taking a live fix', async () => {
		const page = load({ fixes: fixes.slice(0, 300) }, () => green);
		const liveFix = (i) => { const f = fixes[i]; return { lat: f[1], lon: f[2], utc: f[0], speed_mps: 30 }; };
		page.onData(map(liveFix(300)));
		assert.deepStrictEqual(page.calls.fetched, ['/strategy/p1/fixes.json']);
		assert.strictEqual(page.calls.tracker.laps().length, 0, 'nothing is fed while the stored fixes are on their way');
		await tick();
		assert.strictEqual(page.calls.tracker.laps().length, 1, 'the stored fixes hold one lap seen whole');
		page.onData(map(liveFix(300)));
		assert.strictEqual(page.calls.tracker.laps().length, 2, 'the live fix follows the stored ones: the next lap completes');
	});

	await test('a failed fetch leaves the page learning from live fixes alone', async () => {
		const page = load(null, () => green, true);
		const at = (i) => ({ lat: fixes[i][1], lon: fixes[i][2], utc: fixes[i][0], speed_mps: 30 });
		page.onData(map(at(0)));
		await tick();
		for (let i = 1; i <= 201; i++) { page.onData(map(at(i))); }
		assert.strictEqual(page.calls.fetched.length, 1, 'asked once');
		assert.strictEqual(page.calls.tracker.laps().length, 1, 'the lap run live is learned');
	});

	await test('the sheet not drawn yet: the replay waits for it (its laps say which were green)', async () => {
		let ready = null;
		const page = load({ fixes: fixes.slice(0, 300) }, () => ready);
		const f = fixes[300];
		page.onData(map({ lat: f[1], lon: f[2], utc: f[0], speed_mps: 30 }));
		await tick();
		assert.strictEqual(page.calls.tracker.laps().length, 0, 'held');
		ready = green;
		page.onData(map({ lat: f[1], lon: f[2], utc: f[0], speed_mps: 30 }));
		assert.strictEqual(page.calls.tracker.laps().length, 2, 'replayed once the sheet had drawn (one lap), then the live fix ended the next');
	});

	console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
})();
