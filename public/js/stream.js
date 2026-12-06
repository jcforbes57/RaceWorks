/*
 * stream.js: a car's stream on the page (docs/stream.md). Every .stream-panel
 * (the run sheet's Stream popover, the Stream page) shows the host's status
 * and, for people who can edit, the mode buttons; the run sheet's Stream light
 * takes its colour from the same status. The sums are in stream-core.js.
 *
 * The stream comes from the panel's data-stream (the page as sent), then from
 * the sheet's state poll (strategy.js fires rw:stream) or, on the Stream page,
 * from its own poll of data-poll-url every 3 s.
 */
(function () {
	'use strict';
	var C = window.StreamCore;
	var panels = Array.prototype.slice.call(document.querySelectorAll('.stream-panel'));
	if (!C || !panels.length) { return; }

	var cur = null;
	var receivedAt = Date.now();
	var light = document.getElementById('light-stream');

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}

	function fmtTime(iso) {
		var d = new Date(iso);
		if (isNaN(d.getTime())) { return iso; }
		try {
			return new Intl.DateTimeFormat('en-US', { timeZone: cur.zone, weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(d);
		} catch (e) { return d.toLocaleString(); }
	}

	function build(panel) {
		panel.textContent = '';
		panel.appendChild(el('dl', 'sp-rows'));
		panel.appendChild(el('p', 'sp-error field-error'));
		panel.querySelector('.sp-error').hidden = true;
		if (panel.getAttribute('data-can-edit') !== '1') { return; }
		var modes = el('div', 'sp-modes');
		C.MODES.forEach(function (m) {
			if (m[0] === 'arm') { return; }
			var b = el('button', 'btn btn-small sp-mode', m[1]);
			b.type = 'button';
			b.setAttribute('data-mode', m[0]);
			b.addEventListener('click', function () { send(panel, m[0]); });
			modes.appendChild(b);
		});
		panel.appendChild(modes);
		var arm = el('div', 'sp-arm');
		var label = el('label', null, 'Arm at ');
		var input = el('input');
		input.type = 'datetime-local';
		input.className = 'sp-arm-at';
		label.appendChild(input);
		label.appendChild(el('span', 'sp-zone'));
		arm.appendChild(label);
		var b = el('button', 'btn btn-small sp-mode', 'Arm');
		b.type = 'button';
		b.setAttribute('data-mode', 'arm');
		b.addEventListener('click', function () { send(panel, 'arm'); });
		arm.appendChild(b);
		panel.appendChild(arm);
	}

	/** Show why a request was refused, for a few seconds. */
	function refuse(err, text) {
		err.textContent = text;
		err.hidden = false;
		clearTimeout(err.timer);
		err.timer = setTimeout(function () { err.hidden = true; }, 8000);
	}

	function send(panel, mode) {
		var err = panel.querySelector('.sp-error');
		err.hidden = true;
		var body = { mode: mode };
		if (mode === 'arm') {
			body.arm_at = panel.querySelector('.sp-arm-at').value;
			if (!body.arm_at) { refuse(err, 'Pick the time to arm at.'); return; }
		}
		if (mode === 'live') {
			if (!window.confirm(C.liveConfirm(cur))) { return; }
			body.confirm = '1';
		}
		var buttons = panel.querySelectorAll('.sp-mode');
		Array.prototype.forEach.call(buttons, function (b) { b.disabled = true; });
		RW.postJSON('/assets/' + cur.asset_id + '/stream/mode', body)
			.then(function (res) { set(res.stream); })
			.catch(function (e) {
				refuse(err, (e && e.data && e.data.error) || 'Couldn’t send that. Check the connection.');
			})
			.then(function () { Array.prototype.forEach.call(buttons, function (b) { b.disabled = false; }); });
	}

	function paint() {
		if (!cur) { return; }
		var elapsed = (Date.now() - receivedAt) / 1000;
		var now = Date.now();
		var l = C.light(cur, elapsed, now);
		if (light) {
			light.setAttribute('data-state', l.state);
			light.setAttribute('data-on', l.on ? '1' : '0');
			var word = light.querySelector('.feed-word');
			if (word) { word.textContent = l.word; }
			light.title = 'Stream ' + l.word + (l.pending ? ' (mode change not applied yet)' : '') + ' (click for detail' + (document.querySelector('.stream-panel[data-can-edit="1"]') ? ' and the mode buttons' : '') + ')';
		}
		paintSettings(elapsed);
		var rows = C.rows(cur, elapsed, now, fmtTime);
		panels.forEach(function (panel) {
			var dl = panel.querySelector('.sp-rows');
			dl.textContent = '';
			dl.className = 'sp-rows' + (l.state === 'stale' ? ' stale' : '');
			rows.forEach(function (r) {
				dl.appendChild(el('dt', null, r[0]));
				dl.appendChild(el('dd', r[2] ? 'tone-' + r[2] : null, r[1]));
			});
			Array.prototype.forEach.call(panel.querySelectorAll('.sp-modes .sp-mode'), function (b) {
				b.setAttribute('aria-pressed', cur.seq > 0 && b.getAttribute('data-mode') === cur.mode ? 'true' : 'false');
			});
			var armBtn = panel.querySelector('.sp-arm .sp-mode');
			if (armBtn) { armBtn.setAttribute('aria-pressed', cur.seq > 0 && cur.mode === 'arm' ? 'true' : 'false'); }
		});
	}

	// The Stream page's settings: each pull feed's readers, the hand-made feed's row,
	// and whether replacing the YouTube key needs confirming (on air).
	function paintSettings(elapsed) {
		Array.prototype.forEach.call(document.querySelectorAll('[data-feed-readers]'), function (td) {
			td.textContent = C.feedReaders(cur, td.getAttribute('data-feed-readers'), elapsed, cur.feed_max_readers);
		});
		var legacy = document.querySelector('[data-legacy-feed]');
		if (legacy) {
			var lf = C.legacyFeed(cur);
			legacy.hidden = !lf;
			if (lf) { legacy.querySelector('[data-legacy-readers]').textContent = lf.readers; }
		}
		var keyForm = document.querySelector('[data-stream-key-form]');
		if (keyForm) {
			var air = C.onAir(cur, elapsed);
			keyForm.querySelector('input[name="confirm"]').value = air ? '1' : '0';
			if (air) {
				keyForm.setAttribute('data-confirm', (cur.youtube_key ? 'The broadcast is on air. Replacing' : 'The broadcast is on air. Setting') + ' the YouTube key restarts the encoder: a short drop on YouTube. Go ahead now?');
			} else {
				keyForm.removeAttribute('data-confirm');
			}
		}
	}

	// Copy link: the link is fetched (and audited) only when asked for, then copied;
	// where the clipboard refuses, it is shown selected to copy by hand.
	document.addEventListener('click', function (e) {
		var btn = e.target.closest ? e.target.closest('[data-feed-copy]') : null;
		if (!btn) { return; }
		var out = btn.parentNode.querySelector('.feed-link-out');
		var label = btn.textContent;
		btn.disabled = true;
		RW.postJSON(btn.getAttribute('data-feed-copy'), {})
			.then(function (res) {
				var show = function () { out.value = res.link; out.hidden = false; out.focus(); out.select(); btn.textContent = 'Copy it from the box'; };
				if (navigator.clipboard && navigator.clipboard.writeText) {
					return navigator.clipboard.writeText(res.link).then(function () { out.hidden = true; out.value = ''; btn.textContent = 'Copied'; }, show);
				}
				show();
			})
			.catch(function (err) {
				btn.textContent = label;
				window.alert((err && err.data && err.data.error) || 'Couldn’t get the link. Check the connection.');
			})
			.then(function () {
				btn.disabled = false;
				setTimeout(function () { btn.textContent = label; }, 4000);
			});
	});

	var shown = {};
	function set(s) {
		if (!s || (cur && s.seq < cur.seq)) { return; }
		cur = s;
		receivedAt = Date.now();
		panels.forEach(function (panel, i) {
			var zone = panel.querySelector('.sp-zone');
			if (zone) { zone.textContent = ' ' + s.zone_abbr; }
			var input = panel.querySelector('.sp-arm-at');
			// What is asked for now, unless the person is typing or has already changed it.
			if (input && document.activeElement !== input && shown[i] !== s.seq + ':' + s.arm_local) {
				input.value = s.arm_local || '';
			}
			shown[i] = s.seq + ':' + s.arm_local;
		});
		paint();
	}

	panels.forEach(function (panel) {
		build(panel);
		var first = panel.getAttribute('data-stream');
		if (first) { try { set(JSON.parse(first)); } catch (e) { /* the next poll fills it */ } }
		var url = panel.getAttribute('data-poll-url');
		if (url) {
			setInterval(function () {
				RW.getJSON(url).then(function (res) { set(res.stream); }).catch(function () { /* the status ages; it goes stale */ });
			}, 3000);
		}
	});
	document.addEventListener('rw:stream', function (e) { set(e.detail); });
	setInterval(paint, 1000);
}());
