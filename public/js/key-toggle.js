/*
 * key-toggle.js: the "ⓘ Key" toggle that keeps a map window's explanation out of the way. Closed until opened; the
 * choice is remembered in this browser and shared by every map window (track map, field map).
 *
 *   RWKeyToggle.bind(detailsEl)   makes an existing <details class="tm-key"> follow the remembered choice
 *   RWKeyToggle.create(nodes)     a new such <details> holding the given nodes
 */
(function (root) {
	'use strict';
	var STORE = 'rw-track-map-key';

	function bind(details) {
		try { details.open = localStorage.getItem(STORE) === '1'; } catch (e) { /* storage blocked: stays closed */ }
		details.addEventListener('toggle', function () {
			try { localStorage.setItem(STORE, details.open ? '1' : '0'); } catch (e) { /* not remembered */ }
			// Every other map window's Key follows at its next draw; one already open on the page follows now.
			var all = document.querySelectorAll('details.tm-key');
			for (var i = 0; i < all.length; i++) { if (all[i] !== details && all[i].open !== details.open) { all[i].open = details.open; } }
		});
		return details;
	}

	function create(nodes) {
		var d = document.createElement('details');
		d.className = 'tm-key';
		var s = document.createElement('summary');
		s.title = 'What the dots and notes mean';
		s.textContent = 'ⓘ Key';
		d.appendChild(s);
		nodes.forEach(function (n) { d.appendChild(n); });
		return bind(d);
	}

	root.RWKeyToggle = { bind: bind, create: create };
}(typeof window !== 'undefined' ? window : this));
