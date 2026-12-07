// Tests for public/js/list-core.js: scroll or swipe, what a swipe does on
// release, which bulk actions select mode offers, where a dragged row lands.
// Run: node tests/list-core.test.js
const assert = require('assert');
const L = require('../public/js/list-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const W = 390;   // a phone's row width
const both = { right: { count: 1, undo: true }, left: { count: 1, undo: false } };
const swipe = (dx, ms, sides) => L.swipeOutcome(Object.assign({ dx: dx, width: W, ms: ms }, sides || both));

test('a small movement decides nothing; then the larger direction wins', () => {
	assert.strictEqual(L.axis(9, 0), null);
	assert.strictEqual(L.axis(-9, 9), null);
	assert.strictEqual(L.axis(10, 3), 'x');
	assert.strictEqual(L.axis(-12, 11), 'x');
	assert.strictEqual(L.axis(4, 10), 'y');
	assert.strictEqual(L.axis(10, 10), 'y', 'a diagonal scrolls: the page wins a tie');
});

test('a touch near either side edge is the browser\'s Back swipe', () => {
	assert.strictEqual(L.atEdge(10, W), true);
	assert.strictEqual(L.atEdge(W - 10, W), true);
	assert.strictEqual(L.atEdge(L.T.EDGE_PX, W), false);
	assert.strictEqual(L.atEdge(200, W), false);
});

test('a short swipe does nothing; past a quarter it shows that side\'s actions', () => {
	assert.deepStrictEqual(swipe(90, 500), { kind: 'none', side: 'right' });
	assert.deepStrictEqual(swipe(100, 500), { kind: 'reveal', side: 'right' });
	assert.deepStrictEqual(swipe(-100, 500), { kind: 'reveal', side: 'left' });
});

test('a full swipe runs an action that can be undone, and only shows one that can\'t', () => {
	assert.deepStrictEqual(swipe(240, 500), { kind: 'run', side: 'right' });
	assert.deepStrictEqual(swipe(-300, 500), { kind: 'reveal', side: 'left' }, 'Delete asks first, whatever the swipe');
});

test('a quick flick counts as a full swipe once it covers almost half the row', () => {
	assert.deepStrictEqual(swipe(180, 100), { kind: 'run', side: 'right' }, '46%, fast');
	assert.deepStrictEqual(swipe(104, 36), { kind: 'reveal', side: 'right' }, 'a short fast flick (27%) only shows the actions');
	assert.deepStrictEqual(swipe(170, 100), { kind: 'reveal', side: 'right' }, '44%, fast');
	assert.deepStrictEqual(swipe(180, 400), { kind: 'reveal', side: 'right' }, '46%, slow');
	assert.deepStrictEqual(swipe(60, 20), { kind: 'none', side: 'right' });
});

test('a side with no actions does nothing', () => {
	assert.deepStrictEqual(swipe(-300, 500, { right: { count: 1, undo: true }, left: { count: 0, undo: false } }), { kind: 'none', side: 'left' });
	assert.deepStrictEqual(L.swipeOutcome({ dx: 300, width: 0, ms: 100, right: { count: 1, undo: true } }).kind, 'none', 'a row with no width yet');
});

test('select mode offers what every selected row allows, in the list\'s order', () => {
	const list = ['done', 'undone', 'delete'];
	assert.deepStrictEqual(L.bulkOffer(list, [['done', 'delete'], ['done', 'delete']]), ['done', 'delete']);
	assert.deepStrictEqual(L.bulkOffer(list, [['done', 'delete'], ['undone', 'delete']]), ['delete'], 'done and not-done rows together: only Delete');
	assert.deepStrictEqual(L.bulkOffer(list, []), [], 'nothing selected, nothing offered');
	assert.deepStrictEqual(L.bulkOffer(['retire'], [['retire', 'other']]), ['retire'], 'only the list\'s actions');
});

test('a dragged row lands before the first row whose middle is below the finger', () => {
	const mids = [100, 150, 200];
	assert.strictEqual(L.dropBefore(mids, 90), 0);
	assert.strictEqual(L.dropBefore(mids, 100), 1, 'exactly on a middle goes after it');
	assert.strictEqual(L.dropBefore(mids, 175), 2);
	assert.strictEqual(L.dropBefore(mids, 250), -1, 'below them all: after the last');
	assert.strictEqual(L.dropBefore([], 10), -1);
});

console.log(passed + ' passed');
