/*
 * Driver report: a control screen window, created by windows/competitors.js (RWCompetitorParts).
 */
(window.RWCompetitorParts = window.RWCompetitorParts || {})['driver-report'] = function (P) {
	'use strict';
	var FR = P.FR, boot = P.boot, el = P.el, foot = P.foot, hub = P.hub, noDataRow = P.noDataRow, note = P.note, pickBar = P.pickBar, pickedDriverLabel = P.pickedDriverLabel, picks = P.picks, signed = P.signed;

	// ── Driver report ───────────────────────────────────────────────────────

	function paceText(ms) {
		if (ms === null || ms === undefined || !isFinite(ms)) { return ''; }
		var s = ms / 1000;
		var m = Math.floor(s / 60);
		var r = s - m * 60;
		return m + ':' + (r < 10 ? '0' : '') + r.toFixed(2);
	}
	function driveText(ms) {
		if (!ms) { return ''; }
		var min = Math.round(ms / 60000);
		return Math.floor(min / 60) + ':' + ('0' + (min % 60)).slice(-2);
	}
	var DRIVER_NAMES = {};
	(boot.drivers || []).forEach(function (d) { DRIVER_NAMES[d.id] = d.name; });

	/** Our car's drivers from the sheet's own laps; the class row from live timing when there is any. c may be { why } (no field). */
	function drawDriverReport(body, c) {
		var v = hub.get('sheet') || {};
		var L = FR.sheetLaps(v.rows || []);
		var field = c.why ? null : c.session;
		var r = FR.driverReport(L, field, c.why ? '' : c.ours);
		var extra = picks().drivers;
		pickBar(c.top, 'drivers', { label: 'Add driver', empty: 'No other car’s drivers in the timing.',
			groups: FR.driverChoices(field, c.ours).map(function (k) {
				return { label: '#' + k.car + (k.cls ? ' ' + k.cls : ''), items: k.drivers.map(function (d) { return { value: k.car + '|' + d, label: d }; }) };
			}),
			picked: extra.map(function (v) { return { value: v, label: pickedDriverLabel(v) }; }) });
		body.textContent = '';
		if (!r.drivers.length && !extra.length) { note(body, 'No laps with a driver on the sheet yet.'); return; }
		var wrap = el('div', 'table-scroll');
		var table = el('table', 'grid driver-report');
		var cols = [['Driver', ''], ['Stints', 'num'], ['Laps', 'num'], ['Drive', 'num'], ['Green', 'num'], ['Best 5', 'num'], ['IQR', 'num'], ['Fall-off', 'num'], ['Pit in', 'num'], ['Pit out', 'num']];
		var head = el('tr');
		cols.forEach(function (x) { head.appendChild(el('th', x[1], x[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		table.appendChild(thead);
		var tb = el('tbody');
		var ref = r.classRef;
		function row(label, f, cls, title) {
			var tr = el('tr', cls);
			var name = el('td', '', label);
			if (title) { name.title = title; }
			tr.appendChild(name);
			tr.appendChild(el('td', 'num', f.stints === null ? '' : String(Math.round(f.stints))));
			tr.appendChild(el('td', 'num', f.laps === null ? '' : String(Math.round(f.laps))));
			tr.appendChild(el('td', 'num mono', driveText(f.driveMs)));
			[['greenMs', 'green racing laps', 'greenLaps'], ['best5Ms', '', null]].forEach(function (k) {
				var td = el('td', 'num mono', paceText(f[k[0]]));
				var bits = [];
				if (k[2] && f[k[2]] !== null) { bits.push(Math.round(f[k[2]]) + ' ' + k[1]); }
				if (ref && f !== ref && f[k[0]] !== null && ref[k[0]] !== null) { bits.push(signed((f[k[0]] - ref[k[0]]) / 1000, 2) + ' s to the class reference'); }
				td.title = bits.join('; ');
				tr.appendChild(td);
			});
			tr.appendChild(el('td', 'num mono', f.iqrMs === null ? '' : (f.iqrMs / 1000).toFixed(2)));
			var fo = f.falloffMsPerLap;
			tr.appendChild(el('td', 'num mono' + (fo === null ? '' : fo > 100 ? ' bad' : fo < -100 ? ' good' : ''), fo === null ? '' : signed(fo / 1000, 2)));
			[['inLossMs', 'inLaps', 'inLapMs', 'in-lap'], ['outLossMs', 'outLaps', 'outLapMs', 'out-lap']].forEach(function (k) {
				var none = f[k[0]] === null;
				var td = el('td', 'num mono', none ? '—' : signed(f[k[0]] / 1000, 1));
				var n = Math.round(f[k[1]]);
				td.title = none ? 'No green-flag stops' : n + (n === 1 ? ' green-flag stop' : ' green-flag stops') + '; median ' + k[3] + ' ' + paceText(f[k[2]]);
				tr.appendChild(td);
			});
			tb.appendChild(tr);
		}
		r.drivers.forEach(function (d) { row(DRIVER_NAMES[d.driver] || 'Unknown driver', d, ''); });
		row('Car', r.car, 'dr-car');
		if (ref) { row(ref.cls + ' top ' + ref.cars.length, ref, 'dr-class muted', 'Median of #' + ref.cars.join(', #')); }
		extra.forEach(function (v, i) {
			var cut = v.indexOf('|');
			var f = FR.otherDriver(field, v.slice(0, cut), v.slice(cut + 1));
			if (f) { row(pickedDriverLabel(v), f, 'dr-pick' + (i === 0 ? ' dr-pick-first' : '')); } else { tb.appendChild(noDataRow(pickedDriverLabel(v), cols.length)); }
		});
		table.appendChild(tb);
		wrap.appendChild(table);
		body.appendChild(wrap);
		foot(body, 'driver-report-help', ['Our car’s drivers from this run sheet, one row each, with the class reference below.'].concat(r.footnote, ['Add driver: another car’s driver, from live timing. “no data”: not in the timing now.'], ref ? [] : ['No class row: ' + (c.why || 'no class timing.')]));
	}

	return { drawDriverReport: drawDriverReport };
};
