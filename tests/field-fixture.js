// The live field at a moment of a real race, from tests/fixtures/field-cota-race{1,2}.json (Red Mist's
// stored laps, cut by hand): an RMonitor.Session fed the Race Monitor lines the timing would have sent up
// to race time atMs, so the windows' code sees what field-timing.js would hold.
//   session(race, atMs, { redMist })  redMist: also Red Mist's extras, as public/js/redmist.js keeps them
//                                     (car.driver, car.pitCount, car.lastLapPitted, car.inPit, and each
//                                     crossing's pit, driver and track flag); without it, Race Monitor only.
//                                     startedAt: the wall clock ms of race time 0 (default 0, so race time is
//                                     the clock); a page with a real clock passes its now less atMs.
//                                     gps: also each car's GPS (implies redMist), as Red Mist would send it at
//                                     atMs: placed on the bundled COTA outline by timing (the fraction of the
//                                     lap in progress run so far, at that lap's real time), and for a car in a
//                                     stop, a real pit-lane fix from tests/fixtures/redmist-cota-pitlane.json
//                                     with its pit phase. Red Mist's stored laps hold GPS only at the line,
//                                     so on-track positions can't be cut from them. Cars with no lap in
//                                     progress (finished, retired) have none.
//   lapOf(race, car, lap)             one fixture lap: { lap, totalMs, lapMs, pit, flag, driver }
//   raceTimeAt(race, car, lap)        the race time when that car finished that lap
'use strict';
const R = require('../public/js/rmonitor.js');
const T = require('../public/js/track-map-core.js');

/** A stop's pit lane: entered for its first PIT_ENTER_MS, exiting for its last PIT_EXIT_MS, in the box between. */
const PIT_ENTER_MS = 15000;
const PIT_EXIT_MS = 20000;
/** Where a pit lap leaves the track for the pit lane, as a fraction of a green lap. */
const PIT_IN_FRAC = 0.95;

const cache = {};
function load(race) {
	if (!cache[race]) { cache[race] = require('./fixtures/field-cota-race' + race + '.json'); }
	return cache[race];
}

function hms(ms) {
	const p = (n, w) => String(n).padStart(w || 2, '0');
	return p(Math.floor(ms / 3600000)) + ':' + p(Math.floor(ms / 60000) % 60) + ':' + p(Math.floor(ms / 1000) % 60) + '.' + p(ms % 1000, 3);
}

function lapRow(car, l) {
	return { lap: l[0], totalMs: l[1], lapMs: l[2], pit: !!l[3], flag: l[4], driver: l[5] ? 'Driver ' + car.n + '-' + l[5] : '' };
}

function lapOf(race, number, lap) {
	const car = load(race).cars.find((c) => c.n === String(number));
	const l = car && car.laps.find((x) => x[0] === lap);
	return l ? lapRow(car, l) : null;
}

function raceTimeAt(race, number, lap) {
	const l = lapOf(race, number, lap);
	return l ? l.totalMs : null;
}

/** A pit lap right after another is the same stop (in-lap and out-lap both cross the line in the pit lane). Lap 1 from the pit lane isn't a stop. */
function stopsOf(laps) {
	let n = 0;
	let last = null;
	let prev = false;
	laps.forEach((l) => {
		if (l.pit && l.lap > 1) {
			if (!prev) { n++; }
			last = l.lap;
		}
		prev = l.pit && l.lap > 1;
	});
	return { count: n, lastLap: last };
}

