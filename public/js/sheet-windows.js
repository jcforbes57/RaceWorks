/*
 * sheet-windows.js: the run sheet's windows, one module per panel.
 *
 *   RWWindows.register({
 *     id: 'stats', title: 'Stats',
 *     modes: ['race', 'practice', 'qualifying'],  // the sheet modes it exists in (default: all)
 *     entry: false,                                // data entry: phones list these first
 *     wrap: 'hdr',                                 // a class the window's frame needs for the panel's CSS
 *     render: function (el, hub) { … },            // el: the panel's root element
 *     dispose: function () { … }                   // undo render's subscriptions
 *   });
 *
 * A panel's markup comes from the server (templates/strategy/windows/*.php)
 * with data-window="<id>" on its root. The long page mounts every module where
 * its root already is; the control screen keeps the roots in a hidden park
 * and moves one into a dock window when it opens (and back when it closes).
 * A panel draws only inside its root, so it works wherever the root is.
 *
 * Pop-outs: dockview moves a popped-out window's element into another
 * window's document, so code that looks elements up by id uses byId(), which
 * also searches the documents added with addDocument().
 *
 * The registry's pure parts are tested by `node tests/sheet-windows.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWWindows = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var MODES = ['race', 'practice', 'qualifying'];
	var defs = [];
	var byKey = {};
	var mounted = {};
	var docs = [];
	var docFns = [];

	function register(def) {
		if (!def || typeof def.id !== 'string' || !/^[a-z][a-zA-Z0-9-]*$/.test(def.id)) { throw new Error('RWWindows: a window needs an id of letters, digits and dashes'); }
		if (byKey[def.id]) { throw new Error('RWWindows: window "' + def.id + '" is registered twice'); }
		if (typeof def.title !== 'string' || !def.title) { throw new Error('RWWindows: window "' + def.id + '" needs a title'); }
		var d = {
			id: def.id, title: def.title, modes: def.modes || MODES.slice(), entry: !!def.entry, wrap: def.wrap || '',
			render: def.render || function () {}, dispose: def.dispose || function () {}
		};
		defs.push(d);
		byKey[d.id] = d;
		return d;
	}

	/** The windows for a sheet mode, in registration order (the long page's order). */
	function list(mode) {
		return defs.filter(function (d) { return !mode || d.modes.indexOf(mode) >= 0; });
	}

	function get(id) { return byKey[id] || null; }

	/** Forget every window (tests). */
	function reset() { defs = []; byKey = {}; mounted = {}; docs = []; docFns = []; }

	// ── DOM parts (browser only) ────────────────────────────────────────────

	function allDocs() {
		var out = typeof document !== 'undefined' ? [document] : [];
		return out.concat(docs.filter(function (d) { return out.indexOf(d) < 0; }));
	}

	/** document.getElementById across the page and its pop-outs. */
	function byId(id) {
		var all = allDocs();
		for (var i = 0; i < all.length; i++) {
			var el = all[i].getElementById(id);
			if (el) { return el; }
		}
		return null;
	}

	function addDocument(doc) {
		if (docs.indexOf(doc) >= 0) { return; }
		docs.push(doc);
		docFns.forEach(function (fn) { fn(doc); });
	}
	function removeDocument(doc) { var i = docs.indexOf(doc); if (i >= 0) { docs.splice(i, 1); } }

	/**
	 * fn(doc) for the page's document and every pop-out's, now and as each
	 * opens: for the click and key listeners a window needs wherever it is.
	 * A pop-out's listeners go with its document.
	 */
	function eachDocument(fn) {
		docFns.push(fn);
		allDocs().forEach(function (d) { fn(d); });
	}

	/** A window's root element: data-window="<id>", wherever it is now. */
	function rootOf(id) {
		var all = allDocs();
		for (var i = 0; i < all.length; i++) {
			var el = all[i].querySelector('[data-window="' + id + '"]');
			if (el) { return el; }
		}
		return null;
	}

	/** The root and its parts (data-window-part="<id>": a legend, a form under a table) in page order. */
	function partsOf(id, el) {
		var doc = el.ownerDocument;
		if (!doc || !doc.querySelectorAll) { return [el]; }
		var all = Array.prototype.slice.call(doc.querySelectorAll('[data-window="' + id + '"], [data-window-part="' + id + '"]'));
		return all.length ? all : [el];
	}

	/**
	 * Show a window: move its root into `container` (none: leave it where the
	 * page has it) and run its render. Returns the root, or null when this
	 * page has no such panel (another mode, or not set up).
	 */
	function mount(id, container, hub) {
		var d = byKey[id];
		var el = rootOf(id);
		if (!d || !el) { return null; }
		if (mounted[id]) { unmount(id); }
		var pieces = container ? partsOf(id, el) : [el];
		if (container) { pieces.forEach(function (p) { if (p.ownerDocument !== container.ownerDocument) { container.ownerDocument.adoptNode(p); } container.appendChild(p); }); }
		mounted[id] = { el: el, pieces: pieces };
		try {
			d.render(el, hub);
		} catch (e) {
			if (typeof console !== 'undefined') { console.error(new Date().toISOString() + ' RWWindows: ' + id + ' could not be drawn', e); }
		}
		return el;
	}

	/** Close a window: its dispose runs and the root goes back to `park` (when given). */
	function unmount(id, park) {
		var m = mounted[id];
		if (!m) { return; }
		delete mounted[id];
		try { byKey[id].dispose(m.el); } catch (e) {
			if (typeof console !== 'undefined') { console.error(new Date().toISOString() + ' RWWindows: ' + id + ' could not close cleanly', e); }
		}
		if (park) {
			m.pieces.forEach(function (p) {
				if (p.ownerDocument !== park.ownerDocument) { park.ownerDocument.adoptNode(p); }
				park.appendChild(p);
			});
		}
	}

	function isMounted(id) { return !!mounted[id]; }

	return {
		MODES: MODES, register: register, list: list, get: get, reset: reset,
		byId: byId, addDocument: addDocument, eachDocument: eachDocument, removeDocument: removeDocument, rootOf: rootOf,
		mount: mount, unmount: unmount, isMounted: isMounted
	};
});
