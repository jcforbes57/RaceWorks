/*
 * sheet-flags.js: the race-control flag banner and how long each flag has been out. A part of the run sheet
 * (strategy.js builds it with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.flags = function (P) {
	'use strict';
	var boot = P.boot;
	var FLAG_STALE_S = P.FLAG_STALE_S;
	var K = P.K;
	var cell = P.cell;
	var clockLen = P.clockLen;
	var $ = P.$;
	var state = P.state;
	var serverNow = P.serverNow;
	var ago = P.ago;

	// ── Race-control flags (Flagtronics via telemetry) ──────────────────────

	var flagTimeFmt = (function () {
		var opts = { hour: 'numeric', minute: '2-digit', second: '2-digit' };
		try {
			return new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: boot.zone || undefined }, opts));
		} catch (e) {
			return new Intl.DateTimeFormat('en-US', opts);   // a zone this browser doesn't know: its own
		}
	})();


	// What the banner shows (public/js/sheet-kit.js).
	var flagBannerItems = K.flagItems;

	function renderFlags() {
		renderFlagBanner();
	}

	function renderFlagBanner() {
		var box = $('flag-banner');
		if (!box) { return; }
		var t = state.telemetry;
		var items = flagBannerItems(t, serverNow());
		var seen = t && t.last_seen_at ? ago(t.last_seen_at) : null;
		var stale = seen !== null && seen > FLAG_STALE_S;
		// The same flags keep their elements, so an arrival animation plays once, not on every poll (tickFlags updates the times).
		var sig = JSON.stringify([stale, stale ? Math.round(seen / 60) : 0, items.map(function (it) { return [it.level, it.kind, it.state, it.label, it.since]; })]);
		if (box.getAttribute('data-sig') === sig) { return; }
		box.setAttribute('data-sig', sig);
		box.textContent = '';
		items.forEach(function (it) {
			var el = cell('div', null, 'fb fb-' + it.level + ' fb-' + it.kind + (it.state ? ' fb-' + it.state : ''));
			el.appendChild(cell('span', null, 'fb-cloth'));
			el.appendChild(cell('span', it.label, 'fb-label'));
			var time = cell('span', flagLen(it.since), 'fb-time');
			time.setAttribute('data-since', it.since);
			el.appendChild(time);
			box.appendChild(el);
		});
		if (items.length && stale) {
			box.appendChild(cell('div', 'No telemetry for ' + (seen < 5400 ? Math.round(seen / 60) + ' min' : Math.round(seen / 3600) + ' h') + ': flags as last seen.', 'fb-stale-note'));
		}
		box.classList.toggle('stale', stale);
		box.hidden = !items.length;
	}

	// Lengths count up between polls; ongoing ones stop counting once the data is stale.
	function flagsUntil() { return K.flagsUntil(state.telemetry, serverNow()); }
	// How long an ongoing flag has lasted: the one rule for the first draw and every tick.
	function flagLen(since) {
		return clockLen(flagsUntil() - Number(since));
	}
	function tickFlags() {
		var banner = $('flag-banner');
		if (!banner) { return; }
		banner.querySelectorAll('[data-since]').forEach(function (el) {
			el.textContent = flagLen(el.getAttribute('data-since'));
		});
	}

	return {
		flagTimeFmt: flagTimeFmt,
		renderFlags: renderFlags,
		flagsUntil: flagsUntil,
		tickFlags: tickFlags
	};
};
