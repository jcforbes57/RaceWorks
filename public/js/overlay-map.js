/*
 * overlay-map.js — the track outline and car dot of the stream overlay's map, drawn once for every page
 * that shows it: RaceWorks' overlay looks B and C (through overlay-common.js) and the bridge's overlay page
 * (podium-tap fetches this file and its dependencies from RaceWorks).
 *
 * The map is a small self-contained set of files, loaded in this order and needing nothing else on the page:
 *   track-map-core.js, map-anim-core.js, map-anim.js, overlay-map.js
 * (OverlayMap.FILES lists them; the bridge serves exactly these.)
 *
 *   var om = OverlayMap.create();
 *   om.draw(el, map, 370, 190, { stroke, under, width, dot, dotColor, sf, pad }, speedMph);
 *
 * map is { outline: [[lat, lon], ...], car: { lat, lon } | null }. draw() fills el with an SVG of w x h pixels,
 * north up. The outline is redrawn on every call (the pages rebuild their blocks each poll); the dot is placed
 * by map-anim.js, which keeps the car across redraws and glides it along the outline between fixes, so the dot
 * moves every animation frame instead of once per poll. A map without an outline draws an empty box; a map
 * without a car draws no dot.
 */
(function (root, factory) {
	'use strict';
	var T = typeof module === 'object' && module.exports ? require('./track-map-core.js') : root.TrackMapCore;
	if (typeof module === 'object' && module.exports) { module.exports = factory(root, T); } else { root.OverlayMap = factory(root, T); }
}(typeof window !== 'undefined' ? window : this, function (root, T) {
	'use strict';
	var FILES = ['track-map-core.js', 'map-anim-core.js', 'map-anim.js', 'overlay-map.js'];
	var CAR_KEY = 'car';

	function num(v) { return v.toFixed(2); }

	/** Where the outline sits in a w x h box: scale (px per metre) and the shift that centres it, y flipped (north up). */
	function fit(track, w, h, pad) {
		var xs = track.pts.map(function (p) { return p[0]; }), ys = track.pts.map(function (p) { return -p[1]; });
		var x0 = Math.min.apply(null, xs), y0 = Math.min.apply(null, ys);
		var sx = Math.max.apply(null, xs) - x0, sy = Math.max.apply(null, ys) - y0;
		var sc = Math.min((w - 2 * pad) / Math.max(sx, 1e-9), (h - 2 * pad) / Math.max(sy, 1e-9));
		var tx = (w - sx * sc) / 2 - x0 * sc, ty = (h - sy * sc) / 2 - y0 * sc;
		return { sc: sc, tx: tx, ty: ty, px: function (p) { return [tx + p[0] * sc, ty - p[1] * sc]; } };
	}

	/**
	 * The map's SVG. The outline is in metres on the track's plane inside one scaled group (strokes stay in
	 * pixels); the start/finish mark is in pixels. carXY, when given, is where the dot starts (the plane's
	 * [x, y]); map-anim.js moves it from there.
	 */
	function markup(track, w, h, o, carXY) {
		o = o || {};
		var pad = o.pad !== undefined ? o.pad : 10, width = o.width || 5, dot = o.dot || 9;
		var f = fit(track, w, h, pad);
		var d = 'M' + track.pts.map(function (p) { return num(p[0]) + ',' + num(-p[1]); }).join('L') + 'Z';
		var sf = f.px(track.pts[0]);
		var line = function (stroke, sw) {
			return '<path d="' + d + '" fill="none" stroke="' + stroke + '" stroke-width="' + sw + '" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>';
		};
		var car = carXY ?
			'<g class="om-car" transform="translate(' + num(carXY[0]) + ' ' + num(-carXY[1]) + ')">' +
			'<circle r="' + num((dot + 3) / f.sc) + '" fill="#000"/><circle r="' + num(dot / f.sc) + '" fill="' + (o.dotColor || '#ff6b35') + '"/></g>' : '';
		return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
			'<g transform="translate(' + num(f.tx) + ' ' + num(f.ty) + ') scale(' + f.sc.toPrecision(8) + ')">' +
			line(o.under || 'rgba(0,0,0,.6)', width + 4) + line(o.stroke || '#fff', width) + car + '</g>' +
			'<rect x="' + num(sf[0] - 2) + '" y="' + num(sf[1] - 9) + '" width="4" height="18" fill="' + (o.sf || '#fff') + '" transform="rotate(35 ' + num(sf[0]) + ' ' + num(sf[1]) + ')"/>' +
			'</svg>';
	}

	function emptyBox(w, h) { return '<svg width="' + w + '" height="' + h + '"></svg>'; }

	function outlineKey(outline) {
		var a = outline[0], m = outline[outline.length >> 1], z = outline[outline.length - 1];
		return outline.length + ':' + [a, m, z].map(function (p) { return p[0] + ',' + p[1]; }).join('|');
	}

	function hasFix(c) { return !!c && typeof c.lat === 'number' && typeof c.lon === 'number'; }

	function create() {
		var anim = null, track = null, key = '';
		function animation() {
			if (!anim && root.MapAnim && root.MapAnimCore) { anim = root.MapAnim.create(); }
			return anim;
		}
		return {
			/** Fill el with the map (see the file header). speedMph: the car's speed, which carries the dot between fixes. */
			draw: function (el, map, w, h, o, speedMph) {
				var outline = map && map.outline;
				if (!outline || !outline.length || !T) { el.innerHTML = emptyBox(w, h); return; }
				var k = outlineKey(outline);
				if (k !== key) { key = k; track = T.build(outline); }
				if (!track) { el.innerHTML = emptyBox(w, h); return; }
				var an = animation(), xy = null, c = map.car;
				if (an) {
					an.setTrack(track);
					if (hasFix(c)) { xy = an.place(CAR_KEY, { lat: c.lat, lon: c.lon, speedMph: typeof speedMph === 'number' ? speedMph : undefined }); }
				} else if (hasFix(c)) {
					xy = T.toXY(track, c.lat, c.lon);
				}
				el.innerHTML = markup(track, w, h, o, xy);
				if (an) {
					var g = el.querySelector('.om-car');
					if (g) { an.bind(CAR_KEY, g); }
					an.sweep();
				}
			}
		};
	}

	// The bridge (podium-tap) runs this file from whichever RaceWorks serves it, and draws its map only when
	// API is 1 (and its fetch keeps the previous copy of a file without "API: 1"). Change the arguments or
	// meaning of create()/draw() only with a new API number.
	return { API: 1, FILES: FILES, create: create, markup: markup, fit: fit };
}));
