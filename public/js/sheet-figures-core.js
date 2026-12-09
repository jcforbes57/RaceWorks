/*
 * sheet-figures-core.js: the run sheet's stop time and drive time texts, from the figures alone (sheet-figures.js
 * passes in the clock and the last crossing).
 *
 *   var F = RWSheetFigures.create({ S: RWStrategy, fmt, fmtClock, hm: RWTime.hm, zone: boot.zone, driverNames });
 *   F.stopTimeParts(est, nowMs)   the Pit-by-time box from RWStrategy.stopTime's estimate, or null
 *   F.driveParts(s, at)           the driver's time against the max, from the summary; at = { nowMs, crossingMs(), caution() }
 *
 * Tested by `node tests/sheet-figures-core.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWSheetFigures = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	function create(c) {
		var S = c.S, fmt = c.fmt, fmtClock = c.fmtClock, zone = c.zone, driverNames = c.driverNames;
		var hm = c.hm;

		function stopTimeParts(est, nowMs) {
			if (!est || est.status === 'none') { return null; }
			// A countdown shows whole seconds left, never rounded up.
			var count = function (ms) { return S.fmtMs(Math.floor(ms / 1000) * 1000, false, 0); };
			var tag = est.caution ? ' (under caution)' : '';
			var parts = {
				cls: est.caution ? 'warn' : '', closes: '', label: 'Pit by time' + tag,
				title: 'Expecting ' + fmt(est.lapMs) + ' laps' + (est.caution ? ' under caution' : ' at green pace') + ', pit by lap ' + est.latestLap
					+ (est.earliestLap !== est.latestLap ? ' (window from lap ' + est.earliestLap + ')' : '')
					+ (est.caution ? '\nAssumes ' + est.cautionLeft + ' more caution lap' + (est.cautionLeft === 1 ? '' : 's') + ', then green.' : '')
			};
			if (est.status === 'finish') {
				return Object.assign(parts, { text: 'No stop needed', sub: 'fuel lasts to the flag', cls: 'good' });
			}
			if (est.status === 'now') {
				return Object.assign(parts, { text: 'Stop now', sub: 'last lap to pit', cls: 'bad' });
			}
			// The window's two ends come from the same lap clock as the by time.
			var wc = S.windowClock(est, zone, nowMs);
			parts.text = '~' + wc.text;
			parts.closes = wc.countdown.kind + ' in ' + count(wc.countdown.ms);
			parts.title += '. The window runs from ' + (wc.open ? 'now' : wc.from) + ' to ' + wc.to + ' ' + wc.zone + (est.caution ? ' if the caution lasts as assumed' : '');
			if (est.status !== 'wait') { parts.cls = est.caution ? 'warn' : 'good'; }
			return parts;
		}

		function driveParts(s, at) {
			var d = s.drive;
			if (!d || !d.laps) { return null; }
			if (d.changeAtPit) {
				// Each row is the car at the line, so a pit row holds the driver who got in: until the crew names them, whose time it is isn't known.
				// name/time/max feed the header's Driver panel and pinned line, as in the normal case below;
				// stayed is the worst case, the driver before having stayed in, and the colour is by it.
				var stayed = d.stayedDriverId ? driverNames[d.stayedDriverId] || 'Driver' : null;
				var worst = stayed ? 'if ' + stayed + ' stayed in: ' + hm(d.stayedMs) + (d.maxMs ? ' / ' + hm(d.maxMs) : '') : '';
				return {
					text: 'driver change?',
					name: 'Driver?', time: 'change?', max: '', stayed: worst,
					cls: { over: 'bad' }[d.stayedState] || 'warn', sub: 'pit L' + d.changeAtPit + (stayed ? ' · ' + stayed + ' stayed? ' + hoursMinutes(d.stayedMs) : ''), note: 'set driver', noteRow: d.changeAtPit,
					title: 'Lap ' + d.changeAtPit + ' is a pit stop with no driver.\nEnter the driver getting in on its pit row: the drive time picks up from that stop.'
						+ (stayed ? '\nUntil then the time shown is ' + stayed + '’s, if they stayed in.' : '')
				};
			}
			var name = d.driverId ? (driverNames[d.driverId] || 'Driver') : 'Driver?';
			var notes = [];
			if (d.unknown) {
				notes.push(d.blankLaps ? 'no driver on the last ' + d.blankLaps + ' lap' + (d.blankLaps === 1 ? '' : 's') + ': counted as ' + name : 'no driver entered');
			}
			if (d.estimatedLaps) {
				notes.push(d.estimatedLaps + ' lap' + (d.estimatedLaps === 1 ? '' : 's') + ' with no time counted at the average lap');
			}
			var parts = {
				text: name + ' ' + (d.estimatedLaps ? '~' : '') + fmtClock(d.ms) + (d.maxMs ? ' / ' + hm(d.maxMs) : ''),
				cls: { near: 'warn', over: 'bad' }[d.state] || '',
				name: name,
				time: (d.estimatedLaps ? '~' : '') + fmtClock(d.ms),
				max: d.maxMs ? hm(d.maxMs) : '',
				sub: '',
				note: notes.join('; '),
				title: 'Time since ' + name + ' got in (from lap ' + d.firstLabel + ').\nFuel stops with the same driver don’t restart it.\nPace laps and time in the pits count.'
			};
			if (!d.maxMs) { return parts; }
			if (d.state === 'over') {
				parts.sub = 'over max: change now';
			} else if (d.afterFlag) {
				parts.sub = 'max not reached before the flag';
			} else if (d.changeNow) {
				parts.sub = 'change this lap';
			} else {
				// The deadline is by the clock (last crossing + time left to max), whatever the pace; the lap is an estimate.
				var crossing = at.crossingMs();
				var lap = d.changeLap !== null ? ' (~lap ' + d.changeLap + (at.caution() ? ' if green' : '') + ')' : '';
				var clock = S.clockText(crossing + d.leftMs, zone, at.nowMs).text;
				parts.sub = 'change by ~' + clock + lap;
				parts.title += '\nMax is reached at about ' + clock + ' by the clock.'
					+ (d.changeLap !== null ? '\nLap ' + d.changeLap + ' is the last lap inside it, at the average green lap and with the forecast’s fuel stops.\nUnder a caution the laps are slower, so it comes after the clock time.' : '');
			}
			return parts;
		}

		return { stopTimeParts: stopTimeParts, driveParts: driveParts };
	}

	return { create: create };
});
