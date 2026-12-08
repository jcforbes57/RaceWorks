// Lint: every migration has a number of its own. Run: node tests/lint/migration-numbers.test.js
// Two files share 021 and stay so: renaming an applied migration breaks its record in schema_migrations.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const ALLOWED = { '021': ['021_telemetry_flags.sql', '021_wheels.sql'] };

// The numbers used by more than one file, beyond the allowed pairs: { number: [files] }.
function duplicates(files) {
	const by = {};
	files.filter((f) => /^\d+_.*\.sql$/.test(f)).forEach((f) => { (by[f.split('_')[0]] = by[f.split('_')[0]] || []).push(f); });
	const out = {};
	Object.keys(by).forEach((n) => {
		const extra = by[n].filter((f) => !(ALLOWED[n] || []).includes(f));
		if (by[n].length > 1 && extra.length) { out[n] = by[n].sort(); }
	});
	return out;
}

test('the check finds a new duplicate and passes the allowed 021 pair', () => {
	assert.deepStrictEqual(duplicates(['020_a.sql', '021_telemetry_flags.sql', '021_wheels.sql', '052_x.sql', '052_y.sql', 'README.md']),
		{ '052': ['052_x.sql', '052_y.sql'] });
	assert.deepStrictEqual(duplicates(['021_telemetry_flags.sql', '021_wheels.sql', '021_third.sql']),
		{ '021': ['021_telemetry_flags.sql', '021_third.sql', '021_wheels.sql'] });
});

test('no two migrations share a number', () => {
	const files = fs.readdirSync(path.join(__dirname, '../../migrations'));
	assert.ok(files.length > 20, 'migrations read');
	assert.deepStrictEqual(duplicates(files), {});
});

console.log(passed + ' passed');
