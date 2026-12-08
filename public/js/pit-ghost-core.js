/*
 * pit-ghost-core.js — the sums behind the Pit ghost window's pictures (no
 * page, no network; tests/pit-ghost-core.test.js). The numbers themselves
 * (where a stop would put us) are field-race.js's ghost(); this lays them out.
 *
 * The class strip: every car in class is a point on a time axis, our car at 0,
 * a car ahead at a negative number of seconds and one behind at a positive
 * one, and a ghost for each action (where we would rejoin after that stop) at
 * its pit loss. layout() turns those into positions along the strip; verdict()
 * says which action is best.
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
		ahead: 4,           // cars shown ahead of us
		beyond: 2,          // cars shown behind the farthest ghost
		maxBehind: 16,      // most cars shown behind us
		minShare: 0.05,     // cars closer than this share of the strip are pushed apart
		minLaps: 0.03,      // movement in the trail that settles which way the car drives
		trailKeepMs: 300000,
		trailFreshMs: 8000  // the trail's newest sample must be this recent to stand for "now"
	};
	function opt(o, k) { return o && o[k] !== undefined ? o[k] : DEFAULTS[k]; }

	// ── Class strip ─────────────────────────────────────────────────────────

	/**
	 * The class laid along one time axis. rel: the class's other cars, [{ car, gapMs }]
	 * (gapMs > 0 behind us, < 0 ahead; field-race.js ghost().now.rel). ghosts: [{ id, lossMs }], one per
	 * action shown. due: { car: stop loss ms } for the cars due to stop soon.
	 * Returns { items, hiddenAhead, hiddenBehind, span }:
	 *   items: left to right (ahead first) { kind: 'car'|'us'|'ghost', car, id (a ghost's action), t (s),
	 *          x (0..1, by time, neighbours pushed apart so each can be read),
	 *          due (the car's stop loss in s, or null), afterX (where its stop drops it back to on this axis,
	 *          held at 1 when that is past the last car) }
	 * A ghost follows every car at or ahead of its time (as pitGhost counts them).
	 */
	function layout(rel, ghosts, due, o) {
		var gs = (ghosts || []).slice().sort(function (a, b) { return a.lossMs - b.lossMs; });
		var farS = gs.length ? gs[gs.length - 1].lossMs / 1000 : 0;
		var cars = (rel || []).map(function (r) {
			var d = due && due[String(r.car)] !== undefined ? due[String(r.car)] / 1000 : null;
			return { kind: 'car', car: String(r.car), t: r.gapMs / 1000, due: d };
		}).sort(function (a, b) { return a.t - b.t; });
		var ahead = cars.filter(function (c) { return c.t < 0; });
		var behind = cars.filter(function (c) { return c.t >= 0; });
		var within = behind.filter(function (c) { return c.t <= farS; }).length;
		var keepBehind = Math.min(within + opt(o, 'beyond'), opt(o, 'maxBehind'));
		var hiddenAhead = Math.max(ahead.length - opt(o, 'ahead'), 0);
		var hiddenBehind = Math.max(behind.length - keepBehind, 0);
		var items = ahead.slice(hiddenAhead).concat([{ kind: 'us', car: '', t: 0, due: null }], behind.slice(0, keepBehind));
		gs.forEach(function (g) {
			var t = g.lossMs / 1000, at = items.length;
			items.some(function (it, i) { if (it.t > t) { at = i; return true; } return false; });
			items.splice(at, 0, { kind: 'ghost', car: '', id: g.id, t: t, due: null });
		});
		var gaps = [], prev = null, total = 0;
		items.forEach(function (it) {
			var d = prev === null ? 0 : it.t - prev;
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
		// A time on the axis, from the cars' own spread.
		function xAt(t) {
			if (t <= items[0].t) { return items[0].x; }
			for (var i = 1; i < items.length; i++) {
				if (t <= items[i].t) {
					var a = items[i - 1], b = items[i];
					return b.t > a.t ? a.x + (b.x - a.x) * (t - a.t) / (b.t - a.t) : b.x;
				}
			}
			return 1;
		}
		items.forEach(function (it) { if (it.kind === 'car' && it.due !== null) { it.afterX = xAt(it.t + it.due); } });
		return { items: items, hiddenAhead: hiddenAhead, hiddenBehind: hiddenBehind, span: span };
	}

	/**
	 * The cars a stop of lossMs drops us behind: those now behind us (gapMs >= 0) that the ghost rejoins
	 * behind (gapMs <= lossMs), nearest first. Returns { cars: first `max` of them, more: how many are left out }.
	 */
	function dropsBehind(rel, lossMs, max) {
		var l = (rel || []).filter(function (r) { return r.gapMs >= 0 && r.gapMs <= lossMs; })
			.sort(function (a, b) { return a.gapMs - b.gapMs; }).map(function (r) { return String(r.car); });
		var m = max === undefined ? 3 : max;
		return { cars: l.slice(0, m), more: Math.max(l.length - m, 0) };
	}

	var WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

	/**
	 * Which of the shown actions is best. actions: [{ id, name, place }]; one with no place (the plan gave it
	 * no figure) is left out. "Best" is the smallest rejoin place, nothing else.
	 *   { kind: 'none' }                   nothing to compare
	 *   { kind: 'single', place, action }  one action: nothing to compare it with
	 *   { kind: 'wash', place }            every action rejoins in the same place: nothing is best
	 *   { kind: 'best', place, best: [ids] (all tied for best), vs: the action they are compared with
	 *     (Box now when it is not itself best, else the worst), gain: places better than it }
	 */
	function verdict(actions) {
		var a = (actions || []).filter(function (x) { return x && typeof x.place === 'number'; });
		if (!a.length) { return { kind: 'none' }; }
		if (a.length === 1) { return { kind: 'single', place: a[0].place, action: a[0] }; }
		var places = a.map(function (x) { return x.place; });
		var min = Math.min.apply(null, places), max = Math.max.apply(null, places);
		if (min === max) { return { kind: 'wash', place: min }; }
		var best = a.filter(function (x) { return x.place === min; });
		var now = a.filter(function (x) { return x.id === 'now' && x.place > min; })[0];
		var vs = now || a.filter(function (x) { return x.place === max; })[0];
		return { kind: 'best', place: min, best: best.map(function (x) { return x.id; }), names: best.map(function (x) { return x.name; }), vs: vs.name, gain: vs.place - min };
	}

	/** The verdict as the big line in the window. */
	function verdictText(v) {
		if (!v || v.kind === 'none') { return ''; }
		if (v.kind === 'single') { return v.action.name + ' \u2192 rejoin P' + v.place; }
		if (v.kind === 'wash') { return 'No difference: every option rejoins P' + v.place; }
		var low = function (n) { return n.charAt(0).toLowerCase() + n.slice(1); };
		var names = v.names.map(low), who = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
		return 'Best: ' + who + ' \u2192 P' + v.place + ' (' + (WORDS[v.gain] || v.gain) + ' better than ' + low(v.vs) + ')';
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

	// ── Actions ─────────────────────────────────────────────────────────────

	var ACTIONS = [
		{ id: 'now', label: 'Now', name: 'Box now' },
		{ id: 'yellow', label: 'Yellow', name: 'Box now under yellow' },
		{ id: 'laps', label: '+N laps', name: 'Box in N laps' },
		{ id: 'fuel', label: 'Fuel only', name: 'Fuel only' },
		{ id: 'full', label: 'Full fill', name: 'Full fill' }
	];
	var DEFAULT_ON = ['now', 'yellow', 'laps'];
	var DEFAULT_LAPS = 5;

	function posNum(v) { return typeof v === 'number' && isFinite(v) && v > 0; }
	function secs(ms) { return (Math.round(ms / 100) / 10) + ' s'; }

	/**
	 * The loss (ms) each action costs, with where it came from; an action the plan gives no figure for has
	 * lossMs null and a `why` saying what to set, never a made-up number. in: {
	 *   greenLossMs, greenNote (words for where the green loss came from),
	 *   cautionFactor (the plan's caution lap factor), cautionFromPlan (it is the plan's own, not the default),
	 *   pitLaneMs, minStopMs (the plan's, or null),
	 *   secsToFull (seconds to fill the tank from what is in it now, or null), secsToAdd (seconds to add what the finish needs, or null),
	 *   laps (N) }.
	 * Returns [{ id, label, name, lossMs, why, source, laps? }] in ACTIONS order.
	 */
	function actions(inp) {
		var i = inp || {}, n = i.laps > 0 ? Math.round(i.laps) : DEFAULT_LAPS;
		var green = posNum(i.greenLossMs) ? i.greenLossMs : null;
		var out = ACTIONS.map(function (a) { return { id: a.id, label: a.id === 'laps' ? '+' + n + ' laps' : a.label, name: a.id === 'laps' ? 'Box in ' + n + ' laps' : a.name, lossMs: null, why: null, source: null }; });
		var by = {};
		out.forEach(function (a) { by[a.id] = a; });
		by.now.lossMs = green;
		if (green === null) { by.now.why = 'Box now: set the pit loss in the plan.'; }
		else { by.now.source = 'pit loss ' + secs(green) + ': ' + (i.greenNote || 'the plan'); }
		if (green === null) {
			by.yellow.why = by.yellow.name + ': set the pit loss in the plan.'; by.laps.why = by.laps.name + ': set the pit loss in the plan.';
		} else {
			if (posNum(i.cautionFactor) && i.cautionFactor > 1) {
				by.yellow.lossMs = green / i.cautionFactor;
				by.yellow.source = 'pit loss ' + secs(by.yellow.lossMs) + ': the green loss (' + secs(green) + ') over the ' + (i.cautionFromPlan ? 'plan\u2019s' : 'default (the plan sets none)') + ' caution lap factor ' + i.cautionFactor + ', the field running at the caution pace';
			} else {
				by.yellow.why = by.yellow.name + ': set the caution lap factor in the plan.';
			}
			by.laps.lossMs = green;
			by.laps.laps = n;
			by.laps.source = 'pit loss ' + secs(green) + ': ' + (i.greenNote || 'the plan') + '; the field projected ' + n + ' laps by recent pace and due stops';
		}
		function stop(a, name, s) {
			if (!posNum(i.pitLaneMs)) { a.why = name + ': set the pit-lane time in the plan.'; return; }
			if (!posNum(s)) { a.why = name + ': set the stop time in the plan (full-fill seconds).'; return; }
			var ms = Math.max(s * 1000, posNum(i.minStopMs) ? i.minStopMs : 0);
			a.lossMs = i.pitLaneMs + ms;
			a.source = 'pit loss ' + secs(a.lossMs) + ': pit lane ' + secs(i.pitLaneMs) + ' + stop ' + secs(ms) + (ms > s * 1000 ? ' (the plan\u2019s minimum stop)' : ' (' + (a.id === 'fuel' ? 'fuel for the finish' : 'a fill from what is in the tank now') + ' at the plan\u2019s fill rate)') + '; tyres and driver change not in the plan, so not counted';
		}
		// A stop is drawn on the map where the car would be had it stopped that long ago, whichever lap it is made on:
		// the same loss gives the same place on the lap as on the strip.
		stop(by.fuel, 'Fuel only', posNum(i.secsToAdd) && posNum(i.secsToFull) ? Math.min(i.secsToAdd, i.secsToFull) : i.secsToAdd);
		stop(by.full, 'Full fill', i.secsToFull);
		out.forEach(function (a) { a.offsetMs = a.lossMs; });
		return out;
	}

	/** 1 + the cars in rel (gapMs > 0 behind us) at or ahead of a stop of lossMs; the ghost's class place. */
	function placeFor(rel, lossMs) {
		return 1 + (rel || []).filter(function (r) { return r.gapMs <= lossMs; }).length;
	}

	/**
	 * rel moved laps laps on: each rival's gap to us changes by laps x (its lap - ours), and a rival due
	 * to stop within those laps loses its stop. o: { laps, ourPaceMs, paceMs: { car: ms }, due: { car: { inLaps, lossMs } } }.
	 * A rival with no pace seen keeps its gap (counted in held). Returns { rel, held }.
	 */
	function project(rel, o) {
		var held = 0;
		var out = (rel || []).map(function (r) {
			var pace = o.paceMs && o.paceMs[r.car], d = o.due && o.due[r.car];
			var gap = r.gapMs;
			if (posNum(pace) && posNum(o.ourPaceMs)) { gap += o.laps * (pace - o.ourPaceMs); } else { held++; }
			if (d && d.inLaps <= o.laps && posNum(d.lossMs)) { gap += d.lossMs; }
			return { car: r.car, gapMs: gap };
		});
		return { rel: out, held: held };
	}

	/** One action's entry in the compact line under the strip: "Now P19 (60 s)": its place and the stop loss it was worked at. */
	function compareItem(a) {
		return a.label + ' P' + a.place + ' (' + Math.round(a.lossMs / 1000) + ' s)';
	}

	/** Which actions show, from what a person saved (any shape): { on: [ids], laps }. */
	function readPick(saved) {
		var known = ACTIONS.map(function (a) { return a.id; });
		var on = saved && Array.isArray(saved.on) ? saved.on.filter(function (id) { return known.indexOf(id) >= 0; }) : DEFAULT_ON.slice();
		var laps = saved && saved.laps >= 1 && saved.laps <= 50 ? Math.round(saved.laps) : DEFAULT_LAPS;
		return { on: on, laps: laps };
	}

	return { ACTIONS: ACTIONS, DEFAULT_LAPS: DEFAULT_LAPS, actions: actions, placeFor: placeFor, project: project, compareItem: compareItem, readPick: readPick, DEFAULTS: DEFAULTS, direction: direction, layout: layout, dropsBehind: dropsBehind, verdict: verdict, verdictText: verdictText, pushTrail: pushTrail, ghostFrac: ghostFrac, arcEnds: arcEnds, carsBetween: carsBetween, wrap: wrap };
}));
