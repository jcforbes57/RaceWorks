// Lint: every page header and crumb trail comes from page_head()/nav_up(); no template writes its own.
// Run: node tests/lint/page-head.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

// The templates ({ name: text }) that write class="page-head" or class="crumbs" themselves.
function handMadeHeaders(sources) {
	return Object.keys(sources).filter((name) => /class="(page-head|crumbs)"/.test(sources[name]));
}

function readTree(dir, base) {
	const out = {};
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) { Object.assign(out, readTree(p, base)); } else { out[path.relative(base, p)] = fs.readFileSync(p, 'utf8'); }
	}
	return out;
}

test('the check finds a hand-written header or crumb trail and passes page_head()', () => {
	assert.deepStrictEqual(handMadeHeaders({
		'a.php': '<?= page_head(\'Jobs\') ?>',
		'b.php': '<div class="page-head"><h1>x</h1></div>',
		'c.php': '<nav class="crumbs">',
	}), ['b.php', 'c.php']);
});

test('no template builds its own page header', () => {
	const root = path.join(__dirname, '../..');
	const sources = readTree(path.join(root, 'templates'), root);
	assert.ok(Object.keys(sources).length > 10, 'templates read');
	assert.deepStrictEqual(handMadeHeaders(sources), []);
});

console.log(passed + ' passed');
