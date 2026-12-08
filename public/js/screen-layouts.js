/*
 * screen-layouts.js: the control screen's presets and the saved layout.
 *
 * A preset is a list of steps that build a dock: each opens a window next to
 * one already open ("right of the lap list", "a tab with the field"). The
 * screen builds a preset with dockview's addPanel, one step at a time; a step
 * whose window this sheet doesn't have (another mode, no live timing) is
 * skipped, and a step whose reference is missing opens beside the last one.
 *
 * Saved per person in user_prefs, key "sheet-screen" (GET/POST
 * /me/prefs/sheet-screen, src/UserPrefs.php):
 *   { v: 1, active: '<preset id>', docks: { '<preset id>': <dockview toJSON()> }, compact: false, cards: ['race', ...] }
 * cards (optional) is the Summary window's cards, those shown, in order
 * (sheet-layout.js's box ids); without it the sheet's default set shows.
 * Each preset keeps the person's own arrangement of it; "Reset to preset"
 * drops that one. A document of another version, or one that doesn't
 * validate, is read as no saved layout.
 *
 * A window listed in FITS_CONTENT (the Summary) is sized to what it shows when
 * a preset is built: size() is its first guess, fitHeight() the measured one.
 *
 * Phones get no dock: the preset's windows stacked, one open at a time, the
 * data entry windows first (phoneOrder).
 *
 * Tested by `node tests/screen-layouts.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWScreenLayouts = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var VERSION = 1;
	var MAX_BYTES = 240000;
	var MAX_LAYOUTS = 20;
	var MAX_NAME = 40;

	// [window, where, relative to, size]: where is right | left | above | below | within (a tab);
	// size, optional, is the window's group's {height} or {width} in pixels once the preset is built.
	var PRESETS = [
		{
			id: 'engineer', label: 'Race engineer',
			steps: [
				['laps'],
				['boxes', 'above', 'laps', { height: 184 }],
				['timeline', 'below', 'boxes', { height: 84 }],
				['lap-clock', 'right', 'timeline'],
				['field', 'right', 'laps', { width: 560 }],
				['rivals', 'within', 'field'],
				['strategy', 'within', 'field'],
				['race-control', 'below', 'field', { height: 220 }],
				['flags', 'within', 'race-control'],
				['stops', 'within', 'race-control'],
				['cars-closing', 'within', 'race-control'],
				['pit-ghost', 'within', 'race-control'],
				['pit-cycle', 'within', 'race-control'],
				['battle', 'within', 'field'],
				['track-map', 'within', 'field'],
				['runs', 'within', 'laps'],
				['pressures', 'within', 'laps']
			]
		},
		{
			id: 'strategy', label: 'Strategy',
			steps: [
				['strategy'],
				['boxes', 'above', 'strategy', { height: 184 }],
				['timeline', 'below', 'boxes', { height: 84 }],
				['rivals', 'right', 'strategy', { width: 620 }],
				['field', 'within', 'rivals'],
				['battle', 'within', 'rivals'],
				['gap-evolution', 'within', 'rivals'],
				['head-to-head', 'within', 'rivals'],
				['fuel-plan', 'below', 'strategy'],
				['pit-ghost', 'within', 'fuel-plan'],
				['stints', 'within', 'fuel-plan'],
				['driver-report', 'within', 'fuel-plan'],
				['pit-cycle', 'within', 'fuel-plan'],
				['plan-numbers', 'within', 'fuel-plan'],
				['stats', 'within', 'fuel-plan'],
				['driver-rates', 'within', 'fuel-plan'],
				['laps', 'below', 'rivals'],
				['runs', 'within', 'laps']
			]
		},
		{
			id: 'timing', label: 'Timing',
			steps: [
				['field'],
				['boxes', 'above', 'field', { height: 184 }],
				['track-map', 'right', 'field', { width: 640 }],
				['race-control', 'below', 'track-map'],
				['field-map', 'within', 'track-map'],
				['crossing-order', 'within', 'race-control'],
				['flags', 'within', 'race-control'],
				['cars-closing', 'within', 'race-control'],
				['rivals', 'below', 'field'],
				['battle', 'within', 'rivals'],
				['gap-evolution', 'within', 'rivals'],
				['head-to-head', 'within', 'rivals'],
				['laps', 'within', 'rivals']
			]
		},
		{
			id: 'pressures', label: 'Mechanic: pressures', entryFirst: true,
			steps: [
				['pressures'],
				['tires', 'right', 'pressures', { width: 480 }],
				['stops', 'below', 'tires'],
				['runs', 'within', 'stops'],
				['laps', 'below', 'pressures']
			]
		},
		{
			id: 'fuel', label: 'Mechanic: fuel', entryFirst: true,
			steps: [
				['fuel-plan'],
				['driver-rates', 'right', 'fuel-plan'],
				['boxes', 'above', 'fuel-plan', { height: 184 }],
				['laps', 'below', 'fuel-plan'],
				['stops', 'below', 'driver-rates'],
				['stats', 'within', 'stops']
			]
		}
	];
	var DEFAULT = 'engineer';
	var FITS_CONTENT = ['boxes'];
	var MAX_CARDS = 16;
	var CARD_ID = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
	var MIN_FIT = 60;
	var WHERE = ['right', 'left', 'above', 'below', 'within'];

	function preset(id) {
		for (var i = 0; i < PRESETS.length; i++) { if (PRESETS[i].id === id) { return PRESETS[i]; } }
		return null;
	}

	/**
	 * A preset's steps for the windows this sheet has (`have`: window ids):
	 * [{id, where, ref}], where/ref null for the first window or one whose
	 * reference isn't open (it goes beside the last window opened).
	 */
	function plan(presetId, have) {
		var p = preset(presetId) || preset(DEFAULT);
		var open = [];
		var out = [];
		p.steps.forEach(function (s) {
			if (have.indexOf(s[0]) < 0 || open.indexOf(s[0]) >= 0) { return; }
			var ref = s[2] && open.indexOf(s[2]) >= 0 ? s[2] : null;
			out.push({ id: s[0], where: ref ? s[1] : (open.length ? 'within' : null), ref: ref || (open.length ? open[open.length - 1] : null) });
			open.push(s[0]);
		});
		return out;
	}

	/** The size a preset gives a window's group ({height} or {width} in px), or null. */
	function size(presetId, id) {
		var p = preset(presetId) || preset(DEFAULT);
		for (var i = 0; i < p.steps.length; i++) { if (p.steps[i][0] === id) { return p.steps[i][3] || null; } }
		return null;
	}

	/** Does a preset's size for this window give way to the height of what it shows? */
	function fitsContent(id) { return FITS_CONTENT.indexOf(id) >= 0; }

	/**
	 * The height a docked window needs: its content plus the chrome around it
	 * (tab bar, padding), never over maxPx (when given) so a tall one scrolls
	 * instead of taking the dock, never under a few rows.
	 */
	function fitHeight(contentPx, chromePx, maxPx) {
		var h = Math.ceil(contentPx + chromePx);
		if (maxPx > 0 && h > maxPx) { h = Math.floor(maxPx); }
		return Math.max(MIN_FIT, h);
	}
	/** Is the window's height far enough from the wanted one to be worth setting? */
	function needsFit(currentPx, wantedPx) { return !(Math.abs(currentPx - wantedPx) <= 2); }

	/** A saved card list as a list of ids: strings that look like ids, each once, at most 16; null when it is not a list. */
	function cardIds(list) {
		if (!Array.isArray(list)) { return null; }
		var out = [];
		list.forEach(function (id) { if (typeof id === 'string' && CARD_ID.test(id) && out.indexOf(id) < 0 && out.length < MAX_CARDS) { out.push(id); } });
		return out;
	}

	/**
	 * Where a window is, in words: info is { open, location: grid|floating|popout|edge, others: [titles of the windows
	 * sharing its tab bar], collapsed }. A window that is not open is "closed".
	 */
	function whereText(info) {
		if (!info || !info.open) { return 'closed'; }
		var out = { floating: 'floating', popout: 'popped out', edge: 'at the edge' }[info.location] || 'docked';
		var others = info.others || [];
		if (others.length) {
			var named = others.slice(0, 2).join(', ') + (others.length > 2 ? ' +' + (others.length - 2) : '');
			out = (info.location === 'grid' || !info.location ? '' : out + ', ') + 'tab with ' + named;
		}
		return out + (info.collapsed ? ', collapsed' : '');
	}

	// What an empty window says: where its data comes from, and what fills it. [text, button label, action]:
	// the action is a window to open ('laps') or a link ('/garage').
	var EMPTY = {
		boxes: ['Fills in from the sheet\'s laps and plan: add the first lap in the Lap list.', 'Open Lap list', 'laps'],
		timeline: ['Draws from the plan\'s race length and the laps in the Lap list.', 'Open Lap list', 'laps'],
		'lap-clock': ['Follows the car round the lap once the sheet has a lap and the track has a map.', 'Open Lap list', 'laps'],
		laps: ['Add laps with the entry form: a lap time, then a stop when the car pits.'],
		tires: ['Starting tires are set here; the tires themselves come from the Garage.', 'Open the Garage', '/garage'],
		runs: ['Fills from the runs recorded in the Lap list (the laps between stops).', 'Open Lap list', 'laps'],
		'fuel-plan': ['Fills in from the plan\'s fuel figures and the laps in the Lap list.', 'Open Lap list', 'laps'],
		pressures: ['Fills from the tire pressures entered with each stop in the Lap list.', 'Open Lap list', 'laps'],
		stops: ['Fills when a pit stop is logged: add the stop in the Lap list.', 'Open Lap list', 'laps'],
		flags: ['Fills as flags are set: use the flag button in the strip above, or live timing.'],
		stats: ['Fills from the laps and drivers in the Lap list.', 'Open Lap list', 'laps'],
		'plan-numbers': ['Fills from the plan\'s settings (race length, fuel, rates).'],
		'driver-rates': ['Fills from the event roster: add drivers on the event\'s Roster tab.'],
		strategy: ['Fills from the laps, the field and the plan once the race is running.'],
		rivals: ['Fills from live timing (Race Monitor or Red Mist) when a session is on.'],
		'track-map': ['Fills from the track\'s map and live timing: set the track on the event.'],
		field: ['Fills from live timing (Race Monitor or Red Mist) when a session is on; turn it on with the Live timing light above.'],
		'race-control': ['Fills from live timing (Race Monitor or Red Mist) when a session is on.'],
		battle: ['Fills from live timing: cars close to ours in class, once a session is on.'],
		'gap-evolution': ['Fills from live timing: the gap to the cars around us, lap by lap, once a session is on.'],
		'head-to-head': ['Fills from live timing and the Lap list: ours against the focus car, once both have laps.', 'Open Lap list', 'laps'],
		stints: ['Fills from the stops in the Lap list and live timing.', 'Open Lap list', 'laps'],
		'pit-cycle': ['Fills from live timing: when each car last pitted and when it is due, once a session is on.'],
		'cars-closing': ['Fills from live timing: cars gaining on ours, once a session is on.'],
		'pit-ghost': ['Fills from live timing and the plan: where our stop would put us in the field, once a session is on.'],
		'field-map': ['Fills from live timing positions and the track\'s map: set the track on the event.'],
		'crossing-order': ['Fills from live timing: the order cars cross the line, once a session is on.'],
		'driver-report': ['Fills from the laps and drivers in the Lap list.', 'Open Lap list', 'laps']
	};
	/** The empty-state words for a window, { text, label, action }, or null for one that has none. */
	function empty(id) {
		var e = EMPTY[id];
		return e ? { text: e[0], label: e[1] || '', action: e[2] || '' } : null;
	}

	/** The windows a phone shows for a preset, entry windows first, then the preset's order. */
	function phoneOrder(presetId, have, entryIds) {
		var ids = plan(presetId, have).map(function (s) { return s.id; });
		var entry = ids.filter(function (id) { return entryIds.indexOf(id) >= 0; });
		return entry.concat(ids.filter(function (id) { return entryIds.indexOf(id) < 0; }));
	}

	// ── Named layouts ──────────────────────────────────────────────────────
	// A person's own layouts sit beside the built-in presets: prefs.layouts is a list of {id, name, base, dock, cards?,
	// columns?, summarySized?}, base the preset it rebuilds from; prefs.mine is the person's own version of a built-in
	// preset, {preset id: {dock, cards?, columns?, summarySized?}}. Either stores what "Save" took of the arrangement.
	var LAYOUT_ID = /^u[0-9]{1,6}$/;
	var COLUMN_KEY = /^[A-Za-z][A-Za-z0-9]{0,23}$/;
	function isDock(d) { return !!d && typeof d === 'object' && !!d.grid && typeof d.grid === 'object' && !!d.panels && typeof d.panels === 'object'; }
	/** A saved arrangement's extras (cards, columns, the Summary's hand-set height), or the arrangement without them. */
	function cleanArrangement(e) {
		if (!e || typeof e !== 'object' || !isDock(e.dock)) { return null; }
		var out = { dock: e.dock };
		var cards = cardIds(e.cards);
		if (cards) { out.cards = cards; }
		if (e.columns && typeof e.columns === 'object' && !Array.isArray(e.columns)) {
			var cols = {};
			Object.keys(e.columns).slice(0, 8).forEach(function (w) {
				var list = Array.isArray(e.columns[w]) ? e.columns[w].filter(function (k, i, a) { return typeof k === 'string' && COLUMN_KEY.test(k) && a.indexOf(k) === i; }).slice(0, 40) : [];
				if (/^[a-z][a-z0-9-]{0,31}$/.test(w) && list.length) { cols[w] = list; }
			});
			if (Object.keys(cols).length) { out.columns = cols; }
		}
		if (e.summarySized === true) { out.summarySized = true; }
		return out;
	}
	/** The name as it will be kept (trimmed, one line), or '' when it will not do. */
	function cleanName(name) {
		var n = typeof name === 'string' ? name.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
		return n.length >= 1 && n.length <= MAX_NAME ? n : '';
	}
	/** Why a name cannot be used for a layout (blank, too long, taken by a built-in or another layout), or '' when it can. */
	function nameProblem(name, layouts, exceptId) {
		var n = cleanName(name);
		if (!n) { return 'Give it a name of 1 to ' + MAX_NAME + ' characters.'; }
		var low = n.toLowerCase();
		var taken = PRESETS.some(function (p) { return p.label.toLowerCase() === low; }) || (layouts || []).some(function (l) { return l.id !== exceptId && l.name.toLowerCase() === low; });
		return taken ? 'There is already a layout called "' + n + '".' : '';
	}
	function nextLayoutId(layouts) {
		var n = 1;
		while ((layouts || []).some(function (l) { return l.id === 'u' + n; })) { n++; }
		return 'u' + n;
	}
	/** The preset a layout id builds from: itself for a built-in, its base for one of the person's own. */
	function baseOf(layouts, id) {
		if (preset(id)) { return id; }
		var l = (layouts || []).filter(function (x) { return x.id === id; })[0];
		return l && preset(l.base) ? l.base : DEFAULT;
	}
	/** The layout choices in order: the built-in presets, then the person's own. */
	function choices(layouts) {
		return PRESETS.map(function (p) { return { id: p.id, label: p.label, own: false }; })
			.concat((layouts || []).map(function (l) { return { id: l.id, label: l.name, own: true }; }));
	}
	/**
	 * Are two docks the same arrangement? Windows, tab order and nesting must match, and each part's share of its row or
	 * column within a few percent (dockview rounds sizes when a layout is restored in a window of another size).
	 */
	function sameLayout(a, b) {
		if (!isDock(a) || !isDock(b)) { return false; }
		var TOL = 0.03;
		var shares = function (kids) {
			var total = kids.reduce(function (n, k) { return n + (k.size || 0); }, 0) || 1;
			return kids.map(function (k) { return (k.size || 0) / total; });
		};
		function same(x, y) {
			if (!x || !y || x.type !== y.type) { return false; }
			if (x.type === 'leaf') { return JSON.stringify((x.data && x.data.views) || []) === JSON.stringify((y.data && y.data.views) || []); }
			var xs = x.data || [], ys = y.data || [];
			if (xs.length !== ys.length) { return false; }
			var sx = shares(xs), sy = shares(ys);
			return xs.every(function (k, i) { return Math.abs(sx[i] - sy[i]) <= TOL && same(k, ys[i]); });
		}
		var ga = a.grid, gb = b.grid;
		return ga.orientation === gb.orientation && same(ga.root, gb.root)
			&& ((a.floatingGroups || []).length === (b.floatingGroups || []).length) && ((a.popoutGroups || []).length === (b.popoutGroups || []).length);
	}

	/**
	 * A fingerprint of a built-in preset's definition (its steps), 8 hex digits. A saved arrangement keeps the one of the
	 * preset it was last in step with, so a changed definition shows up as a different value.
	 */
	function presetHash(id) {
		var p = preset(id);
		if (!p) { return ''; }
		var s = JSON.stringify(p.steps), h = 0x811c9dc5;
		for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
		return ('00000000' + h.toString(16)).slice(-8);
	}

	/** The built-in preset that changed since this arrangement was kept, {id, label}, or null. hasSaved: the person has an arrangement of it. */
	function updatedPreset(doc, id, hasSaved) {
		var p = hasSaved && doc ? preset(id) : null;
		var seen = p && doc.built ? doc.built[id] : null;
		return p && seen && seen !== presetHash(id) ? { id: id, label: p.label } : null;
	}

	/** The built map with this preset marked as up to date (a new object; the doc is not changed). */
	function stamped(built, id) {
		var out = Object.assign({}, built || {});
		if (preset(id)) { out[id] = presetHash(id); }
		return out;
	}

	/** The saved document as the screen uses it, or a fresh one when it is missing, of another version or broken. */
	function read(doc) {
		var fresh = { v: VERSION, active: DEFAULT, docks: {}, compact: false };
		if (!doc || typeof doc !== 'object' || doc.v !== VERSION) { return fresh; }
		var out = { v: VERSION, active: DEFAULT, docks: {}, compact: doc.compact === true };
		// The person's own layouts, and their own versions of the built-in ones.
		var layouts = [];
		if (Array.isArray(doc.layouts)) {
			doc.layouts.slice(0, MAX_LAYOUTS).forEach(function (l) {
				var arr = l && typeof l === 'object' ? cleanArrangement(l) : null;
				var name = l ? cleanName(l.name) : '';
				if (arr && name && LAYOUT_ID.test(l.id) && preset(l.base) && !layouts.some(function (x) { return x.id === l.id || x.name.toLowerCase() === name.toLowerCase(); })) {
					layouts.push(Object.assign({ id: l.id, name: name, base: l.base }, arr));
				}
			});
		}
		if (layouts.length) { out.layouts = layouts; }
		if (doc.mine && typeof doc.mine === 'object' && !Array.isArray(doc.mine)) {
			var mine = {};
			Object.keys(doc.mine).forEach(function (k) { var arr = preset(k) ? cleanArrangement(doc.mine[k]) : null; if (arr) { mine[k] = arr; } });
			if (Object.keys(mine).length) { out.mine = mine; }
		}
		// The built-in presets' definitions as they were when this person's arrangements were last in step with them.
		if (doc.built && typeof doc.built === 'object' && !Array.isArray(doc.built)) {
			var built = {};
			Object.keys(doc.built).forEach(function (k) { if (preset(k) && typeof doc.built[k] === 'string' && /^[0-9a-f]{8}$/.test(doc.built[k])) { built[k] = doc.built[k]; } });
			if (Object.keys(built).length) { out.built = built; }
		}
		var known = function (k) { return !!preset(k) || layouts.some(function (l) { return l.id === k; }); };
		out.active = known(doc.active) ? doc.active : DEFAULT;
		var cards = cardIds(doc.cards);
		if (cards) { out.cards = cards; }
		// The cards this person's saved list has been brought up to date with (sheet-layout.js withNewCards).
		var seen = cardIds(doc.cardsSeen);
		if (seen) { out.cardsSeen = seen; }
		// The lap table columns each window hides: { window id: [column keys] }.
		if (doc.columns && typeof doc.columns === 'object' && !Array.isArray(doc.columns)) {
			var cols = {};
			Object.keys(doc.columns).slice(0, 8).forEach(function (w) {
				var list = Array.isArray(doc.columns[w]) ? doc.columns[w].filter(function (k, i, a) { return typeof k === 'string' && /^[A-Za-z][A-Za-z0-9]{0,23}$/.test(k) && a.indexOf(k) === i; }).slice(0, 40) : [];
				if (/^[a-z][a-z0-9-]{0,31}$/.test(w) && list.length) { cols[w] = list; }
			});
			if (Object.keys(cols).length) { out.columns = cols; }
		}
		// Each window's own comparison set: { window id: near | class | field | list | none } (absent: follows the header).
		if (doc.vs && typeof doc.vs === 'object' && !Array.isArray(doc.vs)) {
			var vs = {};
			Object.keys(doc.vs).slice(0, 24).forEach(function (w) {
				if (/^[a-z][a-z0-9-]{0,31}$/.test(w) && ['near', 'class', 'field', 'list', 'none'].indexOf(doc.vs[w]) >= 0) { vs[w] = doc.vs[w]; }
			});
			if (Object.keys(vs).length) { out.vs = vs; }
		}
		// Layouts whose Summary height was set by hand: it keeps that height, whatever its cards need.
		if (Array.isArray(doc.sized)) {
			var sized = doc.sized.filter(function (k, i) { return typeof k === 'string' && known(k) && doc.sized.indexOf(k) === i; });
			if (sized.length) { out.sized = sized; }
		}
		// The focus car and comparison set ride along; screen-focus.js reads them.
		if (doc.focus && typeof doc.focus === 'object') { out.focus = doc.focus; }
		// So do the windows' extra picks per event; extra-picks.js reads them.
		if (doc.picks && typeof doc.picks === 'object') { out.picks = doc.picks; }
		if (doc.docks && typeof doc.docks === 'object') {
			Object.keys(doc.docks).forEach(function (k) {
				var d = doc.docks[k];
				if (known(k) && isDock(d)) { out.docks[k] = d; }
			});
		}
		return out;
	}

	/** Under the server's size cap? A dock too big to keep is dropped, the active one last. */
	function fit(doc) {
		var out = JSON.parse(JSON.stringify(doc));
		var size = function () { return JSON.stringify(out).length; };
		Object.keys(out.docks).filter(function (k) { return k !== out.active; }).forEach(function (k) {
			if (size() > MAX_BYTES) { delete out.docks[k]; }
		});
		if (size() > MAX_BYTES) { delete out.docks[out.active]; }
		return out;
	}

	/** The windows open in a saved dock (its panels), for checking it against this sheet. */
	function dockWindows(dock) {
		return dock && dock.panels ? Object.keys(dock.panels).map(function (k) { return dock.panels[k].contentComponent || k; }) : [];
	}

	/**
	 * A saved dock as it can be restored: pop-out windows come back as
	 * floating ones in this window, since a browser opens a window only on a
	 * click. The person pops them out again.
	 */
	function restorable(dock) {
		if (!dock || !dock.popoutGroups || !dock.popoutGroups.length) { return dock || null; }
		var out = JSON.parse(JSON.stringify(dock));
		out.floatingGroups = (out.floatingGroups || []).concat(out.popoutGroups.map(function (g, i) {
			var at = 60 + 30 * (i + 1);
			var pos = g.position || {};
			return { data: g.data, position: { top: at, left: at, width: Math.min(pos.width || 600, 900), height: Math.min(pos.height || 400, 700) } };
		}));
		delete out.popoutGroups;
		return out;
	}

	// How tall a window wants to be when it gets a row of its own. Short strips have a natural height (px) and a floor;
	// everything not listed (tables, maps, long lists) fills what it is given. The Summary measures itself (FITS_CONTENT).
	var NATURAL = { timeline: { height: 90, min: 60 }, 'lap-clock': { height: 90, min: 60 } };
	var MAX_SHARE = 0.6;   // a new row or column never takes more of the dock than this
	var SIDE_SHARE = 1 / 3;
	var MIN_SIDE = 240;

	/**
	 * The size a group should be given when it is split off by a drop: ids are the windows it holds, dir is where it went
	 * (above | below | left | right), dock the dock's {width, height}. {height, min} or {width} in px (min: the least the group may be made, which dockview would otherwise hold at 100), or null to leave the
	 * size dockview chose. A row is as tall as the tallest natural height among its windows, and a window that fills
	 * keeps its half; a column of fill windows takes a third of the dock's width.
	 */
	function landing(ids, dir, dock) {
		var vertical = dir === 'above' || dir === 'below';
		if (vertical) {
			var want = 0;
			for (var i = 0; i < ids.length; i++) {
				var n = NATURAL[ids[i]];
				if (!n) { return null; }
				want = Math.max(want, n.height);
			}
			if (!want) { return null; }
			var min = Math.max.apply(null, ids.map(function (id) { return NATURAL[id].min; }));
			return { height: Math.max(Math.min(want, Math.round(dock.height * MAX_SHARE)), min), min: min };
		}
		return { width: Math.max(MIN_SIDE, Math.min(Math.round(dock.width * SIDE_SHARE), Math.round(dock.width * MAX_SHARE))) };
	}

	return {
		landing: landing, NATURAL: NATURAL, presetHash: presetHash, updatedPreset: updatedPreset, stamped: stamped,
		MAX_LAYOUTS: MAX_LAYOUTS, MAX_NAME: MAX_NAME, cleanName: cleanName, nameProblem: nameProblem, nextLayoutId: nextLayoutId, baseOf: baseOf, choices: choices, sameLayout: sameLayout,
		VERSION: VERSION, restorable: restorable, MAX_BYTES: MAX_BYTES, PRESETS: PRESETS, DEFAULT: DEFAULT, WHERE: WHERE,
		preset: preset, plan: plan, size: size, fitsContent: fitsContent, empty: empty, whereText: whereText, fitHeight: fitHeight, needsFit: needsFit, cardIds: cardIds, phoneOrder: phoneOrder, read: read, fit: fit, dockWindows: dockWindows
	};
});
