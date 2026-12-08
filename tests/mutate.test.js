// Tests for tests/mutate.py, the mutation runner, on a throwaway git repo with one module and its test.
// Run: node tests/mutate.test.js (needs python3 and git)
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

if (spawnSync('python3', ['--version']).status !== 0 || spawnSync('git', ['--version']).status !== 0) {
	console.log('SKIP mutate.py tests: python3 and git are needed');
	process.exit(0);
}

// A repo whose branch adds one rule, size(a) = a > 10 ? 'big' : 'small', tested only at 0 and 20.
function repo() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-mutate-test-'));
	const sh = (...args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); };
	const write = (f, body) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), body); };
	write('tests/run.js', fs.readFileSync(path.join(__dirname, 'run.js')));
	write('public/js/size.js', "module.exports = { size: function (a) { return 'small'; } };\n");
	write('tests/size.test.js', [
		"const S = require('../public/js/size.js');",
		"if (S.size(20) !== 'big' || S.size(0) !== 'small') { console.log('FAIL size'); process.exitCode = 1; }",
		"console.log('1 passed');", ''].join('\n'));
	sh('init', '-q');
	sh('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'add', '.');
	sh('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'base');
	sh('tag', 'base');
	write('public/js/size.js', "module.exports = { size: function (a) { return a > 10 ? 'big' : 'small'; } };\n");
	return dir;
}
function mutate(dir, args) {
	const r = spawnSync('python3', [path.join(__dirname, 'mutate.py'), '--repo', dir, '--base', 'base', '--jobs', '2'].concat(args || []), { encoding: 'utf8' });
	fs.rmSync(dir, { recursive: true, force: true });
	return { code: r.status, out: r.stdout + r.stderr };
}
const verdictOf = (out, desc) => {
	const line = out.split('\n').find((l) => l.includes(' ' + desc + ' ::'));
	return line ? line.split(/\s+/)[1] : 'missing: ' + desc;
};

const run = mutate(repo());

test('a mutant the tests miss (the untested boundary, > to >=) is reported SURVIVED', () => {
	assert.strictEqual(verdictOf(run.out, '> -> >='), 'SURVIVED', run.out);
});

test('a mutant the tests catch (the threshold doubled, 10 to 20) is reported KILLED', () => {
	assert.strictEqual(verdictOf(run.out, '10 x2 -> 20'), 'KILLED', run.out);
});

test('only the changed line is mutated, and the summary counts both', () => {
	assert.ok(/public\/js\/size\.js: \d+ killed, \d+ survived/.test(run.out), run.out);
	assert.ok(!/size\.test\.js/.test(run.out.split('\n').filter((l) => /KILLED|SURVIVED/.test(l) && !/::/.test(l)).join('\n')), run.out);
	assert.strictEqual(run.code, 0, run.out);
});

test('--list prints the mutants without running them', () => {
	const r = mutate(repo(), ['--list']);
	assert.ok(/size\.js:1:\S+\t> -> >=\tpublic\/js\/size\.js:1/.test(r.out), r.out);
	assert.ok(!/KILLED|SURVIVED/.test(r.out), r.out);
});

console.log(passed + ' passed');
