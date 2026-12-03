/*
 * The field, live from Race Monitor, on the run sheet.
 *
 * Connects the way Race Monitor's own live page does (no key): ask which
 * session of the race is live (Info/WebRaceList, every 30 s), open its
 * WebSocket, send $JOIN, and read the RMonitor lines (public/js/rmonitor.js).
 * Each screen connects only while its run sheet is open, like one more
 * spectator. A race can limit its live timing to named sites; then this
 * says so and doesn't connect.
 *
 * Shows: where our car is in its class and overall, the cars just ahead and
 * behind with the gap and which way it's moving, where a stop now would put
 * us (pit loss = pit lane + the longer of the minimum stop and a full fill),
 * and the class order.
 *
 * Official laps: each lap our car completes (lap, lap time, race time at the
 * line, and when it crossed) is sent to the server (boot.post, only for
 * people who can edit). The server keeps it for the car, pairs it with the
 * telemetry lap for the same crossing, and fills the lap log when the sheet
 * fills from official timing (src/Timing.php). Laps only reach the server
 * while a page like this is open: on joining, Race Monitor sends each car's
 * latest lap, not the ones before it.
 */
(function () {
	'use strict';
	var box = document.getElementById('field-timing');
	var bootEl = document.getElementById('field-timing-boot');
	if (!box || !bootEl || !window.RMonitor) { return; }
	var boot = JSON.parse(bootEl.textContent);
	var R = window.RMonitor;
	var API = 'https://api.race-monitor.com';
	var status = document.getElementById('ft-status');
	var usBox = document.getElementById('ft-us');
	var table = document.getElementById('ft-table');
	var rows = document.getElementById('ft-rows');

	var session = new R.Session();
	var ws = null;
	var live = null;          // the live race from WebRaceList
	var lastData = 0;
	var renderQueued = false;
	var sent = {};            // session key → { lap number: true } the server has
	var sending = false;
	var lastSend = 0;
	var timingStatus = document.getElementById('timing-status');

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined && text !== null) { e.textContent = text; }
		return e;
	}
	function lapTime(ms) {
		if (ms === null || ms === undefined) { return ''; }
		var m = Math.floor(ms / 60000);
		var s = (ms % 60000) / 1000;
		return (m ? m + ':' + (s < 10 ? '0' : '') : '') + s.toFixed(3);
	}
	function secs(ms) { return ms === null || ms === undefined ? '' : (Math.abs(ms) / 1000).toFixed(1) + ' s'; }
	function carLabel(c) { return '#' + c.number + (c.name ? ' ' + c.name : ''); }
	function setStatus(text, cls) { status.textContent = text; status.className = 'ft-status small ' + (cls || 'muted'); }

	// ── Connection ──────────────────────────────────────────────────────────

	function checkLive() {
		fetch(API + '/Info/WebRaceList?accountID=&seriesID=&raceID=' + encodeURIComponent(boot.race) + '&t=' + Date.now())
			.then(function (r) { if (!r.ok) { throw new Error(r.status); } return r.json(); })
			.then(function (d) {
				if (d.Restrictions) {
					var allowed = d.Restrictions.split(';').some(function (h) { return h && boot.host && h.toLowerCase() === boot.host.toLowerCase(); });
					if (!allowed) {
						disconnect();
						setStatus('This race limits its live timing to approved sites, so RaceWorks can’t show it.', 'warn-text');
						return;
					}
				}
				var race = (d.CurrentRaces || []).filter(function (x) { return x.ReceivingData; })[0] || null;
				if (!race) {
					disconnect();
					live = null;
					setStatus('No live session on Race Monitor right now (checking every 30 s).');
					return;
				}
				var target = { instance: race.Instance, host: d.LiveTimingHost || 'cluster1.race-monitor.com', token: d.LiveTimingToken, id: race.ID };
				if (!ws || !live || live.instance !== target.instance) {
					live = target;
					connect();
				}
			})
			.catch(function () { setStatus('Can’t reach Race Monitor (checking again in 30 s).', 'warn-text'); });
	}

	function connect() {
		disconnect();
		session = new R.Session();
		var target = live;
		setStatus('Connecting to Race Monitor…');
		var sock;
		try {
			sock = ws = new WebSocket('wss://' + target.host + '/instance/' + target.instance + '/' + target.token);
		} catch (e) {
			setStatus('Couldn\u2019t open Race Monitor\u2019s live feed.', 'warn-text');
			return;
		}
		// Each handler uses its own socket: a reconnect may have replaced ws by then.
		sock.onopen = function () { sock.send('$JOIN,' + target.instance + ',' + target.token); if (ws === sock) { setStatus('Live'); } };
		sock.onmessage = function (e) {
			if (ws === sock && session.feed(e.data)) { lastData = Date.now(); queueRender(); sendLaps(); }
		};
		sock.onclose = function () {
			if (ws !== sock) { return; }   // replaced or closed on purpose
			ws = null;
			// Still live? try again shortly; the 30 s check decides otherwise.
			if (live === target) { setTimeout(function () { if (live === target && !ws) { connect(); } }, 5000); }
		};
		sock.onerror = function () { /* onclose follows */ };
	}

	function disconnect() {
		if (ws) { var w = ws; ws = null; try { w.close(); } catch (e) { /* already closed */ } }
	}

	// ── Official laps to the server ─────────────────────────────────────────

	function sessionKey() { return live ? 'rm:' + live.id + ':' + (session.sessionId || '') : null; }

	function sendLaps() {
		if (!boot.post || !boot.car || sending || !window.RW) { return; }
		var key = sessionKey();
		if (!key) { return; }
		var have = sent[key] || (sent[key] = {});
		var laps = session.crossings(boot.car).filter(function (x) { return x.crossedMs !== null && !have[x.lap]; });
		if (!laps.length) { return; }
		// At most every 2 s: laps that come together go together.
		var wait = lastSend + 2000 - Date.now();
		if (wait > 0) { setTimeout(sendLaps, wait); return; }
		sending = true;
		lastSend = Date.now();
		RW.postJSON(boot.post, {
			session: { key: key, name: session.name },
			car: boot.car,
			sent_ms: Date.now(),
			laps: laps.map(function (x) { return { lap: x.lap, lap_ms: x.lapMs, total_ms: x.totalMs, crossed_ms: x.crossedMs }; })
		}).then(function (res) {
			laps.forEach(function (x) { have[x.lap] = true; });
			if (timingStatus && res && res.note) { timingStatus.textContent = 'Official timing: ' + res.note; timingStatus.className = 'stale'; }
		}).catch(function (err) {
			// A car-number mismatch won't fix itself: stop sending.
			if (err && err.status === 422) { boot.post = null; }
			if (timingStatus && err && err.data && err.data.error) { timingStatus.textContent = 'Official timing: ' + err.data.error; timingStatus.className = 'stale'; }
		}).then(function () {
			sending = false;
		});
	}

	// ── Drawing ─────────────────────────────────────────────────────────────

	function queueRender() {
		if (renderQueued) { return; }
		renderQueued = true;
		setTimeout(function () { renderQueued = false; render(); }, 500);
	}

	function render() {
		var quali = session.sortMode === 'qualifying';
		var age = lastData ? Math.round((Date.now() - lastData) / 1000) : null;
		setStatus([session.name, session.flag ? session.flag + ' flag' : '', session.timeToGo ? session.timeToGo + ' to go' : '',
			quali ? 'ordered by best lap' : '', age !== null && age > 20 ? 'no update for ' + age + ' s' : 'live'].filter(Boolean).join(' · '),
			age !== null && age > 20 ? 'warn-text' : 'ft-live');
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
		if (boot.pitLossMs > 0) {
			var g = R.pitGhost(session, us.number, boot.pitLossMs);
			if (g) {
				var p = el('div', 'ft-line ft-ghost');
				p.appendChild(el('span', 'ft-side', 'Pit now'));
				p.appendChild(el('span', '', '≈ ' + secs(boot.pitLossMs) + ' stop → rejoin P' + g.position + ' in class' +
					(g.ahead ? ', ' + secs(g.ahead.gapMs) + ' behind ' + carLabel(g.ahead.car) : '') +
					(g.behind ? ', ' + secs(g.behind.gapMs) + ' ahead of ' + carLabel(g.behind.car) : '')));
				usBox.appendChild(p);
			}
		}
	}

	function drawTable(us, quali) {
		var list = us ? session.order(us.classId) : session.order().slice(0, 30);
		rows.textContent = '';
		table.hidden = list.length === 0;
		var lead = list[0];
		list.forEach(function (c, i) {
			var ours = boot.ours.indexOf(String(c.number)) >= 0;
			var tr = el('tr', (c === us ? 'ft-us-row' : '') + (ours && c !== us ? ' ft-ours' : ''));
			tr.appendChild(el('td', 'num', String(i + 1)));
			tr.appendChild(el('td', 'mono', '#' + c.number + (us ? '' : (session.classes[c.classId] ? ' ' + session.classes[c.classId] : ''))));
			tr.appendChild(el('td', 'hide-sm', c.name));
			tr.appendChild(el('td', 'num', c.laps === null ? '' : String(c.laps)));
			var gapText = '';
			if (i > 0) {
				if (quali) {
					gapText = c.bestMs && lead.bestMs ? '+' + ((c.bestMs - lead.bestMs) / 1000).toFixed(3) : '';
				} else {
					var gp = R.gap(list[i - 1], c);
					gapText = gp ? (gp.laps ? '+' + gp.laps + 'L' : '+' + (gp.ms / 1000).toFixed(1)) : '';
				}
			}
			tr.appendChild(el('td', 'num mono', gapText));
			tr.appendChild(el('td', 'num mono', lapTime(c.lastMs)));
			tr.appendChild(el('td', 'num mono', lapTime(c.bestMs)));
			rows.appendChild(tr);
		});
	}

	checkLive();
	setInterval(checkLive, 30000);
	setInterval(function () { if (ws) { render(); } }, 5000);   // keeps the "no update for" age honest
	window.addEventListener('beforeunload', disconnect);
})();
