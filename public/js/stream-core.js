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

	/** The light: {state, word, on, pending}. */
	function light(s, elapsed, nowMs) {
		var a = age(s, elapsed);
		var out = { state: 'stale', word: 'no host', on: false, pending: pending(s) };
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
			out.push(['Pull feed', pf.enabled ? 'on, ' + (typeof pf.readers === 'number' ? pf.readers + (pf.readers === 1 ? ' reader' : ' readers') : '\u2013 readers') : 'off', '']);
		}
		return out;
	}

	/** What the Live confirmation says: the car and the YouTube live URL it will go out on. */
	function liveConfirm(s) {
		return 'Go LIVE for ' + s.car + '?\n\nThis starts the public broadcast' + (s.live_url ? ' at\n' + s.live_url : '. No YouTube live URL is set on the car, so check the stream key on the host first') + '.\n\nTests must never go out on the real broadcast.';
	}

	return { staleS: staleS, MODES: MODES, duration: duration, since: since, age: age, pending: pending, light: light, rows: rows, liveConfirm: liveConfirm };
}));
