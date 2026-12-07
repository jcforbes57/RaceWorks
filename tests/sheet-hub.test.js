// Tests for public/js/sheet-hub.js: the in-page bus (topics, last values). Run: node tests/sheet-hub.test.js
const assert = require('assert');
const H = require('../public/js/sheet-hub.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}

test('a subscriber gets the last value at once, then every publish; off() stops it', () => {
	const hub = H.create({ key: 'p1' });
	hub.publish('sheet', { n: 1 });
	const seen = [];
	const off = hub.on('sheet', (v) => seen.push(v.n));
	hub.publish('sheet', { n: 2 });
	off();
	hub.publish('sheet', { n: 3 });
	assert.deepStrictEqual(seen, [1, 2]);
	assert.deepStrictEqual(hub.get('sheet'), { n: 3 });
	assert.strictEqual(hub.get('nothing'), undefined);
});

test('a subscriber that throws does not stop the others', () => {
	const hub = H.create({ key: 'p1' });
	const seen = [];
	hub.on('t', () => { throw new Error('boom'); });
	hub.on('t', (v) => seen.push(v));
	hub.publish('t', 5);
	assert.deepStrictEqual(seen, [5]);
});

test('one hub per sheet per page; another sheet has its own', () => {
	assert.strictEqual(H.forSheet('a'), H.forSheet('a'));
	assert.notStrictEqual(H.forSheet('a'), H.forSheet('b'));
	H.forSheet('a').publish('x', 1);
	assert.strictEqual(H.forSheet('b').get('x'), undefined);
});

test('nothing crosses tabs: no channel, no lock, no leader (every tab polls and connects for itself)', () => {
	const hub = H.create({ key: 'p1' });
	assert.deepStrictEqual(Object.keys(hub).sort(), ['get', 'on', 'publish']);
	const src = require('fs').readFileSync(require.resolve('../public/js/sheet-hub.js'), 'utf8');
	assert.ok(!/BroadcastChannel|navigator\.locks/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')), 'no cross-tab code');
});

console.log(passed + ' passed');
