/*
 * screen-focus.js: the control screen's focus car and comparison set.
 *
 * One pair for the whole screen, kept on the hub (topic "focus"):
 *   { car: '12' | '' (our car), set: 'near' | 'class' | 'field' | 'list' | 'none', list: ['7', '44'] }
 * Every competitor window reads the same pair, so the screen stays coherent.
 * It is saved for the person with the layout (fromPref/toPref): the car per
 * sheet (the last 20 sheets), the set and watch list once. Each tab also
 * keeps its own in sessionStorage, which wins on reload there.
 * compare() turns it into car numbers against a live session (RMonitor.Session):
 *   near   two ahead and two behind the focus car in its class (the default)
 *   class  every car in its class
 *   field  every car
 *   list   the watch list
 *   none   the focus car alone
 *
 * Tested by `node tests/screen-focus.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWScreenFocus = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var SETS = ['near', 'class', 'field', 'list', 'none'];
	var DEFAULT = { car: '', set: 'near', list: [] };

	/** A focus as stored: known set, car and list as trimmed numbers (at most 20). */
	function clean(f) {
		f = f || {};
		var list = (Array.isArray(f.list) ? f.list : String(f.list || '').split(/[\s,;]+/))
			.map(function (x) { return String(x).replace(/^#/, '').trim(); })
			.filter(function (x, i, all) { return /^[A-Za-z0-9]{1,6}$/.test(x) && all.indexOf(x) === i; })
			.slice(0, 20);
		return {
			car: /^[A-Za-z0-9]{1,6}$/.test(String(f.car || '').replace(/^#/, '')) ? String(f.car).replace(/^#/, '') : '',
			set: SETS.indexOf(f.set) >= 0 ? f.set : DEFAULT.set,
			list: list
		};
	}

	/** The focus car's number: the chosen one, else ours. */
	function carOf(f, ourCar) { return f.car || (ourCar ? String(ourCar) : ''); }

	/** The comparison set's car numbers (the focus car not among them), in running order. */
	function compare(session, f, ourCar) {
		f = clean(f);
		var car = carOf(f, ourCar);
		if (f.set === 'none') { return []; }
		if (f.set === 'list') { return f.list.filter(function (n) { return n !== car; }); }
		if (!session || typeof session.order !== 'function') { return []; }
		var us = car ? session.byNumber(car) : null;
		if (f.set === 'field') { return session.order().map(function (c) { return String(c.number); }).filter(function (n) { return n !== car; }); }
		if (!us) { return []; }
		var cls = session.order(us.classId);
		var nums = cls.map(function (c) { return String(c.number); });
		var at = nums.indexOf(String(us.number));
		if (f.set === 'class') { return nums.filter(function (n) { return n !== car; }); }
		return nums.slice(Math.max(0, at - 2), at).concat(nums.slice(at + 1, at + 3));
	}

	/** The set names a window may pick for itself; 'screen' follows the header's choice. */
	var WINDOW_SETS = ['screen'].concat(SETS);

	/** A window's saved choice as stored: a known set name other than 'screen' (that is the default and is not kept), else ''. */
	function cleanOverride(v) { return SETS.indexOf(v) >= 0 || CAR_SET.test(v) ? v : ''; }

	/** A window may also compare with one car alone: the choice 'car:<number>'. */
	var CAR_SET = /^car:[A-Za-z0-9]{1,6}$/;
	function carChoice(n) { var c = String(n || '').replace(/^#/, '').trim(); return CAR_SET.test('car:' + c) ? 'car:' + c : ''; }

	/** The set a window compares with: its own choice, else the header's. */
	function effectiveSet(f, override) { return cleanOverride(override) || clean(f).set; }

	/**
	 * The comparison set for one window: its own choice (override) beats the header's; 'screen', empty or unknown
	 * follows the header. car is the focus car, never in the result. The watch list is the header's.
	 */
	function resolveSet(f, override, session, car) {
		var c = clean(f);
		var only = CAR_SET.test(override) ? override.slice(4) : '';
		if (only) { return only === String(car || '') ? [] : [only]; }
		c.set = effectiveSet(c, override);
		c.car = String(car || '');
		return compare(session, c, c.car);
	}

	var PLAN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
	var CAR = /^[A-Za-z0-9]{1,6}$/;
	// Sheets whose focus car is kept.
	var MAX_SHEETS = 20;

	/** The saved focus cars, sheet → car, oldest pick first; the shape with one { plan, car } reads too. */
	function savedCars(saved) {
		var out = {};
		if (!saved || typeof saved !== 'object') { return out; }
		var cars = saved.cars && typeof saved.cars === 'object' && !Array.isArray(saved.cars) ? saved.cars
			: (saved.plan ? (function () { var o = {}; o[saved.plan] = saved.car; return o; })() : {});
		Object.keys(cars).forEach(function (plan) {
			if (PLAN_ID.test(plan) && CAR.test(String(cars[plan]))) { out[plan] = String(cars[plan]); }
		});
		return out;
	}

	/** The person's saved focus on this sheet: its car if one was picked here, the set and watch list as last picked anywhere. */
	function fromPref(saved, planId) {
		if (!saved || typeof saved !== 'object') { return clean(null); }
		var f = clean({ set: saved.set, list: saved.list });
		f.car = savedCars(saved)[planId] || '';
		return f;
	}

	/**
	 * A focus as the layout pref keeps it: this sheet's car (none for our
	 * car) added as the newest to the cars kept from `saved`, at most the
	 * last MAX_SHEETS sheets.
	 */
	function toPref(f, planId, saved) {
		f = clean(f);
		var cars = savedCars(saved);
		delete cars[planId];
		if (f.car && PLAN_ID.test(String(planId || ''))) { cars[planId] = f.car; }
		var keep = Object.keys(cars).slice(-MAX_SHEETS);
		var out = {};
		keep.forEach(function (k) { out[k] = cars[k]; });
		return { cars: out, set: f.set, list: f.list };
	}

	return { SETS: SETS, WINDOW_SETS: WINDOW_SETS, carChoice: carChoice, cleanOverride: cleanOverride, effectiveSet: effectiveSet, resolveSet: resolveSet, DEFAULT: DEFAULT, clean: clean, carOf: carOf, compare: compare, fromPref: fromPref, toPref: toPref };
});
