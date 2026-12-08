// Lint: no script in public/js declares a top-level let, const or class. Run: node tests/lint/script-scope.test.js
// A form's HTML reply is shown with document.write, which runs the page's scripts again in the same
// window: a top-level let/const/class would then throw "already declared". Every script keeps its code
// inside a function.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

// "file:line" for each top-level let, const or class in the given sources ({ name: text }).
function topLevelDeclarations(sources) {
	const bad = [];
	for (const [name, text] of Object.entries(sources)) {
		text.split('\n').forEach((line, i) => {
			if (/^(let|const|class)\s/.test(line)) { bad.push(name + ':' + (i + 1)); }
		});
	}
	return bad;
}

test('the check finds a top-level const, let or class and passes one inside a function', () => {
	assert.deepStrictEqual(topLevelDeclarations({
		'a.js': '(function () {\n\tconst inside = 1;\n}());\nconst outside = 2;\n',
		'b.js': 'let x;\nclass Y {}\n',
	}), ['a.js:4', 'b.js:1', 'b.js:2']);
});

test('no script in public/js declares a top-level let, const or class', () => {
	const dir = path.join(__dirname, '../../public/js');
	const sources = {};
	for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) { sources[f] = fs.readFileSync(path.join(dir, f), 'utf8'); }
	assert.ok(Object.keys(sources).length > 10, 'public/js read');
	assert.deepStrictEqual(topLevelDeclarations(sources), []);
});

console.log(passed + ' passed');
