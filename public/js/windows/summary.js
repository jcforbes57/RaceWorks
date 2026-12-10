/*
 * windows/summary.js: the Summary window: the read-out (practice and qualifying) and the race cards (race clock, stops,
 * fuel, driver, pace, tires), the stop time's tick, and the official timing listener (rw:timing). A part of the run
 * sheet (strategy.js builds it with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.summary = function (P) {
	'use strict';
	var S = P.S;
	var RWTime = P.RWTime;
	var boot = P.boot;
	var planId = P.planId;
	var U = P.U;
	var sheetPost = P.sheetPost;
	var TI = P.TI;
	var setById = P.setById;
	var serialOf = P.serialOf;
	var setLabel = P.setLabel;
	var tiresTitle = P.tiresTitle;
	var fmt = P.fmt;
	var fmtClock = P.fmtClock;
	var n1 = P.n1;
	var fuel = P.fuel;
	var jugs = P.jugs;
	var delta = P.delta;
	var cell = P.cell;
	var readoutCell = P.readoutCell;
	var $ = P.$;
	var state = P.state;
	var view = P.view;
	var hub = P.hub;
	var mode = P.mode;
	var adoptRevision = P.adoptRevision;
	var safely = P.safely;
	var render = P.render;
	function poll() { return P.poll.apply(null, arguments); }
	var lapsBand = P.lapsBand;
	var fuelBand = P.fuelBand;
	function renderControl() { return P.renderControl.apply(null, arguments); }
	var clockOfDay = P.clockOfDay;
	var driveParts = P.driveParts;
	var finishInfo = P.finishInfo;
	var liveFuelNow = P.liveFuelNow;
	var noteOfficialEnd = P.noteOfficialEnd;
	var officialParts = P.officialParts;
	var OVER_WHY = P.OVER_WHY;
	var paceEstTip = P.paceEstTip;
	var raceClockParts = P.raceClockParts;
	var stopEstimate = P.stopEstimate;
	var stopsNote = P.stopsNote;
	var stopTimeParts = P.stopTimeParts;
	function paintPinned() { return P.paintPinned.apply(null, arguments); }
	function renderBar() { return P.renderBar.apply(null, arguments); }

	function officialCell(box, s, extra) {
		var x = officialParts(s);
		if (!x) { return; }
		readoutCell(box, 'Official time to go', x.text, x.cls + (extra ? ' ' + extra : ''));
		var div = box.lastChild;
		div.id = 'ro-official';
		div.title = x.title;
	}
	document.addEventListener('rw:timing', function (e) {
		var was = state.official.live && RWTime.hms(state.official.timeToGo) !== null;
		state.official = e.detail || { live: false };
		noteOfficialEnd(state.official);
		safely('stop time', tickStopTime);
		var o = state.official;
		var liveBand = mode() === 'race' && o.live && !o.stale ? S.liveFlagBand(o.flag) : null;
		if (view.lastSummary && liveBand !== (state.barLiveBand || null)) {
			safely('progress bar', function () { renderBar(view.lastSummary, view.sheetRows); });
		}
		var now = state.official.live && RWTime.hms(state.official.timeToGo) !== null;
		if (mode() === 'race') {
			// The Race panel's clock is in place whichever source it shows: just repaint it.
			if (view.lastSummary) { safely('race clock', function () { paintRaceClock(view.readoutSummary || view.lastSummary); paintPinned(); }); }
			return;
		}
		var div = $('ro-official');
		if (was !== now || (now && !div)) {
			// The box comes or goes: draw the read-out again.
			if (view.lastSummary) { safely('read-out', function () { renderReadout(view.lastSummary, liveFuelNow()); }); }
			return;
		}
		if (!now || !div) { return; }
		// Same box, new time: just change its text (this comes twice a second).
		var x = officialParts(view.lastSummary);
		div.querySelector('.val').textContent = x.text;
		var big = div.classList.contains('big');
		div.className = x.cls + (big ? ' big' : '');
		div.title = x.title;
	});

	function tiresReadout(box, s) {
		if (s.tires && Object.keys(s.tires).length) {
			readoutCell(box, 'Tires · laps on them', setLabel(s.tireSetId, s.tires) + ' · ' + s.lapsOnTires, 'tires-cell');
		}
	}

	// ── Time until the next stop ──────────────────────────────────────────
	// The Stops panel's clock line changes every second between laps.
	function tickStopTime() {
		var div = $('ro-stop');
		var s = view.readoutSummary || view.lastSummary;
		if (!div || !s) { return; }
		var x = stopTimeParts(stopEstimate(s));
		if (!x) { return; }
		div.className = 'stop-time ' + x.cls;
		div.title = x.title;
		div.textContent = x.text;
		var closes = $('ro-stop-closes');
		if (closes) { closes.textContent = x.closes; }
		var note = $('ro-stops-note');
		if (note) { note.textContent = stopsNote(stopEstimate(s), s); }
	}

	// ── Stint and driver time ─────────────────────────────────────────────
	// Two different clocks: the stint restarts at every stop (and on a driver
	// change), the driver time only when another driver gets in.
	function stintCell(box, s, cls) {
		readoutCell(box, 'Fuel stint', fmtClock(s.stintMs), cls);
		box.lastChild.title = 'Time since the last pit stop or driver change.\nRestarts at every stop, even when the same driver stays in.\nDriver time counts from when the driver got in.';
	}
	/** "set driver": takes the Lap list to the pit row nobody has named a driver on. */
	function setDriverLink(label) {
		var a = document.createElement('a');
		a.href = '#';
		a.className = 'set-fill';
		a.textContent = 'set driver';
		a.title = 'Name who got in on the pit row (lap ' + label + ')';
		a.addEventListener('click', function (e) {
			e.preventDefault();
			var rows = $('sheet-body') ? $('sheet-body').querySelectorAll('tr[data-lap-id]') : [];
			for (var i = 0; i < rows.length; i++) {
				var first = rows[i].querySelector('td');
				if (first && first.textContent.trim() === String(label)) {
					var td = rows[i].querySelector('td[data-col="driver"]');
					if (td) { td.scrollIntoView({ block: 'center' }); td.click(); }
					return;
				}
			}
		});
		return a;
	}
	function driveCell(box, s) {
		var x = driveParts(s);
		if (!x) { return; }
		readoutCell(box, 'Driver time (in car)', x.text, 'drive-time ' + x.cls);
		var div = box.lastChild;
		div.title = x.title;
		div.insertBefore(cell('span', x.sub, 'sub'), div.lastChild);
		div.insertBefore(cell('span', x.note, 'sub opens'), div.lastChild);
	}

	var LIVE_LABELS = /^(Fuel left|Laps to reserve|Laps of fuel|Pit by lap|Next stop window|Stops left)/;

	// The readout with the live fuel figures in place of the rows', each marked "live".
	function renderReadout(rowSummary, live) {
		var box = $('readout');
		var s = live ? Object.assign({}, rowSummary, {
			fuelLeft: live.fuelLeft, lapsToReserve: live.lapsToReserve, pitByLap: live.pitByLap,
			windows: live.windows, stopsLeft: live.stopsLeft
		}) : rowSummary;
		view.readoutSummary = s;
		view.readoutLive = !!live;
		readoutCells(box, s);
		var note = $('live-fuel-note');
		if (note) {
			note.hidden = !(live && live.refuelSeen);
			if (live && live.refuelSeen) {
				var at = new Date(RWTime.utcMs(live.refuelUtc));
				note.textContent = 'Refuel seen ' + at.toLocaleTimeString([], { hour12: false }) + ', waiting for the lap';
			}
		}
		if (!live || mode() === 'race') { return; }
		Array.prototype.forEach.call(box.children, function (div) {
			var lbl = div.querySelector('.lbl');
			if (lbl && LIVE_LABELS.test(lbl.textContent)) {
				lbl.appendChild(cell('span', 'live', 'live-tag'));
			}
		});
	}

	function readoutCells(box, s) {
		box.textContent = '';
		var p = s.plan;
		if (mode() === 'qualifying') {
			// Best lap first and biggest; then the two things that end a run: fuel and the clock.
			readoutCell(box, 'Best lap', fmt(s.bestMs), 'hero');
			readoutCell(box, 'Time left', fmtClock(Math.max(s.timeLeftMs, 0)), 'big');
			officialCell(box, s, 'big');
			readoutCell(box, 'Fuel left ' + U.fuel, fuel(s.fuelLeft), 'banded big', fuelBand(s.fuelLeft));
			readoutCell(box, 'Laps of fuel', n1(s.lapsToReserve), 'banded big', lapsBand(s.lapsToReserve));
			readoutCell(box, 'Last lap', fmt(s.lastMs));
			var lastRow = s.lastMs !== null && s.bestMs !== null ? s.lastMs - s.bestMs : null;
			readoutCell(box, 'Last vs best', lastRow === null ? '' : (lastRow === 0 ? 'best' : delta(lastRow)), lastRow === 0 ? 'good' : '');
			readoutCell(box, 'Laps', s.lap);
			tiresReadout(box, s);
			return;
		}
		if (mode() === 'practice') {
			readoutCell(box, 'Laps', s.lap);
			readoutCell(box, 'Time left', fmtClock(Math.max(s.timeLeftMs, 0)));
			officialCell(box, s);
			readoutCell(box, 'Last lap', fmt(s.lastMs));
			readoutCell(box, 'Best lap', fmt(s.bestMs));
			readoutCell(box, 'Avg green', fmt(s.avgGreenMs));
			readoutCell(box, 'Fuel left ' + U.fuel, fuel(s.fuelLeft), 'banded', fuelBand(s.fuelLeft));
			readoutCell(box, 'Laps to reserve', n1(s.lapsToReserve), 'banded', lapsBand(s.lapsToReserve));
			stintCell(box, s, '');
			if (s.measuredRate !== null) { readoutCell(box, 'Measured ' + U.fuel + '/lap', (s.measuredRate / U.litresPerUnit).toFixed(2)); }
			if (s.dashRate !== null) { readoutCell(box, 'Dash ' + U.fuel + '/lap', (s.dashRate / U.litresPerUnit).toFixed(2)); }
			tiresReadout(box, s);
			return;
		}
		racePanels(box, s);
	}

	// ── Race mode: the five panels ─────────────────────────────────────────
	// Race (the clock), Stops (when to pit), Fuel, Driver (drive time, when the
	// engine reports it) and Pace. Each is a small block: a label, a headline
	// and a few figures.
	function panel(cls, label, note) {
		var pn = document.createElement('div');
		pn.className = 'pn ' + cls;
		var l = cell('div', label, 'lbl');
		if (note !== undefined) { l.appendChild(cell('i', note)); }
		pn.appendChild(l);
		return pn;
	}
	function bigLine(pn, text, small, cls) {
		var d = cell('div', text, 'big' + (cls ? ' ' + cls : ''));
		if (small) { d.appendChild(cell('small', small)); }
		pn.appendChild(d);
		return d;
	}
	/** A span of plain text and key words: seg('lap ', ['117', 'k']) — a pair is [text, class]. */
	function seg() {
		var sp = document.createElement('span');
		Array.prototype.forEach.call(arguments, function (a) {
			if (typeof a === 'string') { sp.appendChild(document.createTextNode(a)); } else if (a.nodeType) { sp.appendChild(a); } else { sp.appendChild(cell('span', a[0], a[1] || 'k')); }
		});
		return sp;
	}
	/**
	 * A figure in a header box's lines, the one style for all of them: the
	 * label in normal weight (.k), the value bold (.v). valueFirst gives
	 * "1.2 laps left" rather than "best 2:27.095"; vcls colours the value,
	 * kcls styles the label (a driver's name is .who).
	 */
	function kv(label, value, valueFirst, vcls, kcls) {
		var sp = document.createElement('span');
		sp.className = 'kv';
		var v = cell('span', value, 'v' + (vcls ? ' ' + vcls : ''));
		var k = label ? cell('span', label, 'k' + (kcls ? ' ' + kcls : '')) : null;
		if (k && !valueFirst) { sp.appendChild(k); sp.appendChild(document.createTextNode(' ')); }
		sp.appendChild(v);
		if (k && valueFirst) { sp.appendChild(document.createTextNode(' ')); sp.appendChild(k); }
		return sp;
	}
	/** Lines of figures, a dot between those on one line. */
	function subLines(pn, lines) {
		var d = document.createElement('div');
		d.className = 'subs';
		lines.forEach(function (line) {
			var ln = document.createElement('div');
			ln.className = 'ln';
			line.forEach(function (sp) { ln.appendChild(sp); });
			d.appendChild(ln);
		});
		pn.appendChild(d);
		return d;
	}
	// ── Links from the cards to the windows and settings behind each figure (window-goto.js) ──
	// A target is { window, ... }; a settings link is the plan form's field (boot.links.plan). Absent helpers or rights: no link.
	var CL = window.CardLinks;
	function toWindow(el, target, tip) {
		if (!el || !window.RWGoto) { return el; }
		window.RWGoto.attach(hub);
		return window.RWGoto.cardLink(el, target, tip);
	}
	function toPlanField(el, field, tip) {
		var base = boot.links && boot.links.plan;
		if (!el || !base || !window.RWGoto) { return el; }
		return window.RWGoto.cardPage(el, base + '#f_' + field, tip);
	}
	/** The id of the last lap run, and of the best one, for linking a figure to its row in the Lap list. */
	function lapRowIds() {
		var done = (view.sheetRows || []).filter(function (r) { return !r.predicted && !r.isPace && num0(r.lap_ms); });
		var best = done.filter(function (r) { return r.isBest; });
		return { last: done.length ? done[done.length - 1].id : null, best: best.length ? best[best.length - 1].id : null };
	}
	function num0(x) { return x !== null && x !== undefined && x !== '' && Number(x) > 0; }
	function liveTag(pn) { if (view.readoutLive) { pn.querySelector('.lbl').appendChild(cell('span', 'live', 'live-tag')); } }

	function paintRaceClock(s) {
		var big = $('ro-race-big');
		if (!big || !s) { return; }
		var x = raceClockParts(s);
		big.firstChild.nodeValue = x.text;
		big.className = 'big ' + x.cls;
		$('ro-race-note').textContent = x.note;
		big.parentNode.title = x.title;
	}

	function racePanels(box, s) {
		var p = s.plan;
		var fin = state.raceOver ? finishInfo(s) : null;
		var ofLaps = s.lap > 0 && s.finishLap ? s.finishLap : (p.totalLaps ? Math.round(p.totalLaps) : null);
		box.classList.add('panels');
		box.textContent = '';

		if (fin) {
			// Finished or retired: the result in place of the clock, the stop call, fuel and the driver's time.
			var st0 = state.session || {};
			var done = panel('race fin', 'Race', st0.state === 'retired' && st0.retiredAtMs ? 'marked retired ' + clockOfDay(st0.retiredAtMs) : (OVER_WHY[st0.why] || 'finished'));
			bigLine(done, st0.state === 'retired' ? 'RETIRED' : 'FINISHED');
			var fl = [];
			if (fin.classPos) { fl.push([kv('in ' + (fin.className || 'class') + (fin.overall ? ' (P' + fin.overall + ' overall)' : ''), 'P' + fin.classPos, true)]); }
			fl.push([kv('lap', String(fin.laps)), kv('run', fin.runMs !== null ? fmtClock(fin.runMs) : '—')]);
			fl.push([kv('last lap at', fin.lastAtMs ? clockOfDay(fin.lastAtMs) : '—'), kv('best', fmt(fin.bestMs) || '—')]);
			subLines(done, fl);
			box.appendChild(done);
			var st = panel('stops fin', 'Stops', 'whole race');
			bigLine(st, String(fin.stops), fin.stops === 1 ? 'stop' : 'stops');
			if (fin.fuelUsed !== null) { subLines(st, [[kv('fuel used', fuel(fin.fuelUsed) + ' ' + U.fuel, true)]]); }
			box.appendChild(st);
			if (fin.drivers.length) {
				var dt = panel('drv fin', 'Drive time', 'race total');
				subLines(dt, fin.drivers.map(function (d) { return [kv(d.name, fmtClock(d.ms), false, '', 'who')]; }));
				box.appendChild(dt);
			}
			box.classList.toggle('n4', !fin.drivers.length);
		}
		var race = panel('race', 'Race', '');
		race.querySelector('i').id = 'ro-race-note';
		var rb = bigLine(race, '', 'to go');
		rb.id = 'ro-race-big';
		rb.insertBefore(document.createTextNode(''), rb.firstChild);
		var lapKv = kv('lap', s.lap + ' / ~' + (ofLaps || '?'));
		if (s.paceEstimated) { lapKv.classList.add('est'); lapKv.title = paceEstTip(s); }
		var rows0 = lapRowIds();
		toWindow(lapKv, { window: CL.window.raceLap, lap: rows0.last }, 'Show this lap in the Lap list');
		toWindow(race.querySelector('i'), { window: CL.window.raceNote }, 'Open Race control');
		// Headline and two lines at most: what is left of the minimum drive time is on hover.
		var raceLines = [[lapKv], [kv('laps left', n1(s.lapsLeftAvg), true)]];
		if (s.minDriveLeftMs !== null) { race.title = 'Minimum drive time left: ' + (s.minDriveLeftMs > 0 ? fmtClock(s.minDriveLeftMs) : 'met'); }
		subLines(race, raceLines);
		if (!fin) { box.appendChild(race); paintRaceClock(s); }

		// Stops
		var pi = S.pitIn(s);
		var est = stopEstimate(s);
		var sx = stopTimeParts(est);
		var stops = panel('stops' + (pi.kind === 'now' ? ' now' : (pi.soon && pi.kind === 'in' ? ' soon' : '')), 'Stops', stopsNote(est, s));
		stops.querySelector('i').id = 'ro-stops-note';
		if (s.paceEstimated) { stops.title = paceEstTip(s); }
		var stopsLeft = s.stopsLeft === null ? '' : String(s.stopsLeft) + (s.requiredStopsLeft > (s.stopsLeft || 0) ? ' (rules ' + s.requiredStopsLeft + ')' : '');
		var stopsBig;
		if (pi.kind === 'nopace') {
			stopsBig = bigLine(stops, '—');
			var noPaceLines = [[seg('no pace yet: no green lap, no earlier sheet at this track, no plan target')]];
			if (pi.pitByLap !== null) { noPaceLines.push([kv('pit by lap', String(pi.pitByLap), true)]); }
			subLines(stops, noPaceLines);
		} else if (pi.kind === 'none') {
			stopsBig = bigLine(stops, !s.burnRate ? '—' : (s.timeLeftMs > 0 ? 'NO STOP' : 'RACE OVER'));
			subLines(stops, [[seg(!s.burnRate ? 'no fuel rate yet' : (s.timeLeftMs > 0 ? 'fuel lasts to the flag' : ''))], [kv('stops left', stopsLeft, true)]]);
		} else {
			stopsBig = bigLine(stops, pi.kind === 'now' ? 'PIT NOW' : 'PIT IN ' + pi.laps, pi.kind === 'now' ? '' : (pi.laps === 1 ? 'lap' : 'laps'));
			var w = s.windows[0];
			var winSp = kv('', (w.earliest === w.latest ? 'L' + w.latest : 'L' + w.earliest + '–' + w.latest));
			winSp.title = 'Pit window, laps ' + (w.earliest === w.latest ? w.latest : w.earliest + '–' + w.latest);
			toWindow(winSp, { window: CL.window.stopsWindow }, 'Open Pit cycle');
			var line1 = [winSp];
			if (sx) {
				var clockSp = cell('span', sx.text, 'stop-time ' + sx.cls);
				clockSp.id = 'ro-stop';
				clockSp.title = sx.title;
				line1.push(clockSp);
			}
			var closesSp = cell('span', sx ? sx.closes : '', 'stop-closes');
			closesSp.id = 'ro-stop-closes';
			subLines(stops, [line1, [closesSp, kv('left', stopsLeft, true)]]);
		}
		toWindow(stopsBig, { window: CL.window.stopsHeadline }, 'Open Stops');
		liveTag(stops);
		if (!fin) { box.appendChild(stops); }

		// Fuel: the two bands keep their colours.
		var fuelPn = panel('fuel', 'Fuel', 'laps to reserve');
		var fb = bigLine(fuelPn, '');
		var fuelChip = cell('span', fuel(s.fuelLeft) + ' ' + U.fuel, 'band');
		var fbg = fuelBand(s.fuelLeft);
		if (fbg) { fuelChip.style.background = fbg.bg; fuelChip.style.color = fbg.fg; }
		var lapsChip = cell('span', n1(s.lapsToReserve) + ' laps', 'band res');
		var lbg = lapsBand(s.lapsToReserve);
		if (lbg) { lapsChip.style.background = lbg.bg; lapsChip.style.color = lbg.fg; }
		fb.appendChild(fuelChip);
		fb.appendChild(lapsChip);
		// Headline and two lines at most. Labels are short, each before its value; every figure is also in the card's tooltip.
		var rate = function (v) { return (v / U.litresPerUnit).toFixed(2); };
		var titled = function (sp, title) { sp.title = title; return sp; };
		var dot = function () { return seg(' · '); };
		var perLap = U.fuel + '/lap ';
		var rates = [];
		var tip = [];
		if (s.measuredRate !== null) { rates.push(titled(kv(perLap + 'meas', rate(s.measuredRate)), U.fuel + '/lap measured')); tip.push(perLap + 'measured ' + rate(s.measuredRate)); }
		if (s.dashRate !== null) { rates.push(titled(kv((s.measuredRate !== null ? '' : perLap) + 'dash', rate(s.dashRate)), U.fuel + '/lap from the dash readings')); tip.push(perLap + 'from the dash ' + rate(s.dashRate)); }
		var dashCal = window.RWFuelAnchor.headerText(s.dashCal);
		// The calibration scales the headline figure, so it sits in the box's label line, after "Fuel".
		var lblEl = fuelPn.querySelector('.lbl');
		if (dashCal) {
			lblEl.insertBefore(titled(kv('cal', dashCal.text.replace(/^dash cal /, '')), 'Dash ' + dashCal.text.replace(/^dash /, '') + ': ' + dashCal.title), lblEl.querySelector('i'));
			tip.push(dashCal.text + ': ' + dashCal.title);
		}
		var jugMode = s.fueling === 'jugs';
		// The mode's own figures, one line.
		var modeFigs = [];
		if (jugMode) {
			modeFigs.push(titled(kv('jugs full', jugs(s.jugsToFull)), 'Jugs to full'), titled(kv('end', n1(s.jugsToEnd)), 'Jugs to the end of the race'));
			tip.push('jugs to full ' + jugs(s.jugsToFull), 'jugs to the end ' + n1(s.jugsToEnd));
		} else {
			rigFigures(modeFigs, s, titled, tip);
		}
		// What to add to finish, only when there is something to add: it takes the mode line's place.
		var addFigs = [];
		if (s.stopsLeft !== null && s.stopsLeft <= 1 && s.fuelToAddToFinish !== null && s.fuelToAddToFinish > 0.05) {
			addFigs.push(titled(kv('add', '+' + fuel(s.fuelToAddToFinish) + ' ' + U.fuel), 'Add now to finish'));
			tip.push('add now to finish +' + fuel(s.fuelToAddToFinish) + ' ' + U.fuel);
			if (jugMode && s.jugsToFinish !== null && s.jugsToFinish > 0.05) { addFigs.push(titled(kv('jugs', jugs(s.jugsToFinish)), 'Jugs to add now to finish')); }
			else if (!jugMode && s.secondsToAddToFinish !== null && s.secondsToAddToFinish > 0.05) { addFigs.push(titled(kv('fill', n1(s.secondsToAddToFinish) + ' s'), 'Fill time to finish')); }
		}
		var joined = function (list) { var out = []; list.forEach(function (x, i) { if (i) { out.push(dot()); } out.push(x); }); return out; };
		rates.forEach(function (sp) { toWindow(sp, { window: CL.window.fuelRates }, 'Open Driver fuel rates'); });
		if (jugMode) { modeFigs.forEach(function (sp) { toPlanField(sp, CL.field.jugSize, 'Change the jug size in the plan settings'); }); }
		var fuelLines = [joined(rates), joined(addFigs.length ? addFigs : modeFigs)];
		fuelPn.title = tip.join('\n');
		// The Jugs / Rig switch takes the label line's right end (the badge says what the laps figure is).
		var lblNote = lblEl.querySelector('i');
		if (boot.canFueling) { lblNote.textContent = ''; lblNote.appendChild(fuelSwitch(jugMode)); }
		lapsChip.title = 'Laps to the fuel reserve';
		subLines(fuelPn, fuelLines.filter(function (l) { return l.length; }));
		var fuelCmds = window.RWFuelCmd ? window.RWFuelCmd.pair(document) : null;
		if (fuelCmds) { fuelPn.appendChild(fuelCmds); }
		liveTag(fuelPn);
		if (!fin) { box.appendChild(fuelPn); }

		// Driver: only when the engine reports drive time (summary.drive).
		var dv = fin ? null : S.driverView(s.drive);
		if (dv) {
			var drv = panel('drv ' + dv.state, 'Driver', 'consecutive');
			// The wording (clock deadline, "if green", "~", no-driver notes) is driveParts': one place decides.
			var dp = driveParts(s);
			var drvBig = bigLine(drv, dp.time, dp.max ? '/ ' + dp.max : '');
			if (dp.max) { toPlanField(drvBig.querySelector('small'), CL.field.maxDrive, 'Change the maximum drive time in the plan settings'); }
			drv.title = dp.title;
			if (dv.pct !== null) {
				var bar = document.createElement('div');
				bar.className = 'bar';
				var fill = document.createElement('i');
				fill.style.width = dv.pct + '%';
				bar.appendChild(fill);
				drv.appendChild(bar);
			}
			// A change nobody has named is "change?" up top, so its first line is the pit and the guess.
			var dlines = [dp.noteRow ? [seg(dp.sub)] : [seg([dp.name, 'who'], dp.sub ? ' · ' + dp.sub : '')]];
			if (dp.note) { dlines.push([dp.noteRow ? setDriverLink(dp.noteRow) : seg([dp.note])]); }
			var drvLines = subLines(drv, dlines);
			toWindow(drvLines.querySelector('.who'), { window: CL.window.driverName }, 'Open the Driver report');
			box.appendChild(drv);
		}
		if (!fin) { box.classList.toggle('n4', !dv); }

		// Pace: a collapsible block on a phone.
		var pace = document.createElement('div');
		pace.className = 'pn pace';
		var det = document.createElement('details');
		// The readout is redrawn every second: the block stays open or shut as the person left it.
		if (state.paceOpen) { det.open = true; }
		det.addEventListener('toggle', function () { state.paceOpen = det.open; });
		var sum = document.createElement('summary');
		sum.appendChild(document.createTextNode('Pace '));
		sum.appendChild(cell('b', 'last ' + (fmt(s.lastMs) || '—')));
		det.appendChild(sum);
		var inner = document.createElement('div');
		inner.className = 'inner';
		inner.appendChild(cell('div', 'Pace', 'lbl'));
		inner.lastChild.appendChild(cell('i', 'last lap'));
		inner.appendChild(cell('div', fmt(s.lastMs) || '—', 'big'));
		var stintCls = { ok: 'good', near: 'warn', over: 'bad' }[s.stintState] || '';
		var paceLines = [
			[kv('avg', fmt(s.avgGreenMs)), kv('best', fmt(s.bestMs))],
			[kv('stint', fmtClock(s.stintMs), false, stintCls)]
		];
		pace.title = 'avg = average green-flag lap';
		paceLines[0][1].classList.add('best');
		var rows1 = lapRowIds();
		toWindow(inner.querySelector('.big'), { window: CL.window.paceLast, lap: rows1.last }, 'Show the last lap in the Lap list');
		toWindow(paceLines[0][0], { window: CL.window.paceAvg }, 'Open Stats');
		toWindow(paceLines[0][1], { window: CL.window.paceBest, lap: rows1.best }, 'Show the best lap in the Lap list');
		toWindow(paceLines[1][0], { window: CL.window.paceStint }, 'Open Stints');
		subLines(inner, paceLines);
		det.appendChild(inner);
		if (state.paceOpen === undefined) { state.paceOpen = !(window.matchMedia && window.matchMedia('(max-width: 760px)').matches); }
		det.open = state.paceOpen;
		det.addEventListener('toggle', function () { state.paceOpen = det.open; });
		pace.appendChild(det);
		box.appendChild(pace);
		box.appendChild(tiresCard(s));

		// Gaps: from the live session (public/js/sheet-layout.js), so it draws with the rest.
		if (window.RWLayout) {
			box.appendChild(RWLayout.gapsPanel());
			RWLayout.fit(box);
		}

		view.pinData = { s: s, pi: pi, dv: dv, dp: dv ? driveParts(s) : null };
		paintPinned();
	}

	/** The Jugs / Rig switch, on the Fuel card's last line (its header has no room beside the calibration and the live tag): the current mode in bold, a click asks, then changes the event. */
	var fuelSwitchEl = null, fuelSwitchMode = null;
	function fuelSwitch(jugMode) {
		// One button for the life of the page: the card is redrawn every second, and a press that began on a button
		// removed before it ended would not click.
		if (fuelSwitchEl && fuelSwitchMode === jugMode) { return fuelSwitchEl; }
		var b = fuelSwitchEl = document.createElement('button');
		fuelSwitchMode = jugMode;
		b.type = 'button';
		b.className = 'fuel-mode';
		b.title = 'Fueling for this event: ' + (jugMode ? 'jugs' : 'the fuel rig') + '. Click to switch.';
		[['Jugs', jugMode], ['Rig', !jugMode]].forEach(function (m, i) {
			if (i) { b.appendChild(document.createTextNode(' ⇄ ')); }
			b.appendChild(cell('span', m[0], m[1] ? 'on' : ''));
		});
		b.addEventListener('click', function () {
			if (!window.confirm('Changes fueling for every sheet at ' + boot.eventName + ' to ' + (jugMode ? 'the fuel rig' : 'jugs') + '.')) { return; }
			b.disabled = true;
			RWConflictUI.save(sheetPost, b.closest('[data-window]'), '/strategy/' + planId + '/fueling', { fueling: jugMode ? 'rig' : 'jugs', base: { fueling: jugMode ? 'jugs' : 'rig' } }, {
				format: function (path, v) { return v === 'jugs' ? 'Jugs' : 'Rig'; },
				held: function () { b.disabled = false; },
				theirs: function () { poll(); },
				done: function (res) {
					state.plan = res.plan;
					adoptRevision(res.revision);
					render();
				},
				fail: function () { b.disabled = false; state.problem = 'Could not change the fueling. Check the connection.'; renderControl(); }
			});
		});
		return b;
	}
	/**
	 * The fuel rig's figures for the Fuel card: seconds to fill the tank, and how the latest stop went. A rig with no fill
	 * time cannot work any of them out, so the card says what to set rather than showing blanks.
	 */
	function rigFigures(figs, s, titled, tip) {
		if (!s.plan.refuelRate) {
			var a = document.createElement('a');
			a.href = '/plans/' + planId + '/edit';
			a.className = 'set-fill';
			a.textContent = 'Set the fill time';
			a.title = 'The fuel rig needs the time to fill an empty tank (Plan settings).\nUntil then the seconds figures are blank.';
			figs.push(a);
			return;
		}
		if (s.secsToFull !== null) { figs.push(titled(kv('fill', n1(s.secsToFull) + ' s'), 'Seconds on the rig to fill the tank now')); tip.push('seconds to fill the tank ' + n1(s.secsToFull)); }
		var ls = s.lastStop;
		// The latest stop's plugged time is on hover; its length is the line's second figure.
		if (ls && ls.pluggedS !== null) { tip.push('plugged ' + n1(ls.pluggedS) + ' s at the latest stop'); }
		if (ls && ls.stopMs !== null) { figs.push(titled(kv('stop', fmtClock(ls.stopMs)), 'Length of the latest stop' + (ls.pluggedS !== null ? ' (plugged ' + n1(ls.pluggedS) + ' s)' : ''))); tip.push('latest stop ' + fmtClock(ls.stopMs)); }
	}
	/** Laps on the set: the age most of its corners share (the oldest when they all differ). */
	function setAge(s) {
		var ages = s.cornerLaps ? Object.keys(s.cornerLaps).map(function (p) { return s.cornerLaps[p]; }) : [];
		if (!ages.length) { return s.lapsOnTires; }
		var count = {};
		ages.forEach(function (a) { count[a] = (count[a] || 0) + 1; });
		return ages.reduce(function (best, a) { return count[a] > count[best] || (count[a] === count[best] && a > best) ? a : best; }, ages[0]);
	}
	/**
	 * The Tires card: the set on the car (with its brand), laps on it as the headline, and, only when a corner is not
	 * like the rest, that corner's tire and age. The serials of all four are on hover.
	 */
	function tiresCard(s) {
		var pn = document.createElement('div');
		pn.className = 'pn tires';
		var have = s.tires && Object.keys(s.tires).length;
		var lbl = cell('div', 'Tires', 'lbl');
		lbl.appendChild(cell('i', have ? 'on the car' : ''));
		pn.appendChild(lbl);
		if (!have) {
			var none = cell('div', '—', 'big stale');
			none.appendChild(cell('small', 'no tires recorded'));
			pn.appendChild(none);
			return pn;
		}
		// The set's age is what most of its corners have run (a single swapped tire starts again on its own).
		var age0 = setAge(s);
		var big = cell('div', String(age0), 'big');
		big.appendChild(cell('small', age0 === 1 ? 'lap' : 'laps'));
		toWindow(big, { window: CL.window.tiresLaps }, 'Open Stints');
		pn.appendChild(big);
		var st = s.tireSetId ? setById[s.tireSetId] : null;
		var name = setLabel(s.tireSetId, s.tires);
		var brand = st && st.brand ? st.brand : '';
		var lines = [[seg([name, 'v'], brand ? ' · ' + brand : '')]];
		var race = s.lap ? 'this race ' + s.lap + ' laps' : '';
		// A corner shows only when it differs: another tire than the set's, or a different age than the set's.
		var odd = TI.positions.filter(function (pos) {
			var age = s.cornerLaps ? s.cornerLaps[pos] : undefined;
			var other = st && st.tires[pos] && st.tires[pos] !== s.tires[pos];
			return s.tires[pos] && (other || (age !== undefined && age !== age0));
		});
		// Headline and two lines at most: a corner that is not like the rest is the second line (the first, and how many
		// more); otherwise the second line is the laps this race.
		var oddText = odd.map(function (pos) {
			var age = s.cornerLaps && s.cornerLaps[pos] !== undefined ? s.cornerLaps[pos] : age0;
			return pos + ' ' + serialOf(s.tires[pos]) + ' · ' + age + ' ' + (age === 1 ? 'lap' : 'laps');
		});
		if (oddText.length) { lines.push([seg([oddText[0], 'k'], oddText.length > 1 ? ' +' + (oddText.length - 1) + ' more' : '')]); } else if (race) { lines.push([seg(race)]); }
		pn.title = [tiresTitle(s.tires), race].concat(oddText).filter(Boolean).join('\n');
		var tireLines = subLines(pn, lines);
		toWindow(tireLines.querySelector('.v'), { window: CL.window.tiresSet, set: s.tireSetId }, 'Open Tire pressures');
		return pn;
	}

	return {
		tickStopTime: tickStopTime,
		renderReadout: renderReadout
	};
};
