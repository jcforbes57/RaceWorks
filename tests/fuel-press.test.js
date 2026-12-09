// Tests for public/js/fuel-press.js: the Refuelled now / Undo buttons' presses. Run: node tests/fuel-press.test.js
const assert = require('assert');
const P = require('../public/js/fuel-press.js');
let passed = 0;
async function test(name, fn) {
	try { await fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}
const tick = () => new Promise((r) => setImmediate(r));

/** A presser whose posts the test answers by hand. */
function rig() {
	const sent = [], busy = {}, said = [], replies = [];
	let ids = 0, clock = 1000;
	const p = P.create({
		post: (url, body) => new Promise((resolve, reject) => sent.push({ url, body, resolve, reject })),
		uuid: () => 'id-' + (++ids),
		now: () => clock,
		setBusy: (kind, b) => { busy[kind] = b; },
		say: (text) => said.push(text),
		onReply: (res) => replies.push(res),
		timeText: (ms) => 'T' + ms
	});
	return { p, sent, busy, said, replies, at: (t) => { clock = t; } };
}
const timeout = () => Object.assign(new Error('No answer in 20 s'), { timeout: true });

(async () => {
	await test('a press sends its kind with a client id and frees the button on the reply', async () => {
		const r = rig();
		r.p.press('refuel', '/strategy/x/fuel-command');
		assert.deepStrictEqual([r.sent[0].body, r.busy.refuel], [{ kind: 'refuel', client_id: 'id-1' }, true]);
		r.p.press('refuel', '/strategy/x/fuel-command');
		assert.strictEqual(r.sent.length, 1, 'a second press while one is out sends nothing');
		r.sent[0].resolve({ ok: true });
		await tick();
		assert.deepStrictEqual([r.busy.refuel, r.replies.length, r.said], [false, 1, []]);
		r.p.press('refuel', '/u');
		assert.strictEqual(r.sent[1].body.client_id, 'id-2', 'the next press is a new command');
	});

	await test('a timed-out press may have gone through: it says so and keeps the button until a poll shows the command', async () => {
		const r = rig();
		r.p.press('undo', '/u');
		r.at(5000);
		r.sent[0].reject(timeout());
		await tick();
		assert.strictEqual(r.busy.undo, true, 'still disabled');
		assert.strictEqual(r.said.length, 1);
		assert.match(r.said[0], /may have gone through/);
		assert.match(r.said[0], /fuel command line/);
		// A poll asked before the timeout proves nothing.
		r.p.seen([], 4000);
		assert.strictEqual(r.busy.undo, true);
		// The next poll shows it: stored, so the button is free and the id is spent.
		r.p.seen([{ kind: 'undo', status: 'applied', client_id: 'id-1' }], 6000);
		assert.strictEqual(r.busy.undo, false);
		r.p.press('undo', '/u');
		assert.strictEqual(r.sent[1].body.client_id, 'id-2');
	});

	await test('a timed-out press the next poll doesn\'t show: the button frees, and pressing again resends the same id so the server folds it', async () => {
		const r = rig();
		r.p.press('undo', '/u');
		r.at(5000);
		r.sent[0].reject(timeout());
		await tick();
		r.p.seen([{ kind: 'undo', status: 'applied', client_id: 'older' }], 6000);
		assert.strictEqual(r.busy.undo, false);
		r.p.press('undo', '/u');
		assert.strictEqual(r.sent[1].body.client_id, 'id-1');
		r.sent[1].resolve({ ok: true });
		await tick();
		r.p.press('undo', '/u');
		assert.strictEqual(r.sent[2].body.client_id, 'id-2', 'once answered, the id is spent');
	});

	await test('a refusal (an HTTP error) frees the button with the server\'s reason and spends the id; a dropped connection keeps the id', async () => {
		const r = rig();
		r.p.press('refuel', '/u');
		r.sent[0].reject(Object.assign(new Error('HTTP 422'), { status: 422, data: { error: 'Choose the car for this run sheet first.' } }));
		await tick();
		assert.deepStrictEqual([r.busy.refuel, r.said], [false, ['Choose the car for this run sheet first.']]);
		r.p.press('refuel', '/u');
		assert.strictEqual(r.sent[1].body.client_id, 'id-2');
		r.sent[1].reject(new TypeError('Failed to fetch'));
		await tick();
		assert.strictEqual(r.busy.refuel, false);
		assert.match(r.said[1], /Couldn.t send that/);
		r.p.press('refuel', '/u');
		assert.strictEqual(r.sent[2].body.client_id, 'id-2', 'it may have reached the server: the same id again');
	});

	await test('the two buttons are separate', async () => {
		const r = rig();
		r.p.press('refuel', '/u');
		r.sent[0].reject(timeout());
		await tick();
		r.p.press('undo', '/u');
		assert.deepStrictEqual([r.sent.length, r.sent[1].body.kind, r.busy.refuel, r.busy.undo], [2, 'undo', true, true]);
	});

	await test('a press long after a timed-out one is a new intention: a new id, even if no poll ever showed the first', async () => {
		const r = rig();
		r.at(1000);
		r.p.press('refuel', '/u');
		r.sent[0].reject(timeout());
		await tick();
		r.at(21000);
		r.p.seen([], 21000);   // asked before the late insert committed
		r.at(1000 + P.REUSE_MS + 1);
		r.p.press('refuel', '/u');
		assert.strictEqual(r.sent[1].body.client_id, 'id-2');
		// Within the window the same id goes again.
		const q = rig();
		q.at(1000);
		q.p.press('refuel', '/u');
		q.sent[0].reject(new TypeError('Failed to fetch'));
		await tick();
		q.at(1000 + P.REUSE_MS - 1);
		q.p.press('refuel', '/u');
		assert.strictEqual(q.sent[1].body.client_id, 'id-1');
	});

	await test('a later poll that shows a held id spends it', async () => {
		const r = rig();
		r.p.press('undo', '/u');
		r.sent[0].reject(timeout());
		await tick();
		r.p.seen([], 2000);
		r.p.seen([{ kind: 'undo', status: 'applied', client_id: 'id-1' }], 3000);
		r.p.press('undo', '/u');
		assert.strictEqual(r.sent[1].body.client_id, 'id-2');
	});

	await test('a reply that found the command already stored says when and what became of it, and spends the id', async () => {
		const r = rig();
		r.p.press('refuel', '/u');
		r.sent[0].reject(new TypeError('Failed to fetch'));
		await tick();
		r.p.press('refuel', '/u');
		assert.strictEqual(r.sent[1].body.client_id, 'id-1');
		r.sent[1].resolve({ ok: true, existing: true, status: 'applied', created_ms: 5000 });
		await tick();
		assert.strictEqual(r.busy.refuel, false);
		assert.deepStrictEqual(r.said.slice(-1), ['Refuelled now was already sent at T5000 (applied). Press again for a new one.']);
		r.p.press('refuel', '/u');
		assert.strictEqual(r.sent[2].body.client_id, 'id-2');
		// A new command: no message.
		r.sent[2].resolve({ ok: true, existing: false });
		await tick();
		assert.strictEqual(r.said.length, 2);
	});

	console.log(passed + ' passed');
})();
