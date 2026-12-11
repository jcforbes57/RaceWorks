/*
 * Data report charts (Reports\Chart draws them as SVG on the server): the hover readout. Over a chart, a line
 * marks the nearest lap and a box lists that lap's values, in the legend's colours. The lap table under each
 * section has the same numbers for anyone not using a pointer.
 */
(function () {
	'use strict';

	// The same rules as Builder::format: lap times as 1:45.091, else decimals by size.
	function format(v, s) {
		if (v === null || v === undefined) {
			return '–';
		}
		if (s.lap) {
			var ms = Math.round(Math.abs(v) * 1000);
			var sec = ((ms % 60000) / 1000).toFixed(3);
			return (v < 0 ? '−' : '') + Math.floor(ms / 60000) + ':' + (sec.length < 6 ? '0' : '') + sec;
		}
		var d = s.decimals !== null ? s.decimals : (Math.abs(v) >= 10 ? 1 : 2);
		return v.toFixed(d).replace('-', '−') + (s.unit && s.unit !== 's' ? ' ' + s.unit : '');
	}

	function setUp(svg) {
		var d;
		try {
			d = JSON.parse(svg.getAttribute('data-chart'));
		} catch (e) {
			return;
		}
		var plot = svg.parentNode;
		var cross = svg.querySelector('.rpt-cross');
		var tip = document.createElement('div');
		tip.className = 'rpt-tip';
		tip.hidden = true;
		plot.appendChild(tip);

		function xToPx(x) {
			return d.left + (x - d.xmin + 0.5) / (d.xmax - d.xmin + 1) * d.plot;
		}

		function show(ev) {
			var box = svg.getBoundingClientRect();
			var vx = (ev.clientX - box.left) / box.width * d.w;
			var want = d.xmin - 0.5 + (vx - d.left) / d.plot * (d.xmax - d.xmin + 1);
			var best = 0;
			for (var i = 1; i < d.xs.length; i++) {
				if (Math.abs(d.xs[i] - want) < Math.abs(d.xs[best] - want)) {
					best = i;
				}
			}
			var px = xToPx(d.xs[best]);
			cross.setAttribute('x1', px);
			cross.setAttribute('x2', px);
			cross.setAttribute('visibility', 'visible');
			tip.textContent = '';
			var head = document.createElement('div');
			head.className = 'rpt-tip-head';
			head.textContent = d.labels[best];
			tip.appendChild(head);
			d.series.forEach(function (s) {
				var row = document.createElement('div');
				row.className = 'rpt-tip-row';
				row.style.setProperty('--k', 'var(--rpt-' + (s.color === null ? 'neutral' : s.color) + ')');
				var name = document.createElement('span');
				name.textContent = s.name;
				var val = document.createElement('b');
				val.textContent = format(s.values[best], s);
				row.appendChild(name);
				row.appendChild(val);
				tip.appendChild(row);
			});
			tip.hidden = false;
			// Beside the line, on whichever side has room.
			var left = px / d.w * box.width;
			var right = left > box.width / 2;
			tip.style.left = right ? '' : (left + 12) + 'px';
			tip.style.right = right ? (box.width - left + 12) + 'px' : '';
		}

		function hide() {
			cross.setAttribute('visibility', 'hidden');
			tip.hidden = true;
		}

		svg.addEventListener('pointermove', show);
		svg.addEventListener('pointerleave', hide);
	}

	function init() {
		document.querySelectorAll('svg.rpt-svg[data-chart]').forEach(setUp);
		// A printed report has its lap tables open.
		window.addEventListener('beforeprint', function () {
			document.querySelectorAll('details.rpt-laps').forEach(function (el) { el.open = true; });
		});
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
