// Tests for public/js/card-links-core.js: every Summary card link goes to a window the control screen has.
// Run: node tests/card-links.test.js
const assert = require('assert');
const CL = require('../public/js/card-links-core.js');
const L = require('../public/js/screen-layouts.js');

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

// The windows the control screen can place: every window its layouts name.
const windows = new Set();
L.PRESETS.forEach((p) => p.steps.forEach((step) => windows.add(step[0])));

test('the card links name windows the control screen has', () => {
	Object.keys(CL.window).forEach((k) => assert.ok(windows.has(CL.window[k]), k + ' -> ' + CL.window[k] + ' is not a window'));
});

test('a link names a window, not a settings field, and the settings links name fields', () => {
	Object.keys(CL.field).forEach((k) => assert.ok(/^[a-z]+(_[a-z]+)+$/.test(CL.field[k]), k + ' is not a plan field name'));
	assert.ok(Object.keys(CL.window).length >= 12);
});

console.log(passed + ' passed');
