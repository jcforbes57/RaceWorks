/*
 * Shared by the stream overlay looks (overlay-b.js, overlay-c.js): poll the car's
 * JSON, format values, decide which flag is showing, draw the track, and place
 * blocks on the 1920x1080 frame.
 *
 * Every string from the JSON goes through esc() before it reaches innerHTML:
 * session and class names come from Race Monitor.
 *
 * Layout: each block is {pos, x, y, scale, margin}; pos is tl, tr, bl, br,
 * left-middle, right-middle, top-center or bottom-center. A look's CONFIG holds
 * the defaults, the car's saved layout overrides them, and the URL overrides
 * both: ?tower.pos=br&tower.y=-20 (a look with one main block also takes the bare
 * ?pos=&x=&y=&scale=).
 */
(function (root) {
	'use strict';
	var Q = new URLSearchParams(location.search);
	var boot = JSON.parse(document.getElementById('overlay-boot').textContent);
	var FRAME = { w: 1920, h: 1080 };

	function esc(v) {
		return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
			return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
		});
	}
	function fmtLap(ms) {
		if (ms == null) { return '–:––.–––'; }
		var m = Math.floor(ms / 60000), s = (ms % 60000) / 1000;
		return m + ':' + s.toFixed(3).padStart(6, '0');
	}
	function fmtGap(ms) { return ms == null ? '—' : (ms / 1000).toFixed(3); }
	function fmtClock(s) {
		if (s == null) { return '–:––:––'; }
		var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = Math.floor(s % 60);
		return h + ':' + String(m).padStart(2, '0') + ':' + String(x).padStart(2, '0');
	}
	// Live delta to the best lap: {text, cls}; cls is faster (green), slower (red) or even.
	function fmtDelta(ms) {
		if (ms == null) { return { text: '—', cls: 'even' }; }
		var s = (Math.abs(ms) / 1000).toFixed(2);
		return ms < 0 ? { text: '−' + s, cls: 'faster' } : ms > 0 ? { text: '+' + s, cls: 'slower' } : { text: '±0.00', cls: 'even' };
	}

	// One decision for every look: which flag is showing and whether it is loud (a caution). The flag table
	// (config/flags.json, public/js/rw-flags.js) says which flag wins: the official one while it is fresh, else the
	// FT200's track flag, with Code 35 over an official all-clear or yellow.
	function flagState(d) {
		var F = root.RWFlags, f = d.flag || {};
		if (!F) { throw new Error('overlay-common.js: rw-flags.js did not load (no flag table on the page)'); }
		var dec = F.decide({ official: f.official, ft200: f.track, code35: f.code35, officialFresh: f.official_fresh !== false, carNo: d.car ? d.car.number : null });
		if (!dec.kind) { return { kind: 'none', label: '', short: '', loud: false, local: false, color: null, hud: '' }; }
		return { kind: dec.kind, label: F.prop(dec.kind, 'label'), short: F.prop(dec.kind, 'short'), loud: F.prop(dec.kind, 'loud') === true, local: F.prop(dec.kind, 'local') === true, color: F.prop(dec.kind, 'color'),
			// Look C's HUD word: the short form for a loud flag, the full label otherwise.
			hud: F.prop(dec.kind, 'loud') === true ? F.prop(dec.kind, 'short') : F.prop(dec.kind, 'label') };
	}

	// The track outline and car dot as SVG in a w x h box, north up, longitude scaled by cos(lat).
	// Without an outline: an empty box of the same size.
	function trackSvg(map, w, h, o) {
		o = o || {};
		if (!map || !map.outline || !map.outline.length) { return '<svg width="' + w + '" height="' + h + '"></svg>'; }
		var pad = o.pad !== undefined ? o.pad : 10, k = Math.cos(map.outline[0][0] * Math.PI / 180);
		var xy = function (p) { return [p[1] * k, -p[0]]; };
		var P = map.outline.map(xy), xs = P.map(function (p) { return p[0]; }), ys = P.map(function (p) { return p[1]; });
		var x0 = Math.min.apply(null, xs), y0 = Math.min.apply(null, ys), sx = Math.max.apply(null, xs) - x0, sy = Math.max.apply(null, ys) - y0;
		var sc = Math.min((w - 2 * pad) / Math.max(sx, 1e-9), (h - 2 * pad) / Math.max(sy, 1e-9));
		var ox = (w - sx * sc) / 2, oy = (h - sy * sc) / 2;
		var tr = function (p) { return [ox + (p[0] - x0) * sc, oy + (p[1] - y0) * sc]; };
		var d = P.map(function (p, i) { return (i ? 'L' : 'M') + tr(p).map(function (v) { return v.toFixed(1); }).join(','); }).join('') + 'Z';
		var car = map.car ? tr(xy([map.car.lat, map.car.lon])) : null, sf = tr(P[0]), width = o.width || 5, dot = o.dot || 9;
		return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
			'<path d="' + d + '" fill="none" stroke="' + (o.under || 'rgba(0,0,0,.6)') + '" stroke-width="' + (width + 4) + '" stroke-linejoin="round"/>' +
			'<path d="' + d + '" fill="none" stroke="' + (o.stroke || '#fff') + '" stroke-width="' + width + '" stroke-linejoin="round"/>' +
			'<rect x="' + (sf[0] - 2) + '" y="' + (sf[1] - 9) + '" width="4" height="18" fill="' + (o.sf || '#fff') + '" transform="rotate(35 ' + sf[0] + ' ' + sf[1] + ')"/>' +
			(car ? '<circle cx="' + car[0] + '" cy="' + car[1] + '" r="' + (dot + 3) + '" fill="#000"/><circle cx="' + car[0] + '" cy="' + car[1] + '" r="' + dot + '" fill="' + (o.dotColor || '#ff6b35') + '"/>' : '') +
			'</svg>';
	}

	// Put el at c.pos on the frame (plus x, y), scaled. Corner and side positions start below
	// safeTop so they clear the camera's picture-in-picture insets.
	function place(el, c, safeTop) {
		var m = c.margin !== undefined ? c.margin : 40, s = c.scale !== undefined ? c.scale : 1, top = Math.max(m, safeTop !== undefined ? safeTop : m);
		el.style.position = 'absolute'; el.style.left = '0px'; el.style.top = '0px'; el.style.transformOrigin = '0 0'; el.style.transform = 'scale(' + s + ')';
		var w = el.offsetWidth * s, h = el.offsetHeight * s, W = FRAME.w, H = FRAME.h;
		var xs = { l: m, r: W - m - w, c: (W - w) / 2 };
		var mid = top + (H - m - top - h) / 2;
		var at = {
			'tl': [xs.l, top], 'tr': [xs.r, top], 'bl': [xs.l, H - m - h], 'br': [xs.r, H - m - h],
			'left-middle': [xs.l, mid], 'right-middle': [xs.r, mid], 'top-center': [xs.c, m], 'bottom-center': [xs.c, H - m - h]
		}[c.pos] || [xs.l, H - m - h];
		el.style.left = Math.round(at[0] + (c.x || 0)) + 'px';
		el.style.top = Math.round(at[1] + (c.y || 0)) + 'px';
	}

	// defaults < the car's saved layout < the URL. `short` names the block the bare ?pos= applies to.
	function layout(defaults, short) {
		var cfg = JSON.parse(JSON.stringify(defaults)), saved = boot.layout || {};
		var num = function (v) { return isNaN(+v) ? v : +v; };
		Object.keys(saved).forEach(function (b) { if (cfg[b] && typeof saved[b] === 'object') { Object.assign(cfg[b], saved[b]); } });
		Q.forEach(function (v, k) {
			var parts = k.indexOf('.') >= 0 ? k.split('.') : [short, k];
			if (cfg[parts[0]] && ['pos', 'x', 'y', 'scale', 'margin'].indexOf(parts[1]) >= 0) { cfg[parts[0]][parts[1]] = num(v); }
		});
		return cfg;
	}

	// Render now and every second. A failed fetch keeps what is up; with no answer
	// for 20 s the overlay hides rather than show timing that stopped moving.
	function run(render) {
		var lastOk = 0, busy = false;
		var tick = function () {
			if (busy) { return; }
			busy = true;
			fetch(boot.dataUrl, { cache: 'no-store' }).then(function (r) {
				if (!r.ok) { throw new Error('HTTP ' + r.status); }
				return r.json();
			}).then(function (d) {
				busy = false; lastOk = Date.now(); document.body.style.visibility = 'visible'; render(d); document.body.dataset.ready = '1';
			}).catch(function (e) {
				busy = false; console.error(new Date().toISOString(), e);
				if (Date.now() - lastOk > 20000) { document.body.style.visibility = 'hidden'; }
			});
		};
		document.body.style.visibility = 'hidden';
		tick();
		if (document.fonts) { document.fonts.addEventListener('loadingdone', tick); }   // re-measure once the fonts have loaded
		setInterval(tick, boot.everyMs || 1000);
	}

	root.RWOverlay = { esc: esc, fmtLap: fmtLap, fmtGap: fmtGap, fmtClock: fmtClock, fmtDelta: fmtDelta, flagState: flagState, trackSvg: trackSvg, place: place, layout: layout, run: run };
})(window);
