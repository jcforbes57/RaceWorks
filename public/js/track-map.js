/*
 * The track map on the run sheet (and its pop-out, /strategy/{id}/map).
 *
 * The outline and our car's GPS come from the server (/strategy/{id}/map.json,
 * src/TrackMap.php), polled every POLL_MS. Every other car comes from the live
 * session field-timing.js already keeps (RWField.read()): no second socket.
 * With Red Mist, a car carries its GPS fix (car.lat/lon, TrackMapCore.hasFix)
 * and is drawn solid on the outline nearest it, as a square in the pit lane
 * (TrackMapCore.pitOf; the map has no pit-lane line, so beside it);
 * a car without one, every car with Race Monitor, and every car while the
 * feed or the car is stale, is placed by the time since its last line
 * crossing over its expected lap (track-map-core.js) and drawn dashed. Our
 * car is drawn at our logger's GPS fix while one is fresh, else at Red Mist's,
 * else estimated like the others. Marks are drawn by TrackMapDraw.drawCar,
 * as the control screen's field map draws them.
 *
 * Colours: our car highlighted, every other car in its class colour (the
 * Field map's). The class chips (All, the focused car's class, the others;
 * one setting shared with the Field map) mute the other classes. Car numbers
 * show on hover, and always on our car and the cars just ahead and behind
 * in class.
 */
