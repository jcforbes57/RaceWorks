/*
 * extra-picks.js — a window's own extra choices beyond the comparison set: the Driver report's drivers from
 * other cars, the Stints window's cars. One picker for both.
 *
 * bar() puts an "Add …" select (options grouped, updated in place) and a chip with a remove × per pick into a
 * window's top bar (keep-view.js), built once. The picks are kept per person and per event in the control
 * screen's prefs ({ picks: { event id: { kind: [value] } } }); read() and write() are that document's one
 * reader and writer, and src/UserPrefs.php checks the same shape.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.RWExtraPicks = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	/** The kinds of pick, each a list of values: a driver is "car|name", a car its number. */
	var KINDS = { drivers: /^[A-Za-z0-9]{1,6}\|[^|]{1,60}$/, cars: /^[A-Za-z0-9]{1,6}$/ };
	var MAX_PICKS = 12;
	var MAX_EVENTS = 20;
	var EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

	/** A kind's list as kept: known values, each once, at most MAX_PICKS. */
	function cleanList(kind, list) {
		var ok = KINDS[kind];
		if (!ok || !Array.isArray(list)) { return []; }
		return list.filter(function (v, i) { return typeof v === 'string' && ok.test(v) && list.indexOf(v) === i; }).slice(0, MAX_PICKS);
	}

	/** One event's picks from the saved document: { drivers: [], cars: [] }. */
	function read(saved, eventId) {
		var mine = saved && typeof saved === 'object' && saved[eventId] && typeof saved[eventId] === 'object' ? saved[eventId] : {};
		var out = {};
		Object.keys(KINDS).forEach(function (k) { out[k] = cleanList(k, mine[k]); });
		return out;
	}

	/** The saved document with this event's picks put in as the newest; empty events dropped, at most MAX_EVENTS kept. */
	function write(saved, eventId, picks) {
		var all = {};
		Object.keys(saved && typeof saved === 'object' ? saved : {}).forEach(function (id) {
			if (id !== eventId && EVENT_ID.test(id)) { all[id] = read(saved, id); }
		});
		if (EVENT_ID.test(String(eventId || ''))) { all[eventId] = read({ x: picks }, 'x'); }
		var out = {};
		Object.keys(all).filter(function (id) {
			return Object.keys(KINDS).some(function (k) { return all[id][k].length; });
		}).slice(-MAX_EVENTS).forEach(function (id) {
			out[id] = {};
			Object.keys(KINDS).forEach(function (k) { if (all[id][k].length) { out[id][k] = all[id][k]; } });
		});
		return out;
	}

	function el(doc, tag, cls, text) {
		var e = doc.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}

	/** Bring parent's children up to date with items, reusing the element at each place (an open select stays open). */
	function sync(parent, items, make, same, fill) {
		items.forEach(function (it, i) {
			var e = parent.children[i];
			if (!e || !same(e, it)) {
				var n = make(it);
				if (e) { parent.replaceChild(n, e); } else { parent.appendChild(n); }
				e = n;
			}
			fill(e, it);
		});
		while (parent.children.length > items.length) { parent.removeChild(parent.lastChild); }
	}

	/**
	 * The picker in a window's top bar, built once under key and brought up to date on each draw. o: { label ("Add
	 * driver"), groups: [{ label, items: [{ value, label }] }], picked: [{ value, label }], empty (said when there
	 * is nothing to pick), onAdd(value), onRemove(value) }. Picked values are not offered again.
	 */
	function bar(K, top, key, o) {
		var box = K.slot(top, key, function () {
			var doc = top.ownerDocument;
			var b = el(doc, 'div', 'cw-bar xp-bar');
			var sel = el(doc, 'select', 'xp-add');
			sel.appendChild(el(doc, 'option', '', ''));
			sel.addEventListener('change', function () {
				var v = sel.value;
				sel.value = '';
				if (v && b.__o) { b.__o.onAdd(v); }
			});
			b.appendChild(sel);
			b.appendChild(el(doc, 'span', 'muted small xp-empty'));
			b.appendChild(el(doc, 'span', 'xp-chips'));
			b.addEventListener('click', function (e) {
				var x = e.target.closest ? e.target.closest('.xp-x') : null;
				if (x && b.__o) { b.__o.onRemove(x.getAttribute('data-value')); }
			});
			return b;
		});
		box.__o = o;
		var doc = box.ownerDocument;
		var sel = box.querySelector('.xp-add');
		var taken = {};
		o.picked.forEach(function (p) { taken[p.value] = true; });
		var groups = o.groups.map(function (g) {
			return { label: g.label, items: g.items.filter(function (it) { return !taken[it.value]; }) };
		}).filter(function (g) { return g.items.length; });
		sel.setAttribute('aria-label', o.label);
		sel.options[0].textContent = o.label + '…';
		var head = sel.options[0];
		// The groups follow the first option, each kept in place.
		var have = Array.prototype.filter.call(sel.children, function (e) { return e.tagName === 'OPTGROUP'; });
		groups.forEach(function (g, i) {
			var og = have[i];
			if (!og) { og = el(doc, 'optgroup'); sel.appendChild(og); }
			if (og.label !== g.label) { og.label = g.label; }
			sync(og, g.items, function () { return el(doc, 'option'); }, function () { return true; }, function (e, it) {
				if (e.value !== it.value) { e.value = it.value; }
				if (e.textContent !== it.label) { e.textContent = it.label; }
			});
		});
		have.slice(groups.length).forEach(function (og) { sel.removeChild(og); });
		if (sel.firstChild !== head) { sel.insertBefore(head, sel.firstChild); }
		sel.hidden = !groups.length;
		var empty = box.querySelector('.xp-empty');
		empty.textContent = groups.length || o.picked.length ? '' : o.empty || '';
		empty.hidden = !empty.textContent;
		sync(box.querySelector('.xp-chips'), o.picked, function () {
			var c = el(doc, 'span', 'xp-chip');
			c.appendChild(el(doc, 'span', 'xp-name'));
			var x = el(doc, 'button', 'xp-x', '×');
			x.type = 'button';
			c.appendChild(x);
			return c;
		}, function () { return true; }, function (c, p) {
			var name = c.firstChild;
			if (name.textContent !== p.label) { name.textContent = p.label; }
			var x = c.lastChild;
			if (x.getAttribute('data-value') !== p.value) { x.setAttribute('data-value', p.value); x.setAttribute('aria-label', 'Remove ' + p.label); x.title = 'Remove ' + p.label; }
		});
		return box;
	}

	return { KINDS: KINDS, MAX_PICKS: MAX_PICKS, MAX_EVENTS: MAX_EVENTS, read: read, write: write, bar: bar };
}));
