// Tests for public/js/track-sectors-core.js: the editor's sums. Run: node tests/track-sectors.test.js
const assert = require('assert');
const C = require('../public/js/track-sectors-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' expected ' + b + ' ±' + tol + ', got ' + a); }

test('N boundaries make N+1 sectors that add up to the lap, whatever order they were placed in', () => {
	const s = C.sectorsOf([0.66, 0.33], 5000);
	assert.strictEqual(s.length, 3);
	assert.deepStrictEqual(s.map((x) => x.n), [1, 2, 3]);
	near(s[0].lengthM, 1650, 1e-9);
	near(s[1].lengthM, 1650, 1e-9);
	near(s[2].lengthM, 1700, 1e-9);
	near(s.reduce((a, x) => a + x.lengthM, 0), 5000, 1e-9);
	near(s.reduce((a, x) => a + x.share, 0), 1, 1e-12);
	assert.strictEqual(s[0].startM, 0);
	assert.strictEqual(s[2].endM, 5000);
});

test('no boundaries: one sector, the whole lap', () => {
	const s = C.sectorsOf([], 5400);
	assert.deepStrictEqual(s.map((x) => [x.n, x.share, x.lengthM]), [[1, 1, 5400]]);
});

test('a boundary too close to the line or to another is refused, one just outside the gap is not', () => {
	const L = 5000, gap = C.MIN_GAP_M / L;
	assert.strictEqual(C.tooClose(gap / 2, [], L), true, 'at the line');
	assert.strictEqual(C.tooClose(1 - gap / 2, [], L), true, 'just before the line');
	assert.strictEqual(C.tooClose(0.5, [0.5 + gap / 2], L), true, 'on another');
	assert.strictEqual(C.tooClose(0.5, [0.5 + gap * 1.01], L), false);
	assert.strictEqual(C.tooClose(gap * 1.01, [], L), false);
	assert.strictEqual(C.tooClose(0.5, [], L), false);
});

test('corner numbers count up from one more than the highest, and gaps are not refilled', () => {
	assert.strictEqual(C.nextNumber([]), 1);
	assert.strictEqual(C.nextNumber([{ number: 1 }, { number: 2 }, { number: 5 }]), 6);
	assert.strictEqual(C.nextNumber([{ number: '3' }]), 4);
});

test('a corner number must be whole, 1 to 999 and not used by another corner', () => {
	const cs = [{ id: 'a', number: 1 }, { id: 'b', number: 2 }];
	assert.strictEqual(C.numberFree(cs, 3), true);
	assert.strictEqual(C.numberFree(cs, 2), false);
	assert.strictEqual(C.numberFree(cs, 2, 'b'), true, 'its own number');
	[0, -1, 1000, 1.5, 'x', ''].forEach((n) => assert.strictEqual(C.numberFree(cs, n), false, String(n)));
});

test('the payload is what the server reads: names blanked, numbers numeric, confirmed boolean', () => {
	const p = C.payload([{ id: 'x', name: null, lat: 1, lon: 2, frac: 0.4 }], [{ id: 'y', number: '4', name: undefined, lat: 3, lon: 4, confirmed: 1, frac: 0.1 }]);
	assert.deepStrictEqual(p, { last_sector_name: '', boundaries: [{ id: 'x', name: '', sector_name: '', lat: 1, lon: 2 }], corners: [{ id: 'y', number: 4, name: '', lat: 3, lon: 4, confirmed: true }] });
});

test('sector names go with the boundary that closes them, the last one on its own', () => {
	const p = C.payload([{ id: 'a', sectorName: 'Esses', lat: 1, lon: 2 }, { id: 'b', lat: 1, lon: 3 }], [], 'Back');
	assert.deepStrictEqual(p.boundaries.map((b) => b.sector_name), ['Esses', '']);
	assert.strictEqual(p.last_sector_name, 'Back');
});

test('the loaded version goes back with the payload, and is left out when there is none', () => {
	assert.strictEqual(C.payload([], [], [], 'abc').version, 'abc');
	assert.strictEqual('version' in C.payload([], [], []), false);
});

test('describe: metres and share of the lap', () => {
	assert.strictEqual(C.describe({ lengthM: 1088.4, share: 0.2005 }), '1,088 m · 20.1%');
});

console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
