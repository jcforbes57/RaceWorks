// Tests for public/js/rw.js request helpers (timeouts). Run: node tests/rw-request.test.js
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../public/js/rw.js'), 'utf8');
let passed = 0;
async function test(name, fn) {
	try { await fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}

/** The page's window, as far as rw.js's load touches it (its form handling listens on it). */
function stubWindow() {
	return { addEventListener() {}, location: { href: 'http://rw.test/' }, history: {}, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
}

/** rw.js in a page whose fetch() is `fetch`, with timers the test moves by hand. */
function page(fetch) {
	const timers = [];
	const win = stubWindow();
	const ctx = {
		window: win, fetch, AbortController, Promise, Error, JSON,
		setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
		clearTimeout: (id) => { if (timers[id - 1]) { timers[id - 1].fn = null; } },
		document: { querySelector: () => null, addEventListener() {} }
	};
	vm.runInNewContext(src, ctx);
	return { RW: win.RW, fire: () => timers.forEach((t) => t.fn && t.fn()) };
}
const reply = (status, body) => ({ ok: status < 300, status, json: () => Promise.resolve(body) });

(async () => {
	await test('a request that never answers rejects as a timeout after TIMEOUT_MS, and the fetch is aborted', async () => {
		let signal = null;
		for (const call of ['getJSON', 'postJSON']) {
			const p = page((u, init) => { signal = init.signal; return new Promise(() => {}); });
			const req = p.RW[call]('/x');
			p.fire();
			const err = await req.then(() => null, (e) => e);
			assert.ok(err && err.timeout, call + ' rejects with err.timeout');
			assert.strictEqual(err.status, undefined, 'no status: callers read it as offline');
			assert.ok(signal.aborted, call + ' aborts the request');
		}
		assert.strictEqual(page(() => null).RW.TIMEOUT_MS, 20000);
	});

	await test('a post may allow longer (opts.timeoutMs); a get stays at TIMEOUT_MS', async () => {
		const timers = [];
		const win = stubWindow();
		vm.runInNewContext(src, { window: win, fetch: () => new Promise(() => {}), AbortController, Promise, Error, JSON,
			setTimeout: (fn, ms) => { timers.push(ms); return timers.length; }, clearTimeout() {},
			document: { querySelector: () => null, addEventListener() {} } });
		win.RW.postJSON('/laps', {}, { timeoutMs: 60000 });
		win.RW.postJSON('/x', {});
		win.RW.getJSON('/y');
		assert.deepStrictEqual(timers, [60000, 20000, 20000]);
	});

	await test('a reply whose body stalls also times out', async () => {
		const p = page(() => Promise.resolve({ ok: true, status: 200, json: () => new Promise(() => {}) }));
		const req = p.RW.getJSON('/x');
		await Promise.resolve();
		p.fire();
		assert.ok((await req.then(() => null, (e) => e)).timeout);
	});

	await test('answers in time resolve or reject as before, and stop the timer', async () => {
		const p = page(() => Promise.resolve(reply(200, { a: 1 })));
		assert.deepStrictEqual(await p.RW.getJSON('/x'), { a: 1 });
		p.fire();
		const bad = page(() => Promise.resolve(reply(409, { error: 'taken', editor: 'x' })));
		const err = await bad.RW.postJSON('/x', {}).then(() => null, (e) => e);
		assert.deepStrictEqual([err.status, err.message, err.data.editor, !!err.timeout], [409, 'taken', 'x', false]);
	});

	console.log(passed + ' passed');
})();
