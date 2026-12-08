/*
 * fuel-anchor.js — Used dash from the bridge's fuel counter, anchored to the
 * readings the crew types from the car's dash and calibrated against them.
 *
 * The bridge's injector counter (telemetry_fuel_used_l, litres since the
 * fill) drifts from the car's own dash. dash_fuel_source says whether Used
 * dash was written by telemetry or typed; a typed reading pairs with the
 * counter on its row (estimated from the stint when the row has none).
 * Rows from before that column are told apart by the value: equal to the
 * counter, or no counter on a row telemetry filled, is telemetry's.
 *
 * In each stint (from a fill to the next):
 *   k = typed / raw, a least-squares fit through the origin over the stint's
 *       pairs; a stint with none takes k from the latest earlier stint that
 *       had some, else 1. Clamped to [K_MIN, K_MAX].
 *   a telemetry row after a typed reading = typed + (raw − raw at typed) × k
 *   a telemetry row before any typed reading = raw × k
 * Typed values are never changed. The engine runs on the effective values,
 * so every fuel figure follows them.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWFuelAnchor = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var K_MIN = 0.85;
	var K_MAX = 1.15;
	// A typed reading further from the counter than k may scale it is a typo or
	// a reading after a fill, not the counter's drift: it stands on its own row,
	// flagged to check, and neither anchors nor calibrates.
	var PAIR_MIN = K_MIN;
	var PAIR_MAX = K_MAX;
	// The counter falling by more than this within a stint is a fill nobody ticked.
	var RAW_DROP_L = 1;
	// A ticked stop after which the counter carries on from at least this
	// reading (it didn't go back near 0) is a fill the bridge didn't see: the
	// stint is counted from the in-lap's reading. Below this, a stop so soon
	// after the last one can't be told from a counter that did restart.
	var CARRY_MIN_L = 3;
	var SAME_L = 0.005;

	function num(v) {
		if (v === null || v === undefined || v === '') {
			return null;
		}
		var n = Number(v);
		return isFinite(n) ? n : null;
	}

	/** k from typed/raw pairs, a least-squares fit through the origin; null with none. */
	function fitK(pairs) {
		var tr = 0;
		var rr = 0;
		pairs.forEach(function (p) { tr += p.typed * p.raw; rr += p.raw * p.raw; });
		return rr > 0 ? tr / rr : null;
	}

	function clampK(k) {
		return Math.min(K_MAX, Math.max(K_MIN, k));
	}

	/**
	 * The counter reading that pairs with a row's Used dash: on a pit row the
	 * reading before the fill (the in-lap's, or the out-lap's when telemetry saw
	 * the fill there and the crew's stop is this row); on a row where telemetry
	 * saw a refuel without it being the stop, none (its Used dash starts a new count).
	 */
	/**
	 * Who wrote a row's Used dash: { kind: 'typed' | 'telemetry' | null,
	 * rawIsDash (the stored value is the counter itself), sure }. null: no
	 * reading, or a refuel row's. dash_fuel_source says; rows written before
	 * it are judged against the counter, and with no counter either a
	 * reading is taken as typed for the maths but not sure (the sheet
	 * doesn't claim who wrote it).
	 */
	function sourceOf(lap, next) {
		var dash = num(lap.dash_fuel_used_l);
		var raw = rawOf(lap, next);
		var source = lap.dash_fuel_source || null;
		if (dash === null || (!Number(lap.is_pit) && num(lap.telemetry_fuel_after_l) !== null)) {
			return { kind: null, rawIsDash: false, sure: true };
		}
		if (source === 'typed') {
			return { kind: 'typed', rawIsDash: false, sure: true };
		}
		if (source === 'telemetry') {
			// What telemetry wrote is the counter as it stood (a pit row's before the fill).
			return { kind: 'telemetry', rawIsDash: true, sure: true };
		}
		if (raw !== null && Math.abs(dash - raw) < SAME_L) {
			// Rows written before dash_fuel_source: a value equal to the counter is telemetry's,
			return { kind: 'telemetry', rawIsDash: false, sure: true };
		}
		if (raw === null && Number(lap.telemetry_fuel_done) === 1) {
			// Telemetry wrote this row's fuel but no counter was kept (rows from before
			// the counter column): its Used dash is taken for the counter.
			return { kind: 'telemetry', rawIsDash: true, sure: true };
		}
		// and one telemetry has not written, or that differs from its counter, was typed.
		return { kind: 'typed', rawIsDash: false, sure: raw !== null };
	}

	function rawOf(lap, next) {
		var before = num(lap.telemetry_fuel_before_l);
		if (Number(lap.is_pit) && before === null && next && !Number(next.is_pit)) {
			before = num(next.telemetry_fuel_before_l);
		}
		if (Number(lap.is_pit) && before !== null) {
			return before;
		}
		if (num(lap.telemetry_fuel_after_l) !== null) {
			return null;
		}
		return num(lap.telemetry_fuel_used_l);
	}

	/**
	 * The counter at a stint row that has none (a typed reading in a link hole):
	 * linear by lap between the nearest counter readings either side in the
	 * stint; with readings on one side only, carried on at the stint's counter
	 * burn per lap (two readings on that side, or one and the 0 at the fill);
	 * null with no reading in the stint.
	 */
	function estimateRaw(rows, pos) {
		var known = function (e) { return e.raw !== null && !e.estimated; };
		var before = [];
		var after = [];
		rows.forEach(function (e, p) {
			if (known(e) && p !== pos) {
				(p < pos ? before : after).push({ p: p, raw: e.raw });
			}
		});
		var a = before[before.length - 1];
		var b = after[0];
		if (a && b) {
			return a.raw + (b.raw - a.raw) * (pos - a.p) / (b.p - a.p);
		}
		var side = a ? before.slice(-2) : after.slice(0, 2);
		if (side.length === 0) {
			return null;
		}
		var from = side.length === 2 ? side[0] : { p: -1, raw: 0 };
		var to = side.length === 2 ? side[1] : side[0];
		var perLap = (to.raw - from.raw) / (to.p - from.p);
		var near = a || b;
		var est = near.raw + perLap * (pos - near.p);
		return est > 0 ? est : null;
	}

	/**
	 * Effective Used dash for each lap, in the order given (the engine's seq order).
	 * Returns { rows, k }: rows[i] is null where the row's Used dash stands as
	 * stored, else { used, raw, k, kRaw, clamped, anchor: {index, typed, raw} | null }.
	 * k is the calibration that applies after the last row: { k, kRaw, clamped, pairs } or null with no pairs yet.
	 */
	function anchor(laps) {
		var stints = [];
		var cur = null;
		var lastRaw = null;
		var carry = null;   // the in-lap's counter, when a ticked stop just ended a stint
		var line = null;    // { i, after }: the row whose line the next stint counts from (fillToLine)
		var reset = 0;      // the bridge's fuel used since the fill when the driver reset the dash (dashReset)
		laps.forEach(function (lap, i) {
			var raw = rawOf(lap, laps[i + 1]);
			if (cur === null || (raw !== null && lastRaw !== null && raw < lastRaw - RAW_DROP_L)) {
				// A count that dropped with no stop is a fill nobody saw: no reset point is known for it.
				cur = { rows: [], pairs: [], base: 0, carry: cur === null ? carry : null, line: cur === null ? line : null, reset: cur === null ? reset : 0 };
				stints.push(cur);
				lastRaw = null;
				carry = null;
				line = null;
			}
			// The stint's first counter reading: if the count didn't go back
			// below the in-lap's, the bridge missed the fill. Count from there.
			if (raw !== null && cur.carry !== null && cur.carry !== undefined) {
				if (cur.carry >= CARRY_MIN_L && raw >= cur.carry - RAW_DROP_L) {
					cur.base = cur.carry;
				}
				cur.carry = null;
			}
			var full = raw;
			if (raw !== null && cur.base) {
				raw = Math.round((raw - cur.base) * 100) / 100;
			}
			var dash = num(lap.dash_fuel_used_l);
			var src = sourceOf(lap, laps[i + 1]);
			// typed: read from the car's dash, so it counts from the driver's reset (also on an out-lap row,
			// whose reading starts a new count and so has no kind of its own).
			var entry = { i: i, raw: raw, dash: dash, kind: src.kind, typed: src.kind === 'typed' || lap.dash_fuel_source === 'typed', estimated: false };
			if (src.rawIsDash) {
				full = dash;
				entry.raw = raw = dash === null || !cur.base ? dash : Math.round((dash - cur.base) * 100) / 100;
			}
			cur.rows.push(entry);
			if (raw !== null) {
				lastRaw = full;
			}
			// A stop ends the stint after its row: the pit row's reading is the in-lap's.
			// A ticked stop the bridge saw (it has the after-fill reading) restarted the count.
			if (Number(lap.is_pit) || num(lap.telemetry_fuel_after_l) !== null) {
				carry = Number(lap.is_pit) && num(lap.telemetry_fuel_after_l) === null && full !== null ? full : null;
				var after = fillToLine(lap, laps[i - 1]);
				line = after === null ? null : { i: i, after: after };
				reset = dashReset(lap, laps[i - 1], laps[i + 1], reset);
				cur = null;
			}
		});

		stints.forEach(function (st) {
			st.rows.forEach(function (e, pos) {
				if (e.kind !== 'typed') {
					return;
				}
				if (e.raw === null) {
					e.raw = estimateRaw(st.rows, pos);
					e.estimated = e.raw !== null;
				}
				// The dash counts from the driver's reset: it pairs with the counter since then.
				var since = e.raw === null ? null : e.raw - st.reset;
				if (since === null || since <= 0) {
					e.kind = null;
				} else if (e.dash / since >= PAIR_MIN && e.dash / since <= PAIR_MAX) {
					st.pairs.push({ typed: e.dash, raw: since, index: e.i });
				} else {
					e.kind = 'check';
				}
			});
		});

		var out = laps.map(function () { return null; });
		// The fill-to-line litres, on the row whose line the next stint counts
		// from, in that stint's calibrated frame (× its k) like its readings.
		var lineAfter = laps.map(function () { return null; });
		// A typed reading in litres since the fill (fillFromDash), and each row's
		// reset point in its stint's calibrated frame (for the editor, dashFromFill).
		var typedFill = laps.map(function () { return null; });
		var resetK = laps.map(function () { return 0; });
		var round2 = function (v) { return Math.round(v * 100) / 100; };
		var prevK = null;
		var lastK = null;
		stints.forEach(function (st) {
			var own = fitK(st.pairs);
			var kRaw = own !== null ? own : prevK;
			if (own !== null) {
				prevK = own;
			}
			var k = kRaw === null ? 1 : clampK(kRaw);
			var clamped = kRaw !== null && k !== kRaw;
			var pairs = own !== null ? st.pairs.length : 0;
			lastK = kRaw === null ? null : { k: k, kRaw: kRaw, clamped: clamped, pairs: pairs, fromEarlier: own === null };
			if (st.line) {
				lineAfter[st.line.i] = round2(st.line.after * k);
			}
			var rk = round2(st.reset * k);
			var at = null;
			st.rows.forEach(function (e) {
				resetK[e.i] = rk;
				if (e.typed && e.dash !== null && rk) {
					typedFill[e.i] = fillFromDash(e.dash, rk);
				}
				if (e.kind === 'check') {
					out[e.i] = { used: fillFromDash(e.dash, rk), check: true, raw: e.raw, estimated: e.estimated, ratio: e.dash / (e.raw - st.reset) };
					return;
				}
				if (e.kind === 'typed') {
					at = { index: e.i, typed: e.dash, fill: fillFromDash(e.dash, rk), raw: e.raw, estimated: e.estimated };
					return;
				}
				if (e.kind !== 'telemetry') {
					return;
				}
				var used = at === null ? e.raw * k : at.fill + (e.raw - at.raw) * k;
				used = Math.round(used * 100) / 100;
				if (at === null && !st.base && Math.abs(used - e.raw) < SAME_L) {
					return;
				}
				out[e.i] = { used: used, raw: e.raw, k: k, kRaw: kRaw, clamped: clamped, fromEarlier: own === null, anchor: at, carried: st.base || null };
			});
		});
		// The calibration that applies now: the last stint's, or the one it inherits.
		// carry: the counter reading the current stint counts from when the bridge
		// missed its fill (or, right after a ticked stop, the in-lap's, which the
		// live reading is judged against), for the live fuel between laps.
		var last = stints[stints.length - 1];
		var live = carry !== null && carry >= CARRY_MIN_L ? carry : (cur !== null && last && last.base ? last.base : null);
		if (line !== null) {
			// The stint after the last row hasn't started: it takes the k that applies now.
			lineAfter[line.i] = round2(line.after * (lastK ? lastK.k : 1));
		}
		return { rows: out, k: lastK, carry: live, lineAfter: lineAfter, typedFill: typedFill, resetK: resetK };
	}

	/**
	 * Litres burnt from a fill the bridge saw to the line that ended the lap it
	 * saw it on (telemetry_fuel_after_l), when the stint after this row counts
	 * from that line; null when it counts from the fill. The line is taken on a
	 * pit row, on a pace row (a top-off before the start) and on the row right
	 * after a pit row (the crew's in-lap, the fill seen on the out-lap): there
	 * the sheet's fuel already counts from that fill. A reading after the fill
	 * anywhere else (a telemetry stop the crew unticked) is no fill the sheet
	 * knows of, and neither is a fill the bridge missed or a refuel only the
	 * crew ticked or typed (no reading): those stints count from the fill.
	 */
	function fillToLine(lap, prev) {
		var after = num(lap.telemetry_fuel_after_l);
		if (after === null) {
			return null;
		}
		return Number(lap.is_pit) || lap.flag === 'P' || (prev && Number(prev.is_pit)) ? after : null;
	}

	/**
	 * The bridge's fuel used since the fill when the driver reset the dash's
	 * fuel count after the stop (the MRK press: telemetry_dash_reset_l, on the
	 * stop's row), for the stint after this row; 0 when none is known. A
	 * Used dash typed from the dash counts from that reset. It needs the fill
	 * the bridge saw (a reading after it on this row, or on the next when the
	 * crew ticked the in-lap): a stint after a fill it missed counts its
	 * litres from elsewhere. A line row after the crew's in-lap keeps the
	 * in-lap's reset. With no press seen (older rows, a link hole) the reset
	 * is taken to be at the fill: the dash is litres since the fill.
	 */
	function dashReset(lap, prev, next, current) {
		var own = num(lap.telemetry_dash_reset_l);
		var outLap = Number(lap.is_pit) && next && !Number(next.is_pit) && num(next.telemetry_fuel_after_l) !== null;
		if (own === null && outLap) {
			// The crew ticked the in-lap and the stop's record sits on the out-lap: its reset is this stop's.
			own = num(next.telemetry_dash_reset_l);
		}
		var seen = num(lap.telemetry_fuel_after_l) !== null || outLap;
		if (own !== null && seen) {
			return own;
		}
		return own === null && fillToLine(lap, prev) !== null && prev && Number(prev.is_pit) ? current : 0;
	}

	/**
	 * A typed Used dash (the driver's dash, counted from the reset) in litres
	 * since the fill, and back. resetK: the stint's reset point × its k
	 * (anchor().resetK), 0 when the reset is taken to be at the fill. The
	 * sheet reads typed readings through fillFromDash; the editor and the lap
	 * form open on dashFromFill, so what is typed is always a dash reading.
	 */
	function fillFromDash(dash, resetK) {
		return dash === null || dash === undefined ? null : (resetK ? Math.round((dash + resetK) * 100) / 100 : dash);
	}

	function dashFromFill(fill, resetK) {
		return fill === null || fill === undefined ? null : (resetK ? Math.round((fill - resetK) * 100) / 100 : fill);
	}

	/**
	 * Used dash in the stint's own count, from the line it starts at, for a
	 * reading in litres since the fill (the bridge's counter, an anchored value
	 * or a typed dash reading). offset: the stint's fill-to-line litres in the
	 * same calibrated frame (anchor().lineAfter), 0 when it counts from the fill.
	 * The display, the editor and the stats all go through this pair.
	 */
	function fromLine(sinceFill, offset) {
		return sinceFill === null || sinceFill === undefined ? null : (offset ? sinceFill - offset : sinceFill);
	}

	/**
	 * The inverse of fromLine(): a Used dash shown from the line back to litres
	 * since the fill, as stored (to the column's 0.01 L).
	 */
	function sinceFill(shown, offset) {
		return shown === null || shown === undefined ? null : (offset ? Math.round((shown + offset) * 100) / 100 : shown);
	}

	function kText(k) {
		return '\u00d7' + k.toFixed(3);
	}

	/** Where a clamped k came from, or ''. */
	function clampNote(c) {
		return c.clamped ? ' (counter fit ' + kText(c.kRaw) + ', clamped to ' + K_MIN + '\u2013' + K_MAX + ')' : '';
	}

	/**
	 * Tooltip for an anchored or calibrated Used dash cell. show(litres) formats
	 * a volume in the page's unit.
	 */
	function describe(info, show) {
		if (info.check) {
			return 'Check reading: typed ' + show(info.used) + ' against the counter\'s ' + show(info.raw) + (info.estimated ? ' (estimated)' : '')
				+ ', ' + kText(info.ratio) + ', outside ' + K_MIN + '\u2013' + K_MAX + ': not used to anchor or calibrate';
		}
		var text = 'telemetry ' + show(info.raw);
		if (info.anchor) {
			text += ', anchored to ' + show(info.anchor.typed) + ' typed on lap ' + info.anchor.label
				+ (info.anchor.estimated ? ' (raw at lap ' + info.anchor.label + ' estimated: ' + show(info.anchor.raw) + ')' : '');
		}
		return text + ', ' + kText(info.k) + ' calibration' + (info.fromEarlier ? ' from an earlier stint' : '') + clampNote(info)
			+ (info.carried ? '\nThe counter didn\u2019t restart at the stop (the bridge missed the fill): counted from the in-lap\u2019s ' + show(info.carried) : '');
	}

	/** The header's short read-out of the calibration in use, e.g. "dash cal ×0.96", and its tooltip. */
	function headerText(cal) {
		if (!cal) {
			return null;
		}
		return {
			text: 'dash cal \u00d7' + cal.k.toFixed(2) + (cal.clamped ? '!' : ''),
			title: 'Fuel counter scaled by ' + kText(cal.k) + ' to match the dash readings typed '
				+ (cal.fromEarlier ? 'in an earlier stint' : 'this stint (' + cal.pairs + ')') + clampNote(cal)
		};
	}

	return { anchor: anchor, sourceOf: sourceOf, fillToLine: fillToLine, fromLine: fromLine, sinceFill: sinceFill, fillFromDash: fillFromDash, dashFromFill: dashFromFill, fitK: fitK, describe: describe, headerText: headerText, K_MIN: K_MIN, K_MAX: K_MAX };
});
