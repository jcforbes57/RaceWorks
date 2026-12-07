// Tests for public/js/sheet-hub.js: topics, last values, the leader tab and forwarding between tabs. Run: node tests/sheet-hub.test.js
const assert = require('assert');
const H = require('../public/js/sheet-hub.js');
let passed = 0;
const pending = [];
function test(name, fn) {
	pending.push(Promise.resolve().then(fn).then(() => { passed++; }, (e) => { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }));
}
const tick = () => new Promise((r) => setTimeout(r, 0));

// A BroadcastChannel stand-in: every channel made from one bus hears the others' posts, never its own.
function bus() {
	const chans = [];
	return {
		make() {
			const ch = { onmessage: null, closed: false, postMessage(data) {
				const copy = JSON.parse(JSON.stringify(data));
				chans.forEach((o) => { if (o !== ch && !o.closed && o.onmessage) { setTimeout(() => o.onmessage({ data: copy }), 0); } });
			}, close() { ch.closed = true; } };
			chans.push(ch);
			return ch;
		}
	};
}
// navigator.locks stand-in: one holder per name; the next waiter gets it when the holder releases.
function locks() {
	const held = {};
	return {
		request(name, cb) {
			const q = held[name] || (held[name] = { busy: false, waiters: [] });
			return new Promise((resolve) => {
				const run = () => { q.busy = true; Promise.resolve(cb()).then((v) => { q.busy = false; resolve(v); const nx = q.waiters.shift(); if (nx) { nx(); } }); };
				if (q.busy) { q.waiters.push(run); } else { run(); }
			});
		}
	};
}

test('a subscriber gets the last value at once, then every publish; off() stops it', () => {
	const hub = H.create({ key: 'p1' });
	hub.publish('sheet', { n: 1 });
	const seen = [];
	const off = hub.on('sheet', (v) => seen.push(v.n));
	hub.publish('sheet', { n: 2 });
	off();
	hub.publish('sheet', { n: 3 });
	assert.deepStrictEqual(seen, [1, 2]);
	assert.deepStrictEqual(hub.get('sheet'), { n: 3 });
	assert.strictEqual(hub.get('nothing'), undefined);
});

test('a subscriber that throws does not stop the others', () => {
	const hub = H.create({ key: 'p1' });
	const seen = [];
	hub.on('t', () => { throw new Error('boom'); });
	hub.on('t', (v) => seen.push(v));
	hub.publish('t', 5);
	assert.deepStrictEqual(seen, [5]);
});

test('without channel or locks the tab leads at once (one tab, old browser)', () => {
	const hub = H.create({ key: 'p1' });
	assert.strictEqual(hub.isLeader(), true);
	let led = 0;
	hub.onLeader(() => led++);
	assert.strictEqual(led, 1);
});

test('two tabs: the first leads; a shared topic the leader publishes reaches the follower, a local one does not', async () => {
	const b = bus(), l = locks();
	const a = H.create({ key: 'p1', channel: b.make(), locks: l, shared: ['sheet.state'] });
	await tick();
	const f = H.create({ key: 'p1', channel: b.make(), locks: l, shared: ['sheet.state'] });
	await tick();
	assert.strictEqual(a.isLeader(), true);
	assert.strictEqual(f.isLeader(), false);
	a.publish('sheet.state', { rev: 7 });
	a.publish('sheet', { local: true });
	await tick(); await tick();
	assert.deepStrictEqual(f.get('sheet.state'), { rev: 7 });
	assert.strictEqual(f.get('sheet'), undefined);
});

test('a follower that joins late gets the leader\'s shared values (hello)', async () => {
	const b = bus(), l = locks();
	const a = H.create({ key: 'p1', channel: b.make(), locks: l, shared: ['sheet.state', 'field'] });
	await tick();
	a.publish('sheet.state', { rev: 3 });
	a.publish('field', { live: true });
	const f = H.create({ key: 'p1', channel: b.make(), locks: l, shared: ['sheet.state', 'field'] });
	const seen = [];
	f.on('sheet.state', (v) => seen.push(v.rev));
	await tick(); await tick(); await tick();
	assert.deepStrictEqual(seen, [3]);
	assert.deepStrictEqual(f.get('field'), { live: true });
});

test('a follower\'s own publish of a shared topic reaches the leader, and is not echoed back', async () => {
	const b = bus(), l = locks();
	const a = H.create({ key: 'p1', channel: b.make(), locks: l, shared: ['focus'] });
	await tick();
	const f = H.create({ key: 'p1', channel: b.make(), locks: l, shared: ['focus'] });
	await tick();
	let fSeen = 0;
	f.on('focus', () => fSeen++);
	f.publish('focus', { car: '12' });
	await tick(); await tick(); await tick();
	assert.deepStrictEqual(a.get('focus'), { car: '12' });
	assert.strictEqual(fSeen, 1);
});

test('other plans\' hubs on the same channel are ignored', async () => {
	const b = bus(), l = locks();
	const a = H.create({ key: 'p1', channel: b.make(), locks: l, shared: ['sheet.state'] });
	const o = H.create({ key: 'p2', channel: b.make(), locks: l, shared: ['sheet.state'] });
	await tick();
	assert.strictEqual(o.isLeader(), true, 'a different plan has its own leader');
	a.publish('sheet.state', { rev: 1 });
	await tick(); await tick();
	assert.strictEqual(o.get('sheet.state'), undefined);
});

test('when the leader closes, the follower takes over and onLeader runs', async () => {
	const b = bus(), l = locks();
	const a = H.create({ key: 'p1', channel: b.make(), locks: l, shared: ['sheet.state'] });
	await tick();
	const f = H.create({ key: 'p1', channel: b.make(), locks: l, shared: ['sheet.state'] });
	let led = 0;
	f.onLeader(() => led++);
	await tick();
	assert.strictEqual(led, 0);
	a.close();
	await tick(); await tick();
	assert.strictEqual(f.isLeader(), true);
	assert.strictEqual(led, 1);
});

Promise.all(pending).then(() => console.log(passed + ' passed'));
