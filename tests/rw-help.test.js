'use strict';
const assert = require('assert');
const H = require('../public/js/rw-help.js');

let passed = 0;
function test(name, fn) {
	try { fn(); passed += 1; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

test('a block\'s parts keep the lead and the bullets that apply', () => {
	assert.deepStrictEqual(H.parts('Shows X.', ['a', '', null, ' ', 'b']), { lead: 'Shows X.', items: ['a', 'b'] });
	assert.deepStrictEqual(H.parts('Only a lead.'), { lead: 'Only a lead.', items: [] });
});

test('a saved state is read as it is, and nothing saved is every block closed', () => {
	assert.deepStrictEqual(H.clean(null), { all: false, open: {} });
	assert.deepStrictEqual(H.clean({ v: 1, all: false, open: ['a', 'b'] }), { all: false, open: { a: true, b: true } });
	assert.deepStrictEqual(H.clean({ all: true, open: 'x' }), { all: true, open: {} });
	assert.deepStrictEqual(H.clean({ open: [1, 'ok', null] }).open, { ok: true });
});

test('a block is open when the switch is on or it was opened by itself', () => {
	const s = H.clean({ all: false, open: ['a'] });
	assert.strictEqual(H.isOpen(s, 'a'), true);
	assert.strictEqual(H.isOpen(s, 'b'), false);
	assert.strictEqual(H.isOpen({ all: true, open: {} }, 'b'), true);
});

test('opening and closing one block keeps the rest', () => {
	let s = H.openOne(H.clean(null), 'a', true, ['a', 'b']);
	assert.deepStrictEqual(s, { all: false, open: { a: true } });
	s = H.openOne(s, 'b', true, ['a', 'b']);
	s = H.openOne(s, 'a', false, ['a', 'b']);
	assert.deepStrictEqual(s, { all: false, open: { b: true } });
});

test('closing one block while the switch is on turns the switch off and leaves the others open', () => {
	const s = H.openOne({ all: true, open: {} }, 'b', false, ['a', 'b', 'c']);
	assert.deepStrictEqual(s, { all: false, open: { a: true, c: true } });
});

test('the switch opens every block or closes them all, forgetting single choices', () => {
	assert.deepStrictEqual(H.setAll(H.clean({ open: ['a'] }), true), { all: true, open: {} });
	assert.deepStrictEqual(H.setAll({ all: true, open: {} }, false), { all: false, open: {} });
});

test('the saved form is what the server accepts: version, switch, list of ids, at most 64', () => {
	assert.deepStrictEqual(H.toSaved({ all: true, open: { a: true } }), { v: 1, all: true, open: ['a'] });
	const many = {};
	for (let i = 0; i < 80; i++) { many['b' + i] = true; }
	assert.strictEqual(H.toSaved({ all: false, open: many }).open.length, 64);
});

console.log(passed + ' rw-help tests passed');
