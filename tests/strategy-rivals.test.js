// Tests for public/js/strategy-rivals.js (rivals' stops and yellow pits). Run: node tests/strategy-rivals.test.js
const assert = require('assert');
const R = require('../public/js/rmonitor.js');
const RV = require('../public/js/strategy-rivals.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e.stack || e.message)); process.exitCode = 1; }
}

const { fmt, mini, lapsOf, mark } = require('./mini-session.js');
const GREEN_LOSS = 75000;
const YELLOW_LOSS = 35000;
const YELLOW_LAP = 200000;

/*
 * A 4 h race, 2 h in. Four GT4 cars (class 1) and two GTO cars (class 2).
 * Each car pits after a fixed number of laps (its stint), losing 75 s under
 * green. A yellow runs from race time yFrom to yTo (laps that start in it
 * take 200 s); a car listed in yellowPit pits on its first yellow lap
 * instead, losing 35 s, and its stint count starts again from there.
 */
function race(opts) {
	opts = opts || {};
	const yFrom = opts.yFrom === undefined ? 5000000 : opts.yFrom;
	const yTo = opts.yTo === undefined ? 5600000 : opts.yTo;
	const until = opts.until || 7200000;
	const cars = [
		{ id: '1', no: '979', cls: 1, lap: 140500, stint: 22 },   // us
		{ id: '2', no: '11', cls: 1, lap: 140000, stint: 20 },
		{ id: '3', no: '22', cls: 1, lap: 141000, stint: 15, yellowPit: true },
		{ id: '4', no: '33', cls: 1, lap: 139000, stint: 30 },
		{ id: '5', no: '7', cls: 2, lap: 130000, stint: 24 },
		{ id: '6', no: '8', cls: 2, lap: 131000, stint: 24 }
	];
	const events = [];
	cars.forEach(c => {
		let t = 0;
		let since = 0;
		let pittedInYellow = false;
		c.pits = [];
		for (let lap = 1; ; lap++) {
			const yellow = t >= yFrom && t < yTo;
			let ms = yellow ? YELLOW_LAP : c.lap;
			let pit = false;
			since++;
			if (yellow && c.yellowPit && !pittedInYellow) {
				ms += YELLOW_LOSS; pittedInYellow = true; pit = true;
			} else if (since === c.stint) {
				ms += yellow ? YELLOW_LOSS : GREEN_LOSS; pit = true;
			}
			if (t + ms > until) { break; }
			if (pit) { since = 0; c.pits.push(lap); }
			t += ms;
			events.push({ c, lap, ms, t });
		}
	});
	events.sort((a, b) => a.t - b.t);
	const s = new R.Session();
	s.feed(['$B,9,"WRL COTA Race 1"', '$C,1,"GT4"', '$C,2,"GTO"', '$RMS,"race"']
		.concat(cars.map(c => `$A,"${c.id}","${c.no}","${c.id}","Car","${c.no}","USA",${c.cls}`)).join('\n'));
	const at = {};
	events.forEach(e => {
		at[e.c.id] = e;
		s.feed(`$J,"${e.c.id}","${fmt(e.ms)}","${fmt(e.t)}"\n$G,1,"${e.c.id}",${e.lap},"${fmt(e.t)}"`);
	});
	// Running order at the end: laps, then race time.
	const order = cars.slice().sort((a, b) => at[b.id].lap - at[a.id].lap || at[a.id].t - at[b.id].t);
	s.feed(order.map((c, i) => `$G,${i + 1},"${c.id}",${at[c.id].lap},"${fmt(at[c.id].t)}"`).join('\n'));
	s.feed(`$F,9999,"${fmt(14400000 - until)}","12:00:00","${fmt(until)}","${opts.flag || 'Green'}"`);
	return { s, cars, at, until };
}

const NOW = 1800000000000;
const END = NOW + 7200000;   // 2 h to go

test('only our class, in class order, our car marked', () => {
	const { s } = race();
	const rows = RV.analyse(s, '979', NOW, END);
	assert.strictEqual(rows.length, 4);
	assert.deepStrictEqual(rows.map(r => r.pos), [1, 2, 3, 4]);
	assert.deepStrictEqual(rows.map(r => r.car).sort(), ['11', '22', '33', '979']);
	assert.strictEqual(rows.filter(r => r.us).length, 1);
	assert.strictEqual(rows.find(r => r.us).car, '979');
	assert.strictEqual(rows.find(r => r.us).gapS, 0);
});

