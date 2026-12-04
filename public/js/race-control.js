/*
 * Race-control messages on the run sheet, from the series' public sheet
 * (StrategyController::raceControl). The server reads the sheet (shared by
 * every screen, every 20 s); this draws:
 *   #rc-ours        a strip for our cars: penalties, warning count, latest call
 *   #race-control   the day's log, newest first, filterable
 * Rows new since the last look are highlighted for a moment.
 */
(function () {
	'use strict';
	var section = document.getElementById('race-control');
	var strip = document.getElementById('rc-ours');
	if (!section) { return; }
	var body = document.getElementById('rc-rows');
	var empty = document.getElementById('rc-empty');
	var source = document.getElementById('rc-source');
	var filter = 'all';
	var data = null;
	var seen = null;   // keys of rows already shown

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined && text !== null) { e.textContent = text; }
		return e;
	}
	function key(r) { return [r.time, r.cars.join('/'), r.note, r.penalty].join('|'); }
	function cars(list) { return list.map(function (c) { return '#' + c; }).join(' / '); }

	function drawStrip() {
		strip.textContent = '';
		var sums = (data && data.summary) || [];
		if (!sums.length) { strip.hidden = true; return; }
		strip.hidden = false;
		sums.forEach(function (s) {
			var box = el('div', 'rc-car' + (s.penalties.length ? ' has-penalty' : ''));
			box.appendChild(el('strong', 'rc-num', '#' + s.car));
			s.penalties.forEach(function (p) {
				box.appendChild(el('span', 'rc-chip penalty', p.action + ' · ' + p.note + ' · ' + p.time));
			});
			if (s.warnings) { box.appendChild(el('span', 'rc-chip warning', s.warnings + (s.warnings === 1 ? ' warning' : ' warnings'))); }
			var l = s.latest;
			if (l) { box.appendChild(el('span', 'rc-latest', 'Latest ' + l.time + ': ' + l.note + (l.penalty ? ' → ' + l.penalty : ''))); }
			strip.appendChild(box);
		});
	}

	function drawLog() {
		body.textContent = '';
		var rows = (data && data.rows) || [];
		var shown = rows.filter(function (r) {
			if (filter === 'ours') { return r.ours; }
			if (filter === 'calls') { return r.kind === 'warning' || r.kind === 'penalty'; }
			return true;
		});
		var fresh = {};
		rows.forEach(function (r) { var k = key(r); if (seen && !seen[k]) { fresh[k] = true; } });
		shown.forEach(function (r) {
			var tr = el('tr', 'rc-' + r.kind + (r.ours ? ' rc-ours-row' : '') + (fresh[key(r)] ? ' rc-new' : ''));
			tr.appendChild(el('td', 'nowrap', r.time));
			tr.appendChild(el('td', 'num', r.corner));
			tr.appendChild(el('td', 'nowrap mono', cars(r.cars)));
			var what = el('td', '', r.note);
			if (r.notes) { what.appendChild(el('span', 'sub', r.notes)); }
			tr.appendChild(what);
			var act = el('td', '', r.penalty);
			if (r.status && r.penalty) { act.appendChild(el('span', 'sub', r.status)); }
			tr.appendChild(act);
			body.appendChild(tr);
		});
		empty.hidden = shown.length > 0;
		empty.textContent = rows.length ? 'Nothing to show with this filter.' : 'No messages yet today.';
		seen = {};
		rows.forEach(function (r) { seen[key(r)] = true; });
	}

	function draw(d) {
		data = d;
		section.hidden = false;
		source.textContent = '';
		if (d.unavailable) {
			source.appendChild(document.createTextNode(d.unavailable + ' '));
			if (d.manage) { var a = el('a', '', 'Event settings'); a.href = d.manage; source.appendChild(a); }
			body.textContent = '';
			empty.hidden = true;
			strip.hidden = true;
			return;
		}
		var link = el('a', '', d.tab);
		link.href = d.link;
		link.target = '_blank';
		link.rel = 'noopener';
		source.appendChild(document.createTextNode('WRL sheet, '));
		source.appendChild(link);
		source.appendChild(document.createTextNode((d.auto ? ' (picked for ' + d.day + ')' : '') + (d.fetched ? ' · read ' + d.fetched : '') + (d.stale ? ' · couldn’t refresh, showing the last copy' : '')));
		drawStrip();
		drawLog();
	}

	section.querySelectorAll('[data-rc-filter]').forEach(function (b) {
		b.addEventListener('click', function () {
			filter = b.dataset.rcFilter;
			section.querySelectorAll('[data-rc-filter]').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
			drawLog();
		});
	});

	function load() {
		fetch(section.dataset.url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
			.then(function (r) { if (!r.ok) { throw new Error(r.status); } return r.json(); })
			.then(draw)
			.catch(function () { /* keep what's shown; the next look may work */ });
	}
	load();
	setInterval(load, 20000);
})();
