/*
 * keep-view.js — a window body that is redrawn every second without taking the person's place away.
 *
 * parts(host) splits a body into a top bar, built once and updated in place (a picker keeps its element,
 * focus and open dropdown), and the view under it, which is rebuilt on each draw. run() puts every scroll position back after a rebuild. options() brings a select's option list up
 * to date without replacing it. flash() and fadeOut() let a changed figure's tint run its whole fade and
 * start over when it changes again.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.RWKeepView = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	/** What scrolls inside a window body, besides the body itself. */
	var SCROLLERS = '.table-scroll';

	function div(doc, cls) { var d = doc.createElement('div'); d.className = cls; return d; }

	/**
	 * The host's two parts { top, view }, made on first use. The bar is hidden until a draw puts something in it
	 * with slot().
	 */
	function parts(host) {
		var p = host.__keepParts;
		if (p && p.view.parentNode === host) { return p; }
		var doc = host.ownerDocument;
		host.textContent = '';
		p = host.__keepParts = { top: div(doc, 'cw-top'), view: div(doc, 'cw-view') };
		p.top.hidden = true;
		host.appendChild(p.top);
		host.appendChild(p.view);
		return p;
	}

	/** The bar's element for key, built by build() the first time; the bar is shown. */
	function slot(bar, key, build) {
		var found = null;
		Array.prototype.forEach.call(bar.children, function (e) { if (e.getAttribute('data-slot') === key) { found = e; } });
		if (!found) {
			found = build();
			found.setAttribute('data-slot', key);
			bar.appendChild(found);
		}
		// Only a change is written: a bar toggled hidden and shown on every draw closes an open dropdown in it.
		bar.__used = true;
		if (bar.hidden) { bar.hidden = false; }
		return found;
	}

	/** Call before a draw: the bar stays shown unless the draw leaves it unused (see settle). */
	function begin(bar) { bar.__used = false; }
	/** Call after a draw: hide the bar if the draw put nothing in it. A bar that stays as it is is not touched. */
	function settle(bar) { if (!bar.__used && !bar.hidden) { bar.hidden = true; } }

	/** Make sel's options items ([{ value, label }]) and select value, touching the options only where they differ. */
	function options(sel, items, value) {
		var have = Array.prototype.slice.call(sel.options);
		var same = have.length === items.length && have.every(function (o, i) { return o.value === items[i].value && o.textContent === items[i].label; });
		if (!same) {
			// Keep the options that still stand, add or drop the rest, so an open list is not torn down.
			var doc = sel.ownerDocument;
			items.forEach(function (it, i) {
				var o = sel.options[i];
				if (!o) { o = doc.createElement('option'); sel.appendChild(o); }
				if (o.value !== it.value) { o.value = it.value; }
				if (o.textContent !== it.label) { o.textContent = it.label; }
			});
			while (sel.options.length > items.length) { sel.remove(sel.options.length - 1); }
		}
		if (sel.value !== value) { sel.value = value; }
	}

	/** The order for a list that must not move under an open dropdown: the values it has, still wanted, then the new ones. */
	function frozenOrder(have, want) {
		var kept = have.filter(function (v) { return want.indexOf(v) >= 0; });
		return kept.concat(want.filter(function (v) { return kept.indexOf(v) < 0; }));
	}

	function pos(e) { return e ? [e.scrollLeft, e.scrollTop] : null; }
	function put(e, p) { if (e && p) { e.scrollLeft = p[0]; e.scrollTop = p[1]; } }

	/** Run draw(), which rebuilds the host's view, and put the scroll positions back (the host, its dock, each table). */
	function run(host, draw) {
		var dock = host.closest ? host.closest('.dock-body') : null;
		if (dock === host) { dock = null; }
		var at = { host: pos(host), dock: pos(dock), tables: Array.prototype.map.call(host.querySelectorAll(SCROLLERS), pos) };
		draw();
		put(host, at.host);
		put(dock, at.dock);
		Array.prototype.forEach.call(host.querySelectorAll(SCROLLERS), function (e, i) { put(e, at.tables[i]); });
	}

	/** Take a class off an element in container when its animation ends, so it fades out whole and is not cut short by a redraw. */
	function fadeOut(container, cls) {
		container.addEventListener('animationend', function (e) { if (e.target.classList) { e.target.classList.remove(cls); } });
	}

	/** Start cls's animation on each of cells afresh, also on one still fading. One reflow serves them all. */
	function flash(container, cells, cls) {
		if (!cells.length) { return; }
		cells.forEach(function (e) { e.classList.remove(cls); });
		void container.offsetWidth;
		cells.forEach(function (e) { e.classList.add(cls); });
	}

	return { frozenOrder: frozenOrder, parts: parts, begin: begin, settle: settle, slot: slot, options: options, run: run, fadeOut: fadeOut, flash: flash };
}));
