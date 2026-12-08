// Tests for public/js/overlay-map.js (the stream overlay's map). Run: node tests/overlay-map.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const T = require('../public/js/track-map-core.js');

// The module reads its collaborators from the page's globals; a recording stand-in for map-anim.js.
const calls = [];
global.window = {
	MapAnimCore: {},
	MapAnim: {
		create() {
			return {
				setTrack: (t) => calls.push(['setTrack', t]),
				place: (k, spec) => { calls.push(['place', k, spec]); return [100, 50]; },
				bind: (k, g) => calls.push(['bind', k, g]),
				sweep: () => calls.push(['sweep'])
			};
		}
	}
};
const OM = require('../public/js/overlay-map.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' expected ' + b + ' ±' + tol + ', got ' + a); }

// A 2 km x 1 km loop near COTA's latitude.
const lat0 = 30.13, lon0 = -97.63, dLat = 0.009, dLon = 0.018 / Math.cos(lat0 * Math.PI / 180) * 0.5;
const outline = [[lat0, lon0], [lat0, lon0 + dLon], [lat0 + dLat, lon0 + dLon], [lat0 + dLat, lon0]];
const track = T.build(outline);

test('the files are the four the bridge serves, in load order, and exist', () => {
	assert.deepStrictEqual(OM.FILES, ['track-map-core.js', 'map-anim-core.js', 'map-anim.js', 'overlay-map.js']);
	OM.FILES.forEach((f) => assert.ok(fs.existsSync(path.join(__dirname, '../public/js', f)), f));
});

test('the interface number is 1, spelled "API: 1" in the source (the bridge checks the text)', () => {
	assert.strictEqual(OM.API, 1);
	assert.ok(/\bAPI:\s*1\b/.test(fs.readFileSync(path.join(__dirname, '../public/js/overlay-map.js'), 'utf8')));
});

test('the outline fits the box with its padding, centred', () => {
	const f = OM.fit(track, 400, 240, 16);
	const px = track.pts.map(f.px);
	const xs = px.map((p) => p[0]), ys = px.map((p) => p[1]);
	assert.ok(Math.min(...xs) >= 16 - 1e-6 && Math.max(...xs) <= 384 + 1e-6);
	assert.ok(Math.min(...ys) >= 16 - 1e-6 && Math.max(...ys) <= 224 + 1e-6);
	near((Math.min(...xs) + Math.max(...xs)) / 2, 200, 1e-6);
	near((Math.min(...ys) + Math.max(...ys)) / 2, 120, 1e-6);
	const tight = Math.abs(Math.min(...xs) - 16) < 1e-6 || Math.abs(Math.min(...ys) - 16) < 1e-6;
	assert.ok(tight, 'one axis fills the box');
});

test('north is up, east is right, at the same scale as the lat/lon projection the overlay always drew', () => {
	const f = OM.fit(track, 370, 190, 8);
	const k = Math.cos(outline[0][0] * Math.PI / 180);
	// the old drawing: x = lon * k, y = -lat, fitted into the box
	const P = outline.map((p) => [p[1] * k, -p[0]]);
	const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
	const x0 = Math.min(...xs), y0 = Math.min(...ys), sx = Math.max(...xs) - x0, sy = Math.max(...ys) - y0;
	const sc = Math.min(354 / sx, 174 / sy), ox = (370 - sx * sc) / 2, oy = (190 - sy * sc) / 2;
	const old = (p) => [ox + (p[0] - x0) * sc, oy + (p[1] - y0) * sc];
	const mid = [lat0 + dLat * 0.3, lon0 + dLon * 0.7];
	const a = f.px(T.toXY(track, mid[0], mid[1])), b = old([mid[1] * k, -mid[0]]);
	near(a[0], b[0], 0.05); near(a[1], b[1], 0.05);
});

test('markup: outline twice (shadow under the line), start/finish, the options as given', () => {
	const svg = OM.markup(track, 370, 190, { stroke: '#abc', under: '#123', width: 4, sf: '#2fb5ff' }, null);
	assert.ok(svg.startsWith('<svg width="370" height="190" viewBox="0 0 370 190">'));
	assert.strictEqual((svg.match(/<path /g) || []).length, 2);
	assert.ok(svg.includes('stroke="#123" stroke-width="8"') && svg.includes('stroke="#abc" stroke-width="4"'));
	assert.ok(svg.includes('fill="#2fb5ff"') && !svg.includes('om-car'));
});

test('markup: the dot is a black ring round the colour, in pixels, at the given place', () => {
	const f = OM.fit(track, 370, 190, 8);
	const svg = OM.markup(track, 370, 190, { dot: 8, dotColor: '#f60', pad: 8 }, [10, 20]);
	assert.ok(svg.includes('<g class="om-car" transform="translate(10.00 -20.00)">'));
	const r = [...svg.matchAll(/<circle r="([\d.]+)"/g)].map((m) => +m[1] * f.sc);
	near(r[0], 11, 0.05); near(r[1], 8, 0.05);
	assert.ok(svg.includes('fill="#f60"'));
});

test('draw: with an outline it places the car, draws, binds the mark and sweeps', () => {
	calls.length = 0;
	const el = { innerHTML: '', querySelector: (s) => (s === '.om-car' ? { mark: true } : null) };
	const om = OM.create();
	om.draw(el, { outline, car: { lat: lat0, lon: lon0 } }, 370, 190, {}, 88);
	assert.deepStrictEqual(calls.map((c) => c[0]), ['setTrack', 'place', 'bind', 'sweep']);
	assert.deepStrictEqual(calls[1].slice(1), ['car', { lat: lat0, lon: lon0, speedMph: 88 }]);
	assert.ok(el.innerHTML.includes('om-car'));
});

test('draw: the same outline again keeps the same track (the animation keeps the car)', () => {
	calls.length = 0;
	const om = OM.create(), el = { innerHTML: '', querySelector: () => null };
	om.draw(el, { outline, car: { lat: lat0, lon: lon0 } }, 370, 190, {}, 0);
	om.draw(el, { outline: outline.map((p) => p.slice()), car: { lat: lat0, lon: lon0 } }, 370, 190, {}, 0);
	const tracks = calls.filter((c) => c[0] === 'setTrack').map((c) => c[1]);
	assert.strictEqual(tracks[0], tracks[1]);
});

test('draw: no car, no dot and nothing placed; no outline, an empty box', () => {
	calls.length = 0;
	const om = OM.create(), el = { innerHTML: '', querySelector: () => null };
	om.draw(el, { outline, car: null }, 370, 190, {}, null);
	assert.ok(!calls.some((c) => c[0] === 'place') && !el.innerHTML.includes('om-car'));
	om.draw(el, { outline: [], car: null }, 370, 190, {}, null);
	assert.strictEqual(el.innerHTML, '<svg width="370" height="190"></svg>');
	om.draw(el, null, 5, 6, {}, null);
	assert.strictEqual(el.innerHTML, '<svg width="5" height="6"></svg>');
});

console.log(passed + ' passed');