test('stops come from lap times; a yellow everyone runs slow is not a stop', () => {
	const { s, cars } = race();
	const rows = RV.analyse(s, '979', NOW, END);
	cars.filter(c => c.cls === 1).forEach(c => {
		const r = rows.find(x => x.car === c.no);
		assert.strictEqual(r.stops, c.pits.length, '#' + c.no + ' pitted on ' + c.pits.join(',') + ', saw ' + r.stops);
		assert.strictEqual(r.lapsSinceStop, r.laps - c.pits[c.pits.length - 1], '#' + c.no + ' laps since the last stop');
	});
});

test('typical stint is the median of completed stints; confidence follows how many', () => {
	const { s } = race();
	const rows = RV.analyse(s, '979', NOW, END);
	const by = no => rows.find(r => r.car === no);
	assert.strictEqual(by('11').stintLapsTypical, 20);
	assert.strictEqual(by('11').confidence, 'med', 'its second 20-lap stop fell under the yellow: one green-ended tank');
	assert.strictEqual(by('22').stintLapsTypical, 15, 'the short stint ended by its yellow stop does not move the median');
	assert.strictEqual(by('33').stintLapsTypical, 30);
	assert.strictEqual(by('33').confidence, 'med', 'one completed 30-lap stint so far');
});

test('stops left: laps to the flag past this stint, a typical stint at a time', () => {
	const { s } = race();
	const r = RV.analyse(s, '979', NOW, END).find(x => x.car === '11');
	const lapsToFlag = Math.ceil(7200 / r.paceS);
	const leftInStint = Math.max(20 - r.lapsSinceStop, 0);
	assert.strictEqual(r.paceS, 140, 'green pace, yellow and pit laps left out');
	assert.strictEqual(r.stopsLeftEst, Math.ceil((lapsToFlag - leftInStint) / 20));
	assert.ok(r.stopsLeftEst >= 2);
	assert.ok(Math.abs(r.stopLossS - 75) < 3, 'its own green stop loss, ~75 s: ' + r.stopLossS);
});

test('no stint seen yet: our laps per tank stands in, low confidence', () => {
	const { s } = race({ until: 2500000, yFrom: 1e12, yTo: 1e12 });
	const rows = RV.analyse(s, '979', NOW, END, { lapsPerTank: 28.4 });
	const r = rows.find(x => x.car === '33');
	assert.strictEqual(r.stops, 0);
	assert.strictEqual(r.stintLapsTypical, 28);
	assert.strictEqual(r.confidence, 'low');
	assert.strictEqual(RV.analyse(s, '979', NOW, END).find(x => x.car === '33').stopsLeftEst, null, 'no stint and no plan: unknown');
});

test('projected finish: a car ahead on track with more stops to make ends up behind', () => {
	const { s } = race();
	const rows = RV.analyse(s, '979', NOW, END);
	const us = rows.find(r => r.us);
	rows.forEach(r => {
		if (r.us) { return; }
		assert.ok(r.projFinishS > 0);
		assert.ok(Math.abs(r.projDeltaS - (r.projFinishS - us.projFinishS)) < 1e-6);
	});
	// From the sheet: our projected finish overrides the estimate.
	const fixed = RV.analyse(s, '979', NOW, END, { ourProjFinishS: 14000, stopsLeft: 3, finishLap: 100 });
	assert.strictEqual(fixed.find(r => r.us).projFinishS, 14000);
	assert.strictEqual(fixed.find(r => r.us).stopsLeftEst, 3);
	const r11 = fixed.find(r => r.car === '11');
	assert.ok(Math.abs(r11.projFinishS - (s.byNumber('11').totalMs / 1000 + (100 - r11.laps) * r11.paceS + r11.stopsLeftEst * r11.stopLossS)) < 1e-6);
	assert.ok(Math.abs(r11.projDeltaS - (r11.projFinishS - 14000)) < 1e-6);
});

test('gap: negative ahead of us, positive behind', () => {
	const { s } = race();
	const rows = RV.analyse(s, '979', NOW, END);
	const ui = rows.findIndex(r => r.us);
	rows.forEach((r, i) => {
		if (i < ui) { assert.ok(r.gapLaps < 0 || r.gapS < 0, '#' + r.car + ' ahead'); }
		if (i > ui) { assert.ok(r.gapLaps > 0 || r.gapS > 0, '#' + r.car + ' behind'); }
	});
});

