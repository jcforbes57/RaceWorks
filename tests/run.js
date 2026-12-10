#!/usr/bin/env node
// Runs every node test file: tests/*.test.js, then the lint checks in tests/lint/*.test.js.
//
//   node tests/run.js                 every test file, then lint
//   node tests/run.js --lint          lint only
//   node tests/run.js --only <module> the test files that load public/js/<module>.js (no lint)
//   node tests/run.js --fast          leaves out the slow files listed in SLOW
//   RW_TEST_STRICT=1 node tests/run.js   a file that prints SKIP fails; gate runs set it
//
// A file fails when it exits non-zero, prints a line starting FAIL or "not ok", or runs past
// RW_TEST_FILE_TIMEOUT_S (default 120). The last line is "N passed, M failed", counting files.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SLOW = ['field-race.test.js'];

function parseArgs(argv) {
	const opts = { lint: 'also', only: null, fast: false, dir: path.join(__dirname) };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--lint') { opts.lint = 'only'; }
		else if (a === '--fast') { opts.fast = true; }
		else if (a === '--only') { opts.only = argv[++i]; opts.lint = 'none'; }
		else if (a === '--dir') { opts.dir = path.resolve(argv[++i]); }
		else { throw new Error('unknown argument ' + a); }
	}
	if (opts.only === undefined || opts.only === '') { throw new Error('--only needs a module, e.g. --only strategy-engine'); }
	return opts;
}

function listTests(dir) {
	return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join(dir, f)) : [];
}

// A test file belongs to a module when it names public/js/<module>.js (require, readFileSync or a vm load).
function usesModule(file, mod) {
	const esc = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp('public/js/' + esc + '(\\.js)?[\'"`]').test(fs.readFileSync(file, 'utf8'));
}

// The module and every public/js file that loads it, directly or through another (require('./<module>.js'), or
// require('../<module>.js') from a subfolder): a test of strategy-engine.js also tests the parts the engine requires.
// Names are paths under public/js without .js, so windows/zeta and zeta are different modules.
function loadersOf(jsDir, mod) {
	const files = fs.existsSync(jsDir) ? fs.readdirSync(jsDir, { recursive: true }).filter((f) => f.endsWith('.js')) : [];
	const name = (rel) => rel.split(path.sep).join('/').replace(/\.js$/, '');
	const requires = Object.fromEntries(files.map((f) => [name(f), [...fs.readFileSync(path.join(jsDir, f), 'utf8')
		.matchAll(/require\('(\.\.?\/[^']+)'\)/g)].map((m) => name(path.join(path.dirname(f), m[1])))]));
	const found = new Set([mod]);
	for (let grew = true; grew;) {
		grew = false;
		for (const [file, reqs] of Object.entries(requires)) {
			if (!found.has(file) && reqs.some((r) => found.has(r))) { found.add(file); grew = true; }
		}
	}
	return [...found];
}

function pickFiles(opts) {
	let tests = opts.lint === 'only' ? [] : listTests(opts.dir);
	if (opts.only) {
		const mods = loadersOf(path.join(path.dirname(opts.dir), 'public/js'), opts.only);
		tests = tests.filter((f) => mods.some((m) => usesModule(f, m)));
	}
	if (opts.fast) { tests = tests.filter((f) => !SLOW.includes(path.basename(f))); }
	// Slow files last, so the quick ones report first.
	tests.sort((a, b) => SLOW.includes(path.basename(a)) - SLOW.includes(path.basename(b)));
	const lint = opts.lint === 'none' ? [] : listTests(path.join(opts.dir, 'lint'));
	return tests.concat(lint);
}

// The verdict for one file's run, from its exit code and output alone.
function verdict(res, strict) {
	const lines = res.out.split('\n');
	if (res.timedOut) { return { ok: false, why: 'timed out after ' + res.timeoutS + ' s' }; }
	if (res.code !== 0) { return { ok: false, why: 'exit ' + res.code }; }
	const bad = lines.find((l) => /^(FAIL\b|not ok\b)/.test(l));
	if (bad) { return { ok: false, why: bad }; }
	const skip = lines.find((l) => /^SKIP\b/.test(l));
	if (skip) { return strict ? { ok: false, why: 'skipped under RW_TEST_STRICT: ' + skip } : { ok: true, skipped: skip }; }
	return { ok: true };
}

// The test count a file reports ("12 passed", "# pass 3"), or null when it reports none.
function testCount(out) {
	const tap = out.match(/^# pass (\d+)/m);
	if (tap) { return Number(tap[1]); }
	const m = [...out.matchAll(/^(\d+)\b[^\n]*\bpassed\b/gm)];
	return m.length ? Number(m[m.length - 1][1]) : null;
}

function runFile(file, root, timeoutS) {
	return new Promise((resolve) => {
		const start = Date.now();
		const child = spawn(process.execPath, [file], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
		let out = '';
		let timedOut = false;
		child.stdout.on('data', (d) => { out += d; });
		child.stderr.on('data', (d) => { out += d; });
		const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutS * 1000);
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({ file, out, code: code === null ? -1 : code, timedOut, timeoutS, ms: Date.now() - start });
		});
	});
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const strict = process.env.RW_TEST_STRICT === '1';
	const timeoutS = Number(process.env.RW_TEST_FILE_TIMEOUT_S) || 120;
	const files = pickFiles(opts);
	if (!files.length) {
		console.log('FAIL: no test files' + (opts.only ? ' load public/js/' + opts.only + '.js' : ' in ' + opts.dir));
		console.log('0 passed, 1 failed');
		process.exit(1);
	}
	const results = new Array(files.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(files.length, Math.max(1, os.cpus().length)) }, async () => {
		while (next < files.length) {
			const i = next++;
			results[i] = await runFile(files[i], path.dirname(opts.dir), timeoutS);
		}
	});
	await Promise.all(workers);
	let passed = 0, failed = 0, skipped = 0, tests = 0;
	const rel = (f) => path.relative(path.dirname(opts.dir), f);
	for (const r of results) {
		const v = verdict(r, strict);
		const n = testCount(r.out);
		if (n !== null) { tests += n; }
		if (!v.ok) {
			failed++;
			console.log('FAIL ' + rel(r.file) + ': ' + v.why);
			r.out.split('\n').filter((l) => l.trim()).slice(-20).forEach((l) => console.log('    ' + l));
		} else {
			passed++;
			if (v.skipped) { skipped++; }
			console.log((v.skipped ? 'SKIP ' : 'ok   ') + rel(r.file) + (n !== null ? ' (' + n + ')' : '') + ' ' + (r.ms / 1000).toFixed(1) + ' s' + (v.skipped ? ': ' + v.skipped : ''));
		}
	}
	console.log(tests + ' tests in ' + files.length + ' files' + (skipped ? '; ' + skipped + ' skipped (counted as passed without RW_TEST_STRICT=1)' : ''));
	console.log(passed + ' passed, ' + failed + ' failed');
	process.exit(failed ? 1 : 0);
}

if (require.main === module) {
	main().catch((e) => { console.log('FAIL: ' + e.message); process.exit(2); });
}
module.exports = { verdict, testCount, usesModule };
