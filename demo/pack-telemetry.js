#!/usr/bin/env node
// Packs a race's telemetry, as the podium-tap bridge saved it (samples-*.csv, laps-*.csv, flags-*.csv), into
// the file the demo replays (demo/feed.js):
//   node demo/pack-telemetry.js --out race1.json.gz <bridge csv dir>...
// Samples are kept one per second (the replay never sends faster). Each lap's fuel-channel stats
// (first, last, n, min, max) are worked out from every sample, so the packed laps match the full-rate ones.
// The pack is the team's own data and stays out of the repository; bin/demo reads it from RW_DEMO_TELEMETRY.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const FUEL_STATS = ['calc_fuel_used_l', 'calc_fuel_refuels', 'calc_fuel_trusted', 'calc_fuel_undone'];
const KEEP_EVERY_MS = 1000;
const log = (...a) => console.log(new Date().toISOString(), ...a);

/** One CSV line into its fields (double-quoted fields may hold commas and doubled quotes). */
function csvLine(line) {
	const out = [];
	let cur = '', q = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (q) {
			if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') { q = false; } else { cur += ch; }
		} else if (ch === '"') { q = true; } else if (ch === ',') { out.push(cur); cur = ''; } else { cur += ch; }
	}
	out.push(cur);
	return out;
}
/** A CSV value as the bridge meant it: '' is none, a number is a number, anything else stays text. */
function num(v) {
	if (v === '' || v === undefined) { return null; }
	const n = Number(v);
	return Number.isFinite(n) ? n : v;
}
function readCsv(file) {
	const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l !== '');
	if (!lines.length) { return []; }
	const head = csvLine(lines[0]);
	return lines.slice(1).map((l) => { const f = csvLine(l); const r = {}; head.forEach((h, i) => { r[h] = f[i] === undefined ? '' : f[i]; }); return r; });
}
const files = (dirs, kind) => dirs.flatMap((d) => fs.readdirSync(d).filter((f) => f.startsWith(kind + '-') && f.endsWith('.csv')).sort().map((f) => path.join(d, f)));

/** Laps from laps-*.csv as the bridge's lap items: fuel at the line and used, and each channel's min/max/avg. */
function readLaps(dirs) {
	const laps = [];
	files(dirs, 'laps').forEach((f) => readCsv(f).forEach((r) => {
		if (!r.end_utc || !r.start_utc) { return; }
		const fuel = {}, stats = {};
		Object.keys(r).forEach((k) => {
			const v = r[k];
			if (k.endsWith('_at_line')) { (fuel[k.slice(0, -8)] = fuel[k.slice(0, -8)] || {}).at_line = num(v); } else if (k.endsWith('_used') && (k.slice(0, -5) + '_at_line') in r) { (fuel[k.slice(0, -5)] = fuel[k.slice(0, -5)] || {}).used = num(v); } else if (['_min', '_max', '_avg'].includes(k.slice(-4)) && v !== '') { (stats[k.slice(0, -4)] = stats[k.slice(0, -4)] || {})[k.slice(-3)] = num(v); }
		});
		laps.push({ kind: 'lap', lap: Math.trunc(Number(r.lap)), lap_channel: r.lap_channel, lap_time_s: num(r.lap_time_s), lap_time_source: r.lap_time_source,
			start_utc: Math.trunc(Number(r.start_utc)), end_utc: Math.trunc(Number(r.end_utc)), partial: r.partial === 'True',
			laps_skipped: Math.trunc(Number(r.laps_skipped || 0)), fuel, stats });
	}));
	return laps.sort((a, b) => a.end_utc - b.end_utc);
}
function readFlags(dirs) {
	return files(dirs, 'flags').flatMap((f) => readCsv(f).map((r) => ({ kind: 'flag', scope: r.scope, state: r.state, label: r.label, level: r.level,
		code: Math.trunc(Number(r.code || 0)), start_utc: Math.trunc(Number(r.start_utc)) })));
}

/** A samples file: its channels, the rows kept, and the fuel stats of every lap it covers. */
async function readSamples(file, laps) {
	const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
	let head = null, ui = -1, fuelAt = [], last = null, li = 0;
	const rows = [];
	for await (const line of rl) {
		if (line === '') { continue; }
		const f = csvLine(line);
		if (!head) { head = f; ui = head.indexOf('Utc'); fuelAt = FUEL_STATS.map((c) => [c, head.indexOf(c)]).filter((x) => x[1] >= 0); continue; }
		const u = Number(f[ui]);
		if (!Number.isFinite(u)) { continue; }
		if (last === null || u - last >= KEEP_EVERY_MS) { last = u; rows.push(f.map(num)); }
		while (li < laps.length && laps[li].end_utc < u) { li++; }
		for (let k = li; k < Math.min(li + 2, laps.length); k++) {
			const L = laps[k];
			if (L.start_utc > u || u > L.end_utc) { continue; }
			fuelAt.forEach(([c, i]) => {
				if (f[i] === '' || f[i] === undefined) { return; }
				const v = Number(f[i]);
				const s = L.stats[c] = L.stats[c] || {};
				if (!('first' in s)) { s.first = v; }
				s.last = v; s.n = (s.n || 0) + 1;
				s.min = Math.min('min' in s ? s.min : v, v); s.max = Math.max('max' in s ? s.max : v, v);
			});
		}
	}
	return head && rows.length ? { channels: head, rows } : null;
}

async function main() {
	const args = process.argv.slice(2);
	const oi = args.indexOf('--out');
	if (oi < 0 || !args[oi + 1]) { console.error('usage: pack-telemetry.js --out <file.json.gz> <bridge csv dir>...'); process.exit(2); }
	const out = args[oi + 1];
	const dirs = args.filter((a, i) => i !== oi && i !== oi + 1);
	if (!dirs.length) { console.error('no bridge csv directory given'); process.exit(2); }
	const laps = readLaps(dirs);
	const sessions = [];
	for (const f of files(dirs, 'samples')) {
		const s = await readSamples(f, laps);
		if (s) { sessions.push(s); log(path.basename(f), s.rows.length, 'rows kept'); }
	}
	const pack = { v: 1, made: 'demo/pack-telemetry.js from ' + dirs.map((d) => path.basename(d)).join(', ') + ', one sample a second',
		sessions, laps, flags: readFlags(dirs) };
	fs.writeFileSync(out, zlib.gzipSync(JSON.stringify(pack), { level: 9 }));
	log('wrote', out, fs.statSync(out).size, 'bytes:', sessions.length, 'sessions,', laps.length, 'laps,', pack.flags.length, 'flags');
}
if (require.main === module) { main().catch((e) => { console.error(e); process.exit(1); }); }
module.exports = { csvLine, num };
