/*
 * The stream overlay's flag decision (public/js/overlay-common.js flagState):
 * every flag word Race Monitor and the FT200 can put in flag.official or
 * flag.local, read the way looks B and C show it. Run with:
 *
 *     node tests/overlay-flags.test.js
 *
 * The same words and order as FLAG_WORDS in podium-tap's overlay.py, and as
 * Live::FLAG_WORDS (tests/run.php checks those).
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0;
function test(name, fn) {
	try {
		fn();
		passed++;
	} catch (e) {
		console.error('FAIL: ' + name);
		console.error(e.message);
		process.exitCode = 1;
	}
}

/** overlay-common.js in a page with only what it reads at load: the URL and its boot block. */
function loadOverlay() {
	const win = {};
	win.window = win;
	const sandbox = {
		window: win,
		URLSearchParams,
		location: { search: '' },
		document: { getElementById: () => ({ textContent: '{}' }) }
	};
	vm.createContext(sandbox);
	const src = fs.readFileSync(path.join(__dirname, '../public/js/overlay-common.js'), 'utf8');
	vm.runInContext(src, sandbox);
	return win.RWOverlay;
}
const O = loadOverlay();
const state = (official, local) => O.flagState({ flag: { official: official, local: local || null, code35: false } });

test('the overlay module loads and exposes flagState', () => {
	assert.strictEqual(typeof O.flagState, 'function');
});

test('Checkered and Finish are the finish, never a red flag', () => {
	['Checkered', 'Finish', 'CHECKERED FLAG'].forEach((w) => {
		const s = state(w);
		assert.deepStrictEqual([s.kind, s.label, s.loud], ['checkered', 'CHECKERED', false], w);
	});
});

test('the FT200\'s Local Checkered (flag.local) is the finish, not a red flag', () => {
	const s = state('Green', 'Checkered');
	assert.deepStrictEqual([s.kind, s.label, s.loud], ['checkered', 'CHECKERED', false]);
});

test('Red is a loud red flag', () => {
	const s = state('Red');
	assert.deepStrictEqual([s.kind, s.label, s.loud], ['red', 'RED FLAG', true]);
	assert.strictEqual(state('Red Flag').kind, 'red');
});

test('every flag word that holds "red" without being a red flag reads as what it is', () => {
	['Checkered', 'Local Checkered', 'Checkered Flag'].forEach((w) => assert.strictEqual(state(w).kind, 'checkered', w));
});

test('red is a whole word: Cleared or Tired is no red flag, Red-flag and "RED" are', () => {
	['Cleared', 'Tired'].forEach((w) => assert.deepStrictEqual([state(w).kind, state(w).loud], ['none', false], w));
	['RED', 'Red-flag', 'Session red'].forEach((w) => assert.strictEqual(state(w).kind, 'red', w));
});

test('Code 60 is its own loud caution, labelled CODE 60', () => {
	['Code 60', 'code60', 'CODE-60'].forEach((w) => {
		const s = state(w);
		assert.deepStrictEqual([s.kind, s.label, s.loud], ['code60', 'CODE 60', true], w);
	});
});

test('the other words keep their kinds', () => {
	const kinds = { Green: 'green', Yellow: 'yellow', 'Full Course Yellow': 'yellow', FCY: 'yellow', 'Code 35': 'code35', Purple: 'code35', White: 'white' };
	Object.keys(kinds).forEach((w) => assert.strictEqual(state(w).kind, kinds[w], w));
	assert.strictEqual(state('').kind, 'none');
});

console.log(`${passed} passed`);
