/*
 * Windows over panels that other scripts already draw (public/js/sheet-windows.js):
 * Strategy and Rivals (strategy-panel.js, strategy-rivals.js), Track map
 * (track-map.js), Field (field-timing.js) and Race control (race-control.js).
 * Those scripts find their elements once when the page loads and keep them,
 * so a window only has to move the element: these modules draw nothing.
 *
 * Also the live field as a hub topic ("field"): the leader tab publishes
 * field-timing.js's session (window.RWField) at most once a second; a tab
 * without field-timing.js (a follower on the control screen) rebuilds the
 * session from it and stands in for window.RWField, firing the same
 * "rw:field" and "rw:timing" events, so the gaps box, rivals, the track map
 * and the strategy panel work there without a second timing socket.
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

	// ── The live field on the hub ───────────────────────────────────────────

	var bootEl = document.getElementById('strategy-boot');
	if (!bootEl || !window.RWHub) { return; }
	var hub = window.RWHub.forSheet(JSON.parse(bootEl.textContent).planId);
	var lastTiming = { live: false };
	var queued = null;
	var lastSent = 0;

	function snapshot() {
		var f = window.RWField.read();
		return {
			session: f.session ? JSON.parse(JSON.stringify(f.session)) : null,
			car: f.car, ours: f.ours, live: f.live, stale: f.stale, timing: lastTiming
		};
	}
	function share() {
		queued = null;
		lastSent = Date.now();
		if (window.RWField && !window.RWField.follower && hub.isLeader()) { hub.publish('field', snapshot()); }
	}
	document.addEventListener('rw:timing', function (e) { if (!window.RWField || !window.RWField.follower) { lastTiming = e.detail || { live: false }; } });
	document.addEventListener('rw:field', function () {
		if (!window.RWField || window.RWField.follower || queued) { return; }
		queued = setTimeout(share, Math.max(0, lastSent + 1000 - Date.now()));
	});

	// A tab without its own field-timing.js follows the leader's field.
	hub.on('field', function (snap) {
		if (!snap || (window.RWField && !window.RWField.follower) || !window.RMonitor) { return; }
		var session = snap.session ? Object.assign(new window.RMonitor.Session(), snap.session) : new window.RMonitor.Session();
		window.RWField = {
			follower: true,
			session: function () { return session; },
			read: function () { return { session: session, car: snap.car, ours: snap.ours || [], live: !!snap.live, stale: !!snap.stale }; }
		};
		var status = W.byId('ft-status');
		if (status) { status.textContent = 'Live timing from this sheet’s other RaceWorks tab.'; }
		document.dispatchEvent(new CustomEvent('rw:timing', { detail: snap.timing || { live: false } }));
		document.dispatchEvent(new CustomEvent('rw:field', { detail: { session: snap.live ? session : null, car: snap.car || null } }));
	});
})();
