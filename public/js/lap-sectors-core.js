/*
 * lap-sectors-core.js — the sums behind the run sheet's sector timeline (no
 * page, no network), so they can be tested on their own
 * (tests/lap-sectors.test.js). Used by public/js/lap-sectors.js.
 *
 * The track's sector boundaries are fractions of the lap by distance
 * (src/TrackSectors.php; the start/finish line is the implicit first one, so N
 * boundaries make N+1 sectors). The car's GPS fixes are projected onto the
 * outline (track-map-core.js) and fed to a tracker, which times each
 * boundary crossing by interpolating between the two fixes either side of it.
 * A sector's split is the time between its two crossings, so every split and
 * the lap total come from the same GPS clock, whatever Race Monitor says.
 *
 * A lap is kept only when the tracker saw all of it: it joined the lap at the
 * line and every boundary was crossed in order. A sector is coloured as it
 * completes, against our own green laps this race (a stint change does not
 * reset them):
 *   purple  faster than that sector in every earlier green lap (our best),
 *   green   within USUAL_BAND of the median of our green laps' sector,
 *   amber   slower than that.
 * Only green laps count: one run under a caution or a red, an out-lap, or a lap
 * far slower than our usual (an in-lap) neither sets a best nor enters the
 * median, and its own sectors are left uncoloured. With fewer than MIN_LAPS
 * earlier green laps nothing is coloured.
 *
 * mode() says whether the bar can be drawn by distance at all; anything it
 * refuses leaves the time-based bar as it always was.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.LapSectors = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	/** A GPS fix older than this (at the time of drawing) is not where the car is: use the time-based bar. */
	var FIX_FRESH_MS = 10000;
	/** A fix this far from the outline is not on the track (paddock, another circuit). */
	var OFF_TRACK_M = 150;
	/** A fix this far behind the last (as a fraction of the lap) is noise, not the car going backwards. */
	var JITTER = 0.02;
	/** Fixes further apart than this are a hole (link down, tab hidden): the lap in progress is not timed through it. */
	var MAX_FIX_GAP_MS = 5000;
	/** Laps kept for the median. */
	var MAX_LAPS = 60;
	/** A sector within this share above the median of our green laps' is on our usual pace. */
	var USUAL_BAND = 0.015;
	/** Earlier green laps needed before a sector is coloured. */
	var MIN_LAPS = 2;
	/** A lap this much slower than the median green lap is not a green racing lap (pit in-lap, a spin). */
	var SLOW_LAP = 0.10;

	function median(xs) {
		var a = xs.slice().sort(function (x, y) { return x - y; }), m = a.length >> 1;
		return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null;
	}

	/** Boundary fractions in lap order, keeping only those strictly inside the lap, one per value. */
	function cleanFracs(fracs) {
		var out = (fracs || []).filter(function (f) { return typeof f === 'number' && isFinite(f) && f > 0 && f < 1; })
			.sort(function (a, b) { return a - b; });
		return out.filter(function (f, i) { return i === 0 || f !== out[i - 1]; });
	}

	/** The sectors as [{ n, start, end }] fractions of the lap, from the line round to the line. */
	function sectorEdges(fracs) {
		var f = cleanFracs(fracs), edges = [0].concat(f, [1]), out = [];
		for (var i = 0; i < edges.length - 1; i++) { out.push({ n: i + 1, start: edges[i], end: edges[i + 1] }); }
		return out;
	}

	/**
	 * Whether the lap timeline can be drawn by distance now, and if not why not:
	 * 'off' (the layout choice is off), 'no-sectors' (the track has no boundaries),
	 * 'no-outline', 'no-gps' (no fix), 'stale' (the fix is old), 'off-track' (the fix is nowhere near the outline).
	 * o: { on, boundaries (count), hasOutline, fix: { utc } | null, nowMs, offsetM }
	 */
	function mode(o) {
		var reason = null;
		if (!o.on) { reason = 'off'; }
		else if (!(o.boundaries > 0)) { reason = 'no-sectors'; }
		else if (!o.hasOutline) { reason = 'no-outline'; }
		else if (!o.fix || !(o.fix.utc > 0)) { reason = 'no-gps'; }
		else if (o.nowMs - o.fix.utc > FIX_FRESH_MS) { reason = 'stale'; }
		else if (o.offsetM > OFF_TRACK_M) { reason = 'off-track'; }
		return { mode: reason ? 'time' : 'sectors', reason: reason };
	}

	/**
	 * Where the car is on the lap now, as a fraction by distance: the fix
	 * projected onto the outline and moved on by its speed over its age (as
	 * the track map does). T is TrackMapCore, track its built outline.
	 * fix: { lat, lon, utc, speed_mps }. Returns { frac, offsetM }.
	 */
	function progress(T, track, fix, nowMs) {
		var xy = T.toXY(track, fix.lat, fix.lon);
		var p = T.project(track, xy[0], xy[1]);
		var age = Math.min(Math.max(nowMs - fix.utc, 0), T.DEAD_RECKON_MAX_MS);
		var frac = fix.speed_mps > 0 ? (p.frac + fix.speed_mps * age / 1000 / track.length) % 1 : p.frac;
		return { frac: frac, offsetM: p.offset };
	}

	function createTracker(boundaryFracs) {
		var fracs = cleanFracs(boundaryFracs);
		var n = fracs.length;
		var last = null;           // { frac, utc } of the previous fix
		var cur = fresh(null);     // the lap in progress
		var laps = [];             // our green laps this race, for the median: { totalMs, splits }
		var secBest = [];          // the fastest split in each sector over all of them
		var lastLap = null;

		function fresh(startMs) { return { startMs: startMs, cross: [], valid: startMs !== null, green: true }; }

		/** Time at which the car passed `at` on the unwrapped axis, between fix a (frac fa) and b (frac fb, unwrapped). */
		function lerp(a, fa, b, fb, at) { return fb === fa ? b : a + (at - fa) / (fb - fa) * (b - a); }

		function crossBoundaries(from, to, a, b) {
			// Boundaries passed going from fraction `from` to `to` (past 1 once unwrapped), in order only.
			while (cur.cross.length < n) {
				var i = cur.cross.length, at = fracs[i];
				if (!(from < at && at <= to)) { break; }
				cur.cross.push(lerp(a.utc, from, b.utc, to, at));
			}
		}

		/** Our usual and best in each sector from the green laps so far, or null with too few. */
		function usual() {
			if (laps.length < MIN_LAPS) { return null; }
			var med = [];
			for (var i = 0; i <= n; i++) { med.push(median(laps.map(function (l) { return l.splits[i]; }))); }
			return { medians: med, bests: secBest.slice(), laps: laps.length };
		}

		/** A split against our usual: { deltaMs (to the median), cls }; nothing for a lap that is not green or with too few laps to go by. */
		function rate(ref, i, splitMs, green) {
			if (!ref || !green || splitMs === null) { return { deltaMs: null, cls: '' }; }
			var med = ref.medians[i];
			return { deltaMs: splitMs - med, cls: splitMs < ref.bests[i] ? 'purple' : (splitMs <= med * (1 + USUAL_BAND) ? 'green' : 'amber') };
		}

		function finishLap(tFinish) {
			if (cur.valid && cur.startMs !== null && cur.cross.length === n) {
				var edges = [cur.startMs].concat(cur.cross, [tFinish]), splits = [], ref = usual(), totalMs = tFinish - cur.startMs;
				for (var i = 0; i < edges.length - 1; i++) { splits.push(edges[i + 1] - edges[i]); }
				var green = cur.green && (!laps.length || totalMs <= median(laps.map(function (l) { return l.totalMs; })) * (1 + SLOW_LAP));
				lastLap = { totalMs: totalMs, splits: splits, green: green, rated: splits.map(function (ms, k) { return rate(ref, k, ms, green); }) };
				if (green) {
					laps.push(lastLap);
					if (laps.length > MAX_LAPS) { laps.shift(); }
					splits.forEach(function (ms, k) { if (secBest[k] === undefined || ms < secBest[k]) { secBest[k] = ms; } });
				}
			}
			cur = fresh(tFinish);
		}

		/** A fix's place on the lap (fraction 0..1 by distance) and time (ms), oldest first; one with a time no later than the last is ignored. */
		function feed(frac, utc) {
			if (!(utc > 0) || !isFinite(frac)) { return; }
			var b = { frac: frac, utc: utc };
			if (!last) { last = b; return; }
			if (utc <= last.utc) { return; }
			var a = last, d = frac - a.frac;
			last = b;
			if (utc - a.utc > MAX_FIX_GAP_MS) {
				cur.valid = false;
				if (d < -0.5) { cur = fresh(null); }
			} else if (d >= 0 && d < 0.5) {
				crossBoundaries(a.frac, frac, a, b);
			} else if (d < -0.5) {
				// Through the line: the rest of the lap, the line itself, then the start of the next.
				crossBoundaries(a.frac, frac + 1, a, b);
				var tLine = lerp(a.utc, a.frac, b.utc, frac + 1, 1);
				finishLap(tLine);
				while (cur.cross.length < n && fracs[cur.cross.length] <= frac) {
					cur.cross.push(lerp(tLine, 0, b.utc, frac, fracs[cur.cross.length]));
				}
			} else if (d < 0 && d > -JITTER) {
				// GPS noise on a slow or stopped car: no crossing, nothing lost.
			} else {
				cur.valid = false;   // a jump (off, pit, GPS glitch): this lap's times can't be trusted
			}
		}

		function split(i) {
			var from = i === 0 ? cur.startMs : cur.cross[i - 1];
			return cur.startMs !== null && cur.valid && cur.cross[i] !== undefined && from !== undefined && from !== null ? cur.cross[i] - from : null;
		}

		/** What to draw now: each sector's state, split and colour against our usual, and the lap so far. */
		function view(nowMs) {
			var ref = usual();
			var sectors = sectorEdges(fracs).map(function (e, i) {
				var done = i < cur.cross.length, s = { n: e.n, start: e.start, end: e.end, state: done ? 'done' : (i === cur.cross.length ? 'current' : 'ahead'), splitMs: null, deltaMs: null, cls: '', elapsedMs: null };
				if (done) {
					s.splitMs = split(i);
					var r = rate(ref, i, s.splitMs, cur.green);
					s.deltaMs = r.deltaMs;
					s.cls = r.cls;
				} else if (s.state === 'current' && cur.startMs !== null && cur.valid) {
					s.elapsedMs = Math.max(0, nowMs - (i === 0 ? cur.startMs : cur.cross[i - 1]));
				}
				return s;
			});
			return { sectors: sectors, startMs: cur.startMs, crossings: cur.cross.slice(), valid: cur.valid, lapMs: cur.startMs !== null && cur.valid ? Math.max(0, nowMs - cur.startMs) : null, usual: ref, green: cur.green, lastLap: lastLap, laps: laps.length };
		}

		/**
		 * The conditions the lap in progress is running under, any number of times: a flag group other than 'green', or an
		 * out-lap (pit), keeps the lap from setting a best or entering the median.
		 */
		function mark(group, pit) {
			if ((group && group !== 'green') || pit) { cur.green = false; }
		}

		return { feed: feed, view: view, mark: mark, laps: function () { return laps.slice(); }, lastLap: function () { return lastLap; } };
	}

	/**
	 * What the lap a time falls in was run under: { group, pit }. spec.laps are the sheet's completed laps, oldest first:
	 * { endMs, group (the flag it ran under: green|yellow|red|black|pace), pit (it was an out-lap) }; spec.current is the
	 * lap in progress. A time after the last lap's end is in the current lap.
	 */
	function markAt(spec, utc) {
		var laps = (spec && spec.laps) || [];
		for (var i = 0; i < laps.length; i++) {
			if (utc <= laps[i].endMs) { return laps[i]; }
		}
		return (spec && spec.current) || { group: 'green', pit: false };
	}

	/**
	 * Feed a stored run of fixes ({ frac, utc }, oldest first) to a tracker as if it had watched them live: each fix is
	 * fed, then the lap in progress is told what it is running under, as the lap clock does on every tick. This is how a
	 * reloaded page rebuilds the green laps, usual and best sector times it would have kept had it stayed open.
	 */
	function replay(tracker, fixes, spec) {
		(fixes || []).forEach(function (f) {
			tracker.feed(f.frac, f.utc);
			var m = markAt(spec, f.utc);
			tracker.mark(m.group, m.pit);
		});
	}

	/**
	 * The corners to tick on the lap bar, in lap order: [{ number, name, frac, confirmed, predicted, label, title }].
	 * `label` says whether the number is written beside the tick: walking round the lap, a
	 * label is dropped when it would sit within minGap (a fraction of the lap, the width a
	 * label needs over the bar's width) of the one before it that is shown, so crowded
	 * stretches keep every other label or so and the title (full number, name, state) is
	 * always there on hover. Fractions outside (0, 1) and repeats of a number are ignored.
	 */
	function cornerTicks(corners, minGap) {
		var seen = {}, list = (corners || []).filter(function (c) {
			if (!c || typeof c.frac !== 'number' || !isFinite(c.frac) || c.frac < 0 || c.frac >= 1 || seen[c.number]) { return false; }
			seen[c.number] = true;
			return true;
		}).sort(function (a, b) { return a.frac - b.frac; });
		var last = -Infinity;
		return list.map(function (c) {
			var label = c.frac - last >= (minGap || 0);
			if (label) { last = c.frac; }
			return {
				number: c.number, name: c.name || null, frac: c.frac, confirmed: !!c.confirmed, predicted: !!c.predicted, label: label,
				title: 'Turn ' + c.number + (c.name ? ' · ' + c.name : '') + (c.confirmed ? '' : c.predicted ? ' (suggested from the track outline)' : ' (not confirmed)')
			};
		});
	}

	/** A prediction older than this says nothing (the logger leaves PredTime out of some samples, so it can be several seconds behind) about the lap now. */
	var PRED_FRESH_MS = 8000;
	/** The predicted lap within this of the expected one counts as on pace (no flicker round the line). */
	var PACE_BAND_MS = 300;
	/**
	 * How the lap so far is going, for the lap clock's fill: 'best' (the predicted lap would beat our best lap this race),
	 * 'ahead' (on or ahead of the expected lap), 'slow' (more than the band behind it) or 'none' (nothing to judge by:
	 * no prediction, a stale one, no expected lap, a red or black flag). The expected lap is the clock's own figure for
	 * the flag showing, so under a caution the comparison is with the caution lap. A best lap only counts under green.
	 * in: { predictedMs, predictedUtc, nowMs, expectedMs, bestMs, group: 'green'|'yellow'|'red'|'black'|'pace' }
	 */
	function paceTone(x) {
		if (!x || !(x.predictedMs > 0) || !(x.expectedMs > 0) || !(x.predictedUtc > 0)) { return 'none'; }
		if (!(x.nowMs - x.predictedUtc <= PRED_FRESH_MS) || x.nowMs < x.predictedUtc - PRED_FRESH_MS) { return 'none'; }
		if (x.group === 'red' || x.group === 'black' || x.group === 'pace') { return 'none'; }
		if (x.group === 'green' && x.bestMs > 0 && x.predictedMs < x.bestMs) { return 'best'; }
		return x.predictedMs - x.expectedMs <= PACE_BAND_MS ? 'ahead' : 'slow';
	}

	function pad(n, w) { return ('000' + n).slice(-w); }
	/** A sector time: 34.512, or 1:02.341 from a minute. */
	function fmtSplit(ms) {
		if (ms === null || ms === undefined || !isFinite(ms)) { return '–'; }
		var t = Math.round(ms), m = Math.floor(t / 60000), s = Math.floor(t % 60000 / 1000);
		return m > 0 ? m + ':' + pad(s, 2) + '.' + pad(t % 1000, 3) : s + '.' + pad(t % 1000, 3);
	}
	/** A difference: +0.123 or −0.123 (a real minus sign). */
	function fmtDelta(ms) {
		if (ms === null || ms === undefined || !isFinite(ms)) { return ''; }
		var t = Math.round(Math.abs(ms)), m = Math.floor(t / 60000), s = Math.floor(t % 60000 / 1000);
		return (ms < 0 ? '−' : '+') + (m > 0 ? m + ':' + pad(s, 2) : s) + '.' + pad(t % 1000, 3);
	}

	return {
		FIX_FRESH_MS: FIX_FRESH_MS, MAX_FIX_GAP_MS: MAX_FIX_GAP_MS, OFF_TRACK_M: OFF_TRACK_M, MAX_LAPS: MAX_LAPS, USUAL_BAND: USUAL_BAND, MIN_LAPS: MIN_LAPS, SLOW_LAP: SLOW_LAP,
		cleanFracs: cleanFracs, markAt: markAt, replay: replay, sectorEdges: sectorEdges, cornerTicks: cornerTicks, mode: mode, progress: progress, createTracker: createTracker, fmtSplit: fmtSplit, fmtDelta: fmtDelta, paceTone: paceTone, PACE_BAND_MS: PACE_BAND_MS, PRED_FRESH_MS: PRED_FRESH_MS
	};
}));
