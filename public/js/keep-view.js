/*
 * keep-view.js — redrawing a window's body without taking the person's place
 * away. A window that is rebuilt from scratch every second would close an open
 * dropdown, drop keyboard focus and snap a sideways-scrolled table back to its
 * left edge; run() leaves the body alone while a control in it has focus and
 * puts every scroll position back after a rebuild. flash() and fadeOut() let a changed figure's tint
 * run its whole fade and start over when it changes again.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.RWKeepView = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var CONTROLS = { SELECT: 1, INPUT: 1, TEXTAREA: 1 };
	/** What scrolls inside a window body, besides the body itself. */
	var SCROLLERS = '.table-scroll';

	/** A control inside body has focus (its dropdown may be open). */
	function busy(body) {
		var a = body.ownerDocument.activeElement;
		return !!a && a !== body && body.contains(a) && !!CONTROLS[a.tagName];
	}

	function pos(e) { return e ? [e.scrollLeft, e.scrollTop] : null; }
	function put(e, p) { if (e && p) { e.scrollLeft = p[0]; e.scrollTop = p[1]; } }
	/** The scroll box around a window (the dock's body), when it is not the body itself. */
	function dockOf(body) {
		var d = body.closest ? body.closest('.dock-body') : null;
		return d && d !== body ? d : null;
	}

	/**
	 * Draw the body with draw(), unless a control in it has focus: then nothing changes now and again() is
	 * called once, when the focus leaves. force draws anyway (the person just changed something). Returns whether it drew.
	 */
	function run(body, draw, again, force) {
		if (!force && busy(body)) {
			if (again && !body.__keepViewWaiting) {
				body.__keepViewWaiting = true;
				body.addEventListener('focusout', function later() {
					body.removeEventListener('focusout', later);
					body.__keepViewWaiting = false;
					setTimeout(again, 0);
				});
			}
			return false;
		}
		var dock = dockOf(body), at = { body: pos(body), dock: pos(dock), tables: Array.prototype.map.call(body.querySelectorAll(SCROLLERS), pos) };
		draw();
		put(body, at.body);
		put(dock, at.dock);
		Array.prototype.forEach.call(body.querySelectorAll(SCROLLERS), function (e, i) { put(e, at.tables[i]); });
		return true;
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

	return { run: run, busy: busy, fadeOut: fadeOut, flash: flash };
}));
