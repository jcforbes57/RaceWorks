/*
 * track-map-draw.js — draws a track's outline into an <svg>: the road with its
 * edge and the start/finish line across it. Shared by the run sheet's track
 * map (track-map.js) and the sector and corner editor
 * (track-sectors-editor.js). The plane is the one TrackMapCore.build lays flat
 * (metres, y up), drawn with y flipped.
 */
(function (root) {
	'use strict';
	var NS = 'http://www.w3.org/2000/svg';

	function el(tag, attrs, text) {
		var e = document.createElementNS(NS, tag);
		for (var k in attrs) { if (Object.prototype.hasOwnProperty.call(attrs, k)) { e.setAttribute(k, attrs[k]); } }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}

	/**
	 * Empty the svg and draw the track into it. Returns { size } (the outline's
	 * larger extent in metres: marks scale with it), or null for no track.
	 * pad: the margin round it as a share of size.
	 */
	function drawRoad(svg, track, pad) {
		svg.textContent = '';
		if (!track) { return null; }
		var xs = track.pts.map(function (p) { return p[0]; }), ys = track.pts.map(function (p) { return -p[1]; });
		var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs), minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
		var size = Math.max(maxX - minX, maxY - minY, 1);
		var m = size * (pad === undefined ? 0.05 : pad);
		svg.setAttribute('viewBox', [minX - m, minY - m, maxX - minX + 2 * m, maxY - minY + 2 * m].map(function (v) { return v.toFixed(1); }).join(' '));
		var d = 'M' + track.pts.map(function (p) { return p[0].toFixed(1) + ' ' + (-p[1]).toFixed(1); }).join('L') + 'Z';
		svg.appendChild(el('path', { 'class': 'tm-road-edge', d: d, 'stroke-width': (size * 0.022).toFixed(1) }));
		svg.appendChild(el('path', { 'class': 'tm-road', d: d, 'stroke-width': (size * 0.014).toFixed(1) }));
		// The start/finish line: across the track at its first point.
		var a = track.pts[0], b = track.pts[1], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
		var nx = -(b[1] - a[1]) / len * size * 0.02, ny = (b[0] - a[0]) / len * size * 0.02;
		svg.appendChild(el('line', { 'class': 'tm-sf', x1: (a[0] - nx).toFixed(1), y1: (-(a[1] - ny)).toFixed(1), x2: (a[0] + nx).toFixed(1), y2: (-(a[1] + ny)).toFixed(1), 'stroke-width': (size * 0.006).toFixed(1) }));
		return { size: size };
	}

	root.TrackMapDraw = { drawRoad: drawRoad, el: el };
}(window));
