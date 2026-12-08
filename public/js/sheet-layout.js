/*
 * sheet-layout.js: which parts of the run sheet this person sees.
 *
 * A layout is a preset (Focused, Dense) or a custom set of show/hide choices
 * for the header boxes, the timeline and lap clock, the panels below the lap
 * table and the lap table's columns. It is saved to the login (GET/POST
 * /me/prefs/sheet-layout, src/UserPrefs.php) so it follows the person across
 * devices. Hiding is CSS only (one generated <style>), so every box, panel and
 * column still draws and updates, and the entry form and the inline editors
 * keep working; strategy.js asks visibleKeys() for the cells Tab may visit.
 *
 * The header boxes (the Summary window on the control screen) also have an
 * order: vis.boxOrder lists every box key, shown or not, and the readout's
 * boxes are laid out in it. The control screen keeps its own shown-and-ordered
 * list (withCards / shownCards, user_prefs "sheet-screen"); both pages use the
 * same rule and the same list editor (cardsEditor).
 *
 * The presets are the PRESETS object below: edit the lists to change them.
 * The Gaps box (class position, gap ahead and behind, trend) reads the live
 * Race Monitor session that field-timing.js keeps (window.RWField): no second
 * socket. The pure parts are tested by `node tests/sheet-layout.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWLayout = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	// ── What can be shown or hidden ─────────────────────────────────────────
	// [key, label, CSS selector of what hides]
	var BOXES = [
		['race', 'Race', '#readout > .pn.race'],
		['stops', 'Stops', '#readout > .pn.stops'],
		['fuel', 'Fuel', '#readout > .pn.fuel'],
		['drv', 'Driver', '#readout > .pn.drv'],
		['pace', 'Pace', '#readout > .pn.pace'],
		['tires', 'Tires', '#readout > .pn.tires'],
		['gaps', 'Gaps', '#readout > .pn.gaps']
	];
	var TOGGLES = [
		['timeline', 'Timeline', '#race-bar'],
		['lapClock', 'Lap clock line', '#lap-clock']
	];
	// Choices that change how something draws rather than hiding it, so they add no CSS.
	var BEHAVIOURS = [
		['lapSectors', 'Lap timeline sectors']
	];
	var PANELS = [
		['fuelPlan', 'Fuel plan', '#fuel-plan'],
		['pressures', 'Tire pressures', '#tire-pressures'],
		['stopsLog', 'Stops', '#stops-log'],
		['field', 'Field (live timing)', '#field-timing'],
		['raceControl', 'Race control', '#race-control'],
		['flags', 'Flags & incidents', '#flag-log'],
		['stats', 'Stats', '.race-stats'],
		// The other plan-details panels have their own entries.
		['planNumbers', 'Plan numbers', 'details.plan-details:not(#driver-rates):not(.strategy-panel):not(.rivals-panel):not(#track-map)'],
		['driverRates', 'Driver fuel rates', '#driver-rates'],
		['strategy', 'Strategy', '#strategy-panel'],
		// Rivals is its own panel, or a section inside Strategy (#strategy-rivals and its heading) when that panel is on the page.
		['rivals', 'Rivals', '.rivals-panel, #strategy-rivals-h, #strategy-rivals'],
		['trackMap', 'Track map', '#track-map']
	];
	// The keys of strategy.js's COL table, in table order: [key, label, group]. A group is what the column chips and the
	// header menu show and hide together (COLUMN_GROUPS); 'always' columns are never hidden.
	var COLUMNS = [
		['lap', 'Lap', 'always'], ['incl', 'Incl.', 'stint'], ['driver', 'Driver', 'always'], ['flag', 'Flag', 'always'],
		['lapTime', 'Lap time', 'always'], ['deltaBest', 'Δ best', 'pace'],
		['sinceStop', 'Since stop', 'stint'], ['added', 'Added', 'fuel'], ['fuelLeft', 'Fuel left', 'fuel'], ['usedEst', 'Used est', 'fuel'],
		['usedDash', 'Used dash', 'fuel'], ['lapsToRes', 'Laps to res.', 'fuel'], ['timeToRes', 'Time to res.', 'fuel'],
		['jugsToFull', 'Jugs to full', 'refuel'], ['secsToFull', 'Secs to full', 'refuel'],
		['avgGreen', 'Avg green', 'pace'], ['elapsed', 'Elapsed', 'race'], ['timeLeft', 'Time left', 'race'], ['lapsToGo', 'Laps to go', 'race'],
		['maxLaps', 'Max laps', 'race'], ['stopsLeft', 'Stops left', 'race'], ['jugsToEnd', 'Jugs to end', 'refuel'],
		['stint', 'Stint', 'stint'], ['tires', 'Tires', 'stint'], ['stop', 'Stop', 'stint'], ['notes', 'Notes', 'notes']
	];
	var ALWAYS = 'always';
	// The groups that can be shown or hidden as one: [id, label].
	var COLUMN_GROUPS = [['pace', 'Pace'], ['fuel', 'Fuel'], ['refuel', 'Refuel'], ['race', 'Race'], ['stint', 'Stint'], ['notes', 'Notes']];

	function keys(list) { return list.map(function (x) { return x[0]; }); }
	var BOX_KEYS = keys(BOXES);
	// Boxes added after the first release, and the box each one follows: a saved order or card list that has never
	// heard of one gets it there (once), rather than at the end.
	var BOX_ADDED = { tires: 'pace' };

	/** A box order: the known keys of a list, each once, then the ones it lacks in the default order. */
	function normOrder(list) {
		var out = [];
		(Array.isArray(list) ? list : []).forEach(function (k) { if (BOX_KEYS.indexOf(k) >= 0 && out.indexOf(k) < 0) { out.push(k); } });
		BOX_KEYS.forEach(function (k) {
			if (out.indexOf(k) >= 0) { return; }
			var after = BOX_ADDED[k] ? out.indexOf(BOX_ADDED[k]) : -1;
			if (after >= 0) { out.splice(after + 1, 0, k); } else { out.push(k); }
		});
		return out;
	}
	/**
	 * A saved card list (the ids shown, in order) brought up to date with the boxes added since the person last saved:
	 * seen is the ids that save knew of (none recorded: every box that existed at first). Each unseen box that is not in
	 * the list goes after the box it follows, once; the result's seen is every box.
	 */
	function withNewCards(list, seen) {
		var known = Array.isArray(seen) ? seen : BOX_KEYS.filter(function (k) { return !BOX_ADDED[k]; });
		var out = Array.isArray(list) ? list.slice() : [];
		BOX_KEYS.forEach(function (k) {
			if (known.indexOf(k) >= 0 || out.indexOf(k) >= 0) { return; }
			var after = BOX_ADDED[k] ? out.indexOf(BOX_ADDED[k]) : -1;
			if (after >= 0) { out.splice(after + 1, 0, k); }
		});
		return { cards: out, seen: BOX_KEYS.slice() };
	}

	// ── The presets: the lists are what is SHOWN ────────────────────────────
	var PRESETS = {
		dense: {
			label: 'Dense',
			boxes: keys(BOXES), timeline: true, lapClock: true, lapSectors: true, panels: keys(PANELS), columns: keys(COLUMNS)
		},
		focused: {
			label: 'Focused',
			boxes: ['race', 'stops', 'fuel', 'drv'], timeline: true, lapClock: true, lapSectors: true, panels: ['strategy'],
			columns: ['lap', 'driver', 'flag', 'lapTime', 'fuelLeft', 'lapsToRes', 'notes']
		}
	};
	var DEFAULT_PRESET = 'dense';

	function mapOf(allKeys, shown) {
		var out = {};
		allKeys.forEach(function (k) { out[k] = shown.indexOf(k) >= 0; });
		return out;
	}
	function expand(p) {
		return {
			boxes: mapOf(BOX_KEYS, p.boxes), boxOrder: BOX_KEYS.slice(), timeline: !!p.timeline, lapClock: !!p.lapClock, lapSectors: p.lapSectors !== false,
			panels: mapOf(keys(PANELS), p.panels), columns: mapOf(keys(COLUMNS), p.columns)
		};
	}
	function overlay(base, saved) {
		['boxes', 'panels', 'columns'].forEach(function (g) {
			var m = saved && saved[g];
			if (!m || typeof m !== 'object') { return; }
			Object.keys(base[g]).forEach(function (k) { if (typeof m[k] === 'boolean') { base[g][k] = m[k]; } });
		});
		if (saved && Array.isArray(saved.boxOrder)) { base.boxOrder = normOrder(saved.boxOrder); }
		['timeline', 'lapClock', 'lapSectors'].forEach(function (k) { if (saved && typeof saved[k] === 'boolean') { base[k] = saved[k]; } });
		return base;
	}

	/**
	 * What to show for a saved layout (or null: none saved). preset says which
	 * set it is: a named one, or 'custom' (the Dense set with the saved
	 * choices over it). With nothing saved every device gets Dense, the sheet
	 * as it always was.
	 */
	function resolve(saved) {
		var name;
		if (saved && typeof saved === 'object') {
			name = saved.preset === 'custom' || PRESETS[saved.preset] ? saved.preset : DEFAULT_PRESET;
		} else {
			name = DEFAULT_PRESET;
		}
		var vis = expand(PRESETS[name === 'custom' ? DEFAULT_PRESET : name]);
		if (name === 'custom') { overlay(vis, saved); }
		vis.preset = name;
		return vis;
	}

	/** The document to save for a visibility: just the name for a preset, everything for custom. */
	function toSaved(vis) {
		if (vis.preset !== 'custom') { return { preset: vis.preset }; }
		return { preset: 'custom', boxes: vis.boxes, boxOrder: vis.boxOrder, timeline: vis.timeline, lapClock: vis.lapClock, lapSectors: vis.lapSectors, panels: vis.panels, columns: vis.columns };
	}

	/** One choice changed: the result is a custom layout. group is boxes, panels, columns, or 'flag' for timeline/lapClock. */
	function toggle(vis, group, key, on) {
		var out = JSON.parse(JSON.stringify(vis));
		out.preset = 'custom';
		if (group === 'flag') { out[key] = !!on; } else if (out[group] && key in out[group]) { out[group][key] = !!on; }
		return out;
	}

	// ── The lap table's columns: groups, and the rules the chips and menus share ─────────
	/** A column's group id, or null for a key that is not in COLUMNS. */
	function groupOf(key) {
		for (var i = 0; i < COLUMNS.length; i++) { if (COLUMNS[i][0] === key) { return COLUMNS[i][2]; } }
		return null;
	}
	/** The keys of a group, in table order; present (a list of keys, optional) limits them to the columns the table has now. */
	function groupKeys(group, present) {
		return COLUMNS.filter(function (c) { return c[2] === group && (!present || present.indexOf(c[0]) >= 0); }).map(function (c) { return c[0]; });
	}
	/** Can this column be hidden? */
	function hideable(key) { var g = groupOf(key); return !!g && g !== ALWAYS; }
	/** 'all', 'some' or 'none' of a group's columns showing. */
	function groupState(columns, group, present) {
		var ks = groupKeys(group, present);
		var on = ks.filter(function (k) { return columns[k] !== false; }).length;
		return !ks.length || on === ks.length ? 'all' : on ? 'some' : 'none';
	}
	function withColumn(columns, key, on) {
		var out = JSON.parse(JSON.stringify(columns));
		if (hideable(key)) { out[key] = !!on; }
		return out;
	}
	function setGroup(columns, group, on, present) {
		var out = JSON.parse(JSON.stringify(columns));
		groupKeys(group, present).forEach(function (k) { out[k] = !!on; });
		return out;
	}
	/** Only this group (and the always-shown columns) showing. */
	function onlyGroup(columns, group) {
		var out = JSON.parse(JSON.stringify(columns));
		COLUMNS.forEach(function (c) { out[c[0]] = c[2] === ALWAYS || c[2] === group; });
		return out;
	}
	function showAllColumns(columns) { return setAll(columns, true); }
	function setAll(columns, on) {
		var out = JSON.parse(JSON.stringify(columns));
		COLUMNS.forEach(function (c) { out[c[0]] = on || c[2] === ALWAYS; });
		return out;
	}
	/** The keys of the columns that are hidden, in table order (what the control screen saves). */
	function hiddenColumns(columns) {
		return COLUMNS.filter(function (c) { return c[2] !== ALWAYS && columns[c[0]] === false; }).map(function (c) { return c[0]; });
	}
	/** A columns map with exactly these keys hidden; unknown and always-shown keys are ignored. */
	function columnsHiding(list) {
		var out = {};
		COLUMNS.forEach(function (c) { out[c[0]] = !(c[2] !== ALWAYS && Array.isArray(list) && list.indexOf(c[0]) >= 0); });
		return out;
	}
	/**
	 * Where columns are hidden in the header: order is the table's keys left to right (null for a column with no key, a
	 * logger channel, always shown). Each run of hidden keys sits after the visible column before it: [{ after, keys }].
	 */
	function hiddenRuns(order, columns) {
		var runs = [], last = null, cur = null;
		order.forEach(function (k) {
			var hidden = !!k && hideable(k) && columns[k] === false;
			if (hidden) {
				if (!cur && last !== null) { cur = { after: last, keys: [] }; runs.push(cur); }
				if (cur) { cur.keys.push(k); }
			} else {
				cur = null;
				if (k) { last = k; }
			}
		});
		return runs;
	}

	// ── The header boxes as a list: order and visibility ────────────────────
	/** Every box in its order: [{ key, label, on }]. */
	function cards(vis) {
		return normOrder(vis.boxOrder).map(function (k) {
			var b = BOXES[BOX_KEYS.indexOf(k)];
			return { key: k, label: b[1], on: !!vis.boxes[k] };
		});
	}
	/** The keys of the boxes showing, in order. */
	function shownCards(vis) {
		return cards(vis).filter(function (c) { return c.on; }).map(function (c) { return c.key; });
	}
	/** A custom layout whose boxes are exactly these, in this order (keys this page doesn't know are dropped), the others hidden. */
	function withCards(vis, shown) {
		var out = JSON.parse(JSON.stringify(vis));
		var order = normOrder(shown);
		out.preset = 'custom';
		out.boxOrder = order;
		out.boxes = mapOf(BOX_KEYS, order.filter(function (k) { return Array.isArray(shown) && shown.indexOf(k) >= 0; }));
		return out;
	}
	/** A custom layout from an edited card list (every box, in its order, shown or not). */
	function withCardList(vis, list) {
		var out = JSON.parse(JSON.stringify(vis));
		out.preset = 'custom';
		out.boxOrder = normOrder(list.map(function (c) { return c.key; }));
		out.boxes = mapOf(BOX_KEYS, list.filter(function (c) { return c.on; }).map(function (c) { return c.key; }));
		return out;
	}
	/** The list with one card moved up (delta -1) or down (1); unchanged at the ends. */
	function moveCard(list, key, delta) {
		var out = list.slice();
		var i = out.map(function (c) { return c.key; }).indexOf(key);
		var j = i + delta;
		if (i < 0 || j < 0 || j >= out.length) { return out; }
		var c = out.splice(i, 1)[0];
		out.splice(j, 0, c);
		return out;
	}
	/** The list with one card moved to just before another (before null: the end). */
	function dropCard(list, key, before) {
		var from = list.filter(function (c) { return c.key === key; })[0];
		if (!from || key === before) { return list; }
		var rest = list.filter(function (c) { return c.key !== key; });
		var at = before === null ? rest.length : rest.map(function (c) { return c.key; }).indexOf(before);
		if (at < 0) { at = rest.length; }
		rest.splice(at, 0, from);
		return rest;
	}
	/** The list with one card shown or hidden, in place. */
	function showCard(list, key, on) {
		return list.map(function (c) { return c.key === key ? { key: c.key, label: c.label, on: !!on } : c; });
	}

	/** Choosing "Custom" keeps what is on screen now and lets it be edited. */
	function asCustom(vis) {
		var out = JSON.parse(JSON.stringify(vis));
		out.preset = 'custom';
		return out;
	}

	/** A column with a key is hidden when its choice is false; other columns (logger channels) always show. */
	function columnShown(vis, key) { return !key || groupOf(key) === ALWAYS || vis.columns[key] !== false; }

	/** The keys Tab may visit: those whose column is showing. */
	function visibleKeys(vis, columnKeys) {
		return columnKeys.map(function (k) { return k && !columnShown(vis, k) ? null : k; });
	}

	function hiddenSelectors(vis) {
		var out = [];
		BOXES.forEach(function (b) { if (!vis.boxes[b[0]]) { out.push(b[2]); } });
		TOGGLES.forEach(function (t) { if (!vis[t[0]]) { out.push(t[2]); } });
		PANELS.forEach(function (p) { if (!vis.panels[p[0]]) { out.push(p[2]); } });
		COLUMNS.forEach(function (c) {
			if (!columnShown(vis, c[0])) { out.push('#sheet th[data-col="' + c[0] + '"]', '#sheet td[data-col="' + c[0] + '"]'); }
		});
		return out;
	}
	function cssFor(vis) {
		var sel = hiddenSelectors(vis);
		return sel.length ? sel.join(',\n') + ' { display: none !important; }' : '';
	}

	// The readout grid's column weights, per box, so the boxes left share the row as the full set did.
	var WEIGHTS = { race: 1, stops: 1.3, fuel: 1.15, drv: 0.9, gaps: 1.1, pace: 1, tires: 0.9 };
	/** grid-template-columns for the boxes that are showing, in their order, or '' when there are none. */
	function gridFor(vis, present) {
		var order = normOrder(vis.boxOrder);
		var cols = present.filter(function (k) { return vis.boxes[k]; })
			.sort(function (a, b) { return order.indexOf(a) - order.indexOf(b); }).map(function (k) { return 'minmax(0, ' + (WEIGHTS[k] || 1) + 'fr)'; });
		return cols.join(' ');
	}

	// ── The Gaps box: from the live session ─────────────────────────────────
	var TREND_MIN_MS = 50;   // under this a gap is neither closing nor growing

	function secs(ms) { return (Math.abs(ms) / 1000).toFixed(1); }

	function sideParts(x, isAhead, measured) {
		if (!x || !x.car) { return null; }
		var gapText = x.lapsApart ? Math.abs(x.lapsApart) + (Math.abs(x.lapsApart) === 1 ? ' lap' : ' laps') : (x.gapMs === null || x.gapMs === undefined ? '—' : secs(x.gapMs) + ' s');
		var trend = null;
		if (typeof x.closing === 'number' && !x.lapsApart) {
			var change = -x.closing;   // the gap's change per lap: negative when it is shrinking
			if (Math.abs(x.closing) < TREND_MIN_MS) {
				trend = { dir: 'steady', perLapMs: 0, text: 'steady', tone: '', laps: measured };
			} else {
				var closing = x.closing > 0;
				trend = {
					dir: closing ? 'closing' : 'away',
					perLapMs: Math.round(change),
					text: (closing ? 'closing ' : 'away ') + (change > 0 ? '+' : '−') + secs(change) + ' s/lap',
					// Closing on the car ahead is good; the car behind closing on us is not.
					tone: closing === isAhead ? 'good' : 'bad',
					laps: measured
				};
			}
		}
		return { number: String(x.car.number), name: x.car.name || '', gapText: gapText, lapsApart: x.lapsApart || 0, gapMs: x.gapMs, trend: trend };
	}

	/**
	 * What the Gaps box says, from RMonitor (R), the field-timing read-out
	 * ({ session, car, live, stale }) and nothing else. Never throws: anything
	 * missing or odd is { state: 'none' }.
	 */
	function gapsParts(R, info) {
		try {
			if (!R || !info || !info.live || !info.session || !info.car) { return { state: 'none', text: 'No live timing' }; }
			var a = R.around(info.session, info.car);
			if (!a) { return { state: 'none', text: 'No live timing' }; }
			var measured = function (x) {
				var t = x && x.car ? R.trend(a.us, x.car) : null;
				return t ? t.lapsMeasured : 0;
			};
			return {
				state: 'live', stale: !!info.stale, position: a.classPosition, size: a.classSize,
				ahead: sideParts(a.ahead, true, measured(a.ahead)), behind: sideParts(a.behind, false, measured(a.behind))
			};
		} catch (e) {
			return { state: 'none', text: 'No live timing' };
		}
	}

	// Which Tire pressures sections this person has opened or folded:
	// {sheet id: {section: open}}, the newest sheets and sections kept.
	var FOLD_MAX_SHEETS = 8, FOLD_MAX_SECTIONS = 16;
	function foldGet(folds, planId, key) {
		var m = folds && folds[planId];
		return m && typeof m[key] === 'boolean' ? m[key] : undefined;
	}
	function foldSet(folds, planId, key, open) {
		var out = {};
		var old = (folds && folds[planId]) || {};
		Object.keys(folds || {}).forEach(function (p) { if (p !== planId) { out[p] = folds[p]; } });
		var m = {};
		Object.keys(old).forEach(function (k) { if (k !== key) { m[k] = old[k]; } });
		m[key] = !!open;
		var ks = Object.keys(m);
		while (ks.length > FOLD_MAX_SECTIONS) { delete m[ks.shift()]; }
		out[planId] = m;
		var ps = Object.keys(out);
		while (ps.length > FOLD_MAX_SHEETS) { delete out[ps.shift()]; }
		return out;
	}
	/** Forget this sheet's sections whose name starts with prefix. */
	function foldClear(folds, planId, prefix) {
		var out = {};
		Object.keys(folds || {}).forEach(function (p) {
			if (p !== planId) { out[p] = folds[p]; return; }
			var m = {};
			Object.keys(folds[p]).forEach(function (k) { if (k.indexOf(prefix) !== 0) { m[k] = folds[p][k]; } });
			if (Object.keys(m).length) { out[p] = m; }
		});
		return out;
	}

	var api = {
		BOXES: BOXES, TOGGLES: TOGGLES, BEHAVIOURS: BEHAVIOURS, PANELS: PANELS, COLUMNS: COLUMNS, PRESETS: PRESETS,
		resolve: resolve, toSaved: toSaved, toggle: toggle, asCustom: asCustom, columnShown: columnShown, visibleKeys: visibleKeys,
		hiddenSelectors: hiddenSelectors, cssFor: cssFor, gridFor: gridFor, gapsParts: gapsParts,
		cards: cards, shownCards: shownCards, withCards: withCards, withCardList: withCardList, moveCard: moveCard, dropCard: dropCard,
		showCard: showCard, normOrder: normOrder, withNewCards: withNewCards,
		foldGet: foldGet, foldSet: foldSet, foldClear: foldClear,
		COLUMN_GROUPS: COLUMN_GROUPS, groupOf: groupOf, groupKeys: groupKeys, hideable: hideable, groupState: groupState, withColumn: withColumn,
		setGroup: setGroup, onlyGroup: onlyGroup, showAllColumns: showAllColumns, hiddenColumns: hiddenColumns, columnsHiding: columnsHiding, hiddenRuns: hiddenRuns
	};

	// ── In the page ─────────────────────────────────────────────────────────
	if (typeof document === 'undefined' || !document.getElementById) { return api; }

	var SAVE_URL = '/me/prefs/sheet-layout';
	var SAVE_DELAY_MS = 800;
	var RETRY_MS = 10000;
	var bootEl = document.getElementById('strategy-boot');
	var saved = null;
	try { saved = bootEl ? (JSON.parse(bootEl.textContent).layout || null) : null; } catch (e) { saved = null; }
	var vis = resolve(saved);
	var folds = {};
	try { var bootFolds = bootEl ? JSON.parse(bootEl.textContent).folds : null; folds = bootFolds && typeof bootFolds === 'object' ? bootFolds : {}; } catch (e) { folds = {}; }
	var foldTimer = null;
	var pageColumns = null;   // [[key, label]] the lap table has now (strategy.js)
	var saveTimer = null;
	var statusText = '';

	function $(id) { return document.getElementById(id); }

	// The page and its pop-out windows (sheet-windows.js adds each pop-out's document): the hiding rules and the menus
	// have to work in all of them.
	var docFns = [];
	var docsAttached = false;
	function forEachDocument(fn) {
		docFns.push(fn);
		fn(document);
		attachDocuments();
	}
	function attachDocuments() {
		if (docsAttached || !window.RWWindows || !window.RWWindows.eachDocument) { return; }
		docsAttached = true;
		window.RWWindows.eachDocument(function (d) { if (d !== document) { docFns.forEach(function (f) { f(d); }); } });
	}
	/** An element by id in the page or a pop-out. */
	function findId(id) { return window.RWWindows && window.RWWindows.byId ? window.RWWindows.byId(id) : $(id); }
	var styleEls = [];
	forEachDocument(function (doc) {
		var st = doc.createElement('style');
		st.id = 'layout-css';
		doc.head.appendChild(st);
		styleEls.push(st);
		if (doc !== document) { st.textContent = cssFor(vis); }
	});

	function applyStyle() {
		styleEls = styleEls.filter(function (st) { return st.isConnected && st.ownerDocument.defaultView; });
		styleEls.forEach(function (st) { st.textContent = cssFor(vis); });
		if (typeof paintMarkers === 'function') { paintMarkers(); }
		var root = document.documentElement;
		root.classList.remove('lay-focused', 'lay-dense', 'lay-custom');
		root.classList.add('lay-' + vis.preset);
		fit($('readout'));
		pauseHidden();
	}

	// These panels (<details>) work only while open, and display:none doesn't close them: close one while it is hidden,
	// and reopen it when shown again if it was open before. Rivals is drawn later by its own script, so this runs again every few seconds.
	var PAUSABLE = [['trackMap', '#track-map'], ['strategy', '#strategy-panel'], ['rivals', '.rivals-panel']];
	function pauseHidden() {
		PAUSABLE.forEach(function (p) {
			Array.prototype.forEach.call(document.querySelectorAll(p[1]), function (el) {
				if (el.tagName !== 'DETAILS') { return; }
				if (!vis.panels[p[0]]) {
					if (el.open) { el.dataset.layClosed = '1'; el.open = false; }
				} else if (el.dataset.layClosed) {
					delete el.dataset.layClosed;
					el.open = true;
				}
			});
		});
	}
	setInterval(pauseHidden, 3000);

	/** Size the readout's columns to the boxes showing (the CSS reads --lay-cols). */
	function fit(readout) {
		if (!readout) { return; }
		var present = [];
		Array.prototype.forEach.call(readout.children, function (el) {
			BOXES.forEach(function (b) { if (el.classList.contains('pn') && el.classList.contains(b[0])) { present.push(b[0]); } });
		});
		var order = normOrder(vis.boxOrder);
		var boxEls = Array.prototype.filter.call(readout.children, function (el) { return el.classList.contains('pn'); });
		var keyOf = function (el) { return BOX_KEYS.filter(function (k) { return el.classList.contains(k); })[0]; };
		var sorted = boxEls.slice().sort(function (a, b) { return order.indexOf(keyOf(a)) - order.indexOf(keyOf(b)); });
		if (sorted.some(function (el, i) { return el !== boxEls[i]; })) { sorted.forEach(function (el) { readout.appendChild(el); }); }
		var cols = gridFor(vis, present);
		if (cols) { readout.style.setProperty('--lay-cols', cols); } else { readout.style.removeProperty('--lay-cols'); }
	}

	// The Gaps box.
	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}
	function sideLine(label, s) {
		var ln = el('div', 'ln');
		var lk = el('span', 'k', label === 'ahead' ? '▲' : label === 'behind' ? '▼' : label);
		lk.title = label;
		ln.appendChild(lk);
		if (!s) {
			ln.appendChild(el('span', '', '—'));
			return ln;
		}
		var who = el('span', 'who', '#' + s.number);
		if (s.name) { who.title = s.name; }
		if (window.RWGoto && window.CardLinks) { window.RWGoto.cardLink(who, { window: window.CardLinks.window.gapsCar, car: String(s.number) }, 'Open the Battle window against #' + s.number); }
		ln.appendChild(who);
		ln.appendChild(el('span', 'v', s.gapText));
		// The trend without its "away"/"closing" (the colour says which; the box's tooltip has the words).
		if (s.trend && s.trend.dir !== 'steady') { ln.appendChild(el('span', s.trend.tone, s.trend.text.replace(/^[a-z]+ (?=[+−-]?[0-9])/i, '').replace(/ s\/lap$/, '/lap'))); }
		return ln;
	}
	function paintGaps(target) {
		var pn = target && target.nodeType ? target : $('ro-gaps');
		if (!pn) { return; }
		var p;
		try { p = gapsParts(window.RMonitor, window.RWField ? window.RWField.read() : null); } catch (e) { p = { state: 'none', text: 'No live timing' }; }
		pn.textContent = '';
		var lbl = el('div', 'lbl', 'Gaps');
		lbl.appendChild(el('i', '', p.state === 'live' ? 'in class' + (p.stale ? ' (no update)' : '') : 'live timing'));
		pn.appendChild(lbl);
		if (p.state !== 'live') {
			var none = el('div', 'big stale', '—');
			none.appendChild(el('small', '', p.text));
			pn.appendChild(none);
			return;
		}
		var big = el('div', 'big' + (p.stale ? ' stale' : ''), 'P' + p.position);
		if (window.RWGoto && window.CardLinks) { window.RWGoto.cardLink(big, { window: window.CardLinks.window.gapsPosition }, 'Open the Field'); }
		big.appendChild(el('small', '', 'of ' + p.size));
		pn.appendChild(big);
		var subs = el('div', 'subs');
		subs.appendChild(sideLine('ahead', p.ahead));
		subs.appendChild(sideLine('behind', p.behind));
		pn.appendChild(subs);
		var t = [p.ahead, p.behind].map(function (s, i) { return s && s.trend ? (i ? 'Behind' : 'Ahead') + ': ' + s.trend.text + ' over the last ' + s.trend.laps + (s.trend.laps === 1 ? ' lap' : ' laps') : ''; }).filter(Boolean);
		pn.title = t.join('\n');
	}
	/** A fresh Gaps box for strategy.js to put in the readout. */
	function gapsPanel() {
		var pn = el('div', 'pn gaps');
		pn.id = 'ro-gaps';
		paintGaps(pn);
		return pn;
	}
	document.addEventListener('rw:field', function () { paintGaps(); });
	setInterval(function () { paintGaps(); }, 5000);   // the age of the data moves on between lines

	// Saving.
	function setStatus(text) {
		statusText = text;
		var s = $('layout-status');
		if (s) { s.textContent = text; }
	}
	function save() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(send, SAVE_DELAY_MS);
		setStatus('Saving…');
	}
	function send() {
		if (!window.RW || !RW.postJSON) { return; }
		RW.postJSON(SAVE_URL, { layout: toSaved(vis) }).then(function () {
			setStatus('Saved to your login');
		}).catch(function () {
			setStatus('Not saved yet (no connection?), will retry');
			clearTimeout(saveTimer);
			saveTimer = setTimeout(send, RETRY_MS);
		});
	}

	// The Tire pressures fold choices go to their own pref, so the control
	// screen (whose layout is its own) can save them without touching this one.
	function saveFolds() {
		clearTimeout(foldTimer);
		foldTimer = setTimeout(function send() {
			if (!window.RW || !RW.postJSON) { return; }
			RW.postJSON('/me/prefs/sheet-folds', { layout: folds }).catch(function () {
				clearTimeout(foldTimer);
				foldTimer = setTimeout(send, RETRY_MS);
			});
		}, SAVE_DELAY_MS);
	}

	function change(next) {
		vis = next;
		document.dispatchEvent(new CustomEvent('rw:layout', { detail: vis }));
		saved = toSaved(vis);
		applyStyle();
		buildMenu();
		save();
	}

	// The menu, in the ⋯ menu (#layout-menu).
	function check(group, key, label, on, flag, onToggle) {
		var l = el('label', 'lay-check');
		var box = document.createElement('input');
		box.type = 'checkbox';
		box.checked = !!on;
		box.addEventListener('change', function () { if (onToggle) { onToggle(box.checked); } else { change(toggle(vis, flag ? 'flag' : group, key, box.checked)); } });
		l.appendChild(box);
		l.appendChild(document.createTextNode(' ' + label));
		return l;
	}
	/**
	 * The list of cards with a show/hide check, a drag handle and up/down
	 * buttons each (the buttons are for touch and the keyboard). onChange gets
	 * the edited list; the caller draws again or not.
	 */
	function cardsEditor(list, onChange) {
		var ul = el('ul', 'cards-list');
		var dragKey = null;
		function paint() {
			ul.textContent = '';
			list.forEach(function (c, i) {
				var li = el('li', 'cards-row' + (c.on ? '' : ' off'));
				li.draggable = true;
				li.dataset.key = c.key;
				var grip = el('span', 'cards-grip', '⠿');
				grip.title = 'Drag to reorder';
				li.appendChild(grip);
				li.appendChild(check(null, c.key, c.label, c.on, false, function (on) { commit(showCard(list, c.key, on)); }));
				[['↑', 'Move ' + c.label + ' up', -1, i === 0], ['↓', 'Move ' + c.label + ' down', 1, i === list.length - 1]].forEach(function (b) {
					var btn = el('button', 'cards-move', b[0]);
					btn.type = 'button';
					btn.title = b[1];
					btn.setAttribute('aria-label', b[1]);
					btn.disabled = b[3];
					btn.addEventListener('click', function () { commit(moveCard(list, c.key, b[2]), c.key, b[2]); });
					li.appendChild(btn);
				});
				li.addEventListener('dragstart', function (e) {
					dragKey = c.key;
					if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.key); }
				});
				li.addEventListener('dragover', function (e) { if (dragKey) { e.preventDefault(); li.classList.add('over'); } });
				li.addEventListener('dragleave', function () { li.classList.remove('over'); });
				li.addEventListener('drop', function (e) {
					e.preventDefault();
					var k = dragKey;
					dragKey = null;
					if (k && k !== c.key) { commit(dropCard(list, k, c.key)); } else { paint(); }
				});
				li.addEventListener('dragend', function () { dragKey = null; paint(); });
				ul.appendChild(li);
			});
		}
		function commit(next, focusKey, delta) {
			list = next;
			// The caller may rebuild the whole menu around this list: the new list takes the focus then.
			editorFocus = focusKey ? { key: focusKey, delta: delta } : null;
			onChange(list);
			paint();
			restoreFocus(ul);
		}
		paint();
		restoreFocus(ul);
		return ul;
	}
	var editorFocus = null;
	function restoreFocus(ul) {
		var f = editorFocus;
		if (!f || !ul.isConnected) { return; }
		editorFocus = null;
		var row = ul.querySelector('[data-key="' + f.key + '"]');
		var btns = row ? row.querySelectorAll('.cards-move') : [];
		var btn = btns[f.delta < 0 ? 0 : 1];
		var target = btn && !btn.disabled ? btn : (row ? row.querySelector('.cards-move:not(:disabled)') : null);
		if (!target) { return; }
		target.focus();
		// The Cards panel scrolls when short of room: keep the focused row inside it.
		var box = target.closest('.cards-pop');
		if (box) {
			var r = target.getBoundingClientRect(), b = box.getBoundingClientRect();
			if (r.top < b.top) { box.scrollTop -= b.top - r.top; } else if (r.bottom > b.bottom) { box.scrollTop += r.bottom - b.bottom; }
		}
	}
	function section(title, items) {
		var d = el('div', 'lay-group');
		d.appendChild(el('div', 'lay-title', title));
		var wrap = el('div', 'lay-items');
		items.forEach(function (i) { wrap.appendChild(i); });
		d.appendChild(wrap);
		return d;
	}
	function buildMenu() {
		var host = $('layout-menu-body');
		if (!host) { return; }
		host.textContent = '';
		if (!host.dataset.stay) {
			// A click rebuilds the menu, so its target is gone by the time the page's outside-click handler looks.
			host.dataset.stay = '1';
			host.addEventListener('click', function (e) { e.stopPropagation(); });
		}
		var presets = el('div', 'lay-presets');
		['focused', 'dense', 'custom'].forEach(function (name) {
			var b = el('button', 'btn btn-small', name === 'custom' ? 'Custom' : PRESETS[name].label);
			b.type = 'button';
			b.setAttribute('aria-pressed', vis.preset === name ? 'true' : 'false');
			b.addEventListener('click', function () {
				if (vis.preset === name) { return; }
				change(name === 'custom' ? asCustom(vis) : resolve({ preset: name }));
			});
			presets.appendChild(b);
		});
		host.appendChild(presets);
		host.appendChild(section('Summary', [cardsEditor(cards(vis), function (list) { change(withCardList(vis, list)); })]
			.concat(TOGGLES.concat(BEHAVIOURS).map(function (t) { return check(null, t[0], t[1], vis[t[0]], true); }))));
		host.appendChild(section('Panels below the table', PANELS.map(function (p) { return check('panels', p[0], p[1], vis.panels[p[0]]); })));
		var cols = pageColumns || COLUMNS;
		host.appendChild(section('Lap table columns', [columnChips()].concat(cols.filter(function (c) { return hideable(c[0]); }).map(function (c) {
			return check('columns', c[0], c[1], vis.columns[c[0]] !== false);
		}))));
		host.appendChild(el('div', 'lay-status', statusText)).id = 'layout-status';
		var list = host.querySelector('.cards-list');
		if (list) { restoreFocus(list); }
	}

	/** strategy.js tells us the columns the table has now (they depend on the mode); the menu lists those. */
	function setColumns(list) {
		var sig = list.map(function (c) { return c[0]; }).join(',');
		if (pageColumns && pageColumns.sig === sig) { return; }
		pageColumns = list;
		pageColumns.sig = sig;
		buildMenu();
		document.dispatchEvent(new CustomEvent('rw:columns'));
	}

	// ── Lap table columns: chips, the header menu, the markers ──────────────────────────────
	var colSink = null;   // the control screen: where a column change is saved, instead of this login's layout

	function presentKeys() { return pageColumns ? pageColumns.map(function (c) { return c[0]; }) : null; }
	function columnLabel(key) {
		var c = pageColumns && pageColumns.filter(function (x) { return x[0] === key; })[0];
		if (c) { return c[1]; }
		return COLUMNS.filter(function (x) { return x[0] === key; }).map(function (x) { return x[1]; })[0] || key;
	}
	/** Apply a new columns map: saved with the screen's own prefs there, with this login's layout on the long page. */
	function commitColumns(columns) {
		if (colSink) {
			vis = JSON.parse(JSON.stringify(vis));
			vis.columns = columns;
			document.dispatchEvent(new CustomEvent('rw:layout', { detail: vis }));
			applyStyle();
			colSink(hiddenColumns(columns));
		} else {
			var next = asCustom(vis);
			next.columns = columns;
			change(next);
		}
	}
	/** One group's columns as checks in a floating menu, at (x, y). */
	function groupMenu(group, x, y, doc) {
		var label = COLUMN_GROUPS.filter(function (g) { return g[0] === group; })[0][1];
		window.RWMenu.open({
			x: x, y: y, doc: doc,
			entries: function () {
				var rows = [{ head: label + ' columns' }];
				groupKeys(group, presentKeys()).forEach(function (k) {
					rows.push({ label: columnLabel(k), checked: vis.columns[k] !== false, run: function (on) { commitColumns(withColumn(vis.columns, k, on)); } });
				});
				return rows;
			}
		});
	}
	var MARK = { all: '●', some: '◐', none: '○' };   // filled, half, empty: not colour alone
	var STATE_WORD = { all: 'all shown', some: 'some shown', none: 'hidden' };
	/**
	 * A compact row of group chips: a tap shows or hides the whole group; a long press or a right click lists the group's
	 * columns as checks.
	 */
	function columnChips() {
		var row = el('div', 'col-chips');
		row.setAttribute('role', 'group');
		row.setAttribute('aria-label', 'Lap table columns');
		var compact = false;
		function paint() {
			row.textContent = '';
			if (compact) {
				var present = presentKeys();
				var hidden = hiddenColumns(vis.columns).filter(function (k) { return !present || present.indexOf(k) >= 0; }).length;
				var c = el('button', 'col-chip ' + (hidden ? 'col-some' : 'col-all'), (hidden ? MARK.some : MARK.all) + ' Columns \u25be');
				c.type = 'button';
				c.setAttribute('aria-haspopup', 'menu');
				c.title = 'Show or hide lap table columns' + (hidden ? ' (' + hidden + ' hidden)' : '');
				c.addEventListener('click', function () { var r = c.getBoundingClientRect(); window.RWMenu.open({ x: r.left, y: r.bottom + 2, doc: c.ownerDocument, entries: allColumnsEntries }); });
				row.appendChild(c);
				return;
			}
			COLUMN_GROUPS.forEach(function (g) {
				if (!groupKeys(g[0], presentKeys()).length) { return; }
				var st = groupState(vis.columns, g[0], presentKeys());
				var b = el('button', 'col-chip col-' + st, MARK[st] + ' ' + g[1]);
				b.dataset.group = g[0];
				b.type = 'button';
				b.setAttribute('aria-pressed', st === 'all' ? 'true' : st === 'some' ? 'mixed' : 'false');
				b.title = g[1] + ' columns: ' + STATE_WORD[st] + '. Click to ' + (st === 'all' ? 'hide' : 'show') + ' them all; press and hold, or right-click, to choose.';
				var timer = null, held = false;
				b.addEventListener('pointerdown', function (e) {
					held = false;
					if (e.pointerType === 'mouse' && e.button !== 0) { return; }
					timer = setTimeout(function () { held = true; var r = b.getBoundingClientRect(); groupMenu(g[0], r.left, r.bottom + 2, b.ownerDocument); }, 500);
				});
				['pointerup', 'pointerleave', 'pointercancel'].forEach(function (t) { b.addEventListener(t, function () { clearTimeout(timer); }); });
				b.addEventListener('click', function (e) {
					if (held) { held = false; e.preventDefault(); return; }
					commitColumns(setGroup(vis.columns, g[0], st !== 'all', presentKeys()));
				});
				b.addEventListener('contextmenu', function (e) { e.preventDefault(); clearTimeout(timer); groupMenu(g[0], e.clientX, e.clientY, b.ownerDocument); });
				row.appendChild(b);
			});
		}
		var onLayout = function () { if (!row.isConnected && row.dataset.seen) { document.removeEventListener('rw:layout', onLayout); document.removeEventListener('rw:columns', onLayout); return; } if (row.isConnected) { row.dataset.seen = '1'; } paint(); };
		document.addEventListener('rw:layout', onLayout);
		document.addEventListener('rw:columns', onLayout);
		row.paint = paint;
		/** One "Columns" chip in place of the group chips, for a tab bar with no room for them. */
		row.setCompact = function (on) { if (compact !== !!on) { compact = !!on; paint(); } };
		row.isCompact = function () { return compact; };
		paint();
		return row;
	}

	/** Show all, then every column as a check, by group: the body of the header menu and of the collapsed chips' menu. */
	function allColumnsEntries() {
		var rows = [{ label: 'Show all columns', run: function () { commitColumns(showAllColumns(vis.columns)); } }];
		COLUMN_GROUPS.forEach(function (g) {
			var ks = groupKeys(g[0], presentKeys());
			if (!ks.length) { return; }
			rows.push({ head: g[1] });
			ks.forEach(function (k) { rows.push({ label: columnLabel(k), checked: vis.columns[k] !== false, run: function (on) { commitColumns(withColumn(vis.columns, k, on)); } }); });
		});
		return rows;
	}
	/** Right click on a column header (in the page or a pop-out): hide it, show only its group, then the full list. */
	function headerMenu(e) {
		var th = e.target.closest && e.target.closest('#sheet-head th');
		if (!th || !window.RWMenu) { return; }
		e.preventDefault();
		var key = th.dataset.col || null;
		var group = key ? groupOf(key) : null;
		window.RWMenu.open({
			x: e.clientX, y: e.clientY, doc: th.ownerDocument,
			entries: function () {
				var rows = [];
				if (key && hideable(key)) { rows.push({ label: 'Hide ' + columnLabel(key), run: function () { commitColumns(withColumn(vis.columns, key, false)); } }); }
				if (group && group !== ALWAYS) {
					var gl = COLUMN_GROUPS.filter(function (g) { return g[0] === group; })[0][1];
					rows.push({ label: 'Show only ' + gl, run: function () { commitColumns(onlyGroup(vis.columns, group)); } });
				}
				return rows.concat(allColumnsEntries());
			}
		});
	}
	forEachDocument(function (doc) { doc.addEventListener('contextmenu', headerMenu); });

	/** A thin ⋮ in the header after each visible column that has hidden ones next to it; a click shows them. */
	function paintMarkers() {
		var head = findId('sheet-head');
		if (!head) { return; }
		var order = Array.prototype.map.call(head.children, function (th) { return th.dataset ? (th.dataset.col || null) : null; });
		var runs = hiddenRuns(order, vis.columns);
		var sig = runs.map(function (r) { return r.after + ':' + r.keys.join('+'); }).join('|');
		if (head.dataset.gapSig === sig && head.querySelectorAll('.col-gap').length === runs.length) { return; }
		head.dataset.gapSig = sig;
		Array.prototype.forEach.call(head.querySelectorAll('.col-gap'), function (m) { m.parentNode.classList.remove('has-gap'); m.remove(); });
		runs.forEach(function (r) {
			var th = head.querySelector('th[data-col="' + r.after + '"]');
			if (!th) { return; }
			var names = r.keys.map(columnLabel).join(', ');
			var m = el('span', 'col-gap', '⋮');
			m.setAttribute('role', 'button');
			m.tabIndex = 0;
			m.title = r.keys.length + ' hidden: ' + names + '. Click to show.';
			m.setAttribute('aria-label', 'Show ' + r.keys.length + ' hidden ' + (r.keys.length === 1 ? 'column' : 'columns') + ': ' + names);
			var go = function (e) {
				e.preventDefault();
				e.stopPropagation();
				var cols = vis.columns;
				r.keys.forEach(function (k) { cols = withColumn(cols, k, true); });
				commitColumns(cols);
			};
			m.addEventListener('click', go);
			m.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { go(e); } });
			th.appendChild(m);
			th.classList.add('has-gap');
		});
	}
	// The header is built by strategy.js when its columns change, and its cells rewritten on a redraw: keep the markers on it.
	var markerWatch = null;
	function watchMarkers() {
		attachDocuments();
		var head = findId('sheet-head');
		if (!head || markerWatch === head || !window.MutationObserver) { return; }
		markerWatch = head;
		new MutationObserver(paintMarkers).observe(head, { childList: true, subtree: true, characterData: true });
		paintMarkers();
	}
	setInterval(watchMarkers, 1000);
	document.addEventListener('rw:layout', paintMarkers);
	document.addEventListener('rw:columns', paintMarkers);

	applyStyle();
	buildMenu();

	api.gapsPanel = gapsPanel;
	api.paintGaps = paintGaps;
	api.fit = fit;
	api.setColumns = setColumns;
	api.cardsEditor = cardsEditor;
	api.columnChips = columnChips;
	/**
	 * The control screen's lap table columns: these keys hidden (null: the long page's own choice stands), and every later
	 * change goes to sink(hiddenKeys) instead of this login's layout.
	 */
	api.useColumns = function (hidden, sink) {
		colSink = sink || null;
		if (hidden) {
			vis = JSON.parse(JSON.stringify(vis));
			vis.columns = columnsHiding(hidden);
		}
		document.dispatchEvent(new CustomEvent('rw:layout', { detail: vis }));
		applyStyle();
	};
	/** The control screen's own cards (its saved list): these boxes in this order, the rest hidden. */
	api.useCards = function (shown) {
		vis = withCards(vis, shown);
		document.dispatchEvent(new CustomEvent('rw:layout', { detail: vis }));
		applyStyle();
	};
	/** Back to the layout this login saved for the long page (the control screen's own cards dropped). */
	api.useDefault = function () {
		vis = resolve(saved);
		document.dispatchEvent(new CustomEvent('rw:layout', { detail: vis }));
		applyStyle();
	};
	api.current = function () { return vis; };
	/** Whether a Tire pressures section is open for this login: true/false, or undefined when never chosen. */
	api.tireFold = function (planId, key) { return foldGet(folds, planId, key); };
	api.setTireFold = function (planId, key, open) { folds = foldSet(folds, planId, key, open); saveFolds(); };
	api.clearTireFolds = function (planId, prefix) { folds = foldClear(folds, planId, prefix); saveFolds(); };
	api.keysShown = function (columnKeys) { return visibleKeys(vis, columnKeys); };
	return api;
});
