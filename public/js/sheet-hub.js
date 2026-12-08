/*
 * sheet-hub.js: the run sheet's in-page data bus.
 *
 * The run sheet's windows (the old long page, the control screen, its
 * pop-outs) read their data from named topics here:
 *
 *   var hub = RWHub.forSheet(planId);
 *   hub.publish('sheet', view);        // store, then call every subscriber
 *   var off = hub.on('sheet', fn);     // fn(last value) at once, then each publish
 *   hub.get('sheet');                  // the last value
 *
 * One hub per sheet per page. Nothing crosses tabs: every tab polls the
 * sheet, sends its heartbeat and opens its own timing connection, as the
 * long page always has. Dockview pop-outs run in the opener's script, so
 * they share the opener's hub with no messaging at all.
 *
 * Tested by `node tests/sheet-hub.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWHub = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	function log(msg) {
		if (typeof console !== 'undefined' && console.warn) { console.warn(new Date().toISOString() + ' RWHub: ' + msg); }
	}

	function create() {
		var topics = {};

		function topic(name) {
			return topics[name] || (topics[name] = { has: false, value: undefined, subs: [] });
		}

		function call(name, fn, value) {
			try { fn(value); } catch (e) { log('subscriber of "' + name + '" failed: ' + (e && e.message ? e.message : e)); }
		}

		function publish(name, value) {
			var t = topic(name);
			t.has = true;
			t.value = value;
			t.subs.slice().forEach(function (fn) { call(name, fn, value); });
		}

		function on(name, fn) {
			var t = topic(name);
			t.subs.push(fn);
			if (t.has) { call(name, fn, t.value); }
			return function () {
				var i = t.subs.indexOf(fn);
				if (i >= 0) { t.subs.splice(i, 1); }
			};
		}

		return {
			publish: publish,
			on: on,
			get: function (name) { return topics[name] ? topics[name].value : undefined; }
		};
	}

	/** The page's hub for a sheet (plan id), made on first use. */
	var made = {};
	function forSheet(key) {
		if (!made[key]) { made[key] = create(); }
		return made[key];
	}

	return { create: create, forSheet: forSheet };
});
