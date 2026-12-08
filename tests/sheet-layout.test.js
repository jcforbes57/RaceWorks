// Tests for public/js/sheet-layout.js: presets, custom choices, the generated CSS, the Gaps box maths. Run: node tests/sheet-layout.test.js
const assert = require('assert');
const fs = require('fs');
const L = require('../public/js/sheet-layout.js');
const R = require('../public/js/rmonitor.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const on = (m) => Object.keys(m).filter((k) => m[k]);

test('dense shows everything, the Gaps box included', () => {
	const v = L.resolve({ preset: 'dense' });
	assert.deepStrictEqual(on(v.boxes), ['race', 'stops', 'fuel', 'drv', 'pace', 'tires', 'gaps']);
	assert.strictEqual(v.timeline && v.lapClock, true);
	assert.strictEqual(on(v.panels).length, L.PANELS.length);
	assert.strictEqual(on(v.columns).length, L.COLUMNS.length);
	assert.strictEqual(L.cssFor(v), '');
});

test('"Lap timeline sectors" is on in every preset, saved with a custom layout, and adds no CSS when off', () => {
	['dense', 'focused'].forEach((p) => assert.strictEqual(L.resolve({ preset: p }).lapSectors, true));
	assert.strictEqual(L.resolve(null).lapSectors, true);
	assert.deepStrictEqual(L.BEHAVIOURS.map((b) => b[0]), ['lapSectors']);
	const off = L.toggle(L.resolve({ preset: 'dense' }), 'flag', 'lapSectors', false);
	assert.strictEqual(off.lapSectors, false);
	assert.strictEqual(off.preset, 'custom');
	assert.strictEqual(L.cssFor(off), '');
	const back = L.resolve(JSON.parse(JSON.stringify(L.toSaved(off))));
	assert.strictEqual(back.lapSectors, false);
	assert.strictEqual(L.resolve({ preset: 'custom', lapSectors: 'no' }).lapSectors, true, 'only a boolean counts');
});

test('focused: four boxes, timeline and lap clock, seven columns, panels collapsed but Strategy', () => {
	const v = L.resolve({ preset: 'focused' });
	assert.deepStrictEqual(on(v.boxes), ['race', 'stops', 'fuel', 'drv']);
	assert.strictEqual(v.timeline && v.lapClock, true);
	assert.deepStrictEqual(on(v.panels), ['strategy']);
	assert.deepStrictEqual(on(v.columns), ['lap', 'driver', 'flag', 'lapTime', 'fuelLeft', 'lapsToRes', 'notes']);
});

test('nothing saved: dense everywhere, as the sheet always was; a saved choice wins', () => {
	assert.strictEqual(L.resolve(null).preset, 'dense');
	assert.strictEqual(L.resolve({ preset: 'focused' }).preset, 'focused');
});

test('Plan numbers leaves the other plan-details panels to their own entries', () => {
	const sel = L.PANELS.find((p) => p[0] === 'planNumbers')[2];
	['#driver-rates', '.strategy-panel', '.rivals-panel', '#track-map'].forEach((x) => assert.ok(sel.includes(':not(' + x + ')'), x));
	const css = L.cssFor(L.resolve({ preset: 'focused' }));
	assert.ok(!css.includes('#strategy-panel') && css.includes('.rivals-panel') && css.includes('#track-map'), 'focused keeps Strategy, hides Rivals and the map');
	assert.strictEqual(L.cssFor(L.resolve({ preset: 'dense' })), '');
});

test('custom is dense with the saved choices over it; unknown names and non-booleans are ignored', () => {
	const v = L.resolve({ preset: 'custom', boxes: { pace: false, bogus: true, race: 'no' }, columns: { notes: false }, timeline: false, panels: { stats: false } });
	assert.strictEqual(v.preset, 'custom');
	assert.strictEqual(v.boxes.pace, false);
	assert.strictEqual(v.boxes.race, true);
	assert.ok(!('bogus' in v.boxes));
	assert.strictEqual(v.columns.notes, false);
	assert.strictEqual(v.columns.lap, true);
	assert.strictEqual(v.timeline, false);
	assert.strictEqual(v.lapClock, true);
	assert.strictEqual(v.panels.stats, false);
	assert.strictEqual(L.resolve({ preset: 'nonsense' }).preset, 'dense');
});

test('a toggle makes a custom layout from the preset it started in and does not change the original', () => {
	const f = L.resolve({ preset: 'focused' });
	const c = L.toggle(f, 'boxes', 'gaps', true);
	assert.strictEqual(c.preset, 'custom');
	assert.deepStrictEqual(on(c.boxes), ['race', 'stops', 'fuel', 'drv', 'gaps']);
	assert.strictEqual(f.preset, 'focused');
	assert.strictEqual(f.boxes.gaps, false);
	assert.strictEqual(L.toggle(f, 'flag', 'lapClock', false).lapClock, false);
	assert.strictEqual(L.toggle(f, 'columns', 'incl', true).columns.incl, true);
});

test('what is saved: a preset is its name only, custom is everything, and it resolves back to the same thing', () => {
	assert.deepStrictEqual(L.toSaved(L.resolve({ preset: 'focused' })), { preset: 'focused' });
	const c = L.toggle(L.resolve({ preset: 'focused' }), 'columns', 'incl', true);
	const doc = JSON.parse(JSON.stringify(L.toSaved(c)));
	assert.deepStrictEqual(L.resolve(doc), c);
	assert.ok(JSON.stringify(doc).length < 4096, 'under the server\'s size limit');
});

test('the CSS hides exactly what is off: boxes, rows, panels, and both header and body cells of a column', () => {
	const css = L.cssFor(L.resolve({ preset: 'focused' }));
	assert.ok(css.includes('#readout > .pn.pace') && css.includes('#readout > .pn.gaps'));
	assert.ok(!css.includes('#readout > .pn.race') && !css.includes('#race-bar') && !css.includes('#lap-clock'));
	assert.ok(css.includes('#fuel-plan') && css.includes('#field-timing') && css.includes('.race-stats'));
	assert.ok(css.includes('#sheet th[data-col="incl"]') && css.includes('#sheet td[data-col="incl"]'));
	assert.ok(!css.includes('data-col="notes"') && !css.includes('data-col="lapTime"'));
	assert.ok(css.endsWith('{ display: none !important; }'));
});

test('hidden columns drop out of the Tab order and unkeyed (logger) columns stay', () => {
	const v = L.resolve({ preset: 'focused' });
	assert.deepStrictEqual(L.visibleKeys(v, ['lap', 'incl', null, 'notes', 'stop']), ['lap', null, null, 'notes', null]);
	assert.strictEqual(L.columnShown(v, null), true);
});

test('the readout grid: the boxes showing share the row, in their usual proportions', () => {
	const v = L.resolve({ preset: 'focused' });
	assert.strictEqual(L.gridFor(v, ['race', 'stops', 'fuel', 'drv', 'pace', 'gaps']), 'minmax(0, 1fr) minmax(0, 1.3fr) minmax(0, 1.15fr) minmax(0, 0.9fr)');
	assert.strictEqual(L.gridFor(v, ['race', 'stops', 'fuel', 'pace']), 'minmax(0, 1fr) minmax(0, 1.3fr) minmax(0, 1.15fr)');
	assert.strictEqual(L.gridFor(L.toggle(v, 'boxes', 'race', false), ['race']), '');
});

test('strategy.js and the layout agree on the column keys', () => {
	const src = fs.readFileSync(__dirname + '/../public/js/strategy.js', 'utf8');
	const block = src.slice(src.indexOf('var COL = {'), src.indexOf('function buildCols'));
	const keys = [...block.matchAll(/^\t\t(\w+): \[/gm)].map((m) => m[1]);
	assert.deepStrictEqual(L.COLUMNS.map((c) => c[0]), keys);
	assert.strictEqual(L.COLUMNS.length, new Set(keys).size);
});

// ── The Gaps box ────────────────────────────────────────────────────────────
// A car with its race time at the end of each lap 1..laps; lap n ends at start + n * lapMs (+ drift per lap).
function car(number, classId, laps, lapMs, start, drift, name) {
	const history = [];
	for (let n = 1; n <= laps; n++) { history.push({ laps: n, totalMs: start + n * lapMs + n * drift }); }
	const last = history[laps - 1];
	return { number, name: name || '', classId, laps, totalMs: last.totalMs, history, position: null };
}
function session(cars) {
	return { byNumber: (n) => cars.find((c) => c.number === n) || null, order: (cls) => cars.filter((c) => !cls || c.classId === cls).sort((a, b) => (b.laps - a.laps) || ((a.totalMs || 0) - (b.totalMs || 0))) };
}
const live = (s, extra) => Object.assign({ session: s, car: '62', live: true, stale: false }, extra || {});

test('gaps: class position, the cars ahead and behind with their gaps', () => {
	// #44 is 5 s ahead of us, #61 is 8 s behind.
	const s = session([car('44', 'A', 6, 100000, 0, 0, 'Ann'), car('62', 'A', 6, 100000, 5000, 0), car('61', 'A', 6, 100000, 13000, 0), car('9', 'B', 6, 90000, 0, 0)]);
	const g = L.gapsParts(R, live(s));
	assert.strictEqual(g.state, 'live');
	assert.strictEqual(g.position, 2);
	assert.strictEqual(g.size, 3);
	assert.strictEqual(g.ahead.number, '44');
	assert.strictEqual(g.ahead.gapText, '5.0 s');
	assert.strictEqual(g.behind.number, '61');
	assert.strictEqual(g.behind.gapText, '8.0 s');
	assert.strictEqual(g.ahead.trend.dir, 'steady');
	assert.strictEqual(g.ahead.trend.laps, 3, 'laps actually measured');
});

test('gaps trend: closing on the car ahead is good, the car behind closing on us is bad; the sign is the gap change per lap', () => {
	// We gain 400 ms a lap on #44; #61 gains 700 ms a lap on us.
	const s = session([car('44', 'A', 8, 100000, 0, 0), car('62', 'A', 8, 100000, 5000, -400), car('61', 'A', 8, 100000, 13000, -1100)]);
	const g = L.gapsParts(R, live(s));
	assert.strictEqual(g.ahead.trend.dir, 'closing');
	assert.strictEqual(g.ahead.trend.perLapMs, -400);
	assert.strictEqual(g.ahead.trend.text, 'closing −0.4 s/lap');
	assert.strictEqual(g.ahead.trend.tone, 'good');
	assert.strictEqual(g.behind.trend.dir, 'closing');
	assert.strictEqual(g.behind.trend.perLapMs, -700);
	assert.strictEqual(g.behind.trend.tone, 'bad');
});

test('gaps trend: pulling away from the car ahead is bad, the car behind dropping back is good', () => {
	const s = session([car('44', 'A', 8, 100000, 0, 0), car('62', 'A', 8, 100000, 5000, 600), car('61', 'A', 8, 100000, 13000, 1000)]);
	const g = L.gapsParts(R, live(s));
	assert.strictEqual(g.ahead.trend.dir, 'away');
	assert.strictEqual(g.ahead.trend.text, 'away +0.6 s/lap');
	assert.strictEqual(g.ahead.trend.tone, 'bad');
	assert.strictEqual(g.behind.trend.dir, 'away');
	assert.strictEqual(g.behind.trend.tone, 'good');
});

test('gaps trend uses the last 3 laps, not the whole race', () => {
	const us = car('62', 'A', 10, 100000, 5000, 0);
	const them = car('44', 'A', 10, 100000, 0, 0);
	// Until lap 7 they pulled away 2 s a lap; since then we have been closing by 300 ms a lap.
	them.history.forEach((h) => { h.totalMs = h.laps <= 7 ? h.laps * 98000 : 7 * 98000 + (h.laps - 7) * 100300; });
	them.totalMs = them.history[9].totalMs;
	const g = L.gapsParts(R, live(session([them, us])));
	assert.strictEqual(g.ahead.trend.dir, 'closing');
	assert.strictEqual(g.ahead.trend.perLapMs, -300);
});

test('gaps: a lapped car shows laps, and nothing to the side that has no car', () => {
	const lead = car('44', 'A', 10, 100000, 0, 0);
	const us = car('62', 'A', 8, 120000, 0, 0);   // lead finished lap 9 before we finished lap 8
	const g = L.gapsParts(R, live(session([lead, us])));
	assert.strictEqual(g.position, 2);
	assert.strictEqual(g.behind, null);
	assert.strictEqual(g.ahead.gapText, '1 lap');
	assert.strictEqual(g.ahead.trend, null);
	const one = L.gapsParts(R, live(session([car('62', 'A', 3, 100000, 0, 0)])));
	assert.strictEqual(one.position, 1);
	assert.strictEqual(one.ahead, null);
});

test('gaps: no live timing, no car, car not in the session, or anything odd: a message, never an exception', () => {
	const s = session([car('44', 'A', 3, 100000, 0, 0)]);
	const none = { state: 'none', text: 'No live timing' };
	assert.deepStrictEqual(L.gapsParts(R, null), none);
	assert.deepStrictEqual(L.gapsParts(null, live(s)), none);
	assert.deepStrictEqual(L.gapsParts(R, live(s, { live: false })), none);
	assert.deepStrictEqual(L.gapsParts(R, live(s, { car: null })), none);
	assert.deepStrictEqual(L.gapsParts(R, live(s)), none, 'car 62 is not in this session');
	assert.deepStrictEqual(L.gapsParts(R, { live: true, car: '62', session: {} }), none, 'a session object that throws');
	assert.deepStrictEqual(L.gapsParts({ around() { throw new Error('boom'); } }, live(s, { car: '44' })), none);
});

test('gaps: stale data is flagged, with unknown gap times shown as a dash', () => {
	const a = car('44', 'A', 3, 100000, 0, 0);
	const us = car('62', 'A', 3, 100000, 5000, 0);
	a.totalMs = null;
	const g = L.gapsParts(R, live(session([a, us]), { stale: true }));
	assert.strictEqual(g.stale, true);
	assert.strictEqual(g.ahead.gapText, '—');
});

const keysOf = (list) => list.map((c) => c.key);

test('the default box order is today\'s, and a preset keeps it', () => {
	const v = L.resolve({ preset: 'dense' });
	assert.deepStrictEqual(v.boxOrder, ['race', 'stops', 'fuel', 'drv', 'pace', 'tires', 'gaps']);
	assert.deepStrictEqual(L.shownCards(v), ['race', 'stops', 'fuel', 'drv', 'pace', 'tires', 'gaps']);
	assert.deepStrictEqual(L.shownCards(L.resolve({ preset: 'focused' })), ['race', 'stops', 'fuel', 'drv']);
	assert.deepStrictEqual(L.toSaved(v), { preset: 'dense' });
});

test('a saved box order is read: unknown and repeated keys dropped, missing ones last in the default order', () => {
	const v = L.resolve({ preset: 'custom', boxOrder: ['gaps', 'nope', 'fuel', 'gaps', 7, 'race'] });
	assert.deepStrictEqual(v.boxOrder, ['gaps', 'fuel', 'race', 'stops', 'drv', 'pace', 'tires']);
	assert.deepStrictEqual(L.resolve({ preset: 'custom', boxOrder: 'x' }).boxOrder, L.normOrder());
	assert.deepStrictEqual(L.resolve({ preset: 'dense', boxOrder: ['gaps'] }).boxOrder, L.normOrder(), 'a named preset has its own order');
});

test('a custom layout saves its order and reads it back', () => {
	const v = L.withCards(L.resolve(null), ['pace', 'race']);
	const back = L.resolve(JSON.parse(JSON.stringify(L.toSaved(v))));
	assert.deepStrictEqual(L.shownCards(back), ['pace', 'race']);
	assert.deepStrictEqual(back.boxOrder, ['pace', 'tires', 'race', 'stops', 'fuel', 'drv', 'gaps']);
});

test('withCards: the listed boxes show in that order, the rest hide, unknown ids are dropped', () => {
	const v = L.withCards(L.resolve(null), ['gaps', 'ghost', 'fuel', 'gaps']);
	assert.strictEqual(v.preset, 'custom');
	assert.deepStrictEqual(L.shownCards(v), ['gaps', 'fuel']);
	assert.deepStrictEqual(on(v.boxes), ['fuel', 'gaps']);
	assert.deepStrictEqual(L.shownCards(L.withCards(L.resolve(null), [])), []);
	assert.deepStrictEqual(L.shownCards(L.withCards(L.resolve(null), null)), [], 'not a list: nothing shows');
});

test('the grid\'s columns follow the boxes shown, in their order', () => {
	const v = L.withCards(L.resolve(null), ['gaps', 'stops', 'race']);
	// DOM order is the default one; the columns are the visual order: Gaps 1.1, Stops 1.3, Race 1.
	assert.strictEqual(L.gridFor(v, ['race', 'stops', 'fuel', 'drv', 'pace', 'gaps']), 'minmax(0, 1.1fr) minmax(0, 1.3fr) minmax(0, 1fr)');
	assert.strictEqual(L.gridFor(L.resolve(null), ['race', 'stops']), 'minmax(0, 1fr) minmax(0, 1.3fr)');
	assert.strictEqual(L.gridFor(L.withCards(L.resolve(null), []), ['race']), '');
});

test('moveCard, dropCard and showCard edit the list in place', () => {
	const list = L.cards(L.resolve(null));
	assert.deepStrictEqual(keysOf(L.moveCard(list, 'fuel', -1)), ['race', 'fuel', 'stops', 'drv', 'pace', 'tires', 'gaps']);
	assert.deepStrictEqual(keysOf(L.moveCard(list, 'race', -1)), keysOf(list), 'the first cannot go up');
	assert.deepStrictEqual(keysOf(L.moveCard(list, 'gaps', 1)), keysOf(list), 'the last cannot go down');
	assert.deepStrictEqual(keysOf(L.moveCard(list, 'ghost', 1)), keysOf(list));
	assert.deepStrictEqual(keysOf(L.dropCard(list, 'gaps', 'race')), ['gaps', 'race', 'stops', 'fuel', 'drv', 'pace', 'tires']);
	assert.deepStrictEqual(keysOf(L.dropCard(list, 'race', null)), ['stops', 'fuel', 'drv', 'pace', 'tires', 'gaps', 'race']);
	assert.deepStrictEqual(keysOf(L.dropCard(list, 'race', 'race')), keysOf(list));
	const hid = L.showCard(list, 'pace', false);
	assert.strictEqual(hid[4].on, false);
	assert.strictEqual(list[4].on, true, 'the original list is untouched');
});

test('an edited list becomes a layout with the same order and checks', () => {
	let list = L.cards(L.resolve(null));
	list = L.showCard(L.moveCard(list, 'drv', -2), 'pace', false);
	const v = L.withCardList(L.resolve(null), list);
	assert.deepStrictEqual(v.boxOrder, ['race', 'drv', 'stops', 'fuel', 'pace', 'tires', 'gaps']);
	assert.deepStrictEqual(L.shownCards(v), ['race', 'drv', 'stops', 'fuel', 'tires', 'gaps']);
	assert.deepStrictEqual(L.cards(v).map((c) => c.on), [true, true, true, true, false, true, true]);
});

test('every lap table column has a known group, and the always-shown ones are the four the lead named', () => {
	const groups = new Set(L.COLUMN_GROUPS.map((g) => g[0]).concat(['always']));
	L.COLUMNS.forEach((c) => assert(groups.has(c[2]), 'column ' + c[0] + ' has no known group (' + c[2] + ')'));
	assert.deepStrictEqual(L.COLUMNS.filter((c) => c[2] === 'always').map((c) => c[0]), ['lap', 'driver', 'flag', 'lapTime']);
	L.COLUMN_GROUPS.forEach((g) => assert(L.groupKeys(g[0]).length > 0, 'group ' + g[0] + ' is empty'));
	assert.deepStrictEqual(L.groupKeys('pace'), ['deltaBest', 'avgGreen']);
	assert.deepStrictEqual(L.groupKeys('refuel'), ['jugsToFull', 'secsToFull', 'jugsToEnd']);
});

test('group state, toggling and show-only follow the columns present', () => {
	const all = L.resolve(null).columns;
	assert.strictEqual(L.groupState(all, 'fuel'), 'all');
	const none = L.setGroup(all, 'fuel', false);
	assert.strictEqual(L.groupState(none, 'fuel'), 'none');
	assert.strictEqual(L.groupState(none, 'pace'), 'all');
	const some = L.withColumn(none, 'fuelLeft', true);
	assert.strictEqual(L.groupState(some, 'fuel'), 'some');
	assert.strictEqual(L.groupState(some, 'fuel', ['fuelLeft']), 'all', 'only the columns the table has count');
	assert.strictEqual(L.groupState(none, 'fuel', ['tires']), 'all', 'a group with no column in the table reads as all');
	const only = L.onlyGroup(all, 'race');
	assert.deepStrictEqual(Object.keys(only).filter((k) => only[k]).sort(), ['driver', 'elapsed', 'flag', 'lap', 'lapTime', 'lapsToGo', 'maxLaps', 'stopsLeft', 'timeLeft']);
	assert.strictEqual(L.hideable('lap'), false);
	assert.strictEqual(L.withColumn(all, 'lapTime', false).lapTime, true, 'an always-shown column cannot be hidden');
	assert.strictEqual(L.setGroup(all, 'pace', false).lap, true);
	assert.deepStrictEqual(L.hiddenColumns(all), []);
	assert.deepStrictEqual(L.hiddenColumns(none), ['added', 'fuelLeft', 'usedEst', 'usedDash', 'lapsToRes', 'timeToRes']);
	assert.deepStrictEqual(L.showAllColumns(none), all);
});

test('hidden columns round-trip through a list, and always-shown ones stay on', () => {
	const cols = L.columnsHiding(['tires', 'lap', 'nope', 'notes']);
	assert.strictEqual(cols.tires, false);
	assert.strictEqual(cols.notes, false);
	assert.strictEqual(cols.lap, true);
	assert.deepStrictEqual(L.hiddenColumns(cols), ['tires', 'notes']);
	assert.deepStrictEqual(L.hiddenColumns(L.columnsHiding(null)), []);
	assert.strictEqual(L.columnShown({ columns: { lap: false } }, 'lap'), true);
	assert(!L.cssFor({ preset: 'custom', boxes: {}, panels: {}, columns: { lap: false } }).includes('data-col="lap"'));
});

test('hiddenRuns: each run of hidden columns hangs off the visible column before it', () => {
	const order = ['lap', 'incl', 'driver', 'flag', 'lapTime', 'deltaBest', 'sinceStop', 'added', 'fuelLeft', null, 'notes'];
	const cols = L.columnsHiding(['incl', 'deltaBest', 'sinceStop', 'added', 'notes']);
	assert.deepStrictEqual(L.hiddenRuns(order, cols), [
		{ after: 'lap', keys: ['incl'] }, { after: 'lapTime', keys: ['deltaBest', 'sinceStop', 'added'] }, { after: 'fuelLeft', keys: ['notes'] }
	]);
	assert.deepStrictEqual(L.hiddenRuns(['lap', 'tires'], L.columnsHiding([])), []);
	assert.deepStrictEqual(L.hiddenRuns(['lap', 'tires', 'notes'], L.columnsHiding(['tires', 'notes'])), [{ after: 'lap', keys: ['tires', 'notes'] }]);
});

test('the Tires card is on by default, after Pace, on the long page', () => {
	const v = L.resolve(null);
	assert.strictEqual(v.boxes.tires, true);
	assert.deepStrictEqual(v.boxOrder.slice(4, 6), ['pace', 'tires']);
	assert.strictEqual(L.resolve({ preset: 'focused' }).boxes.tires, false, 'the Focused preset stays the four boxes');
	assert.deepStrictEqual(L.hiddenSelectors(L.toggle(v, 'boxes', 'tires', false)).filter((s) => /tires/.test(s)), ['#readout > .pn.tires']);
});

test('a saved box order that predates the Tires card puts it after Pace, wherever Pace is', () => {
	assert.deepStrictEqual(L.normOrder(['pace', 'race', 'stops', 'fuel', 'drv', 'gaps']), ['pace', 'tires', 'race', 'stops', 'fuel', 'drv', 'gaps']);
	assert.deepStrictEqual(L.normOrder(['race', 'stops', 'fuel', 'drv', 'gaps']), ['race', 'stops', 'fuel', 'drv', 'gaps', 'pace', 'tires']);
});

test('withNewCards: a card list from before the Tires card gets it after Pace once; a list that has seen it is left alone', () => {
	assert.deepStrictEqual(L.withNewCards(['race', 'pace', 'gaps'], undefined), { cards: ['race', 'pace', 'tires', 'gaps'], seen: L.BOXES.map((b) => b[0]) });
	assert.deepStrictEqual(L.withNewCards(['race', 'pace', 'tires', 'gaps'], undefined).cards, ['race', 'pace', 'tires', 'gaps']);
	assert.deepStrictEqual(L.withNewCards(['race', 'pace', 'gaps'], L.BOXES.map((b) => b[0])).cards, ['race', 'pace', 'gaps'], 'hidden on purpose after seeing it');
	assert.deepStrictEqual(L.withNewCards(['race', 'gaps'], undefined).cards, ['race', 'gaps'], 'no Pace card: nothing to follow, nothing added');
	assert.deepStrictEqual(L.withNewCards([], undefined).cards, []);
});

test('tire folds: remembered per sheet and section, the newest kept within the limits', () => {
	let f = {};
	assert.strictEqual(L.foldGet(f, 'p1', 'start'), undefined, 'never chosen');
	f = L.foldSet(f, 'p1', 'start', true);
	f = L.foldSet(f, 'p1', 'stop:first', false);
	assert.strictEqual(L.foldGet(f, 'p1', 'start'), true);
	assert.strictEqual(L.foldGet(f, 'p1', 'stop:first'), false, 'false is a choice');
	assert.strictEqual(L.foldGet(f, 'p2', 'start'), undefined, 'another sheet is separate');
	const before = JSON.stringify(f);
	L.foldSet(f, 'p1', 'start', false);
	assert.strictEqual(JSON.stringify(f), before, 'the input is not changed');
	for (let i = 0; i < 20; i++) { f = L.foldSet(f, 'p1', 'stop:' + i, true); }
	assert.strictEqual(Object.keys(f.p1).length, 16, 'at most 16 sections a sheet');
	assert.strictEqual(L.foldGet(f, 'p1', 'stop:19'), true, 'the newest stay');
	assert.strictEqual(L.foldGet(f, 'p1', 'start'), undefined, 'the oldest go');
	for (let i = 0; i < 10; i++) { f = L.foldSet(f, 'sheet' + i, 'start', true); }
	assert.strictEqual(Object.keys(f).length, 8, 'at most 8 sheets');
	assert.strictEqual(L.foldGet(f, 'sheet9', 'start'), true);
	assert.strictEqual(L.foldGet(f, 'p1', 'stop:19'), undefined, 'the sheet not used for longest goes');
});

test('tire folds: clearing the stops keeps Start and other sheets', () => {
	let f = L.foldSet(L.foldSet(L.foldSet({}, 'p1', 'start', true), 'p1', 'stop:first', false), 'p2', 'stop:first', true);
	f = L.foldClear(f, 'p1', 'stop:');
	assert.deepStrictEqual(f, { p2: { 'stop:first': true }, p1: { start: true } });
	assert.deepStrictEqual(L.foldClear({ p1: { 'stop:first': true } }, 'p1', 'stop:'), {}, 'a sheet left with nothing is dropped');
});

console.log(passed + ' passed');
