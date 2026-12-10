// Lint: every name a script in public/js reads without declaring it is a known global. Run: node tests/lint/free-identifiers.test.js
// A name nothing declares (a helper renamed or moved away) throws a ReferenceError only when its line runs, which may be
// a rare branch inside safely(). Scope is resolved by acorn and eslint-scope, vendored in tests/vendor/node_modules.
// competitor-parts.test.js requires this file for freeNames and the known globals; the tests below run only when it is run.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const acorn = require('../vendor/node_modules/acorn');
const escope = require('../vendor/node_modules/eslint-scope');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

// The language's and the browser's globals the scripts use, and Node's for the UMD branch that loads a core in tests.
const PLATFORM = new Set([
	'AbortController', 'Array', 'ArrayBuffer', 'Blob', 'Boolean', 'CSS', 'CustomEvent', 'DOMParser', 'DataView', 'Date',
	'Error', 'Event', 'FormData', 'Infinity', 'Intl', 'JSON', 'Math', 'MutationObserver', 'NaN', 'Number', 'Object',
	'Promise', 'RegExp', 'ResizeObserver', 'String', 'TextDecoder', 'TextEncoder', 'URL', 'URLSearchParams',
	'Uint8Array', 'WeakSet', 'WebSocket', 'clearInterval', 'clearTimeout', 'console', 'crypto', 'document',
	'encodeURIComponent', 'fetch', 'getComputedStyle', 'globalThis', 'history', 'isFinite', 'isNaN', 'localStorage',
	'location', 'navigator', 'parseFloat', 'parseInt', 'performance', 'requestAnimationFrame', 'self',
	'sessionStorage', 'setInterval', 'setTimeout', 'undefined', 'window',
	'Buffer', 'module', 'require',
]);
// RaceWorks modules a script reads as a bare name. Each must be set on window (or the UMD root) by a file in public/js.
const PROJECT = ['RW', 'RWConflictUI', 'RWLayout', 'RWLive'];

// { name: [ 'file:line', ... ] } for each name a source reads that no scope in it declares.
function freeNames(sources) {
	const out = {};
	for (const [file, text] of Object.entries(sources)) {
		const ast = acorn.parse(text, { ecmaVersion: 2022, sourceType: 'script', locations: true, ranges: true });
		const scopes = escope.analyze(ast, { ecmaVersion: 2022, sourceType: 'script' });
		for (const ref of scopes.globalScope.through) {
			const id = ref.identifier;
			(out[id.name] = out[id.name] || []).push(file + ':' + id.loc.start.line);
		}
	}
	return out;
}
const unknown = (free, known) => Object.keys(free).filter((n) => !known.has(n)).sort().map((n) => n + ' (' + free[n].join(', ') + ')');

function scripts() {
	const root = path.join(__dirname, '../../public/js');
	const sources = {};
	(function walk(dir) {
		for (const f of fs.readdirSync(dir)) {
			const p = path.join(dir, f);
			if (fs.statSync(p).isDirectory()) { walk(p); } else if (f.endsWith('.js')) { sources[path.relative(root, p)] = fs.readFileSync(p, 'utf8'); }
		}
	}(root));
	return sources;
}

module.exports = { freeNames, PLATFORM, PROJECT };
if (require.main !== module) { return; }

test('the check finds a name nothing declares, and not one declared later, in an outer function or a catch', () => {
	const free = freeNames({ 'a.js': [
		'(function () {',
		'\tfunction f() { return later() + inner; }',
		'\tvar inner = 1;',
		'\tfunction later() { try { return hoursMinutes(1); } catch (e) { return e.message + window.name; } }',
		'}());',
	].join('\n') });
	assert.deepStrictEqual(unknown(free, PLATFORM), ['hoursMinutes (a.js:4)']);
});

test('every name a script in public/js reads is declared in it or a known global', () => {
	const sources = scripts();
	assert.ok(Object.keys(sources).length > 50, 'public/js read');
	assert.deepStrictEqual(unknown(freeNames(sources), new Set([...PLATFORM, ...PROJECT])), []);
});

test('each RaceWorks module read as a bare name is set by a file in public/js', () => {
	const all = Object.values(scripts()).join('\n');
	assert.deepStrictEqual(PROJECT.filter((n) => !new RegExp('\\b(window|root|self)\\.' + n + '\\s*=').test(all)), []);
});

console.log(passed + ' passed');
