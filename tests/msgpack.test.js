// Tests for public/js/msgpack.js. Run: node tests/msgpack.test.js
// The byte strings were written by Python's msgpack 1.0 (the reference implementation's packb).
const assert = require('assert');
const M = require('../public/js/msgpack.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const hex = (h) => new Uint8Array(Buffer.from(h, 'hex'));
const toHex = (b) => Buffer.from(b).toString('hex');

test('decodes every scalar, string, binary, array and map form the reference writes', () => {
	const v = M.decode(hex('9f01ffd0dfccc8ce00011170cf0000000100000005d3fffffffe00000000cb3ff8000000000000a668c3a96c6c6fc0c3c2c402010281a161920102d92878787878787878787878787878787878787878787878787878787878787878787878787878787878'));
	assert.deepStrictEqual(v.slice(0, 8), [1, -1, -33, 200, 70000, 2 ** 32 + 5, -(2 ** 33), 1.5]);
	assert.strictEqual(v[8], 'héllo');
	assert.deepStrictEqual(v.slice(9, 12), [null, true, false]);
	assert.deepStrictEqual(Array.from(v[12]), [1, 2]);
	assert.deepStrictEqual(v[13], { a: [1, 2] });
	assert.strictEqual(v[14], 'x'.repeat(40));
	assert.strictEqual(M.decode(hex('ca3e800000')), 0.25);
	const big = M.decode(hex('dc0015000102030405060708090a0b0c0d0e0f10111213de0011a26b3000a26b3101a26b3202a26b3303a26b3404a26b3505a26b3606a26b3707a26b3808a26b3909a36b31300aa36b31310ba36b31320ca36b31330da36b31340ea36b31350fa36b313610'));
	assert.strictEqual(big.length, 21);
	assert.strictEqual(big[19], 19);
	assert.strictEqual(big[20].k16, 16);
});

test('timestamps, all three sizes, become ms since 1970 (a .NET default date too)', () => {
	assert.strictEqual(M.decode(hex('d6ff6754a300')), 1733600000000);
	assert.strictEqual(M.decode(hex('d7ff1d5353006754a300')), 1733600000123);
	assert.strictEqual(M.decode(hex('c70cff00000000fffffff18901b11a')), (-62125920000 + 26) * 1000);
	for (const ms of [0, 1733600000123, (-62125920000 + 26) * 1000]) {
		assert.strictEqual(M.decode(M.encode(M.timestamp(ms))), ms);
	}
});

test('encode writes what the reference writes, and decodes back', () => {
	// A SignalR invocation, and the reference's bytes for it.
	const inv = [1, {}, '1', 'SubscribeToEventV2', [540], []];
	assert.strictEqual(toHex(M.encode(inv)), '960180a131b2537562736372696265546f4576656e74563291cd021c90');
	assert.strictEqual(toHex(M.encode([1, -1, -33, 200, 70000, 1.5, 'héllo', null, true, false])), '9a01ffd0dfccc8ce00011170cb3ff8000000000000a668c3a96c6c6fc0c3c2');
	const round = [2 ** 32 - 1, -2147483648, 'x'.repeat(300), new Array(20).fill(7), { a: { b: [null] } }];
	assert.deepStrictEqual(M.decode(M.encode(round)), round);
});

test('decode at an offset returns where the value ends; truncation and leftovers are errors', () => {
	const two = new Uint8Array([...M.encode([6]), ...M.encode('ok')]);
	const first = M.decode(two, 0);
	assert.deepStrictEqual(first, { value: [6], end: 2 });
	assert.deepStrictEqual(M.decode(two, first.end), { value: 'ok', end: 5 });
	assert.throws(() => M.decode(two), /left over/);
	assert.throws(() => M.decode(hex('92a3616263')), /truncated/);
	assert.throws(() => M.decode(hex('c1')), /unknown type/);
});

console.log('msgpack: ' + passed + ' passed');
