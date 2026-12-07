// Stored Red Mist laps (LoadSessionLaps rows: one full CarPosition per car per lap, JSON short keys)
// turned back into what the live hub sends: CarPosition arrays and the patches between them.
// Used by tests/redmist.test.js and tests/redmist-fake-hub.js. Key order: docs/redmist.md, "Shapes".
'use strict';

const CAR_KEYS = ['eid', 'sid', 'n', 'tp', 'class', 'bt', 'bl', 'ibt', 'btc', 'cg', 'cd', 'og', 'od', 'ttm', 'ltm', 'llp', 'psc',
	'lastLapPitted', 'llo', 'llic', 'ovp', 'clp', 'osp', 'opg', 'icsp', 'cpg', 'ompg', 'cmpg', 'pl', 'pw', 'bf', 'enp', 'psf', 'exp',
	'ip', 'lip', 'ln', 'st', 'flg', 'lflg', 'lhlf', 'csec', 'plt', 'lstt', 'dn', 'did', 'vid', 'lat', 'lon', 'mcs', 'iw', 'faic', 'temp',
	'precip', 'spd', 'pet', 'pdm', 'sv', 'pse', 'fz', 'ds', 'hg', 'cgft', 'cdft', 'ogft', 'odft', 'lapposp', 'sb', 'gh', 'pph', 'pst',
	'lpsd', 'sec'];
const DATE_KEYS = ['pet', 'pst'];

function toMs(t) {
	const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(String(t || ''));
	return m ? Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) : null;
}
function hms(ms) {
	const s = Math.floor(ms / 1000);
	const p = (n) => String(n).padStart(2, '0');
	return p(Math.floor(s / 3600)) + ':' + p(Math.floor(s / 60) % 60) + ':' + p(s % 60);
}

/** One stored row → a full CarPosition array. date(v) turns a date field into what the wire carries. */
function carArray(row, date) {
	return CAR_KEYS.map((k) => {
		const v = row[k] === undefined ? null : row[k];
		return DATE_KEYS.includes(k) && v !== null ? (date ? date(v) : v) : v;
	});
}

/** The patch from one full array to the next: the number, and every field that changed (nil elsewhere). */
function patch(before, after) {
	return after.map((v, i) => (i === 2 || before === null || JSON.stringify(before[i]) !== JSON.stringify(v) ? v : null));
}

function sessionArray(fields) {
	const a = new Array(38).fill(null);
	for (const [i, v] of Object.entries(fields)) { a[Number(i)] = v; }
	return a;
}

/**
 * The stored session as a live feed: events in race-time order, each
 * { atMs (race time), session (a SessionStatePatch array) | cars ([patches]) }.
 * A session patch with the race clock every second of race time (only what
 * changed, as Red Mist sends: no session id or name); each car's patch when
 * it completes a lap. Rows are sorted by race time first.
 */
function replay(rows, opts) {
	opts = opts || {};
	const sorted = rows.slice().sort((a, b) => toMs(a.ttm) - toMs(b.ttm));
	const last = {};
	const out = [];
	let clock = 0;
	for (const row of sorted) {
		const at = toMs(row.ttm);
		for (; clock + 1000 <= at; clock += 1000) {
			out.push({ atMs: clock + 1000, session: sessionArray({ 7: hms(clock + 1000) }) });
		}
		const full = carArray(row, opts.date);
		out.push({ atMs: at, cars: [patch(last[row.n] || null, full)] });
		last[row.n] = full;
	}
	return out;
}

/** The snapshot at race time atMs: every car's latest row then, as a full SessionState array. */
function snapshotAt(rows, atMs, opts) {
	opts = opts || {};
	const latest = {};
	for (const r of rows) {
		if (toMs(r.ttm) <= atMs && (!latest[r.n] || toMs(latest[r.n].ttm) < toMs(r.ttm))) { latest[r.n] = r; }
	}
	const cars = Object.values(latest);
	const any = rows[0] || {};
	return sessionArray({
		0: Number(any.eid), 1: 'Test event', 2: opts.sid === undefined ? Number(any.sid) : opts.sid, 3: opts.name === undefined ? 'Sunday - 7 hour' : opts.name, 4: 0, 5: opts.timeToGo || '06:00:00',
		6: '', 7: hms(atMs), 8: false, 12: true,
		13: cars.map((r) => [r.n, 'Team ' + r.n, 'Team ' + r.n, r.class]),
		14: cars.map((r) => carArray(r, opts.date)),
		15: opts.flag === undefined ? 1 : opts.flag,
	});
}

module.exports = { CAR_KEYS, carArray, patch, replay, snapshotAt, toMs, hms };
