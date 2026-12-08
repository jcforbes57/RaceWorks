/* Overlay look B: TV broadcast (clock, class tower, lower third with predicted lap, map plate). */
(function () {
	'use strict';
	var O = window.RWOverlay, esc = O.esc;
	var CONFIG = {
		safeTop: 300,
		clock: { pos: 'top-center', x: 0, y: 0, scale: 1, margin: 28 },
		tower: { pos: 'tr', x: 0, y: 0, scale: 1, margin: 40 },
		lower: { pos: 'bl', x: 0, y: 0, scale: 1, margin: 40 },
		map: { pos: 'br', x: 0, y: 0, scale: 1, margin: 40 }
	};
	var cfg = O.layout(CONFIG);
	var COL = { yellow: '#f2c418', red: '#ff4b4b', code35: '#7c3aed' };
	var SHORT = { green: 'GREEN', yellow: 'FCY', code35: 'CODE 35', red: 'RED', white: 'WHITE', checkered: 'FINISH' };
	var $ = function (id) { return document.getElementById(id); };

	O.run(function (d) {
		var f = O.flagState(d), p = d.position, l = d.lap, g = d.gap, t = d.telemetry || {}, dl = O.fmtDelta(f.loud ? null : l.delta_ms);
		// Under a caution the logger's prediction means nothing.
		var predicted = f.loud ? null : l.predicted_ms;
		var cls = d.car.class ? esc(d.car.class) : '';
		var num = function (v) { return v == null ? '—' : esc(v); };
		document.body.className = f.loud ? 'loud ' + f.kind : '';
		document.body.style.setProperty('--fc', COL[f.kind] || '#3ccf6e');
		$('clock').innerHTML = '<div class="sess">' + esc(d.session.name) + '</div><div class="time">' + O.fmtClock(d.session.time_left_s) + '</div><div class="fl">' + esc(SHORT[f.kind] || '—') + '</div>';
		$('band').innerHTML = f.loud ? '<span>' + esc(f.label) + '</span><span>' + esc(f.label) + '</span>' : '';
		var row = function (pos, number, gap, us) {
			return '<div class="row' + (us ? ' us' : '') + '"><span class="p">' + pos + '</span><span class="n">' + esc(number) + '</span><span class="nm"></span><span class="g">' + gap + '</span></div>';
		};
		var cp = p.class;
		$('tower').innerHTML =
			'<div class="hdr"><span class="c">' + (cls ? cls + ' CLASS' : 'CLASS') + '</span><span class="lap">LAP <b>' + num(l.number) + '</b></span></div>' +
			(g.ahead && cp != null ? row(cp - 1, g.ahead.car, '+' + O.fmtGap(g.ahead.ms)) : '') +
			row(cp != null ? cp : num(p.overall), d.car.number, '', true) +
			(g.behind && cp != null ? row(cp + 1, g.behind.car, '−' + O.fmtGap(g.behind.ms)) : '') +
			'<div class="foot"><span>OVERALL <b>P' + num(p.overall) + '</b> / ' + num(p.overall_of) + '</span><span>' + (cls || 'CLASS') + ' <b>P' + num(cp) + '</b> / ' + num(p.class_of) + '</span></div>';
		$('l3').innerHTML =
			'<div class="num">' + esc(d.car.number) + '</div>' +
			'<div class="id"><div class="drv">' + esc(d.driver) + '</div><div class="team">' + (cls ? '<span class="tag">' + cls + '</span>' : '') + esc(d.car.name) + '</div></div>' +
			'<div class="times">' +
			'<div class="t"><div class="k">Prev lap</div><div class="v">' + O.fmtLap(l.last_ms) + '</div></div>' +
			'<div class="t"><div class="k">Best</div><div class="v">' + O.fmtLap(l.best_ms) + '</div></div>' +
			'<div class="t cb"><div class="k">Class best <span class="s">#' + esc(l.class_best_car) + '</span></div><div class="v">' + O.fmtLap(l.class_best_ms) + '</div></div></div>' +
			'<div class="pos"><div class="k">' + (cls || 'CLASS') + '</div><div class="v">P' + num(cp) + '</div></div>';
		$('pred').innerHTML = '<span class="k">PREDICTED LAP</span><span class="v">' + O.fmtLap(predicted) + '</span><span class="dl ' + dl.cls + '">' + dl.text + '</span>';
		$('mapp').innerHTML =
			'<div class="top"><span>' + esc(String(d.map.track || '').toUpperCase()) + '</span><span>LIVE POSITION</span></div>' +
			'<span class="omap"></span>' +
			'<div class="tele"><div>' + (t.speed_mph != null ? Math.round(t.speed_mph) : '—') + '<small>MPH</small></div><div>' + num(t.rpm) + '<small>RPM</small></div></div>';
		O.drawMap($('mapp').querySelector('.omap'), d.map, 400, 240, { stroke: '#e8eef8', under: '#22314a', width: 5, dotColor: '#ff6b35', sf: '#2fb5ff', pad: 16 }, t.speed_mph);
		O.place($('clock'), cfg.clock);
		O.place($('tower'), cfg.tower, CONFIG.safeTop);
		O.place($('lower'), cfg.lower, CONFIG.safeTop);
		O.place($('mapp'), cfg.map, CONFIG.safeTop);
	});
})();
