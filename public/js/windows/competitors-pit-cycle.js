/*
 * Pit cycle: a control screen window, created by windows/competitors.js (RWCompetitorParts).
 */
(window.RWCompetitorParts = window.RWCompetitorParts || {})['pit-cycle'] = function (P) {
	'use strict';
	var FR = P.FR, el = P.el, foot = P.foot, note = P.note, ourWindow = P.ourWindow, svg = P.svg;
	// Pit cycle's From column: what set a rival's close (RWFieldRace.pitCycle closeBy).
	var CLOSE_BY = { tank: 'own tank', 'class': 'class range', caution: 'longest stint', stint: 'this stint' };

	// ── Pit cycle ───────────────────────────────────────────────────────────

	function drawPitCycle(body, c) {
		var rows = FR.pitCycle(c.session, c.car, c.setFor('pit-cycle'), c.car === c.ours ? ourWindow() : null);
		body.textContent = '';
		if (!rows.length) { note(body, 'No cars to show.'); return; }
		var us = rows[0].us ? rows[0] : null;
		var wrap = el('div', 'table-scroll');
		var t = el('table', 'grid cycle-table');
		var head = el('tr');
		[['Car', ''], ['Since stop', 'num'], ['Window', ''], ['From now', ''], ['From', '']].forEach(function (x) { head.appendChild(el('th', x[1], x[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		t.appendChild(thead);
		var tb = el('tbody');
		rows.forEach(function (r) {
			var tr = el('tr', r.us ? 'ft-us-row' : '');
			tr.appendChild(el('td', 'mono', '#' + r.car + (r.cls && !r.us ? ' ' + r.cls : '')));
			tr.appendChild(el('td', 'num', r.sinceStop === null ? '' : (r.sinceKnown ? '' : '≥') + r.sinceStop));
			tr.appendChild(el('td', 'mono', r.close === null ? '' : 'L' + r.open + (r.close !== r.open ? '–' + r.close : '')));
			tr.appendChild(el('td', r.close === null ? 'muted small' : '', r.close === null ? r.why : r.close <= r.laps ? 'due now' : 'in ' + Math.max(r.open - r.laps, 0) + (r.close !== r.open ? '–' + (r.close - r.laps) : '') + ' laps'));
			tr.appendChild(el('td', 'muted small', r.basis === 'fuel' ? 'our fuel model' : r.closeBy ? CLOSE_BY[r.closeBy] + ', ' + r.tankLaps + ' laps' : ''));
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		wrap.appendChild(t);
		body.appendChild(wrap);
		var ourCar = c.session.byNumber(c.car);
		var ourPace = FR.laps(c.session, c.car) ? FR.laps(c.session, c.car).greenMs : null;
		if (ourCar && ourCar.totalMs !== null && ourPace) { body.appendChild(cycleChart(rows, ourCar, ourPace)); }
		foot(body, 'pit-cycle-help', ['When each car’s next stop should fall, if it stays green.', 'Window: the laps, in each car’s own count, its next stop should fall in.', 'Ours: the run sheet’s next stop window. With none yet, worked out as theirs.',
			'Theirs: from their shortest to their longest full tank so far, in laps.', 'A caution can cut a tank short.', 'So a window never closes before the class’s usual longest tank.',
			'Timeline: every window at each car’s green pace, in our laps from now.', 'Shaded: where a rival’s window overlaps ours.'].concat(FR.sourceItems(FR.laps(c.session, c.car) ? FR.laps(c.session, c.car).source : 'inferred')));
	}

	function cycleChart(rows, ourCar, ourPace) {
		var drawn = rows.filter(function (r) { return r.startMs !== null; });
		var W0 = 640, padL = 70, padR = 10, rowH = 18, top = 6, H0 = top + drawn.length * rowH + 24;
		var now = ourCar.totalMs;
		var end = Math.max.apply(null, drawn.map(function (r) { return r.endMs; }).concat([now + 10 * ourPace]));
		var lapsAcross = Math.ceil((end - now) / ourPace);
		var X = function (ms) { return padL + Math.max(ms - now, 0) / (lapsAcross * ourPace) * (W0 - padL - padR); };
		var root = svg('svg', { viewBox: '0 0 ' + W0 + ' ' + H0, class: 'cycle-chart', role: 'img', 'aria-label': 'Pit windows on one timeline' });
		var ours = drawn.filter(function (r) { return r.us; })[0];
		drawn.forEach(function (r, i) {
			var y = top + i * rowH;
			var label = svg('text', { x: padL - 6, y: y + rowH - 6, class: 'gc-axis', 'text-anchor': 'end' });
			label.textContent = '#' + r.car;
			root.appendChild(label);
			root.appendChild(svg('rect', { x: X(r.startMs).toFixed(1), y: y + 3, width: Math.max(X(r.endMs) - X(r.startMs), 3).toFixed(1), height: rowH - 6, class: r.us ? 'cy-bar cy-us' : 'cy-bar' }));
			if (ours && !r.us) {
				var a = Math.max(ours.startMs, r.startMs), b = Math.min(ours.endMs, r.endMs);
				if (b > a) { root.appendChild(svg('rect', { x: X(a).toFixed(1), y: y + 3, width: Math.max(X(b) - X(a), 2).toFixed(1), height: rowH - 6, class: 'cy-overlap' })); }
			}
		});
		var axisY = top + drawn.length * rowH + 14;
		var step = lapsAcross > 40 ? 10 : 5;
		for (var k = 0; k <= lapsAcross; k += step) {
			var tx = svg('text', { x: X(now + k * ourPace), y: axisY, class: 'gc-axis', 'text-anchor': k === 0 ? 'start' : 'middle' });
			tx.textContent = k === 0 ? 'now' : '+' + k;
			root.appendChild(tx);
			root.appendChild(svg('line', { x1: X(now + k * ourPace), x2: X(now + k * ourPace), y1: top, y2: axisY - 10, class: 'cy-grid' }));
		}
		return root;
	}

	return { drawPitCycle: drawPitCycle };
};
