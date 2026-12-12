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

	/**
	 * The race report's drivers filter: a number field (data-min-laps="<table id>") hides the table's rows
	 * (data-laps) under it as it changes, keeps the "N of M" count, and puts the number in the address (?laps=)
	 * and in the session form, so a reload, a link or another session keeps it. The server applies the same
	 * filter, so the page is right before this runs, and without it.
	 */
	function setUpLapFilter(input) {
		var table = document.getElementById(input.getAttribute('data-min-laps'));
		if (!table) {
			return;
		}
		var rows = table.querySelectorAll('tbody tr[data-laps]');
		var count = document.querySelector('[data-shown-of="' + table.id + '"]');
		var none = document.querySelector('[data-none-for="' + table.id + '"]');
		function apply() {
			var min = Math.max(0, parseInt(input.value, 10) || 0);
			var shown = 0;
			rows.forEach(function (row) {
				var keep = parseInt(row.getAttribute('data-laps'), 10) >= min;
				row.hidden = !keep;
				shown += keep ? 1 : 0;
			});
			if (count) {
				count.textContent = shown + ' of ' + rows.length;
			}
			var printed = document.querySelector('[data-print-of="' + table.id + '"]');
			if (printed) {
				printed.textContent = shown + ' of ' + rows.length + ' drivers: those with at least ' + min + ' laps.';
			}
			if (none) {
				none.hidden = shown > 0;
			}
			document.querySelectorAll('input[data-laps-copy]').forEach(function (el) { el.value = String(min); });
			if (window.history && window.URL) {
				var url = new URL(window.location.href);
				url.searchParams.set('laps', String(min));
				window.history.replaceState(window.history.state, '', url.toString());
			}
		}
		input.addEventListener('input', apply);
		// Enter applies here; it doesn't reload the page.
		input.form.addEventListener('submit', function (ev) { ev.preventDefault(); apply(); });
	}

	/**
	 * A sortable report table (table[data-sortable]): each heading with data-sort ("num" or "text") becomes a
	 * button that sorts the rows by that column's data-v. The first click puts the best first (data-better: "low"
	 * for lap times, "high" for lap counts; text A to Z), the next reverses. A cell with no value always goes last.
	 * The data-rank column is renumbered by the column sorted on, best = 1, whichever way it's shown.
	 */
	function setUpSort(table) {
		var heads = Array.prototype.slice.call(table.tHead.rows[0].cells);
		var rankCol = heads.findIndex(function (th) { return th.hasAttribute('data-rank'); });
		var body = table.tBodies[0];
		Array.prototype.forEach.call(body.rows, function (row, i) { row.setAttribute('data-order', String(i)); });

		function key(row, col, kind) {
			var v = row.cells[col].getAttribute('data-v');
			if (v === null || v === '') {
				return null;
			}
			return kind === 'num' ? parseFloat(v) : v;
		}
		function compare(a, b, kind) {
			return kind === 'num' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
		}
		// Rows best first by a column, blanks last; ties keep the page's order.
		function bestFirst(col, kind, better) {
			var rows = Array.prototype.slice.call(body.rows);
			return rows.sort(function (ra, rb) {
				var a = key(ra, col, kind);
				var b = key(rb, col, kind);
				if (a === null || b === null) {
					return a === null && b === null ? 0 : (a === null ? 1 : -1);
				}
				var c = compare(a, b, kind);
				return (better === 'high' ? -c : c) || (+ra.getAttribute('data-order') - +rb.getAttribute('data-order'));
			});
		}
		function sortBy(th, reverse) {
			var col = heads.indexOf(th);
			var kind = th.getAttribute('data-sort');
			var better = th.getAttribute('data-better') || 'low';
			var rows = bestFirst(col, kind, better);
			if (rankCol >= 0 && th.hasAttribute('data-better')) {
				rows.forEach(function (row, i) { row.cells[rankCol].textContent = String(i + 1); });
			}
			if (reverse) {
				// Reversed, but a blank is still last.
				var blanks = rows.filter(function (row) { return key(row, col, kind) === null; });
				rows = rows.filter(function (row) { return key(row, col, kind) !== null; }).reverse().concat(blanks);
			}
			rows.forEach(function (row) { body.appendChild(row); });
			var lowFirst = better === 'low' ? !reverse : reverse;
			heads.forEach(function (h) {
				if (h !== th) {
					h.removeAttribute('aria-sort');
				}
			});
			th.setAttribute('aria-sort', lowFirst ? 'ascending' : 'descending');
			th.setAttribute('data-reversed', reverse ? '1' : '0');
		}

		heads.forEach(function (th) {
			if (!th.hasAttribute('data-sort')) {
				return;
			}
			var button = document.createElement('button');
			button.type = 'button';
			button.className = 'th-sort';
			while (th.firstChild) {
				button.appendChild(th.firstChild);
			}
			th.appendChild(button);
			button.addEventListener('click', function () {
				var active = th.hasAttribute('aria-sort');
				sortBy(th, active && th.getAttribute('data-reversed') !== '1');
			});
		});
	}

	function init() {
		document.querySelectorAll('svg.rpt-svg[data-chart]').forEach(setUp);
		document.querySelectorAll('input[data-min-laps]').forEach(setUpLapFilter);
		document.querySelectorAll('table[data-sortable]').forEach(setUpSort);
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
