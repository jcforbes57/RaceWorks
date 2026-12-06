'use strict';
// public/js/map-feed.js: one request for every consumer of a map.json, none while nobody wants it or the tab is hidden.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const vm = require('vm');

function load() {
	const calls = [];
	let tick = null;
	const doc = { hidden: false, addEventListener() {} };
	const win = {};
	const ctx = { window: win, document: doc, RW: { getJSON: (u) => { calls.push(u); return Promise.resolve({ now_ms: 5, u }); } }, setInterval: (f) => { tick = f; }, Date };
	vm.runInNewContext(fs.readFileSync(__dirname + '/../public/js/map-feed.js', 'utf8'), ctx);
	return { feed: win.RWMapFeed, calls, doc, tick: () => tick() };
}
const settle = () => new Promise((r) => setImmediate(r));

test('two consumers share one request, and each gets the answer', async () => {
	const m = load(), got = [];
	m.feed.subscribe('/m.json', { want: () => true, onData: (d) => got.push(['a', d.u]) });
	m.feed.subscribe('/m.json', { want: () => true, onData: (d) => got.push(['b', d.u]) });
	m.tick();
	await settle();
	assert.strictEqual(m.calls.length, 1);
	assert.deepStrictEqual(got, [['a', '/m.json'], ['b', '/m.json']]);
});

test('nothing is asked while nobody wants data or the tab is hidden', async () => {
	const m = load();
	let want = false;
	m.feed.subscribe('/m.json', { want: () => want, onData() {} });
	m.tick();
	assert.strictEqual(m.calls.length, 0);
	want = true; m.doc.hidden = true;
	m.tick();
	assert.strictEqual(m.calls.length, 0);
	m.doc.hidden = false;
	m.tick();
	assert.strictEqual(m.calls.length, 1);
});

test('only consumers that want data are given it; a request still out is not repeated', async () => {
	const m = load(), got = [];
	m.feed.subscribe('/m.json', { want: () => true, onData: () => got.push('a') });
	m.feed.subscribe('/m.json', { want: () => false, onData: () => got.push('b') });
	m.tick(); m.tick();
	assert.strictEqual(m.calls.length, 1);
	await settle();
	assert.deepStrictEqual(got, ['a']);
});
