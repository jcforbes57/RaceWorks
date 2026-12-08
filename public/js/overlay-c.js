/* Overlay look C: minimal HUD (one block on the right-middle, plus a flag tab when a caution is out). */
(function () {
	'use strict';
	var O = window.RWOverlay, esc = O.esc;
	var CONFIG = {
		safeTop: 300,
		hud: { pos: 'right-middle', x: 0, y: 0, scale: 1, margin: 24 },
		flagTab: { pos: 'top-center', x: 0, y: 0, scale: 1, margin: 14 }
	};
	var cfg = O.layout(CONFIG, 'hud');
	var COL = { yellow: '#f2c418', code60: '#f2c418', red: '#ff5252', code35: '#7c3aed', green: '#4caf50', white: '#fff', checkered: '#fff' };
	var SHORT = { yellow: 'FCY', code60: 'CODE 60', code35: 'CODE 35', red: 'RED' };
	var hud = document.getElementById('hud'), tab = document.getElementById('tab');

	O.run(function (d) {
		var f = O.flagState(d), p = d.position, l = d.lap, g = d.gap, t = d.telemetry || {}, dl = O.fmtDelta(f.loud ? null : l.delta_ms);
		// Under a caution the logger's prediction means nothing.
		var predicted = f.loud ? null : l.predicted_ms;
		var cls = d.car.class ? esc(d.car.class) : '';
		var num = function (v) { return v == null ? '—' : esc(v); };
		document.body.className = f.loud ? 'loud ' + f.kind : '';
		document.body.style.setProperty('--fc', COL[f.kind] || '#888');
		tab.textContent = f.label;
		hud.innerHTML =
			'<div class="top"><span class="n">' + esc(d.car.number) + '</span><span class="c">' + cls + '</span><span class="d">' + esc(d.driver || d.car.name) + '</span></div>' +
			'<div class="pos"><span class="big"><small>P</small>' + num(p.class != null ? p.class : p.overall) + '</span>' +
			'<span class="meta">' + (p.class != null ? 'in <b>' + (cls || 'class') + '</b> of ' + num(p.class_of) + '<br>' : '') +
			'<b>P' + num(p.overall) + '</b> overall of ' + num(p.overall_of) + '</span></div>' +
			'<div class="clk"><span class="t">' + O.fmtClock(d.session.time_left_s) + '<small>TO GO</small></span>' +
			'<span class="flag" style="color:' + (COL[f.kind] || '#ccc') + '"><i style="background:' + (COL[f.kind] || '#888') + '"></i>' + esc(SHORT[f.kind] || f.label) + '</span></div>' +
			'<div class="pred"><span class="k">PRED</span><b>' + O.fmtLap(predicted) + '</b><span class="dl ' + dl.cls + '">' + dl.text + '</span></div>' +
			'<div class="rows"><span class="k">LAP</span><b>' + num(l.number) + '</b><span class="k">PREV</span><b>' + O.fmtLap(l.last_ms) + '</b>' +
			'<span class="k">BEST</span><b>' + O.fmtLap(l.best_ms) + '</b><span class="k">CLASS</span><b class="cb">' + O.fmtLap(l.class_best_ms) + '</b></div>' +
			'<div class="gaps"><span class="up">' + (g.ahead ? '▲ #' + esc(g.ahead.car) + ' ' + O.fmtGap(g.ahead.ms) : '') + '</span>' +
			'<span class="dn">' + (g.behind ? '▼ #' + esc(g.behind.car) + ' ' + O.fmtGap(g.behind.ms) : '') + '</span></div>' +
			'<div class="map">' + O.trackSvg(d.map, 370, 190, { stroke: 'rgba(255,255,255,.9)', under: 'rgba(0,0,0,.55)', width: 4, dot: 8, dotColor: '#ff6b35', pad: 8 }) + '</div>' +
			'<div class="tele"><span><b>' + (t.speed_mph != null ? Math.round(t.speed_mph) : '—') + '</b> mph</span><span><b>' + num(t.rpm) + '</b> rpm</span></div>';
		O.place(hud, cfg.hud, CONFIG.safeTop);
		if (f.loud) { O.place(tab, cfg.flagTab); }
	});
})();
