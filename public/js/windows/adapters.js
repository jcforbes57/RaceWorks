/*
 * Windows over panels that other scripts already draw (public/js/sheet-windows.js):
 * Strategy and Rivals (strategy-panel.js, strategy-rivals.js), Track map
 * (track-map.js), Field (field-timing.js) and Race control (race-control.js).
 * Those scripts find their elements once when the page loads and keep them,
 * so a window only has to move the element: these modules draw nothing.
 */
(function () {
	'use strict';
	var W = window.RWWindows;
	if (!W) { return; }

	W.register({ id: 'strategy', title: 'Strategy', modes: ['race'] });
	// Inside the Strategy panel on the long page; its own window on the screen.
	W.register({ id: 'rivals', title: 'Rivals', modes: ['race'] });
	W.register({ id: 'track-map', title: 'Track map' });
	W.register({ id: 'field', title: 'Field' });
	W.register({ id: 'race-control', title: 'Race control' });
})();
