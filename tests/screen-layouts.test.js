// Tests for public/js/screen-layouts.js: presets, the saved layout document, the phone order. Run: node tests/screen-layouts.test.js
const assert = require('assert');
const L = require('../public/js/screen-layouts.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
// Every window the run sheet registers (strategy.js, windows/sheet-panels.js, windows/adapters.js).
const ALL = ['boxes', 'timeline', 'lap-clock', 'laps', 'tires', 'runs', 'fuel-plan', 'pressures', 'stops', 'flags', 'stats',
	'plan-numbers', 'driver-rates', 'strategy', 'rivals', 'track-map', 'field', 'race-control', 'battle', 'gap-evolution', 'head-to-head', 'stints', 'pit-cycle', 'cars-closing', 'pit-ghost', 'field-map', 'crossing-order', 'driver-report'];
const ENTRY = ['laps', 'runs', 'fuel-plan', 'pressures', 'driver-rates'];
const RACE = ALL.filter((id) => id !== 'runs');

test('the five presets of the design, Race engineer the default', () => {
	assert.deepStrictEqual(L.PRESETS.map((p) => p.label), ['Race engineer', 'Strategy', 'Timing', 'Mechanic: pressures', 'Mechanic: fuel']);
	assert.strictEqual(L.DEFAULT, 'engineer');
});

test('every preset step names a known window, a known place, and a window opened before it', () => {
	L.PRESETS.forEach((p) => {
		const seen = [];
		p.steps.forEach((s, i) => {
			assert.ok(ALL.includes(s[0]), p.id + ': unknown window ' + s[0]);
			if (i === 0) { assert.strictEqual(s.length, 1, p.id + ': the first step has no reference'); } else {
				assert.ok(L.WHERE.includes(s[1]), p.id + ': ' + s[1]);
				assert.ok(seen.includes(s[2]), p.id + ': ' + s[0] + ' refers to ' + s[2] + ' before it opens');
			}
			seen.push(s[0]);
		});
	});
});

test('sizes: a height or a width in pixels, on steps that split (a tab takes its group\'s size)', () => {
	L.PRESETS.forEach((p) => p.steps.forEach((s) => {
		if (!s[3]) { return; }
		assert.ok(s[1] && s[1] !== 'within', p.id + ': ' + s[0] + ' is a tab, its size would be its group\'s');
		const keys = Object.keys(s[3]);
		assert.ok(keys.length === 1 && ['height', 'width'].includes(keys[0]) && s[3][keys[0]] > 30, p.id + ': ' + JSON.stringify(s[3]));
		assert.strictEqual(keys[0] === 'height', s[1] === 'above' || s[1] === 'below', p.id + ': ' + s[0] + ' sets the size its split moves');
	}));
	assert.deepStrictEqual(L.size('engineer', 'boxes'), { height: 184 });
	assert.strictEqual(L.size('engineer', 'laps'), null);
});

test('the competitor windows: Battle with the field, Cars closing and Pit ghost by race control, Gap evolution beside Battle', () => {
	const tabOf = (p, id) => { const s = L.preset(p).steps.find((x) => x[0] === id); return s ? s.slice(1, 3) : null; };
	assert.deepStrictEqual(tabOf('engineer', 'battle'), ['within', 'field']);
	assert.deepStrictEqual(tabOf('engineer', 'cars-closing'), ['within', 'race-control']);
	assert.deepStrictEqual(tabOf('engineer', 'pit-ghost'), ['within', 'race-control']);
	assert.deepStrictEqual(tabOf('strategy', 'battle'), ['within', 'rivals']);
	assert.deepStrictEqual(tabOf('strategy', 'gap-evolution'), ['within', 'rivals']);
	assert.deepStrictEqual(tabOf('strategy', 'pit-ghost'), ['within', 'fuel-plan']);
	assert.deepStrictEqual(tabOf('timing', 'battle'), ['within', 'rivals']);
	assert.deepStrictEqual(tabOf('timing', 'cars-closing'), ['within', 'race-control']);
	assert.deepStrictEqual([tabOf('strategy', 'head-to-head'), tabOf('timing', 'head-to-head')], [['within', 'rivals'], ['within', 'rivals']]);
	assert.deepStrictEqual(tabOf('strategy', 'stints'), ['within', 'fuel-plan']);
	assert.deepStrictEqual([tabOf('strategy', 'pit-cycle'), tabOf('engineer', 'pit-cycle')], [['within', 'fuel-plan'], ['within', 'race-control']]);
	assert.deepStrictEqual(tabOf('timing', 'field-map'), ['within', 'track-map']);
	assert.deepStrictEqual(tabOf('timing', 'crossing-order'), ['within', 'race-control']);
});

test('every window is in at least one preset', () => {
	const used = new Set([].concat(...L.PRESETS.map((p) => p.steps.map((s) => s[0]))));
	assert.deepStrictEqual(ALL.filter((id) => !used.has(id)), []);
});

test('plan skips windows this sheet lacks; a step whose reference was skipped goes beside the last window', () => {
	const have = RACE.filter((id) => id !== 'field');   // no live timing on this event
	const steps = L.plan('engineer', have);
	assert.ok(!steps.some((s) => s.id === 'field' || s.id === 'runs'));
	assert.deepStrictEqual(steps[0], { id: 'laps', where: null, ref: null });
	const rivals = steps.find((s) => s.id === 'rivals');
	assert.deepStrictEqual(rivals, { id: 'rivals', where: 'within', ref: 'lap-clock' });
	assert.deepStrictEqual(steps.find((s) => s.id === 'strategy'), { id: 'strategy', where: 'within', ref: 'rivals' });
});

test('Race engineer: the Lap clock sits beside the Timeline, not tabbed with it', () => {
	assert.deepStrictEqual(L.plan('engineer', RACE).find((s) => s.id === 'lap-clock'), { id: 'lap-clock', where: 'right', ref: 'timeline' });
	assert.strictEqual(L.PRESETS.filter((p) => p.steps.some((s) => s[0] === 'lap-clock' && s[1] === 'within')).length, 0);
});

test('Race engineer: the Track map is the last tab of the Field group, after Rivals, Strategy and Battle', () => {
	const steps = L.plan('engineer', RACE);
	assert.deepStrictEqual(steps.find((s) => s.id === 'track-map'), { id: 'track-map', where: 'within', ref: 'field' });
	const order = steps.map((s) => s.id);
	assert.ok(order.indexOf('track-map') > order.indexOf('strategy') && order.indexOf('strategy') > order.indexOf('rivals'));
	assert.ok(order.indexOf('track-map') > order.indexOf('battle'), 'Battle comes first');
	assert.deepStrictEqual(L.plan('engineer', RACE.filter((id) => id !== 'field')).find((s) => s.id === 'track-map').where, 'within', 'with no Field it still joins the last group');
});

test('plan for an unknown preset is the default\'s; practice gets Practice runs', () => {
	assert.deepStrictEqual(L.plan('nope', RACE), L.plan('engineer', RACE));
	const prac = ALL.filter((id) => !['strategy', 'rivals', 'plan-numbers'].includes(id));
	assert.ok(L.plan('pressures', prac).some((s) => s.id === 'runs'));
});

test('phones: the preset\'s windows, data entry first, otherwise in the preset\'s order', () => {
	assert.deepStrictEqual(L.phoneOrder('fuel', RACE, ENTRY), ['fuel-plan', 'driver-rates', 'laps', 'boxes', 'stops', 'stats']);
	assert.deepStrictEqual(L.phoneOrder('engineer', RACE, ENTRY).slice(0, 2), ['laps', 'pressures']);
});

test('read: a missing, old-version or broken document is a fresh one; unknown presets and bad docks are dropped', () => {
	const fresh = { v: 1, active: 'engineer', docks: {}, compact: false };
	assert.deepStrictEqual(L.read(null), fresh);
	assert.deepStrictEqual(L.read({ v: 0, active: 'timing' }), fresh);
	const dock = { grid: { root: {} }, panels: { laps: { id: 'laps', contentComponent: 'laps' } } };
	const r = L.read({ v: 1, active: 'timing', compact: true, docks: { timing: dock, bogus: dock, strategy: { grid: 1 } } });
	assert.deepStrictEqual(r, { v: 1, active: 'timing', docks: { timing: dock }, compact: true });
	assert.strictEqual(L.read({ v: 1, active: 'bogus' }).active, 'engineer');
	const focus = { plan: '', car: '', set: 'class', list: [] };
	assert.deepStrictEqual(L.read({ v: 1, active: 'timing', focus }).focus, focus, 'the saved focus comes back with the layout');
	assert.strictEqual('focus' in L.read({ v: 1, active: 'timing', focus: 'near' }), false);
	assert.deepStrictEqual(L.dockWindows(dock), ['laps']);
});

test('fit: over the size cap, the other presets\' docks go first, the active one last', () => {
	const big = { grid: { root: { pad: 'x'.repeat(L.MAX_BYTES / 2) } }, panels: {} };
	const doc = { v: 1, active: 'timing', docks: { engineer: big, timing: big, fuel: big }, compact: false };
	const out = L.fit(doc);
	assert.deepStrictEqual(Object.keys(out.docks), ['timing']);
	assert.ok(JSON.stringify(out).length <= L.MAX_BYTES);
	const huge = { v: 1, active: 'timing', docks: { timing: { grid: { root: { pad: 'x'.repeat(L.MAX_BYTES) } }, panels: {} } }, compact: false };
	assert.deepStrictEqual(L.fit(huge).docks, {});
	assert.strictEqual(Object.keys(doc.docks).length, 3, 'fit does not change what it is given');
});

test('restorable: a saved pop-out comes back floating (a browser opens no window without a click); the saved dock is untouched', () => {
	const dock = {
		grid: { root: {} }, panels: {},
		floatingGroups: [{ data: { views: ['flags'], id: '4' }, position: { top: 100, left: 100, width: 300, height: 300 } }],
		popoutGroups: [{ gridReferenceGroup: '5', url: '/popout.html', data: { views: ['rivals', 'laps'], activeView: 'laps', id: '6' }, position: { top: 212, left: 1900, width: 2400, height: 354 } }]
	};
	const before = JSON.stringify(dock);
	const r = L.restorable(dock);
	assert.strictEqual(JSON.stringify(dock), before);
	assert.strictEqual('popoutGroups' in r, false);
	assert.strictEqual(r.floatingGroups.length, 2);
	assert.deepStrictEqual(r.floatingGroups[1].data, dock.popoutGroups[0].data);
	assert.deepStrictEqual(r.floatingGroups[1].position, { top: 90, left: 90, width: 900, height: 354 }, 'on this screen, at most 900 x 700');
	assert.strictEqual(L.restorable(null), null);
	const plain = { grid: {}, panels: {} };
	assert.deepStrictEqual(L.restorable(plain), plain);
});

test('the Summary window is sized to its content, the preset height being its first guess', () => {
	assert.strictEqual(L.fitsContent('boxes'), true);
	assert.strictEqual(L.fitsContent('laps'), false);
	assert.deepStrictEqual(L.size('engineer', 'boxes'), { height: 184 });
});

test('fitHeight: content plus chrome, rounded up, capped for a tall one, never tiny', () => {
	assert.strictEqual(L.fitHeight(152.2, 56, 0), 209);
	assert.strictEqual(L.fitHeight(900, 56, 400), 400, 'a tall one is capped and scrolls');
	assert.strictEqual(L.fitHeight(10, 5, 0), 60);
	assert.strictEqual(L.fitHeight(100, 50, undefined), 150);
});

test('needsFit ignores a difference of a pixel or two', () => {
	assert.strictEqual(L.needsFit(184, 209), true);
	assert.strictEqual(L.needsFit(209, 210), false);
	assert.strictEqual(L.needsFit(209, 209), false);
	assert.strictEqual(L.needsFit(100, 90), true);
});

test('a saved card list is read as ids: bad and repeated ones dropped, over 16 cut, not a list is none', () => {
	assert.deepStrictEqual(L.cardIds(['fuel', 'race', 'fuel', 7, 'a b', '', null, 'gaps']), ['fuel', 'race', 'gaps']);
	assert.strictEqual(L.cardIds(Array.from({ length: 30 }, (_, i) => 'c' + i)).length, 16);
	assert.strictEqual(L.cardIds('race'), null);
	assert.strictEqual(L.cardIds(undefined), null);
	assert.deepStrictEqual(L.cardIds([]), []);
});

test('read keeps the cards the saved list has been brought up to date with', () => {
	assert.deepStrictEqual(L.read({ v: 1, active: 'engineer', cards: ['race'], cardsSeen: ['race', 'pace', 'pace', 'x y'] }).cardsSeen, ['race', 'pace']);
	assert.strictEqual('cardsSeen' in L.read({ v: 1, active: 'engineer', cards: ['race'] }), false);
});

test('read keeps each window\'s own vs set, drops unknown windows and sets', () => {
	assert.deepStrictEqual(L.read({ v: 1, active: 'engineer', vs: { battle: 'none', stints: 'class', 'bad id': 'near', rivals: 'everyone', 'track-map': 'screen' } }).vs, { battle: 'none', stints: 'class' });
	assert.strictEqual('vs' in L.read({ v: 1, active: 'engineer', vs: ['near'] }), false);
	assert.strictEqual('vs' in L.read({ v: 1, active: 'engineer', vs: { battle: 'x' } }), false);
});

test('read keeps the hidden lap table columns per window, drops what is not a list of column keys', () => {
	assert.deepStrictEqual(L.read({ v: 1, active: 'engineer', columns: { laps: ['tires', 'tires', 'x y', 'notes'], 'bad id': ['a'], other: [] } }).columns, { laps: ['tires', 'notes'] });
	assert.strictEqual('columns' in L.read({ v: 1, active: 'engineer', columns: ['tires'] }), false);
	assert.strictEqual('columns' in L.read({ v: 1, active: 'engineer', columns: { laps: [] } }), false);
});

test('read keeps the layouts whose Summary was sized by hand, once each, known presets only', () => {
	assert.deepStrictEqual(L.read({ v: 1, active: 'engineer', sized: ['timing', 'timing', 'nope', 3] }).sized, ['timing']);
	assert.strictEqual('sized' in L.read({ v: 1, active: 'engineer', sized: [] }), false);
	assert.strictEqual('sized' in L.read({ v: 1, active: 'engineer' }), false);
});

test('read keeps the cards when they are a list, and leaves them out when they are not', () => {
	assert.deepStrictEqual(L.read({ v: 1, active: 'engineer', cards: ['gaps', 'race', 'x y'] }).cards, ['gaps', 'race']);
	assert.deepStrictEqual(L.read({ v: 1, active: 'engineer', cards: [] }).cards, []);
	assert.strictEqual('cards' in L.read({ v: 1, active: 'engineer' }), false);
	assert.strictEqual('cards' in L.read({ v: 1, active: 'engineer', cards: 'all' }), false);
	assert.strictEqual('cards' in L.read(null), false);
});

test('fit keeps the cards in what it saves', () => {
	assert.deepStrictEqual(L.fit({ v: 1, active: 'engineer', docks: {}, compact: false, cards: ['race'] }).cards, ['race']);
});

test('whereText says where a window is', () => {
	assert.strictEqual(L.whereText(null), 'closed');
	assert.strictEqual(L.whereText({ open: false, location: 'grid' }), 'closed');
	assert.strictEqual(L.whereText({ open: true, location: 'grid', others: [] }), 'docked');
	assert.strictEqual(L.whereText({ open: true, location: 'grid', others: ['Lap list'] }), 'tab with Lap list');
	assert.strictEqual(L.whereText({ open: true, location: 'grid', others: ['A', 'B', 'C', 'D'] }), 'tab with A, B +2');
	assert.strictEqual(L.whereText({ open: true, location: 'floating', others: [] }), 'floating');
	assert.strictEqual(L.whereText({ open: true, location: 'floating', others: ['X'] }), 'floating, tab with X');
	assert.strictEqual(L.whereText({ open: true, location: 'popout' }), 'popped out');
	assert.strictEqual(L.whereText({ open: true, location: 'grid', collapsed: true, others: [] }), 'docked, collapsed');
});

test('every window says where its data comes from when empty, never just "nothing to show yet"', () => {
	ALL.forEach((id) => {
		const e = L.empty(id);
		assert(e, id + ' has no empty-state text');
		assert(e.text.length > 20 && !/nothing to show/i.test(e.text), id + ': ' + e.text);
		if (e.label) { assert(e.action === 'laps' || /^\//.test(e.action), id + ' action ' + e.action); assert(e.action !== 'laps' || ALL.indexOf('laps') >= 0); }
	});
	assert.strictEqual(L.empty('nope'), null);
	assert.strictEqual(L.empty('stops').action, 'laps');
	assert.strictEqual(L.empty('tires').action, '/garage');
});


test('landing: a split of short strips is their natural height, anything that fills keeps its half, side by side is a third', () => {
	const dock = { width: 1500, height: 900 };
	assert.deepStrictEqual(L.landing(['timeline'], 'above', dock), { height: 90, min: 60 });
	assert.deepStrictEqual(L.landing(['timeline', 'lap-clock'], 'below', dock), { height: 90, min: 60 }, 'tabs: the tallest natural height');
	assert.strictEqual(L.landing(['timeline', 'laps'], 'above', dock), null, 'a tab that fills makes the group fill');
	assert.strictEqual(L.landing(['laps'], 'below', dock), null);
	assert.deepStrictEqual(L.landing(['laps'], 'right', dock), { width: 500 });
	assert.deepStrictEqual(L.landing(['field'], 'left', { width: 500, height: 900 }), { width: 240 }, 'never narrower than 240');
	assert.deepStrictEqual(L.landing(['timeline'], 'above', { width: 800, height: 100 }), { height: 60, min: 60 }, 'never more than 60% of the dock, never under its floor');
});

const dockOf = (views, extra) => Object.assign({
	grid: { root: { type: 'branch', size: 800, data: [{ type: 'leaf', size: 200, data: { views: [views[0]] } }, { type: 'leaf', size: 600, data: { views: views.slice(1) } }] }, width: 1000, height: 800, orientation: 'VERTICAL' },
	panels: views.reduce((o, v) => Object.assign(o, { [v]: { id: v, contentComponent: v } }), {})
}, extra || {});

test('read keeps a person\'s own layouts and their own versions of the built-in ones, and drops what is wrong with them', () => {
	const d = dockOf(['boxes', 'laps']);
	const doc = {
		v: 1, active: 'u2', docks: { u2: d },
		layouts: [
			{ id: 'u1', name: ' Pit  stop ', base: 'engineer', dock: d, cards: ['race'], columns: { laps: ['tires'] }, summarySized: true },
			{ id: 'u2', name: 'pit stop', base: 'timing', dock: d },
			{ id: 'u3', name: 'Quali', base: 'timing', dock: d },
			{ id: 'bad', name: 'x', base: 'timing', dock: d },
			{ id: 'u4', name: 'No dock', base: 'timing', dock: {} },
			{ id: 'u5', name: 'No base', base: 'nope', dock: d }
		],
		mine: { engineer: { dock: d, cards: ['race'] }, nope: { dock: d }, timing: { dock: 5 } }
	};
	const r = L.read(doc);
	assert.deepStrictEqual(r.layouts.map((l) => [l.id, l.name]), [['u1', 'Pit stop'], ['u3', 'Quali']], 'cleaned names, duplicates (ignoring case) and broken entries dropped');
	assert.strictEqual(r.layouts[0].summarySized, true);
	assert.deepStrictEqual(r.layouts[0].columns, { laps: ['tires'] });
	assert.strictEqual(r.active, 'engineer', 'an active id that is no longer a layout falls back to the default');
	assert.deepStrictEqual(Object.keys(r.mine), ['engineer']);
	assert.strictEqual(L.read(Object.assign({}, doc, { active: 'u3' })).active, 'u3');
	assert.deepStrictEqual(Object.keys(L.read(Object.assign({}, doc, { active: 'u3' })).docks), [], 'a dock for an unknown layout is dropped');
});

test('layout names: 1 to 40 characters, not a built-in\'s name, not another layout\'s (ignoring case)', () => {
	const mine = [{ id: 'u1', name: 'Pit stop' }];
	assert.strictEqual(L.nameProblem('Quali', mine, null), '');
	assert.match(L.nameProblem('', mine, null), /1 to 40/);
	assert.match(L.nameProblem('x'.repeat(41), mine, null), /1 to 40/);
	assert.match(L.nameProblem('pit STOP', mine, null), /already/);
	assert.strictEqual(L.nameProblem('pit STOP', mine, 'u1'), '', 'renaming a layout to its own name with another case is fine');
	assert.match(L.nameProblem('Race engineer', mine, null), /already/, 'a built-in\'s name is taken');
	assert.strictEqual(L.cleanName('  a\n b  '), 'a b');
});

test('ids and choices: the next id is the lowest free, and the built-ins come before the person\'s own', () => {
	assert.strictEqual(L.nextLayoutId([]), 'u1');
	assert.strictEqual(L.nextLayoutId([{ id: 'u1' }, { id: 'u3' }]), 'u2');
	const ch = L.choices([{ id: 'u1', name: 'Mine' }]);
	assert.deepStrictEqual(ch.map((c) => c.own), [false, false, false, false, false, true]);
	assert.strictEqual(L.baseOf([{ id: 'u1', base: 'timing' }], 'u1'), 'timing');
	assert.strictEqual(L.baseOf([], 'strategy'), 'strategy');
	assert.strictEqual(L.baseOf([], 'gone'), L.DEFAULT);
});

test('sameLayout: same windows and nesting, shares within a few percent; a moved window, a resized row or a new tab is a difference', () => {
	const a = dockOf(['boxes', 'laps']);
	assert.strictEqual(L.sameLayout(a, JSON.parse(JSON.stringify(a))), true);
	const scaled = dockOf(['boxes', 'laps']);
	scaled.grid.root.size = 400; scaled.grid.root.data[0].size = 101; scaled.grid.root.data[1].size = 299;
	assert.strictEqual(L.sameLayout(a, scaled), true, 'another window size, the same shares');
	const resized = dockOf(['boxes', 'laps']);
	resized.grid.root.data[0].size = 400; resized.grid.root.data[1].size = 400;
	assert.strictEqual(L.sameLayout(a, resized), false);
	assert.strictEqual(L.sameLayout(a, dockOf(['boxes', 'laps', 'runs'])), false, 'a tab added');
	assert.strictEqual(L.sameLayout(a, dockOf(['laps', 'boxes'])), false, 'windows swapped');
	assert.strictEqual(L.sameLayout(a, Object.assign(dockOf(['boxes', 'laps']), { floatingGroups: [{}] })), false);
	assert.strictEqual(L.sameLayout(a, null), false);
});

test('a built-in preset has a stable fingerprint that changes with its steps', () => {
	const h = L.presetHash('engineer');
	assert.ok(/^[0-9a-f]{8}$/.test(h));
	assert.strictEqual(L.presetHash('engineer'), h);
	assert.notStrictEqual(L.presetHash('timing'), h);
	assert.strictEqual(L.presetHash('nope'), '');
	const p = L.preset('engineer'), steps = p.steps;
	p.steps = steps.concat([['x', 'within', 'laps']]);
	try { assert.notStrictEqual(L.presetHash('engineer'), h, 'a new step changes it'); } finally { p.steps = steps; }
});

test('a preset updated since the arrangement was kept is reported, once the person has an arrangement', () => {
	const h = L.presetHash('engineer');
	const kept = (built) => ({ built });
	assert.strictEqual(L.updatedPreset(kept({ engineer: h }), 'engineer', true), null, 'in step');
	assert.deepStrictEqual(L.updatedPreset(kept({ engineer: '00000000' }), 'engineer', true), { id: 'engineer', label: 'Race engineer' });
	assert.strictEqual(L.updatedPreset(kept({ engineer: '00000000' }), 'engineer', false), null, 'nothing saved: the preset builds fresh');
	assert.strictEqual(L.updatedPreset({}, 'engineer', true), null, 'saved before fingerprints were kept: no baseline to compare');
	assert.strictEqual(L.updatedPreset(kept({ engineer: '00000000' }), 'u1', true), null, 'only built-in presets');
});

test('marking a preset as seen stores its current fingerprint and leaves the rest', () => {
	const before = { timing: 'abcdef01' };
	const after = L.stamped(before, 'engineer');
	assert.deepStrictEqual(after, { timing: 'abcdef01', engineer: L.presetHash('engineer') });
	assert.deepStrictEqual(before, { timing: 'abcdef01' }, 'the original is not changed');
	assert.deepStrictEqual(L.stamped(before, 'nope'), before);
	assert.strictEqual(L.updatedPreset({ built: after }, 'engineer', true), null, 'dismissed');
});

test('the saved fingerprints survive reading, and bad ones are dropped', () => {
	const doc = { v: 1, active: 'engineer', docks: {}, built: { engineer: 'a1b2c3d4', timing: 'XYZ', nope: 'a1b2c3d4', strategy: 5 } };
	assert.deepStrictEqual(L.read(doc).built, { engineer: 'a1b2c3d4' });
	assert.strictEqual(L.read({ v: 1, active: 'engineer', docks: {}, built: [] }).built, undefined);
});

console.log(passed + ' passed');
