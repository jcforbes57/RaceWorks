/*
 * screen-alerts.js: the control screen's alert strip, above the dock.
 *
 * One list decides what the strip shows (alerts()), so what is "always
 * visible" is a change here and nowhere else:
 *   flag      the track's flag (Race Monitor's when live, else the car's flag receiver)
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
		module.exports = factory();
	} else {
		root.RWScreenAlerts = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var ICONS = { flag: '⚑', pit: '↳', fuel: '⛽', feed: '◉', penalty: '⚠' };

	/** A flag's word as an alert level: green ok, cautions warn, red and black bad, the rest info. */
	function flagLevel(word) {
		var w = String(word || '').toLowerCase();
		if (!w) { return null; }
		if (/green/.test(w)) { return 'ok'; }
		if (/red|black/.test(w)) { return 'bad'; }
		if (/yellow|caution|purple|fcy|code|slow/.test(w)) { return 'warn'; }
		return 'info';
	}

	function flagAlert(input) {
		var o = input.official || {};
		if (o.live && o.flag) {
			var word = String(o.flag).toLowerCase() === 'finish' ? 'Checkered' : o.flag;
			return { id: 'flag', kind: 'flag', level: flagLevel(o.flag), icon: ICONS.flag, text: word + (o.stale ? ' (no update)' : ''), title: 'Race Monitor: ' + word + ' flag' };
		}
		var tr = input.telemetry && input.telemetry.flags && input.telemetry.flags.track;
		if (tr && tr.level && tr.level !== 'none') {
			return { id: 'flag', kind: 'flag', level: flagLevel(tr.level) || 'info', icon: ICONS.flag, text: tr.label || tr.level, title: 'The car’s flag receiver' };
		}
		return { id: 'flag', kind: 'flag', level: 'info', icon: ICONS.flag, text: 'No flag', title: 'No live timing or flag receiver reporting a flag' };
	}

	function pitAlert(input) {
		var p = input.pit;
		if (input.mode !== 'race' || input.raceOver || !p || p.kind === 'none') { return null; }
		if (p.kind === 'now') { return { id: 'pit', kind: 'pit', level: 'bad', icon: ICONS.pit, text: 'BOX NOW', title: 'The latest lap to stop is this one' }; }
		return {
			id: 'pit', kind: 'pit', level: p.soon ? 'warn' : 'info', icon: ICONS.pit,
			text: 'Pit in ' + p.laps + (p.laps === 1 ? ' lap' : ' laps') + (p.open ? ' · window open' : ''),
			title: 'Laps until the latest lap of the next stop window'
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
			return { id: 'feed-' + c.id, kind: 'feed', level: c.level === 'red' ? 'bad' : 'warn', icon: ICONS.feed, text: c.label, title: 'Lap-time source: ' + c.label };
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
	 * input: { mode, raceOver, official, telemetry, readout, pit, chips, raceControl, car, ours }
	 * The strip's alerts in its order: flag, pit, fuel, feeds, penalties.
	 */
	function alerts(input) {
		input = input || {};
		return [flagAlert(input), pitAlert(input), fuelAlert(input)].filter(Boolean).concat(feedAlerts(input), penaltyAlerts(input));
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
