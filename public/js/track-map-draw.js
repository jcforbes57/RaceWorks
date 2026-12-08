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
		svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');   // centred both ways in whatever room the box leaves
		svg.setAttribute('viewBox', [minX - m, minY - m, maxX - minX + 2 * m, maxY - minY + 2 * m].map(function (v) { return v.toFixed(1); }).join(' '));
		var d = 'M' + track.pts.map(function (p) { return p[0].toFixed(1) + ' ' + (-p[1]).toFixed(1); }).join('L') + 'Z';
		svg.appendChild(el('path', { 'class': 'tm-road-edge', d: d, 'stroke-width': (size * 0.022).toFixed(1) }));
		svg.appendChild(el('path', { 'class': 'tm-road', d: d, 'stroke-width': (size * (window.TrackMapCore ? window.TrackMapCore.ROAD_W : 0.014)).toFixed(1) }));
		// The start/finish line: across the track at its first point.
		var a = track.pts[0], b = track.pts[1], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
		var nx = -(b[1] - a[1]) / len * size * 0.02, ny = (b[0] - a[0]) / len * size * 0.02;
		svg.appendChild(el('line', { 'class': 'tm-sf', x1: (a[0] - nx).toFixed(1), y1: (-(a[1] - ny)).toFixed(1), x2: (a[0] + nx).toFixed(1), y2: (-(a[1] + ny)).toFixed(1), 'stroke-width': (size * 0.006).toFixed(1) }));
		return { size: size };
	}

	/**
	 * One car's mark, appended to layer: a dot (a square in the pit lane) at
	 * [x, y] on the plane, and its number. m: { xy, cls (the mark's CSS
	 * classes: each map styles its own), title, size (× r), square, label
	 * (text, or null for none), below (the label under the mark, not above) }.
	 * r: the base dot radius in metres. Shared by the track map and the
	 * control screen's field map.
	 */
	function drawCar(layer, m, r) {
		var g = el('g', { 'class': m.cls, transform: 'translate(' + m.xy[0].toFixed(1) + ' ' + (-m.xy[1]).toFixed(1) + ')' });
		g.appendChild(el('title', {}, m.title || ''));
		var rr = r * (m.size || 1);
		g.appendChild(m.square
			? el('rect', { x: (-rr).toFixed(1), y: (-rr).toFixed(1), width: (2 * rr).toFixed(1), height: (2 * rr).toFixed(1), 'stroke-width': (r * 0.35).toFixed(1) })
			: el('circle', { r: rr.toFixed(1), 'stroke-width': (r * 0.35).toFixed(1) }));
		if (m.label !== null && m.label !== undefined) {
			var big = (m.size || 1) > 1.3;
			g.appendChild(el('text', { y: (m.below ? r * (big ? 4.2 : 4) : -r * 1.9).toFixed(1), 'font-size': (r * (big ? 2.5 : 2.1)).toFixed(1), 'stroke-width': (r * 0.5).toFixed(1) }, m.label));
		}
		layer.appendChild(g);
		return g;
	}

	/**
	 * Give a map's stage exactly the room its window has left: the window's height less
	 * everything else in it (the header, the class chips, the lane line, a help block's
	 * summary). The map is centred in that box, so it sits in the middle of the free
	 * space and not of a box that runs past the window's edge; an open help block's text
	 * scrolls below it. Redone whenever the window or anything beside the stage resizes.
	 * when(): whether the window fills a dock panel now (else the stage keeps its CSS size).
	 * Returns the function that does it (call it after a layout change you know of).
	 */
	function fitStage(host, stage, minPx, when) {
		function fit() {
			if (when && !when()) { stage.style.flex = ''; return; }
			var used = 0;
			Array.prototype.forEach.call(host.children, function (c) {
				if (c === stage) { return; }
				var cs = c.ownerDocument.defaultView.getComputedStyle(c);
				if (cs.display === 'none' || cs.position === 'absolute' || cs.position === 'fixed') { return; }
				var h = c.classList.contains('help') && c.firstElementChild ? c.firstElementChild.offsetHeight : c.offsetHeight;
				used += h + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
			});
			var px = Math.max(minPx || 80, host.clientHeight - used);
			stage.style.flex = '0 0 ' + Math.floor(px) + 'px';
		}
		var Obs = host.ownerDocument.defaultView.ResizeObserver || root.ResizeObserver;
		if (Obs) {
			var ro = new Obs(fit);
			ro.observe(host);
			Array.prototype.forEach.call(host.children, function (c) { if (c !== stage) { ro.observe(c); } });
		}
		fit();
		return fit;
	}

	/**
	 * The pit column's rows into col (an element beside the map): a heading with the count, a class-coloured chip
	 * for each car in the pit with its state and time, and "+N more" (its tooltip lists them) past the rows.
	 * model: TrackMapCore.pitColumn(); classIndex(classId): the colour index the map draws that class in.
	 * Hidden when nobody is in the pit.
	 */
	function drawPitColumn(col, model, classIndex) {
		var doc = col.ownerDocument;
		var mk = function (tag, cls, text) { var e = doc.createElement(tag); if (cls) { e.className = cls; } if (text !== undefined) { e.textContent = text; } return e; };
		col.textContent = '';
		var n = model.rows.length + model.more.length;
		col.hidden = n === 0;
		if (!n) { return; }
		col.appendChild(mk('div', 'pit-head', 'In the pits ' + n));
		model.rows.forEach(function (r) {
			var row = mk('div', 'pit-row pit-' + r.role + ' fm-c' + ((classIndex(r.classId) || 0) % 6));
			row.title = r.text;
			row.appendChild(mk('i', 'fm-swatch'));
			row.appendChild(mk('b', 'pit-no', '#' + r.number));
			row.appendChild(mk('span', 'pit-state', r.state + ' ' + r.time));
			col.appendChild(row);
		});
		if (model.more.length) {
			var more = mk('div', 'pit-more', '+' + model.more.length + ' more');
			more.title = model.more.map(function (r) { return r.text; }).join('\n');
			col.appendChild(more);
		}
	}

	/** Put the pit column on the side of the stage that the outline leaves empty (CSS reads data-pit-side). */
	function placePitColumn(stage, svg) {
		var T = root.TrackMapCore, vb = svg.viewBox && svg.viewBox.baseVal;
		if (!T || !vb || !vb.width) { return; }
		stage.setAttribute('data-pit-side', T.pitSide({ w: stage.clientWidth, h: stage.clientHeight }, { w: vb.width, h: vb.height }));
	}

	var POINTER_PREF = 'rw.map.pointer';
	/** Whether the maps draw the car pointer (on unless turned off; remembered in this browser). */
	function pointerPref() {
		try { return root.localStorage.getItem(POINTER_PREF) !== '0'; } catch (e) { return true; }
	}
	function setPointerPref(on) {
		try { root.localStorage.setItem(POINTER_PREF, on ? '1' : '0'); } catch (e) { /* private mode */ }
	}

	/**
	 * A thin line from the outline's centre (TrackMapCore.centre) out to a car, drawn under the cars.
	 * cls: its colour classes. size: the outline's extent (the stroke scales with it). to: the car's
	 * [x, y] now. When anim is given the line's far end follows the car's animated dot every frame
	 * (map-anim.js follow), so it needs no loop of its own. Returns the line.
	 */
	function drawPointer(parent, track, key, to, cls, size, anim) {
		var c = root.TrackMapCore.centre(track);
		var line = el('line', { 'class': 'tm-pointer ' + (cls || ''), x1: c[0].toFixed(1), y1: (-c[1]).toFixed(1), x2: to[0].toFixed(1), y2: (-to[1]).toFixed(1), 'stroke-width': (size * 0.004).toFixed(1) });
		parent.insertBefore(line, parent.querySelector(':scope > .tm-car, :scope > .fm-car'));
		if (anim) {
			anim.follow('pointer', function () {
				var xy = anim.xy(key);
				if (!xy || !line.isConnected) { return; }
				var x = xy[0].toFixed(1), y = (-xy[1]).toFixed(1);
				if (line.__x === x && line.__y === y) { return; }
				line.__x = x; line.__y = y;
				line.setAttribute('x2', x); line.setAttribute('y2', y);
			});
		}
		return line;
	}

	var CLASS_PREF = 'rw.map.class';
	/** Which cars the maps feature: 'all', 'focus' (the focused car's class) or a class id; one setting for both maps. */
	function classSetting() {
		try { return root.localStorage.getItem(CLASS_PREF) || 'all'; } catch (e) { return 'all'; }
	}
	function setClassSetting(v) {
		try { root.localStorage.setItem(CLASS_PREF, v); } catch (e) { /* private mode */ }
	}

	/**
	 * The class control both maps share (TrackMapCore.classChips), filled into box. classes: [{ id, name, count }]
	 * and the focused car's class. A click saves the setting and calls onPick. Returns the setting in force.
	 */
	function drawClassChips(box, classes, focusClassId, onPick) {
		var T = root.TrackMapCore;
		var setting = T.classSettingFor(classSetting(), classes.map(function (k) { return k.id; }));
		box.textContent = '';
		T.classChips(classes, focusClassId).forEach(function (it) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'btn btn-small map-class-chip' + (it.index === null ? '' : ' fm-c' + (it.index % 6));
			if (it.index !== null) { var dot = document.createElement('i'); dot.className = 'fm-swatch'; b.appendChild(dot); }
			b.appendChild(document.createTextNode(it.label));
			b.title = it.index === null && it.value === 'all' ? 'Show every class' : 'Show only this class';
			b.setAttribute('aria-pressed', String(setting === it.value));
			b.addEventListener('click', function () { setClassSetting(it.value); onPick(); });
			box.appendChild(b);
		});
		return setting;
	}

	root.TrackMapDraw = { drawPitColumn: drawPitColumn, placePitColumn: placePitColumn, fitStage: fitStage, classSetting: classSetting, setClassSetting: setClassSetting, drawClassChips: drawClassChips, drawRoad: drawRoad, drawCar: drawCar, el: el, drawPointer: drawPointer, pointerPref: pointerPref, setPointerPref: setPointerPref };
}(window));
