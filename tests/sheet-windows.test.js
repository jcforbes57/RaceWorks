// Tests for public/js/sheet-windows.js: the window registry. Run: node tests/sheet-windows.test.js
const assert = require('assert');
const W = require('../public/js/sheet-windows.js');
let passed = 0;
function test(name, fn) {
	W.reset();
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

test('register keeps the order and the defaults: every mode, not entry', () => {
	W.register({ id: 'stats', title: 'Stats' });
	W.register({ id: 'fuel-plan', title: 'Fuel plan', entry: true });
	assert.deepStrictEqual(W.list().map((d) => d.id), ['stats', 'fuel-plan']);
	assert.deepStrictEqual(W.get('stats').modes, ['race', 'practice', 'qualifying']);
	assert.strictEqual(W.get('stats').entry, false);
	assert.strictEqual(W.get('fuel-plan').entry, true);
	assert.strictEqual(W.get('nope'), null);
});

test('list(mode) leaves out windows of other modes', () => {
	W.register({ id: 'runs', title: 'Runs', modes: ['practice'] });
	W.register({ id: 'strategy', title: 'Strategy', modes: ['race'] });
	W.register({ id: 'stats', title: 'Stats' });
	assert.deepStrictEqual(W.list('race').map((d) => d.id), ['strategy', 'stats']);
	assert.deepStrictEqual(W.list('practice').map((d) => d.id), ['runs', 'stats']);
});

test('a second window with the same id, a bad id or no title is refused', () => {
	W.register({ id: 'stats', title: 'Stats' });
	assert.throws(() => W.register({ id: 'stats', title: 'Again' }), /twice/);
	assert.throws(() => W.register({ id: 'Bad id', title: 'X' }), /id/);
	assert.throws(() => W.register({ id: 'x' }), /title/);
});

// A document stand-in: elements with a parent, appendChild moving them, querySelector by data-window.
function fakeDoc() {
	const els = [];
	const doc = {
		getElementById: (id) => els.find((e) => e.id === id) || null,
		querySelector: (sel) => { const m = /data-window="([^"]+)"/.exec(sel); return els.find((e) => e.win === m[1]) || null; },
		querySelectorAll: (sel) => { const m = /data-window="([^"]+)"/.exec(sel); return els.filter((e) => e.win === m[1] || e.part === m[1]); },
		adoptNode: (e) => { e.ownerDocument = doc; return e; },
		el(id, win) { const e = { id, win, parentNode: null, ownerDocument: doc, children: [], appendChild(c) { if (c.parentNode) { c.parentNode.children.splice(c.parentNode.children.indexOf(c), 1); } c.parentNode = e; e.children.push(c); return c; } }; els.push(e); return e; }
	};
	return doc;
}

test('mount moves the root into the window and renders it; unmount disposes and parks it', () => {
	const doc = fakeDoc();
	global.document = doc;
	try {
		const park = doc.el('park');
		const root = park.appendChild(doc.el('stats-root', 'stats'));
		const box = doc.el('dock-box');
		const calls = [];
		W.register({ id: 'stats', title: 'Stats', render: (el, hub) => calls.push(['render', el.id, hub]), dispose: (el) => calls.push(['dispose', el.id]) });
		assert.strictEqual(W.mount('stats', box, 'HUB'), root);
		assert.strictEqual(root.parentNode, box);
		assert.strictEqual(W.isMounted('stats'), true);
		W.unmount('stats', park);
		assert.strictEqual(root.parentNode, park);
		assert.strictEqual(W.isMounted('stats'), false);
		assert.deepStrictEqual(calls, [['render', 'stats-root', 'HUB'], ['dispose', 'stats-root']]);
	} finally { delete global.document; }
});

test('a window\'s parts (data-window-part) move with its root, in page order, and park with it', () => {
	const doc = fakeDoc();
	global.document = doc;
	try {
		const page = doc.el('page');
		const legend = page.appendChild(doc.el('legend'));
		legend.part = 'rivals';
		const root = page.appendChild(doc.el('rivals-root', 'rivals'));
		const box = doc.el('dock-box');
		const park = doc.el('park');
		W.register({ id: 'rivals', title: 'Rivals' });
		assert.strictEqual(W.mount('rivals', box, null), root);
		assert.deepStrictEqual(box.children.map((e) => e.id), ['legend', 'rivals-root']);
		W.unmount('rivals', park);
		assert.deepStrictEqual(park.children.map((e) => e.id), ['legend', 'rivals-root']);
	} finally { delete global.document; }
});

test('mount without a container renders in place; a window this page lacks mounts as null', () => {
	const doc = fakeDoc();
	global.document = doc;
	try {
		const page = doc.el('page');
		const root = page.appendChild(doc.el('stats-root', 'stats'));
		W.register({ id: 'stats', title: 'Stats' });
		W.register({ id: 'field', title: 'Field' });
		assert.strictEqual(W.mount('stats', null, null), root);
		assert.strictEqual(root.parentNode, page);
		assert.strictEqual(W.mount('field', null, null), null);
	} finally { delete global.document; }
});

test('a render that throws is logged and the window still counts as open', () => {
	const doc = fakeDoc();
	global.document = doc;
	const err = console.error;
	console.error = () => {};
	try {
		doc.el('r', 'stats');
		W.register({ id: 'stats', title: 'Stats', render: () => { throw new Error('boom'); } });
		assert.ok(W.mount('stats', null, null));
		assert.strictEqual(W.isMounted('stats'), true);
	} finally { console.error = err; delete global.document; }
});

test('byId looks in pop-out documents too', () => {
	const main = fakeDoc(), pop = fakeDoc();
	global.document = main;
	try {
		const far = pop.el('sheet-body');
		assert.strictEqual(W.byId('sheet-body'), null);
		W.addDocument(pop);
		assert.strictEqual(W.byId('sheet-body'), far);
		W.removeDocument(pop);
		assert.strictEqual(W.byId('sheet-body'), null);
	} finally { delete global.document; }
});

test('eachDocument: the page document and every pop-out document, now and as they open, once each', () => {
	const main = fakeDoc(), pop = fakeDoc(), later = fakeDoc();
	global.document = main;
	try {
		W.addDocument(pop);
		const seen = [];
		W.eachDocument((d) => seen.push(d));
		assert.deepStrictEqual(seen, [main, pop]);
		W.addDocument(later);
		W.addDocument(later);
		assert.deepStrictEqual(seen, [main, pop, later]);
	} finally { delete global.document; }
});

console.log(passed + ' passed');
