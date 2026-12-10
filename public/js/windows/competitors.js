/*
 * The control screen's competitor windows (public/js/sheet-windows.js):
 * Battle, Gap evolution, Head-to-head, Stints, Pit cycle, Cars closing, Pit ghost, Field map, Crossing order and Driver report. The numbers are
 * field-race.js's. Each window draws in its own file (windows/competitors-<name>.js); this file holds what they share,
 * creates them and registers them.
 *
 * Inputs, from the page and the sheet's hub (public/js/sheet-hub.js):
 *   the live field: window.RWField (field-timing.js) and its "rw:field" events
 *   "focus"  the focus car and comparison set (public/js/screen-focus.js)
 *   "sheet"  the run sheet's view: our finish lap and the sheet's pit loss
 *   "picks"  this person's extra drivers and cars for the Driver report and Stints (public/js/extra-picks.js)
 * A window redraws at most once a second while it is open.
 */
(function () {
	'use strict';
	var W = window.RWWindows;
	var bootEl = document.getElementById('strategy-boot');
	if (!W || !bootEl || !window.RWHub) { return; }
	var boot = JSON.parse(bootEl.textContent);
	var hub = window.RWHub.forSheet(boot.planId);
	var FR = window.RWFieldRace, RV = window.RWRivals, FO = window.RWScreenFocus;
	var K = window.RWKeepView;
	var WV = window.RWWindowVs;
	var XP = window.RWExtraPicks;
	var NS = 'http://www.w3.org/2000/svg';

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined && text !== null) { e.textContent = text; }
		return e;
	}
	function svg(tag, attrs) {
		var e = document.createElementNS(NS, tag);
		Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
		return e;
	}
	function lapText(s) {
		if (s === null || s === undefined || !isFinite(s)) { return ''; }
		var m = Math.floor(s / 60);
		var r = s - m * 60;
		return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
	}
	function signed(s, digits) {
		if (s === null || s === undefined || !isFinite(s)) { return ''; }
		return (s > 0 ? '+' : s < 0 ? '−' : '±') + Math.abs(s).toFixed(digits === undefined ? 1 : digits);
	}
	function note(body, text) { body.textContent = ''; body.appendChild(el('p', 'muted small', text)); }

	// ── What every window reads ─────────────────────────────────────────────

	/** The live session, our car and the focus, or { why } when there is nothing to draw from. */
	function context() {
		if (!FR || !window.RMonitor) { return { why: 'No live timing for this event (no Race Monitor race or Red Mist event set).' }; }
		var f = window.RWField && typeof window.RWField.read === 'function' ? window.RWField.read() : null;
		if (!f || !f.session || !f.session.cars || !Object.keys(f.session.cars).length) { return { why: 'Waiting for live timing.' }; }
		var ours = f.car ? String(f.car) : '';
		var focus = FO ? FO.clean(hub.get('focus')) : { car: '', set: 'near', list: [] };
		var car = FO ? FO.carOf(focus, ours) : ours;
		if (!car || !f.session.byNumber(car)) { return { why: car ? 'Car #' + car + ' isn’t in this session (yet).' : 'No car set for this sheet.' }; }
		var v = hub.get('sheet') || {};
		var plan = RV && v.summary ? RV.planFromForecast(v.summary, v.plan) : {};
		var session = f.session;
		var us = session.byNumber(car);
		// The sheet's finish lap is our car's: another focus car has no laps-to-flag from it.
		var lapsLeft = car === ours && plan.finishLap && us.laps !== null ? Math.max(plan.finishLap - us.laps, 0) : null;
		var nowRace = session.startedAt ? Date.now() - session.startedAt : null;
		var rivals = RV ? RV.analyse(session, car, Date.now(), undefined, plan) : [];
		return { session: session, ours: ours, car: car, focus: focus, plan: plan, lapsLeft: lapsLeft, nowRace: nowRace, rivals: rivals,
			set: FO ? FO.compare(session, focus, ours) : [],
			// A window's own comparison set: its vs choice, else the header's (window-vs.js).
			setFor: function (id) { return WV ? WV.resolve(hub, id, session, car) : this.set; } };
	}

	/** A window's explanation of its figures, opened from the window's "?" (public/js/rw-help.js): a lead line, then bullets. Lines are an array (lead first), a { lead, items } object, or one string. */
	function foot(body, id, text) {
		var all = Array.isArray(text) ? text : text && typeof text === 'object' ? [text.lead].concat(text.items || []) : [text];
		all = all.filter(function (x) { return typeof x === 'string' && x !== ''; });
		if (window.RWHelp) { body.appendChild(window.RWHelp.rich(id, all[0], all.slice(1))); return; }
		body.appendChild(el('p', 'muted small cw-foot', all.join(' ')));
	}

	// ── Pace chips ──────────────────────────────────────────────────────────


	/** A rival's pace as a chip (field-race.js paceCall decides, paceCallText words it); its reasons are the tooltip. */
	function paceChipEl(pc, extra) {
		var text = pc ? FR.paceCallText(pc) : '';
		if (!text) { return null; }
		var e = el('span', 'pace-chip pace-' + pc.level, text);
		e.title = pc.reasons.concat(extra || []).join('\n');
		return e;
	}

	// ── Extra picks: the Driver report's drivers from other cars, Stints' cars ──

	/** This person's extra picks for this event: { drivers: ["car|name"], cars: ["number"] } (screen.js saves them). */
	function picks() {
		var p = hub.get('picks');
		return { drivers: p && Array.isArray(p.drivers) ? p.drivers : [], cars: p && Array.isArray(p.cars) ? p.cars : [] };
	}
	function setPicks(kind, list) {
		var p = picks();
		p[kind] = list;
		hub.publish('picks', p);
	}
	/** A window's Add picker for one kind of pick (extra-picks.js), adding and removing through the hub. */
	function pickBar(top, kind, o) {
		if (!XP) { return; }
		XP.bar(K, top, kind + '-picks', Object.assign(o, {
			onAdd: function (v) { var l = picks()[kind]; if (l.indexOf(v) < 0 && l.length < XP.MAX_PICKS) { setPicks(kind, l.concat([v])); } },
			onRemove: function (v) { setPicks(kind, picks()[kind].filter(function (x) { return x !== v; })); }
		}));
	}
	function pickedDriverLabel(v) {
		var cut = v.indexOf('|');
		return v.slice(cut + 1) + ' (#' + v.slice(0, cut) + ')';
	}
	/** A picked car or driver the timing has nothing for now (gone from the session, or before its laps). */
	function noDataRow(label, cols) {
		var tr = el('tr', 'xp-nodata');
		tr.appendChild(el('td', '', label));
		var td = el('td', 'muted small', 'no data');
		td.colSpan = cols - 1;
		tr.appendChild(td);
		return tr;
	}

	// ── Window parts ───────────────────────────────────────────────────────────

	// Each window part (windows/competitors-<name>.js, loaded first) takes what it needs from P and adds what it
	// gives. They are created in page order; a part reads only what the core or an earlier part gives.
	var P = { FO: FO, FR: FR, K: K, RV: RV, WV: WV, boot: boot, el: el, foot: foot, hub: hub, lapText: lapText, noDataRow: noDataRow, note: note, paceChipEl: paceChipEl, pickBar: pickBar, pickedDriverLabel: pickedDriverLabel, picks: picks, redraw: redraw, signed: signed, soon: soon, svg: svg };
	// A part that fails to load or to build takes only its own windows with it: they say so, and the rest (and RWVsWatch) work.
	var WINDOWS_OF = { battle: ['battle'], 'gap-evolution': ['gap-evolution'], 'head-to-head': ['head-to-head'], stints: ['stints'], 'driver-report': ['driver-report'], 'pit-cycle': ['pit-cycle'], 'cars-closing': ['cars-closing'], maps: ['pit-ghost', 'field-map'], 'crossing-order': ['crossing-order'] };
	var partFailed = {};
	function noop() { return null; }
	['battle', 'gap-evolution', 'head-to-head', 'stints', 'driver-report', 'pit-cycle', 'cars-closing', 'maps', 'crossing-order'].forEach(function (name) {
		try {
			var made = window.RWCompetitorParts[name](P);
			Object.keys(made).forEach(function (k) { P[k] = made[k]; });
		} catch (e) {
			var why = e && e.message ? e.message : String(e);
			WINDOWS_OF[name].forEach(function (id) { partFailed[id] = why; });
			if (window.console) { console.error(new Date().toISOString() + ' Competitor windows: ' + name + ': ' + why, e); }
		}
	});
	var drawBattle = P.drawBattle, drawClosing = P.drawClosing, drawCrossings = P.drawCrossings, drawDriverReport = P.drawDriverReport, drawFieldMap = P.drawFieldMap, drawGap = P.drawGap, drawGhost = P.drawGhost, drawHeadToHead = P.drawHeadToHead, drawPitCycle = P.drawPitCycle, drawStints = P.drawStints, noteTrail = P.noteTrail || noop, ourWindow = P.ourWindow || noop, subscribeMapFeed = P.subscribeMapFeed || noop;

	// ── Windows ─────────────────────────────────────────────────────────────

	var DRAW = { battle: drawBattle, 'gap-evolution': drawGap, 'head-to-head': drawHeadToHead, stints: drawStints, 'pit-cycle': drawPitCycle, 'cars-closing': drawClosing, 'pit-ghost': drawGhost, 'field-map': drawFieldMap, 'crossing-order': drawCrossings, 'driver-report': drawDriverReport };
	var TITLES = { battle: 'Battle', 'gap-evolution': 'Gap evolution', 'head-to-head': 'Head-to-head', stints: 'Stints', 'pit-cycle': 'Pit cycle', 'cars-closing': 'Cars closing', 'pit-ghost': 'Pit ghost', 'field-map': 'Field map', 'crossing-order': 'Crossing order', 'driver-report': 'Driver report' };
	Object.keys(partFailed).forEach(function (id) {
		DRAW[id] = function (view) { note(view, TITLES[id] + ' could not be drawn (' + partFailed[id] + '). Try reloading.'); };
	});
	// Windows that draw without live timing (from the sheet), given { why } in its place.
	var NO_FIELD = { 'driver-report': true };
	var open = {};
	var lastAt = {};
	// The windows that compare with the vs set: each has a vs select in its top bar.
	var VS_WINDOWS = ['battle', 'gap-evolution', 'stints', 'pit-cycle', 'crossing-order', 'field-map', 'cars-closing'];
	var timers = {};

	/**
	 * Draw a window. Its controls live in a bar above the view (c.top), built once and updated in
	 * place; only the view between them is rebuilt, and the scroll positions are put back.
	 */
	function redraw(id) {
		var host = W.byId(id + '-body');
		if (!host || !open[id]) { return; }
		lastAt[id] = Date.now();
		var p = K.parts(host);
		try {
			var c = context();
			c.top = p.top;
			K.begin(p.top);
			if (WV && VS_WINDOWS.indexOf(id) >= 0) { WV.bar(p.top, hub, id, K); }
			K.run(host, function () {
				if (c.why && !NO_FIELD[id]) { note(p.view, c.why); return; }
				var ended = FR.afterEnd(id, (hub.get('sheet') || {}).session);
				if (ended) { note(p.view, ended); return; }
				DRAW[id](p.view, c);
			});
		} catch (e) {
			if (window.console) { console.warn(new Date().toISOString() + ' ' + TITLES[id] + ' window: ' + e.message); }
			note(p.view, TITLES[id] + ' couldn’t be worked out from this timing (' + e.message + ').');
		}
		K.settle(p.top);
	}
	function soon() {
		Object.keys(open).forEach(function (id) {
			if (!open[id] || timers[id]) { return; }
			timers[id] = setTimeout(function () { timers[id] = null; redraw(id); }, Math.max(0, (lastAt[id] || 0) + 1000 - Date.now()));
		});
	}

	Object.keys(DRAW).forEach(function (id) {
		W.register({
			id: id, title: TITLES[id], modes: ['race'],
			render: function () { open[id] = true; redraw(id); },
			dispose: function () { open[id] = false; }
		});
	});
	subscribeMapFeed(open);
	/**
	 * The comparison set's cars as the alert strip needs them (screen-alerts.js vsAlerts): pit lane phase (track-map-core.js
	 * pitOf), laps, stops and the pace call (field-race.js paceCall, through battle). The set is the header's choice.
	 */
	window.RWVsWatch = function () {
		var c = context();
		var T = window.TrackMapCore;
		if (c.why || !c.set.length) { return []; }
		var b = FR.battle(c.session, c.car, c.set, { lapsLeft: c.lapsLeft, raceLaps: c.plan.finishLap || null, ourWindow: c.car === c.ours ? ourWindow() : null, rivals: c.rivals });
		return b.rows.filter(function (r) { return !r.us; }).map(function (r) {
			var car = c.session.byNumber(r.car);
			return { car: r.car, pit: car && T ? T.pitOf(car) : null, laps: car ? car.laps : null, stops: r.stops, pace: r.pace };
		});
	};

	hub.on('focus', soon);
	hub.on('vs', soon);
	hub.on('sheet', soon);
	hub.on('picks', function () { ['driver-report', 'stints'].forEach(function (id) { if (open[id]) { redraw(id); } }); });
	document.addEventListener('rw:field', function () { noteTrail(); soon(); });
	// Seconds to contact count down between crossings.
	setInterval(function () { if (open['cars-closing']) { redraw('cars-closing'); } }, 2000);
})();
