/*
 * The sector and corner editor on /tracks/{id}/sectors.
 *
 * The track's outline and what is stored come from /tracks/{id}/sectors.json
 * (src/TrackSectors.php); Save posts the whole set back. The outline is drawn
 * with the run sheet's track map code (track-map-draw.js), and every click is
 * snapped to the nearest point on it (track-map-core.js), so a sector line or
 * a corner always sits on the track and its distance along the lap is what
 * the server works out too. The editor's rules (too close, numbering) are in
 * track-sectors-core.js.
 *
 * Tools: "Select and drag" moves a line or corner along the track; "Add sector
 * line" and "Add corner" put one where the map is clicked. Sector lines order
 * themselves by position along the lap; the start/finish line is the implicit
 * first boundary. Without edit rights the page is read-only.
 */
(function () {
	'use strict';
	var box = document.getElementById('sector-editor');
	var T = window.TrackMapCore, D = window.TrackMapDraw, C = window.TrackSectorsCore;
	if (!box || !T || !D || !C) { return; }
	var svg = box.querySelector('.se-svg');
	var emptyEl = document.getElementById('se-empty');
	var statusEl = document.getElementById('se-status');
	var saveBtn = document.getElementById('se-save');
	var hintEl = document.getElementById('se-hint');
	var summaryEl = document.getElementById('se-summary');
	var saveUrl = box.getAttribute('data-save');
	var editable = !!saveUrl;
	var el = D.el;
	var PALETTE = 6;

	var track = null;       // the outline laid flat (TrackMapCore.build)
	var size = 1;           // the outline's larger extent, metres
	var lengthM = 0;
	var marksLayer = null;
	var ghost = null;
	var boundaries = [];    // { id, name, lat, lon, frac }
	var version = '';       // of the stored copy this was loaded from; save() refuses if it has moved
	var lastName = '';      // name of the last sector (closed by the start/finish line); every other sector's name is its closing boundary's sectorName
	var corners = [];       // { id, number, name, lat, lon, confirmed, frac }
	var suggested = [];     // corners predicted from the outline while none are stored: { number, lat, lon, frac, turn }; Accept moves one into corners
	var tool = 'select';
	var selected = null;    // { kind: 'b' | 'c', id }
	var drag = null;        // { kind, id, moved }
	var dirty = false;

	function hint(text) { if (hintEl) { hintEl.textContent = text || ''; } }
	function status(text, bad) {
		if (!statusEl) { return; }
		statusEl.textContent = text || '';
		statusEl.classList.toggle('bad', !!bad);
	}
	function setDirty(v) {
		dirty = v;
		if (saveBtn) { saveBtn.disabled = !dirty; }
		if (dirty) { status('Unsaved changes'); }
	}

	// ── Loading ─────────────────────────────────────────────────────────────

	function load(doc) {
		track = (doc.outline || []).length ? T.build(doc.outline) : null;
		lengthM = track ? track.length : 0;
		// A sector's name belongs to the boundary that closes it (sector i ends at boundary i), so another line never renames it.
		var secName = function (i) { var s = (doc.sectors || [])[i]; return s && s.name ? s.name : ''; };
		boundaries = (doc.boundaries || []).map(function (b, i) { return place({ id: b.id, name: b.name || '', sectorName: secName(i), lat: b.lat, lon: b.lon }); });
		lastName = secName((doc.boundaries || []).length);
		corners = (doc.corners || []).map(function (c) { return place({ id: c.id, number: c.number, name: c.name || '', lat: c.lat, lon: c.lon, confirmed: !!c.confirmed }); });
		suggested = (doc.predicted_corners || []).map(function (c) { return place({ number: c.number, lat: c.lat, lon: c.lon, turn: c.turn_deg }); });
		version = doc.version || '';
		selected = null;
		if (!track) {
			svg.setAttribute('hidden', '');
			emptyEl.hidden = false;
			emptyEl.textContent = 'This track has no outline yet. It is drawn from one clean lap of our car’s GPS once the logger has sent one at an event here, so sectors can be placed after that.';
			summaryEl.textContent = 'No outline';
			return;
		}
		emptyEl.hidden = true;
		svg.removeAttribute('hidden');
		var drawn = D.drawRoad(svg, track, 0.04);
		size = drawn.size;
		render();
	}

	/** Snap a mark to the outline and keep its fraction of the lap. */
	function place(m) {
		var xy = T.toXY(track, m.lat, m.lon);
		var p = T.project(track, xy[0], xy[1]);
		var ll = T.toLatLon(track, p.point[0], p.point[1]);
		m.lat = +ll[0].toFixed(6);
		m.lon = +ll[1].toFixed(6);
		m.frac = p.frac;
		return m;
	}

	// ── Drawing ─────────────────────────────────────────────────────────────

	function sortedBounds() { return boundaries.slice().sort(function (a, b) { return a.frac - b.frac; }); }

	function arcPath(f0, f1) {
		var steps = Math.max(2, Math.ceil((f1 - f0) * lengthM / 25)), pts = [];
		for (var i = 0; i <= steps; i++) {
			var p = T.pointAt(track, f0 + (f1 - f0) * i / steps);
			pts.push(p[0].toFixed(1) + ' ' + (-p[1]).toFixed(1));
		}
		return 'M' + pts.join('L');
	}

	function render() {
		if (!track) { return; }
		Array.prototype.slice.call(svg.querySelectorAll('.se-arc, .se-marks, .se-ghost')).forEach(function (n) { n.remove(); });
		var sorted = sortedBounds();
		var edges = [0].concat(sorted.map(function (b) { return b.frac; }), [1]);
		var roadW = (size * 0.014).toFixed(1);
		var sf = svg.querySelector('.tm-sf');
		for (var i = 0; i < edges.length - 1; i++) {
			var arc = el('path', { 'class': 'se-arc s' + (i % PALETTE), d: arcPath(edges[i], edges[i + 1]), 'stroke-width': roadW });
			svg.insertBefore(arc, sf);
		}
		marksLayer = el('g', { 'class': 'se-marks' });
		svg.appendChild(marksLayer);
		sorted.forEach(function (b, i) { marksLayer.appendChild(boundaryMark(b, i + 1)); });
		suggested.forEach(function (c) { marksLayer.appendChild(suggestedMark(c)); });
		corners.forEach(function (c) { marksLayer.appendChild(cornerMark(c)); });
		renderSide();
	}

	function isSel(kind, id) { return !!selected && selected.kind === kind && selected.id === id; }

	function boundaryMark(b, n) {
		var p = T.pointAt(track, b.frac), h = T.headingAt(track, b.frac);
		var half = size * 0.028, nx = -h[1] * half, ny = h[0] * half;
		var g = el('g', { 'class': 'se-mark se-boundary' + (isSel('b', b.id) ? ' sel' : ''), 'data-kind': 'b', 'data-id': b.id });
		var line = { x1: (p[0] - nx).toFixed(1), y1: (-(p[1] - ny)).toFixed(1), x2: (p[0] + nx).toFixed(1), y2: (-(p[1] + ny)).toFixed(1) };
		g.appendChild(el('line', Object.assign({ 'class': 'se-bline', 'stroke-width': (size * 0.005).toFixed(1) }, line)));
		if (editable) { g.appendChild(el('line', Object.assign({ 'class': 'se-hit', 'stroke-width': (size * 0.03).toFixed(1) }, line))); }
		g.appendChild(el('text', { 'class': 'se-label', x: (p[0] + nx * 1.9).toFixed(1), y: (-(p[1] + ny * 1.9)).toFixed(1), 'font-size': (size * 0.016).toFixed(1), 'stroke-width': (size * 0.003).toFixed(1) }, 'S' + n + '|S' + (n + 1)));
		return g;
	}

	function cornerMark(c) {
		var p = T.pointAt(track, c.frac), h = T.headingAt(track, c.frac), r = size * 0.011;
		var side = size * 0.036;
		var g = el('g', { 'class': 'se-mark se-corner' + (c.confirmed ? ' ok' : '') + (isSel('c', c.id) ? ' sel' : ''), 'data-kind': 'c', 'data-id': c.id });
		var cx = p[0].toFixed(1), cy = (-p[1]).toFixed(1);
		g.appendChild(el('circle', { 'class': 'se-ring', cx: cx, cy: cy, r: r.toFixed(1), 'stroke-width': (size * 0.0032).toFixed(2) }));
		var ext = r * 1.7, sw = (size * 0.0028).toFixed(2);
		g.appendChild(el('line', { 'class': 'se-cross', x1: (p[0] - ext).toFixed(1), y1: cy, x2: (p[0] + ext).toFixed(1), y2: cy, 'stroke-width': sw }));
		g.appendChild(el('line', { 'class': 'se-cross', x1: cx, y1: (-p[1] - ext).toFixed(1), x2: cx, y2: (-p[1] + ext).toFixed(1), 'stroke-width': sw }));
		if (editable) { g.appendChild(el('circle', { 'class': 'se-hit', cx: cx, cy: cy, r: (r * 2.2).toFixed(1) })); }
		// The number goes on the outside of the bend's side of the road, away from the line.
		var tx = p[0] - h[1] * side, ty = p[1] + h[0] * side;
		g.appendChild(el('text', { 'class': 'se-label', x: tx.toFixed(1), y: (-ty + size * 0.008).toFixed(1), 'font-size': (size * 0.02).toFixed(1), 'stroke-width': (size * 0.0035).toFixed(1) }, String(c.number)));
		return g;
	}

	/** A corner predicted from the outline: a dotted ring that is not yet anyone's; clicking it accepts it. */
	function suggestedMark(c) {
		var p = T.pointAt(track, c.frac), h = T.headingAt(track, c.frac), r = size * 0.011, side = size * 0.036;
		var g = el('g', { 'class': 'se-suggest', 'data-number': c.number });
		g.appendChild(el('title', {}, 'Suggested corner ' + c.number + (editable ? ': click to accept it' : '')));
		g.appendChild(el('circle', { 'class': 'se-ring', cx: p[0].toFixed(1), cy: (-p[1]).toFixed(1), r: (r * 1.25).toFixed(1), 'stroke-width': (size * 0.0035).toFixed(2), 'stroke-dasharray': (r * 0.55).toFixed(1) + ' ' + (r * 0.4).toFixed(1) }));
		if (editable) { g.appendChild(el('circle', { 'class': 'se-hit', cx: p[0].toFixed(1), cy: (-p[1]).toFixed(1), r: (r * 2.2).toFixed(1) })); }
		g.appendChild(el('text', { 'class': 'se-label', x: (p[0] - h[1] * side).toFixed(1), y: (-(p[1] + h[0] * side) + size * 0.008).toFixed(1), 'font-size': (size * 0.02).toFixed(1), 'stroke-width': (size * 0.0035).toFixed(1) }, String(c.number)));
		return g;
	}

	/** Turn a suggestion into a corner of ours, placed and numbered but not confirmed (that stays the corner's own "ok" tick); its own number if free. */
	function accept(c) {
		if (corners.length >= C.MAX_CORNERS) { status('At most ' + C.MAX_CORNERS + ' corners.', true); return; }
		suggested = suggested.filter(function (x) { return x !== c; });
		var n = C.numberFree(corners, c.number) ? c.number : C.nextNumber(corners.concat(suggested));
		var made = { id: RW.uuid(), number: n, name: '', lat: c.lat, lon: c.lon, confirmed: false, frac: c.frac };
		corners.push(made);
		selected = { kind: 'c', id: made.id };
		setDirty(true);
	}

	// ── The side panel ──────────────────────────────────────────────────────

	function row(kind, id) {
		var r = document.createElement('div');
		r.className = 'se-row' + (isSel(kind, id) ? ' sel' : '');
		r.addEventListener('click', function (e) {
			if (e.target.closest('input, button, label')) { return; }
			selected = { kind: kind, id: id };
			render();
		});
		return r;
	}
	function tag(text) { var s = document.createElement('span'); s.className = 'se-tag'; s.textContent = text; return s; }
	function input(type, value, label, attrs) {
		var i = document.createElement('input');
		i.type = type;
		i.value = value;
		i.setAttribute('aria-label', label);
		if (attrs) { Object.keys(attrs).forEach(function (k) { i.setAttribute(k, attrs[k]); }); }
		if (!editable) { i.disabled = true; }
		return i;
	}
	function delBtn(label, fn) {
		var b = document.createElement('button');
		b.type = 'button';
		b.className = 'btn btn-small se-del';
		b.textContent = '×';
		b.title = label;
		b.setAttribute('aria-label', label);
		b.addEventListener('click', fn);
		return b;
	}
	function pos(frac) {
		var s = document.createElement('span');
		s.className = 'se-pos';
		s.textContent = Math.round(frac * lengthM).toLocaleString('en-US') + ' m';
		return s;
	}

	function renderSide() {
		var sorted = sortedBounds();
		var secs = C.sectorsOf(sorted.map(function (b) { return b.frac; }), lengthM);
		var tb = document.querySelector('#se-sectors tbody');
		tb.textContent = '';
		secs.forEach(function (s, i) {
			var tr = document.createElement('tr');
			var name = document.createElement('td');
			var sw = document.createElement('span');
			sw.className = 'sw se-sw' + (i % PALETTE);
			name.appendChild(sw);
			var closer = sorted[i];
			var nm = input('text', (closer ? closer.sectorName : lastName) || '', 'Name of sector ' + s.n, { placeholder: 'Sector ' + s.n, maxlength: '60' });
			nm.addEventListener('input', function () { if (closer) { closer.sectorName = nm.value; } else { lastName = nm.value; } setDirty(true); });
			name.appendChild(nm);
			var d = document.createElement('td');
			d.className = 'num';
			d.textContent = C.describe(s);
			tr.appendChild(name);
			tr.appendChild(d);
			tb.appendChild(tr);
		});
		document.getElementById('se-sectors-empty').hidden = sorted.length > 0;
		summaryEl.textContent = (lengthM / 1000).toFixed(3) + ' km lap · ' + secs.length + (secs.length === 1 ? ' sector' : ' sectors') + ' · ' + corners.length + (corners.length === 1 ? ' corner' : ' corners') + ' (' + corners.filter(function (c) { return c.confirmed; }).length + ' confirmed)';

		var bl = document.getElementById('se-bounds');
		bl.textContent = '';
		if (!sorted.length) { var none = document.createElement('p'); none.className = 'empty'; none.textContent = 'None.'; bl.appendChild(none); }
		sorted.forEach(function (b, i) {
			var r = row('b', b.id);
			r.appendChild(tag('S' + (i + 1) + '|S' + (i + 2)));
			var name = input('text', b.name, 'Name of sector line ' + (i + 1), { placeholder: 'Name (optional)', maxlength: '60' });
			name.addEventListener('input', function () { b.name = name.value; setDirty(true); });
			r.appendChild(name);
			r.appendChild(pos(b.frac));
			if (editable) { r.appendChild(delBtn('Delete sector line ' + (i + 1), function () { boundaries = boundaries.filter(function (x) { return x !== b; }); selected = null; setDirty(true); render(); })); }
			bl.appendChild(r);
		});

		var sl = document.getElementById('se-suggested');
		sl.textContent = '';
		document.getElementById('se-suggested-box').hidden = !suggested.length;
		if (suggested.length && editable) {
			var all = document.createElement('button');
			all.type = 'button';
			all.className = 'btn btn-small';
			all.textContent = 'Accept all ' + suggested.length;
			all.addEventListener('click', function () { suggested.slice().forEach(accept); render(); });
			sl.appendChild(all);
		}
		suggested.forEach(function (c) {
			var r = document.createElement('div');
			r.className = 'se-row se-row-suggest';
			r.appendChild(tag('T' + c.number));
			var sp = document.createElement('span');
			sp.className = 'se-turn muted small';
			sp.textContent = Math.abs(Math.round(c.turn)) + '° ' + (c.turn > 0 ? 'left' : 'right');
			r.appendChild(sp);
			r.appendChild(pos(c.frac));
			if (editable) {
				var ok = document.createElement('button');
				ok.type = 'button';
				ok.className = 'btn btn-small';
				ok.textContent = 'Accept';
				ok.setAttribute('aria-label', 'Accept suggested corner ' + c.number);
				ok.addEventListener('click', function () { accept(c); render(); });
				r.appendChild(ok);
			}
			sl.appendChild(r);
		});

		var cl = document.getElementById('se-corners');
		cl.textContent = '';
		if (!corners.length) { var no = document.createElement('p'); no.className = 'empty'; no.textContent = 'None.'; cl.appendChild(no); }
		corners.slice().sort(function (a, b) { return a.frac - b.frac; }).forEach(function (c) {
			var r = row('c', c.id);
			var num = input('number', c.number, 'Corner number', { min: '1', max: '999', step: '1' });
			num.addEventListener('change', function () {
				if (!C.numberFree(corners, num.value, c.id)) {
					num.value = c.number;
					status('Corner numbers are whole numbers from 1 and each used once.', true);
					return;
				}
				c.number = Number(num.value);
				setDirty(true);
				render();
			});
			r.appendChild(num);
			var name = input('text', c.name, 'Name of corner ' + c.number, { placeholder: 'Name (optional)', maxlength: '60' });
			name.addEventListener('input', function () { c.name = name.value; setDirty(true); });
			r.appendChild(name);
			var lab = document.createElement('label');
			var cb = input('checkbox', '', 'Corner ' + c.number + ' confirmed');
			cb.checked = !!c.confirmed;
			cb.addEventListener('change', function () { c.confirmed = cb.checked; setDirty(true); render(); });
			lab.appendChild(cb);
			lab.appendChild(document.createTextNode(' ok'));
			lab.title = 'Confirmed corners are the ones used on air and in the data feed';
			r.appendChild(lab);
			if (editable) { r.appendChild(delBtn('Delete corner ' + c.number, function () { corners = corners.filter(function (x) { return x !== c; }); selected = null; setDirty(true); render(); })); }
			cl.appendChild(r);
		});
	}

	// ── Pointer ─────────────────────────────────────────────────────────────

	/** A pointer event's place on the track: the snapped point, as { frac, point, offset, m }, or null. */
	function snap(e) {
		var pt = svg.createSVGPoint();
		pt.x = e.clientX;
		pt.y = e.clientY;
		var ctm = svg.getScreenCTM();
		if (!ctm) { return null; }
		var q = pt.matrixTransform(ctm.inverse());
		return T.project(track, q.x, -q.y);
	}

	function setTool(name) {
		tool = name;
		box.setAttribute('data-tool', name);
		Array.prototype.forEach.call(box.querySelectorAll('[data-tool]'), function (b) { if (b.tagName === 'BUTTON') { b.setAttribute('aria-pressed', b.getAttribute('data-tool') === name ? 'true' : 'false'); } });
		hint({ select: 'Click a line or corner to select it; drag it along the track to move it.', sector: 'Click the track where the sector line goes.', corner: 'Click the apex of the corner.' }[name]);
		clearGhost();
	}
	function clearGhost() { if (ghost) { ghost.remove(); ghost = null; } }

	function onDown(e) {
		if (!track || !editable) { return; }
		var m = e.target.closest ? e.target.closest('.se-mark') : null;
		if (!m) { return; }
		drag = { kind: m.getAttribute('data-kind'), id: m.getAttribute('data-id'), moved: false };
		selected = { kind: drag.kind, id: drag.id };
		try { svg.setPointerCapture(e.pointerId); } catch (x) { /* synthetic events */ }
		e.preventDefault();
	}
	function onMove(e) {
		if (!track) { return; }
		if (drag) {
			var p = snap(e);
			if (!p) { return; }
			var m = (drag.kind === 'b' ? boundaries : corners).filter(function (x) { return x.id === drag.id; })[0];
			if (!m) { return; }
			if (drag.kind === 'b' && C.tooClose(p.frac, boundaries.filter(function (x) { return x !== m; }).map(function (x) { return x.frac; }), lengthM)) { return; }
			var ll = T.toLatLon(track, p.point[0], p.point[1]);
			m.lat = +ll[0].toFixed(6);
			m.lon = +ll[1].toFixed(6);
			m.frac = p.frac;
			drag.moved = true;
			render();
			return;
		}
		if (editable && (tool === 'sector' || tool === 'corner')) {
			var g = snap(e);
			clearGhost();
			if (!g) { return; }
			var q = T.pointAt(track, g.frac);
			ghost = el('g', { 'class': 'se-ghost' });
			ghost.appendChild(el('circle', { cx: q[0].toFixed(1), cy: (-q[1]).toFixed(1), r: (size * 0.01).toFixed(1), fill: 'none', stroke: '#ffffff', 'stroke-width': (size * 0.003).toFixed(2) }));
			svg.appendChild(ghost);
		}
	}
	function onUp() {
		if (!drag) { return; }   // nothing was pressed: a render here would detach the suggested ring a click is about to land on
		if (drag.moved) { setDirty(true); }
		drag = null;
		render();
	}
	function onClick(e) {
		if (!track || !editable) { return; }
		if (e.target.closest && e.target.closest('.se-mark')) { return; }
		var sg = e.target.closest ? e.target.closest('.se-suggest') : null;
		if (sg) {
			var hit = suggested.filter(function (x) { return String(x.number) === sg.getAttribute('data-number'); })[0];
			if (hit) { accept(hit); render(); }
			return;
		}
		if (tool === 'select') { if (selected) { selected = null; render(); } return; }
		var p = snap(e);
		if (!p) { return; }
		var ll = T.toLatLon(track, p.point[0], p.point[1]);
		if (tool === 'sector') {
			if (boundaries.length >= C.MAX_MARKS) { status('At most ' + C.MAX_MARKS + ' sector lines.', true); return; }
			if (C.tooClose(p.frac, boundaries.map(function (b) { return b.frac; }), lengthM)) { status('Too close (under ' + C.MIN_GAP_M + ' m) to the start/finish line or another sector line.', true); return; }
			var b = { id: RW.uuid(), name: '', lat: +ll[0].toFixed(6), lon: +ll[1].toFixed(6), frac: p.frac };
			boundaries.push(b);
			selected = { kind: 'b', id: b.id };
		} else {
			if (corners.length >= C.MAX_CORNERS) { status('At most ' + C.MAX_CORNERS + ' corners.', true); return; }
			var c = { id: RW.uuid(), number: C.nextNumber(corners.concat(suggested)), name: '', lat: +ll[0].toFixed(6), lon: +ll[1].toFixed(6), confirmed: false, frac: p.frac };
			corners.push(c);
			selected = { kind: 'c', id: c.id };
		}
		clearGhost();
		setDirty(true);
		render();
	}

	// ── Saving ──────────────────────────────────────────────────────────────

	function save() {
		if (!editable || !dirty) { return; }
		saveBtn.disabled = true;
		status('Saving…');
		RW.postJSON(saveUrl, C.payload(boundaries, corners, lastName, version)).then(function (doc) {
			var keep = selected;
			load(doc);
			selected = keep;
			setDirty(false);
			status('Saved');
			render();
		}).catch(function (err) {
			saveBtn.disabled = false;
			status('Not saved: ' + (err && err.message ? err.message : 'no connection?'), true);
		});
	}

	if (editable) {
		svg.addEventListener('pointerdown', onDown);
		svg.addEventListener('pointermove', onMove);
		svg.addEventListener('pointerup', onUp);
		svg.addEventListener('pointercancel', onUp);
		svg.addEventListener('pointerleave', clearGhost);
		svg.addEventListener('click', onClick);
		saveBtn.addEventListener('click', save);
		Array.prototype.forEach.call(box.querySelectorAll('button[data-tool]'), function (b) { b.addEventListener('click', function () { setTool(b.getAttribute('data-tool')); }); });
		window.addEventListener('beforeunload', function (e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
		setTool('select');
	}

	RW.getJSON(box.getAttribute('data-url')).then(load).catch(function () {
		emptyEl.hidden = false;
		emptyEl.textContent = 'Could not load the track. Reload to try again.';
	});
}());
