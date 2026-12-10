// Lint: the competitor window parts (public/js/windows/competitors-<name>.js) against the file that creates them
// (windows/competitors.js). Run: node tests/lint/competitor-parts.test.js
// A part reads what it needs from P when it is created, so a name that neither the core nor an earlier part gives
// would be undefined, with no error until that window draws with live timing. So would a helper a part calls by name
// without reading it from P (a free identifier, found by free-identifiers.test.js's scope check).
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { freeNames, PLATFORM, PROJECT } = require('./free-identifiers.test.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const pairs = (text) => [...text.matchAll(/(\w+) = P\.(\w+)/g)].map((m) => [m[1], m[2]]);

/**
 * What is wrong, as a list of sentences. core: competitors.js; parts: { name: source }; scripts: _scripts.php.
 * The core gives names in `var P = { … };`, creates the parts in the order of the list before `.forEach(function (name)`,
 * and reads back with the `var … = P.…;` line after it. A part reads with its first `var … = P.…;` line and gives
 * with its `return { … };`. Any other name a part reads must be a known global.
 */
function problems(core, parts, scripts) {
	const out = [];
	const givenLine = /^\tvar P = \{(.*)\};$/m.exec(core);
	const orderLine = /^\t\[(.*)\]\.forEach\(function \(name\) \{$/m.exec(core);
	if (!givenLine || !orderLine) { return ['competitors.js has no parts block']; }
	const given = [...givenLine[1].matchAll(/(\w+): (\w+)/g)].map((m) => m[1]);
	const order = [...orderLine[1].matchAll(/'([\w-]+)'/g)].map((m) => m[1]);
	const files = Object.keys(parts);
	for (const n of order) { if (!files.includes(n)) { out.push(n + ' is created but has no file'); } }
	for (const n of files) { if (!order.includes(n)) { out.push(n + ' has a file but is never created'); } }
	if (new Set(order).size !== order.length) { out.push('a part is created twice'); }
	const at = (f) => scripts.indexOf("['windows/" + f + "',");
	for (const n of files) {
		if (at('competitors-' + n) < 0) { out.push(n + ' is not in _scripts.php'); } else if (at('competitors-' + n) > at('competitors')) { out.push(n + ' loads after competitors.js'); }
	}
	const have = new Set(given);
	for (const n of order.filter((x) => files.includes(x))) {
		const src = parts[n];
		if (!src.includes("(window.RWCompetitorParts = window.RWCompetitorParts || {})['" + n + "'] = function (P) {")) { out.push(n + ' does not register under its own name'); }
		const head = /^\tvar (.*);$/m.exec(src);
		for (const [local, key] of head && /= P\./.test(head[1]) ? pairs(head[1]) : []) {
			if (local !== key) { out.push(n + ' reads P.' + key + ' as ' + local); }
			if (!have.has(key)) { out.push(n + ' reads P.' + key + ', which neither the core nor an earlier part gives'); }
		}
		const free = freeNames({ [n]: src });
		for (const name of Object.keys(free).filter((x) => !PLATFORM.has(x) && !PROJECT.includes(x)).sort()) {
			out.push(n + ' uses ' + name + ' (line ' + free[name].map((at) => at.split(':').pop()).join(', ') + '), which it never reads from P');
		}
		const ret = /^\treturn \{ (.*) \};$/m.exec(src);
		if (!ret) { out.push(n + ' returns nothing'); continue; }
		for (const [key, local] of [...ret[1].matchAll(/(\w+): (\w+)/g)].map((m) => [m[1], m[2]])) {
			if (key !== local) { out.push(n + ' gives ' + local + ' as ' + key); }
			if (!new RegExp('\\bfunction ' + local + '\\(|\\bvar ' + local + '\\b').test(src)) { out.push(n + ' gives ' + local + ', which it does not define'); }
			have.add(key);
		}
	}
	const read = /^\tvar (.*) = P\.\w+;$/m.exec(core.slice(orderLine.index));
	for (const [local, key] of read ? pairs(read[0]) : []) {
		if (local !== key) { out.push('competitors.js reads P.' + key + ' as ' + local); }
		if (!have.has(key) || given.includes(key)) { out.push('competitors.js reads back P.' + key + ', which no part gives'); }
	}
	return out;
}

test('the check finds a name no one gives, one only a later part gives, and a part that is not loaded', () => {
	const core = "\tvar P = { el: el };\n\t['a', 'b'].forEach(function (name) {\n\t});\n\tvar drawA = P.drawA, drawB = P.drawB;\n";
	const a = "(window.RWCompetitorParts = window.RWCompetitorParts || {})['a'] = function (P) {\n\tvar el = P.el, svg = P.svg, drawB = P.drawB;\n\tfunction drawA() {}\n\treturn { drawA: drawA };\n};\n";
	const b = "(window.RWCompetitorParts = window.RWCompetitorParts || {})['b'] = function (P) {\n\tvar el = P.el;\n\tfunction drawB() {}\n\treturn { drawB: drawB };\n};\n";
	const scripts = "['windows/competitors-a', x],\n['windows/competitors', x],\n";
	assert.deepStrictEqual(problems(core, { a, b }, scripts), [
		'b is not in _scripts.php',
		'a reads P.svg, which neither the core nor an earlier part gives',
		'a reads P.drawB, which neither the core nor an earlier part gives',
	]);
	assert.deepStrictEqual(problems(core, { a: a.replace(', svg = P.svg, drawB = P.drawB', ''), b }, scripts + "['windows/competitors-b', x],\n"), ['b loads after competitors.js']);
});

test('the check finds a helper a part calls without reading it from P', () => {
	const core = "\tvar P = { el: el, lapText: lapText };\n\t['a'].forEach(function (name) {\n\t});\n";
	const a = "(window.RWCompetitorParts = window.RWCompetitorParts || {})['a'] = function (P) {\n\tvar el = P.el;\n\tfunction drawA(c) { return el('td', lapText(c.lap)) + context(c); }\n\treturn { drawA: drawA };\n};\n";
	const scripts = "['windows/competitors-a', x],\n['windows/competitors', x],\n";
	assert.deepStrictEqual(problems(core, { a }, scripts), [
		'a uses context (line 3), which it never reads from P',
		'a uses lapText (line 3), which it never reads from P',
	]);
	assert.deepStrictEqual(problems(core, { a: a.replace('var el = P.el;', 'var el = P.el, lapText = P.lapText;').replace(' + context(c)', '') }, scripts), []);
});

test('every competitor window part reads only what is given before it, and loads before competitors.js', () => {
	const DIR = path.join(__dirname, '../../public/js/windows');
	const parts = {};
	for (const f of fs.readdirSync(DIR).filter((x) => /^competitors-[\w-]+\.js$/.test(x))) {
		parts[f.slice('competitors-'.length, -3)] = fs.readFileSync(path.join(DIR, f), 'utf8');
	}
	assert.ok(Object.keys(parts).length, 'no part files');
	const core = fs.readFileSync(path.join(DIR, 'competitors.js'), 'utf8');
	const scripts = fs.readFileSync(path.join(__dirname, '../../templates/strategy/_scripts.php'), 'utf8');
	assert.deepStrictEqual(problems(core, parts, scripts), []);
});

console.log(passed + ' passed');
