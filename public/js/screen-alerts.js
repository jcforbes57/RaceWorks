/*
 * screen-alerts.js: the control screen's alert strip, above the dock.
 *
 * One list decides what the strip shows (alerts()), so what is "always
 * visible" is a change here and nowhere else:
 *   flag      the track's flag: Race Monitor's when live, else the car's flag
 *             receiver's; the receiver's red or black always wins. Beside it the
 *             receiver's flag for our car (black, meatball), the flag station
 *             and its own warnings, as the flag banner shows them
 *             (RWSheetKit.flagItems). A receiver quiet for a minute: "(no update)".
 *   conn      no connection to RaceWorks, or laps that could not be saved;
 *             also a layout the server would not keep
 *   pit       the stop call: box now, or laps to the stop
 *   fuel      laps to reserve at or under the sheet's warning thresholds
 *   feed      a lap-time source in trouble (the sheet's problem chips)
 *   penalty   race control's penalties and warnings for our cars
 * Each alert: { id, kind, level: ok | info | warn | bad, icon, text, title }.
 * The strip can shrink to icons (the choice is saved with the layout) but
 * never closes.
 *
 * The list is pure and tested by `node tests/screen-alerts.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./sheet-kit.js'));
	} else {
		root.RWScreenAlerts = factory(root.RWSheetKit);
	}
})(typeof self !== 'undefined' ? self : this, function (K) {
	'use strict';

	var ICONS = { flag: '⚑', conn: '⇅', pit: '↳', fuel: '⛽', feed: '◉', penalty: '⚠' };

	/** A flag's word as an alert level: green ok, cautions warn, red and black bad, the rest info. */
	function flagLevel(word) {
		var w = String(word || '').toLowerCase();
		if (!w) { return null; }
		if (/green/.test(w)) { return 'ok'; }
		if (/red|black/.test(w)) { return 'bad'; }
		if (/yellow|caution|purple|fcy|code|slow|warn/.test(w)) { return 'warn'; }
		return 'info';
	}

	// The receiver's flags that stop the session or the car: never overridden by Race Monitor.
	var STOP_LEVELS = ['red', 'black'];
	var RECEIVER = 'The car’s flag receiver';

	/** The track flag, then the receiver's other flags (our car, the flag station, its own warnings). */
	function flagAlerts(input) {
		var nowMs = input.nowMs || Date.now();
		var items = input.telemetry ? K.flagItems(input.telemetry, nowMs) : [];
		var stale = !!input.telemetry && K.flagsStale(input.telemetry, nowMs);
		var mark = stale ? ' (no update)' : '';
		var o = input.official || {};
		var tr = input.telemetry && input.telemetry.flags && input.telemetry.flags.track;
		var stop = !stale && items.filter(function (it) { return it.kind === 'track' && STOP_LEVELS.indexOf(it.level) >= 0; })[0];
		var track;
		if (stop) {
			track = { id: 'flag', kind: 'flag', level: 'bad', icon: ICONS.flag, text: stop.label, title: RECEIVER + ': ' + stop.label };
		} else if (o.live && o.flag) {
			var word = String(o.flag).toLowerCase() === 'finish' ? 'Checkered' : o.flag;
			track = { id: 'flag', kind: 'flag', level: flagLevel(o.flag), icon: ICONS.flag, text: word + (o.stale ? ' (no update)' : ''), title: 'Race Monitor: ' + word + ' flag' };
		} else if (tr && tr.level && tr.level !== 'none') {
			track = { id: 'flag', kind: 'flag', level: flagLevel(tr.level), icon: ICONS.flag, text: (tr.label || tr.level) + mark, title: RECEIVER };
		} else {
			track = { id: 'flag', kind: 'flag', level: 'info', icon: ICONS.flag, text: 'No flag', title: 'No live timing or flag receiver reporting a flag' };
		}
		var out = [track];
		items.forEach(function (it) {
			if (it.kind === 'track') { return; }
			var level = it.kind === 'car' && it.level === 'black' ? 'bad' : flagLevel(it.level);
			var title = it.kind === 'car' ? 'Flag for our car, from its flag receiver' : RECEIVER;
			out.push({ id: 'flag-' + it.kind, kind: 'flag', level: level, icon: ICONS.flag, text: it.label + mark, title: title });
		});
		return out;
	}

	function connAlert(input) {
		var c = input.conn;
		if (!c || (!c.offline && !c.problem)) { return null; }
		if (c.offline) {
			return { id: 'conn', kind: 'conn', level: 'bad', icon: ICONS.conn, text: 'No connection to RaceWorks', title: c.problem || 'The sheet could not be refreshed: what it shows may be old' };
		}
		return { id: 'conn', kind: 'conn', level: 'warn', icon: ICONS.conn, text: c.problem, title: 'Saving laps' };
	}

	function layoutAlert(input) {
		var l = input.layoutSave;
		if (!l) { return null; }
		return {
			id: 'layout', kind: 'conn', level: 'warn', icon: ICONS.conn, text: 'Layout not saved' + (l.status === 413 ? ': too big' : ''),
			title: l.status === 413 ? 'Close some windows or reset a layout you no longer use' : 'The server did not keep the layout' + (l.status ? ' (' + l.status + ')' : '')
		};
	}

	function pitAlert(input) {
		var p = input.pit;
		if (input.mode !== 'race' || input.raceOver || !p || p.kind === 'none') { return null; }
		if (p.kind === 'nopace') { return { id: 'pit', kind: 'pit', level: 'info', icon: ICONS.pit, text: 'Pit: no pace yet' + (p.pitByLap !== null && p.pitByLap !== undefined ? ' · by lap ' + p.pitByLap : ''), title: 'No green lap, no earlier sheet at this track and no plan target: no stop window to work out' + (p.pitByLap !== null && p.pitByLap !== undefined ? '. The fuel reaches lap ' + p.pitByLap : '') }; }
		var est = p.estimated ? ' (estimated: no green lap yet)' : '';
		if (p.kind === 'now') { return { id: 'pit', kind: 'pit', level: 'bad', icon: ICONS.pit, text: 'BOX NOW', title: 'The latest lap to stop is this one' + est }; }
		return {
			id: 'pit', kind: 'pit', level: p.soon ? 'warn' : 'info', icon: ICONS.pit,
			text: 'Pit in ' + (p.estimated ? '~' : '') + p.laps + (p.laps === 1 ? ' lap' : ' laps') + (p.open ? ' · window open' : ''),
			title: 'Laps until the latest lap of the next stop window' + est
		};
	}

	function fuelAlert(input) {
		var s = input.readout;
		if (!s || input.raceOver || s.lapsToReserve === null || s.lapsToReserve === undefined || !isFinite(s.lapsToReserve)) { return null; }
		var th = s.thresholds || { lapsWarn: 10, lapsDanger: 5 };
		if (s.lapsToReserve > th.lapsWarn) { return null; }
		return {
			id: 'fuel', kind: 'fuel', level: s.lapsToReserve <= th.lapsDanger ? 'bad' : 'warn', icon: ICONS.fuel,
			text: 'Fuel: ' + Math.max(0, s.lapsToReserve).toFixed(1) + ' laps to reserve', title: 'Laps of fuel left before the reserve'
		};
	}

	function feedAlerts(input) {
		return (input.chips || []).map(function (c) {
			return { id: 'feed-' + c.id, kind: 'feed', level: c.level === 'red' ? 'bad' : c.level === 'amber' ? 'warn' : 'info', icon: ICONS.feed, text: c.label, title: 'Lap-time source: ' + c.label };
		});
	}

	function penaltyAlerts(input) {
		var ours = (input.ours || []).map(String);
		if (input.car) { ours.push(String(input.car)); }
		var out = [];
		(input.raceControl || []).forEach(function (s) {
			if (ours.indexOf(String(s.car)) < 0) { return; }
			(s.penalties || []).forEach(function (p, i) {
				out.push({
					id: 'penalty-' + s.car + '-' + i, kind: 'penalty', level: 'bad', icon: ICONS.penalty,
					text: '#' + s.car + ' ' + [p.action, p.note].filter(Boolean).join(': '), title: 'Race control' + (p.time ? ', ' + p.time : '')
				});
			});
			if (s.warnings) {
				out.push({ id: 'warnings-' + s.car, kind: 'penalty', level: 'warn', icon: ICONS.penalty, text: '#' + s.car + ' ' + s.warnings + (s.warnings === 1 ? ' warning' : ' warnings'), title: 'Race control warnings' });
			}
		});
		return out;
	}

	/**
	 * input: { mode, raceOver, official, telemetry, nowMs, conn, layoutSave, readout, pit, chips, raceControl, car, ours }
	 * nowMs: the server's clock. The strip's alerts in its order: flags, connection, pit, fuel, feeds, penalties.
	 */
	function alerts(input) {
		input = input || {};
		return flagAlerts(input).concat([connAlert(input), layoutAlert(input), pitAlert(input), fuelAlert(input)].filter(Boolean), feedAlerts(input), penaltyAlerts(input));
	}

	/** Draw the strip: an item per alert (icons only when compact) and the shrink toggle, which never closes it. */
	function draw(strip, list, compact, onToggle) {
		strip.textContent = '';
		strip.classList.toggle('compact', !!compact);
		list.forEach(function (a) {
			var it = document.createElement('span');
			it.className = 'al al-' + a.kind + ' al-' + a.level;
			it.title = a.text + (a.title ? ' · ' + a.title : '');
			var ic = document.createElement('span');
			ic.className = 'al-icon';
			ic.setAttribute('aria-hidden', 'true');
			ic.textContent = a.icon;
			it.appendChild(ic);
			var tx = document.createElement('span');
			tx.className = 'al-text';
			tx.textContent = a.text;
			it.appendChild(tx);
			strip.appendChild(it);
		});
		var sp = document.createElement('span');
		sp.className = 'al-sp';
		strip.appendChild(sp);
		var btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'al-toggle';
		btn.textContent = compact ? '»' : '«';
		btn.title = compact ? 'Show the alerts’ text' : 'Shrink the alerts to icons';
		btn.setAttribute('aria-pressed', compact ? 'true' : 'false');
		btn.addEventListener('click', function () { onToggle(!compact); });
		strip.appendChild(btn);
	}

	return { alerts: alerts, draw: draw, flagLevel: flagLevel, ICONS: ICONS };
});
