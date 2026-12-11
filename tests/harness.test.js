// Tests for tests/_harness.js, the runner the test files share, on throwaway test files. Run: node tests/harness.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { test, done, near } = require('./_harness.js');

const HARNESS = path.join(__dirname, '_harness.js');
// Run one test file's source with the harness; its exit code and output.
function run(src) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-harness-'));
	const file = path.join(dir, 'x.test.js');
	fs.writeFileSync(file, "const { test, done } = require(" + JSON.stringify(HARNESS) + ");\nconst sleep = (ms) => new Promise((r) => setTimeout(r, ms));\n" + src);
	const r = spawnSync(process.execPath, [file], { encoding: 'utf8' });
	fs.rmSync(dir, { recursive: true, force: true });
	return { code: r.status, out: r.stdout, err: r.stderr, lines: (r.stdout + r.stderr).split('\n') };
}

test('an async test that rejects is a FAIL with its name and stack, is not counted, and fails the run', () => {
	const r = run("test('fine', () => {});\ntest('late', async () => { await sleep(5); throw new Error('boom'); });\ndone('x tests');\n");
	assert.strictEqual(r.code, 1);
	assert.ok(r.lines.includes('FAIL late'), r.err);
	assert.ok(/Error: boom\n\s+at /.test(r.err), 'the stack is printed');
	assert.ok(r.out.includes('1 x tests passed, 1 failed'), r.out);
});

test('a sync test that throws is a FAIL; the run goes on to the next', () => {
	const r = run("test('bad', () => { throw new Error('no'); });\ntest('good', () => {});\ndone();\n");
	assert.deepStrictEqual([r.code, r.lines.includes('FAIL bad'), r.out.trim()], [1, true, '1 passed, 1 failed (see above)']);
});

test('tests run in order: a sync test waits for an async one still running; done counts after the last', () => {
	const r = run("const seen = [];\ntest('a', async () => { await sleep(20); seen.push('a'); });\ntest('b', () => { seen.push('b'); });\n" +
		"done().then(() => console.log(seen.join('')));\n");
	assert.deepStrictEqual([r.code, r.out.trim().split('\n')], [0, ['2 passed', 'ab']]);
});

test('all passing: exit 0 and the count line tests/run.js reads', () => {
	const r = run("test('a', () => {});\ntest('b', async () => {});\ndone('thing tests');\n");
	assert.deepStrictEqual([r.code, r.out.trim()], [0, '2 thing tests passed']);
});

test('near: within the tolerance passes; outside it names the figure', () => {
	near(1.0000001, 1);
	near(10.4, 10, 0.5, 'lap');
	assert.throws(() => near(10.6, 10, 0.5, 'lap'), /^Error: lap: expected 10 ± 0.5, got 10.6$/);
	assert.throws(() => near(NaN, 1), /got NaN/);
});

done('harness tests');
