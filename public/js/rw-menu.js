/*
 * rw-menu.js: the small floating menu (the control screen's Open window menu, the lap table's column menu, the column
 * groups' check lists). One implementation of what such a menu must do: stay on screen (capped at the viewport height,
 * scrolling inside), take the keyboard (arrows, Home/End, PageUp/PageDown, Esc, Space/Enter), and keep the focused row
 * in view.
 *
 *   RWMenu.open({ x, y, el, doc, entries })
 *     entries: a function returning the rows, called again after a check is toggled:
 *       { head: 'Text' }                       a small heading
 *       { note: 'Text' }                       a line of text
 *       { label, run }                         a button: runs, then the menu closes
 *       { label, checked, run }                a check: runs and the menu stays, redrawn
 *   RWMenu.close(), RWMenu.place(el, x, y), RWMenu.keepInView(row, box)
 */
(function (root) {
	'use strict';

	var current = null;   // { menu, onDoc, onKey }

	/** Scroll a box just enough that el is fully inside it (geometry, so it holds in every browser and for a rebuilt list). */
	function keepInView(el, box) {
		if (!el || !box) { return; }
		var r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
		if (r.top < b.top) { box.scrollTop -= b.top - r.top; } else if (r.bottom > b.bottom) { box.scrollTop += r.bottom - b.bottom; }
	}

	/**
	 * Put a fixed-position popup at (x, y) so all of it is on screen: capped at the viewport height (it scrolls inside),
	 * flipped above the point when it does not fit below, shifted left when it would pass the right edge.
	 */
	function place(el, x, y) {
		var M = 8;
		var win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
		el.style.maxHeight = (win.innerHeight - 2 * M) + 'px';
		var h = el.offsetHeight, w = el.offsetWidth;
		var top = y;
		if (top + h > win.innerHeight - M) { top = y - h >= M ? y - h : win.innerHeight - M - h; }
		el.style.top = Math.max(M, top) + 'px';
		el.style.left = Math.max(M, Math.min(x, win.innerWidth - M - w)) + 'px';
	}

	function close() {
		if (!current) { return; }
		var c = current;
		current = null;
		c.menu.hidden = true;
		c.doc.removeEventListener('mousedown', c.onDoc, true);
		c.doc.removeEventListener('keydown', c.onKey, true);
		if (c.menu.dataset.rwMenuOwned) { c.menu.remove(); }
		if (c.back && c.back.isConnected) { try { c.back.focus(); } catch (e) { /* gone */ } }
	}

	function items(menu) { return Array.prototype.slice.call(menu.querySelectorAll('button')); }

	function open(o) {
		close();
		var doc = o.doc || document;
		var menu = o.el;
		if (!menu) {
			menu = doc.createElement('div');
			menu.className = 'ctx-menu';
			menu.dataset.rwMenuOwned = '1';
			doc.body.appendChild(menu);
		}
		menu.setAttribute('role', 'menu');
		var back = doc.activeElement;

		function render(focusAt) {
			var top = menu.scrollTop;
			menu.textContent = '';
			o.entries().forEach(function (e) {
				var row;
				if (e.head !== undefined) {
					row = doc.createElement('div');
					row.className = 'ctx-head';
					row.textContent = e.head;
				} else if (e.note !== undefined) {
					row = doc.createElement('p');
					row.className = 'muted small';
					row.textContent = e.note;
				} else {
					row = doc.createElement('button');
					row.type = 'button';
					row.textContent = e.label;
					if (e.checked === undefined) {
						row.setAttribute('role', 'menuitem');
						row.addEventListener('click', function () { close(); e.run(); });
					} else {
						row.setAttribute('role', 'menuitemcheckbox');
						row.setAttribute('aria-checked', e.checked ? 'true' : 'false');
						row.classList.add('ctx-check');
						row.addEventListener('click', function () {
							var at = items(menu).indexOf(row);
							e.run(!e.checked);
							render(at);
						});
					}
				}
				menu.appendChild(row);
			});
			menu.scrollTop = top;
			var list = items(menu);
			var f = list[focusAt === undefined ? 0 : Math.min(focusAt, list.length - 1)];
			if (f) { f.focus(); keepInView(f, menu); }
		}

		menu.onkeydown = function (e) {
			var list = items(menu);
			var at = list.indexOf(doc.activeElement);
			var page = Math.max(1, Math.floor(menu.clientHeight / ((list[0] && list[0].offsetHeight) || 28)) - 1);
			var to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1, PageDown: at + page, PageUp: at - page }[e.key];
			if (to === undefined || !list.length) { return; }
			e.preventDefault();
			var target = list[Math.max(0, Math.min(list.length - 1, to))];
			target.focus();
			keepInView(target, menu);
		};
		var onDoc = function (e) { if (!menu.contains(e.target)) { close(); } };
		var onKey = function (e) { if (e.key === 'Escape') { e.preventDefault(); close(); } };
		doc.addEventListener('mousedown', onDoc, true);
		doc.addEventListener('keydown', onKey, true);

		menu.hidden = false;
		render(0);
		place(menu, o.x || 0, o.y || 0);
		current = { menu: menu, doc: doc, onDoc: onDoc, onKey: onKey, back: back };
		// Placing can change the height (a cap, a flip): the first row is still the one in view.
		var first = items(menu)[0];
		if (first) { first.focus(); keepInView(first, menu); }
		return menu;
	}

	root.RWMenu = { open: open, close: close, place: place, keepInView: keepInView };
}(typeof window !== 'undefined' ? window : this));
