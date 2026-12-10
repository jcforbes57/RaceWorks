// Lint: the run sheet's parts (public/js files that define RWSheetParts.<name> = function (P)) depend one way.
// strategy.js builds the page context P and creates each part in page order; a part's exports are added to P.
// A part may read from P only: the core strategy.js puts in P, what parts loaded before it export, and the upward
// hooks named in HOOKS (each one a later part's function, called late, that the hub conversion turns into a topic).
// A hook is read only in the late-bound form, `function x() { return P.x.apply(null, arguments); }`: an eager
// `var x = P.x` would hold undefined. Every late-bound name, in a part or in strategy.js, is in P once all are created.
// Every part loads before strategy.js, is created by it once, and exports no name another part or the core has.
// Run: node tests/lint/sheet-parts.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const ROOT = path.join(__dirname, '../..');
// part name -> the names it may read from parts after it.
const HOOKS = {
	runRecords: ['pressureSnapshot', 'poll'],
	fuelPlan: ['poll'],
	timeline: ['tickLapClock', 'flagsUntil'],
	summary: ['paintPinned', 'renderBar', 'renderControl', 'poll'],
	inline: ['queue', 'startEdit', 'openedSeen', 'poll'],
	lapEntry: ['sync'],
};

// A late-bound read of P: the name is looked up when the function is called, not when the file is created.
const LATE = /function [A-Za-z_$][\w$]*\(\) \{ return P\.([A-Za-z_$][\w$]*)\.apply\(null, arguments\); \}/g;
const lateBound = (src) => [...new Set([...src.matchAll(LATE)].map((m) => m[1]))];

// The names a P literal or a part's return literal lists: `{ a: a, b: b }` (one level; values are not read).
function keysOf(literal) {
	const out = [];
	let depth = 0;
	let key = true;
	let word = '';
	for (const ch of literal) {
		if ('([{'.includes(ch)) { depth++; } else if (')]}'.includes(ch)) { depth--; }
		if (depth === 0 && ch === ',') { key = true; word = ''; continue; }
		if (depth === 0 && key && ch === ':') { out.push(word.trim()); key = false; continue; }
		if (depth === 0 && key) { word += ch; }
	}
	return out.filter(Boolean);
}