function session(race, atMs, opts) {
	opts = opts || {};
	const doc = load(race);
	const s = new R.Session();
	const classes = [...new Set(doc.cars.map((c) => c.cls))];
	const lines = ['$B,"' + race + '","WRL COTA Race ' + race + '"', '$RMS,"race"'];
	classes.forEach((cls, i) => lines.push('$C,' + (i + 1) + ',"' + cls + '"'));
	doc.cars.forEach((c) => lines.push('$COMP,"' + c.n + '","' + c.n + '",' + (classes.indexOf(c.cls) + 1) + ',"","","",""'));
	s.feed(lines.join('\n'), 0);
	// Every crossing up to atMs, in race-time order, with the running order at that moment.
	const events = [];
	doc.cars.forEach((c) => c.laps.forEach((l) => { if (l[1] <= atMs) { events.push({ car: c, row: lapRow(c, l) }); } }));
	events.sort((a, b) => a.row.totalMs - b.row.totalMs);
	const state = {};
	events.forEach((e) => {
		state[e.car.n] = e.row;
		const order = Object.keys(state).sort((a, b) => state[b].lap - state[a].lap || state[a].totalMs - state[b].totalMs);
		const pos = order.indexOf(e.car.n) + 1;
		s.feed('$G,' + pos + ',"' + e.car.n + '",' + e.row.lap + ',"' + hms(e.row.totalMs) + '"\n$J,"' + e.car.n + '","' + hms(e.row.lapMs) + '","' + hms(e.row.totalMs) + '"', 0);
	});
	// Final positions for everyone (Race Monitor resends the order as cars cross).
	const order = Object.keys(state).sort((a, b) => state[b].lap - state[a].lap || state[a].totalMs - state[b].totalMs);
	order.forEach((n, i) => { s.cars[n].position = i + 1; });
	s.startedAt = opts.startedAt || 0;
	s.flag = 'Green';
	if (opts.redMist || opts.gps) {
		s.source = 'redmist';
		doc.cars.forEach((c) => {
			const car = s.cars[c.n];
			const laps = c.laps.filter((l) => l[1] <= atMs).map((l) => lapRow(c, l));
			if (!car || !laps.length) { return; }
			const st = stopsOf(laps);
			car.driver = laps[laps.length - 1].driver;
			car.pitCount = st.count;
			car.lastLapPitted = st.lastLap;
			car.inPit = false;
			car.crossings.forEach((x) => {
				const l = laps.find((r) => r.totalMs === x.totalMs);
				if (l) { x.pit = l.pit && l.lap > 1; x.driver = l.driver; x.flag = l.flag; }
			});
		});
	}
	if (opts.gps) { placeGps(doc, s, atMs); }
	return s;
}

let cota = null;
function placeGps(doc, s, atMs) {
	if (!cota) { cota = T.build(require('../src/tracks/cota.json').outline); }
	const pitLane = require('./fixtures/redmist-cota-pitlane.json').phases;
	doc.cars.forEach((c, i) => {
		const car = s.cars[c.n];
		if (!car) { return; }
		const laps = c.laps.map((l) => lapRow(c, l));
		const next = laps.find((l) => l.totalMs > atMs);
		const last = laps.filter((l) => l.totalMs <= atMs).pop();
		car.lat = null; car.lon = null; car.speedMph = null; car.lapPercent = null; car.pitPhase = '';
		if (!next || !(next.lapMs > 0)) { return; }
		const fromMs = last ? last.totalMs : 0;
		const ranMs = atMs - fromMs;
		const green = laps.filter((l) => l.totalMs <= atMs && !l.pit && l.flag === 1 && l.lap > 1).map((l) => l.lapMs);
		const greenMs = green.length ? green.sort((a, b) => a - b)[green.length >> 1] : next.lapMs;
		if (next.pit && next.lap > 1 && ranMs >= greenMs * PIT_IN_FRAC) {
			const inMs = ranMs - greenMs * PIT_IN_FRAC;
			const phase = next.totalMs - atMs < PIT_EXIT_MS ? 'exiting' : inMs < PIT_ENTER_MS ? 'entered' : 'in box';
			const fixes = pitLane[phase];
			[car.lat, car.lon] = fixes[i % fixes.length];
			car.inPit = true;
			car.pitPhase = phase;
			car.speedMph = phase === 'in box' ? 0 : 35;
			return;
		}
		const frac = Math.min(ranMs / (next.pit ? greenMs : next.lapMs), 0.999);
		const xy = T.pointAt(cota, frac);
		[car.lat, car.lon] = T.toLatLon(cota, xy[0], xy[1]);
		car.lapPercent = Math.round(frac * 100);
		car.speedMph = Math.round(cota.length / ((next.pit ? greenMs : next.lapMs) / 1000) * 2.23694);
	});
}

module.exports = { session, lapOf, raceTimeAt, stopsOf, load, PIT_ENTER_MS, PIT_EXIT_MS };
