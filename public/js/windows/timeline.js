/*
 * windows/timeline.js: the Timeline window, the race on a time axis: laps run and forecast, stops made and to make, the
 * flags. A part of the run sheet (strategy.js builds it with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.timeline = function (P) {
	'use strict';
	var S = P.S;
	var U = P.U;
	var fmtClock = P.fmtClock;
	var cell = P.cell;
	var $ = P.$;
	var state = P.state;
	var mode = P.mode;
	function tickLapClock() { return P.tickLapClock.apply(null, arguments); }
	function flagsUntil() { return P.flagsUntil.apply(null, arguments); }
	var driveStopNote = P.driveStopNote;
	var greenFlagMs = P.greenFlagMs;
	var lastCrossingMs = P.lastCrossingMs;

	// Progress on a time axis: race time from the start to the projected flag,
	// where we are, a thin line on every hour of the race clock, the flag over
	// the laps run, stops already made and (race mode) the window for each stop
	// still to make. Laps are placed at their race time (the laps run, then the
	// forecast's), so a long lap, such as one with a red-flag stop, is as wide
	// as the time it took.
	function renderBar(s, rows) {
		var box = $('race-bar');
		if (!box) { return; }
		box.textContent = '';
		var total = Math.max(s.finishLap || 0, s.lap, 1);
		var avgMs = s.paceMs || 0;
		var ends = S.lapEndsMs(rows, avgMs);
		var lapMs = function (lap) { return S.lapToMs(ends, lap, avgMs); };
		var axisMs = Math.max(s.elapsedMs + Math.max(s.timeLeftMs, 0), lapMs(total), 1);
		var frac = function (lap) { return Math.max(0, Math.min(1, lapMs(lap) / axisMs)); };
		var pct = function (lap) { return frac(lap) * 100 + '%'; };
		var widthPct = function (from, to) { return (frac(to) - frac(from)) * 100 + '%'; };
		var track = document.createElement('div');
		track.className = 'race-track';
		box.appendChild(track);   // in the page first, so its width can be measured

		var fill = document.createElement('div');
		fill.className = 'race-fill';
		fill.style.width = pct(s.lap);
		track.appendChild(fill);
		// The flag over the laps run (yellow, red), from the same classifier as the table's rows.
		var flagSpan = function (from, to, band, title) {
			var span = document.createElement('div');
			span.className = 'race-flag ' + band;
			span.style.left = pct(from);
			span.style.width = 'calc(' + widthPct(from, to) + ' + 1px)';
			span.title = title;
			track.appendChild(span);
		};
		// A red flag whose time is known (the flags log) is drawn at that time and as long as it lasted,
		// in place of the red laps it falls in; otherwise a red lap is red from crossing to crossing.
		var crossing = s.lap > 0 ? lastCrossingMs(rows) : null;
		var greenAt = S.raceClockStart(crossing, ends[s.lap] || 0, greenFlagMs());
		var reds = S.redPeriods((state.telemetry && state.telemetry.incidents) || [], ends, greenAt, flagsUntil(), avgMs);
		S.flagSpans(rows).forEach(function (f) {
			if (f.band === 'red' && reds.some(function (r) { return r.from < f.to && r.to > f.from; })) { return; }
			var first = Math.floor(f.from) + 1;
			var last = Math.ceil(f.to);
			flagSpan(f.from, Math.min(f.to, s.lap), f.band, (f.band === 'red' ? 'Red flag' : 'Caution') + ', lap ' + first + (last > first ? '–' + last : ''));
		});
		reds.forEach(function (r) {
			flagSpan(r.from, r.to, 'red', 'Red flag, ' + fmtClock(r.ms) + (r.open ? ' (in progress)' : '') + ', lap ' + (Math.floor(r.from) + 1));
		});
		// The lap in progress takes live timing's flag, so a caution shows before the lap completes.
		var o = state.official || {};
		state.barLiveBand = mode() === 'race' && o.live && !o.stale ? S.liveFlagBand(o.flag) : null;
		if (state.barLiveBand && s.lap < total) {
			flagSpan(s.lap, s.lap + 1, state.barLiveBand + ' now', 'Now: ' + o.flag);
		}

		// Not an hour line in the last 2% of the bar, where it would sit on the finish.
		for (var h = 1; h * 3600000 < axisMs * 0.98; h++) {
			var line = document.createElement('div');
			line.className = 'race-hour';
			line.style.left = h * 3600000 / axisMs * 100 + '%';
			line.title = h + 'h of race time';
			line.appendChild(cell('span', h + 'h', 'race-hour-lbl'));
			track.appendChild(line);
		}

		// The stop windows sit on the bar in one lane, labelled "stop·from–to"
		// when the window is wide enough to hold it (the title always has it).
		var windows = mode() === 'race' && !state.raceOver ? (s.windows || []) : [];
		windows.forEach(function (w) {
			var range = w.earliest === w.latest ? String(w.latest) : w.earliest + '–' + w.latest;
			var win = document.createElement('div');
			win.className = 'race-window lane-one' + (w.stop === 1 ? ' next' : '');
			win.style.left = pct(w.earliest - 1);
			win.style.width = 'calc(' + widthPct(w.earliest - 1, w.latest) + ' + 2px)';
			win.title = 'Stop ' + w.no + ': any lap from ' + w.earliest + ' to ' + w.latest;
			if (driveStopNote(s, w)) {
				win.className += ' over-max';
				win.title += ' (' + driveStopNote(s, w) + (s.drive.changeLap !== null && s.drive.changeLap !== undefined ? ', by lap ' + s.drive.changeLap : '') + ')';
			}
			if ((frac(w.latest) - frac(w.earliest - 1)) * track.clientWidth >= range.length * 6 + 8) {
				win.appendChild(cell('span', w.no + '·', 'race-window-no'));
				win.appendChild(document.createTextNode(range));
			}
			track.appendChild(win);
		});
		s.pitLaps.forEach(function (lap, i) {
			var mark = document.createElement('div');
			mark.className = 'race-pit';
			mark.style.left = pct(lap - 0.5);
			mark.title = 'Stop ' + (i + 1) + ', lap ' + lap;
			track.appendChild(mark);
		});
		var now = document.createElement('div');
		now.className = 'race-now';
		now.style.left = pct(s.lap);
		track.appendChild(now);
		// The next-lap marker rides on the now line: "L118 70s" (the lap and its countdown).
		var nowLbl = cell('span', '', 'race-now-lbl');
		nowLbl.style.left = pct(s.lap);
		// Near the right edge the label sits left of the line, inside the bar.
		if (parseFloat(pct(s.lap)) > 85) { nowLbl.classList.add('flip'); }
		track.appendChild(nowLbl);

		var legend = document.createElement('div');
		legend.className = 'race-legend';
		var fin = !!state.raceOver;
		var finWord = state.session && state.session.state === 'retired' ? 'retired' : 'finished';
		// The same final lap as the Race card's (the retired lap when one is marked).
		var finLap = fin ? S.finalLap(rows, state.session) : null;
		legend.appendChild(cell('span', fin ? 'Lap ' + (finLap ? finLap.lap : s.lap) + ' · ' + fmtClock(finLap ? finLap.elapsedMs : s.elapsedMs) + ' run · ' + finWord
			: 'Lap ' + s.lap + ' of ~' + total + ' · ' + fmtClock(s.elapsedMs) + ' run · ' + fmtClock(Math.max(s.timeLeftMs, 0)) + ' left'));
		var right = cell('span', '', 'race-windows');
		right.appendChild(cell('span', '', 'race-expect'));
		right.appendChild(document.createTextNode(
			fin ? '' : (mode() === 'race' && !windows.length ? (s.timeLeftMs > 0 ? ' · enough fuel to the flag' : ' · race over') : '')
			+ (mode() === 'race' && s.burnRate ? ' · ' + (s.burnRate / U.litresPerUnit).toFixed(2) + ' ' + U.fuel + '/lap' : '')));
		var overStops = fin ? [] : windows.map(function (w) { return driveStopNote(s, w); }).filter(Boolean);
		if (overStops.length) { right.appendChild(cell('span', ' · ' + overStops.join(' · '), 'drv-over-note')); }
		legend.appendChild(right);
		box.appendChild(legend);
		tickLapClock();
	}

	return {
		renderBar: renderBar
	};
};
