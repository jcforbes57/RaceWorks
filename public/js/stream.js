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
	if (!panels.length) { return; }
	if (!window.RW.needs('stream.js', ['StreamCore'])) { return; }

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

	/** The amber "press Start in Sentinel" line, with the link, in `box` (hidden while not needed). */
	function startLineEl(cls) {
		var p = el('p', cls + ' tone-warn');
		p.hidden = true;
		p.appendChild(el('span'));
		p.appendChild(document.createTextNode(' '));
		var a = el('a', null, 'scc.candelaria-racing.com');
		a.target = '_blank';
		a.rel = 'noopener';
		p.appendChild(a);
		return p;
	}
	function paintStartLine(p, sen) {
		var line = C.startLine(sen);
		p.hidden = !line;
		if (line) {
			p.firstChild.textContent = line;
			p.querySelector('a').href = sen.start_url;
		}
	}

	function build(panel) {
		panel.textContent = '';
		panel.appendChild(el('dl', 'sp-rows'));
		panel.appendChild(startLineEl('sp-start'));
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
			light.setAttribute('data-warn', l.warn ? '1' : '0');
			var word = light.querySelector('.feed-word');
			if (word) { word.textContent = l.word; }
			light.title = 'Stream ' + l.word + (l.pending ? ' (mode change not applied yet)' : '') + (l.warn ? ' (Sentinel needs attention)' : '') + ' (click for detail' + (document.querySelector('.stream-panel[data-can-edit="1"]') ? ' and the mode buttons' : '') + ')';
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
			paintStartLine(panel.querySelector('.sp-start'), cur.sentinel);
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


	// ── The Stream page's Sentinel section ──────────────────────────────────
	// Want / have per setting from the bridge's last read, Check now and Apply
	// (sheet-edit permission). Apply first shows what it changes and, when the
	// car feed is up (or the bridge refused an unconfirmed Apply), names the
	// risk to the car's stream; that confirmation sends confirm_stream_risk.
	var senPanel = document.querySelector('.sentinel-panel');
	var sen = null;
	function buildSentinel() {
		var p = senPanel;
		p.appendChild(el('p', 'sn-summary'));
		p.appendChild(startLineEl('sn-start'));
		var wrap = el('div', 'table-scroll');
		var table = el('table', 'grid sn-table');
		table.innerHTML = '<thead><tr><th>Setting</th><th>Wanted</th><th>Sentinel has</th><th></th></tr></thead><tbody></tbody>';
		wrap.appendChild(table);
		p.appendChild(wrap);
		p.appendChild(el('p', 'sn-device small muted'));
		p.appendChild(el('ul', 'plain sn-commands small'));
		var err = el('p', 'field-error sn-error');
		err.hidden = true;
		p.appendChild(err);
		if (p.getAttribute('data-can-edit') !== '1') { return; }
		var acts = el('div', 'sn-acts');
		var check = el('button', 'btn btn-small sn-check', 'Check now');
		check.type = 'button';
		check.addEventListener('click', function () { sendSentinel('check', false); });
		var apply = el('button', 'btn btn-small sn-apply', 'Apply');
		apply.type = 'button';
		apply.addEventListener('click', openConfirm);
		acts.appendChild(check);
		acts.appendChild(apply);
		p.appendChild(acts);
		var box = el('div', 'sn-confirm');
		box.hidden = true;
		box.appendChild(el('p', 'sn-confirm-head', 'Apply these settings to Sentinel?'));
		box.appendChild(el('ul', 'sn-changes'));
		box.appendChild(el('p', 'sn-risk', 'Saving may stop the car’s stream mid-session (not yet tried on a live car). Apply only if that is acceptable now.'));
		box.appendChild(el('p', 'small muted', 'The bridge backs Sentinel’s settings up first, saves only these, and checks them. Then someone must press Start in Sentinel.'));
		var go = el('button', 'btn btn-small btn-danger sn-go', 'Apply now');
		go.type = 'button';
		go.addEventListener('click', function () { box.hidden = true; sendSentinel('apply', box.getAttribute('data-risk') === '1'); });
		var cancel = el('button', 'btn btn-small sn-cancel', 'Cancel');
		cancel.type = 'button';
		cancel.addEventListener('click', function () { box.hidden = true; });
		box.appendChild(go);
		box.appendChild(cancel);
		p.appendChild(box);
	}

	function openConfirm() {
		var box = senPanel.querySelector('.sn-confirm');
		var list = box.querySelector('.sn-changes');
		list.textContent = '';
		C.applyChanges(sen).forEach(function (t) { list.appendChild(el('li', null, t)); });
		var risk = C.applyRisk(cur, (Date.now() - receivedAt) / 1000);
		box.setAttribute('data-risk', risk ? '1' : '0');
		box.querySelector('.sn-risk').hidden = !risk;
		box.hidden = false;
	}

	function sendSentinel(kind, risk) {
		var err = senPanel.querySelector('.sn-error');
		err.hidden = true;
		var buttons = senPanel.querySelectorAll('.sn-acts button');
		Array.prototype.forEach.call(buttons, function (b) { b.disabled = true; });
		RW.postJSON('/assets/' + cur.asset_id + '/sentinel/' + kind, { confirm_stream_risk: risk })
			.then(function (res) { set(res.stream); })
			.catch(function (e) { refuse(err, (e && e.data && e.data.error) || 'Couldn’t send that. Check the connection.'); })
			.then(function () { paintSentinel(); });
	}

	function paintSentinel() {
		if (!senPanel) { return; }
		sen = cur && cur.sentinel;
		var elapsed = (Date.now() - receivedAt) / 1000;
		var summary = senPanel.querySelector('.sn-summary');
		var body = senPanel.querySelector('.sn-table tbody');
		body.textContent = '';
		senPanel.querySelector('.sn-table').hidden = !sen || !sen.settings.length;
		if (!sen) {
			summary.textContent = 'No bridge reports this car’s Sentinel. The bridge on the stream host reads it when its config has a [sentinel] table.';
			summary.className = 'sn-summary muted';
			Array.prototype.forEach.call(senPanel.querySelectorAll('.sn-acts button'), function (b) { b.disabled = true; });
			return;
		}
		var sum = C.sentinelSummary(sen, elapsed);
		summary.textContent = (sen.serial ? sen.serial + ': ' : '') + sum[0];
		summary.className = 'sn-summary' + (sum[1] ? ' tone-' + sum[1] : '');
		paintStartLine(senPanel.querySelector('.sn-start'), sen);
		sen.settings.forEach(function (r) {
			var tr = el('tr', r.ok === false ? 'sn-off' : null);
			tr.appendChild(el('td', 'sn-label', r.label));
			tr.appendChild(el('td', 'sn-want mono small', C.value(r.want)));
			tr.appendChild(el('td', 'sn-have mono small', C.value(r.have)));
			tr.appendChild(el('td', 'sn-ok ' + (r.ok === false ? 'tone-bad' : 'tone-ok'), r.ok === false ? '⚠ differs' : (r.ok === true ? 'ok' : '')));
			body.appendChild(tr);
		});
		var d = sen.device;
		senPanel.querySelector('.sn-device').textContent = d ? 'Device: ' + (d.status || 'unknown') + (d.last_seen_utc ? ', last seen ' + fmtTime(d.last_seen_utc) : '') + (typeof d.frames_streamed === 'number' ? ', ' + d.frames_streamed + ' frames streamed' : '') : '';
		var list = senPanel.querySelector('.sn-commands');
		list.textContent = '';
		sen.commands.slice(0, 3).forEach(function (c) {
			var li = el('li', c.status === 'failed' || c.status === 'expired' ? 'tone-bad' : (c.status === 'pending' ? 'tone-warn' : null),
				c.label + (c.by ? ' by ' + c.by : '') + ', ' + fmtTime(c.created_utc) + ': ' + (c.status === 'pending' ? 'waiting for the bridge (it asks every minute)' : c.status) + (c.message ? ' — ' + c.message : ''));
			list.appendChild(li);
		});
		var check = senPanel.querySelector('.sn-check');
		var apply = senPanel.querySelector('.sn-apply');
		if (check) {
			check.disabled = sen.pending.indexOf('sentinel_check') >= 0;
			apply.disabled = sen.state !== 'drift' || sen.pending.indexOf('sentinel_apply') >= 0;
			apply.title = sen.state === 'drift' ? 'Save the wanted values to Sentinel (asks first)' : 'Nothing differs from what is wanted';
		}
	}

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
		paintSentinel();
	}

	if (senPanel) { buildSentinel(); }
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
