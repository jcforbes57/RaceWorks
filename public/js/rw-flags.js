/*
 * rw-flags.js: flag names and what they mean, from the one table (config/flags.json). The pages inline it as
 * <script type="application/json" id="rw-flags-table"> (templates/strategy/_scripts.php, the overlay pages); Node reads
 * the file. src/Flags.php answers the same questions in PHP, and tests/fixtures/flag-vectors.json holds the answers
 * both must give. Callers decide from a kind ('green', 'yellow', 'code35', 'code60', 'red', 'black', 'white',
 * 'checkered') and never match a flag name themselves.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('../../config/flags.json'));
	} else {
		var tag = typeof document !== 'undefined' ? document.getElementById('rw-flags-table') : null;
		var table = tag ? JSON.parse(tag.textContent) : null;
		if (!table && typeof console !== 'undefined') { console.warn(new Date().toISOString() + ' rw-flags.js: no #rw-flags-table on this page, so no flag is recognised'); }
		root.RWFlags = factory(table || { order: [], kinds: {} });
	}
}(typeof self !== 'undefined' ? self : this, function (table) {
	'use strict';

	var matchers = table.order.map(function (kind) {
		return { kind: kind, words: table.kinds[kind].words.map(function (w) { return w.charAt(0) === '/' ? new RegExp(w.slice(1, -1)) : w; }) };
	});

	/** A flag name's kind, or null when it names none. */
	function kind(name) {
		var raw = String(name === null || name === undefined ? '' : name).toLowerCase();
		for (var i = 0; i < matchers.length; i++) {
			if (matchers[i].words.some(function (w) { return typeof w === 'string' ? raw.indexOf(w) >= 0 : w.test(raw); })) { return matchers[i].kind; }
		}
		return null;
	}

	/** One property of a kind (null for a null or unknown kind). */
	function prop(k, key) {
		var d = k && table.kinds[k];
		return d && d[key] !== undefined ? d[key] : null;
	}

	/** Whether a flag name is a full-course caution: Yellow, Code 35 or 60, Red. */
	function isCaution(name) { return prop(kind(name), 'caution') === true; }

	/**
	 * The one precedence: the official flag when there is one and it is fresh, else the FT200's. The exception is Code 35,
	 * which the FT200 sees and Race Monitor does not: it overrides an official flag that says all clear (green or white).
	 * o: { official, ft200, code35, officialFresh (default true) }. Returns { kind, source }, source 'official', 'ft200' or 'code35'.
	 */
	function decide(o) {
		var fresh = o.officialFresh === undefined ? true : !!o.officialFresh;
		var off = fresh ? kind(o.official) : null;
		if (o.code35 && (off === null || prop(off, 'yields') === true)) { return { kind: 'code35', source: 'code35' }; }
		if (off !== null) { return { kind: off, source: 'official' }; }
		var ft = kind(o.ft200);
		return { kind: ft, source: ft === null ? null : 'ft200' };
	}

	/** The run sheet's lap flag letter ('G', 'Y', 'R') for the flag in force, by the same precedence; null for none or one the sheet has no letter for. */
	function letter(o) { return prop(decide(o).kind, 'letter'); }

	return { kind: kind, prop: prop, isCaution: isCaution, decide: decide, letter: letter, table: table };
}));
