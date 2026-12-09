// Tests for public/js/sheet-sync.js, the run sheet's sending of laps: the part is built with a page context whose
// transport (RW.postJSON) the test answers. Run: node tests/sheet-sync.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const CF = require('../public/js/conflict-core.js');
let passed = 0;
async function test(name, fn) {
	try { await fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e.stack || e.message)); process.exitCode = 1; }
}
const SRC = fs.readFileSync(path.join(__dirname, '../public/js/sheet-sync.js'), 'utf8');
const LAP_BASE = ['flag', 'lap_ms', 'notes', 'deleted'];

// One run sheet: its store, the posts it made, and a transport answered by the test (answer(i, reply) or fail(i, err)).
function sheet(opts) {
	const posts = [];
	const held = [];
	const context = { window: {}, RWConflictUI: { show: (kind, c) => held.push(c) }, Object, JSON, Math, Date, Promise, String, Number, Array };
	vm.createContext(context);
	vm.runInContext(SRC, context);
	const state = { outbox: {}, server: {}, conflicts: {}, plan: {}, revision: 7, syncing: false };
	const revisions = [];
	const P = {
		S: { stats: () => ({ overall: { bestMs: 90000, avgGreenMs: 95000, fuelPerLap: 2.5, fuelLaps: 10 } }) },
		RW: {
			postJSON: (url, body) => new Promise((resolve, reject) => { posts.push({ url, body, resolve, reject }); }),
			getJSON: () => new Promise(() => {}),
		},
		boot: { canEdit: true }, planId: 'p1', U: { fuel: 'L' }, CF, clientId: 'tab-1', typing: { saved: () => {} },
		driverNames: {}, fmt: String, fuel: String, state, hub: { publish: () => {} },
		adoptRevision: (rev, force) => { revisions.push([rev, !!force]); state.revision = rev; },
		merged: () => [], saveOutbox: () => {}, safely: (n, fn) => fn(), render: () => {}, paintPresence: () => {},
		announcePlan: () => {}, fuelPress: { sync: () => {} }, LAP_BASE, renderControl: () => {},
	};
	Object.assign(P, (opts && opts.P) || {});
	const part = context.window.RWSheetParts.sync(P);
	const lapPosts = () => posts.filter((p) => p.url === '/strategy/p1/laps');
	const settle = () => new Promise((r) => setImmediate(r));
	return { state, part, posts, lapPosts, held, revisions, settle };
}
const lap = (id, v, extra) => Object.assign({ id, lap_ms: 95000, flag: 'G', notes: null, base: {}, _v: v }, extra || {});

(async () => {
	await test('a lap typed offline stays in the outbox, is sent again when the link returns, and once it lands is not sent again', async () => {
		const t = sheet();
		t.state.outbox.a = lap('a', 1);
		t.part.sync();
		t.lapPosts()[0].reject({ status: 0 });
		await t.settle();
		assert.strictEqual(t.state.offline, true);
		assert.ok(t.state.outbox.a, 'kept while offline');
		t.part.sync();
		assert.strictEqual(t.lapPosts().length, 2);
		assert.deepStrictEqual(t.lapPosts()[1].body.laps.map((l) => l.id), ['a']);
		assert.strictEqual('_v' in t.lapPosts()[1].body.laps[0], false, 'the tab\'s version mark is not sent');
		t.lapPosts()[1].resolve({ saved: ['a'], laps: [lap('a', undefined, { edit_rev: 1 })], revision: 8 });
		await t.settle();
		assert.deepStrictEqual(Object.keys(t.state.outbox), []);
		assert.strictEqual(t.state.server.a.edit_rev, 1);
		assert.strictEqual(t.state.offline, false);
		t.part.sync();
		assert.strictEqual(t.lapPosts().length, 2, 'nothing left to send');
	});

	await test('one sync at a time: a second call while a send is out sends nothing', async () => {
		const t = sheet();
		t.state.outbox.a = lap('a', 1);
		t.part.sync();
		t.part.sync();
		assert.strictEqual(t.lapPosts().length, 1);
	});

	await test('a lap edited while its send is out stays in the outbox, on the row that send made', async () => {
		const t = sheet();
		t.state.outbox.a = lap('a', 1);
		t.part.sync();
		t.state.outbox.a = lap('a', 2, { notes: 'box this lap' });
		t.lapPosts()[0].resolve({ saved: ['a'], laps: [lap('a', undefined, { edit_rev: 1 })], revision: 8 });
		await t.settle();
		assert.ok(t.state.outbox.a, 'the edit is still to send');
		assert.strictEqual(t.state.outbox.a.notes, 'box this lap');
		assert.strictEqual(t.state.outbox.a.base.notes, null, 'its base is the row that landed');
	});

	await test('a clash holds the lap with its question and does not send it again until answered', async () => {
		const t = sheet();
		t.state.outbox.a = lap('a', 1);
		t.part.sync();
		const c = { sent_id: 'a', record: { id: 'a' }, fields: [{ path: 'lap_ms', theirs: 96000, mine: 95000 }], by: 'Cody', current: lap('a', undefined, { lap_ms: 96000 }) };
		t.lapPosts()[0].resolve({ saved: [], laps: [], conflicts: [c], revision: 8 });
		await t.settle();
		assert.strictEqual(t.held.length, 1);
		assert.strictEqual(t.state.conflicts.a, c);
		assert.deepStrictEqual(t.revisions, [[8, true]], 'a clash fetches everything');
		t.part.sync();
		assert.strictEqual(t.lapPosts().length, 1, 'the held lap is not sent');
	});

	await test('rows telemetry added for laps just sent are dropped, and the sheet fetches everything', async () => {
		const t = sheet();
		t.state.server.tel = { id: 'tel', lap_ms: 95100 };
		t.state.outbox.a = lap('a', 1);
		t.part.sync();
		t.lapPosts()[0].resolve({ saved: ['a'], laps: [lap('a')], absorbed: ['tel'], revision: 9 });
		await t.settle();
		assert.strictEqual(t.state.server.tel, undefined);
		assert.deepStrictEqual(t.revisions, [[9, true]]);
	});

	await test('a plain save adopts the revision without fetching everything', async () => {
		const t = sheet();
		t.state.outbox.a = lap('a', 1);
		t.part.sync();
		t.lapPosts()[0].resolve({ saved: ['a'], laps: [lap('a')], revision: 8 });
		await t.settle();
		assert.deepStrictEqual(t.revisions, [[8, false]]);
	});

	await test('signed out and an expired page say so and keep the laps', async () => {
		for (const [status, text] of [[401, 'Signed out. Sign in again (in another tab) to send laps.'], [419, 'Page expired. Reload to keep sending (unsent laps are kept).']]) {
			const t = sheet();
			t.state.outbox.a = lap('a', 1);
			t.part.sync();
			t.lapPosts()[0].reject({ status });
			await t.settle();
			assert.strictEqual(t.state.problem, text);
			assert.ok(t.state.outbox.a);
			assert.notStrictEqual(t.state.offline, true);
		}
	});

	await test('a viewer who cannot edit sends nothing', async () => {
		const t = sheet({ P: { boot: { canEdit: false } } });
		t.state.outbox.a = lap('a', 1);
		t.part.sync();
		assert.strictEqual(t.lapPosts().length, 0);
	});

	console.log(passed + ' passed');
})();
