/*
 * sheet-bar.js: the sheet's top bar: the telemetry line, fuel commands, the feed lights and switches
 * (RW.feedLightTitle), the popovers and the ⋯ menu, marking the car retired, the pinned header, and the problem chips.
 * A part of the run sheet (strategy.js builds it with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.bar = function (P) {
	'use strict';
	var S = P.S;
	var RWTime = P.RWTime;
	var RW = P.RW;
	var boot = P.boot;
	var planId = P.planId;
	var CF = P.CF;
	var clientId = P.clientId;
	var sheetPost = P.sheetPost;
	var fmt = P.fmt;
	var cell = P.cell;
	var $ = P.$;
	var eachDocument = P.eachDocument;
	var state = P.state;
	var view = P.view;
	var hub = P.hub;
	var serverNow = P.serverNow;
	var adoptRevision = P.adoptRevision;
	var safely = P.safely;
	var render = P.render;
	var ago = P.ago;
	var flagTimeFmt = P.flagTimeFmt;
	var paintPinned = P.paintPinned;
	var pinVisibility = P.pinVisibility;
	var renderTires = P.renderTires;
	var retiredMark = P.retiredMark;

	// One line: is the car's telemetry arriving, its last lap, and whether laps fill the log.
	function renderTelemetry() {
		var box = $('telemetry-status');
		var t = state.telemetry;
		if (!box || !t || t.hidden) { return; }
		var text;
		var stale = false;
		if (!t.car) {
			text = 'Telemetry: choose the car for this run sheet to use it.';
		} else if (!t.linked) {
			text = 'Telemetry: set the Podium device on ' + t.car + ' to use it.';
		} else if (!t.last_seen_at) {
			text = 'Telemetry: nothing received from ' + t.car + ' yet.';
		} else {
			var s = ago(t.last_seen_at);
			stale = s !== null && s > 60;
			text = 'Telemetry: ' + t.car;
			if (t.last_lap) {
				text += ', last lap ' + t.last_lap.lap_no + (t.last_lap.lap_ms ? ' ' + fmt(Number(t.last_lap.lap_ms)) : '');
			}
			text += s === null ? '.' : ', data ' + (s < 90 ? s + ' s' : (s < 5400 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h')) + ' ago.';
		}
		if (t.fill) { text += ' Filling the lap log.'; }
		if (t.no_official_lap !== null && t.no_official_lap !== undefined) { text += ' No official lap for #' + t.no_official_lap + ' yet: filling from telemetry.'; }
		if (t.held) { text += ' Waiting for official lap 1: ' + t.held + (t.held === 1 ? ' lap' : ' laps') + ' held.'; }
		if (t.pre_start) { text += ' Lap ' + t.pre_start.lap + ' is a pre-start lap (before the start at ' + flagTimeFmt.format(new Date(t.pre_start.start_ms)) + '): a pace row.'; }
		if (t.fuel_untrusted) {
			text += ' Fuel count not trusted (an outage or a data bridge restart): Dash used waits for the next refuel.';
			stale = true;
		}
		// The bridge's own alarm (e.g. the car is moving but no lap counted) outranks samples arriving.
		if (t.alarm) { text += ' Bridge: ' + t.alarm + '.'; stale = true; }
		if (t.second_bridge) { text += ' A second data bridge is sending for this car: ignored for fuel.'; }
		if (t.logger_import) { text += ' Logger data holds an import (' + t.logger_import + '), so it shows instead of live channels.'; }
		box.textContent = text;
		box.className = stale ? 'stale' : '';
		renderFuelCommands(t);
		// The light: green while data arrives, amber when it's quiet or not trusted.
		var light = $('light-telemetry');
		if (light) {
			var lit = !t.car || !t.linked || !t.last_seen_at ? (t.fill ? 'wait' : 'idle') : (stale ? 'wait' : 'ok');
			light.setAttribute('data-state', lit);
			light.setAttribute('data-detail', text.replace(/^Telemetry: /, ''));
		}
	}

	// ── Refuelled now / Undo last refuel ────────────────────────────────────
	// A press stores a command for the podium-tap bridge, which applies it to the
	// car's fuel counters and says so in its next report (about 30 s at most).
	// The sheet shows the latest one: waiting, applied, or why it failed.

	var FUEL_COMMAND_NAMES = { refuel: 'Refuelled now', undo: 'Undo last refuel' };

	function renderFuelCommands(t) {
		var box = $('fuel-command-status');
		if (!box) { return; }
		var c = t && t.fuel_commands && t.fuel_commands[0];
		if (!c) { box.textContent = ''; box.className = ''; box.hidden = true; return; }
		var s = ago(c.created_at);
		// Only a command still waiting, one that failed, or one applied in the last two minutes is news.
		box.hidden = c.status === 'applied' && s !== null && s > 120;
		var when = s === null ? '' : ' ' + (s < 90 ? s + ' s' : Math.round(s / 60) + ' min') + ' ago';
		var what = FUEL_COMMAND_NAMES[c.kind] || c.kind;
		box.textContent = c.status === 'pending' ? what + when + ': waiting for the bridge to apply it.'
			: c.status === 'applied' ? what + when + ': ' + (c.message || 'applied') + '.'
			: what + when + ' failed: ' + (c.message || 'not applied') + '.';
		box.className = 'fuel-cmd-status ' + (c.status === 'applied' ? '' : (c.status === 'failed' ? 'fuel-cmd-failed' : 'stale'));
	}

	// Each press carries a client id, and a timed-out one holds its button until a poll answers (public/js/fuel-press.js).
	var fuelPress = window.RWFuelPress.create({
		// seen: the newest command this page shows. One pressed meanwhile by someone else is asked about first.
		post: function (url, body) {
			var shown = (state.telemetry && state.telemetry.fuel_commands) || [];
			body.seen = shown.length && shown[0].id ? shown[0].id : null;
			var send = function (b) {
				return RW.postJSON(url, b).catch(function (err) {
					var c = err && err.status === 409 && err.data && err.data.conflicts && err.data.conflicts[0];
					if (!c) { throw err; }
					// Both answers end this press; "Use mine" sends it again as a new one, on purpose.
					RWConflictUI.show(null, c, { onMine: function () { send(CF.resolve(c, 'mine', b)).then(function (res) { if (res.telemetry) { state.telemetry = res.telemetry; } render(); }); } });
					var e = new Error('conflict');
					e.status = 409;
					e.data = { error: CF.text(c).who + '. Not sent again: answer the question on the screen.' };
					throw e;
				});
			};
			return send(body);
		},
		uuid: RW.uuid,
		setBusy: function (kind, busy) {
			Array.prototype.forEach.call(document.querySelectorAll('.fuel-cmd[data-kind="' + kind + '"]'), function (b) { b.disabled = busy; });
		},
		say: function (text) { window.alert(text); },
		onReply: function (res) {
			if (res.telemetry) { state.telemetry = res.telemetry; }
			render();
		}
	});
	window.RWFuelCmd.bind(document, {
		confirm: function (text) { return window.confirm(text); },
		press: function (kind, url) { fuelPress.press(kind, url); }
	});

	// ── Feed lights (telemetry, live timing) ────────────────────────────────
	// Each light is the sheet's switch for one source of lap times: filled dot
	// = on, hollow = off; the colour (data-state) is the connection. Pressing
	// it asks the server to switch; the reply carries the plan, so this screen
	// redraws at once and the others see it on their next poll.

	function paintLights() {
		var t = state.telemetry || {};
		[['light-telemetry', !!t.fill], ['light-timing', !!Number(state.plan && state.plan.timing_fill)]].forEach(function (pair) {
			var light = $(pair[0]);
			if (!light || light.getAttribute('data-busy') || light.getAttribute('data-unset')) { return; }
			light.setAttribute('data-on', pair[1] ? '1' : '0');
			// Telemetry shows how long ago its last data came; the other feed says on or off.
			var age = pair[0] === 'light-telemetry' && pair[1] && t.last_seen_at ? S.shortAge(ago(t.last_seen_at)) : '';
			var word = light.querySelector('.feed-word');
			if (word) { word.textContent = age || (pair[1] ? 'on' : 'off'); }
			var pop = $('pop-' + pair[0]);
			if (pop) {
				var onoff = pop.querySelector('.feed-onoff');
				if (onoff) { onoff.textContent = pair[1] ? 'ON' : 'OFF'; }
				var sw = pop.querySelector('.feed-switch');
				if (sw) { sw.textContent = pair[1] ? 'Turn off' : 'Turn on'; }
				pop.setAttribute('data-on', pair[1] ? '1' : '0');
			}
			feedLightTitle(light);
		});
	}

	/** Hover text: the source, on or off, its connection, and what a click does. */
	function feedLightTitle(light) {
		var on = light.getAttribute('data-on') === '1';
		var detail = light.getAttribute('data-detail') || '';
		light.title = light.getAttribute('data-label') + ' ' + (on ? 'on' : 'off') + (detail ? ': ' + detail : '') + '\nClick for detail' + (boot.canEdit ? ' and the switch' : '') + '.';
	}
	window.RW = window.RW || {};
	RW.feedLightTitle = feedLightTitle;
	// Official laps go to the server from the tab the server elected (field-timing.js asks).
	RW.timingWriter = function () { return !!(state.writer && state.writer.me); };
	RW.sheetClientId = clientId;

	/** Tell the other scripts on the page (field-timing.js) the sheet's settings changed. */
	function announcePlan() {
		if (state.plan) { document.dispatchEvent(new CustomEvent('rw:plan', { detail: state.plan })); }
	}

	function toggleFeed(sw) {
		var light = $(sw.getAttribute('data-light'));
		if (!light || light.getAttribute('data-busy')) { return; }
		var turnOn = light.getAttribute('data-on') !== '1';
		light.setAttribute('data-busy', '1');
		// Someone else switched it first: the server answers that it already is, and leaves a running fill alone.
		RW.postJSON(sw.getAttribute('data-url'), { fill: turnOn ? 1 : 0 })
			.then(function (res) {
				light.removeAttribute('data-busy');
				if (res.telemetry) { state.telemetry = res.telemetry; }
				if (res.plan) { state.plan = res.plan; }
				adoptRevision(res.revision);
				var ts = $('timing-status');
				if (ts && light.id === 'light-timing') { ts.textContent = res.message; ts.className = ''; }
				announcePlan();
				render();
			})
			.catch(function (err) {
				light.removeAttribute('data-busy');
				window.alert((err && err.data && err.data.error) || 'Couldn\u2019t switch ' + light.getAttribute('data-label').toLowerCase() + '. Check the connection.');
			});
	}
	Array.prototype.forEach.call(document.querySelectorAll('.feed-switch[data-url]'), function (sw) {
		sw.addEventListener('click', function () { toggleFeed(sw); });
	});

	// ── Popovers, the ⋯ menu and the problem chips ─────────────────────────
	// One popover open at a time. A feed dot or a problem chip opens its
	// source's popover under itself; a click anywhere else, or Escape, closes it.
	function closePops() {
		Array.prototype.forEach.call(document.querySelectorAll('.feed-pop'), function (p) { p.hidden = true; });
		Array.prototype.forEach.call(document.querySelectorAll('.feed-light, #menubtn'), function (b) { b.setAttribute('aria-expanded', 'false'); });
		var menu = $('menu');
		if (menu) { menu.classList.remove('open'); }
	}
	function openPop(id, anchor) {
		var pop = $(id);
		var wasOpen = pop && !pop.hidden;
		closePops();
		if (!pop || wasOpen) { return; }
		pop.hidden = false;
		var hdr = $('hdr').getBoundingClientRect();
		var a = anchor.getBoundingClientRect();
		pop.style.left = Math.max(0, Math.min(a.left - hdr.left, hdr.width - pop.offsetWidth)) + 'px';
		pop.style.top = (a.bottom - hdr.top + 6) + 'px';
		if (anchor.hasAttribute('aria-expanded')) { anchor.setAttribute('aria-expanded', 'true'); }
	}
	Array.prototype.forEach.call(document.querySelectorAll('.feed-light'), function (light) {
		light.addEventListener('click', function (e) { e.stopPropagation(); openPop(light.getAttribute('data-pop'), light); });
	});
	if ($('menubtn')) {
		$('menubtn').addEventListener('click', function (e) {
			e.stopPropagation();
			var menu = $('menu');
			var wasOpen = menu.classList.contains('open');
			closePops();
			menu.classList.toggle('open', !wasOpen);
			$('menubtn').setAttribute('aria-expanded', wasOpen ? 'false' : 'true');
		});
	}
	eachDocument(function (doc) {
		doc.addEventListener('click', function (e) {
			if (!e.target.closest('.feed-pop, .menu-pop')) { closePops(); }
		});
		doc.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closePops(); } });
	});
	// Starting tires: opens the tires panel under the header.
	if ($('menu-tires')) {
		$('menu-tires').addEventListener('click', function () {
			var panelBox = $('tires-panel');
			panelBox.hidden = !panelBox.hidden;
			state.tiresOpen = !panelBox.hidden;
			if (view.lastSummary) { renderTires(view.lastSummary); }
			closePops();
			if (!panelBox.hidden) { panelBox.scrollIntoView({ block: 'nearest' }); }
		});
	}

	// Mark car retired / Car back in the race: the plan's retired_lap and retired_at, for every sheet.
	function paintRetireItem() {
		var item = $('menu-retire');
		if (item) { item.textContent = retiredMark() ? 'Car back in the race' : 'Mark car retired\u2026'; }
	}
	if ($('menu-retire')) {
		$('menu-retire').addEventListener('click', function () {
			closePops();
			var body;
			if (retiredMark()) {
				if (!window.confirm('Put the car back in the race? The clock, the stop call and the forecast come back.')) { return; }
				body = { lap: null };
			} else {
				var real = view.sheetRows.filter(function (r) { return !r.predicted; });
				var lastLap = real.length ? real[real.length - 1].raceLap : 0;
				var typed = window.prompt('Retired on lap (default: the last lap):', String(lastLap));
				if (typed === null) { return; }
				var lap = typed.trim() === '' ? lastLap : Number(typed.trim());
				if (!Number.isInteger(lap) || lap < 0 || lap > 5000) { window.alert('A lap number, please.'); return; }
				body = { lap: lap };
			}
			body.base = { retired_lap: state.plan.retired_lap === null || state.plan.retired_lap === undefined ? null : Number(state.plan.retired_lap) };
			RWConflictUI.save(sheetPost, 'boxes', '/strategy/' + planId + '/retired', body, {
				format: function (path, v) { return v === null || v === undefined ? 'In the race' : 'Retired on lap ' + v; },
				theirs: function (c) { if (c.current) { state.plan = c.current; render(); } },
				done: function (res) {
					state.plan = res.plan;
					adoptRevision(res.revision);
					render();
				},
				fail: function () { window.alert('Could not save. Check the connection.'); }
			});
		});
	}

	// ── Pin the header ─────────────────────────────────────────────────────
	// ON keeps the whole header (strip, chips, panels, timeline) at the top of
	// the window while the laps scroll under it. The choice is kept per browser;
	// a phone has no room for it, so it is off there whatever was chosen.
	var PIN_KEY = 'rw-header-pinned';
	var phoneQuery = window.matchMedia ? window.matchMedia('(max-width: 760px)') : { matches: false };
	function pinWanted() { try { return localStorage.getItem(PIN_KEY) === '1'; } catch (e) { return false; } }
	function applyPin() {
		var on = pinWanted() && !phoneQuery.matches;
		document.body.classList.toggle('hdr-pinned', on);
		if ($('pinbtn')) { $('pinbtn').setAttribute('aria-pressed', on ? 'true' : 'false'); }
		var item = $('menu-pin');
		if (item) {
			item.textContent = phoneQuery.matches ? item.getAttribute('data-phone-note') : (on ? 'Unpin header' : 'Pin header');
			item.disabled = phoneQuery.matches;
		}
		var hdr = $('hdr');
		document.documentElement.style.setProperty('--hdr-h', on && hdr ? hdr.offsetHeight + 'px' : '0px');
		// A flag banner sticks at the top; the pinned header and the lap box sit below it, pinned or not.
		var ban = $('flag-banner');
		document.documentElement.style.setProperty('--ban-h', ban && !ban.hidden ? ban.offsetHeight + 'px' : '0px');
		// The lap entry line stays on screen under the lap box, pinned or not: the box gives up its height.
		var entry = $('lap-entry');
		document.documentElement.style.setProperty('--entry-h', entry && !entry.hidden ? entry.offsetHeight + 'px' : '0px');
		pinVisibility();
	}
	function togglePin() {
		try { localStorage.setItem(PIN_KEY, pinWanted() ? '0' : '1'); } catch (e) { /* private mode: lasts until reload */ }
		applyPin();
		closePops();
	}
	if ($('pinbtn')) { $('pinbtn').addEventListener('click', togglePin); }
	if ($('menu-pin')) { $('menu-pin').addEventListener('click', togglePin); }
	if (phoneQuery.addEventListener) { phoneQuery.addEventListener('change', applyPin); }
	if (window.ResizeObserver && $('hdr')) {
		var pinWatch = new ResizeObserver(applyPin);
		pinWatch.observe($('hdr'));
		if ($('flag-banner')) { pinWatch.observe($('flag-banner')); }
		if ($('lap-entry')) { pinWatch.observe($('lap-entry')); }
	}
	applyPin();

	// A live session is expected while this sheet's race is on (from half an hour before the green flag to half an hour after the flag).
	function sessionExpected() {
		var start = state.plan.race_start_at ? RWTime.utcMs(state.plan.race_start_at) : null;
		if (!start) { return false; }
		var now = serverNow();
		return now >= start - 1800000 && now <= start + Number(state.plan.race_length_ms || 0) + 1800000;
	}

	// A chip per problem (src/strategy-engine.js problemChips), under the strip.
	var chipSig = '';
	function renderProblems() {
		var row = $('problems');
		if (!row) { return; }
		var t = state.telemetry || {};
		var tel = $('light-telemetry');
		var tim = $('light-timing');
		var chips = S.problemChips({
			telemetry: {
				set: !!tel && !tel.hasAttribute('data-unset') && !t.hidden,
				on: !!t.fill,
				seenAgoS: t.last_seen_at ? ago(t.last_seen_at) : null,
				fuelUntrusted: !!t.fuel_untrusted,
				alarm: t.alarm || null,
				secondBridge: !!t.second_bridge,
				held: Number(t.held) || 0
			},
			timing: {
				set: !!tim && !tim.hasAttribute('data-unset'),
				on: !!tim && tim.getAttribute('data-on') === '1',
				state: tim ? tim.getAttribute('data-state') : 'idle',
				kind: tim ? tim.getAttribute('data-kind') : '',
				ageS: tim && tim.getAttribute('data-age') !== '' ? Number(tim.getAttribute('data-age')) : null,
				rejected: !!tim && tim.hasAttribute('data-reject'),
				note: tim ? (tim.getAttribute('data-note') || '') : '',
				expected: sessionExpected()
			}
		});
		state.chips = chips;
		var cmd = $('fuel-command-status');
		if (cmd && cmd.parentNode !== row) { row.appendChild(cmd); }
		var sig = chips.map(function (c) { return c.id + c.level + c.label; }).join('|');
		if (sig !== chipSig) {
			chipSig = sig;
			hub.publish('chips', chips);
			Array.prototype.forEach.call(row.querySelectorAll('.pchip'), function (n) { row.removeChild(n); });
			chips.forEach(function (c) {
				var wrap = document.createElement('span');
				wrap.className = 'pchip';
				var b = cell('button', '⚠ ' + c.label, c.level);
				b.type = 'button';
				b.addEventListener('click', function (e) { e.stopPropagation(); openPop(c.source === 'timing' ? 'pop-light-timing' : 'pop-light-telemetry', b); });
				wrap.appendChild(b);
				row.insertBefore(wrap, cmd || null);
			});
		}
		row.hidden = !chips.length && !(cmd && !cmd.hidden);
	}
	// Live timing's own script recolours its light; follow it.
	if ($('light-timing') && window.MutationObserver) {
		new MutationObserver(function () { safely('problems', renderProblems); paintPinned(); })
			.observe($('light-timing'), { attributes: true, attributeFilter: ['data-state', 'data-kind', 'data-age', 'data-reject', 'data-note'] });
	}

	return {
		renderTelemetry: renderTelemetry,
		fuelPress: fuelPress,
		paintLights: paintLights,
		announcePlan: announcePlan,
		paintRetireItem: paintRetireItem,
		renderProblems: renderProblems
	};
};
