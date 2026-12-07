/*
 * stream-core.js: what the run sheet's Stream light and the Stream page say
 * about a car's stream (no page, no network), so it can be tested on its own
 * (tests/stream.test.js). Used by public/js/stream.js.
 *
 * A stream is what src/Stream.php::view() sends: the mode people asked for
 * (mode, seq, arm_at_utc) and the stream host's last status report, reduced
 * to the fields shown (status), with how old it was when sent (status_age_s).
 *
 * The light's colour (data-state, styled in rw.css):
 *   idle   grey     off, hold, idle or auto with no car yet
 *   armed  blue     armed: waiting for the arm time
 *   wait   amber    standby: the broadcast is up and waiting for the car
 *   bad    red      live
 *   stale  dim      no report yet, or none for stale_s seconds (sent with the stream, from
 *                   Stream::STALE_S: the one limit, above 2 host posts + a sheet poll)
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.StreamCore = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var STALE_FALLBACK_S = 30;
	var MODES = [['hold', 'Hold'], ['arm', 'Arm'], ['auto', 'Auto'], ['live', 'Live'], ['idle', 'Idle']];

	function two(n) { return (n < 10 ? '0' : '') + n; }

	/** 4985 → "1:23:05"; 65 → "1:05". */
	function duration(sec) {
		sec = Math.max(0, Math.floor(sec));
		var h = Math.floor(sec / 3600);
		var m = Math.floor((sec % 3600) / 60);
		return h > 0 ? h + ':' + two(m) + ':' + two(sec % 60) : m + ':' + two(sec % 60);
	}

	/** Seconds since an ISO time, or null. */
	function since(iso, nowMs) {
		var t = iso ? Date.parse(iso) : NaN;
		return isNaN(t) ? null : Math.max(0, (nowMs - t) / 1000);
	}

	/** The age in seconds of the host's report, `elapsed` s after the page was sent; null before any report. */
	function age(s, elapsed) {
		return s && s.status && s.status_age_s !== null && s.status_age_s !== undefined ? s.status_age_s + (elapsed || 0) : null;
	}

	/** The limit in seconds past which a report is stale: the server's, else the fallback. */
	function staleS(s) { return s && typeof s.stale_s === 'number' ? s.stale_s : STALE_FALLBACK_S; }

	/** True while the host has not yet applied the latest mode asked for. */
	function pending(s) {
		var st = s && s.status;
		return !!(s && s.seq > 0 && (!st || st.applied_seq === null || st.applied_seq < s.seq));
	}

	/** The light: {state, word, on, pending, warn}. */
	function light(s, elapsed, nowMs) {
		var a = age(s, elapsed);
		var out = { state: 'stale', word: 'no host', on: false, pending: pending(s), warn: warn(s) };
		if (a === null) { return out; }
		if (a > staleS(s)) { out.word = 'stale'; return out; }
		var st = s.status;
		var b = st.broadcast || {};
		if (b.state === 'live') {
			var d = since(b.since_utc, nowMs);
			out.state = 'bad'; out.on = true; out.word = 'LIVE' + (d === null ? '' : ' ' + duration(d));
		} else if (b.state === 'standby') {
			out.state = 'wait'; out.on = true; out.word = 'STANDBY';
		} else if (st.mode === 'armed') {
			out.state = 'armed'; out.on = true; out.word = 'ARMED';
		} else {
			out.state = 'idle'; out.word = st.mode || 'off';
		}
		if (out.pending) { out.word += ' …'; }
		return out;
	}

	/** Whether the light carries the ⚠ badge: Sentinel differs from what is wanted, or can't be signed in to. Never blocks anything. */
	function warn(s) {
		var sen = s && s.sentinel;
		return !!(sen && (sen.state === 'drift' || sen.state === 'login_failed'));
	}

	function yesNo(v, yes, no) { return v === true ? yes : (v === false ? no : 'unknown'); }

	/** The status rows of the popover and the page: [[label, text, tone]], tone ok | warn | bad | '' . */
	function rows(s, elapsed, nowMs, fmtTime) {
		var a = age(s, elapsed);
		fmtTime = fmtTime || function (iso) { return iso; };
		var out = [];
		var st = s.status;
		var desired = s.seq === 0 ? 'nothing asked for yet' : 'asked for: ' + s.mode + (s.mode === 'arm' && s.arm_at_utc ? ' at ' + fmtTime(s.arm_at_utc) : '') + (s.set_by ? ' by ' + s.set_by : '');
		if (a === null) {
			out.push(['Host', s.host + ': no report yet', 'warn']);
			out.push(['Mode', desired, '']);
			return out;
		}
		out.push(['Host', s.host + (a > staleS(s) ? ': no report for ' + duration(a) + ' (stale)' : ': reported ' + Math.round(a) + ' s ago'), a > staleS(s) ? 'bad' : 'ok']);
		out.push(['Mode', (st.mode || 'unknown') + (st.mode_set_by ? ' (' + st.mode_set_by + ')' : '') + (pending(s) ? '; ' + desired + ', not applied yet' : ''), pending(s) ? 'warn' : '']);
		var b = st.broadcast || {};
		var d = since(b.since_utc, nowMs);
		out.push(['Broadcast', (b.state || 'unknown') + (d !== null && b.state && b.state !== 'off' ? ' for ' + duration(d) : '') + (b.arm_at_utc ? '; arm at ' + fmtTime(b.arm_at_utc) : '') + (b.arm_expires_utc ? ', expires ' + fmtTime(b.arm_expires_utc) : ''), b.state === 'live' ? 'bad' : (b.state === 'standby' ? 'warn' : '')]);
		var car = st.car_feed || {};
		out.push(['Car feed', yesNo(car.up, 'up', 'down') + (car.up && car.last_frame_utc ? ', last frame ' + Math.round(since(car.last_frame_utc, nowMs) || 0) + ' s ago' : ''), car.up === true ? 'ok' : (car.up === false ? 'warn' : '')]);
		var yt = st.youtube || {};
		var rate = [];
		if (typeof yt.kbps === 'number' && yt.kbps > 0) { rate.push((yt.kbps / 1000).toFixed(1) + ' Mb'); }
		if (typeof yt.fps === 'number') { rate.push(Math.round(yt.fps) + ' fps'); }
		out.push(['YouTube', yesNo(yt.connected, 'up', 'down') + (rate.length ? ', ' + rate.join(' ') : ''), yt.connected === true ? 'ok' : (yt.connected === false ? 'warn' : '')]);
		var pf = st.program_feed || {};
		if (pf.enabled !== null && pf.enabled !== undefined) {
			out.push(['Hand-made feed', pf.enabled ? 'on, ' + readersText(pf.readers) : 'off', '']);
		}
		var c = settings(s);
		if (c) { out.push(['Settings', c[0], c[1]]); }
		if (s.feeds_unreadable > 0) {
			out.push(['Pull feeds', s.feeds_unreadable + (s.feeds_unreadable === 1 ? ' feed needs' : ' feeds need') + ' a new link (the app key changed): Replace link', 'bad']);
		}
		if (s.sentinel) {
			var sum = sentinelSummary(s.sentinel, elapsed);
			out.push(['Sentinel', sum[0], sum[1]]);
		}
		return out;
	}

	/** A Sentinel value as shown: true/false as on/off, null as a dash. */
	function value(v) {
		if (v === true) { return 'on'; }
		if (v === false) { return 'off'; }
		return v === null || v === undefined || v === '' ? '\u2013' : String(v);
	}

	/** "3 min ago" for a number of seconds. */
	function ago(sec) {
		if (sec === null || sec === undefined) { return 'never'; }
		return sec < 90 ? Math.round(sec) + ' s ago' : (sec < 5400 ? Math.round(sec / 60) + ' min ago' : (sec / 3600).toFixed(1) + ' h ago');
	}

	/** Sentinel in one line, [text, tone]: its state, and how old the read is when stale. */
	function sentinelSummary(sen, elapsed) {
		var a = sen.checked_age_s === null || sen.checked_age_s === undefined ? null : sen.checked_age_s + (elapsed || 0);
		var stale = a === null || a > (sen.stale_s || 900);
		var text, tone;
		if (sen.state === 'drift') {
			text = '\u26a0 ' + sen.drift + (sen.drift === 1 ? ' setting differs' : ' settings differ') + ' from what is wanted';
			tone = 'bad';
		} else if (sen.state === 'login_failed') {
			text = '\u26a0 the bridge can\u2019t sign in to Sentinel (check its login in the bridge config)';
			tone = 'bad';
		} else if (sen.state === 'error') {
			text = 'couldn\u2019t read: ' + (sen.error || 'error');
			tone = 'warn';
		} else if (sen.state === 'ok') {
			text = 'as wanted';
			tone = stale ? '' : 'ok';
		} else {
			text = 'not read yet';
			tone = 'warn';
		}
		if (a !== null && (stale || sen.state !== 'ok')) { text += '; read ' + ago(a) + (stale ? ' (stale)' : ''); }
		return [text, tone];
	}

	/** The amber line while Sentinel has saved settings nobody has started it with, or null. */
	function startLine(sen) {
		return sen && sen.start_needed ? 'Sentinel has saved settings it has not started with: press Start at' : null;
	}

	/** What Apply would change: ["GPS overlay: on → off", …], the settings that differ. */
	function applyChanges(sen) {
		return (sen && sen.settings || []).filter(function (r) { return r.ok === false; }).map(function (r) {
			return r.label + ': ' + value(r.have) + ' \u2192 ' + value(r.want);
		});
	}

	/**
	 * Whether Apply must name the risk to the car's stream and send
	 * confirm_stream_risk. Always while a fresh stream status shows the car
	 * feed up (the server refuses an unconfirmed Apply then). Otherwise it
	 * need not only when RaceWorks can see the car stopped: its telemetry standing still (`sentinel.motion` 'standing', read
	 * at most 10 s ago), or no telemetry for over 10 min ('idle') with a fresh
	 * stream status showing the car feed down. Otherwise, when unsure, it warns,
	 * as it does after the bridge refused an Apply sent without it.
	 */
	function applyRisk(s, elapsed) {
		var sen = s.sentinel || {};
		if (sen.apply_needs_confirm) { return true; }
		var a = age(s, elapsed);
		var fresh = a !== null && a <= staleS(s) && !!s.status.car_feed;
		if (fresh && s.status.car_feed.up) { return true; }
		var feedDown = fresh && s.status.car_feed.up === false;
		var standing = sen.motion === 'standing' && (elapsed || 0) <= 10;
		return !(standing || (sen.motion === 'idle' && feedDown));
	}

	function readersText(n) {
		return typeof n === 'number' ? n + (n === 1 ? ' reader' : ' readers') : '\u2013 readers';
	}

	/**
	 * Whether the host runs the latest settings (YouTube key, pull feeds, overlay):
	 * [text, tone], or null before anyone set any.
	 */
	function settings(s) {
		if (!s || !(s.config_seq > 0)) { return null; }
		var c = (s.status && s.status.config) || {};
		if (c.error) { return ['not applied: ' + c.error, 'bad']; }
		if (typeof c.applied_seq === 'number' && c.applied_seq >= s.config_seq) { return ['applied', 'ok']; }
		return ['changed here, not applied by the host yet', 'warn'];
	}

	/** True when a fresh report shows the broadcast live or standing by (replacing the YouTube key drops it briefly). */
	function onAir(s, elapsed) {
		var a = age(s, elapsed);
		var b = a !== null && a <= staleS(s) ? (s.status.broadcast || {}) : {};
		return b.state === 'live' || b.state === 'standby';
	}

	/**
	 * A pull feed's Readers cell: "1 of 2", "– " when the host can't count or
	 * its report is stale, "not on the host yet" until the host has the feed.
	 */
	function feedReaders(s, id, elapsed, max) {
		var a = age(s, elapsed);
		if (a === null || a > staleS(s)) { return '\u2013'; }
		var feeds = s.status.pull_feeds || [];
		for (var i = 0; i < feeds.length; i++) {
			if (feeds[i].id === id) {
				if (feeds[i].up === false) { return 'down'; }
				return typeof feeds[i].readers === 'number' ? feeds[i].readers + ' of ' + max : '\u2013';
			}
		}
		return 'not on the host yet';
	}

	/** The hand-made program feed's row: null while the host reports it off (or nothing). */
	function legacyFeed(s) {
		var pf = (s && s.status && s.status.program_feed) || {};
		return pf.enabled === true ? { readers: typeof pf.readers === 'number' ? String(pf.readers) : '\u2013' } : null;
	}

	/** What the Live confirmation says: the car and the YouTube live URL it will go out on. */
	function liveConfirm(s) {
		return 'Go LIVE for ' + s.car + '?\n\nThis starts the public broadcast' + (s.live_url ? ' at\n' + s.live_url : '. No YouTube watch link is set on the Stream page, so check the stream key first') + '.\n\nTests must never go out on the real broadcast.';
	}

	return { staleS: staleS, MODES: MODES, duration: duration, since: since, age: age, pending: pending, light: light, rows: rows, liveConfirm: liveConfirm,
		settings: settings, onAir: onAir, feedReaders: feedReaders, legacyFeed: legacyFeed,
		warn: warn, value: value, ago: ago, sentinelSummary: sentinelSummary, startLine: startLine, applyChanges: applyChanges, applyRisk: applyRisk };
}));
