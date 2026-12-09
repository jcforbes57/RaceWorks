// Tests for public/js/presence-core.js: who is on a run sheet, and what this tab says it is typing in.
// Run: node tests/presence-core.test.js
'use strict';
const assert = require('assert');
const P = require('../public/js/presence-core.js');

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e.stack || e.message)); process.exitCode = 1; }
}

const people = [
	{ name: 'Preston', me: true, editing: [{ window: 'laps', record: null }] },
	{ name: 'Cody', me: false, editing: [{ window: 'fuel-plan', record: null }] },
	{ name: 'Sam', me: false, editing: [] },
];

test('the header lists everyone on the sheet, me marked', () => {
	assert.strictEqual(P.header(people), 'Preston (you), Cody, Sam viewing');
	assert.strictEqual(P.header([people[1], people[0], people[2]]), 'Preston (you), Cody, Sam viewing', 'me first, whatever the order sent');
	assert.strictEqual(P.header([]), '');
});

test('a window shows the others typing in it, never me', () => {
	assert.deepStrictEqual(P.editingIn(people, 'fuel-plan'), ['Cody']);
	assert.deepStrictEqual(P.editingIn(people, 'laps'), []);
	assert.deepStrictEqual(P.editingIn(people, 'tires'), []);
});

test('typing is reported from the first keystroke in a focused window until a minute without one', () => {
	let now = 0;
	const t = P.tracker(() => now);
	t.focus('laps', 'lap-1');
	assert.strictEqual(t.param(), '', 'focus alone is not typing');
	t.typed();
	assert.strictEqual(t.param(), 'laps:lap-1');
	now = P.IDLE_MS - 1;
	assert.strictEqual(t.param(), 'laps:lap-1');
	now = P.IDLE_MS;
	assert.strictEqual(t.param(), '');
});

test('blur and a save end the typing', () => {
	let now = 0;
	const t = P.tracker(() => now);
	t.focus('fuel-plan');
	t.typed();
	assert.strictEqual(t.param(), 'fuel-plan');
	t.saved();
	assert.strictEqual(t.param(), '');
	t.typed();
	t.blur();
	assert.strictEqual(t.param(), '');
	t.typed();
	assert.strictEqual(t.param(), '', 'typing outside any window is not reported');
});

console.log(passed + ' presence-core tests passed');
