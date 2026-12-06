/*
 * track-sectors-core.js — the sums behind the sector and corner editor (no
 * page, no network), so they can be tested on their own
 * (tests/track-sectors.test.js). Used by public/js/track-sectors-editor.js.
 *
 * A boundary or corner sits on the track outline at a fraction of the lap by
 * distance (track-map-core.js). The start/finish line is the implicit first
 * boundary, so N boundaries make N+1 sectors. The same rules are enforced
 * again by the server (src/TrackSectors.php).
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.TrackSectorsCore = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	/** A boundary closer than this to the line or to another is the same boundary (TrackSectors::MIN_GAP_M). */
	var MIN_GAP_M = 30;
	var MAX_MARKS = 30;
	var MAX_CORNERS = 60;

	/** The sectors the boundaries (fractions of the lap, any order) make over a lap of lengthM metres. */
	function sectorsOf(fracs, lengthM) {
		var f = fracs.filter(function (x) { return isFinite(x); }).sort(function (a, b) { return a - b; });
		var edges = [0].concat(f, [1]), out = [];
		for (var i = 0; i < edges.length - 1; i++) {
			out.push({ n: i + 1, startM: edges[i] * lengthM, endM: edges[i + 1] * lengthM, lengthM: (edges[i + 1] - edges[i]) * lengthM, share: edges[i + 1] - edges[i] });
		}
		return out;
	}

	/**
	 * Is a boundary at `frac` too close to the line or to another boundary?
	 * others: the other boundaries' fractions (the one being moved left out).
	 */
	function tooClose(frac, others, lengthM) {
		var gap = MIN_GAP_M / lengthM;
		if (frac < gap || frac > 1 - gap) { return true; }
		return others.some(function (o) { return Math.abs(o - frac) < gap; });
	}

	/** The number a new corner gets: one more than the highest so far, 1 for the first. */
	function nextNumber(corners) {
		return corners.reduce(function (m, c) { return Math.max(m, Number(c.number) || 0); }, 0) + 1;
	}

	/** Is this number free? (ignoreId: the corner being edited.) Numbers are whole, 1 to 999. */
	function numberFree(corners, number, ignoreId) {
		var n = Number(number);
		if (!(n >= 1 && n <= 999) || Math.floor(n) !== n) { return false; }
		return !corners.some(function (c) { return c.id !== ignoreId && Number(c.number) === n; });
	}

	/** What the server is sent. */
	function payload(boundaries, corners, sectorNames, version) {
		var out = {
			sector_names: (sectorNames || []).map(function (n) { return n || ''; }),
			boundaries: boundaries.map(function (b) { return { id: b.id, name: b.name || '', lat: b.lat, lon: b.lon }; }),
			corners: corners.map(function (c) { return { id: c.id, number: Number(c.number), name: c.name || '', lat: c.lat, lon: c.lon, confirmed: !!c.confirmed }; })
		};
		if (version) { out.version = version; }
		return out;
	}

	/** Sector length for display: "1,088 m · 20.1%". */
	function describe(sector) {
		return Math.round(sector.lengthM).toLocaleString('en-US') + ' m · ' + (sector.share * 100).toFixed(1) + '%';
	}

	return { MIN_GAP_M: MIN_GAP_M, MAX_MARKS: MAX_MARKS, MAX_CORNERS: MAX_CORNERS, sectorsOf: sectorsOf, tooClose: tooClose, nextNumber: nextNumber, numberFree: numberFree, payload: payload, describe: describe };
}));
