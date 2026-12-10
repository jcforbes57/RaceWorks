/*
 * rw-time.js: how the app writes and reads times, in one place. Standalone, so the overlay, the live page and
 * the map load it without the engine. Server twin: Core\Time (duration, parseDuration); tests/fixtures/durations.json
 * holds the answers both must give.
 *
 *   lap(ms, decimals, withHours)  "1:35.500", "0:59.5", "1:00:03.250": a lap, always m:ss.d, rounded before it is split
 *   clock(ms)                     "7:53:50": a countdown or a time of day, seconds cut off
 *   hm(ms)                        "3:07": hours and minutes, rounded to the minute
 *   elapsed(ms)                   "1:23:05", "1:05" under an hour: how long something has run, seconds cut off
 *   age(seconds, short)           "35 s", "4 min", "2 h" (short: "35s", "4m", "2h"): how long ago; '' when unknown
 *   signed(seconds, decimals)     "+2.3", "−0.4", "0.0": a difference in seconds
 *   gap(ms, {decimals, signed})   "+2.3" under a minute, "+1:15.2" over; zero is "0.0"
 *   gapText(ms, laps, signed)     "3 laps", "2 laps", "1 lap", else gap; "—" when neither is known
 *   split(ms, decimals)           "34.512" under a minute, "1:02.341" from one
 *   parse(text)                   "-1:05.2", "1:02:03", phone-pad "1.35.5" -> ms, or null
 *   hms(text)                     "01:02:03" (h:mm:ss only) -> ms, or null
 *   utcMs(text)                   "2026-12-06 14:00:00.250" (UTC, with or without a zone) -> ms, or null
 *   pad(n, width)
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.RWTime = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var MINUS = '−';

	function pad(n, w) {
		var s = String(Math.abs(Math.trunc(n)));
		while (s.length < (w === undefined ? 2 : w)) { s = '0' + s; }
		return s;
	}

	function usable(v) { return v !== null && v !== undefined && v !== '' && isFinite(v); }

	/** ms rounded to the precision that will be shown, so that 59.96 s at one decimal is 60.0 and then 1:00.0. */
	function rounded(ms, decimals) {
		var step = decimals >= 3 ? 1 : Math.pow(10, 3 - decimals);
		return Math.round(Math.abs(ms) / step) * step;
	}

	function secondsText(t, decimals) {
		var s = (t % 60000) / 1000;
		return (s < 10 ? '0' : '') + (decimals > 0 ? s.toFixed(decimals) : String(Math.floor(s)));
	}

	function lap(ms, decimals, withHours) {
		if (!usable(ms)) { return ''; }
		var d = decimals === undefined ? 3 : decimals;
		var t = rounded(ms, d);
		var sign = ms < 0 && t > 0 ? '-' : '';
		var h = Math.floor(t / 3600000), m = Math.floor(t % 3600000 / 60000);
		return sign + (withHours || h > 0 ? h + ':' + pad(m) + ':' : m + ':') + secondsText(t, d);
	}

	function clock(ms) {
		if (!usable(ms)) { return ''; }
		var s = Math.floor(Math.abs(ms) / 1000);
		return (ms < 0 && s > 0 ? '-' : '') + Math.floor(s / 3600) + ':' + pad(Math.floor(s % 3600 / 60)) + ':' + pad(s % 60);
	}

	function hm(ms) {
		if (!usable(ms)) { return ''; }
		var m = Math.round(ms / 60000);
		return Math.floor(m / 60) + ':' + pad(m % 60);
	}

	function elapsed(ms) {
		var s = usable(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
		var h = Math.floor(s / 3600);
		return (h ? h + ':' + pad(Math.floor(s % 3600 / 60)) : String(Math.floor(s / 60))) + ':' + pad(s % 60);
	}

	function age(seconds, short) {
		if (!usable(seconds)) { return ''; }
		var s = Math.max(0, seconds);
		var n = s < 90 ? Math.round(s) : (s < 5400 ? Math.round(s / 60) : Math.round(s / 3600));
		var unit = s < 90 ? ['s', ' s'] : (s < 5400 ? ['m', ' min'] : ['h', ' h']);
		return n + unit[short ? 0 : 1];
	}

	function signed(seconds, decimals) {
		if (!usable(seconds)) { return ''; }
		var d = decimals === undefined ? 1 : decimals;
		var text = Math.abs(seconds).toFixed(d);
		return Number(text) === 0 ? (0).toFixed(d) : (seconds < 0 ? MINUS : '+') + text;
	}

	function gap(ms, o) {
		if (!usable(ms)) { return ''; }
		var d = o && o.decimals !== undefined ? o.decimals : 1;
		var withSign = !o || o.signed !== false;
		var t = rounded(ms, d);
		if (t === 0) { return (0).toFixed(d); }
		var sign = withSign ? (ms < 0 ? MINUS : '+') : '';
		return sign + (t < 60000 ? (t / 1000).toFixed(d) : lap(t, d));
	}

	function gapText(ms, laps, withSign) {
		var n = Math.abs(Number(laps) || 0);
		if (n) { return n + (n === 1 ? ' lap' : ' laps'); }
		return usable(ms) ? gap(ms, { signed: withSign !== false }) : '—';
	}

	function split(ms, decimals) {
		if (!usable(ms)) { return ''; }
		var d = decimals === undefined ? 3 : decimals;
		return rounded(ms, d) < 60000 ? (rounded(ms, d) / 1000).toFixed(d) : lap(ms, d);
	}

	/** Phone pads have no colon: with two or more dots or commas, all but the last are colons ("1.35.500"); one is the decimal point. */
	function normalise(t) {
		t = t.replace(/,/g, '.');
		var parts = t.split('.');
		return t.indexOf(':') === -1 && parts.length >= 3 ? parts.slice(0, -1).join(':') + '.' + parts[parts.length - 1] : t;
	}

	function parse(text) {
		var t = normalise(String(text === undefined || text === null ? '' : text).trim());
		var m = /^(-)?(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(t);
		if (!m) { return null; }
		var hours = 0, minutes = 0;
		if (m[3] !== undefined) { hours = Number(m[2]); minutes = Number(m[3]); } else if (m[2] !== undefined) { minutes = Number(m[2]); }
		var ms = Math.round((hours * 3600 + minutes * 60 + Number(m[4])) * 1000);
		return m[1] ? -ms : ms;
	}

	function hms(text) {
		var m = /^\s*(\d+):(\d{1,2}):(\d{1,2})(?:\.\d+)?\s*$/.exec(text || '');
		return m ? ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 : null;
	}

	function utcMs(text) {
		if (text === undefined || text === null || text === '') { return null; }
		var s = String(text);
		var ms = Date.parse(s.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'));
		return isFinite(ms) ? ms : null;
	}

	return { pad: pad, lap: lap, clock: clock, hm: hm, elapsed: elapsed, age: age, signed: signed, gap: gap, gapText: gapText, split: split, parse: parse, hms: hms, utcMs: utcMs };
}));
