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
 *   { v: 1, active: '<preset id>', docks: { '<preset id>': <dockview toJSON()> }, compact: false }
 * Each preset keeps the person's own arrangement of it; "Reset to preset"
 * drops that one. A document of another version, or one that doesn't
 * validate, is read as no saved layout.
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
	var MAX_BYTES = 60000;

	// [window, where, relative to, size]: where is right | left | above | below | within (a tab);
	// size, optional, is the window's group's {height} or {width} in pixels once the preset is built.
	var PRESETS = [
		{
			id: 'engineer', label: 'Race engineer',
			steps: [
				['laps'],
				['boxes', 'above', 'laps', { height: 184 }],
				['timeline', 'below', 'boxes', { height: 84 }],
				['lap-clock', 'within', 'timeline'],
				['field', 'right', 'laps', { width: 560 }],
				['rivals', 'within', 'field'],
				['strategy', 'within', 'field'],
				['race-control', 'below', 'field', { height: 300 }],
				['flags', 'within', 'race-control'],
				['stops', 'within', 'race-control'],
				['cars-closing', 'within', 'race-control'],
				['pit-ghost', 'within', 'race-control'],
				['pit-cycle', 'within', 'race-control'],
				['battle', 'within', 'field'],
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

	/** The windows a phone shows for a preset, entry windows first, then the preset's order. */
	function phoneOrder(presetId, have, entryIds) {
		var ids = plan(presetId, have).map(function (s) { return s.id; });
		var entry = ids.filter(function (id) { return entryIds.indexOf(id) >= 0; });
		return entry.concat(ids.filter(function (id) { return entryIds.indexOf(id) < 0; }));
	}

	/** The saved document as the screen uses it, or a fresh one when it is missing, of another version or broken. */
	function read(doc) {
		var fresh = { v: VERSION, active: DEFAULT, docks: {}, compact: false };
		if (!doc || typeof doc !== 'object' || doc.v !== VERSION) { return fresh; }
		var out = { v: VERSION, active: preset(doc.active) ? doc.active : DEFAULT, docks: {}, compact: doc.compact === true };
		// The focus car and comparison set ride along; screen-focus.js reads them.
		if (doc.focus && typeof doc.focus === 'object') { out.focus = doc.focus; }
		if (doc.docks && typeof doc.docks === 'object') {
			Object.keys(doc.docks).forEach(function (k) {
				var d = doc.docks[k];
				if (preset(k) && d && typeof d === 'object' && d.grid && typeof d.grid === 'object' && d.panels && typeof d.panels === 'object') { out.docks[k] = d; }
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

	return {
		VERSION: VERSION, restorable: restorable, MAX_BYTES: MAX_BYTES, PRESETS: PRESETS, DEFAULT: DEFAULT, WHERE: WHERE,
		preset: preset, plan: plan, size: size, phoneOrder: phoneOrder, read: read, fit: fit, dockWindows: dockWindows
	};
});
