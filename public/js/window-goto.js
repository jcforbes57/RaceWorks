/*
 * window-goto.js: plain links from one window to an item in another.
 *
 *   RWGoto.link(hub, 'lap 65', 'Show lap 65 in the Lap list', { window: 'laps', lap: lapId })
 *     -> an <a href="#"> that publishes the target on the hub's "goto" topic.
 *   RWGoto.attach(hub)   once per hub: scrolls the Lap list to a { window: 'laps', lap } target.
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
		hub.on('goto', function (t) { if (t && t.window === 'laps' && t.lap) { showLap(t.lap); } });
	}

	root.RWGoto = { link: link, attach: attach };
})(window);
