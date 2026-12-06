// Tests for public/js/nav-core.js: which form replies reload in place and
// which navigate. Run: node tests/nav-core.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const N = require('../public/js/nav-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const HERE = 'https://rw.example/raceworks/job-lists/abc';

test('the same page: path and query match, the hash does not matter', () => {
	assert.strictEqual(N.samePage(HERE, '/raceworks/job-lists/abc'), true);
	assert.strictEqual(N.samePage(HERE + '#j1', '/raceworks/job-lists/abc#odometer'), true);
	assert.strictEqual(N.samePage(HERE, '/raceworks/job-lists/abc?'), true, 'an empty query is no query');
	assert.strictEqual(N.samePage(HERE + '?show=open', '/raceworks/job-lists/abc?show=open'), true);
});

test('another page: a different path, query, base folder or site', () => {
	assert.strictEqual(N.samePage(HERE, '/raceworks/jobs'), false);
	assert.strictEqual(N.samePage(HERE, '/raceworks/job-lists/abc?show=all'), false);
	assert.strictEqual(N.samePage(HERE, '/job-lists/abc'), false, 'without the app folder');
	assert.strictEqual(N.samePage(HERE, 'https://other.example/raceworks/job-lists/abc'), false);
	assert.strictEqual(N.samePage('not a url', '/x'), false);
});

test('a redirect back to this page replaces it; anywhere else navigates', () => {
	assert.deepStrictEqual(N.classify(HERE, { status: 204, location: '/raceworks/job-lists/abc' }),
		{ kind: 'replace', url: HERE });
	assert.deepStrictEqual(N.classify(HERE, { status: 204, location: 'https://rw.example/raceworks/job-lists/abc#stop-2' }),
		{ kind: 'replace', url: HERE + '#stop-2' });
	assert.deepStrictEqual(N.classify(HERE, { status: 204, location: '/raceworks/jobs' }),
		{ kind: 'assign', url: 'https://rw.example/raceworks/jobs' });
});

test('data-rw-stay makes any redirect replace this page', () => {
	assert.strictEqual(N.classify(HERE, { status: 204, location: '/raceworks/jobs', stay: true }).kind, 'replace');
});

test('a redirect fetch followed itself (not converted by the server) is still a redirect', () => {
	assert.deepStrictEqual(N.classify(HERE, { status: 200, redirected: true, url: 'https://rw.example/raceworks/login?next=x', contentType: 'text/html' }),
		{ kind: 'assign', url: 'https://rw.example/raceworks/login?next=x' });
	assert.strictEqual(N.classify(HERE, { status: 200, redirected: true, url: HERE, contentType: 'text/html' }).kind, 'replace');
});

test('an HTML page instead of a redirect (form errors, 403, 419) is shown as it is', () => {
	for (const status of [200, 401, 403, 419, 422, 500]) {
		assert.strictEqual(N.classify(HERE, { status: status, contentType: 'text/html; charset=utf-8' }).kind, 'document', String(status));
	}
});

test('downloads, JSON and empty replies are left alone', () => {
	assert.strictEqual(N.classify(HERE, { status: 200, contentType: 'text/csv', disposition: 'attachment; filename="laps.csv"' }).kind, 'none');
	assert.strictEqual(N.classify(HERE, { status: 200, contentType: 'text/html', disposition: 'attachment; filename="x.html"' }).kind, 'none');
	assert.strictEqual(N.classify(HERE, { status: 200, contentType: 'application/json' }).kind, 'none');
	assert.strictEqual(N.classify(HERE, { status: 204, location: null, contentType: 'text/html' }).kind, 'none');
});

test('only POST forms with no other target, not opted out, not already handled or sending', () => {
	const base = { method: 'post', target: '', native: false, defaultPrevented: false, busy: false };
	assert.strictEqual(N.shouldIntercept(base), true);
	assert.strictEqual(N.shouldIntercept(Object.assign({}, base, { method: 'POST' })), true);
	assert.strictEqual(N.shouldIntercept(Object.assign({}, base, { target: '_self' })), true);
	assert.strictEqual(N.shouldIntercept(Object.assign({}, base, { method: 'get' })), false, 'GET filters');
	assert.strictEqual(N.shouldIntercept(Object.assign({}, base, { method: '' })), false, 'no method is GET');
	assert.strictEqual(N.shouldIntercept(Object.assign({}, base, { target: '_blank' })), false);
	assert.strictEqual(N.shouldIntercept(Object.assign({}, base, { native: true })), false, 'data-rw-native');
	assert.strictEqual(N.shouldIntercept(Object.assign({}, base, { defaultPrevented: true })), false, 'cancelled confirm, run sheet forms');
	assert.strictEqual(N.shouldIntercept(Object.assign({}, base, { busy: true })), false, 'a second tap while sending');
});

test('a saved scroll position is used once, on the same page, while fresh', () => {
	const saved = { href: HERE + '#x', y: 840, focus: { id: 'q-title' }, t: 1000 };
	assert.deepStrictEqual(N.restoreState(saved, 1000 + 500, HERE), { scrollY: 840, focus: { id: 'q-title' } });
	assert.strictEqual(N.restoreState(saved, 1000 + N.RESTORE_TTL_MS + 1, HERE), null, 'stale');
	assert.strictEqual(N.restoreState(saved, 500, HERE), null, 'from the future');
	assert.strictEqual(N.restoreState(saved, 1500, 'https://rw.example/raceworks/jobs'), null, 'another page');
	assert.strictEqual(N.restoreState(null, 1500, HERE), null);
	assert.strictEqual(N.restoreState({ href: HERE }, 1500, HERE), null, 'no time');
});

// A form's HTML reply is shown with document.write, which runs the page's
// scripts again in the same window: a top-level let/const/class would then
// throw "already declared". Every script keeps its code inside a function.
test('no script in public/js declares a top-level let, const or class', () => {
	const dir = path.join(__dirname, '../public/js');
	const bad = [];
	for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
		fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => {
			if (/^(let|const|class)\s/.test(line)) { bad.push(f + ':' + (i + 1)); }
		});
	}
	assert.deepStrictEqual(bad, []);
});

console.log(passed + ' passed');
