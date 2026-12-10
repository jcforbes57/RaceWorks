/*
 * windows/lap-clock.js: the Lap clock window, a dot running along the lap from the last crossing at the expected lap
 * time, and window.RWLapClockMarks for lap-sectors.js. A part of the run sheet (strategy.js builds it with the page
 * context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.lapClock = function (P) {
	'use strict';
	var S = P.S;
	var boot = P.boot;
	var fmt = P.fmt;
	var $ = P.$;
	var state = P.state;
	var view = P.view;
	var serverNow = P.serverNow;
	var mode = P.mode;
	var render = P.render;
	var crossingMsOf = P.crossingMsOf;
	var expectedLapMs = P.expectedLapMs;
	var FLAG_GROUP = P.FLAG_GROUP;
	var lastCrossingMs = P.lastCrossingMs;
	var liveFlagLetter = P.liveFlagLetter;
	var OVER_WHY = P.OVER_WHY;
	var raceOverNow = P.raceOverNow;

	// ── Lap clock ───────────────────────────────────────────────────────────
	// A dot running along a thin line: where the car should be on the lap it's
	// on now, from when the last lap ended and the expected lap time for the
	// current flag (weighted toward the latest laps).
	/** How the lap so far is going (lap-sectors-core.js paceTone): the car's predicted lap against the clock's expected one. */
	function paceToneNow(expected, group) {
		var LS = window.LapSectors, p = window.RWLapSectors && window.RWLapSectors.pred ? window.RWLapSectors.pred() : null;
		if (!LS || !LS.paceTone || !p) { return 'none'; }
		return LS.paceTone({ predictedMs: p.predictedMs, predictedUtc: p.utc, nowMs: serverNow(), expectedMs: expected, bestMs: view.lastSummary ? view.lastSummary.bestMs : null, group: group });
	}
	/** The lap clock bar's fill, from the lap's start to the dot, coloured by pace; its outline keeps the flag. */
	function paintPaceFill(line, width, tone) {
		var bar = line && line.querySelector('.lap-clock-line');
		if (!bar) { return; }
		var fill = bar.querySelector('.lap-clock-fill');
		if (!fill) { fill = document.createElement('div'); fill.className = 'lap-clock-fill'; bar.insertBefore(fill, bar.firstChild); }
		fill.style.width = width || '0%';
		var cls = 'lap-clock-fill pace-' + tone;
		if (fill.className !== cls) { fill.className = cls; }
		var words = { best: 'on a lap that would beat our best', ahead: 'on or ahead of the expected lap', slow: 'slower than the expected lap', none: 'no live predicted lap to judge by' };
		if (fill.title !== words[tone]) { fill.title = words[tone]; }
	}
	function renderLapClock(rows) { view.clockRows = rows; tickLapClock(); }
	/** The flag the lap in progress is running under, as a sheet flag letter: the live one, else the one set on this sheet, else the last lap's. */
	function clockFlag(real) {
		return liveFlagLetter() || (boot.canEdit ? state.flag : (real.length ? real[real.length - 1].flag : 'G'));
	}
	/**
	 * What each completed lap ran under, for the lap clock to rebuild its green laps from stored GPS after a reload
	 * (public/js/lap-sectors.js): { laps: [{ endMs, group, pit }], current: { group, pit } }, null before the sheet has drawn.
	 * A lap's pit is whether it was an out-lap, as the tick's is for the lap in progress.
	 */
	window.RWLapClockMarks = function () {
		if (!view.lastSummary) { return null; }
		var real = view.clockRows.filter(function (r) { return !r.predicted; });
		var laps = [];
		real.forEach(function (r, i) {
			var endMs = crossingMsOf(r);
			if (endMs !== null && endMs !== undefined) { laps.push({ endMs: endMs, group: FLAG_GROUP[r.flag] || 'green', pit: i > 0 && !!real[i - 1].isPit }); }
		});
		return { laps: laps, current: { group: FLAG_GROUP[clockFlag(real)] || 'green', pit: real.length > 0 && !!real[real.length - 1].isPit } };
	};
	function tickLapClock() {
		// Two views of the same clock: the line under the timeline with the
		// dot (where the car should be on this lap) and the label on the
		// timeline's now line ("L118 70s").
		var line = $('lap-clock');
		var bar = $('race-bar');
		var lbl = bar && bar.querySelector('.race-now-lbl');
		var expectEl = bar && bar.querySelector('.race-expect');
		if (!line && !lbl) { return; }
		if (line && !line.firstChild) {
			line.innerHTML = '<div class="lap-clock-line"><div class="lap-clock-dot"></div></div><div class="lap-clock-text"></div>';
		}
		var dot = line && line.querySelector('.lap-clock-dot');
		var text = line && line.querySelector('.lap-clock-text');
		var real = view.clockRows.filter(function (r) { return !r.predicted; });
		var flag = clockFlag(real);
		var expected = expectedLapMs(view.clockRows, flag);
		var from = lastCrossingMs(view.clockRows);
		var end = raceOverNow(view.clockRows);
		var over = end.over;
		if (S.raceOverChanged(end, state.raceOver)) {
			// The session ended (or started again) with no new lap to trigger a draw: draw the sheet again.
			state.raceOver = S.sessionEnded(end);
			setTimeout(render, 0);
		}
		var ended = S.sessionEnded(end);
		var retired = end.state === 'retired';
		if (!expected || !from || over) {
			// Only an ended session is "Finished" or "Retired"; the sheet's own clock only says it has run out.
			var overText = !over ? '' : (retired ? 'Retired' + (end.retiredLap !== null && end.retiredLap !== undefined ? ' on lap ' + end.retiredLap : '')
				: ended ? (mode() === 'race' ? 'Finished' : 'Session over') + ' (' + OVER_WHY[end.why] + ')'
				: 'Session over by the sheet\u2019s clock (' + OVER_WHY[end.why] + ')');
			if (window.RWLapSectors) { window.RWLapSectors.release(); }
			if (dot) { dot.style.left = '0%'; }
			if (line) { line.classList.remove('due'); }
			paintPaceFill(line, null, 'none');
			if (text) { text.textContent = over ? overText : 'Lap clock starts when the next lap is entered'; }
			if (bar) { bar.classList.remove('due'); }
			if (lbl) {
				lbl.textContent = retired ? 'RET' : (ended ? 'FIN' : '');
				lbl.title = over ? overText : 'The lap clock starts when the next lap is entered';
			}
			if (expectEl) { expectEl.textContent = over ? (ended && mode() === 'race' ? (retired ? 'retired' : 'finished') : 'session over') : ''; }
			return;
		}
		var group = FLAG_GROUP[flag] || 'green';
		var since = serverNow() - from;
		var frac = since / expected;
		var lapNo = (view.lastSummary ? view.lastSummary.lap : 0) + (flag === 'P' ? 0 : 1);
		var left = expected - since;
		var due = left >= 0 ? 'due in ' + Math.ceil(left / 1000) + 's' : 'overdue +' + Math.floor(-left / 1000) + 's';
		if (line) {
			line.classList.remove('flag-green', 'flag-yellow', 'flag-red', 'flag-black', 'flag-pace');
			line.classList.add('flag-' + group);
			dot.style.left = Math.max(0, Math.min(1, frac)) * 100 + '%';
			line.classList.toggle('due', frac >= 1);
			// By distance when the track has sectors and the car's GPS is fresh: the dot and the text are the sector bar's then.
			if (!(window.RWLapSectors && window.RWLapSectors.apply({ nowMs: serverNow(), group: group, pit: real.length > 0 && !!real[real.length - 1].isPit }))) {
				text.textContent = (flag === 'P' ? 'Pace lap' : 'Lap ' + lapNo) + ' ' + due + ' · expecting ' + fmt(expected) + ' (' + group + ')';
			}
		}
		if (line) { paintPaceFill(line, dot.style.left, paceToneNow(expected, group)); }
		if (bar) { bar.classList.toggle('due', since >= expected); }
		if (lbl) {
			lbl.textContent = (flag === 'P' ? 'P' : 'L' + lapNo) + ' ' + (left >= 0 ? Math.ceil(left / 1000) + 's' : '+' + Math.floor(-left / 1000) + 's');
			lbl.title = (flag === 'P' ? 'Pace lap' : 'Lap ' + lapNo) + ' ' + due + ' · expecting ' + fmt(expected) + ' (' + group + ')';
		}
		if (expectEl) { expectEl.textContent = 'next ' + fmt(expected) + ' ' + group; }
	}

	return {
		renderLapClock: renderLapClock,
		tickLapClock: tickLapClock
	};
};
