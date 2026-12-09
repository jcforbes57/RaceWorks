// A minimal WebSocket (RFC 6455) for the Red Mist stand-ins (tests/redmist-fake-hub.js, demo/hub.js) and their tests:
// accept() is the server side of an HTTP upgrade; Client is a browser-like WebSocket that talks to them from Node.
'use strict';
const crypto = require('crypto');
const http = require('http');

/** Frames over a socket: send(text or bytes), close(), and onMessage(text or Uint8Array) for each data frame. mask: the client side. */
function wire(socket, onMessage, mask) {
	let buf = Buffer.alloc(0);
	const frame = (op, payload) => {
		const n = payload.length;
		const m = mask ? 0x80 : 0;
		const head = n < 126 ? Buffer.from([0x80 | op, m | n]) : n < 65536 ? Buffer.from([0x80 | op, m | 126, n >> 8, n & 0xff])
			: Buffer.concat([Buffer.from([0x80 | op, m | 127, 0, 0, 0, 0]), (() => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; })()]);
		if (!mask) { return Buffer.concat([head, payload]); }
		const key = crypto.randomBytes(4);
		const body = Buffer.from(payload);
		for (let i = 0; i < n; i++) { body[i] ^= key[i % 4]; }
		return Buffer.concat([head, key, body]);
	};
	const ws = {
		open: true,
		send(data) {
			if (!ws.open) { return; }
			const bin = typeof data !== 'string';
			socket.write(frame(bin ? 2 : 1, bin ? Buffer.from(data) : Buffer.from(data, 'utf8')));
		},
		close() { if (ws.open) { ws.open = false; try { socket.write(frame(8, Buffer.alloc(0))); socket.end(); } catch (e) { /* gone */ } } },
		onclose: null,
	};
	socket.on('data', (chunk) => {
		buf = Buffer.concat([buf, chunk]);
		for (;;) {
			if (buf.length < 2) { return; }
			const op = buf[0] & 0x0f;
			let len = buf[1] & 0x7f;
			let at = 2;
			if (len === 126) { if (buf.length < 4) { return; } len = buf.readUInt16BE(2); at = 4; } else if (len === 127) { if (buf.length < 10) { return; } len = buf.readUInt32BE(6); at = 10; }
			const masked = buf[1] & 0x80;
			const maskAt = at;
			if (masked) { at += 4; }
			if (buf.length < at + len) { return; }
			const payload = Buffer.from(buf.subarray(at, at + len));
			if (masked) { for (let i = 0; i < len; i++) { payload[i] ^= buf[maskAt + (i % 4)]; } }
			buf = buf.subarray(at + len);
			if (op === 8) { ws.open = false; socket.end(); return; }
			if (op === 9) { socket.write(frame(10, payload)); continue; }
			if (op === 1 || op === 2) { onMessage(op === 1 ? payload.toString('utf8') : new Uint8Array(payload)); }
		}
	});
	const gone = () => { if (ws.open) { ws.open = false; } if (ws.onclose) { const f = ws.onclose; ws.onclose = null; f(); } };
	socket.on('close', gone);
	socket.on('error', gone);
	return ws;
}

/** Answers the upgrade on socket; onMessage(text or Uint8Array) for each data frame. Returns {send, close, onclose}. */
function accept(req, socket, onMessage) {
	const key = req.headers['sec-websocket-key'];
	const acceptKey = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
	socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acceptKey + '\r\n\r\n');
	return wire(socket, onMessage, false);
}

/** A browser-like WebSocket client over ws:// (onopen, onmessage({data}), onclose({code, reason}), send, close). */
class Client {
	constructor(url) {
		this.binaryType = 'blob';
		this.onopen = this.onmessage = this.onclose = this.onerror = null;
		const u = new URL(url);
		const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, headers: {
			Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64') } });
		const fail = () => { if (this.onclose) { this.onclose({ code: 1006, reason: 'could not connect' }); } };
		req.on('error', fail);
		req.on('response', fail);
		req.on('upgrade', (res, socket, head) => {
			this.ws = wire(socket, (data) => { if (this.onmessage) { this.onmessage({ data: typeof data === 'string' ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) }); } }, true);
			this.ws.onclose = () => { if (this.onclose) { this.onclose({ code: 1000, reason: 'closed' }); } };
			if (head && head.length) { socket.unshift(head); }
			if (this.onopen) { this.onopen(); }
		});
		req.end();
	}
	send(data) { if (this.ws) { this.ws.send(data instanceof ArrayBuffer ? new Uint8Array(data) : data); } }
	close() { if (this.ws) { this.ws.close(); } }
}

module.exports = { accept, Client };
