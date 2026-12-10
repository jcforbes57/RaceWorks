/*
 * sheet-pinned.js: the pinned line, one slim line at the top of the screen once the header has scrolled away. A part of
 * the run sheet (strategy.js builds it with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.pinned = function (P) {
	'use strict';
	var S = P.S;
	var boot = P.boot;
	var U = P.U;
	var n1 = P.n1;
	var fuel = P.fuel;
	var cell = P.cell;
	var $ = P.$;
	var state = P.state;
	var view = P.view;
	var serverNow = P.serverNow;
	var mode = P.mode;
	var lapsBand = P.lapsBand;
	var paceEstTip = P.paceEstTip;
	var raceClockParts = P.raceClockParts;
	var stopEstimate = P.stopEstimate;

	// ── The pinned line ────────────────────────────────────────────────────
	// One slim line at the top of the screen once the header has scrolled
	// away: flag, when to pit, fuel, driver time, the clock, the lap, and the
	// feed dots so a problem is never hidden.
	function paintPinned() {
		var box = $('pinned');
		if (!box || box.hidden || document.body.classList.contains('hdr-pinned') || !view.pinData || mode() !== 'race') { return; }
		var s = view.pinData.s;
		var rc = raceClockParts(s);
		box.textContent = '';
		var rmFlag = $('rm-flag');
		if (rmFlag && !rmFlag.hidden && rmFlag.textContent) {
			var chip = cell('span', rmFlag.textContent, rmFlag.className.replace('rm-flag ', 'rm-flag ') + ' pin-flag');
			box.appendChild(chip);
		}
		var pi = view.pinData.pi;
		var pit = cell('span', '', 'pit' + (pi.kind === 'now' ? ' now' : (pi.soon && pi.kind === 'in' ? ' soon' : '')));
		if (state.raceOver) { pit.appendChild(cell('b', state.session && state.session.state === 'retired' ? 'RETIRED' : 'FINISHED')); }
		else if (pi.kind === 'in') {
			pit.appendChild(cell('b', 'PIT IN ' + pi.laps));
			pit.appendChild(document.createTextNode(' '));
			var wcp = S.windowClock(stopEstimate(s), boot.zone, serverNow());
			pit.appendChild(cell('span', '(' + (s.windows[0].earliest === s.windows[0].latest ? 'lap ' : 'laps ') + (s.windows[0].earliest === s.windows[0].latest ? s.windows[0].latest : s.windows[0].earliest + '–' + s.windows[0].latest) + (wcp ? ' · ' + wcp.text : '') + ')', 'lv'));
		}
		else if (pi.kind === 'nopace') {
			pit.appendChild(cell('b', 'no pace yet'));
			if (pi.pitByLap !== null) { pit.appendChild(cell('span', ' (pit by lap ' + pi.pitByLap + ', fuel)', 'lv')); }
		}
		else { pit.appendChild(cell('b', pi.kind === 'now' ? 'PIT NOW' : (s.burnRate ? 'NO STOP' : '—'))); }
		if (pi.estimated) { pit.classList.add('est'); pit.title = paceEstTip(s); }
		box.appendChild(pit);
		var fuelSp = cell('span', '', '');
		fuelSp.appendChild(cell('b', fuel(s.fuelLeft) + ' ' + U.fuel));
		fuelSp.appendChild(document.createTextNode(' / '));
		var res = cell('span', n1(s.lapsToReserve), 'res');
		var lbg = lapsBand(s.lapsToReserve);
		if (lbg) { res.style.background = lbg.bg; res.style.color = lbg.fg; }
		fuelSp.appendChild(res);
		fuelSp.appendChild(cell('span', ' to res', 'u'));
		box.appendChild(fuelSp);
		if (view.pinData.dv) {
			var dp = view.pinData.dp;
			box.appendChild(cell('b', dp.name + ' ' + (dp.time || '').replace(/:\d\d$/, '') + (dp.max ? ' / ' + dp.max : ''), 'dv drv-' + view.pinData.dv.state));
		}
		var go = cell('span', '', '');
		go.appendChild(cell('b', rc.text));
		go.appendChild(document.createTextNode(' to go'));
		box.appendChild(go);
		var lap = cell('span', '', 'opt');
		lap.appendChild(document.createTextNode('lap '));
		lap.appendChild(cell('b', String(s.lap)));
		box.appendChild(lap);
		box.appendChild(cell('span', '', 'sp'));
		var dots = cell('span', '', 'dots opt');
		[['light-telemetry', 'Telem'], ['light-timing', 'Timing']].forEach(function (pair) {
			var light = $(pair[0]);
			var dot = cell('i', '', 'dot');
			dot.setAttribute('data-state', light ? light.getAttribute('data-state') : 'idle');
			dot.setAttribute('data-on', light ? light.getAttribute('data-on') : '0');
			dots.appendChild(dot);
			dots.appendChild(document.createTextNode(' ' + pair[1] + ' '));
		});
		box.appendChild(dots);
	}
	// Shown once the timeline has scrolled off the top.
	function pinVisibility() {
		var box = $('pinned');
		var bar = $('race-bar');
		if (!box || !bar || mode() !== 'race') { return; }
		var wasHidden = box.hidden;
		box.hidden = !(bar.getBoundingClientRect().bottom < 0);
		if (wasHidden && !box.hidden) { paintPinned(); }
		document.body.classList.toggle('pin-on', !box.hidden);
	}
	window.addEventListener('scroll', pinVisibility, { passive: true });
	window.addEventListener('resize', pinVisibility);

	return {
		paintPinned: paintPinned,
		pinVisibility: pinVisibility
	};
};
