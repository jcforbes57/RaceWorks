// Test helper: small RaceMonitor sessions built from exact lap times, and Red Mist's per-crossing marks.
const R = require('../public/js/rmonitor.js');

function fmt(ms) {
	const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), sec = (ms % 60000) / 1000;
	return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec.toFixed(3).padStart(6, '0')}`;
}

/** A one-class session of cars with exact lap times: each { no, laps: [ms, ...] }; with `toGo` (an h:mm:ss time to go) the stream ends on a flag line saying so. */
function mini(cars, toGo) {
	const s = new R.Session();
	s.feed(['$B,9,"Mini"', '$C,1,"GT4"', '$RMS,"race"'].concat(cars.map((c, i) => `$A,"${i + 1}","${c.no}","${i + 1}","Car","${c.no}","USA",1`)).join('\n'));
	const events = [];
	cars.forEach((c, i) => {
		let t = 0;
		c.laps.forEach((ms, k) => { t += ms; events.push({ id: String(i + 1), lap: k + 1, ms, t }); });
	});
	events.sort((a, b) => a.t - b.t);
	events.forEach((e) => s.feed(`$J,"${e.id}","${fmt(e.ms)}","${fmt(e.t)}"\n$G,1,"${e.id}",${e.lap},"${fmt(e.t)}"`));
	if (toGo) { s.feed(`$F,9999,"${toGo}","12:00:00","00:20:00","Green"`); }
	return s;
}
const lapsOf = (n, set) => Array.from({ length: n }, (_, k) => (set && set[k + 1]) || 100000);
/** Red Mist's marks on a car's crossings: pit (true/false) and track flag code, by lap. */
function mark(s, no, byLap) {
	s.byNumber(no).crossings.forEach((x) => { if (byLap[x.lap]) { Object.assign(x, byLap[x.lap]); } });
}

module.exports = { fmt, mini, lapsOf, mark };
