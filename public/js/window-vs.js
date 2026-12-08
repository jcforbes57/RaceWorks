/*
 * window-vs.js: each window's own "vs" (comparison set) choice, on top of the header's.
 *
 * The header's vs (screen-focus.js) is the default. A window that uses the set shows a "vs" select in its
 * top bar: "Screen (…)" follows the header, the others override it for that window alone. The choices are
 * kept per person per window (prefs.vs in the screen layout, screen.js) and reach the windows on the hub:
 *   hub topic "vs"       { window id: near | class | field | list | none } (a window absent from it follows the header)
 *   hub topic "vs-pick"  { id, set, n }: a window's change, taken up by screen.js, which saves it and republishes "vs"
 * resolve() is screen-focus.js's resolveSet with the window's choice looked up; every window calls it.
 *
 * Tested by `node tests/window-vs.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./screen-focus.js'));
	} else {
		root.RWWindowVs = factory(root.RWScreenFocus);
	}
})(typeof self !== 'undefined' ? self : this, function (FO) {
	'use strict';

	var LABELS = { near: '2 ahead + 2 behind', 'class': 'Its class', field: 'The whole field', list: 'Watch list', none: 'None' };
	// The windows that use the set, by id: the header tooltip lists the ones following the screen.
	var USERS = { 'battle': 'Battle', 'gap-evolution': 'Gap evolution', 'stints': 'Stints', 'pit-cycle': 'Pit cycle', 'crossing-order': 'Crossing order',
		'field-map': 'Field map', 'cars-closing': 'Cars closing', 'rivals': 'Rivals', 'track-map': 'Track map' };
	var pickN = 0;

	/** The window's saved choice ('' follows the header). */
	function override(hub, id) {
		var m = hub && hub.get ? hub.get('vs') : null;
		return m && typeof m === 'object' ? FO.cleanOverride(m[id]) : '';
	}

	/** The cars a window compares with: its own choice, else the header's. */
	function resolve(hub, id, session, car) {
		var focus = FO.clean(hub.get('focus'));
		return FO.resolveSet(focus, override(hub, id), session, car);
	}

	/** The options of a window's select: Screen (with the header's current choice), then each set. */
	function items(focus, own) {
		var head = FO.clean(focus).set;
		var list = [{ value: 'screen', label: 'Screen (' + LABELS[head] + ')' }].concat(FO.SETS.map(function (s) { return { value: s, label: LABELS[s] }; }));
		// A window set to one car shows it as a choice of its own.
		if (own && /^car:/.test(own)) { list.push({ value: own, label: 'Car #' + own.slice(4) }); }
		return list;
	}

	/** A window's change of choice (as its select makes it): screen.js saves it and republishes "vs". */
	function pick(hub, id, set) { hub.publish('vs-pick', { id: id, set: set, n: ++pickN }); }

	/** Set a window to compare with one car alone (a goto from a card or another window). */
	function pickCar(hub, id, number) {
		var choice = FO.carChoice(number);
		if (choice) { pick(hub, id, choice); }
		return choice;
	}

	/** The titles of the windows (ids given) that follow the header's choice. */
	function followers(hub, ids) {
		return ids.filter(function (id) { return USERS[id] && !override(hub, id); }).map(function (id) { return USERS[id]; });
	}

	/** The items whose car (carOf(item)) is in the set first, then the rest; each group keeps its order. */
	function first(items, set, carOf) {
		var inSet = function (x) { return set.indexOf(String(carOf(x))) >= 0; };
		return items.filter(inSet).concat(items.filter(function (x) { return !inSet(x); }));
	}

	function build(doc, hub, id) {
		var label = doc.createElement('label');
		label.className = 'cw-vs';
		var mark = doc.createElement('span');
		mark.className = 'cw-vs-mark';
		mark.textContent = 'vs';
		label.appendChild(mark);
		var sel = doc.createElement('select');
		sel.className = 'cw-vs-select';
		sel.title = 'Which cars this window compares the focus car with';
		sel.addEventListener('change', function () { pick(hub, id, sel.value); });
		label.appendChild(sel);
		return label;
	}

	/** Bring a window's select up to date (options and value in place); the mark shows while it follows the header. */
	function paint(label, hub, id, keep) {
		var sel = label.querySelector('select');
		var own = override(hub, id);
		keep.options(sel, items(hub.get('focus'), own), own || 'screen');
		label.classList.toggle('cw-vs-follows', !own);
		label.querySelector('.cw-vs-mark').title = own ? 'This window has its own vs choice' : 'Follows the screen’s vs choice';
	}

	/** Put the vs select in a keep-view top bar (RWKeepView.parts(host).top), built once. */
	function bar(top, hub, id, keep) {
		var label = keep.slot(top, 'vs', function () { return build(top.ownerDocument, hub, id); });
		paint(label, hub, id, keep);
		return label;
	}

	return { LABELS: LABELS, USERS: USERS, override: override, resolve: resolve, items: items, pick: pick, pickCar: pickCar, first: first, followers: followers, build: build, paint: paint, bar: bar };
});
