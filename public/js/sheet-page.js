/*
 * sheet-page.js: the long run sheet page. Every panel is a window module
 * (public/js/sheet-windows.js); here each is mounted where the page has it,
 * on the sheet's hub. Loaded last, after every module has registered.
 */
(function () {
	'use strict';
	var bootEl = document.getElementById('strategy-boot');
	if (!bootEl || !window.RWWindows || !window.RWHub) { return; }
	var boot = JSON.parse(bootEl.textContent);
	var hub = window.RWHub.forSheet(boot.planId);
	window.RWWindows.list(boot.plan.mode || 'race').forEach(function (d) { window.RWWindows.mount(d.id, null, hub); });
})();