test('yellow now: the gain is measured green loss minus yellow loss, and whether we can pit', () => {
	const { s } = race({ flag: 'Yellow' });
	const lap = s.byNumber('979').laps;
	const inWin = RV.yellowPitValue(s, '979', { window: { earliest: lap - 2, latest: lap + 5 } }, NOW, END);
	assert.strictEqual(inWin.yellow, true);
	assert.strictEqual(inWin.measured, true);
	assert.ok(Math.abs(inWin.greenLossS - 75) < 3, 'green ' + inWin.greenLossS);
	assert.ok(Math.abs(inWin.yellowLossS - 35) < 3, 'yellow ' + inWin.yellowLossS);
	assert.ok(Math.abs(inWin.gainS - 40) < 5, 'gain ' + inWin.gainS);
	assert.strictEqual(inWin.legal, true);
	assert.match(inWin.note, /^Yellow: .*Pit: fuel-legal now/);
	const early = RV.yellowPitValue(s, '979', { window: { earliest: lap + 4, latest: lap + 9 } }, NOW, END);
	assert.strictEqual(early.legal, false);
	assert.match(early.note, /not fuel-legal yet: window opens lap \d+ \(in 3\)/);
	const none = RV.yellowPitValue(s, '979', { windows: [] }, NOW, END);
	assert.match(none.note, /no fuel stop needed/);
});

test('a red flag is not a yellow: no "stop now", the pits are closed', () => {
	const { s } = race({ flag: 'Red' });
	const lap = s.byNumber('979').laps;
	const v = RV.yellowPitValue(s, '979', { window: { earliest: lap - 2, latest: lap + 5 } }, NOW, END);
	assert.strictEqual(v.yellow, false);
	assert.doesNotMatch(v.note, /^Yellow: |Pit: fuel-legal now/);
	assert.match(v.note, /^If a yellow comes: /);
	['Code 60', 'Code 35', 'FCY'].forEach((f) => {
		const y = RV.yellowPitValue(race({ flag: f }).s, '979', { window: { earliest: lap - 2, latest: lap + 5 } }, NOW, END);
		assert.strictEqual(y.yellow, true, f);
	});
});

test('green flag: "if a yellow comes", with the defaults until stops are seen', () => {
	const { s } = race({ until: 1200000, yFrom: 1e12, yTo: 1e12 });
	const v = RV.yellowPitValue(s, '979', {}, NOW, END);
	assert.strictEqual(v.yellow, false);
	assert.strictEqual(v.measured, false);
	assert.strictEqual(v.gainS, 40);
	assert.match(v.note, /^If a yellow comes: .*~35 s vs ~75 s green, worth ~40 s; fuel window unknown\.$/);
	const cfg = RV.yellowPitValue(s, '979', { greenPitLossS: 90, yellowPitLossS: 30 }, NOW, END);
	assert.strictEqual(cfg.gainS, 60, 'configurable');
	assert.strictEqual(RV.yellowPitValue(null, '979', {}, NOW, END).gainS, 40, 'no session: defaults');
});

