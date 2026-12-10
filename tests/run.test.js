// Tests for tests/run.js, the node runner, on throwaway test folders. Run: node tests/run.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const RUNNER = path.join(__dirname, 'run.js');
// A repo-shaped folder: <root>/tests/<name> for each file given.
function tree(files) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-run-test-'));
	for (const [name, body] of Object.entries(files)) {
		const p = path.join(root, 'tests', name);
		fs.mkdirSync(path.dirname(p), { recursive: true });
		fs.writeFileSync(p, body);
	}
	return root;
}
function run(root, args, env) {
	const r = spawnSync(process.execPath, [RUNNER, '--dir', path.join(root, 'tests')].concat(args || []), {
		encoding: 'utf8', env: Object.assign({}, process.env, { RW_TEST_STRICT: '' }, env || {}),
	});
	fs.rmSync(root, { recursive: true, force: true });
	return { code: r.status, out: r.stdout + r.stderr, last: (r.stdout.trim().split('\n').pop() || '') };
}
const OK = 'console.log("3 passed");\n';

test('a file that prints SKIP fails the run under RW_TEST_STRICT=1', () => {
	const r = run(tree({ 'a.test.js': OK, 'b.test.js': 'console.log("SKIP no database"); process.exit(0);\n' }), [], { RW_TEST_STRICT: '1' });
	assert.strictEqual(r.code, 1, r.out);
	assert.strictEqual(r.last, '1 passed, 1 failed');
});

test('without RW_TEST_STRICT the same SKIP passes and is reported as skipped', () => {
	const r = run(tree({ 'a.test.js': OK, 'b.test.js': 'console.log("SKIP no database");\n' }));
	assert.strictEqual(r.code, 0, r.out);
	assert.ok(/1 skipped/.test(r.out), r.out);
});

test('a new *.test.js runs without being listed anywhere', () => {
	const r = run(tree({ 'a.test.js': OK, 'brand-new.test.js': 'console.log("FAIL the new file ran"); process.exitCode = 1;\n' }));
	assert.strictEqual(r.code, 1);
	assert.ok(/FAIL tests\/brand-new\.test\.js/.test(r.out), r.out);
});

test('a FAIL line fails the file even when it exits 0', () => {
	const r = run(tree({ 'a.test.js': 'console.error("FAIL something"); console.log("1 passed");\n' }));
	assert.strictEqual(r.last, '0 passed, 1 failed');
});

test('a file that hangs fails at the per-file timeout', () => {
	const r = run(tree({ 'a.test.js': 'setInterval(() => {}, 1000);\n' }), [], { RW_TEST_FILE_TIMEOUT_S: '1' });
	assert.strictEqual(r.code, 1);
	assert.ok(/timed out after 1 s/.test(r.out), r.out);
});

test('--only runs the files that load that module, and not lint', () => {
	const r = run(tree({
		'a.test.js': 'const m = "../public/js/alpha.js"; console.log("FAIL alpha ran");\n',
		'b.test.js': 'const m = "../public/js/beta.js"; console.log("1 passed");\n',
		'lint/l.test.js': 'console.log("FAIL lint ran");\n',
	}), ['--only', 'beta']);
	assert.strictEqual(r.code, 0, r.out);
	assert.strictEqual(r.last, '1 passed, 0 failed');
});

test('--only also runs the files that load a module requiring it, however deep', () => {
	const r = run(tree({
		'../public/js/zeta.js': 'module.exports = 1;\n',
		'../public/js/mid.js': 'module.exports = require(\'./zeta.js\');\n',
		'../public/js/alpha.js': 'module.exports = require(\'./mid.js\');\n',
		'../public/js/other.js': 'module.exports = 2;\n',
		'a.test.js': 'const m = "../public/js/alpha.js"; console.log("1 passed");\n',
		'o.test.js': 'const m = "../public/js/other.js"; console.log("FAIL other ran");\n',
	}), ['--only', 'zeta']);
	assert.strictEqual(r.code, 0, r.out);
	assert.strictEqual(r.last, '1 passed, 0 failed');
});

test('--only follows a require that climbs out of a folder, and keeps a same-named module in that folder apart', () => {
	const r = run(tree({
		'../public/js/zeta.js': 'module.exports = 1;\n',
		'../public/js/windows/zeta.js': 'module.exports = 3;\n',
		'../public/js/windows/up.js': 'module.exports = require(\'../zeta.js\');\n',
		'../public/js/windows/side.js': 'module.exports = require(\'./zeta.js\');\n',
		'u.test.js': 'const m = "../public/js/windows/up.js"; console.log("1 passed");\n',
		's.test.js': 'const m = "../public/js/windows/side.js"; console.log("FAIL side ran");\n',
	}), ['--only', 'zeta']);
	assert.strictEqual(r.code, 0, r.out);
	assert.strictEqual(r.last, '1 passed, 0 failed');
});

test('--only a module no test loads is a failure, not an empty pass', () => {
	const r = run(tree({ 'a.test.js': OK }), ['--only', 'nothing-loads-me']);
	assert.strictEqual(r.code, 1);
});

test('--lint runs only tests/lint; a plain run runs both', () => {
	const files = { 'a.test.js': 'console.log("FAIL tests ran");\n', 'lint/l.test.js': OK };
	assert.strictEqual(run(tree(files), ['--lint']).code, 0);
	assert.strictEqual(run(tree(files)).last, '1 passed, 1 failed');
});

console.log(passed + ' passed');
