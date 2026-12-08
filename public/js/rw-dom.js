/*
 * rw-dom.js: the small DOM helpers every panel used to write for itself. Standalone.
 *
 *   el(tag, cls, text)   an element with a class and text (text left off when undefined or null)
 *   svg(tag, attrs, text) an SVG element with its attributes and text
 *   clear(node)          removes the children
 *   throttle(fn, minMs)  fn runs at once on the first call; calls inside minMs of a run collapse to one more run when the
 *                        wait is over, so runs are never closer than minMs and the last call is never lost
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.RWDom = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined && text !== null) { e.textContent = text; }
		return e;
	}

	function svg(tag, attrs, text) {
		var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
		Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
		if (text !== undefined && text !== null) { e.textContent = text; }
		return e;
	}

	function clear(node) { node.textContent = ''; }

	/** now() and the timer functions are parameters so a test can run time by hand. */
	function throttle(fn, minMs, clock) {
		var c = clock || { now: function () { return Date.now(); }, setTimeout: function (f, ms) { return setTimeout(f, ms); } };
		var last = null, timer = null;
		function run() { last = c.now(); timer = null; fn(); }
		return function () {
			if (timer !== null) { return; }
			var wait = last === null ? 0 : last + minMs - c.now();
			if (wait <= 0) { run(); } else { timer = c.setTimeout(run, wait); }
		};
	}

	return { el: el, svg: svg, clear: clear, throttle: throttle };
}));