test('no session, no car: empty, and render says so without throwing', () => {
	assert.deepStrictEqual(RV.analyse(null, '979', NOW, END), []);
	assert.deepStrictEqual(RV.analyse(new R.Session(), '979', NOW, END), []);
	assert.deepStrictEqual(RV.analyse(race().s, '404', NOW, END), []);
	// A minimal DOM: elements that keep their children and text.
	const mk = tag => ({ tag, children: [], className: '', title: '', _t: '',
		set textContent(v) { this._t = v; this.children = []; }, get textContent() { return this._t + this.children.map(c => c.textContent).join(' '); },
		appendChild(c) { this.children.push(c); return c; } });
	global.document = { createElement: mk };
	try {
		const m1 = mk('div');
		RV.render(m1, { session: null, ourCarNo: '979' });
		assert.match(m1.textContent, /No live timing/);
		const m2 = mk('div');
		RV.render(m2, { session: race().s, ourCarNo: '404', nowMs: NOW, raceEndMs: END });
		assert.match(m2.textContent, /#404 isn.t in this session/);
		const m3 = mk('div');
		RV.render(m3, { session: race({ flag: 'FCY' }).s, ourCarNo: '979', nowMs: NOW, raceEndMs: END, plan: {} });
		assert.match(m3.textContent, /^Yellow: /);
		assert.match(m3.textContent, /#11/);
		assert.match(m3.textContent, /Stops left/);
	} finally {
		delete global.document;
	}
});

test('never throws: a malformed session gives [] and the default verdict', () => {
	const bad = { cars: { x: { number: '979', classId: '1', crossings: null } }, byNumber: () => { throw new Error('boom'); }, order: () => [] };
	assert.deepStrictEqual(RV.analyse(bad, '979', NOW, END), []);
	assert.strictEqual(RV.yellowPitValue(bad, '979', {}, NOW, END).gainS, 40);
});

/*
 * A field of n cars (every 4th in our class 1, car 1 is #979), each pitting
 * every `stint` laps (75 s; car i on laps where lap + i is a multiple, so
 * the field doesn't all stop at once), seen by a page that connected at lap fromLap:
 * Race Monitor's snapshot gives each car's latest lap, then laps as they come.
 */
function field(n, fromLap, toLap, stint) {
	const s = new R.Session();
	const lines = ['$B,1,"Big"', '$C,1,"GT4"', '$C,2,"GTO"'];
	for (let i = 1; i <= n; i++) { lines.push(`$A,"${i}","${i === 1 ? 979 : i}","${i}","A","B","USA",${i % 4 === 1 ? 1 : 2}`); }
	s.feed(lines.join('\n'));
	const t = {};
	for (let lap = 1; lap <= toLap; lap++) {
		const out = [];
		for (let i = 1; i <= n; i++) {
			const ms = 130000 + i * 200 + ((stint ? lap + i : lap) % (stint || 18 + i % 7) === 0 ? GREEN_LOSS : 0);
			t[i] = (t[i] || 0) + ms;
			if (lap >= fromLap) { out.push(`$J,"${i}","${fmt(ms)}","${fmt(t[i])}"`, `$G,${i},"${i}",${lap},"${fmt(t[i])}"`); }
		}
		if (out.length) { s.feed(out.join('\n')); }
	}
	return s;
}

test('cheap per update: 40 cars x 160 laps, the lap work done once and shared', () => {
	const s = field(40, 1, 160, 25);
	const t0 = process.hrtime.bigint();
	const rows = RV.analyse(s, '979', NOW, END);
	const cold = Number(process.hrtime.bigint() - t0) / 1e6;
	const t1 = process.hrtime.bigint();
	for (let k = 0; k < 10; k++) { RV.analyse(s, '979', NOW + k * 400, END); RV.yellowPitValue(s, '979', {}, NOW + k * 400, END); }
	const warm = Number(process.hrtime.bigint() - t1) / 1e6 / 10;
	console.log(`  perf 40x160: first pass ${cold.toFixed(1)} ms, then ${warm.toFixed(2)} ms per update (analyse + yellowPitValue)`);
	assert.strictEqual(rows.length, 10);
	assert.ok(warm < 5, warm + ' ms per update');
	const stopsOf = i => Math.floor((160 + i) / 25) - Math.floor(i / 25);   // laps 1-160 where lap + i is a multiple of 25
	assert.ok(rows.every(r => r.stops === stopsOf(r.car === '979' ? 1 : Number(r.car)) && r.stintLapsTypical === 25), rows.map(r => r.car + ':' + r.stops + '/' + r.stintLapsTypical).join(','));
	// A new crossing (a stop) within 5 s waits for the lap work; after 5 s it's taken in.
	const before = rows.find(r => r.car === '5').stops;
	s.feed('$J,"5","00:03:26.000","06:00:00.000"\n$G,2,"5",161,"06:00:00.000"');
	assert.strictEqual(RV.analyse(s, '979', NOW + 4000, END).find(r => r.car === '5').laps, 161, 'laps are always current');
	assert.strictEqual(RV.analyse(s, '979', NOW + 4000, END).find(r => r.car === '5').stops, before, 'lap history: cached');
	assert.strictEqual(RV.analyse(s, '979', NOW + 5001, END).find(r => r.car === '5').stops, before + 1, 'lap history: redone');
});

test('reload mid-race: history starts at the first lap seen, the first stint is partial', () => {
	// True stints: 25 laps. The page connected at lap 130 (#979 stops on 124, 149, 174).
	const early = field(40, 130, 140, 25);
	let r = RV.analyse(early, '979', NOW, END).find(x => x.car === '979');
	assert.strictEqual(r.stops, 0);
	assert.strictEqual(r.sinceKnown, false, 'no stop seen yet: laps since is a lower bound');
	assert.strictEqual(r.lapsSinceStop, 11, 'laps 130-140 seen');
	assert.strictEqual(r.stintsSeen, 0);
	assert.strictEqual(r.stintLapsTypical, null);
	assert.strictEqual(r.stopsLeftEst, null);
	assert.strictEqual(r.confidence, 'low');
	const one = field(40, 130, 160, 25);
	r = RV.analyse(one, '979', NOW, END).find(x => x.car === '979');
	assert.strictEqual(r.stops, 1);
	assert.strictEqual(r.sinceKnown, true);
	assert.strictEqual(r.lapsSinceStop, 11);
	assert.strictEqual(r.stintsSeen, 0, 'laps 130-149 are not a whole stint');
	assert.strictEqual(r.stintLapsTypical, null, 'never "stint 150"');
	assert.strictEqual(r.confidence, 'low');
	const two = field(40, 130, 180, 25);
	r = RV.analyse(two, '979', NOW, END).find(x => x.car === '979');
	assert.strictEqual(r.stops, 2);
	assert.strictEqual(r.stintLapsTypical, 25);
	assert.strictEqual(r.confidence, 'med');
	const lapsToFlag = Math.ceil(7200 / r.paceS);
	assert.strictEqual(r.lapsSinceStop, 6);
	assert.strictEqual(r.stopsLeftEst, Math.ceil((lapsToFlag - (25 - 6)) / 25));
	// Drawn: "≥11" and "?" before the first stop.
	const mk = tag => ({ tag, children: [], className: '', title: '', _t: '',
		set textContent(v) { this._t = v; this.children = []; }, get textContent() { return this._t + this.children.map(c => c.textContent).join(' '); },
		appendChild(c) { this.children.push(c); return c; } });
	global.document = { createElement: mk };
	try {
		const m = mk('div');
		RV.render(m, { session: early, ourCarNo: '979', nowMs: NOW, raceEndMs: END, plan: {} });
		const ours = m.children[1].children[0].children[1].children.find(tr => tr.className === 'ft-us-row');
		assert.deepStrictEqual(ours.children.slice(4, 7).map(td => td.textContent), ['\u226511', '?', '?']);
	} finally {
		delete global.document;
	}
});

test('practice and qualifying: no rivals table', () => {
	const mk = tag => ({ tag, children: [], className: '', title: '', _t: '',
		set textContent(v) { this._t = v; this.children = []; }, get textContent() { return this._t + this.children.map(c => c.textContent).join(' '); },
		appendChild(c) { this.children.push(c); return c; } });
	global.document = { createElement: mk };
	try {
		const q = race().s;
		q.feed('$RMS,"qualifying"');
		const m = mk('div');
		RV.render(m, { session: q, ourCarNo: '979', nowMs: NOW, raceEndMs: END });
		assert.match(m.textContent, /for races/);
		const m2 = mk('div');
		RV.render(m2, { session: race().s, ourCarNo: '979', nowMs: NOW, raceEndMs: END, plan: { mode: 'practice' } });
		assert.match(m2.textContent, /for races/);
	} finally {
		delete global.document;
	}
});

test('our row on the same basis as the rivals: Race Monitor pace, measured stop loss', () => {
	const { s } = race();
	const r = RV.analyse(s, '979', NOW, END, { ourPaceS: 150, stopCostS: 90, stopsLeft: 2 }).find(x => x.us);
	assert.strictEqual(r.paceS, 140.5, 'recent Race Monitor pace, not the sheet\'s');
	assert.ok(Math.abs(r.stopLossS - 75) < 3, 'its measured loss, not the sheet\'s: ' + r.stopLossS);
	assert.strictEqual(r.stopsLeftEst, 2, 'stops left: the sheet knows our fuel');
});

test('render falls back to the page\'s live session (window.RWField.read())', () => {
	const mk = tag => ({ tag, children: [], className: '', title: '', _t: '',
		set textContent(v) { this._t = v; this.children = []; }, get textContent() { return this._t + this.children.map(c => c.textContent).join(' '); },
		appendChild(c) { this.children.push(c); return c; } });
	global.document = { createElement: mk };
	const { s } = race();
	global.window = { RWField: { read: () => ({ session: s, car: '979', ours: [], live: true, stale: false }) } };
	try {
		const m = mk('div');
		RV.render(m, { nowMs: NOW, raceEndMs: END });
		assert.match(m.textContent, /#979/);
		assert.match(m.textContent, /^If a yellow comes/);
		global.window.RWField.read = () => { throw new Error('gone'); };
		const m2 = mk('div');
		RV.render(m2, {});
		assert.match(m2.textContent, /couldn.t be worked out/);
	} finally {
		delete global.document;
		delete global.window;
	}
});

test('time left: the flag time given, else Race Monitor\'s time to go, else the sheet\'s', () => {
	const { s } = race();
	const by = rows => rows.find(r => r.car === '11').stopsLeftEst;
	const twoHours = by(RV.analyse(s, '979', NOW, END));
	assert.strictEqual(by(RV.analyse(s, '979', NOW, null)), twoHours, 'time to go 02:00:00 from $F');
	s.feed('$F,9999,"00:00:00","12:00:00","02:00:00","Green"');
	assert.strictEqual(by(RV.analyse(s, '979', NOW, null)), 0, 'no time to go anywhere: nothing left');
	assert.strictEqual(by(RV.analyse(s, '979', NOW, null, { timeLeftMs: 7200000 })), twoHours, 'the sheet\'s time left');
});

const FX = require('./field-fixture.js');
const hist = (s, no) => RV.histories(s, {}, 1)[s.byNumber(no).id];

test('real field, Race 1 at lap 72: lap times alone find all three of 979\'s stops under a yellow', () => {
	const at = FX.raceTimeAt(1, '979', 72);
	// 979 stopped at 24-25 (a red flag), 47-48 and 70, all under a yellow.
	const inferred = hist(FX.session(1, at), '979').stops.map((x) => [x.lap, x.lastLap]);
	assert.deepStrictEqual(inferred.map((x) => x[0]), [24, 48, 70]);
	const rm = hist(FX.session(1, at, { redMist: true }), '979').stops.map((x) => [x.lap, x.lastLap]);
	assert.deepStrictEqual(rm, [[24, 25], [47, 48], [70, 70]], 'Red Mist marks the pit laps themselves');
});

/**
 * Lap-time stops against Red Mist's pit marks, over a whole race, for every
 * car of a class: truth stops (runs of pit laps) found within a lap, and
 * stops found where Red Mist saw none. "Caution" counts the stops with a
 * caution lap in them.
 */
function scoreRace(race, cls) {
	const doc = FX.load(race);
	const end = Math.max(...doc.cars.flatMap((c) => c.laps.map((l) => l[1])));
	const s = FX.session(race, end);
	const h = RV.histories(s, {}, 1);
	const out = { all: { hit: 0, of: 0 }, caution: { hit: 0, of: 0 }, falseStops: 0, cars: 0, falseAt: [] };
	doc.cars.filter((c) => c.cls === cls).forEach((c) => {
		const rows = c.laps.map((l, i) => ({ lap: l[0], pit: !!l[3] && l[0] > 1, caution: l[4] !== 1 || (i > 0 && c.laps[i - 1][4] !== 1) }));
		const truth = [];
		rows.forEach((r, i) => {
			if (!r.pit) { return; }
			if (i > 0 && rows[i - 1].pit) { truth[truth.length - 1].last = r.lap; truth[truth.length - 1].caution = truth[truth.length - 1].caution || r.caution; } else { truth.push({ first: r.lap, last: r.lap, caution: r.caution }); }
		});
		const found = h[s.byNumber(c.n).id].stops;
		const near = (st, t) => st.lap >= t.first - 1 && st.lap <= t.last + 1;
		truth.forEach((t) => {
			const hit = found.some((st) => near(st, t));
			out.all.of++; if (hit) { out.all.hit++; }
			if (t.caution) { out.caution.of++; if (hit) { out.caution.hit++; } }
		});
		found.forEach((st) => { if (!truth.some((t) => near(st, t))) { out.falseStops++; out.falseAt.push(c.n + '@' + st.lap); } });
		out.cars++;
	});
	return out;
}

test('lap-time stops across our class (GTO), both races, Red Mist\'s pit marks as truth', () => {
	const r1 = scoreRace(1, 'GTO'), r2 = scoreRace(2, 'GTO');
	const line = (n, r) => 'Race ' + n + ': caution stops ' + r.caution.hit + '/' + r.caution.of + ', all stops ' + r.all.hit + '/' + r.all.of + ', false stops ' + r.falseStops + ' over ' + r.cars + ' cars';
	console.log('  ' + line(1, r1) + '\n  ' + line(2, r2));
	// cautionStopS was tuned on these same two races, so this score is in-sample; Red Mist's pit marks, the truth, are independent of it.
	// The trade: cautionStopS 1000 (the caution-run test off) finds 132/175 and 106/164 with 0 and 11 false;
	// 18 finds 154/175 and 115/164 with 9 and 27 false; 30 misses 979's stop at 47-48 (found up to 29: 24 keeps a margin).
	assert.ok(r1.caution.hit >= 142 && r2.caution.hit >= 110, 'caution stops found');
	assert.ok(r1.falseStops <= 4 && r2.falseStops <= 18, 'false stops no more than measured');
});

test('Red Mist pit marks win over the lap-time guess, both ways', () => {
	const at = FX.raceTimeAt(1, '979', 40);
	const s = FX.session(1, at, { redMist: true });
	const c = s.byNumber('979');
	c.crossings.forEach((x) => { if (x.lap === 30) { x.pit = true; } if (x.lap === 24 || x.lap === 25) { x.pit = false; } });
	assert.deepStrictEqual(RV.histories(s, {}, 2)[c.id].stops.map((x) => x.lap), [30]);
});

test('a real field replayed (Race Monitor race 171638, ~10 min): never throws, one class, sane paces', () => {
	const text = require('fs').readFileSync(__dirname + '/fixtures/rm-171638-sample.txt', 'utf8');
	const lines = text.split('\n').filter(l => l && l[0] !== '#').map(l => { const i = l.indexOf('\t'); return [Number(l.slice(0, i)), l.slice(i + 1)]; });
	const s = new R.Session();
	const base = 1800000000000;
	let calls = 0;
	lines.forEach(([t, line], i) => {
		s.feed(line, base + t);
		if (i % 500 === 0) {
			const car = s.order()[0];
			if (car) { RV.analyse(s, car.number, base + t, base + t + 3600000); RV.yellowPitValue(s, car.number, {}, base + t, base + t + 3600000); calls++; }
		}
	});
	assert.ok(calls > 0);
	// Our car: third in the class with the most cars.
	const classes = Object.keys(s.classes).map(id => s.order(id)).sort((a, b) => b.length - a.length);
	const cls = classes[0];
	assert.ok(cls.length >= 5, 'a class of ' + cls.length);
	const us = cls[2];
	// Past the 5 s the lap work is cached for, so it takes in every lap.
	const now = base + lines[lines.length - 1][0] + 5001;
	const rows = RV.analyse(s, us.number, now, now + 3600000);
	assert.strictEqual(rows.length, cls.length, 'every car of our class, no other');
	assert.strictEqual(rows.filter(r => r.us).length, 1);
	rows.forEach(r => {
		const seen = s.crossings(r.car).length;
		if (seen >= 2) { assert.ok(r.paceS > 40 && r.paceS < 400, '#' + r.car + ' pace ' + r.paceS); }
		assert.ok(r.stops <= 1, '#' + r.car + ': ' + r.stops + ' stops in ~10 minutes');
	});
	const v = RV.yellowPitValue(s, us.number, {}, now, now + 3600000);
	assert.ok(v.gainS >= 0 && typeof v.note === 'string');
});

// ── Money rules (hand-worked) ───────────────────────────────────────────────

const laps8 = (s, no) => RV.histories(s, {}, 1)[s.byNumber(no).id].laps;

test('Red Mist flag codes make the lap letters: red is R, a caution coming out is GY, going on Y, ending YG', () => {
	const s = mini([{ no: '979', laps: lapsOf(8) }]);
	// Codes: 1 green, 2 yellow, 3 red.
	mark(s, '979', { 1: { flag: 1 }, 2: { flag: 1 }, 3: { flag: 2 }, 4: { flag: 2 }, 5: { flag: 1 }, 6: { flag: 3 }, 7: { flag: 1 }, 8: { flag: 1 } });
	const l = laps8(s, '979');
	assert.deepStrictEqual(l.map((x) => x.flag), ['G', 'G', 'GY', 'Y', 'YG', 'R', 'G', 'G']);
	assert.strictEqual(l[5].green, false, 'a red-flag lap is not green pace');
	assert.strictEqual(l[6].green, true, 'the lap after a red carries no caution');
});

test('Race Monitor only: the laps either side of a slow lap are GY and YG', () => {
	// Everyone's lap 5 is 150 s: 3 other cars slow with ours is a yellow.
	const cars = [{ no: '979', laps: lapsOf(8, { 5: 150000 }) }].concat([10, 11, 12].map((n) => ({ no: String(n), laps: lapsOf(8, { 5: 150000 }) })));
	const l = laps8(mini(cars), '979');
	assert.deepStrictEqual(l.map((x) => x.flag), ['G', 'G', 'G', 'GY', 'Y', 'YG', 'G', 'G']);
});

test('a pit-lane start on lap 1 is not a stop; a marked pit lap later is, and a mark says no when the lap was just slow', () => {
	const s = mini([{ no: '979', laps: lapsOf(10, { 1: 170000, 5: 175000, 8: 175000 }) }]);
	mark(s, '979', { 1: { pit: true }, 2: { pit: false }, 3: { pit: false }, 4: { pit: false }, 5: { pit: true }, 6: { pit: false }, 7: { pit: false }, 8: { pit: false } });
	const h = RV.histories(s, {}, 1)[s.byNumber('979').id];
	assert.deepStrictEqual(h.stops.map((x) => [x.lap, x.lastLap]), [[5, 5]], 'lap 1 (marked) and lap 8 (slow but marked not a pit) are no stops');
});

test('caution stops: a slow lap in a caution run is a stop when it is well over what the car usually gives away, but never on lap 1', () => {
	// The field is under caution on lap `at` (130, 130, 170, 170 s) and again on laps 6-8 (all 140 s); we run 165 s on lap `at`.
	const field = (at) => {
		const slow = { 6: 140000, 7: 140000, 8: 140000 };
		const mk = (no, ms) => ({ no, laps: lapsOf(10, Object.assign({ [at]: ms }, slow)) });
		return mini([mk('979', 165000), mk('11', 130000), mk('12', 130000), mk('13', 170000), mk('14', 170000)]);
	};
	const stopsAt = (at) => RV.histories(field(at), {}, 1)[field(at).byNumber('979').id].stops.map((x) => [x.lap, x.yellow]);
	assert.deepStrictEqual(stopsAt(3), [[3, true]], 'inferred on lap 3');
	assert.deepStrictEqual(stopsAt(1), [], 'lap 1 is the start: a slow first lap is not a stop');
});

test('the field only vouches for a slow lap with three other cars on the track', () => {
	// Every car's lap 5 takes 150 s: 50 s over its green lap, past the 40 s a pit lap needs.
	const field = (others) => mini([{ no: '979', laps: lapsOf(8, { 5: 150000 }) }].concat(Array.from({ length: others }, (_, k) => ({ no: String(10 + k), laps: lapsOf(8, { 5: 150000 }) }))), '01:00:00');
	const ours = (s) => RV.analyse(s, '979', 0, 0).find((r) => r.us);
	assert.strictEqual(ours(field(3)).stops, 0, 'three other cars slow with us: a yellow, not a stop');
	assert.strictEqual(ours(field(2)).stops, 1, 'two cars are not a field: our slow lap is a stop');
});

test('a stint under RV.MIN_TANK_LAPS (8) is a penalty or a splash, not a tank: the typical stint skips it', () => {
	assert.strictEqual(RV.MIN_TANK_LAPS, 8);
	// #11 pits on laps 2, 4 and 24 (75 s lost each), so its stints run 2, 2 and 20 laps.
	const stintLaps = lapsOf(30, { 2: 175000, 4: 175000, 24: 175000 });
	const s = mini([{ no: '979', laps: lapsOf(30) }, { no: '11', laps: stintLaps }], '01:00:00');
	const r = RV.analyse(s, '979', 0, 0).find((x) => x.car === '11');
	assert.deepStrictEqual([r.stops, r.stintsSeen, r.stintLapsTypical], [3, 1, 20]);
	// Stints of 7, 8 and 14 laps (stops on 7, 15 and 29): the 7 is left out, the median of 8 and 14 is 11.
	const eight = mini([{ no: '979', laps: lapsOf(30) }, { no: '11', laps: lapsOf(30, { 7: 175000, 15: 175000, 29: 175000 }) }], '01:00:00');
	const r8 = RV.analyse(eight, '979', 0, 0).find((x) => x.car === '11');
	assert.deepStrictEqual([r8.stops, r8.stintsSeen, r8.stintLapsTypical], [3, 2, 11], 'a stint of exactly 8 laps counts, 7 does not');
});

test('time left: the flag time when given, else Race Monitor\'s time to go, else the sheet\'s', () => {
	// 2 h to go at a 100 s pace is 72 laps; #11 has run 30 laps since its last stop of a 20-lap stint pattern.
	const s = mini([{ no: '979', laps: lapsOf(30) }, { no: '11', laps: lapsOf(30, { 10: 175000, 20: 175000, 30: 175000 }) }], '02:00:00');
	const left = (plan, nowMs, endMs) => RV.analyse(s, '979', nowMs, endMs, plan).find((x) => x.car === '11').stopsLeftEst;
	const withRM = left({ timeLeftMs: 3600000 }, 0, 0);
	assert.strictEqual(withRM, left({}, 0, 0), 'Race Monitor\'s 2 h wins over a sheet that says 1 h');
	const onlySheet = RV.analyse(mini([{ no: '979', laps: lapsOf(30) }, { no: '11', laps: lapsOf(30, { 10: 175000, 20: 175000, 30: 175000 }) }], '00:00:00'), '979', 0, 0, { timeLeftMs: 3600000 }).find((x) => x.car === '11').stopsLeftEst;
	assert.ok(withRM > onlySheet, 'no time to go from Race Monitor: the sheet\'s hour gives fewer stops (' + onlySheet + ' < ' + withRM + ')');
	const flag = left({ timeLeftMs: 3600000 }, 1000, 1000 + 3600000);
	assert.strictEqual(flag, onlySheet, 'a flag time of an hour from now is the same hour');
});

console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
