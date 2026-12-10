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
 *   vs        the comparison set's events, each once (vsAlerts): a car pitting, a car closing on us
 *             within the pace call's horizon, us closing on a car ahead
 *   telemetry, timing, stream   the feed lights, always on (green when fine), and
 *   weather   the forecast: these four are the sheet's own elements (slot: the
 *             element's id), which draw() moves into the strip's right end, so
 *             each keeps its renderer and its popover
 * Each alert: { id, kind, level: ok | info | warn | bad, icon, text, title, flag?, slot? }.
 * flag: the kind of flag an alert shows (flagKind()); stripState() turns the
 * flags into how the whole strip looks (tint and pulse).
 * The strip can shrink to icons (the choice is saved with the layout) but
 * never closes.
 *
 * The list is pure and tested by `node tests/screen-alerts.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('./sheet-kit.js'), require('./rw-flags.js'), require('./strategy-util.js'));
	} else {
		root.RWScreenAlerts = factory(root.RWSheetKit, root.RWFlags, root.RWStrategyUtil);
	}
})(typeof self !== 'undefined' ? self : this, function (K, Flags, Util) {
	'use strict';

	var ICONS = { flag: '⚑', conn: '⇅', pit: '↳', fuel: '⛽', feed: '◉', penalty: '⚠', telemetry: '●', timing: '●', stream: '●', weather: '☂', vs: '◎' };

	// The flag receiver's levels that name no flag in the table (Telemetry::FLAG_LEVELS): its own warning is a caution.
	var RECEIVER_LEVELS = { warn: { kind: 'caution', level: 'warn' }, blue: { kind: null, level: 'info' }, info: { kind: null, level: 'info' } };
	// How the strip looks for each kind in the flag table: the yellow family is one caution tint, a meatball looks black.
	var STRIP_KINDS = { code35: 'caution', code60: 'caution', yellow: 'caution', meatball: 'black', debris: null };

	/** A flag's word as an alert level, from the flag table: green ok, cautions warn, red and black bad, the rest info. */
	function flagLevel(word) {
		var w = String(word || '').toLowerCase();
		if (!w) { return null; }
		if (RECEIVER_LEVELS[w]) { return RECEIVER_LEVELS[w].level; }
		return Flags.prop(Flags.kind(w), 'alert') || 'info';
	}

	/**
	 * What a flag word is, for how the strip looks: 'black' (black and meatball), 'red', 'checkered', 'caution' (yellow,
	 * full course yellow, Code 60, Code 35, the receiver's warning), 'green', 'white', or null. Read through the flag table.
	 */
	function flagKind(word) {
		var w = String(word || '').toLowerCase();
		if (!w) { return null; }
		if (RECEIVER_LEVELS[w]) { return RECEIVER_LEVELS[w].kind; }
		var k = Flags.kind(w);
		return k === null ? null : (k in STRIP_KINDS ? STRIP_KINDS[k] : k);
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
			track = { id: 'flag', kind: 'flag', flag: flagKind(stop.label) || 'red', level: 'bad', icon: ICONS.flag, text: stop.label, title: RECEIVER + ': ' + stop.label };
		} else if (o.live && o.flag) {
			var word = String(o.flag).toLowerCase() === 'finish' ? 'Checkered' : o.flag;
			track = { id: 'flag', kind: 'flag', flag: flagKind(word), level: flagLevel(o.flag), icon: ICONS.flag, text: word + (o.stale ? ' (no update)' : ''), title: 'Race Monitor: ' + word + ' flag' };
		} else if (tr && tr.level && tr.level !== 'none') {
			track = { id: 'flag', kind: 'flag', flag: flagKind(tr.level) || flagKind(tr.label), level: flagLevel(tr.level), icon: ICONS.flag, text: (tr.label || tr.level) + mark, title: RECEIVER };
		} else {
			track = { id: 'flag', kind: 'flag', flag: null, level: 'info', icon: ICONS.flag, text: 'No flag', title: 'No live timing or flag receiver reporting a flag' };
		}
		var out = [track];
		items.forEach(function (it) {
			if (it.kind === 'track') { return; }
			var level = it.kind === 'car' && it.level === 'black' ? 'bad' : flagLevel(it.level);
			var title = it.kind === 'car' ? 'Flag for our car, from its flag receiver' : RECEIVER;
			out.push({ id: 'flag-' + it.kind, kind: 'flag', flag: it.kind === 'car' ? (flagKind(it.level) || flagKind(it.label)) : flagKind(it.level), level: level, icon: ICONS.flag, text: it.label + mark, title: title });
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
		var th = s.thresholds || Util.FUEL_BANDS;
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

	/** A feed light's state as an alert level: lit and fine is green, waiting amber, broken red, off or not set up plain. */
	function lightLevel(l) {
		if (!l || !l.on || !l.ready) { return 'info'; }
		return { ok: 'ok', wait: 'warn', bad: 'bad' }[l.state] || 'info';
	}

	/** The always-on status: the feed lights and the forecast. input.lights: { telemetry, timing, stream } each { state, on, ready }; input.weather: the forecast is on the page. */
	function statusAlerts(input) {
		var out = [];
		var lights = input.lights || {};
		[['telemetry', 'Telemetry'], ['timing', 'Live timing'], ['stream', 'Stream']].forEach(function (k) {
			if (!lights[k[0]]) { return; }
			out.push({ id: 'light-' + k[0], kind: k[0], slot: 'light-' + k[0], level: lightLevel(lights[k[0]]), icon: ICONS[k[0]], text: k[1], title: k[1] + ' feed' });
		});
		if (input.weather) { out.push({ id: 'weather', kind: 'weather', slot: 'strat-weather', level: 'info', icon: ICONS.weather, text: 'Forecast', title: 'The forecast for the track' }); }
		return out;
	}

	var VS_TTL_MS = 60000;                 // an event shows this long after it is first seen
	var VS_KEEP_MS = 24 * 3600 * 1000;     // the seen events are remembered this long (a race and more)

	/**
	 * The comparison set's events as alerts, each raised once. input: { cars, nowMs, ttlMs? } where cars is
	 * [{ car, pit (the pit-lane phase, or null), laps (completed), stops (its stop count), pace (field-race.js paceCall) }]
	 * and state is what this returned last time ({ events: { key: firstSeenMs }, inPit: { car: lap it came in on } }), kept
	 * by the caller across redraws and reloads. Returns { alerts, state }.
	 *   pit        "#77 pitted · L118" when the car comes into the pit lane; the lap is the one it comes in on
	 *   closing    "#77 closing · catch in ~N laps": behind us, quicker, and paceCall says Defend (the catch falls
	 *              inside its horizon)
	 *   catching   "catching #12 · ~N laps": ahead of us, slower, and paceCall says Push
	 * An event is keyed by car and lap or stop count, so it is raised once and shown for ttlMs after it was first seen.
	 */
	function vsAlerts(input, state) {
		var nowMs = typeof input.nowMs === 'number' ? input.nowMs : Date.now();
		var ttl = input.ttlMs || VS_TTL_MS;
		var events = {}, inPit = {};
		Object.keys((state && state.events) || {}).forEach(function (k) { if (nowMs - state.events[k] < VS_KEEP_MS) { events[k] = state.events[k]; } });
		var raised = [];
		function raise(key, a) {
			if (events[key] === undefined) { events[key] = nowMs; }
			a.key = key;
			raised.push(a);
		}
		(input.cars || []).forEach(function (c) {
			var car = String(c.car);
			if (c.pit) {
				var was = state && state.inPit ? state.inPit[car] : undefined;
				var lap = was !== undefined ? was : (c.laps === null || c.laps === undefined ? 0 : c.laps) + 1;
				inPit[car] = lap;
				raise(car + ':pit:' + lap, { kind: 'pit', level: 'info', text: '#' + car + ' pitted · L' + lap, title: 'A car in the comparison set came into the pit lane' });
			}
			var p = c.pace;
			var n = p && p.catchLaps !== null && p.catchLaps !== undefined ? Math.max(1, Math.ceil(p.catchLaps - 1e-9)) : null;
			if (p && n !== null && p.kind === 'closing' && p.call === 'defend') {
				raise(car + ':closing:' + (c.stops || 0), { kind: 'closing', level: 'warn', text: '#' + car + ' closing · catch in ~' + n + (n === 1 ? ' lap' : ' laps'), title: 'Quicker than us and catches us before our next stop, theirs or the flag' });
			} else if (p && n !== null && p.kind === 'closing-in' && p.call === 'push') {
				raise(car + ':catching:' + (c.stops || 0), { kind: 'catching', level: 'info', text: 'catching #' + car + ' · ~' + n + (n === 1 ? ' lap' : ' laps'), title: 'We are quicker and catch them before our next stop, theirs or the flag' });
			}
		});
		var alerts = raised.filter(function (a) { return nowMs - events[a.key] < ttl; }).map(function (a) {
			return { id: 'vs-' + a.key, kind: 'vs', level: a.level, icon: ICONS.vs, text: a.text, title: a.title };
		});
		return { alerts: alerts, state: { events: events, inPit: inPit } };
	}

	var FLASH_MS = 2500;   // the green flash after a caution
	var CAUTIONISH = ['caution', 'red', 'black'];

	/**
	 * How the whole strip looks, from the flags it lists: 'black' (a black or meatball flag for our car), 'red', 'caution',
	 * 'checkered', 'flash' (green after a caution or a red: once, for FLASH_MS), or 'calm' (no tint). The worst flag wins.
	 * prev: what this returned last time ({ state, since }); returns { state, since, flag }, flag the kind that decided it.
	 */
	function stripState(list, prev, nowMs) {
		var kinds = (list || []).filter(function (a) { return a.kind === 'flag' && a.flag; }).map(function (a) { return a.flag; });
		var has = function (k) { return kinds.indexOf(k) >= 0; };
		var raw = has('black') ? 'black' : has('red') ? 'red' : has('caution') ? 'caution' : has('checkered') ? 'checkered' : 'calm';
		var was = prev && prev.state;
		var since = prev && prev.state === raw ? prev.since : nowMs;
		if (raw === 'calm' && has('green')) {
			var flashing = was === 'flash' && nowMs - prev.since < FLASH_MS;
			if (flashing) { return { state: 'flash', since: prev.since }; }
			if (CAUTIONISH.indexOf(was) >= 0) { return { state: 'flash', since: nowMs }; }
		}
		return { state: raw, since: since };
	}

	/**
	 * input: { mode, raceOver, official, telemetry, nowMs, conn, layoutSave, readout, pit, chips, raceControl, car, ours, vs (vsAlerts' alerts) }
	 * nowMs: the server's clock. The strip's alerts in its order: flags, connection, pit, fuel, feeds, penalties, then the always-on status.
	 */
	function alerts(input) {
		input = input || {};
		return flagAlerts(input).concat([connAlert(input), layoutAlert(input), pitAlert(input), fuelAlert(input)].filter(Boolean), feedAlerts(input), penaltyAlerts(input), input.vs || [], statusAlerts(input));
	}

	/**
	 * Draw the strip: an item per alert (icons only when compact), then the sheet's own status elements (the feed lights
	 * and the forecast, moved in by their ids) at the right end, and the shrink toggle, which never closes it.
	 */
	function draw(strip, list, compact, onToggle) {
		// Give the status elements back to their parking place before the strip is cleared.
		var park = document.getElementById('alert-slots');
		Array.prototype.slice.call(strip.querySelectorAll('[data-slot]')).forEach(function (n) { n.removeAttribute('data-slot'); if (park) { park.appendChild(n); } });
		strip.textContent = '';
		strip.classList.toggle('compact', !!compact);
		list.filter(function (a) { return !a.slot; }).forEach(function (a) {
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
		list.filter(function (a) { return a.slot; }).forEach(function (a) {
			var node = document.getElementById(a.slot);
			if (!node) { return; }
			node.setAttribute('data-slot', a.kind);
			node.classList.add('al-slot');
			strip.appendChild(node);
		});
		var btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'al-toggle';
		btn.textContent = compact ? '»' : '«';
		btn.title = compact ? 'Show the alerts’ text' : 'Shrink the alerts to icons';
		btn.setAttribute('aria-pressed', compact ? 'true' : 'false');
		btn.addEventListener('click', function () { onToggle(!compact); });
		strip.appendChild(btn);
	}

	return { alerts: alerts, draw: draw, vsAlerts: vsAlerts, VS_TTL_MS: VS_TTL_MS, flagLevel: flagLevel, flagKind: flagKind, stripState: stripState, FLASH_MS: FLASH_MS, ICONS: ICONS };
});
