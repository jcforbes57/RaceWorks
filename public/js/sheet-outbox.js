/*
 * sheet-outbox.js: the run sheet's unsent laps, kept in localStorage per tab.
 *
 *   var box = RWOutbox.create(localStorage, planId);
 *   state.outbox = box.load();        // this tab's, plus any a quiet tab left behind
 *   box.write(state.outbox);          // after each change, and now and then to stay "live"
 *   state.outbox = box.adopt(state.outbox);   // take over laps a tab left since
 *
 * Each tab writes its own key, "rw-strategy-outbox-<plan>.<tab>", as
 * { at: ms, laps: { id: lap } }, so two tabs of one sheet (the long page and
 * the control screen) never overwrite each other's unsent laps. A key not
 * written for QUIET_MS belongs to a tab that closed or reloaded: the next tab
 * that looks adopts its laps and removes it. The key the sheet used before it
 * was per tab ("rw-strategy-outbox-<plan>", the laps alone) is adopted the same way.
 *
 * Tested by `node tests/sheet-outbox.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWOutbox = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	// Longer than a hidden tab's throttled timers (Chrome wakes them once a minute).
	var QUIET_MS = 3 * 60 * 1000;

	function create(storage, planId, now) {
		now = now || function () { return Date.now(); };
		var base = 'rw-strategy-outbox-' + planId;
		var key = base + '.' + now().toString(36) + Math.random().toString(36).slice(2, 8);

		function ours(k) { return k === base || (k.indexOf(base + '.') === 0 && k !== key); }

		/** Laps left by quiet tabs, merged under this tab's own (which win). */
		function adopt(own) {
			var found = [];
			try {
				var keys = [];
				for (var i = 0; i < storage.length; i++) { keys.push(storage.key(i)); }
				keys.filter(ours).forEach(function (k) {
					var v = null;
					try { v = JSON.parse(storage.getItem(k)); } catch (e) { v = null; }
					if (!v || typeof v !== 'object') { storage.removeItem(k); return; }
					var entry = v.laps && typeof v.at === 'number' ? v : { at: 0, laps: v };
					if (entry.at > now() - QUIET_MS) { return; }   // a live tab's
					found.push(entry);
					storage.removeItem(k);
				});
			} catch (e) { return own; }
			if (!found.length) { return own; }
			found.sort(function (a, b) { return a.at - b.at; });
			var out = {};
			found.forEach(function (f) { Object.assign(out, f.laps); });
			Object.assign(out, own);
			write(out);
			return out;
		}

		function write(laps) {
			try {
				if (!laps || !Object.keys(laps).length) { storage.removeItem(key); return; }
				storage.setItem(key, JSON.stringify({ at: now(), laps: laps }));
			} catch (e) { /* private mode or full: the outbox still works until the tab closes */ }
		}

		return {
			key: key,
			load: function () { return adopt({}); },
			adopt: adopt,
			write: write
		};
	}

	return { create: create, QUIET_MS: QUIET_MS };
});
