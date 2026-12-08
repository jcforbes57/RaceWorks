/*
 * presence-core.js: who is on a run sheet and where they are typing, as each
 * poll reports it (src/SheetPresence.php), and what this tab reports back.
 * Advisory only: nothing here blocks a save.
 *
 *   PresenceCore.header(presence)          // "Preston (you), Cody viewing"
 *   PresenceCore.editingIn(presence, id)   // ["Cody"]: others typing in that window
 *   var t = PresenceCore.tracker(now);     // this tab's typing
 *   t.focus(windowId, recordId); t.typed(); t.blur(); t.saved();
 *   t.param()                              // "fuel-plan", "laps:<id>", or "" when not typing
 *
 * Typing lapses IDLE_MS after the last keystroke, on blur and on a save.
 *
 * Tested by `node tests/presence-core.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.PresenceCore = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var IDLE_MS = 60000;

	function header(presence) {
		var list = presence || [];
		if (!list.length) { return ''; }
		// Me first, then the others in the order the server sends (by name), so the line doesn't shuffle.
		var mine = list.filter(function (p) { return p.me; });
		var others = list.filter(function (p) { return !p.me; });
		return mine.concat(others).map(function (p) { return p.name + (p.me ? ' (you)' : ''); }).join(', ') + ' viewing';
	}

	function editingIn(presence, windowId) {
		return (presence || []).filter(function (p) {
			return !p.me && (p.editing || []).some(function (e) { return e.window === windowId; });
		}).map(function (p) { return p.name; });
	}

	function tracker(now) {
		var at = null;
		var win = null;
		var record = null;
		return {
			focus: function (windowId, recordId) { win = windowId || null; record = recordId || null; },
			typed: function () { if (win) { at = now(); } },
			blur: function () { win = null; record = null; at = null; },
			saved: function () { at = null; },
			param: function () {
				if (!win || at === null || now() - at >= IDLE_MS) { return ''; }
				return win + (record ? ':' + record : '');
			}
		};
	}

	return { IDLE_MS: IDLE_MS, header: header, editingIn: editingIn, tracker: tracker };
});
