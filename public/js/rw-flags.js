/*
 * rw-flags.js: flag names and what they mean, from the one table (config/flags.json). The pages inline it as
 * <script type="application/json" id="rw-flags-table"> (templates/strategy/_scripts.php, the overlay pages); Node reads
 * the file. src/Flags.php answers the same questions in PHP, and tests/fixtures/flag-vectors.json holds the answers
 * both must give. Callers decide from a kind ('green', 'yellow', 'code35', 'code60', 'red', 'black', 'white',
 * 'checkered') and never match a flag name themselves. A page without the table gets no RWFlags, a console error and (where
 * rw.css is loaded) a banner, so a script that needs it says so through RW.needs instead of reading every flag as unknown.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory(require('../../config/flags.json'));
	} else {
		var tag = typeof document !== 'undefined' ? document.getElementById('rw-flags-table') : null;
		if (!tag) {
			var msg = 'rw-flags.js: no #rw-flags-table on this page, so flags cannot be read';
			if (typeof console !== 'undefined') { console.error(new Date().toISOString() + ' ' + msg); }
			if (typeof document !== 'undefined' && document.body) {
				var bar = document.createElement('div');
				bar.className = 'rw-flags-missing';
				bar.setAttribute('role', 'alert');
				bar.textContent = 'Flag table missing: flags are not shown on this page. Reload, or tell the team admin.';
				document.body.appendChild(bar);
			}
			return;
		}
		root.RWFlags = factory(JSON.parse(tag.textContent));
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

	/**
	 * The flag name as it concerns this car: a car-specific flag (a meatball) is kept only when its text names the car's
	 * number, else null; every other name passes through.
	 */
	function forCar(name, carNo) {
		var k = kind(name);
		if (k === null || prop(k, 'carSpecific') !== true) { return name; }
		if (carNo === null || carNo === undefined || String(carNo) === '') { return null; }
		var esc = String(carNo).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		return new RegExp('(^|[^0-9a-z])' + esc + '($|[^0-9a-z])', 'i').test(String(name)) ? name : null;
	}

	/** One property of a kind (null for a null or unknown kind). */
	function prop(k, key) {
		var d = k && table.kinds[k];
		return d && d[key] !== undefined ? d[key] : null;
	}

	/** Whether a flag name is a yellow-family caution (Yellow, FCY, Code 35, Code 60): a stop under it is cheap. Red is not: the pits are closed. */
	function isCaution(name) { return prop(kind(name), 'caution') === true; }

	/** Red Mist's track flag code (a number) as the flag name it stands for ('Code 35' for 7), '' for none or an unknown code. */
	function redMist(code) { return table.redmist[String(code)] || ''; }

	/**
	 * The one precedence: the official flag when there is one and it is fresh, else the FT200's. An official flag gives way
	 * to what its 'yieldsTo' names: Code 35, which the FT200 sees and Race Monitor does not, over green, white and yellow
	 * (the more specific caution); red over black; a full-course flag over a local one (debris).
	 * o: { official, ft200 (the FT200's track flag), code35, officialFresh (default true), carNo (our number: a meatball must name it) }.
	 * Returns { kind, source }, source 'official', 'ft200' or 'code35'.
	 */
	function decide(o) {
		var fresh = o.officialFresh === undefined ? true : !!o.officialFresh;
		var off = fresh ? kind(forCar(o.official, o.carNo)) : null;
		var ft = kind(o.ft200);
		if (off !== null) {
			var gives = table.kinds[off].yieldsTo || [];
			if (o.code35 && gives.indexOf('code35') >= 0) { return { kind: 'code35', source: 'code35' }; }
			if (ft !== null && gives.indexOf(ft) >= 0) { return { kind: ft, source: 'ft200' }; }
			return { kind: off, source: 'official' };
		}
		if (o.code35) { return { kind: 'code35', source: 'code35' }; }
		return { kind: ft, source: ft === null ? null : 'ft200' };
	}

	/**
	 * The run sheet's lap flag letter ('G', 'Y', 'R') for the flag in force, by the same precedence. An official flag
	 * with no letter (white, black, checkered) says nothing about the lap, so the FT200's flag decides then; null when
	 * neither has a letter.
	 */
	function letter(o) {
		var d = decide(o);
		var l = prop(d.kind, 'letter');
		if (l === null && d.source === 'official') { l = prop(decide({ official: null, ft200: o.ft200, code35: o.code35 }).kind, 'letter'); }
		return l;
	}

	/** The colour class of a flag chip (Race Monitor's flag on the sheet): the kind, with Code 35 and 60 as yellow; 'none' for no known kind. */
	function chipClass(name) {
		var k = kind(name);
		return k === 'code35' || k === 'code60' ? 'yellow' : k || 'none';
	}

	/**
	 * The sheet's flag chip for Race Monitor's flag text: { flag, text, cls } or null for nothing to show (no flag, or a meatball
	 * that does not name our car). The finish reads Checkered whatever Race Monitor calls it.
	 */
	function chip(rawFlag, carNo) {
		var flag = forCar(String(rawFlag === null || rawFlag === undefined ? '' : rawFlag).trim(), carNo);
		if (!flag) { return null; }
		return { flag: flag, text: kind(flag) === 'checkered' ? 'Checkered' : flag, cls: chipClass(flag) };
	}

	return { chip: chip, kind: kind, forCar: forCar, prop: prop, isCaution: isCaution, redMist: redMist, decide: decide, letter: letter, chipClass: chipClass, table: table };
}));
