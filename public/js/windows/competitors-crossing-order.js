/*
 * Crossing order: a control screen window, created by windows/competitors.js (RWCompetitorParts).
 */
(window.RWCompetitorParts = window.RWCompetitorParts || {})['crossing-order'] = function (P) {
	'use strict';
	var FR = P.FR, K = P.K, el = P.el, foot = P.foot, redraw = P.redraw;

	// ── Crossing order ──────────────────────────────────────────────────────

	var CROSSINGS_KEY = 'rw.screen.crossings';
	var CROSSINGS_N = [10, 20, 40];

	function crossingsN() {
		var n = 20;
		try { n = Number(window.localStorage.getItem(CROSSINGS_KEY)) || 20; } catch (e) { /* private mode */ }
		return CROSSINGS_N.indexOf(n) >= 0 ? n : 20;
	}

	/** A place change as "▲2", "▼1" or "–" (none), with its class for colour. */
	function changeCell(d) {
		var td = el('td', 'num mono' + (d > 0 ? ' good' : d < 0 ? ' bad' : ' muted'));
		td.textContent = d === null ? '' : d > 0 ? '▲' + d : d < 0 ? '▼' + (-d) : '–';
		return td;
	}

	function drawCrossings(body, c) {
		var n = crossingsN();
		var o = FR.crossingOrder(c.session, c.car, c.setFor('crossing-order'), n);
		body.textContent = '';
		var bar = K.slot(c.top, 'count', function () {
			var b = el('div', 'cw-bar');
			b.appendChild(el('span', 'muted', 'Last'));
			var sel = el('select');
			sel.setAttribute('aria-label', 'How many crossings');
			CROSSINGS_N.forEach(function (k) { var op = el('option', '', String(k)); op.value = String(k); sel.appendChild(op); });
			sel.addEventListener('change', function () {
				try { window.localStorage.setItem(CROSSINGS_KEY, sel.value); } catch (e) { /* private mode */ }
				redraw('crossing-order');
			});
			b.appendChild(sel);
			b.appendChild(el('span', 'muted', 'line crossings'));
			return b;
		});
		K.options(bar.querySelector('select'), CROSSINGS_N.map(function (k) { return { value: String(k), label: String(k) }; }), String(n));
		if (!o.rows.length) { body.appendChild(el('p', 'muted small', 'No line crossings yet.')); return; }
		var wrap = el('div', 'table-scroll');
		var t = el('table', 'grid crossings-table');
		var head = el('tr');
		[['Race time', 'num'], ['Car', ''], ['Class', ''], ['Lap', 'num'], ['Lap time', 'num'], ['Pos', 'num'], ['', 'num'], ['In class', 'num'], ['', 'num'], ['', '']]
			.forEach(function (h) { head.appendChild(el('th', h[1], h[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		t.appendChild(thead);
		var tb = el('tbody');
		o.rows.forEach(function (r) {
			var tr = el('tr', 'xo-' + r.role);
			tr.appendChild(el('td', 'num mono', window.RWStrategy.fmtMs(r.totalMs, true, 0)));
			tr.appendChild(el('td', 'mono', '#' + r.car));
			tr.appendChild(el('td', 'muted', r.cls));
			tr.appendChild(el('td', 'num', String(r.lap)));
			tr.appendChild(el('td', 'num mono', window.RWStrategy.fmtMs(r.lapMs)));
			tr.appendChild(el('td', 'num', 'P' + r.position));
			tr.appendChild(changeCell(r.change));
			tr.appendChild(el('td', 'num', 'P' + r.classPosition));
			tr.appendChild(changeCell(r.classChange));
			tr.appendChild(el('td', 'muted small', r.pit ? 'pit' : ''));
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		wrap.appendChild(t);
		body.appendChild(wrap);
		foot(body, 'crossings-help', ['Each car’s line crossings, newest first.', 'Pos: the car’s place as it crossed, overall and in class.', 'Place: one more than the cars that finished that lap first.', 'Arrow: the places it gained or lost on that lap.',
			'#' + c.car + ' is orange. The comparison set is bold.'].concat(o.source ? FR.sourceItems(o.source) : []));
	}

	return { drawCrossings: drawCrossings };
};
