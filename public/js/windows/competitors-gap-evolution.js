/*
 * Gap evolution: a control screen window, created by windows/competitors.js (RWCompetitorParts).
 */
(window.RWCompetitorParts = window.RWCompetitorParts || {})['gap-evolution'] = function (P) {
	'use strict';
	var FR = P.FR, K = P.K, el = P.el, foot = P.foot, note = P.note, redraw = P.redraw, signed = P.signed, svg = P.svg;

	// ── Gap evolution ───────────────────────────────────────────────────────

	// The car each one-rival window follows (Gap evolution, Head-to-head), by window.
	var rivalOf = {};

	/**
	 * The "#us vs [car]" bar for a window that follows one car of the set:
	 * the car picked there, else the one directly ahead in the set, else the
	 * first. Returns the car, or null (with a note) when the set is empty.
	 */
	/** An option for a car in our class: "#11 · P12 · +3.4 s", the gap from ours (+ behind us). */
	function classLabel(x) { return '#' + x.car + ' · P' + x.pos + (x.gapMs === null ? '' : ' · ' + signed(x.gapMs / 1000) + ' s'); }

	/**
	 * The bar's car picker. wide: any car in our class, nearest first, each with its place and gap; otherwise the
	 * comparison set. The picker is made once and its options are changed in place; while it has the focus the order
	 * is kept, so a position change cannot move the car under an open list.
	 */
	function rivalBar(body, c, id, wide) {
		var choices = id === 'gap-evolution' ? c.setFor(id) : c.set;
		var labels = {};
		if (wide) {
			var cc = FR.classChoices(c.session, c.car);
			choices = cc.map(function (x) { return x.car; });
			cc.forEach(function (x) { labels[x.car] = classLabel(x); });
		}
		if (!choices.length) { note(body, wide ? 'No other car in our class yet.' : 'No car to follow: pick a comparison set in the top bar.'); return null; }
		if (choices.indexOf(rivalOf[id]) < 0) {
			var us = c.session.byNumber(c.car);
			var ahead = choices.filter(function (n) { var x = c.session.byNumber(n); return x && x.classId === us.classId && (x.position || 999) < (us.position || 999); });
			rivalOf[id] = ahead.length ? ahead[ahead.length - 1] : choices[0];
		}
		body.textContent = '';
		var bar = K.slot(c.top, 'rival', function () {
			var b = el('div', 'cw-bar');
			var sel = el('select');
			sel.setAttribute('aria-label', 'The car to follow');
			sel.addEventListener('change', function () { rivalOf[id] = sel.value; redraw(id); });
			b.appendChild(el('span', 'muted'));
			b.appendChild(sel);
			return b;
		});
		bar.firstChild.textContent = '#' + c.car + ' vs ';
		var sel = bar.lastChild;
		if (wide && sel.ownerDocument.activeElement === sel) {
			choices = K.frozenOrder(Array.prototype.map.call(sel.options, function (o) { return o.value; }), choices);
		}
		K.options(sel, choices.map(function (n) { return { value: n, label: labels[n] || '#' + n }; }), rivalOf[id]);
		return rivalOf[id];
	}

	function drawGap(body, c) {
		var gapRival = rivalBar(body, c, 'gap-evolution');
		if (!gapRival) { return; }
		var g = FR.gapSeries(c.session, c.car, gapRival);
		if (g.points.length < 2) { body.appendChild(el('p', 'muted small', 'Not enough laps in common yet.')); return; }
		var last = g.points[g.points.length - 1];
		var proj = g.projection;
		var ahead10 = proj ? FR.projectGap(g, last.lap + 10) : null;
		var sum = el('p', 'cw-summary');
		sum.appendChild(el('strong', 'mono', signed(last.gapMs / 1000)));
		sum.appendChild(document.createTextNode(' s ' + (last.gapMs < 0 ? 'behind #' + gapRival : 'ahead of #' + gapRival) + ' after lap ' + last.lap));
		if (g.trendMsPerLap !== null) { sum.appendChild(document.createTextNode(' · trend ' + signed(g.trendMsPerLap / 1000, 2) + ' s/lap')); }
		if (ahead10 !== null) { sum.appendChild(document.createTextNode(' · projected ' + signed(ahead10 / 1000) + ' s at lap ' + (last.lap + 10))); }
		if (proj && proj.zeroLap) { sum.appendChild(document.createTextNode(' · the gap closes by lap ' + proj.zeroLap)); }
		body.appendChild(sum);
		body.appendChild(chart(g, last.lap + 10));
		foot(body, 'gap-evolution-help', ['Gap to #' + gapRival + ' over the last 30 laps and the next 10.', 'Gap: #' + gapRival + '’s race time minus ours at each lap count. + means they are behind.', 'Bars: our gain that lap.',
			'Filled dots: laps green for both.', 'Dashed line: the projection, fitted to the last 10 filled dots.', window.RWStrategy.GREEN_LAPS_RULE]);
	}

	function chart(g, toLap) {
		var W0 = 640, H0 = 220, padL = 44, padR = 8, padT = 10, padB = 22, gainH = 46;
		// The last 30 laps and the next 10: a stop or a red flag long ago would flatten the rest.
		var pts = g.points.slice(-30);
		var x0 = pts[0].lap, x1 = Math.max(toLap, pts[pts.length - 1].lap);
		var ys = pts.map(function (p) { return p.gapMs / 1000; });
		var pe = g.projection ? FR.projectGap(g, toLap) / 1000 : null;
		if (pe !== null) { ys.push(pe); }
		var ymin = Math.min.apply(null, ys.concat([0])), ymax = Math.max.apply(null, ys.concat([0]));
		if (ymax - ymin < 1) { ymax += 0.5; ymin -= 0.5; }
		var plotH = H0 - padT - padB - gainH;
		var X = function (lap) { return padL + (lap - x0) / Math.max(x1 - x0, 1) * (W0 - padL - padR); };
		var Y = function (s) { return padT + (ymax - s) / (ymax - ymin) * plotH; };
		var root = svg('svg', { viewBox: '0 0 ' + W0 + ' ' + H0, class: 'gap-chart', role: 'img', 'aria-label': 'Gap by lap' });
		root.appendChild(svg('line', { x1: padL, x2: W0 - padR, y1: Y(0), y2: Y(0), class: 'gc-zero' }));
		[ymin, 0, ymax].forEach(function (v) {
			if (v !== 0 && Math.abs(Y(v) - Y(0)) < 14) { return; }
			var t = svg('text', { x: padL - 4, y: Y(v) + 4, class: 'gc-axis', 'text-anchor': 'end' });
			t.textContent = signed(v, 0);
			root.appendChild(t);
		});
		var d = pts.map(function (p, i) { return (i ? 'L' : 'M') + X(p.lap).toFixed(1) + ' ' + Y(p.gapMs / 1000).toFixed(1); }).join(' ');
		root.appendChild(svg('path', { d: d, class: 'gc-line' }));
		pts.forEach(function (p) {
			root.appendChild(svg('circle', { cx: X(p.lap).toFixed(1), cy: Y(p.gapMs / 1000).toFixed(1), r: 2.2, class: p.green ? 'gc-dot' : 'gc-dot gc-off' }));
		});
		if (g.projection) {
			var la = pts[pts.length - 1].lap;
			root.appendChild(svg('line', { x1: X(la), y1: Y(FR.projectGap(g, la) / 1000), x2: X(toLap), y2: Y(pe), class: 'gc-proj' }));
		}
		// Gain per lap as bars under the chart.
		var gains = pts.filter(function (p) { return p.gainMs !== null; });
		var gmax = Math.max.apply(null, gains.map(function (p) { return Math.min(Math.abs(p.gainMs) / 1000, 10); }).concat([1]));
		var gy = H0 - padB - gainH / 2;
		root.appendChild(svg('line', { x1: padL, x2: W0 - padR, y1: gy, y2: gy, class: 'gc-zero' }));
		var bw = Math.max((W0 - padL - padR) / Math.max(x1 - x0, 1) - 1, 1);
		gains.forEach(function (p) {
			var v = Math.max(Math.min(p.gainMs / 1000, 10), -10);
			var h = Math.abs(v) / gmax * (gainH / 2 - 2);
			root.appendChild(svg('rect', { x: (X(p.lap) - bw / 2).toFixed(1), y: (v >= 0 ? gy - h : gy).toFixed(1), width: bw.toFixed(1), height: Math.max(h, 0.5).toFixed(1),
				class: 'gc-bar ' + (v >= 0 ? 'gc-gain' : 'gc-loss') + (p.green ? '' : ' gc-off') }));
		});
		[x0, Math.round((x0 + x1) / 2), x1].forEach(function (lap, i) {
			var t = svg('text', { x: X(lap), y: H0 - 6, class: 'gc-axis', 'text-anchor': ['start', 'middle', 'end'][i] });
			t.textContent = 'lap ' + lap;
			root.appendChild(t);
		});
		return root;
	}

	return { drawGap: drawGap, rivalBar: rivalBar };
};
