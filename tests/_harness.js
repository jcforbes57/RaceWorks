// The runner every tests/*.test.js file shares.
//
//   const { test, done, near } = require('./_harness.js');
//   test('name', () => { ... });            // sync, or async: return a promise
//   done('strategy engine tests');          // "<n> strategy engine tests passed", after every test has run
//
// A test that throws or rejects prints "FAIL <name>" and its stack (tests/run.js reads lines starting FAIL) and sets the
// exit code. Tests run in order: a sync test runs at once unless an async one is still going, then it waits its turn.
'use strict';

let passed = 0;
let failed = 0;
let queue = null;   // the async tests still running, in order; null when none is

function fail(name, e) {
	failed++;
	console.error('FAIL ' + name + '\n  ' + (e && e.stack || e));
	process.exitCode = 1;
}

function run(name, fn) {
	let result;
	try {
		result = fn();
	} catch (e) {
		fail(name, e);
		return null;
	}
	if (result && typeof result.then === 'function') {
		return result.then(() => { passed++; }, (e) => fail(name, e));
	}
	passed++;
	return null;
}

/** Run one test. Returns a promise that settles when it has run (await it to sequence work between tests). */
function test(name, fn) {
	if (queue) {
		queue = queue.then(() => run(name, fn));
		return queue;
	}
	const p = run(name, fn);
	if (p) { queue = p; }
	return p || Promise.resolve();
}

/** Print the count once every test has run: "<n> <label> passed", and how many failed. */
function done(label) {
	const print = () => console.log(passed + ' ' + (label ? label + ' ' : '') + 'passed' + (failed ? ', ' + failed + ' failed (see above)' : ''));
	if (queue) { return queue.then(print); }
	print();
	return Promise.resolve();
}

/** actual within tol of expected (default 1e-6); label names the figure in the failure. */
function near(actual, expected, tol, label) {
	const t = tol === undefined ? 1e-6 : tol;
	if (!(Math.abs(actual - expected) <= t)) {
		throw new Error((label ? label + ': ' : '') + 'expected ' + expected + ' ± ' + t + ', got ' + actual);
	}
}

module.exports = { test, done, near, counts: () => ({ passed, failed }) };