(function () {
	'use strict';
	var box = document.getElementById('track-map');
	var T = window.TrackMapCore, D = window.TrackMapDraw;
	if (!box || !T || !D) { return; }
	var NS = 'http://www.w3.org/2000/svg';
	var POLL_MS = 1000;
	var DRAW_MS = 500;
	/** Our car's fix older than this is not where the car is now. */
	var GPS_FRESH_MS = 15000;
	var KEY_OPEN = 'rw.trackmap.open';

	var svg = box.querySelector('.tm-svg');
	var emptyEl = box.querySelector('.tm-empty');
	var notesEl = box.querySelector('.tm-notes');
	var pitEl = box.querySelector('.tm-pitcol');
	var stageBox = box.querySelector('.tm-stage');
	var pitSince = {};        // car number → when this page first saw it in the pit lane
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
	var anim = window.MapAnim ? window.MapAnim.create() : null;   // moves the marks between fixes (map-anim.js)
	var size = 1;             // the outline's larger extent, metres (dot sizes scale with it)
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

	function onData(d, skew) {
		fetchFailed = false;
		data = d;
		if (skew !== null) { skewMs = skew; }
		var key = (d.outline || []).length ? d.outline_source + ':' + d.outline.length + ':' + d.outline[0].join(',') : '';
		if (key !== trackKey) { trackKey = key; track = key ? T.build(d.outline) : null; if (anim) { anim.setTrack(track); } drawTrack(); }
		draw();
	}
	function onError() { fetchFailed = true; draw(); }
	function poll() { if (window.RWMapFeed) { window.RWMapFeed.poll(); } }
	if (window.RWMapFeed) { window.RWMapFeed.subscribe(url, { want: isOpen, onData: onData, onError: onError }); }
	// Our car's logged speeds round the lap: every dot runs on them between fixes (else on the outline's corners).
	if (window.RWMapFeed && anim) { window.RWMapFeed.speedProfile(url, anim.setProfile); }

	var stageEl = box.querySelector('.tm-stage');
	if (stageEl && D.fitStage) {
		var refit = D.fitStage(box, stageEl, 80, function () { return box.tagName === 'DETAILS' && box.open && box.matches('.dock-body > details.track-map'); });
		box.addEventListener('toggle', refit);
	}

	// ── The outline ─────────────────────────────────────────────────────────

	function drawTrack() {
		layer = null;
		var drawn = D.drawRoad(svg, track);
		if (!drawn) { return; }
		size = drawn.size;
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

	var pointerBox = box.querySelector('.tm-pointer-toggle input');
	if (pointerBox) {
		pointerBox.checked = D.pointerPref();
		pointerBox.addEventListener('change', function () { D.setPointerPref(pointerBox.checked); draw(); });
	}

	/** The sheet's hub, or null (the pop-out page has none). */
	function sheetHub() {
		var hub = window.RWHub, bootEl = document.getElementById('strategy-boot');
		if (!hub || !bootEl) { return null; }
		try { return hub.forSheet(JSON.parse(bootEl.textContent).planId); } catch (e) { return null; }
	}

	/** The car the map is about: the control screen's Focus dropdown's car, else ours. */
	function focusCar(ourNumber) {
		var FO = window.RWScreenFocus, h = sheetHub();
		if (!h || !FO) { return ourNumber; }
		return FO.carOf(FO.clean(h.get('focus')), ourNumber || '') || ourNumber;
	}

	// The control screen's per-window vs choice: a select in the bar, and a ring on the set's cars.
	// The hub script may load after this one, so it is looked for on the first draw.
	var vsHub = null, vsTried = false;
	var VS_LABELLED = 8;   // a set this small is labelled with its car numbers; a bigger one only rings
	function vsSetup() {
		if (vsTried) { return; }
		vsTried = true;
		var bar = box.querySelector('.tm-bar'), WV = window.RWWindowVs, keep = window.RWKeepView;
		vsHub = sheetHub();
		if (!vsHub || !WV || !keep || !bar) { vsHub = null; return; }
		var put = function () { if (vsHub.get('vs') !== undefined) { WV.bar(bar, vsHub, 'track-map', keep); } };
		vsHub.on('vs', function () { put(); setTimeout(draw, 0); });
		vsHub.on('focus', put);
	}

	function drawChips(session, counts, focusClassId) {
		var classes = Object.keys(counts).map(function (id) { return { id: id, name: session && session.classes && session.classes[id] || 'Class ' + id, count: counts[id] }; });
		var sig = classes.map(function (k) { return k.id + ':' + k.count; }).join('|') + '|' + D.classSetting() + '|' + focusClassId;
		if (chipsEl.getAttribute('data-sig') === sig) { return; }
		chipsEl.setAttribute('data-sig', sig);
		D.drawClassChips(chipsEl, classes, focusClassId, function () { chipsEl.removeAttribute('data-sig'); draw(); });
		chipsEl.hidden = classes.length < 2;
	}

	function draw() {
		if (!isOpen()) { return; }
		vsSetup();
		var field = window.RWField ? window.RWField.read() : null;
		var session = field ? field.session : null;
		var ourNumber = field && field.car ? String(field.car) : fixedCar;
		var usNumber = focusCar(ourNumber);   // the car the highlight and the pointer follow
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
		var vsSet = us && vsHub && window.RWWindowVs && vsHub.get('vs') !== undefined ? window.RWWindowVs.resolve(vsHub, 'track-map', session, usNumber) : [];
		var counts = {};
		cars.forEach(function (c) { counts[c.classId] = (counts[c.classId] || 0) + 1; });
		var fClass = ourClass;   // ourClass is the focus car's class: us is the focus car
		var classIds = T.classOrder(Object.keys(counts), fClass);
		drawChips(session, counts, fClass);
		var setting = T.classSettingFor(D.classSetting(), Object.keys(counts));

		// Our logger's fix is our car's: another focus car is placed like the rest.
		var gps = usNumber === ourNumber && data && data.car && (now + skewMs) - data.car.utc <= GPS_FRESH_MS ? data.car : null;
		var fieldStale = !!(field && field.stale);
		var placed = [], overdue = [], noLap = [], fixed = 0, pitted = [];
		cars.forEach(function (c) {
			if (c === us && gps) { return; }
			if (!fieldStale && !c.stale && T.hasFix(c)) {
				var pit = T.pitOf(c);
				if (c !== us) { fixed++; }
				placed.push({ car: c, xy: T.toXY(track, c.lat, c.lon), est: false, pit: pit, redMist: true,
					spec: { lat: c.lat, lon: c.lon, pit: !!pit, stale: false, speedMph: typeof c.speedMph === 'number' ? c.speedMph : undefined } });
				return;
			}
			var e = estimateCar(session, c, now, underCaution);
			if (!e) { noLap.push(c); return; }
			if (e.state === 'overdue') { overdue.push(c); return; }
			placed.push({ car: c, xy: T.pointAt(track, e.frac), est: true, held: e.state === 'held', spec: { frac: e.frac } });
		});
		if (gps) {
			var ours = T.aheadOf(track, gps.lat, gps.lon, gps.speed_mps, (now + skewMs) - gps.utc);
			// The fix with the time it was taken: the dot runs on from there (map-anim-core.js), as aheadOf does for a still map.
			placed.push({ car: us || { id: '_us', number: usNumber || '', name: '', classId: ourClass }, xy: ours, est: false,
				spec: { lat: gps.lat, lon: gps.lon, fixMs: gps.utc - skewMs, speedMps: gps.speed_mps, moving: !(gps.speed_mps < 1) } });
		}

		// Others under our class, our class under the cars beside us, our car on top.
		var rank = function (p) { return p.car === us || p.car.id === '_us' ? 3 : near[p.car.id] ? 2 : p.car.classId === fClass ? 1 : 0; };
		// Cars in the pit lane are listed beside the map, not drawn on the circuit.
		cars.forEach(function (c) { var ph = T.pitOf(c); if (ph && !fieldStale && !c.stale && c !== us) { pitted.push({ number: c.number, classId: c.classId, phase: ph }); } });
		if (us && T.pitOf(us)) { pitted.push({ number: us.number, classId: us.classId, phase: T.pitOf(us) }); }
		placed = placed.filter(function (p) { return !p.pit; });
		placed.sort(function (a, b) { return rank(a) - rank(b); });
		if (!layer) { return; }
		layer.textContent = '';
		var r = size * 0.011;
		placed.forEach(function (p) {
			var c = p.car, isUs = c === us || c.id === '_us';
			var cname = session && session.classes[c.classId] ? ' (' + session.classes[c.classId] + ')' : '';
			var mark = D.drawCar(layer, {
				xy: anim && p.spec ? anim.place(c.id, p.spec) : p.xy, size: isUs ? 1.5 : 1, square: !!p.pit, below: isUs, label: '#' + c.number,
				cls: 'tm-car ' + (isUs ? 'tm-us' : 'fm-c' + (Math.max(classIds.indexOf(String(c.classId)), 0) % 6)) + (!isUs && T.classTreatment(c.classId, fClass, setting).muted ? ' tm-muted' : '') +
					(p.est ? ' tm-est' : '') + (p.held ? ' tm-held' : '') + (p.pit ? ' tm-pit' : '') + (isUs || near[c.id] ? ' tm-label' : '') + (!isUs && vsSet.indexOf(String(c.number)) >= 0 ? ' tm-vs' + (vsSet.length <= VS_LABELLED ? ' tm-label' : '') : ''),
				title: '#' + c.number + (c.name ? ' ' + c.name : '') + cname +
					(p.est ? ' · estimated from its last crossing' + (p.held ? ', held short of the line until it crosses' : '') : p.redMist ? ' · live timing GPS' + (p.pit ? ', pit lane: ' + p.pit : '') : ' · GPS') +
					(near[c.id] ? ' · ' + near[c.id] + ' of us in class' : '') + (!isUs && vsSet.indexOf(String(c.number)) >= 0 ? ' · in the vs set' : '')
			}, r);
			if (anim) { anim.bind(c.id, mark); }
		});
		if (anim) { anim.sweep(); anim.follow('pointer', null); }
		var ourMark = placed.filter(function (p) { return p.car === us || p.car.id === '_us'; })[0];
		if (ourMark && D.pointerPref()) {
			var ourKey = ourMark.car.id;
			D.drawPointer(layer, track, ourKey, anim && anim.xy(ourKey) || ourMark.xy, 'tm-pointer-us', size, anim);
		}

		// Under the map: where our car comes from, and who isn't drawn.
		var notes = [];
		var who = usNumber === ourNumber ? 'Our car' : '#' + usNumber;
		var usFix = placed.some(function (p) { return p.car === us && p.redMist; });
		if (gps) {
			notes.push(who + ': GPS, ' + Math.max(0, Math.round(((now + skewMs) - gps.utc) / 1000)) + ' s old' + (gps.speed_mps > 0 ? ', moved on by its speed.' : '.'));
		} else if (usFix) {
			notes.push(who + ': live timing GPS (no fresh fix from our logger).');
		} else if (us) {
			notes.push(who + ': no GPS fix, so estimated from timing like the others (dashed).');
		} else if (usNumber) {
			notes.push('#' + usNumber + ': no GPS fix' + (session ? ' and it isn’t in the timing session.' : '.'));
		}
		if (!field) {
			notes.push('Race Monitor isn’t set up for this event, so only our car shows.');
		} else if (!cars.length) {
			notes.push('No live timing session: other cars show once Race Monitor sends one (Live timing light).');
		} else if (fixed) {
			notes.push('Other cars: live timing GPS (solid), on the outline nearest the fix.');
			notes.push('Any without a fix are estimated from their last line crossing (dashed).');
		} else {
			notes.push('Other cars are estimated from their last line crossing and recent green laps (dashed).');
			if (underCaution) { notes.push('Under caution, cars due at the line are held just short of it.'); }
			if (cautions.length) { notes.push('A lap that ran into a caution counts as twice the usual lap until the car crosses.'); }
		}
		var nums = function (list) {
			var shown = list.slice(0, 12).map(function (c) { return '#' + c.number; }).join(', ');
			return list.length > 12 ? shown + ' and ' + (list.length - 12) + ' more' : shown;
		};
		if (overdue.length) { notes.push('Overdue (in the pits or stopped): ' + nums(overdue) + '.'); }
		if (noLap.length) { notes.push('No lap yet: ' + nums(noLap) + '.'); }
		if (field && field.stale && cars.length) { notes.push('Race Monitor has gone quiet: the estimates run on from the last crossings it sent.'); }
		if (fetchFailed) { notes.push('Couldn’t reach the server for our GPS (trying again).'); }
		notesEl.textContent = '';
		notes.forEach(function (n) { var li = document.createElement('li'); li.textContent = n; notesEl.appendChild(li); });
		if (pitEl) {
			pitSince = T.pitSince(pitSince, pitted.map(function (p) { return p.number; }), now);
			D.drawPitColumn(pitEl, T.pitColumn(pitted, { since: pitSince, nowMs: now, ourNo: ourNumber, focusNo: usNumber, focusClassId: fClass, setting: setting, max: 8 }),
				function (id) { return Math.max(classIds.indexOf(String(id)), 0); });
			D.placePitColumn(stageBox, svg);
		}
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
	poll();
	setInterval(draw, DRAW_MS);
})();
