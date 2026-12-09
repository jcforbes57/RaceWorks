/*
 * sheet-outbox.js: the run sheet's unsent laps, kept in localStorage per tab.
 *
 *   var box = RWOutbox.create(localStorage, planId, null, sessionStorage);
 *   state.outbox = box.load();                  // this tab's, plus any a quiet tab left behind
 *   state.outbox = box.write(state.outbox);     // after each change, before each send, and now and then to stay "live"
 *   state.outbox = box.adopt(state.outbox);     // take over laps a tab left since
 *   addEventListener('pagehide', box.release);  // leaving: any tab may take the laps at once
 *
 * Each tab writes its own key, "rw-strategy-outbox-<plan>.<tab>", as
 * { at: ms, laps: { id: lap }, claim: nonce }, so two tabs of one sheet (the
 * long page and the control screen) never overwrite each other's unsent laps.
 *
 * The tab id lives in sessionStorage, so a reload comes back to its own key
 * and its laps at once. A duplicated tab copies sessionStorage too: a load
 * whose key is held by a live tab (written within QUIET_MS, not released)
 * takes a new id. Each load claims its key with a nonce; a page that finds
 * its nonce replaced (a reload raced it for the key) moves to a new id.
 *
 * A key not written for QUIET_MS, or released (at: 0) on pagehide, belongs to a
 * tab that left: the next tab that looks adopts its laps and removes it. The
 * key the sheet used before it was per tab ("rw-strategy-outbox-<plan>", the
 * laps alone) reads as released, so it is adopted at once, even while a tab of
 * the older page still writes it; both then send those laps, which the server
 * stores by lap id, so nothing doubles.
 *
 * A tab that was frozen (a hidden tab under Energy Saver, iOS) may find its
 * key adopted or claimed when it thaws. write() then drops the laps it had
 * handed over, those unchanged since it last wrote: the adopter sends them,
 * and sending them again could overwrite a later edit. Laps changed since
 * stay. Call write() before every send so a thawed tab never sends them.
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

	var TAB_ITEM = 'rw-strategy-outbox-tab';

	function randomId(now) { return now().toString(36) + Math.random().toString(36).slice(2, 8); }

	/**
	 * A stored entry, its laps each with a base. A lap kept by a page from before bases gets {}: sent as a new lap
	 * is, its blanks never clear what someone saved, and a value of its own that differs from theirs asks first.
	 */
	function read(storage, k) {
		var v = null;
		try { v = JSON.parse(storage.getItem(k)); } catch (e) { v = null; }
		if (!v || typeof v !== 'object') { return null; }
		var entry = v.laps && typeof v.at === 'number' ? v : { at: 0, laps: v };
		Object.keys(entry.laps).forEach(function (id) {
			var lap = entry.laps[id];
			if (lap && typeof lap === 'object' && !lap.base) { lap.base = {}; }
		});
		return entry;
	}

	/**
	 * @param storage  localStorage, or null (the outbox then lives in the tab)
	 * @param session  sessionStorage, or null (each load then has its own key)
	 */
	function create(storage, planId, now, session) {
		now = now || function () { return Date.now(); };
		var base = 'rw-strategy-outbox-' + planId;
		var nonce = randomId(now);
		var tab = null;
		try { tab = session && session.getItem(TAB_ITEM); } catch (e) { tab = null; }
		var key = null;
		var written = null;   // the laps as this page last wrote them, once it has
		var box = { key: null, load: load, adopt: adopt, write: write, release: release };

		function useNewTab() {
			tab = randomId(now);
			try { if (session) { session.setItem(TAB_ITEM, tab); } } catch (e) { /* the id lasts this load */ }
			setKey();
		}
		function setKey() { key = base + '.' + tab; box.key = key; }
		if (tab) { setKey(); } else { useNewTab(); }

		function live(v) { return v && v.at > now() - QUIET_MS; }
		function others(k) { return k === base || (k.indexOf(base + '.') === 0 && k !== key); }

		/** Claims this tab's key (a live tab's is left to it), and returns what it held. */
		function claim() {
			var held = null;
			try {
				held = read(storage, key);
				if (live(held) && held.claim !== nonce) { useNewTab(); held = null; }
				storage.setItem(key, JSON.stringify({ at: now(), laps: held ? held.laps : {}, claim: nonce }));
				if (read(storage, key).claim !== nonce) { useNewTab(); held = null; }
			} catch (e) { return {}; }
			return held ? held.laps : {};
		}

		function load() {
			var own = claim();
			written = own;
			return adopt(own);
		}

		/** Laps left by quiet or released tabs, merged under this tab's own (which win). */
		function adopt(own) {
			var found = [];
			try {
				var keys = [];
				for (var i = 0; i < storage.length; i++) { keys.push(storage.key(i)); }
				keys.filter(others).forEach(function (k) {
					var entry = read(storage, k);
					if (entry && live(entry)) { return; }
					storage.removeItem(k);
					if (entry && Object.keys(entry.laps).length) { found.push(entry); }
				});
			} catch (e) { return own; }
			if (!found.length) { return own; }
			found.sort(function (a, b) { return a.at - b.at; });
			var out = {};
			found.forEach(function (f) { Object.assign(out, f.laps); });
			Object.assign(out, own);
			return write(out);
		}

		/** The laps this page handed to another tab since it last wrote (none if it still holds its key). */
		function handedOver() {
			if (!written) { return null; }
			var held = read(storage, key);
			if (held && held.claim === nonce) { return null; }
			var gone = written;
			if (held) { useNewTab(); }   // claimed by a newer load of this tab's id
			return gone;
		}

		/** Saves this tab's laps, and returns them less any another tab took over (see above). */
		function write(laps) {
			laps = laps || {};
			try {
				var gone = handedOver();
				if (gone) {
					var kept = {};
					Object.keys(laps).forEach(function (id) {
						if (!gone[id] || JSON.stringify(gone[id]) !== JSON.stringify(laps[id])) { kept[id] = laps[id]; }
					});
					laps = kept;
				}
				var json = JSON.stringify({ at: now(), laps: laps, claim: nonce });
				storage.setItem(key, json);
				written = JSON.parse(json).laps;
			} catch (e) { /* private mode or full: the outbox still works until the tab closes */ }
			return laps;
		}

		/** Leaving (pagehide): marks the key quiet so a reload, or any tab, takes its laps at once. */
		function release() {
			try {
				var held = read(storage, key);
				if (held && held.claim === nonce) { storage.setItem(key, JSON.stringify({ at: 0, laps: held.laps, claim: nonce })); }
			} catch (e) { /* nothing to release */ }
		}

		return box;
	}

	return { create: create, QUIET_MS: QUIET_MS };
});
