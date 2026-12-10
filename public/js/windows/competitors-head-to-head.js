/*
 * Head-to-head: a control screen window, created by windows/competitors.js (RWCompetitorParts).
 */
(window.RWCompetitorParts = window.RWCompetitorParts || {})['head-to-head'] = function (P) {
	'use strict';
	var FR = P.FR, el = P.el, foot = P.foot, lapText = P.lapText, rivalBar = P.rivalBar, signed = P.signed;

	// ── Head-to-head ────────────────────────────────────────────────────────

	function lapCell(x) {
		var td = el('td', 'num mono' + (x.green ? '' : ' h2h-off'), lapText(x.lapMs / 1000));
		var why = x.pit ? 'pit lap' : x.green ? '' : 'not a green racing lap (' + (x.flag || '') + ')';
		if (why) { td.title = why; }
		if (x.pit) { td.appendChild(el('span', 'h2h-pit', ' P')); }
		return td;
	}
	function whoCell(x) { return el('td', 'muted small', 'S' + x.stint + (x.driver ? ' · ' + x.driver : '')); }

	function drawHeadToHead(body, c) {
		var rival = rivalBar(body, c, 'head-to-head', true);
		if (!rival) { return; }
		var h = FR.headToHead(c.session, c.car, rival);
		if (!h.rows.length) { body.appendChild(el('p', 'muted small', 'No laps in common yet.')); return; }
		var last = h.rows[h.rows.length - 1];
		var sum = el('p', 'cw-summary');
		if (last.gapMs !== null) {
			sum.appendChild(el('strong', 'mono', signed(last.gapMs / 1000)));
			sum.appendChild(document.createTextNode(' s ' + (last.gapMs < 0 ? 'behind #' + rival : 'ahead of #' + rival) + ' after lap ' + last.lap));
		}
		if (h.meanGreenDeltaMs !== null) {
			sum.appendChild(document.createTextNode(' · ' + signed(h.meanGreenDeltaMs / 1000, 2) + ' s/lap on ' + h.greenLaps + ' laps green for both (' + (h.meanGreenDeltaMs >= 0 ? 'we are quicker' : 'they are quicker') + ')'));
		}
		body.appendChild(sum);
		var wrap = el('div', 'table-scroll');
		var t = el('table', 'grid h2h-table');
		var head = el('tr');
		[['Lap', 'num'], ['#' + c.car, 'num'], ['', ''], ['#' + rival, 'num'], ['', ''], ['Δ lap', 'num'], ['Gap', 'num']].forEach(function (x) { head.appendChild(el('th', x[1], x[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		t.appendChild(thead);
		var tb = el('tbody');
		// Newest first; a line where either car starts a new stint.
		h.rows.slice().reverse().forEach(function (r, i, all) {
			var older = all[i + 1];
			var tr = el('tr', older && (older.us.stint !== r.us.stint || older.them.stint !== r.them.stint) ? 'h2h-stint' : '');
			tr.appendChild(el('td', 'num', String(r.lap)));
			tr.appendChild(lapCell(r.us));
			tr.appendChild(whoCell(r.us));
			tr.appendChild(lapCell(r.them));
			tr.appendChild(whoCell(r.them));
			var both = r.us.green && r.them.green;
			tr.appendChild(el('td', 'num mono' + (!both ? ' h2h-off' : r.deltaMs > 50 ? ' good' : r.deltaMs < -50 ? ' bad' : ''), signed(r.deltaMs / 1000, 2)));
			tr.appendChild(el('td', 'num mono', r.gapMs === null ? '' : signed(r.gapMs / 1000)));
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		wrap.appendChild(t);
		body.appendChild(wrap);
		foot(body, 'head-to-head-help', ['Each lap, us against one rival.', 'Pick any car in our class, nearest first.', 'Δ lap: their lap time minus ours. + means we were quicker that lap.', 'Gap: their race time minus ours after that lap. + means they are behind.',
			'S: the stint, then the driver. A stint ends on the lap its stop is in.', 'Grey: not a green racing lap for that car.', 'P: a pit lap.', window.RWStrategy.GREEN_LAPS_RULE].concat(FR.sourceItems(h.source)));
	}

	return { drawHeadToHead: drawHeadToHead };
};
