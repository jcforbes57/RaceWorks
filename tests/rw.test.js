// Tests for public/js/rw.js: RW.needs, the warning a page script logs when a global it needs is missing. Run: node tests/rw.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

// rw.js loaded into a page with no DOM to speak of: every element is a stand-in that accepts anything.
function load() {
	const noop = () => {};
	const el = new Proxy(function () {}, { get: (t, k) => (k === 'length' ? 0 : k === Symbol.toPrimitive ? () => '' : el), apply: () => el, set: () => true });
	const doc = { addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: () => el, readyState: 'complete', documentElement: el, body: el, head: el, cookie: '' };
	const warnings = [];
	const win = { addEventListener: noop, location: { pathname: '/', href: '', search: '' }, history: {}, sessionStorage: { getItem: () => null, setItem: noop },
		localStorage: { getItem: () => null, setItem: noop }, matchMedia: () => ({ matches: false, addEventListener: noop }), requestAnimationFrame: noop, scrollTo: noop,
		setTimeout, clearTimeout, fetch: noop, document: doc };
	win.window = win;
	const ctx = vm.createContext(Object.assign(win, { console: { warn: (m) => warnings.push(m), log: noop, error: noop } }));
	vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public/js/rw.js'), 'utf8'), ctx);
	return { win, warnings };
}

test('needs: true and silent when every named global is there', () => {
	const { win, warnings } = load();
	win.TrackMapCore = {}; win.TrackMapDraw = {};
	assert.strictEqual(win.RW.needs('track-map.js', ['TrackMapCore', 'TrackMapDraw']), true);
	assert.deepStrictEqual(warnings, []);
});

test('needs: false, with one timestamped warning that names the script and every missing global', () => {
	const { win, warnings } = load();
	win.TrackMapCore = {};
	assert.strictEqual(win.RW.needs('track-map.js', ['TrackMapCore', 'TrackMapDraw', 'RMonitor']), false);
	assert.strictEqual(warnings.length, 1);
	assert.ok(/^\d{4}-\d\d-\d\dT[\d:.]+Z track-map\.js not started: missing TrackMapDraw, RMonitor$/.test(warnings[0]), warnings[0]);
});

test('needs: a script warns once however often it asks, and each script has its own warning', () => {
	const { win, warnings } = load();
	win.RW.needs('a.js', ['Nope']);
	win.RW.needs('a.js', ['Nope']);
	assert.strictEqual(warnings.length, 1);
	win.RW.needs('b.js', ['Nope']);
	assert.strictEqual(warnings.length, 2);
	assert.ok(/b\.js/.test(warnings[1]));
});

test('needs: asking again after the global arrives is true and logs nothing more', () => {
	const { win, warnings } = load();
	assert.strictEqual(win.RW.needs('a.js', ['Late']), false);
	win.Late = {};
	assert.strictEqual(win.RW.needs('a.js', ['Late']), true);
	assert.strictEqual(warnings.length, 1);
});

console.log(passed + ' passed');
