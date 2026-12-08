/*
 * fuel-cmd.js: the "Refuelled now" and "Undo refuel" commands. They live in the header's ⋯ menu and, as a compact
 * pair, in the Summary's Fuel card; any button with class fuel-cmd and a data-url does the same thing.
 *
 *   RWFuelCmd.bind(document, { press: function (kind, url) {...}, confirm: window.confirm })
 *   RWFuelCmd.buttons(doc) -> [{ kind, label, title, url, disabled }] from the menu's buttons, for drawing copies elsewhere
 *
 * A press asks first (confirm), then calls press(kind, url): kind is 'refuel' or 'undo'.
 */
(function (root) {
	'use strict';

	var SURE = {
		undo: 'Undo the last refuel? Dash used goes back to what it was before that refuel, and the stop it ticked is unticked.',
		refuel: 'Mark the car as refuelled now? Dash used restarts at 0 on the car’s next lap.'
	};

	function bind(doc, o) {
		doc.addEventListener('click', function (e) {
			var button = e.target && e.target.closest ? e.target.closest('.fuel-cmd[data-url]') : null;
			if (!button) { return; }
			var kind = button.getAttribute('data-kind');
			if (!o.confirm(SURE[kind] || SURE.refuel) || button.disabled) { return; }
			o.press(kind, button.getAttribute('data-url'));
		});
	}

	/** The menu's command buttons, for copies on a card; empty when this person has none (no telemetry or no right). */
	function buttons(doc) {
		return Array.prototype.map.call(doc.querySelectorAll('.menu-pop .fuel-cmd[data-url]'), function (b) {
			return { kind: b.getAttribute('data-kind'), label: b.getAttribute('data-card-label') || b.textContent, title: b.title, url: b.getAttribute('data-url'), disabled: b.disabled };
		});
	}

	/** A compact pair of buttons for a card, as the menu's (same kinds, urls and tooltips), or null when there are none. */
	function pair(doc) {
		var list = buttons(doc);
		if (!list.length) { return null; }
		var div = doc.createElement('div');
		div.className = 'fuel-cmds';
		list.forEach(function (c) {
			var b = doc.createElement('button');
			b.type = 'button';
			b.className = 'fuel-cmd fuel-cmd-card';
			b.setAttribute('data-kind', c.kind);
			b.setAttribute('data-url', c.url);
			b.title = c.title;
			b.textContent = c.label;
			b.disabled = !!c.disabled;
			div.appendChild(b);
		});
		return div;
	}

	root.RWFuelCmd = { bind: bind, buttons: buttons, pair: pair, SURE: SURE };
})(window);
