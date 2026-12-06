/*
 * The track map on the run sheet (and its pop-out, /strategy/{id}/map).
 *
 * The outline and our car's GPS come from the server (/strategy/{id}/map.json,
 * src/TrackMap.php), polled every POLL_MS. Every other car comes from the live
 * Race Monitor session field-timing.js already keeps (RWField.read()): no
 * second socket. Those cars have no GPS, so each is placed by the time since
 * its last line crossing over its expected lap (track-map-core.js) and drawn
 * dashed. Our car is drawn solid at its GPS fix while one is fresh, else
 * estimated like the others.
 *
 * Colours: our car highlighted, our class solid, other classes muted. The
 * class chips show one class at a time (our car always stays). Car numbers
 * show on hover, and always on our car and the cars just ahead and behind
 * in class.
 */
(function () {
	'use strict';
	var box = document.getElementById('track-map');
	var T = window.TrackMapCore;
	if (!box || !T) { return; }
	var NS = 'http://www.w3.org/2000/svg';
	var POLL_MS = 1000;
	var DRAW_MS = 500;
	/** Our car's fix older than this is not where the car is now. */
	var GPS_FRESH_MS = 15000;
	var KEY_OPEN = 'rw.trackmap.open';
	var KEY_CLASS = 'rw.trackmap.class';

	var svg = box.querySelector('.tm-svg');
	var emptyEl = box.querySelector('.tm-empty');
	var notesEl = box.querySelector('.tm-notes');
	var statusEl = box.querySelector('.tm-status');
	var chipsEl = box.querySelector('.tm-classes');
	var url = box.getAttribute('data-url');
	var fixedCar = box.getAttribute('data-car') || null;

	var data = null;          // the latest map.json
	var skewMs = 0;           // server clock − this clock
	var fetchFailed = false;
	var track = null;
	var trackKey = '';
	var layer = null;         // the cars' <g>
	var size = 1;             // the outline's larger extent, metres (dot sizes scale with it)
	var classFilter = store(KEY_CLASS) || '';
	// What the session flag was as each car completed each lap (only laps seen live;
	// laps from the join snapshot are unknown and count as green).
	var lapFlags = {};        // car id → { lap: green? }
	var lastLapSeen = {};     // car id → highest lap seen
	var flagSession = null;
	// Cautions seen in this session, { from, to } (to null while out), on this
	// clock like the crossings. Noted from every rw:field event, so a caution
	// that ends while the panel is closed still counts.
	var cautions = [];
	var cautionSession = null;

	function store(k, v) {
		try {
			if (v === undefined) { return localStorage.getItem(k); }
			localStorage.setItem(k, v);
		} catch (e) { /* private mode */ }
		return null;
	}
	function el(tag, attrs, text) {
		var e = document.createElementNS(NS, tag);
		for (var k in attrs) { if (Object.prototype.hasOwnProperty.call(attrs, k)) { e.setAttribute(k, attrs[k]); } }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}
	function isOpen() { return box.tagName !== 'DETAILS' || box.open; }

	// ── Server data ─────────────────────────────────────────────────────────

	function poll() {
		if (!isOpen() || document.hidden) { return; }
		var asked = Date.now();
		RW.getJSON(url).then(function (d) {
			fetchFailed = false;
			data = d;
			if (d.now_ms) { skewMs = d.now_ms - Math.round((asked + Date.now()) / 2); }
			var key = (d.outline || []).length ? d.outline_source + ':' + d.outline.length + ':' + d.outline[0].join(',') : '';
			if (key !== trackKey) { trackKey = key; track = key ? T.build(d.outline) : null; drawTrack(); }
			draw();
		}).catch(function () { fetchFailed = true; draw(); });
	}

	// ── The outline ─────────────────────────────────────────────────────────

	function drawTrack() {
		svg.textContent = '';
		layer = null;
		if (!track) { return; }
		var xs = track.pts.map(function (p) { return p[0]; }), ys = track.pts.map(function (p) { return -p[1]; });
		var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs), minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
		size = Math.max(maxX - minX, maxY - minY, 1);
		var pad = size * 0.05;
		svg.setAttribute('viewBox', [minX - pad, minY - pad, maxX - minX + 2 * pad, maxY - minY + 2 * pad].map(function (v) { return v.toFixed(1); }).join(' '));
		var d = 'M' + track.pts.map(function (p) { return p[0].toFixed(1) + ' ' + (-p[1]).toFixed(1); }).join('L') + 'Z';
		svg.appendChild(el('path', { 'class': 'tm-road-edge', d: d, 'stroke-width': (size * 0.022).toFixed(1) }));
		svg.appendChild(el('path', { 'class': 'tm-road', d: d, 'stroke-width': (size * 0.014).toFixed(1) }));
		// The start/finish line: across the track at its first point.
		var a = track.pts[0], b = track.pts[1], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
		var nx = -(b[1] - a[1]) / len * size * 0.02, ny = (b[0] - a[0]) / len * size * 0.02;
		svg.appendChild(el('line', { 'class': 'tm-sf', x1: (a[0] - nx).toFixed(1), y1: (-(a[1] - ny)).toFixed(1), x2: (a[0] + nx).toFixed(1), y2: (-(a[1] + ny)).toFixed(1), 'stroke-width': (size * 0.006).toFixed(1) }));
		layer = el('g', { 'class': 'tm-cars' });
		svg.appendChild(layer);
	}

	// ── The cars ────────────────────────────────────────────────────────────

	function caution(session) {
		var flag = session ? session.flag : '';
		var S = window.RWStrategy;
		return !!flag && ((S && S.isCautionFlagText ? S.isCautionFlagText(flag) : /yellow|caution|fcy|code/i.test(flag)) || /red/i.test(flag));
	}

	/** Note a caution coming out or ending. */
	function noteCaution(session) {
		if (session !== cautionSession) { cautionSession = session; cautions = []; }
		if (!session) { return; }
		var out = caution(session), last = cautions[cautions.length - 1];
		if (out && (!last || last.to !== null)) {
			cautions.push({ from: Date.now(), to: null });
			if (cautions.length > 20) { cautions.shift(); }
		} else if (!out && last && last.to === null) {
			last.to = Date.now();
		}
	}
	document.addEventListener('rw:field', function () { noteCaution(window.RWField ? window.RWField.read().session : null); });

	/** Note each car's newly completed laps with the flag they finished under. */
	function noteFlags(session, cars, underCaution) {
		if (flagSession !== session) { flagSession = session; lapFlags = {}; lastLapSeen = {}; }
		cars.forEach(function (c) {
			if (c.laps === null) { return; }
			if (lastLapSeen[c.id] === undefined) { lastLapSeen[c.id] = c.laps; return; }
			if (c.laps > lastLapSeen[c.id]) {
				var f = lapFlags[c.id] || (lapFlags[c.id] = {});
				for (var l = lastLapSeen[c.id] + 1; l <= c.laps; l++) { f[l] = !underCaution; }
				lastLapSeen[c.id] = c.laps;
			}
		});
	}

	/** Where a car from timing is estimated to be, or null: { frac, state }. */
	function estimateCar(session, c, now, underCaution) {
		var xs = session.crossings(c.number);
		if (!xs.length) { return null; }
		var f = lapFlags[c.id] || {};
		var expected = T.expectedLapMs(xs.map(function (x) { return { lapMs: x.lapMs, green: f[x.lap] }; }), c.bestMs);
		var crossed = xs[xs.length - 1].crossedMs;
		return T.estimate(now, crossed, expected, underCaution, T.lapInCaution(cautions, crossed));
	}

	function drawChips(classes, counts, ourClass) {
		var ids = Object.keys(counts).sort(function (a, b) { return a === ourClass ? -1 : b === ourClass ? 1 : String(classes[a] || a).localeCompare(String(classes[b] || b)); });
		var sig = ids.map(function (id) { return id + ':' + counts[id]; }).join('|') + '|' + classFilter;
		if (chipsEl.getAttribute('data-sig') === sig) { return; }
		chipsEl.setAttribute('data-sig', sig);
		chipsEl.textContent = '';
		var total = ids.reduce(function (n, id) { return n + counts[id]; }, 0);
		[['', 'All ' + total]].concat(ids.map(function (id) { return [id, (classes[id] || 'Class ' + id) + ' ' + counts[id]]; })).forEach(function (c) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'btn btn-small';
			b.textContent = c[1];
			b.setAttribute('aria-pressed', String(classFilter === c[0]));
			b.addEventListener('click', function () { classFilter = c[0]; store(KEY_CLASS, classFilter); chipsEl.removeAttribute('data-sig'); draw(); });
			chipsEl.appendChild(b);
		});
		chipsEl.hidden = ids.length < 2;
	}

	function draw() {
		if (!isOpen()) { return; }
		var field = window.RWField ? window.RWField.read() : null;
		var session = field ? field.session : null;
		var usNumber = field && field.car ? String(field.car) : fixedCar;
		var now = Date.now();

		if (!track) {
			emptyEl.hidden = false;
			emptyEl.textContent = data ? (data.empty || 'No track outline.') : fetchFailed ? 'Couldn’t load the track map (trying again).' : 'Loading the track…';
			svg.setAttribute('hidden', '');
			notesEl.textContent = '';
			chipsEl.hidden = true;
			statusEl.textContent = '';
			return;
		}
		emptyEl.hidden = true;
		svg.removeAttribute('hidden');

		var cars = session ? session.order().filter(function (c) { return c.number !== ''; }) : [];
		var underCaution = caution(session);
		noteCaution(session);
		noteFlags(session, cars, underCaution);
		var us = session && usNumber ? session.byNumber(usNumber) : null;
		var ourClass = us ? us.classId : null;
		var near = {};
		if (us && window.RMonitor) {
			var a = window.RMonitor.around(session, us.number);
			if (a && a.ahead) { near[a.ahead.car.id] = 'ahead'; }
			if (a && a.behind) { near[a.behind.car.id] = 'behind'; }
		}
		var counts = {};
		cars.forEach(function (c) { counts[c.classId] = (counts[c.classId] || 0) + 1; });
		if (classFilter && !counts[classFilter]) { classFilter = ''; }
		drawChips(session ? session.classes : {}, counts, ourClass);

		var gps = data && data.car && (now + skewMs) - data.car.utc <= GPS_FRESH_MS ? data.car : null;
		var placed = [], overdue = [], noLap = [];
		cars.forEach(function (c) {
			if (c === us && gps) { return; }
			if (c !== us && classFilter && c.classId !== classFilter) { return; }
			var e = estimateCar(session, c, now, underCaution);
			if (!e) { noLap.push(c); return; }
			if (e.state === 'overdue') { overdue.push(c); return; }
			placed.push({ car: c, xy: T.pointAt(track, e.frac), est: true, held: e.state === 'held' });
		});
		if (gps) { placed.push({ car: us || { id: '_us', number: usNumber || '', name: '', classId: ourClass }, xy: T.aheadOf(track, gps.lat, gps.lon, gps.speed_mps, (now + skewMs) - gps.utc), est: false }); }

		// Others under our class, our class under the cars beside us, our car on top.
		var rank = function (p) { return p.car === us || p.car.id === '_us' ? 3 : near[p.car.id] ? 2 : p.car.classId === ourClass ? 1 : 0; };
		placed.sort(function (a, b) { return rank(a) - rank(b); });
		if (!layer) { return; }
		layer.textContent = '';
		var r = size * 0.011;
		placed.forEach(function (p) {
			var c = p.car, isUs = c === us || c.id === '_us';
			var cls = 'tm-car ' + (isUs ? 'tm-us' : c.classId === ourClass || ourClass === null ? 'tm-class' : 'tm-other') +
				(p.est ? ' tm-est' : '') + (p.held ? ' tm-held' : '') + (isUs || near[c.id] ? ' tm-label' : '');
			var g = el('g', { 'class': cls, transform: 'translate(' + p.xy[0].toFixed(1) + ' ' + (-p.xy[1]).toFixed(1) + ')' });
			var cname = session && session.classes[c.classId] ? ' (' + session.classes[c.classId] + ')' : '';
			g.appendChild(el('title', {}, '#' + c.number + (c.name ? ' ' + c.name : '') + cname +
				(p.est ? ' · estimated from its last crossing' + (p.held ? ', held short of the line until it crosses' : '') : ' · GPS') +
				(near[c.id] ? ' · ' + near[c.id] + ' of us in class' : '')));
			g.appendChild(el('circle', { r: (isUs ? r * 1.5 : r).toFixed(1), 'stroke-width': (r * 0.35).toFixed(1) }));
			// Our number sits below our dot, every other above, so the cars beside us keep theirs readable.
			g.appendChild(el('text', { y: (isUs ? r * 4 : -r * 1.6).toFixed(1), 'font-size': (r * (isUs ? 2.4 : 2)).toFixed(1), 'stroke-width': (r * 0.5).toFixed(1) }, '#' + c.number));
			layer.appendChild(g);
		});

		// Under the map: where our car comes from, and who isn't drawn.
		var notes = [];
		if (gps) {
			notes.push('Our car: GPS, ' + Math.max(0, Math.round(((now + skewMs) - gps.utc) / 1000)) + ' s old' + (gps.speed_mps > 0 ? ', moved on by its speed.' : '.'));
		} else if (us) {
			notes.push('Our car: no GPS fix, so estimated from timing like the others (dashed).');
		} else if (usNumber) {
			notes.push('Our car: no GPS fix' + (session ? ' and #' + usNumber + ' isn’t in the timing session.' : '.'));
		}
		if (!field) {
			notes.push('Race Monitor isn’t set up for this event, so only our car shows.');
		} else if (!cars.length) {
			notes.push('No live timing session: other cars show once Race Monitor sends one (Live timing light).');
		} else {
			notes.push('Other cars are estimated from their last line crossing and recent green laps (dashed).' + (underCaution ? ' Under caution: cars due at the line are held just short of it.' : '') +
				(cautions.length ? ' A lap that ran into a caution is reckoned at twice the usual lap until the car crosses the line.' : ''));
		}
		var nums = function (list) {
			var shown = list.slice(0, 12).map(function (c) { return '#' + c.number; }).join(', ');
			return list.length > 12 ? shown + ' and ' + (list.length - 12) + ' more' : shown;
		};
		if (overdue.length) { notes.push('Overdue (in the pits or stopped): ' + nums(overdue) + '.'); }
		if (noLap.length) { notes.push('No lap yet: ' + nums(noLap) + '.'); }
		if (field && field.stale && cars.length) { notes.push('Race Monitor has gone quiet: the estimates run on from the last crossings it sent.'); }
		if (fetchFailed) { notes.push('Couldn’t reach the server for our GPS (trying again).'); }
		notesEl.textContent = notes.join(' ');
		statusEl.textContent = (data && data.track ? data.track : '') + (session && session.flag ? ' · ' + session.flag : '');
	}

	// ── Open / closed ───────────────────────────────────────────────────────

	if (box.tagName === 'DETAILS') {
		// Closed until someone opens it (then remembered either way): closed, it neither polls nor draws.
		box.open = store(KEY_OPEN) === '1';
		box.addEventListener('toggle', function () {
			// A sheet layout that hides the panel closes it (sheet-layout.js sets data-lay-closed): that is not the user's choice.
			if (!box.dataset.layClosed) { store(KEY_OPEN, box.open ? '1' : '0'); }
			if (box.open) { poll(); }
		});
	}
	document.addEventListener('visibilitychange', function () { if (!document.hidden) { poll(); } });
	poll();
	setInterval(poll, POLL_MS);
	setInterval(draw, DRAW_MS);
})();
