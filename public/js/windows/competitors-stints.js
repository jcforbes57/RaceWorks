/*
 * Stints: a control screen window, created by windows/competitors.js (RWCompetitorParts).
 */
(window.RWCompetitorParts = window.RWCompetitorParts || {})['stints'] = function (P) {
	'use strict';
	var FR = P.FR, el = P.el, foot = P.foot, lapText = P.lapText, noDataRow = P.noDataRow, note = P.note, pickBar = P.pickBar, picks = P.picks, signed = P.signed;

	// ── Stints ──────────────────────────────────────────────────────────────

	function drawStints(body, c) {
		var extra = picks().cars;
		var set = c.setFor('stints');
		var shown = [String(c.car)].concat(set.map(String));
		var byClass = {};
		var classOrder = [];
		c.session.order().forEach(function (k) {
			var n = String(k.number);
			if (shown.indexOf(n) >= 0) { return; }
			var cls = c.session.classes[k.classId] || '';
			if (!byClass[cls]) { byClass[cls] = []; classOrder.push(cls); }
			byClass[cls].push({ value: n, label: '#' + n + (cls ? ' ' + cls : '') });
		});
		pickBar(c.top, 'cars', { label: 'Add car', empty: 'No other cars in the timing.',
			groups: classOrder.map(function (cls) { return { label: cls || 'No class', items: byClass[cls] }; }),
			picked: extra.map(function (n) { return { value: n, label: '#' + n }; }) });
		var t = FR.stintTable(c.session, c.car, set.concat(extra.filter(function (n) { return shown.indexOf(n) < 0; })));
		var missing = extra.filter(function (n) { return !t.some(function (row) { return row.car === n; }); });
		body.textContent = '';
		if (!t.length) { note(body, 'No stints yet.'); return; }
		var wrap = el('div', 'table-scroll');
		var table = el('table', 'grid stints-table');
		var head = el('tr');
		[['Car', ''], ['Stint', 'num'], ['Laps', 'num'], ['', ''], ['Driver', ''], ['Green pace', 'num'], ['Fall-off', 'num']].forEach(function (x) { head.appendChild(el('th', x[1], x[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		table.appendChild(thead);
		var tb = el('tbody');
		var source = 'inferred';
		t.forEach(function (row) {
			if (row.source === 'redmist') { source = 'redmist'; }
			row.stints.forEach(function (st, i) {
				var tr = el('tr', (row.us ? 'ft-us-row' : '') + (i === 0 ? ' st-first' : ''));
				tr.appendChild(el('td', 'mono', i === 0 ? '#' + row.car + (row.cls && !row.us ? ' ' + row.cls : '') : ''));
				tr.appendChild(el('td', 'num', 'S' + st.n + (st.complete ? '' : ' •')));
				tr.appendChild(el('td', 'num', String(st.laps)));
				tr.appendChild(el('td', 'muted small', 'L' + st.from + '–' + st.to));
				tr.appendChild(el('td', '', st.driver || ''));
				var pace = el('td', 'num mono', st.greenMs === null ? '' : lapText(st.greenMs / 1000));
				pace.title = st.greenLaps + ' green racing laps';
				tr.appendChild(pace);
				var f = st.falloffMsPerLap;
				tr.appendChild(el('td', 'num mono' + (f === null ? '' : f > 100 ? ' bad' : f < -100 ? ' good' : ''), f === null ? '' : signed(f / 1000, 2)));
				tb.appendChild(tr);
			});
		});
		missing.forEach(function (n) { tb.appendChild(noDataRow('#' + n, 7)); });
		table.appendChild(tb);
		wrap.appendChild(table);
		body.appendChild(wrap);
		foot(body, 'stints-help', ['Our car, then the comparison set, one row per stint.', 'A stint ends on the lap its stop is in. • means still running.', 'Driver: who drove most of it.', 'Green pace: the median green racing lap.',
			'Fall-off: seconds slower per lap, the median slope. + means slowing.', 'Fall-off is blank under 5 green laps.', 'Add car: any other car in the timing. “no data” means it is not in the timing now.', window.RWStrategy.GREEN_LAPS_RULE].concat(FR.sourceItems(source)));
	}

	return { drawStints: drawStints };
};
