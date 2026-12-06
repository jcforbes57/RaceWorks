/*
 * fuel-anchor.js — Used dash from the bridge's fuel counter, anchored to the
 * readings the crew types from the car's dash and calibrated against them.
 *
 * The bridge's injector counter (telemetry_fuel_used_l, litres since the
 * fill) drifts from the car's own dash. A row whose Used dash still holds
 * what telemetry wrote is a telemetry row; one holding anything else is a
 * typed reading, and the counter's raw value on that row pairs with it.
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
	// A typed reading this far from the counter is a typo or a reading after
	// a fill, not the counter's drift: it is kept as typed but neither anchors
	// nor calibrates.
	var PAIR_MIN = 0.5;
	var PAIR_MAX = 1.5;
	// The counter falling by more than this within a stint is a fill nobody ticked.
	var RAW_DROP_L = 1;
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
	 * Effective Used dash for each lap, in the order given (the engine's seq order).
	 * Returns { rows, k }: rows[i] is null where the row's Used dash stands as
	 * stored, else { used, raw, k, kRaw, clamped, anchor: {index, typed, raw} | null }.
	 * k is the calibration that applies after the last row: { k, kRaw, clamped, pairs } or null with no pairs yet.
	 */
	function anchor(laps) {
		var stints = [];
		var cur = null;
		var lastRaw = null;
		laps.forEach(function (lap, i) {
			var raw = rawOf(lap, laps[i + 1]);
			if (cur === null || (raw !== null && lastRaw !== null && raw < lastRaw - RAW_DROP_L)) {
				cur = { rows: [], pairs: [] };
				stints.push(cur);
				lastRaw = null;
			}
			var dash = num(lap.dash_fuel_used_l);
			var entry = { i: i, raw: raw, dash: dash, kind: null };
			if (raw !== null && dash !== null) {
				if (Math.abs(dash - raw) < SAME_L) {
					entry.kind = 'telemetry';
				} else if (raw > 0 && dash / raw >= PAIR_MIN && dash / raw <= PAIR_MAX) {
					entry.kind = 'typed';
					cur.pairs.push({ typed: dash, raw: raw, index: i });
				}
			}
			cur.rows.push(entry);
			if (raw !== null) {
				lastRaw = raw;
			}
			// A stop ends the stint after its row: the pit row's reading is the in-lap's.
			if (Number(lap.is_pit) || num(lap.telemetry_fuel_after_l) !== null) {
				cur = null;
			}
		});

		var out = laps.map(function () { return null; });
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
			var at = null;
			st.rows.forEach(function (e) {
				if (e.kind === 'typed') {
					at = { index: e.i, typed: e.dash, raw: e.raw };
					return;
				}
				if (e.kind !== 'telemetry') {
					return;
				}
				var used = at === null ? e.raw * k : at.typed + (e.raw - at.raw) * k;
				used = Math.round(used * 100) / 100;
				if (at === null && Math.abs(used - e.raw) < SAME_L) {
					return;
				}
				out[e.i] = { used: used, raw: e.raw, k: k, kRaw: kRaw, clamped: clamped, fromEarlier: own === null, anchor: at };
			});
		});
		// The calibration that applies now: the last stint's, or the one it inherits.
		return { rows: out, k: lastK };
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
		var text = 'telemetry ' + show(info.raw);
		if (info.anchor) {
			text += ', anchored to ' + show(info.anchor.typed) + ' typed on lap ' + info.anchor.label;
		}
		return text + ', ' + kText(info.k) + ' calibration' + (info.fromEarlier ? ' from an earlier stint' : '') + clampNote(info);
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

	return { anchor: anchor, fitK: fitK, describe: describe, headerText: headerText, K_MIN: K_MIN, K_MAX: K_MAX };
});
