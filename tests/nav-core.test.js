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

test('the same query in another order, or with empty fields, is the same page', () => {
	const notes = 'https://rw.example/events/e1/notes';
	assert.strictEqual(N.samePage(notes + '?show=open&kind=', '/events/e1/notes?show=open'), true, 'a GET filter form sends empty fields');
	assert.strictEqual(N.samePage(notes + '?kind=fuel&show=open', '/events/e1/notes?show=open&kind=fuel'), true, 'order');
	assert.strictEqual(N.samePage(notes + '?show=open&kind=', '/events/e1/notes?show=all'), false);
	assert.strictEqual(N.samePage(notes + '?a=1&a=2', '/events/e1/notes?a=2&a=1'), false, 'a repeated field keeps its order');
	assert.strictEqual(N.samePage(notes + '/', '/events/e1/notes'), false, 'a trailing slash is another path');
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

test('an HTML page with form errors is shown as it is', () => {
	assert.strictEqual(N.classify(HERE, { status: 200, contentType: 'text/html; charset=utf-8' }).kind, 'document');
	assert.strictEqual(N.classify(HERE, { status: 399, contentType: 'text/html' }).kind, 'document');
});

test('an error status or an empty reply keeps this page (never written over it)', () => {
	for (const status of [400, 401, 403, 404, 419, 422, 429, 500, 503]) {
		assert.strictEqual(N.classify(HERE, { status: status, contentType: 'text/html; charset=utf-8' }).kind, 'error', String(status));
	}
	assert.strictEqual(N.classify(HERE, { status: 200, contentType: 'text/html', empty: true }).kind, 'error', 'a fatal error with display_errors off');
	assert.strictEqual(N.classify(HERE, { status: 500, contentType: 'text/csv', disposition: 'attachment' }).kind, 'error');
	assert.strictEqual(N.classify(HERE, { status: 204, location: null, empty: true }).kind, 'none', '204 is empty by design');
});

test('each problem says what happened; reload where a reload helps', () => {
	assert.match(N.problemFor(0).text, /No connection/);
	assert.strictEqual(N.problemFor(0).reload, false, 'a reload with no connection loses the page');
	for (const s of [401, 419]) {
		assert.match(N.problemFor(s).text, /expired/);
		assert.strictEqual(N.problemFor(s).reload, true, 'a reload goes to sign-in');
	}
	assert.strictEqual(N.problemFor(403).reload, false);
	assert.match(N.problemFor(500).text, /\(500\)/);
	assert.strictEqual(N.problemFor(500).reload, true);
	assert.strictEqual(N.problemFor(404).reload, true);
	assert.match(N.problemFor(200).text, /Reload to see/, 'a reply with nothing to show');
});

test('a reload puts the acted-on row back where it was on the screen', () => {
	assert.strictEqual(N.anchoredScroll(800, 300, 340), 840, 'a flash above pushed it 40 px down');
	assert.strictEqual(N.anchoredScroll(800, 300, 260), 760, 'a flash above went away');
	assert.strictEqual(N.anchoredScroll(800, 300, null), 800, 'the row is gone: the old position');
	assert.strictEqual(N.anchoredScroll(10, 300, 200), 0, 'never above the top');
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
	assert.deepStrictEqual(N.restoreState(saved, 1000 + 500, HERE), { scrollY: 840, focus: { id: 'q-title' }, anchor: null });
	const anchor = { key: { action: '/jobs/j1/toggle', n: 0 }, top: 212 };
	assert.deepStrictEqual(N.restoreState(Object.assign({}, saved, { anchor: anchor }), 1500, HERE).anchor, anchor);
	assert.strictEqual(N.restoreState(Object.assign({}, saved, { anchor: { key: null, top: 1 } }), 1500, HERE).anchor, null);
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
