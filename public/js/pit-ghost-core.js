/*
 * pit-ghost-core.js — the sums behind the Pit ghost window's pictures (no
 * page, no network; tests/pit-ghost-core.test.js). The numbers themselves
 * (where a stop would put us) are field-race.js's ghost(); this lays them out.
 *
 * The class strip: every car in class is a point on a time axis, our car at 0,
 * a car ahead at a negative number of seconds and one behind at a positive
 * one, and our ghost (where we would rejoin after the stop) at the pit loss.
 * stripRow() turns one row of those into positions along the strip.
 *
 * The track ghost: where on the lap we would be now had we stopped pitLoss
 * seconds ago, as a fraction of the lap (0 is the start/finish line).
 * Taken from our own recent GPS fractions when they reach back that far (the
 * trail: what our car really did), else from the lap fraction less the loss
 * over our green pace (pace: the car at an even speed, so it is a little off
 * through the slow and fast parts of the lap).
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.RWPitGhost = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var DEFAULTS = {
		ahead: 6,           // cars shown ahead of us
		beyond: 6,          // cars shown behind the ghost
		maxBehind: 16,      // most cars shown behind us
		minShare: 0.045,    // cars closer than this share of the strip are pushed apart
		capS: 40,           // a gap longer than this is drawn as this long, with a break mark
		minLaps: 0.03,      // movement in the trail that settles which way the car drives
		trailKeepMs: 300000,
		trailFreshMs: 8000  // the trail's newest sample must be this recent to stand for "now"
	};
	function opt(o, k) { return o && o[k] !== undefined ? o[k] : DEFAULTS[k]; }

	// ── Class strip ─────────────────────────────────────────────────────────

	/**
	 * One row of the strip. rel: the class's other cars, [{ car, gapMs }]
	 * (gapMs > 0 behind us, < 0 ahead; field-race.js ghost().now.rel).
	 * lossMs: the green pit loss. due: { car: stop loss ms } for the cars to
	 * be shown as having stopped already (their gap grows by it, and each
	 * carries due = true); with `moved` false they are marked but not moved.
	 * Returns { items, place, hiddenAhead, hiddenBehind, span }:
	 *   items: left to right (ahead first) { kind: 'car'|'us'|'ghost', car, t (s), due, x (0..1, by time with long
	 *          gaps shortened), broken (a long gap was shortened just before it) }
	 *   place: the ghost's class place (1 + the cars at or ahead of it)
	 *   span: seconds the strip's width stands for (after shortening and spreading)
	 */
	function stripRow(rel, lossMs, due, moved, o) {
		var cars = (rel || []).map(function (r) {
			var d = due && due[String(r.car)] !== undefined ? due[String(r.car)] : null;
			return { kind: 'car', car: String(r.car), t: (r.gapMs + (d !== null && moved ? d : 0)) / 1000, due: d !== null };
		}).sort(function (a, b) { return a.t - b.t; });
		var lossS = lossMs / 1000;
		var place = 1 + cars.filter(function (c) { return c.t <= lossS; }).length;
		var ahead = cars.filter(function (c) { return c.t < 0; });
		var behind = cars.filter(function (c) { return c.t >= 0; });
		var nGhost = behind.filter(function (c) { return c.t <= lossS; }).length;
		var keepBehind = Math.min(nGhost + opt(o, 'beyond'), opt(o, 'maxBehind'));
		var hiddenAhead = Math.max(ahead.length - opt(o, 'ahead'), 0);
		var hiddenBehind = Math.max(behind.length - keepBehind, 0);
		var items = ahead.slice(hiddenAhead).concat([{ kind: 'us', car: '', t: 0, due: false }], behind.slice(0, nGhost), [{ kind: 'ghost', car: '', t: lossS, due: false }], behind.slice(nGhost, keepBehind));
		// Ties put the ghost after a car at exactly its time (that car is ahead of it).
		// Positions follow the time gaps; a long gap is shortened, and cars closer than a dot's width are pushed apart so each can be read.
		var cap = opt(o, 'capS'), gaps = [], prev = null, total = 0;
		items.forEach(function (it, i) {
			it.broken = false;
			var d = prev === null ? 0 : it.t - prev;
			if (d > cap) { d = cap; it.broken = true; }
			gaps.push(d);
			total += d;
			prev = it.t;
		});
		var minD = total * opt(o, 'minShare'), x = 0;
		items.forEach(function (it, i) {
			if (i) { x += Math.max(gaps[i], minD); }
			it.x = x;
		});
		var span = x;
		items.forEach(function (it) { it.x = span > 0 ? it.x / span : 0.5; });
		return { items: items, place: place, hiddenAhead: hiddenAhead, hiddenBehind: hiddenBehind, span: span };
	}

	/**
	 * The strip's two rows from field-race.js ghost(): "now" (the class as it
	 * runs, due cars marked) and "after" (the due cars moved back by their
	 * stop loss), or after null when no one is due. g: { now: { rel }, afterDue: { lossMs } }.
	 */
	function strip(g, lossMs, o) {
		if (!g || !g.now || !g.now.rel) { return null; }
		var due = g.afterDue && g.afterDue.lossMs ? g.afterDue.lossMs : null;
		return { now: stripRow(g.now.rel, lossMs, due, false, o), after: due ? stripRow(g.now.rel, lossMs, due, true, o) : null };
	}

	/**
	 * Staggered label rows so neighbours' labels don't overlap: xs ascending
	 * (0..1), minSep the label width as a share of the strip. Returns a lane
	 * number (0, 1, …) for each, at most `lanes`.
	 */
	function lanes(xs, minSep, max) {
		var last = [], out = [];
		xs.forEach(function (x) {
			var l = 0;
			while (l < (max || 3) - 1 && last[l] !== undefined && x - last[l] < minSep) { l++; }
			last[l] = x;
			out.push(l);
		});
		return out;
	}

	// ── Track ghost ─────────────────────────────────────────────────────────

	function wrap(f) { return f - Math.floor(f); }

	/**
	 * Add a sample to our GPS trail: { t (ms), frac (0..1), prog (laps run, not
	 * wrapped) }. prog follows the fraction round the line (a small step
	 * either way, never a jump of a lap), so the trail can be read across it.
	 * Returns the trail (a new array when a sample was added); samples
	 * older than trailKeepMs go.
	 */
	function pushTrail(trail, t, frac, o) {
		var tr = trail || [];
		var last = tr[tr.length - 1];
		if (last && t <= last.t) { return tr; }
		var prog = 0;
		if (last) {
			var d = wrap(frac - last.frac + 0.5) - 0.5;   // -0.5 .. 0.5
			prog = last.prog + d;
		}
		var keep = t - opt(o, 'trailKeepMs');
		return tr.filter(function (s) { return s.t >= keep; }).concat([{ t: t, frac: wrap(frac), prog: prog }]);
	}

	/**
	 * Which way round the outline the car drives: 1 when its fraction grows
	 * (the outline is in driving order), -1 when it shrinks, null while the trail
	 * holds less than minLaps of movement. Read from the car's own fixes, never assumed.
	 */
	function direction(trail, o) {
		var tr = trail || [];
		if (tr.length < 2) { return null; }
		var net = tr[tr.length - 1].prog - tr[0].prog;
		return Math.abs(net) >= opt(o, 'minLaps') ? (net > 0 ? 1 : -1) : null;
	}

	/**
	 * Where our car would be now had it stopped lossMs ago.
	 * in: { ourFrac, nowMs, lossMs, paceMs (our green lap, or null), trail }.
	 * Returns { frac, laps, method: 'trail'|'pace', dir, dirKnown } or null (no fraction, no
	 * loss, or neither a trail reaching back nor a pace). laps: how far back
	 * along the lap the ghost is, in laps, less than 1. dir: 1 when the outline's
	 * order is the driving order, -1 when it runs against it (from direction());
	 * with the trail too short to tell, 1 and dirKnown false.
	 */
	function ghostFrac(inp, o) {
		if (!inp || typeof inp.ourFrac !== 'number' || !isFinite(inp.ourFrac) || !(inp.lossMs > 0)) { return null; }
		var tr = inp.trail || [];
		var dir = direction(tr, o);
		var target = inp.nowMs - inp.lossMs;
		var last = tr[tr.length - 1];
		if (tr.length >= 2 && tr[0].t <= target && last.t >= inp.nowMs - opt(o, 'trailFreshMs')) {
			var i = tr.length - 1;
			while (i > 0 && tr[i - 1].t > target) { i--; }
			// target lies in [tr[i-1].t, tr[i].t] (or at tr[0])
			var a = tr[Math.max(i - 1, 0)], b = tr[i];
			var k = b.t > a.t ? (target - a.t) / (b.t - a.t) : 0;
			var progAt = a.prog + (b.prog - a.prog) * Math.min(Math.max(k, 0), 1);
			var laps = Math.min(Math.abs(last.prog - progAt), 0.999);
			// prog is the fraction unwrapped from the first sample's: its offset to the fraction is the same all along.
			var d = dir === null ? 1 : dir;
			return { frac: wrap(last.frac - (last.prog - progAt)), laps: laps, method: 'trail', dir: d, dirKnown: dir !== null };
		}
		if (!(inp.paceMs > 0)) { return null; }
		var span = Math.min(inp.lossMs / inp.paceMs, 0.999);
		var d2 = dir === null ? 1 : dir;
		return { frac: wrap(inp.ourFrac - d2 * span), laps: span, method: 'pace', dir: d2, dirKnown: dir !== null };
	}

	/** Mirrors a fraction when the outline runs against the driving direction, so "behind" is always "lower". */
	function mirror(f, dir) { return dir < 0 ? wrap(-f) : f; }

	/**
	 * The arc a stop costs, from the ghost to the car, as a stretch of the outline in its own
	 * order: { from, to } fractions (TrackMapCore.stretch draws it), whole: the ghost a full
	 * lap back (from == to is then the whole lap, not none of it), usLast: the car is at the `to`
	 * end (else the `from` end). dir: the driving direction.
	 */
	function arcEnds(ghost, ourFrac, dir, laps) {
		var fwd = (dir || 1) > 0;
		return { from: fwd ? ghost : ourFrac, to: fwd ? ourFrac : ghost, whole: laps >= 1, usLast: fwd };
	}

	/**
	 * Cars on the arc from the ghost up to us (those that would pass us if we
	 * stopped): cars [{ car, frac }], ours excluded by the caller.
	 * Sorted from us backwards, nearest first.
	 */
	function carsBetween(ourFrac, ghost, cars, dir) {
		var d = dir || 1, o = mirror(ourFrac, d), g = mirror(ghost, d);
		var span = wrap(o - g);
		return (cars || []).map(function (c) { return { car: c.car, back: wrap(o - mirror(c.frac, d)) }; })
			.filter(function (c) { return c.back > 0 && c.back <= span; })
			.sort(function (a, b) { return a.back - b.back; })
			.map(function (c) { return c.car; });
	}

	return { DEFAULTS: DEFAULTS, direction: direction, stripRow: stripRow, strip: strip, lanes: lanes, pushTrail: pushTrail, ghostFrac: ghostFrac, arcEnds: arcEnds, carsBetween: carsBetween, wrap: wrap };
}));
