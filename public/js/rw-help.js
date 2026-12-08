/*
 * rw-help.js: explanations kept out of the way. A long paragraph that says what a window's figures mean sits behind a small
 * ⓘ, closed until opened; it opens inline, just below. One switch ("Show help": the ? key, or the ⋯ menu) opens or closes
 * every block on the page. Which blocks a person has open, and the switch, are kept in their server preferences
 * (/me/prefs/sheet-help), so they follow the person to every device.
 *
 *   RWHelp.create(nodes, id)   a new <details class="help"> holding the nodes (id: the block's name in the preferences)
 *   RWHelp.text(id, text)      the same holding one paragraph
 *   RWHelp.rich(id, lead, items)  the same holding a one-line lead and a bullet list; empty items are left out
 *   RWHelp.bind(details)       makes a <details class="help" data-help="id"> from the server follow the saved state
 *   RWHelp.use(saved)          the saved state ({all, open}) from the page's boot; call before the first block is made
 *   RWHelp.toggleAll()         the switch; RWHelp.isAll() says which way it is
 *
 * The state rules (isOpen, openOne, setAll) are pure and exported for the node tests.
 */
(function (root) {
	'use strict';
	var URL = '/me/prefs/sheet-help';
	var MAX_OPEN = 64;

	// ── State: {all, open: {id: true}} ─────────────────────────────────────

	function clean(saved) {
		var open = {};
		if (saved && Array.isArray(saved.open)) { saved.open.slice(0, MAX_OPEN).forEach(function (id) { if (typeof id === 'string') { open[id] = true; } }); }
		return { all: !!(saved && saved.all), open: open };
	}
	/** Whether the block is open: when the switch is on every one is, else the ones opened one at a time. */
	function isOpen(state, id) { return state.all || !!state.open[id]; }
	/**
	 * The state after the person opens or closes one block. Closing one while the switch is on turns the switch off and
	 * leaves the others open (ids: the blocks on the page now).
	 */
	function openOne(state, id, on, ids) {
		var open = Object.assign({}, state.open);
		if (state.all && !on) {
			open = {};
			(ids || []).forEach(function (other) { if (other !== id) { open[other] = true; } });
			return { all: false, open: open };
		}
		if (on) { open[id] = true; } else { delete open[id]; }
		return { all: state.all, open: open };
	}
	/** The switch: every block open, or none. */
	function setAll(state, on) { return { all: !!on, open: {} }; }
	function toSaved(state) { return { v: 1, all: state.all, open: Object.keys(state.open).slice(0, MAX_OPEN) }; }

	/** A help block's text as {lead, items}: the lead one short sentence, the items the bullets that apply (empty ones dropped). */
	function parts(lead, items) {
		return { lead: String(lead || ''), items: (items || []).filter(function (x) { return typeof x === 'string' && x.trim() !== ''; }) };
	}

	var api = { parts: parts, clean: clean, isOpen: isOpen, openOne: openOne, setAll: setAll, toSaved: toSaved };

	// ── The page ───────────────────────────────────────────────────────────

	if (typeof document !== 'undefined') {
		var state = clean(null);
		var blocks = [];        // every block made on this page, in whatever document it is now in
		var timer = null;
		var pending = false;    // a change made by this code, not by a person's click

		var live = function () {
			blocks = blocks.filter(function (d) { return d.isConnected; });
			return blocks;
		};
		var ids = function () { return live().map(function (d) { return d.getAttribute('data-help'); }); };
		var save = function () {
			clearTimeout(timer);
			timer = setTimeout(function () {
				if (root.RW && root.RW.postJSON) { root.RW.postJSON(URL, { layout: toSaved(state) }).catch(function () { /* not remembered */ }); }
			}, 400);
		};
		var paint = function () {
			pending = true;
			live().forEach(function (d) {
				var want = isOpen(state, d.getAttribute('data-help'));
				if (d.open !== want) { d.open = want; }
			});
			pending = false;
			Array.prototype.forEach.call(document.querySelectorAll('[data-help-switch]'), function (b) { b.textContent = state.all ? 'Hide help' : 'Show help'; b.setAttribute('aria-pressed', state.all ? 'true' : 'false'); });
		};

		api.use = function (saved) { state = clean(saved); paint(); };
		api.isAll = function () { return state.all; };
		api.toggleAll = function () { state = setAll(state, !state.all); paint(); save(); };
		api.bind = function (details) {
			var id = details.getAttribute('data-help');
			if (!id || blocks.indexOf(details) >= 0) { return details; }
			if (blocks.length > 100) { live(); }   // windows redraw their blocks; forget the ones gone
			blocks.push(details);
			details.open = isOpen(state, id);
			details.addEventListener('toggle', function () {
				if (pending || details.open === isOpen(state, id)) { return; }
				state = openOne(state, id, details.open, ids());
				paint();
				save();
			});
			return details;
		};
		api.create = function (nodes, id) {
			var d = document.createElement('details');
			d.className = 'help';
			d.setAttribute('data-help', id);
			var s = document.createElement('summary');
			s.title = 'What this means';
			s.setAttribute('aria-label', 'Help');
			s.textContent = 'ⓘ';
			d.appendChild(s);
			var body = document.createElement('div');
			body.className = 'help-body';
			(Array.isArray(nodes) ? nodes : [nodes]).forEach(function (n) { body.appendChild(typeof n === 'string' ? document.createTextNode(n) : n); });
			d.appendChild(body);
			return api.bind(d);
		};

		/** A help block holding one paragraph of text. */
		api.text = function (id, text) {
			var p = document.createElement('p');
			p.className = 'hint';
			p.textContent = text;
			return api.create([p], id);
		};

		/** A help block: what it shows in a line, then the bullets that apply, how to read it first and the exceptions last. */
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

		var init = function () {
			Array.prototype.forEach.call(document.querySelectorAll('details.help[data-help]'), api.bind);
			var bootEl = document.getElementById('strategy-boot');
			var boot = null;
			try { boot = bootEl ? JSON.parse(bootEl.textContent) : null; } catch (e) { boot = null; }
			if (boot && boot.help) { api.use(boot.help); }
			Array.prototype.forEach.call(document.querySelectorAll('[data-help-switch]'), function (b) { b.addEventListener('click', api.toggleAll); });
			paint();
		};
		// ? (shift-/) outside a field: the switch.
		document.addEventListener('keydown', function (e) {
			if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) { return; }
			var t = e.target;
			if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) { return; }
			e.preventDefault();
			api.toggleAll();
		});
		if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
	}

	root.RWHelp = api;
	if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
}(typeof window !== 'undefined' ? window : globalThis));
