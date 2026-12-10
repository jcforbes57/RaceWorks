/*
 * The field, live, on the run sheet: Red Mist first, Race Monitor as the
 * backup. timing-source.js decides which (step(), every 2 s and on every
 * change); this file runs the two feeds and shows the one in use.
 *
 * Red Mist (public/js/redmist.js, docs/redmist.md): when the event has a Red
 * Mist event, its live/recent list says whether it's live (every 60 s);
 * while it is, the feed takes Red Mist's snapshot and hub patches, the way
 * its own web page does (no key).
 *
 * Race Monitor: connects the way Race Monitor's own live page does (no
 * key): ask which session of the race is live (Info/WebRaceList, every
 * 30 s), open its WebSocket, send $JOIN, and keep it open, reading the
 * RMonitor lines as cars cross the line (public/js/rmonitor.js). Its socket
 * opens only while it is the source (or just before it takes over). A race
 * can limit its live timing to named sites; then this says so and doesn't
 * connect.
 *
 * NOTE: Race Monitor's API usage policy requires authorization for third
 * parties. The team is requesting API access.
 *
 * Each screen connects only while its run sheet is open and live timing is
 * on for the sheet, like one more spectator.
 *
 * On / off: the Live timing light on the run sheet (boot.on, then the
 * "rw:plan" event strategy.js sends when the sheet's settings change, on any
 * screen). Off: no screen of this sheet talks to Red Mist or Race Monitor at
 * all, and the lap log doesn't fill from them. The light's colour is the
 * connection: green while updates arrive, amber while waiting or quiet, red
 * when neither can be reached or Race Monitor won't let us in. Its detail
 * names the source in use, and why when it's the backup.
 *
 * Shows: where our car is in its class and overall, the cars just ahead and
 * behind with the gap and which way it's moving, where a stop now would put
 * us (pit loss: the sheet's stop cost, RWStrategy.normalisePlan),
 * and the class order.
 *
 * Official laps: each lap our car completes (lap, lap time, race time at the
 * line, and when it crossed) is sent to the server (boot.post) by one tab
 * only: the one the server elected while no bridge follows the race
 * (src/TimingWriter.php; RW.timingWriter asks), from whichever source is in
 * use. The server keeps it for the car, pairs it with the telemetry lap for
 * the same crossing, and fills the lap log (src/Timing.php); a lap both
 * sources send is kept once. RW.timingFeedLive tells the sheet's poll this
 * tab has a live feed, so it may be elected.
 */
