/*
 * rw-help.js: what a window's figures mean, one click away. A window keeps its explanation in a hidden block inside
 * itself. A small "?" at the window's header (the control screen's tab bar, a run sheet section's heading) opens all of
 * the window's blocks in one popover over the page; nothing shifts when it opens. Esc, a click outside or the "?" again
 * closes it. The ? key opens or closes the one for the window under the pointer.
 *
 *   RWHelp.rich(id, lead, items)   a hidden help block for the window it is appended to: a one-line lead, then bullets
 *   RWHelp.text(id, text)          the same holding one paragraph
 *   RWHelp.create(nodes, id)       the same holding the given nodes
 *   RWHelp.button(winId)           a "?" button for a window; RWHelp.attach(button, winId) makes any button one
 *   RWHelp.has(winId, doc)         whether the window holds any help now
 *   RWHelp.refresh(button)         after the button's window changed (a tab switch): redraw its open popover, or close it
 *   RWHelp.close()                 close the open popover
 *
 * A block belongs to the window around it (data-window), or to the one named by data-window-part; one with neither
 * stands alone. The node tests cover titleOf, parts and place.
 */
(function (root) {
	'use strict';
	var WIDTH = 420;
	var MARGIN = 8;

	/** A help block's text as {lead, items}: the lead one short sentence, the items the bullets that apply (empty ones dropped). */
	function parts(lead, items) {
		return { lead: String(lead || ''), items: (items || []).filter(function (x) { return typeof x === 'string' && x.trim() !== ''; }) };
	}

	/** A subheading from a block's id: "driver-choice-help" is "Driver choice". */
	function titleOf(id) {
		var s = String(id || '').replace(/-help$/, '').replace(/-/g, ' ').trim();
		return s.charAt(0).toUpperCase() + s.slice(1);
	}

	/**
	 * Where the popover goes: {left, top, width, maxHeight}. anchor: {left, right, bottom} of the "?" (or of the bar it
	 * sits in); view: {w, h}; alignRight: grow leftward from the anchor's right edge, for a button at the end of a bar.
	 */
	function place(anchor, view, alignRight) {
		var width = Math.min(WIDTH, Math.max(160, view.w - 2 * MARGIN));
		var left = alignRight ? anchor.right - width : anchor.left;
		left = Math.max(MARGIN, Math.min(left, view.w - width - MARGIN));
		var top = anchor.bottom + 2;
		return { left: left, top: top, width: width, maxHeight: Math.max(120, view.h - top - MARGIN) };
	}

	var api = { parts: parts, titleOf: titleOf, place: place };

	if (typeof document !== 'undefined') {
		var current = null;       // {btn, pop, doc, off}: the open popover
		var SRC = '.rw-help-src';
		var HEADING = 'h1, h2, h3, h4, summary';

		/** The window a block belongs to; a block with no window is its own. */
		var ownerOf = function (src) {
			var part = src.getAttribute('data-window-part');
			if (part) { return part; }
			var w = src.closest('[data-window]');
			return w ? w.getAttribute('data-window') : src.getAttribute('data-help');
		};
		/** The window's blocks, in page order. */
		var blocksOf = function (winId, doc) {
			return Array.prototype.filter.call((doc || document).querySelectorAll(SRC), function (s) { return ownerOf(s) === winId; });
		};
		api.has = function (winId, doc) { return !!winId && blocksOf(winId, doc).length > 0; };

		api.create = function (nodes, id) {
			var d = document.createElement('div');
			d.className = 'rw-help-src';
			d.hidden = true;
			d.setAttribute('data-help', id);
			var body = document.createElement('div');
			body.className = 'rw-help-body';
			(Array.isArray(nodes) ? nodes : [nodes]).forEach(function (n) { body.appendChild(typeof n === 'string' ? document.createTextNode(n) : n); });
			d.appendChild(body);
			return d;
		};
		api.text = function (id, text) {
			var p = document.createElement('p');
			p.className = 'hint';
			p.textContent = text;
			return api.create([p], id);
		};
		api.rich = function (id, lead, items) {
			var t = parts(lead, items);
			var nodes = [];
			var p = document.createElement('p');
			p.className = 'hint';
			p.textContent = t.lead;
			nodes.push(p);
			if (t.items.length) {
				var ul = document.createElement('ul');
				ul.className = 'help-list';
				t.items.forEach(function (x) { var li = document.createElement('li'); li.textContent = x; ul.appendChild(li); });
				nodes.push(ul);
			}
			return api.create(nodes, id);
		};

		// ── The popover ──────────────────────────────────────────────────────

		var fill = function (pop, winId, doc) {
			pop.textContent = '';
			var blocks = blocksOf(winId, doc);
			blocks.forEach(function (src) {
				var sec = doc.createElement('section');
				sec.className = 'rw-help-pop-block';
				if (blocks.length > 1) {
					var h = doc.createElement('h4');
					h.className = 'rw-help-pop-title';
					h.textContent = src.getAttribute('data-help-title') || titleOf(src.getAttribute('data-help'));
					sec.appendChild(h);
				}
				var body = src.querySelector('.rw-help-body');
				Array.prototype.forEach.call(body ? body.childNodes : [], function (n) { sec.appendChild(n.cloneNode(true)); });
				pop.appendChild(sec);
			});
			return blocks.length;
		};
		var anchorOf = function (btn) {
			var bar = btn.closest('.dv-tabs-and-actions-container');
			var r = btn.getBoundingClientRect();
			var b = bar ? bar.getBoundingClientRect() : r;
			return { rect: { left: r.left, right: r.right, bottom: b.bottom }, right: !!bar };
		};
		var position = function () {
			if (!current) { return; }
			if (!current.btn.isConnected) { api.close(); return; }
			var win = current.doc.defaultView;
			var a = anchorOf(current.btn);
			var p = place(a.rect, { w: win.innerWidth, h: win.innerHeight }, a.right);
			var s = current.pop.style;
			s.left = p.left + 'px'; s.top = p.top + 'px'; s.width = p.width + 'px'; s.maxHeight = p.maxHeight + 'px';
		};

		api.close = function () {
			if (!current) { return; }
			var c = current;
			current = null;
			c.off();
			c.pop.remove();
			c.btn.setAttribute('aria-expanded', 'false');
			c.btn.classList.remove('rw-help-btn-on');
		};

		var open = function (btn) {
			var doc = btn.ownerDocument;
			var pop = doc.createElement('div');
			pop.className = 'rw-help-pop';
			pop.setAttribute('role', 'dialog');
			pop.setAttribute('aria-label', 'Help');
			if (!fill(pop, btn.getAttribute('data-help-btn'), doc)) { return; }
			doc.body.appendChild(pop);
			var win = doc.defaultView;
			var onKey = function (e) { if (e.key === 'Escape') { api.close(); } };
			// A press on any "?" is left to its click, so the button that opened the popover closes it again. A press on a tab
			// of the same bar is a tab switch: the help follows it.
			var onDown = function (e) {
				var t = e.target;
				if (pop.contains(t) || !t.closest || t.closest('[data-help-btn]')) { return; }
				var bar = btn.closest('.dv-tabs-and-actions-container');
				if (bar && t.closest('.dv-tab') && bar.contains(t)) { return; }
				api.close();
			};
			var onMove = function (e) { if (!pop.contains(e.target)) { position(); } };
			doc.addEventListener('keydown', onKey, true);
			doc.addEventListener('pointerdown', onDown, true);
			doc.addEventListener('scroll', onMove, true);
			win.addEventListener('resize', position);
			current = {
				btn: btn, pop: pop, doc: doc,
				off: function () {
					doc.removeEventListener('keydown', onKey, true);
					doc.removeEventListener('pointerdown', onDown, true);
					doc.removeEventListener('scroll', onMove, true);
					win.removeEventListener('resize', position);
				}
			};
			btn.setAttribute('aria-expanded', 'true');
			btn.classList.add('rw-help-btn-on');
			position();
		};

		var toggle = function (btn) {
			var was = current && current.btn === btn;
			api.close();
			if (!was) { open(btn); }
		};

		api.attach = function (btn, winId) {
			btn.setAttribute('data-help-btn', winId);
			btn.setAttribute('aria-haspopup', 'dialog');
			if (!btn.hasAttribute('aria-expanded')) { btn.setAttribute('aria-expanded', 'false'); }
			if (!btn.hasAttribute('data-help-wired')) {
				btn.setAttribute('data-help-wired', '');
				btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); toggle(btn); });
			}
			return btn;
		};
		api.button = function (winId) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'rw-help-btn';
			b.textContent = '?';
			b.title = 'What this window shows';
			b.setAttribute('aria-label', 'What this window shows');
			return api.attach(b, winId);
		};
		api.refresh = function (btn) {
			if (!current || current.btn !== btn) { return; }
			if (!fill(current.pop, btn.getAttribute('data-help-btn'), current.doc)) { api.close(); return; }
			position();
		};

		// ── Run sheet and other pages: a "?" at each window's heading ────────

		var scan = function () {
			var seen = {};
			Array.prototype.forEach.call(document.querySelectorAll(SRC), function (src) {
				var id = ownerOf(src);
				if (seen[id]) { return; }
				seen[id] = true;
				if (document.querySelector('[data-help-btn="' + id + '"]')) { return; }
				var scope = document.querySelector('[data-window="' + id + '"]');
				var heading = scope ? scope.querySelector(HEADING) : null;
				var b = api.button(id);
				b.classList.add('rw-help-btn-heading');
				if (heading) { heading.appendChild(b); } else if (scope) { scope.insertBefore(b, scope.firstChild); } else { src.before(b); }
			});
		};
		var scanTimer = null;
		var watch = function () {
			if (document.getElementById('screen-dock')) { return; }   // the control screen puts a "?" in each window's tab bar
			scan();
			if (typeof MutationObserver === 'function') {
				new MutationObserver(function () { clearTimeout(scanTimer); scanTimer = setTimeout(scan, 150); }).observe(document.body, { childList: true, subtree: true });
			}
		};

		// ── The ? key: the window under the pointer ──────────────────────────

		var hovered = '';
		document.addEventListener('pointerover', function (e) {
			var t = e.target && e.target.closest ? e.target.closest('[data-dock], [data-window]') : null;
			hovered = t ? (t.getAttribute('data-dock') || t.getAttribute('data-window')) : '';
		});
		document.addEventListener('keydown', function (e) {
			if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) { return; }
			var t = e.target;
			if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) { return; }
			e.preventDefault();
			if (current) { api.close(); return; }
			var btns = Array.prototype.filter.call(document.querySelectorAll('[data-help-btn]'), function (b) { return !b.hidden && b.offsetParent !== null; });
			var pick = btns.filter(function (b) { return b.getAttribute('data-help-btn') === hovered; })[0] || btns[0];
			if (pick) { toggle(pick); }
		});

		if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', watch); } else { watch(); }
	}

	root.RWHelp = api;
	if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
}(typeof window !== 'undefined' ? window : globalThis));
