// The demo's telemetry replay: our car's recorded telemetry (a pack from demo/pack-telemetry.js) sent to
// RaceWorks' /api/telemetry the way the podium-tap bridge sends it: gzip JSON batches of contract items
// (session, sample, lap, flag) with the X-Podium-Tap-Key header, retried until accepted.
//   finished: every item with its recorded times, as fast as the server takes them
//   sim:      times moved onto the replay clock (wall = epochMs + (utc - greenUtcMs - t0) / speed), each item
//             sent when its moment comes; items from before the moment the replay starts go at once
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');

function loadPack(file) {
	return JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
}

/**
 * The pack as the bridge's items, in send order: [{at (wall ms it is due), item}].
 * opts: { sim: bool, epochMs, speed, t0 (race time at epochMs), greenUtcMs }.
 */
function itemsOf(pack, opts) {
	const sim = !!opts.sim;
	const speed = sim ? Number(opts.speed || 4) : 1;
	const keepGap = 1000 * speed;
	const list = [];
	pack.sessions.forEach((s) => {
		const ui = s.channels.indexOf('Utc');
		const first = s.rows[0][ui];
		list.push([first - 1, 0, { kind: 'session', device: { id: 'demo-979', name: '979', streamingKey: 'demo-979' },
			event: { id: 'demo-event', name: 'WRL @ COTA 2026' }, start_time: isoSecs(first),
			channels: s.channels.map((c) => ({ name: c, units: '', sample_rate: 10 })) }]);
		let kept = null;
		s.rows.forEach((r) => {
			const u = r[ui];
			if (kept !== null && u - kept < keepGap) { return; }
			kept = u;
			const data = {};
			s.channels.forEach((c, i) => { if (r[i] !== null) { data[c] = r[i]; } });
			data.Utc = Math.trunc(u);
			list.push([u, 1, { kind: 'sample', utc: Math.trunc(u), data }]);
		});
	});
	pack.laps.forEach((l) => list.push([l.end_utc, 2, l]));
	pack.flags.forEach((f) => list.push([f.start_utc, 1.5, f]));
	list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	if (!sim) { return list.map(([u, , item]) => ({ at: u, item })); }
	const virt = (u) => opts.epochMs + (u - opts.greenUtcMs - opts.t0) / speed;
	return list.filter(([u]) => u - opts.greenUtcMs >= -1800000).map(([u, , item]) => {
		const it = JSON.parse(JSON.stringify(item));
		['utc', 'start_utc', 'end_utc'].forEach((k) => { if (k in it) { it[k] = Math.trunc(virt(it[k])); } });
		if (it.kind === 'sample') { it.data.Utc = it.utc; }
		if (it.kind === 'session') { it.start_time = isoSecs(virt(u)); }
		return { at: virt(u), item: it };
	});
}
const isoSecs = (ms) => new Date(Math.trunc(ms / 1000) * 1000).toISOString().replace('.000Z', '+00:00');

/** POSTs one batch; resolves true when accepted, false to retry. A 4xx other than 408/429 is dropped (logged), as the bridge does. */
async function post(url, key, items, log) {
	const batch = { v: 1, batch_id: crypto.randomUUID(), sent_utc: Date.now(), event_device_id: 'demo-event', bridge_id: null, items };
	try {
		const res = await fetch(url, { method: 'POST', body: zlib.gzipSync(JSON.stringify(batch)),
			headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'X-Podium-Tap-Key': key } });
		if (res.ok) { return true; }
		if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
			log('telemetry batch rejected:', res.status, (await res.text()).slice(0, 300));
			return true;
		}
		log('telemetry HTTP', res.status, '; retrying');
	} catch (e) {
		log('telemetry unreachable:', e.message, '; retrying');
	}
	return false;
}

/** Sends the timed items: each when its moment comes, in batches of at most 2000, flushed every second. */
function run(timed, opts) {
	const log = opts.log || (() => {});
	let i = 0, stopped = false, sending = false;
	const queue = [];
	return new Promise((resolve) => {
		const timer = setInterval(async () => {
			if (sending) { return; }
			const now = Date.now();
			while (i < timed.length && timed[i].at <= now) { queue.push(timed[i++].item); }
			sending = true;
			while (queue.length && !stopped) {
				const chunk = queue.slice(0, 2000);
				if (!(await post(opts.url, opts.key, chunk, log))) { break; }
				queue.splice(0, chunk.length);
			}
			sending = false;
			if ((i >= timed.length && !queue.length) || stopped) {
				clearInterval(timer);
				log('telemetry done:', i, 'items');
				resolve(i);
			}
		}, 1000);
		opts.onStop && opts.onStop(() => { stopped = true; });
	});
}

module.exports = { loadPack, itemsOf, run };
