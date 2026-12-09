/*
 * scroll-keep.js: a window that redraws keeps the person's place in it: where its scrollers were, and which button or field had
 * the focus. Every window redraws by emptying and refilling its
 * own markup, which drops a scroller to the top (its content shrinks to nothing, or the scroller itself is replaced). This
 * remembers each scroller's offsets as the person scrolls it, and puts them back when the redraw has left it at the top.
 * One rule for every window, so no window carries its own. A control that had the focus and was replaced by the redraw
 * (a chip, a button, a field) gives it to the one that stands in its place; a control that is still in the page and still has the focus is left alone.
 *
 * A scroller is known by its window (the nearest data-dock or data-window element) and its place inside it: its id, or its
 * tag and classes with its position among the window's elements of that kind. A scroller that is a window's own box is
 * "self". Offsets are kept per page document, so a pop-out keeps its own.
 *
 *   RWScrollKeep.attach(doc)   start keeping the scrollers of a document (the page's own is attached on load)
 *   RWScrollKeep.hold(box)     before a window rebuilds a box a person may be typing in: the focused field and uncommitted
 *                              typing come back after the rebuild, so a redraw never has to be skipped for them
 */
(function (root) {
	'use strict';
	var OWNER = '[data-dock], [data-window]';

	/** How to find a scroller again inside its window: {sel} a selector, and {idx} its position among that selector's matches; or {self: true}. */
	function describe(el, owner) {
		if (el === owner) { return { self: true }; }
		var sel;
		if (el.id) {
			sel = '#' + (root.CSS && root.CSS.escape ? root.CSS.escape(el.id) : el.id);
		} else {
			var cls = Array.prototype.filter.call(el.classList, function (c) { return /^[A-Za-z_][\w-]*$/.test(c); });
			sel = el.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '');
		}
		var all = owner.querySelectorAll(sel);
		return { sel: sel, idx: Array.prototype.indexOf.call(all, el) };
	}

	function ownerAttr(owner) { return owner.hasAttribute('data-dock') ? 'data-dock' : 'data-window'; }

	function find(doc, m) {
		var owner = doc.querySelector('[' + m.attr + '="' + m.val + '"]');
		if (!owner) { return null; }
		if (m.d.self) { return owner; }
		var all = owner.querySelectorAll(m.d.sel);
		return all[m.d.idx] || null;
	}

	// Text a person has typed and not yet committed (no change event since): hold() keeps it through a redraw.
	var typed = typeof WeakSet === 'function' ? new WeakSet() : null;
	function track(doc) {
		doc.addEventListener('input', function (e) { if (e.isTrusted && typed) { typed.add(e.target); } }, true);
		doc.addEventListener('change', function (e) { if (e.isTrusted && typed) { typed.delete(e.target); } }, true);
	}
	/** A control told apart from its look-alikes: what it is and what it is for, never where it is. */
	function keyOf(el) {
		var data = {};
		Array.prototype.forEach.call(el.attributes, function (a) { if (/^data-/.test(a.name)) { data[a.name] = a.value; } });
		return [el.tagName, el.type || '', el.id || '', el.name || '', el.getAttribute('aria-label') || '', JSON.stringify(data)].join('|');
	}
	function sameKind(box, key) {
		return Array.prototype.filter.call(box.querySelectorAll('input, textarea'), function (e) { return keyOf(e) === key; });
	}
	/**
	 * Call just before a window rebuilds a box that may hold a field the person is in (a redraw while one has the focus must
	 * still show what changed elsewhere). The rebuilt box gets back, once the rebuild is done: the focused field with its
	 * caret, and the text of every field with typing not yet committed. Every other field shows its new value.
	 */
	function hold(box) {
		var doc = box.ownerDocument;
		var active = doc.activeElement;
		var seen = {};
		var keep = [];
		Array.prototype.forEach.call(box.querySelectorAll('input, textarea'), function (el) {
			var key = keyOf(el);
			var nth = seen[key] = (seen[key] === undefined ? 0 : seen[key] + 1);
			var isFocus = el === active;
			var dirty = !!typed && typed.has(el);
			if (!isFocus && !dirty) { return; }
			keep.push({ key: key, nth: nth, focus: isFocus, dirty: dirty, value: el.value, start: el.selectionStart, end: el.selectionEnd });
		});
		if (!keep.length) { return; }
		Promise.resolve().then(function () {
			keep.forEach(function (k) {
				var el = sameKind(box, k.key)[k.nth];
				if (!el) { return; }
				if (k.dirty && el.value !== k.value) { el.value = k.value; }
				if (k.dirty && typed) { typed.add(el); }
				if (k.focus) {
					el.focus({ preventScroll: true });
					if (el.value === k.value) { try { el.setSelectionRange(k.start, k.end); } catch (e) { /* no caret in this kind of field */ } }
				}
			});
		});
	}

	var canScroll = function (el) { return el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth; };

	function keep(doc) {
		var mem = {};
		track(doc);
		doc.addEventListener('scroll', function (e) {
			var el = e.target;
			if (!el || el.nodeType !== 1 || !el.closest) { return; }
			// A window emptied for a redraw drops to the top with nothing to scroll: that is not a choice to remember.
			if (!canScroll(el) && el.scrollTop === 0 && el.scrollLeft === 0) { return; }
			var owner = el.closest(OWNER);
			if (!owner) { return; }
			var attr = ownerAttr(owner);
			var val = owner.getAttribute(attr);
			var d = describe(el, owner);
			mem[attr + '=' + val + '|' + (d.self ? 'self' : d.sel + '|' + d.idx)] = { attr: attr, val: val, d: d, x: el.scrollLeft, y: el.scrollTop };
		}, true);
		var focused = null;   // the control in a window that last had the focus: its element and how to find it again
		doc.addEventListener('focusin', function (e) {
			var el = e.target;
			var owner = el && el.closest ? el.closest(OWNER) : null;
			if (owner && owner !== el) { focused = { el: el, attr: ownerAttr(owner), val: owner.getAttribute(ownerAttr(owner)), d: describe(el, owner) }; }
		}, true);
		// Focus leaving a control that is still in the page is the person's choice; one leaving because the control was removed is not.
		// (Removing a focused control fires this too, before it leaves the page: so the question is asked a moment later.)
		doc.addEventListener('focusout', function (e) {
			setTimeout(function () { if (focused && focused.el === e.target && e.target.isConnected && doc.activeElement !== e.target) { focused = null; } }, 0);
		}, true);
		var refocus = function () {
			if (!focused) { return; }
			var a = doc.activeElement;
			if (a && a !== doc.body) { if (a !== focused.el && !(a.closest && a.closest(OWNER))) { focused = null; } return; }
			// The control itself, taken out and put back; or the one that now stands in its place.
			var el = focused.el.isConnected ? focused.el : find(doc, focused);
			if (el && typeof el.focus === 'function') { el.focus({ preventScroll: true }); focused.el = el; }
		};
		var restore = function () {
			refocus();
			Object.keys(mem).forEach(function (k) {
				var m = mem[k];
				var el = find(doc, m);
				if (!el || !canScroll(el)) { return; }
				if (m.y > 0 && el.scrollTop === 0) { el.scrollTop = m.y; }
				if (m.x > 0 && el.scrollLeft === 0) { el.scrollLeft = m.x; }
			});
		};
		var Obs = (doc.defaultView && doc.defaultView.MutationObserver) || root.MutationObserver;
		if (Obs && doc.body) { new Obs(restore).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] }); }
	}

	var seen = [];
	function attach(doc) {
		if (!doc || seen.indexOf(doc) >= 0) { return; }
		seen.push(doc);
		keep(doc);
	}

	root.RWScrollKeep = { attach: attach, hold: hold };
	if (typeof document !== 'undefined') {
		if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', function () { attach(document); }); } else { attach(document); }
	}
}(typeof window !== 'undefined' ? window : globalThis));
