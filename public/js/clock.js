/*
 * Pit clock. Time of day in track time and a countdown in each column to
 * the next item of the event schedule.
 *
 * Every screen counts on the server's clock: each data fetch returns the
 * server's time, and offset = server time − this device's time (allowing
 * for half the request's round trip). A TV whose own clock is a minute out,
 * or set to the shop's time zone, still shows the right track time, and
 * several screens agree to the second.
 *
 * The schedule is fetched again every 30 s, so an edit on the schedule
 * reaches every screen on its own.
 */
(function () {
	'use strict';
	var boot = JSON.parse(document.getElementById('clock-boot').textContent);
	var items = [];
	var offset = 0;          // server ms − device ms
	var lastOk = 0;

	var $ = function (id) { return document.getElementById(id); };
	var timeEl = $('clock-time');
	var cols = { left: $('clock-left'), right: $('clock-right') };

	// Track-time formatters (the browser does the time zone and daylight saving).
	var timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: boot.zone, hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
	var shortFmt = new Intl.DateTimeFormat('en-US', { timeZone: boot.zone, weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
	var zoneFmt = new Intl.DateTimeFormat('en-US', { timeZone: boot.zone, timeZoneName: 'short' });
	function zoneName(ms) {
		var part = zoneFmt.formatToParts(new Date(ms)).filter(function (p) { return p.type === 'timeZoneName'; })[0];
		return part ? part.value : boot.zone;
	}
	function serverNow() { return Date.now() + offset; }
	function pad(n) { return n < 10 ? '0' + n : String(n); }
	// { days: "2 days" or "", hms: "03:04:05" }: days go on a small line of
	// their own so the hours:minutes:seconds stay the same size everywhere.
	function countdown(ms) {
		var s = Math.max(0, Math.floor(ms / 1000));
		var days = Math.floor(s / 86400);
		s -= days * 86400;
		return {
			days: days > 0 ? days + (days === 1 ? ' day +' : ' days +') : '',
			hms: pad(Math.floor(s / 3600)) + ':' + pad(Math.floor(s % 3600 / 60)) + ':' + pad(s % 60)
		};
	}

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}

	// Build each column once per item change; the tick only rewrites numbers.
	var shown = { left: null, right: null };
	function renderCol(side, now) {
		var upcoming = items.filter(function (i) { return i.side === side && i.at_ms > now; });
		var hadAny = items.some(function (i) { return i.side === side; });
		var next = upcoming[0] || null;
		var key = next ? next.at_ms + '|' + next.label + '|' + (upcoming[1] ? upcoming[1].at_ms + upcoming[1].label : '') : (hadAny ? 'done' : 'none');
		var col = cols[side];
		if (shown[side] !== key) {
			shown[side] = key;
			col.textContent = '';
			col.classList.toggle('clock-col-idle', !next);
			if (next) {
				col.appendChild(el('div', 'clock-label', 'Time to ' + next.label));
				col.appendChild(el('div', 'clock-days'));
				col.appendChild(el('div', 'clock-count'));
				col.appendChild(el('div', 'clock-at', shortFmt.format(new Date(next.at_ms))));
				if (upcoming[1]) {
					col.appendChild(el('div', 'clock-then', 'Then ' + upcoming[1].label + ' · ' + shortFmt.format(new Date(upcoming[1].at_ms))));
				}
			} else if (hadAny && side === 'left') {
				col.appendChild(el('div', 'clock-label', 'Time to pack up!'));
			} else if (!items.length && side === 'left') {
				col.appendChild(el('div', 'clock-label', 'Nothing on the clock yet: set schedule items to show on it.'));
			}
		}
		if (next) {
			var left = next.at_ms - now;
			var count = col.querySelector('.clock-count');
			var c = countdown(left);
			count.textContent = c.hms;
			col.querySelector('.clock-days').textContent = c.days;
			// Last 5 minutes in amber, last minute in red.
			count.classList.toggle('soon', left <= 300000 && left > 60000);
			count.classList.toggle('now', left <= 60000);
		}
	}

	function tick() {
		var now = serverNow();
		timeEl.textContent = timeFmt.format(new Date(now)).toLowerCase().replace(' ', '');
		$('clock-zone').textContent = zoneName(now);
		renderCol('left', now);
		renderCol('right', now);
		// No data for over 2 minutes: say so, but keep counting on what we have.
		$('clock-status').textContent = lastOk && Date.now() - lastOk > 120000 ? 'Offline: schedule may be out of date' : '';
		// Next tick just after the next whole second, so the seconds change together.
		setTimeout(tick, 1000 - (serverNow() % 1000) + 5);
	}

	function load() {
		var sent = Date.now();
		return fetch(boot.dataUrl, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
			.then(function (r) { if (!r.ok) { throw new Error(r.status); } return r.json(); })
			.then(function (data) {
				var got = Date.now();
				offset = data.now_ms - (sent + got) / 2;
				items = data.items || [];
				shown.left = shown.right = null;
				lastOk = got;
			})
			.catch(function () { /* keep the last schedule; the status line says when it's stale */ });
	}

	// Full screen, and keep the screen awake where the browser allows it.
	var fullBtn = $('clock-full');
	fullBtn.addEventListener('click', function () {
		var root = document.documentElement;
		if (document.fullscreenElement) { document.exitFullscreen(); } else if (root.requestFullscreen) { root.requestFullscreen(); }
	});
	document.addEventListener('fullscreenchange', function () { fullBtn.hidden = !!document.fullscreenElement; });
	var lock = null;
	function wake() {
		if (navigator.wakeLock && document.visibilityState === 'visible') {
			navigator.wakeLock.request('screen').then(function (l) { lock = l; }).catch(function () {});
		}
	}
	document.addEventListener('visibilitychange', wake);
	wake();

	// Hide the pointer when it's still.
	var idle = null;
	document.addEventListener('mousemove', function () {
		document.body.classList.remove('clock-idle');
		clearTimeout(idle);
		idle = setTimeout(function () { document.body.classList.add('clock-idle'); }, 3000);
	});

	load().then(tick);
	setInterval(load, 30000);
	// Reload the page itself every 6 hours, to pick up app updates.
	setTimeout(function () { location.reload(); }, 6 * 3600000);
})();
