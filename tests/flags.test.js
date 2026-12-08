/*
 * The flag table (config/flags.json) and everything that reads it, against the golden vectors in
 * tests/fixtures/flag-vectors.json (tests/run.php runs the same file through the PHP readers).
 *
 *     node tests/flags.test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const F = require('../public/js/rw-flags.js');
const S = require('../public/js/strategy-engine.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/flag-vectors.json'), 'utf8'));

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

/** overlay-common.js in a page with only what it reads at load. */
function loadOverlay() {
	const win = { RWFlags: F };
	win.window = win;
	const sandbox = { window: win, URLSearchParams, location: { search: '' }, document: { getElementById: () => ({ textContent: '{}' }) } };
	vm.createContext(sandbox);
	vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/overlay-common.js'), 'utf8'), sandbox);
	return win.RWOverlay;
}
const O = loadOverlay();

test('every name in the vectors has its kind, caution and level', () => {
	V.names.forEach((v) => {
		assert.strictEqual(F.kind(v.name), v.kind, String(v.name));
		assert.strictEqual(F.isCaution(v.name), v.caution, String(v.name));
		assert.strictEqual(F.prop(F.kind(v.name), 'level'), v.level, String(v.name));
	});
});

test('the engine reads caution and band from the table', () => {
	V.names.forEach((v) => {
		assert.strictEqual(S.isCautionFlagText(v.name), v.caution, String(v.name));
		assert.strictEqual(S.liveFlagBand(v.name), v.kind === 'red' ? 'red' : v.caution ? 'yellow' : null, String(v.name));
	});
});

test('precedence: every decide vector', () => {
	V.decide.forEach((v) => {
		const d = F.decide({ official: v.official, ft200: v.ft200, code35: v.code35, officialFresh: v.officialFresh });
		assert.deepStrictEqual([d.kind, d.source], [v.kind, v.source], v.why);
	});
});

test('the overlay shows what the table decides: label, short and loud from the kind', () => {
	V.decide.forEach((v) => {
		const s = O.flagState({ flag: { official: v.official, local: v.ft200, code35: v.code35 } });
		if (!v.officialFresh) { return; }
		assert.strictEqual(s.kind, v.kind === null ? 'none' : v.kind, v.why);
		assert.strictEqual(s.loud, v.kind !== null && F.prop(v.kind, 'loud') === true, v.why);
	});
	const fin = O.flagState({ flag: { official: 'Checkered' } });
	assert.deepStrictEqual([fin.kind, fin.label, fin.short, fin.loud], ['checkered', 'CHECKERED', 'FINISH', false]);
	const c60 = O.flagState({ flag: { official: 'Code 60' } });
	assert.deepStrictEqual([c60.kind, c60.label, c60.loud], ['code60', 'CODE 60', true]);
	assert.strictEqual(O.flagState({ flag: { official: null, local: 'Yellow' } }).label, 'LOCAL YELLOW');
	assert.strictEqual(O.flagState({ flag: { official: 'Yellow', local: 'Yellow' } }).label, 'FULL COURSE YELLOW');
});

test('the run sheet\'s live flag letter: Code 60 and Purple are Y, red is R, the finish and black have none', () => {
	const L = (official, ft200) => F.letter({ official: official, ft200: ft200, code35: ft200 === 'purple' });
	assert.deepStrictEqual(['Code 60', 'Purple', 'Yellow', 'Code 35'].map((w) => L(w)), ['Y', 'Y', 'Y', 'Y']);
	assert.deepStrictEqual([L('Red'), L('Green'), L('Checkered'), L('Black'), L(null)], ['R', 'G', null, null, null]);
	assert.strictEqual(L(null, 'purple'), 'Y', 'the FT200\'s purple track flag with no official flag');
	assert.strictEqual(L('Green', 'purple'), 'Y', 'Code 35 over an official green');
	assert.strictEqual(L('Red', 'black'), 'R', 'red outranks black');
});

test('the table is complete: every kind has a label, a short, a level and words', () => {
	assert.deepStrictEqual(Object.keys(F.table.kinds).sort(), F.table.order.slice().sort());
	F.table.order.forEach((k) => {
		const d = F.table.kinds[k];
		assert.ok(d.label && d.short && d.level && d.words.length, k);
	});
});

test('the engine\'s checkered test is the table\'s: no checkered flag is a red flag or a caution', () => {
	['Checkered', 'Local Checkered', 'Finish'].forEach((w) => {
		assert.strictEqual(S.liveFlagBand(w), null, w);
		assert.strictEqual(S.isCautionFlagText(w), false, w);
	});
});

console.log(`${passed} passed`);
