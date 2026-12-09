/*
 * window-goto.js: plain links from one window to an item in another.
 *
 *   RWGoto.link(hub, 'lap 65', 'Show lap 65 in the Lap list', { window: 'laps', lap: lapId })
 *     -> an <a href="#"> that publishes the target on the hub's "goto" topic.
 *   RWGoto.page(url, 'reserve', 'Change reserve in the plan settings')   a plain link to another page.
 *   RWGoto.attach(hub)   once per hub: scrolls the Lap list to a { window: 'laps', lap } target and any other target's window into view.
 *
 * Opening a closed or hidden window is the dock's job (screen.js reveals the
 * target's `window` id); every other target window only needs to be open.
 */
(function (root) {
	'use strict';

	var attached = [];

	function link(hub, text, tip, target) {
		var a = document.createElement('a');
		a.href = '#';
		a.className = 'goto-link';
		a.textContent = text;
		a.title = tip;
		a.addEventListener('click', function (e) {
			e.preventDefault();
			e.stopPropagation();
			hub.publish('goto', target);
		});
		return a;
	}

	/**
	 * A link to another page (the plan's settings form, anchored to a field), in the same tab. With an unsaved layout change on the control screen, or a lap
	 * cell open for editing, it opens in a new tab instead, so neither is lost.
	 */
	function page(url, text, tip) {
		var a = document.createElement('a');
		a.href = url;
		a.className = 'goto-link';
		a.textContent = text;
		a.title = tip;
		a.addEventListener('click', function () { newTabIfUnsaved(a); });
		return a;
	}

	/** The lap form holds something unsaved: a lap being edited, or anything typed or ticked for a new one. */
	function lapDraft() {
		var form = document.getElementById('lap-entry');
		if (!form || form.hidden) { return false; }
		var cancel = document.getElementById('f-cancel');
		if (cancel && !cancel.hidden) { return true; }
		var pit = document.getElementById('f-pit');
		if (pit && pit.checked) { return true; }
		return Array.prototype.some.call(form.querySelectorAll('input:not([type=checkbox]):not([type=hidden]), textarea'), function (f) { return f.value.trim() !== ''; });
	}

	function newTabIfUnsaved(a) {
		var dirty = document.getElementById('screen-dirty');
		var typing = document.querySelector('.ie-active');
		if ((dirty && !dirty.hidden) || typing || lapDraft()) { a.target = '_blank'; a.rel = 'noopener'; } else { a.removeAttribute('target'); }
	}

	var hubs = [];

	/** Publish a target on the hub attach() was given (for code that has no hub of its own). */
	function go(target) { if (hubs.length) { hubs[0].publish('goto', target); } }

	/**
	 * Make an element already on a card a link to another window, in place: keyboard reachable (Tab, Enter or Space),
	 * with the tip first in its tooltip. It looks as before until hovered or focused (css .card-link).
	 */
	function cardLink(el, target, tip) {
		el.classList.add('card-link');
		el.tabIndex = 0;
		el.setAttribute('role', 'link');
		el.title = el.title ? tip + '\n' + el.title : tip;
		el.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); go(target); });
		el.addEventListener('keydown', function (e) {
			if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); go(target); }
		});
		return el;
	}

	/** The same for a link to another page: the element's content moves into an <a href>. */
	function cardPage(el, href, tip) {
		var a = document.createElement('a');
		a.href = href;
		a.className = 'card-link';
		a.title = tip;
		while (el.firstChild) { a.appendChild(el.firstChild); }
		a.addEventListener('click', function (e) { e.stopPropagation(); newTabIfUnsaved(a); });
		el.appendChild(a);
		return el;
	}

	function showLap(lapId) {
		var rows = root.RWWindows ? root.RWWindows.byId('sheet-body') : null;
		rows = rows ? rows.querySelectorAll('tr[data-lap-id]') : [];
		for (var i = 0; i < rows.length; i++) {
			if (rows[i].dataset.lapId === lapId) {
				rows[i].scrollIntoView({ block: 'center' });
				rows[i].classList.remove('goto-target');
				void rows[i].offsetWidth;   // restart the flash on a second click
				rows[i].classList.add('goto-target');
				return;
			}
		}
	}

	function attach(hub) {
		if (attached.indexOf(hub) >= 0) { return; }
		attached.push(hub);
		hubs.push(hub);
		hub.on('goto', function (t) {
			if (!t) { return; }
			if (t.window === 'laps' && t.lap) { showLap(t.lap); return; }
			// A car for a window that compares cars: that window compares with it alone.
			if (t.car && root.RWWindowVs) { root.RWWindowVs.pickCar(hub, t.window, t.car); }
			var win = root.RWWindows ? root.RWWindows.rootOf(t.window) : null;
			if (win) { win.scrollIntoView({ block: 'nearest' }); }
		});
	}

	root.RWGoto = { lapDraft: lapDraft, link: link, page: page, go: go, cardLink: cardLink, cardPage: cardPage, attach: attach };
})(window);
