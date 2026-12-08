/*
 * msgpack.js — MessagePack (msgpack.org) encode and decode, the subset Red
 * Mist's live timing uses (public/js/redmist.js, docs/redmist.md).
 *
 * decode(bytes) reads every MessagePack type. Maps become plain objects
 * (keys as strings), binary becomes a Uint8Array, the timestamp extension
 * (type -1) becomes ms since 1970 (a number), any other extension
 * { ext: type, data: Uint8Array }.
 * decode(bytes, at) reads one value from offset `at` and returns
 * { value, end }: SignalR frames hold several values back to back.
 *
 * encode(value) writes nil, booleans, numbers (integers as the smallest
 * int type, others as float 64), strings, arrays, Uint8Arrays (binary) and
 * plain objects (maps), and { ext, data } extensions (timestamp() makes the
 * date one); enough for SignalR's own messages and the test hub.
 *
 * No page, no network: tests/msgpack.test.js runs it in Node.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.MsgPack = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var utf8Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
	var utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

	function decodeOne(bytes, at) {
		var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		var pos = at;

		function need(n) {
			if (pos + n > bytes.length) { throw new Error('MessagePack: truncated at byte ' + pos); }
		}
		function u8() { need(1); return bytes[pos++]; }
		function u16() { need(2); var v = view.getUint16(pos); pos += 2; return v; }
		function u32() { need(4); var v = view.getUint32(pos); pos += 4; return v; }
		function i8() { need(1); var v = view.getInt8(pos); pos += 1; return v; }
		function i16() { need(2); var v = view.getInt16(pos); pos += 2; return v; }
		function i32() { need(4); var v = view.getInt32(pos); pos += 4; return v; }
		function u64() { var hi = u32(); var lo = u32(); return hi * 4294967296 + lo; }
		function i64() { need(8); var hi = view.getInt32(pos); var lo = view.getUint32(pos + 4); pos += 8; return hi * 4294967296 + lo; }
		function str(n) {
			need(n);
			var s = utf8Decoder ? utf8Decoder.decode(bytes.subarray(pos, pos + n)) : Buffer.from(bytes.subarray(pos, pos + n)).toString('utf8');
			pos += n;
			return s;
		}
		function bin(n) { need(n); var b = bytes.slice(pos, pos + n); pos += n; return b; }
		function arr(n) { var a = new Array(n); for (var i = 0; i < n; i++) { a[i] = value(); } return a; }
		function map(n) {
			var o = {};
			for (var i = 0; i < n; i++) { var k = value(); o[String(k)] = value(); }
			return o;
		}
		function ext(type, n) {
			var data = bin(n);
			if (type === -1) { return timestamp(data); }
			return { ext: type, data: data };
		}
		/** The timestamp extension: 32-bit seconds, 64-bit (30-bit ns + 34-bit s), or 96-bit (32-bit ns + 64-bit s). → ms. */
		function timestamp(d) {
			var v = new DataView(d.buffer, d.byteOffset, d.byteLength);
			if (d.length === 4) { return v.getUint32(0) * 1000; }
			if (d.length === 8) {
				var hi = v.getUint32(0);
				var lo = v.getUint32(4);
				var ns = hi >>> 2;
				var sec = (hi & 3) * 4294967296 + lo;
				return sec * 1000 + Math.floor(ns / 1e6);
			}
			if (d.length === 12) {
				var ns2 = v.getUint32(0);
				var sec2 = v.getInt32(4) * 4294967296 + v.getUint32(8);
				return sec2 * 1000 + Math.floor(ns2 / 1e6);
			}
			throw new Error('MessagePack: bad timestamp length ' + d.length);
		}

		function value() {
			var b = u8();
			if (b <= 0x7f) { return b; }
			if (b >= 0xe0) { return b - 0x100; }
			if (b >= 0x80 && b <= 0x8f) { return map(b & 0x0f); }
			if (b >= 0x90 && b <= 0x9f) { return arr(b & 0x0f); }
			if (b >= 0xa0 && b <= 0xbf) { return str(b & 0x1f); }
			switch (b) {
				case 0xc0: return null;
				case 0xc2: return false;
				case 0xc3: return true;
				case 0xc4: return bin(u8());
				case 0xc5: return bin(u16());
				case 0xc6: return bin(u32());
				case 0xc7: { var n7 = u8(); return ext(i8(), n7); }
				case 0xc8: { var n8 = u16(); return ext(i8(), n8); }
				case 0xc9: { var n9 = u32(); return ext(i8(), n9); }
				case 0xca: { need(4); var f = view.getFloat32(pos); pos += 4; return f; }
				case 0xcb: { need(8); var d = view.getFloat64(pos); pos += 8; return d; }
				case 0xcc: return u8();
				case 0xcd: return u16();
				case 0xce: return u32();
				case 0xcf: return u64();
				case 0xd0: return i8();
				case 0xd1: return i16();
				case 0xd2: return i32();
				case 0xd3: return i64();
				case 0xd4: return ext(i8(), 1);
				case 0xd5: return ext(i8(), 2);
				case 0xd6: return ext(i8(), 4);
				case 0xd7: return ext(i8(), 8);
				case 0xd8: return ext(i8(), 16);
				case 0xd9: return str(u8());
				case 0xda: return str(u16());
				case 0xdb: return str(u32());
				case 0xdc: return arr(u16());
				case 0xdd: return arr(u32());
				case 0xde: return map(u16());
				case 0xdf: return map(u32());
			}
			throw new Error('MessagePack: unknown type byte 0x' + b.toString(16) + ' at ' + (pos - 1));
		}

		var v = value();
		return { value: v, end: pos };
	}

	function toBytes(input) {
		if (input instanceof Uint8Array) { return input; }
		if (input instanceof ArrayBuffer) { return new Uint8Array(input); }
		if (ArrayBuffer.isView(input)) { return new Uint8Array(input.buffer, input.byteOffset, input.byteLength); }
		throw new Error('MessagePack: decode needs bytes');
	}

	function decode(input, at) {
		var bytes = toBytes(input);
		if (at !== undefined) { return decodeOne(bytes, at); }
		var r = decodeOne(bytes, 0);
		if (r.end !== bytes.length) { throw new Error('MessagePack: ' + (bytes.length - r.end) + ' bytes left over'); }
		return r.value;
	}

	function encode(value) {
		var out = [];
		function push8(b) { out.push(b & 0xff); }
		function push16(v) { out.push((v >>> 8) & 0xff, v & 0xff); }
		function push32(v) { out.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff); }
		function pushBytes(b) { for (var i = 0; i < b.length; i++) { out.push(b[i]); } }
		function utf8(s) { return utf8Encoder ? utf8Encoder.encode(s) : Buffer.from(s, 'utf8'); }

		function write(v) {
			if (v === null || v === undefined) { push8(0xc0); return; }
			if (v === true) { push8(0xc3); return; }
			if (v === false) { push8(0xc2); return; }
			if (typeof v === 'number') {
				if (Number.isInteger(v) && Math.abs(v) <= 0xffffffff) {
					if (v >= 0) {
						if (v <= 0x7f) { push8(v); } else if (v <= 0xff) { push8(0xcc); push8(v); } else if (v <= 0xffff) { push8(0xcd); push16(v); } else { push8(0xce); push32(v); }
					} else if (v >= -32) { push8(v); } else if (v >= -128) { push8(0xd0); push8(v); } else if (v >= -32768) { push8(0xd1); push16(v); } else if (v >= -2147483648) { push8(0xd2); push32(v); } else {
						writeFloat(v);
					}
					return;
				}
				writeFloat(v);
				return;
			}
			if (typeof v === 'string') {
				var s = utf8(v);
				var n = s.length;
				if (n <= 31) { push8(0xa0 | n); } else if (n <= 0xff) { push8(0xd9); push8(n); } else if (n <= 0xffff) { push8(0xda); push16(n); } else { push8(0xdb); push32(n); }
				pushBytes(s);
				return;
			}
			if (v instanceof Uint8Array) {
				var bn = v.length;
				if (bn <= 0xff) { push8(0xc4); push8(bn); } else if (bn <= 0xffff) { push8(0xc5); push16(bn); } else { push8(0xc6); push32(bn); }
				pushBytes(v);
				return;
			}
			if (Array.isArray(v)) {
				var an = v.length;
				if (an <= 15) { push8(0x90 | an); } else if (an <= 0xffff) { push8(0xdc); push16(an); } else { push8(0xdd); push32(an); }
				for (var i = 0; i < an; i++) { write(v[i]); }
				return;
			}
			if (typeof v === 'object' && typeof v.ext === 'number' && v.data instanceof Uint8Array) {
				var en = v.data.length;
				if (en === 1 || en === 2 || en === 4 || en === 8 || en === 16) {
					push8({ 1: 0xd4, 2: 0xd5, 4: 0xd6, 8: 0xd7, 16: 0xd8 }[en]);
				} else if (en <= 0xff) { push8(0xc7); push8(en); } else if (en <= 0xffff) { push8(0xc8); push16(en); } else { push8(0xc9); push32(en); }
				push8(v.ext);
				pushBytes(v.data);
				return;
			}
			if (typeof v === 'object') {
				var keys = Object.keys(v);
				var mn = keys.length;
				if (mn <= 15) { push8(0x80 | mn); } else if (mn <= 0xffff) { push8(0xde); push16(mn); } else { push8(0xdf); push32(mn); }
				for (var k = 0; k < mn; k++) { write(keys[k]); write(v[keys[k]]); }
				return;
			}
			throw new Error('MessagePack: can\'t encode ' + typeof v);
		}
		function writeFloat(v) {
			var b = new Uint8Array(8);
			new DataView(b.buffer).setFloat64(0, v);
			push8(0xcb);
			pushBytes(b);
		}
		write(value);
		return new Uint8Array(out);
	}

	/** A date (ms since 1970) as the timestamp extension, 96-bit form (any date, ms kept), for encode(). */
	function timestamp(ms) {
		var sec = Math.floor(ms / 1000);
		var data = new Uint8Array(12);
		var v = new DataView(data.buffer);
		v.setUint32(0, Math.round((ms - sec * 1000) * 1e6));
		v.setInt32(4, Math.floor(sec / 4294967296));
		v.setUint32(8, sec >>> 0);
		return { ext: -1, data: data };
	}

	return { decode: decode, encode: encode, timestamp: timestamp };
}));
