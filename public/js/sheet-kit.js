/*
 * sheet-kit.js: the run sheet's formatting and unit helpers, shared by
 * strategy.js and the window modules (public/js/windows/*.js) so every
 * panel writes a lap time, a fuel figure or a pressure the same way.
 *
 *   var K = RWSheetKit.create(boot, RWStrategy);   // boot: the #strategy-boot JSON
 *   K.fmt(95500) → '1:35.500'; K.fuel(10) → '10.0' (litres, in the team's unit) …
 *
 * Fuel is stored in litres, pressure in kPa and temperature in °C; the kit
 * shows them in the team's units (boot.units). Everything user-typed is
 * written with textContent (cell()), never innerHTML.
 *
 * Tested by `node tests/sheet-kit.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWSheetKit = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	// Pressures to the gauge's resolution: psi 0.01 (the baseline method works in hundredths), bar 0.001, kPa 0.1.
	var P_DECIMALS = { psi: 2, bar: 3, kPa: 1 };
	// Flags stop counting up once telemetry has been quiet this long.
	var FLAG_STALE_S = 60;
	// Green above "warn", yellow down to "danger", then shading to red at 0.
	var BAND_GREEN = [46, 125, 50], BAND_YELLOW = [242, 196, 24], BAND_RED = [198, 40, 40];

	// After a caution, the flag banner shows green this long.
	var GREEN_SHOWN_MS = 30000;

	function seenMs(telemetry) {
		var seen = telemetry && telemetry.last_seen_at ? Date.parse(String(telemetry.last_seen_at).replace(' ', 'T') + 'Z') : NaN;
		return isFinite(seen) ? seen : null;
	}

	/** True when the car's telemetry (and so its flag receiver) has been quiet longer than FLAG_STALE_S. */
	function flagsStale(telemetry, nowMs) {
		var seen = seenMs(telemetry);
		return seen !== null && nowMs - seen > FLAG_STALE_S * 1000;
	}

	/**
	 * The flags worth shouting about, from the car's flag receiver: a caution
	 * or a flag for our car while it lasts; green for a short while after a
	 * caution ends; the receiver's own warnings (no signal, speeding).
	 * Each: { kind: track | car | local | device, level, label, since, state? }.
	 * The run sheet's flag banner and the control screen's alert strip both draw these.
	 */
	function flagItems(t, nowMs) {
		var f = t && t.flags;
		if (!f) { return []; }
		var items = [];
		var tr = f.track;
		if (tr && ['yellow', 'purple', 'red', 'black', 'checkered', 'white'].indexOf(tr.level) >= 0) {
			items.push({ kind: 'track', level: tr.level, label: tr.label, since: tr.start_ms });
		} else if (tr && tr.level === 'green' && nowMs - tr.start_ms < GREEN_SHOWN_MS &&
			(t.incidents || []).some(function (i) { return i.scope === 'track' && i.end_ms === tr.start_ms; })) {
			items.push({ kind: 'track', level: 'green', label: 'Green', since: tr.start_ms });
		}
		if (f.car && f.car.level !== 'none' && f.car.level !== 'info') {
			items.push({ kind: 'car', level: f.car.level, label: f.car.label + (t.car ? ' · ' + t.car : ''), since: f.car.start_ms, state: f.car.state });
		}
		// The flag station the car is passing: shown while it's a caution, never counted as a caution lap.
		if (f.local && ['yellow', 'purple', 'red', 'black'].indexOf(f.local.level) >= 0) {
			items.push({ kind: 'local', level: f.local.level, label: f.local.label + ' · flag station', since: f.local.start_ms });
		}
		if (f.device && f.device.level === 'warn') {
			items.push({ kind: 'device', level: 'warn', label: f.device.label, since: f.device.start_ms });
		}
		return items;
	}

	/**
	 * The fill and a text colour that stays readable on it: white on the deep
	 * green and red, near-black on yellow (picked by brightness). Null for no value.
	 */
	function band(value, warn, danger) {
		if (value === null || value === undefined || !isFinite(value)) {
			return null;
		}
		var c;
		if (value > warn) {
			c = BAND_GREEN;
		} else if (value > danger) {
			c = BAND_YELLOW;
		} else {
			var t = danger > 0 ? Math.max(0, Math.min(1, value / danger)) : 0;
			c = BAND_RED.map(function (to, i) { return Math.round(to + (BAND_YELLOW[i] - to) * t); });
		}
		// Perceived brightness (Rec. 601 weights), 0–255.
		var bright = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
		return { bg: 'rgb(' + c.join(', ') + ')', fg: bright > 140 ? '#111' : '#fff' };
	}

	/** A length of time as h:mm:ss, or m:ss under an hour. */
	function clockLen(ms) {
		var s = Math.max(0, Math.floor(ms / 1000));
		var h = Math.floor(s / 3600);
		var m = Math.floor(s / 60) % 60;
		var sec = s % 60;
		return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (sec < 10 ? '0' : '') + sec;
	}

	function numOrNull(text) {
		var t = String(text || '').trim().replace(',', '.');
		if (t === '') { return null; }
		var v = Number(t);
		return isFinite(v) ? v : NaN;
	}

	function create(boot, S) {
		var U = boot.units;
		var TI = boot.tires || { positions: ['FL', 'FR', 'RL', 'RR'], sets: [], tires: [] };
		var tireLabel = {};
		TI.tires.forEach(function (t) { tireLabel[t.id] = t.label; });
		var setById = {};
		TI.sets.forEach(function (st) { setById[st.id] = st; });
		var driverNames = {};
		(boot.drivers || []).forEach(function (d) { driverNames[d.id] = d.name; });

		function cell(tag, text, cls) {
			var el = document.createElement(tag);
			el.textContent = text === null || text === undefined ? '' : String(text);
			if (cls) { el.className = cls; }
			return el;
		}
		function fmt(ms) { return ms === null || ms === undefined ? '' : S.fmtMs(ms, false, 3); }
		function fmtClock(ms) { return ms === null || ms === undefined ? '' : S.fmtMs(ms, true, 0); }
		function n1(v) { return v === null || v === undefined || !isFinite(v) ? '' : v.toFixed(1); }
		function fuel(litres) { return litres === null || litres === undefined ? '' : (litres / U.litresPerUnit).toFixed(1); }
		function toLitres(text) {
			var t = String(text || '').trim().replace(',', '.');
			if (t === '') { return null; }
			var v = Number(t);
			return isFinite(v) ? Math.round(v * U.litresPerUnit * 100) / 100 : NaN;
		}
		function pOut(kpa) { return kpa === undefined || kpa === null ? '' : (kpa / U.kpaPerUnit).toFixed(P_DECIMALS[U.pressure] === undefined ? 2 : P_DECIMALS[U.pressure]); }
		function pIn(text) { var v = numOrNull(text); return v === null || Number.isNaN(v) ? v : Math.round(v * U.kpaPerUnit * 100) / 100; }
		function tOut(c) { return c === undefined || c === null ? '' : (U.temp === 'F' ? c * 9 / 5 + 32 : c).toFixed(0); }
		function tIn(text) { var v = numOrNull(text); return v === null || Number.isNaN(v) ? v : Math.round((U.temp === 'F' ? (v - 32) * 5 / 9 : v) * 100) / 100; }
		function jugs(x) { return x === null || x === undefined ? '' : Math.ceil(x - 1e-9) + ' (' + x.toFixed(1) + ')'; }
		function delta(ms) { return ms === null || ms === undefined ? '' : (ms > 0 ? '+' : ms < 0 ? '−' : '±') + (Math.abs(ms) / 1000).toFixed(3); }

		function serialOf(id) { return id ? (tireLabel[id] || '?').replace(/ \(.*\)$/, '') : '—'; }
		// "Set 3", "Set 3*" (a tire swapped from another set) or "Mixed".
		function setLabel(setId, tires) {
			if (!tires || !Object.keys(tires).length) { return ''; }
			var st = setId ? setById[setId] : null;
			if (!st) { return 'Mixed'; }
			var same = TI.positions.every(function (pos) { return !st.tires[pos] || tires[pos] === st.tires[pos]; });
			return st.name + (same ? '' : '*');
		}
		function tiresTitle(tires) {
			return TI.positions.map(function (pos) { return pos + ' ' + serialOf(tires && tires[pos]); }).join(' · ');
		}
		function tireSelect(value, cls) {
			var sel = document.createElement('select');
			if (cls) { sel.className = cls; }
			sel.appendChild(cell('option', '—'));
			sel.lastChild.value = '';
			TI.tires.forEach(function (t) {
				var o = cell('option', t.label);
				o.value = t.id;
				sel.appendChild(o);
			});
			sel.value = value || '';
			return sel;
		}
		/**
		 * Until when an ongoing flag counts: now, or from a minute after
		 * telemetry was last seen, when it was last seen (the data is stale).
		 */
		function flagsUntil(telemetry, nowMs) {
			return S.liveUntil(nowMs, seenMs(telemetry), FLAG_STALE_S);
		}
		/** A read-out box: the value big, its label under it; bg from band(). */
		function readoutCell(container, label, value, cls, bg) {
			var div = document.createElement('div');
			if (cls) { div.className = cls; }
			if (bg) { div.style.background = bg.bg; div.style.color = bg.fg; }
			div.appendChild(cell('span', value === '' || value === null || value === undefined ? '—' : value, 'val'));
			div.appendChild(cell('span', label, 'lbl'));
			container.appendChild(div);
		}

		return {
			U: U, TI: TI, setById: setById, driverNames: driverNames,
			flagsUntil: flagsUntil, flagItems: flagItems, flagsStale: flagsStale, FLAG_STALE_S: FLAG_STALE_S,
			cell: cell, fmt: fmt, fmtClock: fmtClock, n1: n1, fuel: fuel, toLitres: toLitres, numOrNull: numOrNull,
			pOut: pOut, pIn: pIn, tOut: tOut, tIn: tIn, jugs: jugs, delta: delta, band: band, clockLen: clockLen,
			serialOf: serialOf, setLabel: setLabel, tiresTitle: tiresTitle, tireSelect: tireSelect, readoutCell: readoutCell
		};
	}

	return { create: create, band: band, clockLen: clockLen, numOrNull: numOrNull, flagItems: flagItems, flagsStale: flagsStale, FLAG_STALE_S: FLAG_STALE_S };
});
