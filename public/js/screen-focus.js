/*
 * screen-focus.js: the control screen's focus car and comparison set.
 *
 * One pair for the whole screen, kept on the hub (topic "focus"):
 *   { car: '12' | '' (our car), set: 'near' | 'class' | 'field' | 'list' | 'none', list: ['7', '44'] }
 * Every competitor window reads the same pair, so the screen stays coherent.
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

	return { SETS: SETS, DEFAULT: DEFAULT, clean: clean, carOf: carOf, compare: compare };
});
