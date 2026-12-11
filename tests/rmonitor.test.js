// Tests for public/js/rmonitor.js (Race Monitor's RMonitor stream). Run: node tests/rmonitor.test.js
const assert = require('assert');
const R = require('../public/js/rmonitor.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

test('times and quoted fields', () => {
	assert.strictEqual(R.toMs('01:02:03.456'), 3723456);
	assert.strictEqual(R.toMs('02:03.4'), 123400);
	assert.strictEqual(R.toMs(''), null);
	assert.strictEqual(R.toMs('00:59:59.999'), null, 'Race Monitor\'s "no time"');
	assert.deepStrictEqual(R.fields('$A,"12","62","123","Cody","Forbes, Jr","USA",2'), ['$A', '12', '62', '123', 'Cody', 'Forbes, Jr', 'USA', '2']);
});

// A class of three (class 2) and one car in another class.
function race() {
	const s = new R.Session();
	s.feed([
		'$B,5,"Race 1"', '$C,2,"GTO"', '$C,3,"GTU"', '$RMS,"race"',
		'$A,"1","44","1","Ann","A","USA",2', '$A,"2","62","2","Bob","B","USA",2', '$A,"3","61","3","Cal","C","USA",2', '$A,"4","9","4","Dee","D","USA",3',
		'$F,9999,"01:30:00","10:00:00","00:30:00","Green"'
	].join('\n'));
	// Three laps: #44 leads; #62 (us) starts 5 s back and gains 1 s a lap; #61 drops 2 s a lap behind us.
	const t = { 44: 100000, 62: 105000, 61: 108000, 9: 101000 };
	for (let lap = 1; lap <= 4; lap++) {
		const lines = [];
		[['1', 44, 100000], ['2', 62, 99000], ['3', 61, 101000], ['4', 9, 100500]].forEach(([id, no, lapMs], i) => {
			if (lap > 1) { t[no] += lapMs; }
			lines.push(`$J,"${id}","00:01:${String(lapMs / 1000 - 60).padStart(2, '0')}.000","${fmt(t[no])}"`);
		});
		// Positions: overall order by total time.
		const order = Object.entries(t).sort((a, b) => a[1] - b[1]);
		order.forEach(([no, total], i) => {
			const id = { 44: 1, 62: 2, 61: 3, 9: 4 }[no];
			lines.push(`$G,${i + 1},"${id}",${lap},"${fmt(total)}"`);
		});
		s.feed(lines.join('\n'));
	}
	return s;
}
function fmt(ms) {
	const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), sec = (ms % 60000) / 1000;
	return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec.toFixed(3).padStart(6, '0')}`;
}

test('running order and class order', () => {
	const s = race();
	assert.strictEqual(s.name, 'Race 1');
	assert.strictEqual(s.flag, 'Green');
	assert.deepStrictEqual(s.order().map(c => c.number), ['44', '62', '9', '61'], 'overall by position (#62 402.0 s, #9 402.5 s)');
	assert.deepStrictEqual(s.order('2').map(c => c.number), ['44', '62', '61'], 'class GTO only');
});

test('gaps around our car, and which way they are moving', () => {
	const s = race();
	const a = R.around(s, '62');
	assert.strictEqual(a.classPosition, 2);
	assert.strictEqual(a.ahead.car.number, '44');
	assert.strictEqual(a.ahead.gapMs, 2000, '5 s back, gained 1 s a lap for 3 laps');
	assert.strictEqual(Math.round(a.ahead.closing), 1000, 'closing 1 s a lap on #44');
	assert.strictEqual(Math.round(a.ahead.catchLaps), 2, 'caught in 2 laps at this rate');
	assert.strictEqual(a.behind.car.number, '61');
	assert.strictEqual(a.behind.gapMs, 9000, '3 s behind, losing 2 s a lap');
	assert.ok(a.behind.closing < 0, '#61 is dropping back (not closing)');
	assert.strictEqual(a.behind.catchLaps, null);
});

test('pit ghost: where a stop puts us in class', () => {
	const s = race();
	const short = R.pitGhost(s, '62', 5000);
	assert.strictEqual(short.position, 2, 'a 5 s stop keeps P2: #61 is 9 s back');
	assert.strictEqual(short.behind.car.number, '61');
	assert.strictEqual(short.behind.gapMs, 4000, 'and leaves us 4 s ahead of #61');
	const long = R.pitGhost(s, '62', 60000);
	assert.strictEqual(long.position, 3, 'a 60 s stop drops us behind #61');
	assert.strictEqual(long.ahead.car.number, '61');
	assert.strictEqual(long.ahead.gapMs, 51000, '51 s behind #61 when we rejoin');
});

test('practice / qualifying: order by best lap', () => {
	const s = new R.Session();
	s.feed(['$RMS,"qualifying"', '$A,"1","44","1","A","A","",2', '$A,"2","62","2","B","B","",2', '$H,2,"1",3,"00:02:10.500"', '$H,1,"2",4,"00:02:09.900"'].join('\n'));
	assert.deepStrictEqual(s.order('2').map(c => c.number), ['62', '44']);
	assert.strictEqual(s.byNumber('62').bestMs, 129900);
});

test('a session reset clears the field', () => {
	const s = race();
	s.feed('$I');
	assert.strictEqual(Object.keys(s.cars).length, 0);
});

test('crossings pair $G and $J, and get a wall-clock time', () => {
	const s = new R.Session();
	// Joined 10 minutes in: race time 00:10:00 when the clock read `now`.
	const now = 1700000000000;
	s.feed(['$B,7,"Practice 1"', '$A,"5","62","5","Cody","F","USA",1', '$F,9999,"00:50:00","10:10:00","00:10:00","Green"'].join('\n'), now);
	// The snapshot sent on joining: lap 4 ended at race time 6:10.5 ($J before $G).
	s.feed('$J,"5","00:01:32.100","00:06:10.500"', now);
	s.feed('$G,3,"5",4,"00:06:10.500"', now);
	// Live: lap 5, $G first this time; its $J follows.
	s.feed('$G,3,"5",5,"00:07:42.000"', now + 91000);
	assert.strictEqual(s.crossings('62').length, 1, 'lap 5 waits for its $J');
	s.feed('$J,"5","00:01:31.500","00:07:42.000"', now + 91000);
	const start = now - 600000;
	assert.deepStrictEqual(s.crossings('62'), [
		{ lap: 4, lapMs: 92100, totalMs: 370500, crossedMs: start + 370500 },
		{ lap: 5, lapMs: 91500, totalMs: 462000, crossedMs: start + 462000 },
	]);
	// A later $F that arrived sooner moves the start earlier; a slower one doesn't.
	s.feed('$F,9999,"00:48:00","10:12:00","00:12:00","Green"', now + 120500);
	assert.strictEqual(s.startedAt, start, 'arrived 0.5 s later than the first: start kept');
	s.feed('$F,9999,"00:47:00","10:13:00","00:13:00","Green"', now + 179800);
	assert.strictEqual(s.startedAt, start - 200);
	// A new session forgets the start.
	s.feed('$B,8,"Practice 2"');
	assert.strictEqual(s.startedAt, null);
});

test('a lap count that differs at the line is a time gap, not a lap', () => {
	const s = new R.Session();
	s.feed(['$A,"1","44","1","A","A","USA",2', '$A,"2","62","2","B","B","USA",2', '$A,"3","7","3","C","C","USA",2'].join('\n'));
	// #44: lap 5 at 8:10, lap 6 at 9:50. #62 (us): lap 6 at 9:58, then lap 7 at 11:38. #7: lap 5 at 9:55.
	s.feed(['$G,1,"1",5,"00:08:10.000"', '$G,1,"1",6,"00:09:50.000"', '$G,2,"2",6,"00:09:58.000"', '$G,3,"3",5,"00:09:55.000"'].join('\n'));
	s.feed('$G,2,"2",7,"00:11:38.000"');
	const c = (n) => s.byNumber(n);
	assert.deepStrictEqual(R.gap(c('44'), c('62')), { ms: 8000, laps: 0 }, 'we crossed first: compared at lap 6, 8 s');
	assert.deepStrictEqual(R.gap(c('44'), c('7')), { ms: 105000, laps: 1 }, '#44 finished lap 6 before #7 finished lap 5: a lap down');
});

test('$RMLT is the crossing time when the estimate falls outside its second', () => {
	const s = new R.Session();
	const now = 1796331677541;
	s.feed(['$B,21,"MTT"', '$A,"117","117",1,"AE","","",1', '$F,9999,"01:58:45","15:01:14","07:01:14","Green "'].join('\n'), now);
	// Clock running: start = now − 7:01:14; lap 88 at race time 7:01:13.541 is 0.459 s before now.
	s.feed(['$J,"117","00:02:29.695","07:01:13.541"', '$RMLT,117,1796331677000', '$G,2,"117",88,"07:01:13.541"'].join('\n'), now);
	assert.strictEqual(s.crossings('117')[0].crossedMs, now - 459, 'inside $RMLT\'s second: the estimate, to the ms');
	// A frozen clock (finished session): the estimate is far off, $RMLT wins.
	const k = new R.Session();
	k.feed(['$B,93,"New run"', '$A,"12","12",1,"","","",1', '$F,0,"00:00:00","12:00:00","00:07:20","Finish"'].join('\n'), now);
	k.feed(['$G,1,"12",11,"00:07:14.835"', '$J,"12","00:00:50.744","00:07:14.835"', '$RMLT,12,1795345579000'].join('\n'), now);
	assert.strictEqual(k.crossings('12')[0].crossedMs, 1795345579500);
});

test('fmtGap: laps down as "+N laps", behind +s, ahead with a true minus, never "+-"', () => {
	assert.strictEqual(R.fmtGap(33.5, 0), '+33.5');
	assert.strictEqual(R.fmtGap(-33.5, 0), '\u221233.5');
	assert.strictEqual(R.fmtGap(2, 1), '+1 lap');
	assert.strictEqual(R.fmtGap(2, 3), '+3 laps');
	assert.strictEqual(R.fmtGap(-2, -2), '\u22122 laps', 'a car a lap ahead reads with a minus');
	assert.strictEqual(R.fmtGap(0, 0), '0.0');
	assert.strictEqual(R.fmtGap(0.04, 0), '0.0');
	assert.strictEqual(R.fmtGap(null, 0), '');
	assert.strictEqual(R.fmtGap(undefined, 0), '');
	assert.strictEqual(R.fmtGap(1.234, 0, 2), '+1.23');
	for (const x of [R.fmtGap(-1, 0), R.fmtGap(5, 0), R.fmtGap(-1, -1)]) { assert(!/\+[-\u2212]/.test(x), x); }
});

test('gapColumn: laps down against the reference from completed laps and crossing order, never a negative gap for fewer laps', () => {
	const car = (laps, total, hist) => ({ laps, totalMs: total, history: hist || [] });
	const lead = car(24, 2400000, [{ laps: 23, totalMs: 2300000 }, { laps: 22, totalMs: 2200000 }, { laps: 5, totalMs: 500000 }]);
	assert.strictEqual(R.gapColumn(lead, car(24, 2412300, [{ laps: 23, totalMs: 2312300 }])), '+12.3', 'same lap: seconds');
	assert.strictEqual(R.gapColumn(lead, car(23, 2308000, [])), '+8.0', 'lead has only just crossed, we are behind it on the clock: seconds');
	assert.strictEqual(R.gapColumn(lead, car(23, 2266500, [])), '+1 lap', 'crossed the line more recently than the leader but a lap down: +1 lap, not -33.5');
	assert.strictEqual(R.gapColumn(lead, car(22, 2250000, [])), '+1 lap', 'a lap behind by the clock');
	assert.strictEqual(R.gapColumn(lead, car(5, 463400, [])), '+19 laps');
	assert.strictEqual(R.gapColumn(lead, car(23, null, [])), '', 'no times: nothing');
	assert.strictEqual(R.gapColumn(null, car(5, 1, [])), '');
	for (const l of [20, 21, 22, 23]) { assert(!/[\u2212-]/.test(R.gapColumn(lead, car(l, 2100000 + l * 1000, []))), 'laps ' + l); }
});


test('changedCells: only a cell whose text differs is a change; a new row has none', () => {
	assert.deepStrictEqual(R.changedCells(null, ['1', '#979', '12']), [], 'a first draw is new, not changed');
	assert.deepStrictEqual(R.changedCells(['1', '#979', '12'], ['1', '#979', '12']), [], 'identical row: nothing');
	assert.deepStrictEqual(R.changedCells(['1', '#979', '12', '+1.0'], ['1', '#979', '13', '+1.0']), [2]);
	assert.deepStrictEqual(R.changedCells(['2', '#979', '12'], ['1', '#979', '13']), [0, 2], 'every differing column, no others');
});

// ── Money rules (hand-worked) ───────────────────────────────────────────────
const hms = (ms) => `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms % 3600000 / 60000)).padStart(2, '0')}:${String(Math.floor(ms % 60000 / 1000)).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;

test('a $B with a new session id starts afresh; the same id keeps the field', () => {
	const s = new R.Session();
	s.feed(['$B,7,"Practice"', '$A,"1","44","1","Ann","A","USA",2', '$G,1,"1",5,"00:10:00.000"'].join('\n'));
	s.feed('$B,7,"Practice"');
	assert.strictEqual(Object.keys(s.cars).length, 1, 'the same session id keeps its cars');
	s.feed('$B,8,"Race"');
	assert.deepStrictEqual([Object.keys(s.cars).length, s.name, s.sessionId], [0, 'Race', '8']);
});

test('the race clock\'s start moves earlier by any amount, later only by a restart over 5 s', () => {
	const s = new R.Session();
	const f = (raceMs, now) => s.feed(`$F,9,"01:00:00","12:00:00","${hms(raceMs)}","Green"`, now);
	f(600000, 1000000);
	assert.strictEqual(s.startedAt, 400000);
	f(603000, 1006000);   // late by 3 s: the same start, the report was late
	assert.strictEqual(s.startedAt, 400000);
	f(610000, 1009000);   // started 399,000: earlier, taken
	assert.strictEqual(s.startedAt, 399000);
	f(30000, 1200000);    // 1,170,000 is 771 s after: the clock restarted
	assert.strictEqual(s.startedAt, 1170000);
});

test('laps down: a car whose lap n ended at the same race time as ours is a lap down', () => {
	const leader = { laps: 11, totalMs: 1000000, history: [{ laps: 10, totalMs: 900000 }] };
	const other = { laps: 10, totalMs: 1000000, history: [] };
	assert.deepStrictEqual(R.gap(leader, other), { ms: 100000, laps: 1 });
	other.totalMs = 1000001;
	assert.deepStrictEqual(R.gap(leader, other), { ms: 100001, laps: 1 });
	other.totalMs = 999999;
	assert.deepStrictEqual(R.gap(leader, other), { ms: 99999, laps: 0 }, 'one ms ahead of the leader\'s lap 11: a time gap');
});

test('pit ghost: a car exactly at our time after the stop is ahead of us', () => {
	const s = new R.Session();
	s.feed(['$B,1,"Race"', '$A,"1","11","1","Us","A","USA",1', '$A,"2","22","2","Them","B","USA",1', '$A,"3","33","3","Far","C","USA",1',
		`$G,1,"1",10,"${hms(1000000)}"`, `$G,2,"2",10,"${hms(1050000)}"`, `$G,3,"3",10,"${hms(1050001)}"`].join('\n'));
	const g = R.pitGhost(s, '11', 50000);
	assert.strictEqual(g.position, 2);
	assert.deepStrictEqual([g.ahead.car.number, g.ahead.gapMs, g.behind.car.number, g.behind.gapMs], ['22', 0, '33', 1]);
});

test('around: a gap closing by 50 ms a lap or less gives no catch laps; faster does', () => {
	const mk = (perLap) => {
		const s = new R.Session();
		const lines = ['$B,1,"Race"', '$A,"1","11","1","Us","A","USA",1', '$A,"2","22","2","Ahead","B","USA",1'];
		// Us: 100 s laps. The car ahead is 10 s up on lap 1 and its lead shrinks by perLap ms each lap.
		for (let lap = 1; lap <= 4; lap++) {
			lines.push(`$G,1,"2",${lap},"${hms(lap * 100000 - 10000 + (lap - 1) * perLap)}"`, `$G,2,"1",${lap},"${hms(lap * 100000)}"`);
		}
		s.feed(lines.join('\n'));
		return R.around(s, '11').ahead;
	};
	const slow = mk(50);
	assert.strictEqual(slow.closing, 50);
	assert.strictEqual(slow.catchLaps, null);
	const fast = mk(100);
	assert.strictEqual(fast.closing, 100);
	assert.strictEqual(fast.catchLaps, 9700 / 100);
});

test('a repeated lap report adds no history point', () => {
	const s = new R.Session();
	s.feed('$A,"1","11","1","Us","A","USA",1');
	s.feed(`$G,1,"1",5,"${hms(600000)}"`);
	s.feed(`$G,1,"1",5,"${hms(600000)}"`);
	assert.strictEqual(s.cars['1'].history.length, 1);
	s.feed(`$G,1,"1",6,"${hms(700000)}"`);
	assert.deepStrictEqual(s.cars['1'].history, [{ laps: 5, totalMs: 600000 }, { laps: 6, totalMs: 700000 }]);
});

// ── Laps no car ran (a 2-second best from a double crossing) are set aside, judged by the class ──
function glitchField() {
	const s = new R.Session();
	s.feed([
		'$B,7,"Race 2"', '$C,2,"GTO"', '$C,3,"GTU"',
		'$A,"1","313","1","Cipri","M","USA",2', '$A,"2","979","2","Us","U","USA",2', '$A,"3","61","3","Cal","C","USA",2',
		'$A,"4","9","4","Dee","D","USA",3', '$A,"5","8","5","Eve","E","USA",3', '$A,"6","7","6","Flo","F","USA",3'
	].join('\n'));
	return s;
}
test('a class best that can\'t be real is set aside; the car keeps its quickest believable lap', () => {
	const s = glitchField();
	s.feed([`$J,"1","${hms(146000)}","${hms(600000)}"`, `$J,"1","${hms(2000)}","${hms(602000)}"`, `$H,1,"1",54,"${hms(2000)}"`,
		`$H,2,"2",54,"${hms(145352)}"`, `$H,3,"3",40,"${hms(147000)}"`,
		`$H,4,"4",9,"${hms(160000)}"`, `$H,5,"5",9,"${hms(161000)}"`, `$H,6,"6",9,"${hms(162000)}"`].join('\n'));
	const cipri = s.cars['1'];
	assert.strictEqual(cipri.feedBestMs, 2000, 'what the feed said is kept');
	assert.strictEqual(cipri.bestMs, 146000, 'its believable best: the 2:26 it ran');
	assert.strictEqual(cipri.lastMs, null, 'the 2-second last lap isn\'t read as a lap');
	assert.strictEqual(cipri.crossings.find((x) => x.feedLapMs === 2000).lapMs, null);
	assert.strictEqual(cipri.junkLaps, 2);
	const classBest = s.order('2').reduce((b, c) => (c.bestMs && (!b || c.bestMs < b.bestMs) ? c : b), null);
	assert.strictEqual(classBest.number, '979', 'the class best is a real lap');
	assert.strictEqual(s.cars['2'].bestMs, 145352, 'real bests are untouched');
});
test('screening judges each class by its own cars, and is the same run twice', () => {
	const f = R.lapFloors([{ classId: 'A', best: 100000 }, { classId: 'A', best: 101000 }, { classId: 'B', best: 150000 }, { classId: 'B', best: 152000 }]);
	assert.strictEqual(f.A, 85000);
	assert.strictEqual(f.B, 127500, 'a slower class has its own floor, not the faster one\'s');
	const s = glitchField();
	s.feed(`$H,1,"1",3,"${hms(2000)}"\n$H,2,"2",5,"${hms(145000)}"\n$H,3,"3",5,"${hms(147000)}"`);
	s.screenLaps();
	s.screenLaps();
	assert.strictEqual(s.cars['1'].bestMs, null, 'no believable lap seen yet: no best');
	assert.strictEqual(s.cars['1'].feedBestMs, 2000);
	s.feed(`$H,1,"1",30,"${hms(144500)}"`);
	assert.strictEqual(s.cars['1'].bestMs, 144500, 'a real best from the feed later is believed');
});
test('a car alone in its class is checked against the whole field', () => {
	const s = glitchField();
	s.feed([`$H,1,"1",5,"${hms(146000)}"`, `$H,2,"2",5,"${hms(145000)}"`, `$H,3,"3",5,"${hms(147000)}"`,
		'$A,"7","5","7","Solo","S","USA",4', '$C,4,"GTX"', `$H,7,"7",2,"${hms(3000)}"`].join('\n'));
	assert.strictEqual(s.cars['7'].bestMs, null);
	s.feed(`$H,7,"7",9,"${hms(139000)}"`);
	assert.strictEqual(s.cars['7'].bestMs, 139000, 'a real lap, quicker than the other classes, is fine');
});
test('nothing set aside in a clean field (a quick car within the class\'s spread)', () => {
	const s = glitchField();
	s.feed([`$H,1,"1",5,"${hms(140000)}"`, `$H,2,"2",5,"${hms(145000)}"`, `$H,3,"3",5,"${hms(190000)}"`].join('\n'));
	assert.deepStrictEqual(['1', '2', '3'].map((id) => s.cars[id].bestMs), [140000, 145000, 190000], 'a car stuck in the pits all session is slow, not junk');
});

console.log(`${passed} RMonitor tests passed` + (process.exitCode ? ' (some failed, see above)' : ''));