(function () {
	'use strict';
	var box = document.getElementById('field-timing');
	var bootEl = document.getElementById('field-timing-boot');
	if (!box || !bootEl) { return; }
	if (!window.RW.needs('field-timing.js', ['RMonitor', 'RedMist', 'TimingSource', 'RWFlags'])) { return; }
	var boot = JSON.parse(bootEl.textContent);
	var R = window.RMonitor;
	var RM = window.RedMist;
	var API = 'https://api.race-monitor.com';
	var status = document.getElementById('ft-status');
	var usBox = document.getElementById('ft-us');
	var table = document.getElementById('ft-table');
	var rows = document.getElementById('ft-rows');
	var light = document.getElementById('light-timing');
	var flagChip = document.getElementById('rm-flag');

	var STALE_S = 30;         // no line for this long: say so (a live session sends its clock every second)
	var RETRY_MS = 5000;      // reconnect after a dropped socket

	var on = !!boot.on;
	// What a stop costs, for "Pit now": the run sheet's own figure (RWStrategy.normalisePlan's stopCostMs), from the
	// sheet's boot and then each "rw:plan". A page without a sheet (the map) shows no ghost.
	function stopCostOf(plan) { return plan && window.RWStrategy ? window.RWStrategy.normalisePlan(plan).stopCostMs : 0; }
	var sheetBoot = document.getElementById('strategy-boot');
	var pitLossMs = stopCostOf(sheetBoot && sheetBoot.textContent ? JSON.parse(sheetBoot.textContent).plan : null);
	var rmonSession = new R.Session();   // Race Monitor's
	var session = rmonSession;           // the one in use (Red Mist's feed.session or Race Monitor's)
	var ws = null;
	var live = null;          // the live race from WebRaceList
	var rmonLive = null;      // Race Monitor has a session receiving data (null: not asked yet)
	var rmonLast = 0;         // when Race Monitor's last line came
	var lastData = 0;         // when the source in use last changed

	// Red Mist: its event, whether its list says live (null: not asked yet), and the feed while it runs.
	var redmistLive = null;
	var feed = null;
	var choice = null;        // TimingSource.step()'s last decision
	var sent = {};            // session key → { lap number: true } the server has
	var sending = false;
	var lastSend = 0;
	var renderQueued = false;
	var timingStatus = document.getElementById('timing-status');
	window.RW = window.RW || {};
	window.RW.timingFeedLive = function () { return !!(on && boot.post && boot.car && lastData && Date.now() - lastData <= STALE_S * 1000); };

	var el = window.RWDom.el;
	var lapTime = function (ms) { return window.RWTime.lap(ms, 3); };
	function secs(ms) { return ms === null || ms === undefined ? '' : (Math.abs(ms) / 1000).toFixed(1) + ' s'; }
	function carLabel(c) { return '#' + c.number + (c.name ? ' ' + c.name : ''); }

	/**
	 * The status line under "Field", and the light's colour with it:
	 * ok (green), wait (amber), bad (red), idle (grey: off or nothing to read).
	 */
	function setStatus(text, cls, lightState, kind, ageS) {
		status.textContent = text;
		status.className = 'ft-status small ' + (cls || 'muted');
		if (light) {
			light.setAttribute('data-state', lightState || 'wait');
			light.setAttribute('data-detail', text);
			// What kind of wait (strategy.js words the problem chip from it): 'nosession' or 'stale'.
			light.setAttribute('data-kind', kind || '');
			light.setAttribute('data-age', ageS === undefined || ageS === null ? '' : String(ageS));
			if (window.RW && RW.feedLightTitle) { RW.feedLightTitle(light); }
		}
	}

	/** The source in use, in words: "Red Mist", "Race Monitor", or Race Monitor as the backup and why. */
	function sourceName() { return choice && choice.source === 'redmist' ? 'Red Mist' : 'Race Monitor'; }
	function usingRedMist() { return !!choice && choice.source === 'redmist'; }
	function withSource(text) { return choice && choice.reason ? choice.reason + ': ' + text : text; }

	// ── Choosing the source (timing-source.js) ──────────────────────────────

	/** Decide again, and open or close each feed to match. */
	/**
	 * A Red Mist access token from our server (boot.redmistToken), kept until
	 * 30 s before it expires; null reads Red Mist anonymously (no
	 * credentials configured, or the server couldn't get one).
	 */
	var tokenKept = null;
	function redmistToken() {
		if (!boot.redmistToken) { return Promise.resolve(null); }
		if (tokenKept && tokenKept.until > Date.now()) { return Promise.resolve(tokenKept.token); }
		return fetch(boot.redmistToken, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
			.then(function (r) { return r.ok ? r.json() : null; })
			.then(function (j) {
				var until = j && j.token ? Date.parse(j.expires_utc) - 30000 : NaN;
				tokenKept = j && j.token && isFinite(until) ? { token: j.token, until: until } : null;
				return tokenKept ? tokenKept.token : null;
			}, function () { return null; });
	}

	/**
	 * Whether Red Mist's session lists one of our cars: true or false once it
	 * has cars, null while it has none or we have no race number to look for.
	 * A session full of other cars means the event's Red Mist id is wrong.
	 */
	function ourCarIn(f) {
		var mine = (boot.ours || []).concat(boot.car ? [boot.car] : []);
		if (!f || !mine.length || !Object.keys(f.session.cars).length) { return null; }
		return mine.some(function (n) { return !!f.session.byNumber(n); });
	}

	function decide() {
		if (!on) { return; }
		var now = Date.now();
		var before = choice ? choice.source : null;
		choice = window.TimingSource.step(choice, {
			redmist: { configured: !!boot.redmist, live: redmistLive, state: feed ? feed.status.state : 'stopped', lastData: feed ? feed.lastData : 0, ourCar: ourCarIn(feed) },
			racemonitor: { configured: !!boot.race, live: rmonLive }
		}, now);
		if (light) { light.setAttribute('data-source', choice.source || ''); }
		// Red Mist: runs while its event is live; on the backup, as a slow probe.
		if (choice.wantRedMist && !feed) {
			feed = new RM.Feed({ eventId: boot.redmist, token: redmistToken, onChange: onRedMist, onStatus: function () { if (on) { decide(); } } });
			feed.start();
		} else if (!choice.wantRedMist && feed) {
			// Cleared first: stopping reports its status, which decides again.
			var stopping = feed;
			feed = null;
			stopping.stop();
		}
		if (feed) { feed.setProbe(choice.probe); }
		// Race Monitor: its socket only while it is the source or about to be.
		if (choice.wantRaceMonitor && live && !ws) { connect(); } else if (!choice.wantRaceMonitor && ws) { disconnect(); }
		var next = usingRedMist() && feed ? feed.session : rmonSession;
		if (choice.source !== before || next !== session) {
			session = next;
			lastData = usingRedMist() ? (feed ? feed.lastData : 0) : rmonLast;
			if (lastData) { queueRender(); sendLaps(); } else { waiting(); }
			if (!lastData) { announceTiming(false); }
		} else if (!lastData) {
			waiting();
		}
	}

	/** Nothing to show yet from the source in use: say why. */
	function waiting() {
		if (!on) { return; }
		if (!choice || choice.source === null) {
			setStatus('No live timing set up for this event.', 'muted', 'idle');
		} else if (usingRedMist()) {
			var st = feed ? feed.status : { state: 'stopped', text: '' };
			if (redmistLive === false || st.state === 'nosession') {
				setStatus('No live session on Red Mist right now (checking every 60 s).', 'muted', 'wait', 'nosession');
			} else {
				setStatus(st.text || 'Looking for a live session on Red Mist…', st.state === 'retrying' ? 'warn-text' : 'muted', 'wait');
			}
		} else if (rmonStatus) {
			setStatus(withSource(rmonStatus.text), rmonStatus.cls, rmonStatus.light, rmonStatus.kind);
		} else {
			setStatus(withSource('Looking for a live session…'), 'muted', 'wait', 'nosession');
		}
	}

	/** Red Mist's session changed. */
	function onRedMist() {
		if (!on || !feed) { return; }
		if (usingRedMist()) {
			session = feed.session;
			lastData = feed.lastData;
			queueRender();
			sendLaps();
		} else {
			decide();
		}
	}

	/** Is the event's Red Mist event live? Red Mist's live/recent list, every 60 s. */
	function checkRedMist() {
		if (!on || !boot.redmist) { return; }
		RM.loadEvents(window.fetch.bind(window)).then(function (list) {
			var ev = RM.findEvent(list, boot.redmist);
			// Not in the list at all (it lists the newest 25): not live.
			redmistLive = ev ? ev.live : false;
			decide();
		}).catch(function () { decide(); });
	}

	// ── Race Monitor ────────────────────────────────────────────────────────

	var rmonStatus = null;    // Race Monitor's own state, for when it is the source: { text, cls, light, kind }
	function rmonSay(text, cls, lightState, kind) {
		rmonStatus = { text: text, cls: cls, light: lightState, kind: kind };
		if (!usingRedMist() && !lastData) { setStatus(withSource(text), cls, lightState, kind); }
	}

	function checkLive() {
		if (!on || !boot.race) { return; }
		fetch(API + '/Info/WebRaceList?accountID=&seriesID=&raceID=' + encodeURIComponent(boot.race) + '&t=' + Date.now())
			.then(function (r) { if (!r.ok) { throw new Error(r.status); } return r.json(); })
			.then(function (d) {
				if (!on) { return; }   // switched off while asking
				if (d.Restrictions) {
					var allowed = d.Restrictions.split(';').some(function (h) { return h && boot.host && h.toLowerCase() === boot.host.toLowerCase(); });
					if (!allowed) {
						disconnect();
						rmonLive = false;
						rmonSay('This race limits its live timing to approved sites, so RaceWorks can’t show it.', 'warn-text', 'bad');
						decide();
						return;
					}
				}
				var race = (d.CurrentRaces || []).filter(function (x) { return x.ReceivingData; })[0] || null;
				if (!race) {
					disconnect();
					live = null;
					rmonLive = false;
					rmonLast = 0;
					if (!usingRedMist()) { lastData = 0; announceTiming(false); }
					rmonSay('No live session on Race Monitor right now (checking every 30 s).', 'muted', 'wait', 'nosession');
					decide();
					return;
				}
				rmonLive = true;
				var target = { instance: race.Instance, host: d.LiveTimingHost || 'cluster1.race-monitor.com', token: d.LiveTimingToken, id: race.ID };
				if (!live || live.instance !== target.instance) {
					// A new session (or first): start afresh. The socket's handlers know their session by this object.
					rmonSession = new R.Session();
					rmonLast = 0;
					if (ws) { disconnect(); }
					live = target;
				}
				decide();
			})
			.catch(function () {
				if (!on) { return; }
				rmonLive = null;
				rmonSay('Can’t reach Race Monitor (checking again in 30 s).', 'warn-text', 'bad');
				decide();
			});
	}

	/** One socket, kept open while Race Monitor is the source (or about to be) and its session is live. */
	function connect() {
		disconnect();
		var target = live;
		if (!rmonLast) { rmonSay('Connecting to Race Monitor…', 'muted', 'wait'); }
		var sock;
		try {
			sock = ws = new WebSocket('wss://' + target.host + '/instance/' + target.instance + '/' + target.token);
		} catch (e) {
			ws = null;
			rmonSay('Couldn’t open Race Monitor’s live feed.', 'warn-text', 'bad');
			return;
		}
		// Each handler uses its own socket: a reconnect may have replaced ws by then.
		sock.onopen = function () { sock.send('$JOIN,' + target.instance + ',' + target.token); };
		sock.onmessage = function (e) {
			if (ws === sock && live === target && rmonSession.feed(e.data)) {
				rmonLast = Date.now();
				if (!usingRedMist()) { session = rmonSession; lastData = rmonLast; queueRender(); sendLaps(); }
			}
		};
		sock.onclose = function () {
			if (ws !== sock) { return; }   // replaced, or closed on purpose
			ws = null;
			if (!on) { return; }
			rmonSay('Race Monitor connection dropped: reconnecting…', 'warn-text', 'wait');
			// Still wanted? Reconnect shortly; the 30 s check decides otherwise.
			setTimeout(function () { if (on && live === target && !ws && choice && choice.wantRaceMonitor) { connect(); } }, RETRY_MS);
		};
		sock.onerror = function () { /* onclose follows */ };
	}

	function disconnect() {
		if (ws) { var w = ws; ws = null; try { w.close(); } catch (e) { /* already closed */ } }
	}

	/** Live timing switched on or off for this sheet (here or on another screen). */
	function setOn(value) {
		if (value === on) { return; }
		on = value;
		if (on) {
			setStatus('Looking for a live session…', 'muted', 'wait', 'nosession');
			start();
			return;
		}
		disconnect();
		if (feed) { feed.stop(); feed = null; }
		live = null;
		rmonLive = null;
		redmistLive = null;
		choice = null;
		lastData = 0;
		rmonLast = 0;
		rmonSession = session = new R.Session();
		usBox.textContent = '';
		table.hidden = true;
		announceTiming(false);
		setStatus('Live timing is off for this run sheet: no screen reads Red Mist or Race Monitor until it’s turned back on.', 'muted', 'idle');
	}

	function start() {
		decide();
		checkRedMist();
		checkLive();
	}
	document.addEventListener('rw:plan', function (e) {
		if (e.detail) { setOn(!!Number(e.detail.timing_fill)); pitLossMs = stopCostOf(e.detail); }
	});

	// ── The official flag and clock, for the top of the sheet ──────────────
	// The flag goes in a chip beside the Live timing light; the flag and time
	// to go go to strategy.js too (event "rw:timing"), which shows the time to
	// go in the read-out beside the sheet's own time left. Sent with each
	// redraw, so about twice a second while lines arrive; {live: false} when
	// there's nothing current to show.
	function announceTiming(live, stale) {
		var chip = live ? window.RWFlags.chip(session.flag, boot.car) : null;
		var flag = chip ? chip.flag : '';
		if (flagChip) {
			flagChip.hidden = !chip;
			flagChip.textContent = chip ? chip.text + (stale ? ' (no update)' : '') : '';
			flagChip.className = 'rm-flag rm-flag-' + (chip ? chip.cls : 'none') + (stale ? ' stale' : '');
			flagChip.title = chip ? sourceName() + ': ' + flag + ' flag' + (session.name ? ' · ' + session.name : '') : '';
		}
		document.dispatchEvent(new CustomEvent('rw:timing', { detail: live ? {
			live: true, stale: !!stale, flag: flag, timeToGo: session.timeToGo || '', session: session.name || '', sourceName: sourceName()
		} : { live: false } }));
		// The live session for the rest of the sheet (gaps box, strategy, rivals, track map); null while there's none.
		document.dispatchEvent(new CustomEvent('rw:field', { detail: { session: live ? session : null, car: boot.car || null } }));
	}

	/**
	 * The live session for other parts of the sheet: one socket serves them all.
	 * read() returns the current session each call (a new race instance replaces it); callers read it, never feed it.
	 */
	window.RWField = {
		session: function () { return session; },
		read: function () {
			return {
				session: session, car: boot.car || null, ours: boot.ours || [],
				live: on && lastData > 0, stale: lastData > 0 && Date.now() - lastData > STALE_S * 1000,
				// 'redmist' or 'racemonitor' (null: none yet), and the words the light shows for it.
				source: choice ? choice.source : null, reason: choice ? choice.reason : '', sourceName: choice && choice.source ? sourceName() : ''
			};
		}
	};

	function queueRender() {
		if (renderQueued) { return; }
		renderQueued = true;
		setTimeout(function () { renderQueued = false; render(); }, 500);
	}

	// ── Official laps to the server ─────────────────────────────────────────

	/** The key the server keeps our laps under: per source and session ('redmist:event:session', 'rm:race:session'). */
	function sessionKey() {
		if (usingRedMist()) { return session.sessionId ? 'redmist:' + boot.redmist + ':' + session.sessionId : null; }
		return live ? 'rm:' + live.id + ':' + (session.sessionId || '') : null;
	}

	/** The best lap in our car's class this session, and who set it. */
	function classBest() {
		var us = boot.car ? session.byNumber(boot.car) : null;
		if (!us) { return null; }
		var best = null;
		session.order(us.classId).forEach(function (c) { if (c.bestMs && (!best || c.bestMs < best.bestMs)) { best = c; } });
		// vetted: laps no car could run are already set aside (RMonitor screenLaps), so the server may let this
		// replace a stored best that was one of them.
		return best ? { 'class': session.classes[us.classId] || '', ms: best.bestMs, car: String(best.number), name: best.name, vetted: true } : null;
	}

	var sentBest = {};        // session key → the class best last sent (as text)

	function sendLaps() {
		// Only the elected tab posts; the laps wait here until this tab is elected (or the bridge has them).
		if (!boot.post || !boot.car || sending || !window.RW || !RW.timingWriter || !RW.timingWriter()) { return; }
		var key = sessionKey();
		if (!key) { return; }
		var have = sent[key] || (sent[key] = {});
		var laps = session.crossings(boot.car).filter(function (x) { return x.crossedMs !== null && !have[x.lap]; });
		var best = classBest();
		var bestText = best ? JSON.stringify(best) : '';
		if (!laps.length && bestText === (sentBest[key] || '')) { return; }
		// At most every 2 s: laps that come together go together.
		var wait = lastSend + 2000 - Date.now();
		if (wait > 0) { setTimeout(sendLaps, wait); return; }
		sending = true;
		lastSend = Date.now();
		RW.postJSON(boot.post, {
			session: { key: key, name: session.name },
			car: boot.car,
			sent_ms: Date.now(),
			client: RW.sheetClientId || null,
			class_best: best,
			laps: laps.map(function (x) { return { lap: x.lap, lap_ms: x.lapMs, total_ms: x.totalMs, crossed_ms: x.crossedMs }; })
		}).then(function (res) {
			laps.forEach(function (x) { have[x.lap] = true; });
			sentBest[key] = bestText;
			if (light) { light.setAttribute('data-note', res && res.note ? String(res.note) : ''); }
			if (timingStatus && res && res.note) { timingStatus.textContent = 'Official timing: ' + res.note; timingStatus.className = 'stale'; }
		}).catch(function (err) {
			// A car-number mismatch won't fix itself: stop sending.
			if (err && err.status === 422) {
				boot.post = null;
				if (light) { light.setAttribute('data-reject', '1'); }
			}
			if (timingStatus && err && err.data && err.data.error) { timingStatus.textContent = 'Official timing: ' + err.data.error; timingStatus.className = 'stale'; }
		}).then(function () {
			sending = false;
		});
	}

	// ── Drawing ─────────────────────────────────────────────────────────────

	function render() {
		var quali = session.sortMode === 'qualifying';
		var age = lastData ? Math.round((Date.now() - lastData) / 1000) : null;
		announceTiming(true, age !== null && age > STALE_S);
		setStatus([choice && choice.reason ? choice.reason : sourceName(), session.name, session.flag ? session.flag + ' flag' : '', session.timeToGo ? session.timeToGo + ' to go' : '',
			quali ? 'ordered by best lap' : '', age !== null && age > STALE_S ? 'no update for ' + age + ' s' : 'updated ' + (age || 0) + ' s ago'].filter(Boolean).join(' · '),
			age !== null && age > STALE_S ? 'warn-text' : 'ft-live', age !== null && age > STALE_S ? 'wait' : 'ok',
			age !== null && age > STALE_S ? 'stale' : '', age);
		var us = boot.car ? session.byNumber(boot.car) : null;
		usBox.textContent = '';
		if (boot.car && !us) {
			usBox.appendChild(el('p', 'muted', 'Car #' + boot.car + ' isn’t in this session (yet).'));
		}
		if (us) { drawUs(us, quali); }
		drawTable(us, quali);
	}

	function drawUs(us, quali) {
		var className = session.classes[us.classId] || '';
		var overall = quali ? us.bestPosition : us.position;
		var a = R.around(session, us.number);
		var head = el('div', 'ft-pos');
		head.appendChild(el('strong', 'ft-big', 'P' + a.classPosition));
		head.appendChild(el('span', '', (className ? ' in ' + className : ' in class') + ' of ' + a.classSize + (overall ? ' · P' + overall + ' overall' : '') +
			(us.laps !== null ? ' · lap ' + us.laps : '') + (us.lastMs ? ' · last ' + lapTime(us.lastMs) : '') + (us.bestMs ? ' · best ' + lapTime(us.bestMs) : '')));
		usBox.appendChild(head);
		if (quali) {
			var best = session.order(us.classId)[0];
			if (best && best !== us && best.bestMs && us.bestMs) {
				usBox.appendChild(el('div', 'ft-line', 'Fastest in class: ' + carLabel(best) + ' ' + lapTime(best.bestMs) + ' (we’re ' + secs(us.bestMs - best.bestMs) + ' off)'));
			}
			return;
		}
		[['ahead', 'Ahead'], ['behind', 'Behind']].forEach(function (s) {
			var x = a[s[0]];
			if (!x) { return; }
			var line = el('div', 'ft-line');
			line.appendChild(el('span', 'ft-side', s[1]));
			line.appendChild(el('span', 'ft-car', carLabel(x.car)));
			line.appendChild(el('span', 'ft-gap', x.lapsApart ? Math.abs(x.lapsApart) + (Math.abs(x.lapsApart) === 1 ? ' lap' : ' laps') : secs(x.gapMs)));
			if (x.closing !== null && Math.abs(x.closing) >= 50) {
				var who = s[0] === 'ahead' ? (x.closing > 0 ? 'we’re closing' : 'pulling away') : (x.closing > 0 ? 'closing on us' : 'dropping back');
				var t = el('span', 'ft-trend ' + (x.closing > 0 ? (s[0] === 'ahead' ? 'good' : 'bad') : (s[0] === 'ahead' ? 'bad' : 'good')),
					who + ' ' + secs(x.closing) + '/lap' + (x.catchLaps ? ' → ~' + Math.ceil(x.catchLaps) + ' laps' : ''));
				line.appendChild(t);
			}
			usBox.appendChild(line);
		});
		if (pitLossMs > 0) {
			var g = R.pitGhost(session, us.number, pitLossMs);
			if (g) {
				var p = el('div', 'ft-line ft-ghost');
				p.appendChild(el('span', 'ft-side', 'Pit now'));
				p.appendChild(el('span', '', '≈ ' + secs(pitLossMs) + ' stop → rejoin P' + g.position + ' in class' +
					(g.ahead ? ', ' + secs(g.ahead.gapMs) + ' behind ' + carLabel(g.ahead.car) : '') +
					(g.behind ? ', ' + secs(g.behind.gapMs) + ' ahead of ' + carLabel(g.behind.car) : '')));
				usBox.appendChild(p);
			}
		}
	}

	// A changed number's tint (rw.css ft-chg) fades out on its own: the next render leaves it running, and a number that changes again starts it over.
	var K = window.RWKeepView;
	if (rows && K) { K.fadeOut(rows, 'ft-chg'); }

	var rowByCar = {};        // car number → { tr, cells: [text per column] }, so a row is updated, not rebuilt

	function drawTable(us, quali) {
		var list = us ? session.order(us.classId) : session.order().slice(0, 30);
		table.hidden = list.length === 0;
		var lead = list[0];
		var seen = {};
		var flash = [];
		list.forEach(function (c, i) {
			var ours = boot.ours.indexOf(String(c.number)) >= 0;
			var gapText = '';
			if (i > 0) {
				if (quali) {
					gapText = c.bestMs && lead.bestMs ? '+' + ((c.bestMs - lead.bestMs) / 1000).toFixed(3) : '';
				} else {
					gapText = R.gapColumn(lead, c);
				}
			}
			var cells = [String(i + 1), '#' + c.number + (us ? '' : (session.classes[c.classId] ? ' ' + session.classes[c.classId] : '')), c.driver || c.name,
				c.laps === null ? '' : String(c.laps), gapText, lapTime(c.lastMs), lapTime(c.bestMs)];
			var key = String(c.number);
			seen[key] = true;
			var row = rowByCar[key];
			if (!row) {
				var tr = el('tr', '');
				['num', 'mono', 'hide-sm', 'num', 'num mono', 'num mono', 'num mono'].forEach(function (cls) { tr.appendChild(el('td', cls, '')); });
				row = rowByCar[key] = { tr: tr, cells: null };
			}
			// Only the numbers that moved are touched and flagged; the marks other
			// scripts put on a row (focus, dimming) stay on it.
			var changed = R.changedCells(row.cells, cells);
			cells.forEach(function (text, k) {
				var td = row.tr.children[k];
				if (!row.cells || row.cells[k] !== text) { td.textContent = text; }
				if (changed.indexOf(k) >= 0 && k >= 3) { flash.push(td); }
			});
			row.cells = cells;
			row.tr.classList.toggle('ft-us-row', c === us);
			row.tr.classList.toggle('ft-ours', ours && c !== us);
			if (rows.children[i] !== row.tr) { rows.insertBefore(row.tr, rows.children[i] || null); }
		});
		while (rows.children.length > list.length) { rows.removeChild(rows.lastChild); }
		if (K) { K.flash(rows, flash, 'ft-chg'); }
		Object.keys(rowByCar).forEach(function (k) { if (!seen[k]) { delete rowByCar[k]; } });
	}

	if (on) {
		start();
	} else {
		setStatus('Live timing is off for this run sheet. Open the Live timing light to turn it on.', 'muted', 'idle');
	}
	setInterval(checkLive, 30000);
	setInterval(checkRedMist, 60000);
	setInterval(decide, 2000);
	setInterval(function () { if (on && lastData) { render(); } }, 5000);   // keeps the age honest
	window.addEventListener('beforeunload', function () { disconnect(); if (feed) { feed.stop(); } });
})();
