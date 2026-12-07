// The live field at a moment of a real race, from tests/fixtures/field-cota-race{1,2}.json (Red Mist's
// stored laps, cut by hand): an RMonitor.Session fed the Race Monitor lines the timing would have sent up
// to race time atMs, so the windows' code sees what field-timing.js would hold.
//   session(race, atMs, { redMist })  redMist: also Red Mist's extras, as public/js/redmist.js keeps them
//                                     (car.driver, car.pitCount, car.lastLapPitted, car.inPit, and each
//                                     crossing's pit, driver and track flag); without it, Race Monitor only.
//   lapOf(race, car, lap)             one fixture lap: { lap, totalMs, lapMs, pit, flag, driver }
//   raceTimeAt(race, car, lap)        the race time when that car finished that lap
'use strict';
const R = require('../public/js/rmonitor.js');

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
	s.startedAt = 0;
	s.flag = 'Green';
	if (opts.redMist) {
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
	return s;
}

module.exports = { session, lapOf, raceTimeAt, stopsOf, load };