// What the lint needs from the sources: the script order, the core's P names, and per part its name, imports and exports.
function readParts(order, sources, rootFile) {
	const root = sources[rootFile] || '';
	const coreMatch = root.match(/\n\tvar P = \{([\s\S]*?)\n\t\};/);
	const core = coreMatch ? keysOf(coreMatch[1]) : [];
	const parts = [];
	order.forEach((file, index) => {
		const src = sources[file];
		const def = src && src.match(/RWSheetParts\.([A-Za-z]+) = function \(P\) \{/);
		if (!def) { return; }
		const ret = src.match(/\n\treturn \{([\s\S]*?)\};\n\};\s*$/);
		const late = lateBound(src);
		parts.push({
			file, index, name: def[1], late,
			imports: [...new Set([...src.matchAll(/\bP\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))],
			eager: [...new Set([...src.replace(LATE, '').matchAll(/\bP\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))],
			exports: ret ? keysOf(ret[1]) : [],
			created: (root.match(new RegExp('RWSheetParts\\.' + def[1] + '\\(P\\)|createPart\\(\'' + def[1] + '\'\\)', 'g')) || []).length,
		});
	});
	return { core, parts, rootIndex: order.indexOf(rootFile), rootLate: lateBound(root) };
}

// Every problem with the parts' dependencies, as text.
function problems(order, sources, rootFile, hooks) {
	const { core, parts, rootIndex, rootLate } = readParts(order, sources, rootFile);
	const bad = [];
	const seen = new Map(core.map((n) => [n, 'the core']));
	for (const p of parts) {
		if (rootIndex >= 0 && p.index > rootIndex) { bad.push(p.file + ' loads after ' + rootFile); }
		if (p.created !== 1) { bad.push(p.file + ': ' + rootFile + ' creates RWSheetParts.' + p.name + ' ' + p.created + ' times, not once'); }
		for (const n of p.imports) {
			if (!seen.has(n) && !(hooks[p.name] || []).includes(n)) { bad.push(p.file + ' reads P.' + n + ', which nothing before it provides (an upward call is a HOOKS entry)'); }
		}
		for (const n of p.eager) {
			if ((hooks[p.name] || []).includes(n)) { bad.push(p.file + ' reads the hook P.' + n + ' when it is created, before the part that has it exists'); }
		}
		for (const n of p.exports) {
			if (seen.has(n)) { bad.push(p.file + ' exports ' + n + ', which ' + seen.get(n) + ' already provides'); }
			seen.set(n, p.file);
		}
	}
	for (const p of parts) {
		for (const n of p.late) { if (!seen.has(n)) { bad.push(p.file + ' calls P.' + n + ' late, and no part or the core provides it'); } }
	}
	for (const n of rootLate) { if (!seen.has(n)) { bad.push(rootFile + ' calls P.' + n + ' late, and no part or the core provides it'); } }
	return bad;
}

test('the lint sees an upward read, a part loaded after the root, a part not created, and a name exported twice', () => {
	const part = (name, body, ret) => 'window.RWSheetParts.' + name + ' = function (P) {\n\t' + body + '\n\treturn {' + ret + '};\n};\n';
	const sources = {
		'root.js': '(function () {\n\tvar P = {\n\t\tstate: state, render: render\n\t};\n\tRWSheetParts.a(P);\n\tRWSheetParts.b(P);\n\tRWSheetParts.c(P);\n})();\n',
		'a.js': part('a', 'var state = P.state; function late() { return P.later.apply(null, arguments); }', ' x: x, render: render '),
		'b.js': part('b', 'var x = P.x;', ' later: later '),
		'c.js': part('c', 'var y = P.y;', ''),
		'd.js': part('d', '', ''),
	};
	assert.deepStrictEqual(problems(['a.js', 'b.js', 'd.js', 'root.js', 'c.js'], sources, 'root.js', {}), [
		'a.js reads P.later, which nothing before it provides (an upward call is a HOOKS entry)',
		'a.js exports render, which the core already provides',
		'd.js: root.js creates RWSheetParts.d 0 times, not once',
		'c.js loads after root.js',
		'c.js reads P.y, which nothing before it provides (an upward call is a HOOKS entry)',
	]);
	assert.deepStrictEqual(problems(['a.js', 'b.js', 'root.js'], sources, 'root.js', { a: ['later'] }), ['a.js exports render, which the core already provides']);
});

test('the lint sees a hook read eagerly, and a late-bound name that nothing provides', () => {
	const part = (name, body, ret) => 'window.RWSheetParts.' + name + ' = function (P) {\n\t' + body + '\n\treturn {' + ret + '};\n};\n';
	const sources = {
		'root.js': '(function () {\n\tvar P = {\n\t\tstate: state\n\t};\n\tRWSheetParts.a(P);\n\tRWSheetParts.b(P);\n\tfunction typo() { return P.typo.apply(null, arguments); }\n})();\n',
		'a.js': part('a', 'var later = P.later; function gone() { return P.gone.apply(null, arguments); }', ''),
		'b.js': part('b', '', ' later: later '),
	};
	assert.deepStrictEqual(problems(['a.js', 'b.js', 'root.js'], sources, 'root.js', { a: ['later', 'gone'] }), [
		'a.js reads the hook P.later when it is created, before the part that has it exists',
		'a.js calls P.gone late, and no part or the core provides it',
		'root.js calls P.typo late, and no part or the core provides it',
	]);
});

test('the run sheet\'s parts read only what the core and the parts before them provide', () => {
	const order = [...fs.readFileSync(path.join(ROOT, 'templates/strategy/_scripts.php'), 'utf8').matchAll(/^\t\['([a-z0-9/-]+)', /gm)]
		.map((m) => 'public/js/' + m[1] + '.js');
	const sources = {};
	order.forEach((f) => { if (fs.existsSync(path.join(ROOT, f))) { sources[f] = fs.readFileSync(path.join(ROOT, f), 'utf8'); } });
	assert.ok(sources['public/js/strategy.js'], 'strategy.js is in _scripts.php');
	assert.ok(readParts(order, sources, 'public/js/strategy.js').core.includes('state'), 'strategy.js builds P');
	assert.deepStrictEqual(problems(order, sources, 'public/js/strategy.js', HOOKS), []);
});

console.log(passed + ' passed');
