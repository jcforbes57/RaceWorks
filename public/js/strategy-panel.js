/*
 * The Strategy panel on the run sheet (collapsed until opened; nothing is computed while closed): who should drive the rest of the
 * race, tire wear, tires-or-not at a stop, fuel save to skip a stop, and a
 * mount for the rivals module (#strategy-rivals, filled by rivals code).
 *
 * Numbers come from public/js/strategy-model.js. Inputs:
 *   window.RWSheet  the plan, laps, drivers and paceHistory (earlier sheets
 *                   of the car and track, and tire brands: src/PaceHistory.php),
 *                   set by strategy.js on every render (event "rw:sheet")
 *   window.RWField  field-timing.js's read(): the live Race Monitor session,
 *                   read afresh on every compute (event "rw:field")
 * Nothing here writes anywhere: the two settings (tire change time, cost
 * of saving fuel) stay in this browser.
 */
(function () {
	'use strict';
	var box = document.getElementById('strategy-panel');
	if (!box || !window.RWStrategyModel || !window.RWStrategy) { return; }
	var M = window.RWStrategyModel;
	var S = window.RWStrategy;
	var $ = function (id) { return document.getElementById(id); };
	var SETTINGS_KEY = 'rw-strategy-panel';
	// Driver colours, fixed by the driver's place in the event roster (dark-surface categorical steps).
	var COLOURS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23'];

	var settings = (function () {
		try { return Object.assign({ tireChangeS: 30, saveCostS: 0.4 }, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch (e) { return { tireChangeS: 30, saveCostS: 0.4 }; }
	}());

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined && text !== null) { e.textContent = text; }
		return e;
	}
	function svgEl(tag, attrs) {
		var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
		Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
		return e;
	}
	function fmtS(s, d) { return s === null || s === undefined || !isFinite(s) ? '–' : s.toFixed(d === undefined ? 1 : d) + ' s'; }
	function signed(s, d) { return (s > 0 ? '+' : s < 0 ? '−' : '±') + Math.abs(s).toFixed(d === undefined ? 1 : d); }
	function lapText(s) {
		var m = Math.floor(s / 60);
		var r = s - m * 60;
		return m + ':' + (r < 10 ? '0' : '') + r.toFixed(2);
	}
	function hms(t) {
		var m = /^(\d+):(\d\d):(\d\d)/.exec(String(t || '').trim());
		return m ? (+m[1] * 3600 + +m[2] * 60 + +m[3]) : null;
	}
	function empty(node, why) {
		node.textContent = '';
		node.appendChild(el('p', 'empty', why));
	}

	// ── Gathering the inputs ────────────────────────────────────────────────

	/** Everything the model needs from the sheet, or { why }. */
	function sheetInputs() {
		var sh = window.RWSheet;
		if (!sh || !sh.plan) { return { why: 'waiting for the run sheet' }; }
		var plan = sh.plan;
		var laps = (typeof sh.laps === 'function' ? sh.laps() : sh.laps) || [];
		var comp = S.compute(plan, laps);
		var np = S.normalisePlan(plan);
		var stretches = S.driveStretches(comp.rows, Math.round(comp.summary.avgGreenMs || np.targetMs || 0));
		var driverAt = {};
		stretches.forEach(function (st) { st.rows.forEach(function (i) { driverAt[i] = st.driverId; }); });
		var last = stretches.length ? stretches[stretches.length - 1] : null;
		var drivers = (sh.drivers || []).map(function (d, i) {
			return { id: d.id, name: d.name, colour: COLOURS[i % COLOURS.length] };
		});
		var green = M.greenLaps(comp.rows, driverAt);
		var hist = history(sh.paceHistory);
		var fit = M.historyPace(M.fit(green, drivers), drivers, hist.sheets, {
			target: M.tireKey(comp.summary.tires, hist.models), labels: hist.labels, here: np.mode === 'race' ? 'this race' : 'this session',
			hereAt: plan.race_start_at ? Date.parse(String(plan.race_start_at).replace(' ', 'T') + 'Z') : Date.now()
		});
		return { plan: plan, np: np, comp: comp, s: comp.summary, drivers: drivers, fit: fit, green: green,
			// The max drive time is per stretch in the car (as the Driver box): the current stretch, pace laps included.
			current: last ? last.driverId : null, currentStretchS: last ? last.ms / 1000 : 0,
			confound: M.confound(green, drivers) };
	}

	/**
	 * Each earlier sheet's pace per driver and tire model, through the same
	 * engine and fit as this sheet. Worked out once: earlier sheets don't
	 * change while this one is open.
	 */
	var histCache = null;
	function history(ph) {
		if (histCache && histCache.from === ph) { return histCache; }
		var models = (ph && ph.tireModels) || {};
		var labels = {};
		Object.keys(models).forEach(function (id) { var k = M.tireKey({ x: id }, models); if (k) { labels[k.key] = k.label; } });
		var tireKey = function (row) { var k = M.tireKey(row.tires, models); return k ? k.key : ''; };
		var sheets = ((ph && ph.sheets) || []).map(function (h) {
			try {
				var comp = S.compute(h.plan, h.laps);
				var at = {};
				S.driveStretches(comp.rows, Math.round(comp.summary.avgGreenMs || 0)).forEach(function (st) { st.rows.forEach(function (i) { at[i] = st.driverId; }); });
				var green = M.greenLaps(comp.rows, at, { tireKey: tireKey });
				var ids = {};
				green.forEach(function (l) { ids[l.driverId] = true; });
				return { name: h.name, startedAt: h.startedAt, pace: M.fitByTires(green, Object.keys(ids).map(function (id) { return { id: id }; })).pace };
			} catch (e) { return null; }
		}).filter(Boolean);
		histCache = { from: ph, sheets: sheets, models: models, labels: labels };
		return histCache;
	}

	/** Recent green pace of a field car (s/lap): its last 8 laps, those over the median + 5 s dropped. */
	function recentPace(session, number) {
		var xs = session.crossings(number).slice(-8).map(function (x) { return x.lapMs / 1000; }).filter(function (v) { return v > 0; });
		if (xs.length < 3) {
			// Just connected (Race Monitor sends no history): the last lap if it looks like a racing lap, else best + 3%.
			var c = session.byNumber(number);
			if (!c || !(c.bestMs > 0)) { return null; }
			return c.lastMs > 0 && c.lastMs <= c.bestMs * 1.1 ? c.lastMs / 1000 : c.bestMs * 1.03 / 1000;
		}
		xs.sort(function (a, b) { return a - b; });
		var med = xs[Math.floor(xs.length / 2)];
		var keep = xs.filter(function (v) { return v <= med + 5; });
		return keep.reduce(function (a, b) { return a + b; }, 0) / keep.length;
	}

	/**
	 * Our car and its class from the live session: { us, rivals, toFlagS,
	 * source } or { why }. Rivals use RWRivals (it estimates their stops)
	 * when that module is loaded; else their recent pace and our stop count.
	 */
	function fieldInputs(stopsLeftUs, sheetLeftS) {
		var F = window.RWField && typeof window.RWField.read === 'function' ? window.RWField.read() : null;
		var session = F && F.live ? F.session : null;
		if (!session) { return { why: 'no live timing (Live timing is off, or there is no Race Monitor session)' }; }
		var us = F.car ? session.byNumber(F.car) : null;
		if (!us) { return { why: 'no live timing: our car isn’t in the Race Monitor session' }; }
		// Race Monitor's time to go; a race that doesn't send one (00:00:00 while running) uses the sheet's.
		var togo = hms(session.timeToGo);
		var clock = 'Race Monitor';
		if (!togo && !/finish|checker/i.test(session.flag || '') && sheetLeftS > 0) { togo = sheetLeftS; clock = 'run sheet'; }
		if (session.startedAt === null || togo === null || us.totalMs === null) { return { why: 'no live timing: waiting for the race clock' }; }
		var now = Date.now();
		var raceNowS = (now - session.startedAt) / 1000;
		var flagRaceS = raceNowS + togo;
		var rivals = [];
		var source = 'pace';
		var byCar = {};
		if (window.RWRivals && typeof window.RWRivals.analyse === 'function') {
			try {
				(window.RWRivals.analyse(session, F.car, now, session.startedAt + flagRaceS * 1000) || []).forEach(function (r) { if (!r.us) { byCar[String(r.car)] = r; } });
				source = 'rivals';
			} catch (e) { byCar = {}; }
		}
		session.order(us.classId).forEach(function (c) {
			if (c === us || c.laps === null || c.totalMs === null) { return; }
			var rv = byCar[String(c.number)];
			var pace = rv && rv.paceS > 0 ? rv.paceS : recentPace(session, c.number);
			rivals.push({ car: String(c.number), laps: c.laps, toFlagS: flagRaceS - c.totalMs / 1000, paceS: pace,
				stopsLeft: rv && rv.stopsLeftEst !== undefined && rv.stopsLeftEst !== null ? rv.stopsLeftEst : stopsLeftUs,
				confidence: rv ? rv.confidence : null });
		});
		return { us: us, rivals: rivals, toFlagS: flagRaceS - us.totalMs / 1000, session: session, car: F.car, source: source, clock: clock, position: session.order(us.classId).indexOf(us) + 1, className: session.classes[us.classId] || '' };
	}

	// ── Driver choice ───────────────────────────────────────────────────────

	function renderDrivers(inp, field) {
		var node = $('sp-drivers');
		node.textContent = '';
		var s = inp.s;
		var rate = S.ratesFor({ flag: 'G', driver_person_id: inp.current }, inp.np).racing;
		var stintLaps = rate > 0 ? Math.max(inp.np.capacity - inp.np.reserve, 0) / rate : null;
		var live = !field.why;
		var input = {
			fit: inp.fit,
			drivers: inp.drivers,
			currentId: inp.current,
			currentStretchS: inp.currentStretchS,
			maxDriveS: inp.np.maxDriveMs ? inp.np.maxDriveMs / 1000 : null,
			timeLeftS: live ? field.toFlagS : (s.timeLeftMs || 0) / 1000,
			car: { lapsDone: live ? field.us.laps : s.lap, fuelLaps: lastFuelLaps(inp), tireAge: s.lapsOnTires || 0 },
			pit: { toStop: s.stopsLeft > 0 && s.lapsToReserve !== null ? Math.max(Math.floor(s.lapsToReserve), 0) : null,
				stintLaps: stintLaps ? Math.floor(stintLaps) : null, stopS: (inp.np.stopCostMs || 0) / 1000, tiresAtStop: false },
			rivals: live ? field.rivals : []
		};
		var p = M.project(input);
		if (!p.rows.length) { empty(node, p.why); return; }
		var nameOf = function (id) { return (inp.drivers.filter(function (d) { return d.id === id; })[0] || {}).name || 'Driver'; };
		var head = el('p', 'sp-lead');
		var best = p.rows.filter(function (r) { return r.position !== null; })[0];
		if (best && live) {
			var base = p.baseline;
			var worse = p.rows.filter(function (r) { return r.position !== null && r.position > best.position; });
			if (base && best.ids[0] !== base.ids[0] && best.position < base.position) {
				head.textContent = best.label + ' to the flag: P' + best.position + ' in class, ' + (base.position - best.position) + ' better than ' + base.label + ' staying in (' + best.confidence + ').';
			} else if (worse.length) {
				head.textContent = best.label + (base && best === base ? ' staying in' : '') + ' is best: P' + best.position + ' in class (' + best.confidence + '); ' + worse.map(function (r) { return r.label + ' P' + r.position; }).join(', ') + '.';
			} else {
				head.textContent = 'Driver choice doesn’t change the projected class position (P' + best.position + ').';
			}
		} else {
			head.textContent = p.why || '';
		}
		node.appendChild(head);
		var t = el('table', 'grid sp-table');
		var hr = el('tr');
		['Driver to the flag', 'Class pos', 'vs now', inp.confound.ok ? 'Pace' : 'Pace †', 'Laps at flag', 'Car ahead', 'Car behind', 'Confidence'].forEach(function (h, i) { hr.appendChild(el('th', i ? 'num' : '', h)); });
		t.appendChild(el('thead')).appendChild(hr);
		var tb = el('tbody');
		p.rows.forEach(function (r) {
			var tr = el('tr', r === p.baseline ? 'sp-base' : '');
			var who = el('td', '', r.label + (r === p.baseline ? ' (in the car)' : ''));
			tr.appendChild(who);
			// Where each driver's pace comes from: this race, or an earlier sheet.
			var srcs = r.ids.map(function (id) { return inp.fit.drivers[id]; }).filter(function (d) { return d && d.offset !== null && d.text; });
			if (srcs.length) {
				who.appendChild(el('span', 'hint sp-src', ' · ' + srcs.map(function (d) { return d.text; }).join(' + ')));
				who.title = r.ids.map(function (id) { var d = inp.fit.drivers[id]; return d && d.detail ? (nameOf(id) + ': ' + d.detail) : ''; }).filter(Boolean).join('\n');
			}
			if (r.position === null) {
				var why = inp.fit.drivers[r.ids[0]];
				var td = el('td', 'muted', r.note || '');
				if (why && why.offset === null && why.detail) { td.title = why.detail; }
				td.colSpan = 7;
				tr.appendChild(td);
				tb.appendChild(tr);
				return;
			}
			tr.appendChild(el('td', 'num mono', live ? 'P' + r.position : '–'));
			tr.appendChild(el('td', 'num mono' + (r.deltaPos > 0 ? ' sp-up' : r.deltaPos < 0 ? ' sp-down' : ''), live && r.deltaPos ? signed(r.deltaPos, 0) : ''));
			tr.appendChild(el('td', 'num mono', r.paceS ? lapText(r.paceS) + (r.paceDeltaS > 0.05 ? ' (+' + r.paceDeltaS.toFixed(1) + ')' : '') : '–'));
			tr.appendChild(el('td', 'num mono', r.laps.toFixed(1)));
			tr.appendChild(el('td', 'num mono', r.ahead ? '#' + r.ahead.car + ' ' + fmtS(r.ahead.gapS) : ''));
			tr.appendChild(el('td', 'num mono', r.behind ? '#' + r.behind.car + ' ' + fmtS(r.behind.gapS) : ''));
			tr.appendChild(el('td', 'num', r.confidence + (r.note ? ' *' : '')));
			tr.title = (r.note ? r.note + '. ' : '') + (r.sigmaS ? 'Pace uncertainty over the run: ±' + r.sigmaS.toFixed(0) + ' s. ' : '') + r.stops + ' stop(s)' + (r.extraStop ? ' (one extra for the driver change)' : '');
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		var wrap = el('div', 'table-scroll');
		wrap.appendChild(t);
		node.appendChild(wrap);
		var f = inp.fit;
		node.appendChild(el('p', 'hint', 'From now to the flag at green pace: the driver in the car stays until the next fuel stop, then the chosen driver drives to the flag (paired with the quickest driver with time left if the max drive time runs out). Pace = driver offset ' +
			'+ fuel ' + f.a.toFixed(4) + ' s/lap since the fill (' + f.source.fuel + ') + tires ' + f.b.toFixed(4) + ' s/lap of tire age (' + f.source.tire + '), from ' + f.n + ' green laps' + (f.rmse ? ', ±' + f.rmse.toFixed(2) + ' s per lap' : '') + '. ' +
			(live ? 'Time to the flag from the ' + field.clock + ' clock. Class cars from Race Monitor' + (field.source === 'rivals' ? ' with the rivals module’s stop estimates' : ': recent pace, assuming they stop as often as we do') + '. Gaps are at the flag. ' : '') +
			'A driver with fewer than ' + M.DEFAULTS.minLapsPerDriver + ' green laps here takes their pace from earlier run sheets of this car and track, on the same tires when they have them; “?” marks a pace that may be off (hover a name for how it was worked out). ' +
			'Confidence: likely = margin over twice the pace uncertainty, lean = over once, toss-up = less.' + (f.note ? ' Note: ' + f.note + '.' : '')));
		if (!inp.confound.ok) { node.appendChild(el('p', 'sp-warn', '† ' + inp.confound.note + ', so part of a driver’s pace here may be their tires’ age.')); }
	}

	function lastFuelLaps(inp) {
		var n = 0;
		inp.comp.rows.forEach(function (r) { if (!r.isPace) { n += 1; } if (r.isPit) { n = 0; } });
		return n;
	}

	// ── Tire degradation chart ──────────────────────────────────────────────

	/** The fitted wear in words, unclamped, with its uncertainty (±2 standard errors). */
	function wearText(f) {
		var w = f.wear;
		if (!w) { return 'Tire wear: can’t be fitted from these laps (' + (f.note || 'too few laps') + ').'; }
		var pm = w.se !== null ? ' ± ' + (2 * w.se).toFixed(3) : '';
		return 'Tire wear (fitted): ' + signed(w.b, 3) + pm + ' s per lap of tire age. ' +
			(w.zero ? 'That is indistinguishable from 0: no wear you can measure in these laps.' : (w.b > 0 ? 'Lap times measurably rise as the tires age.' : 'Lap times measurably fall as the tires age, which tires don’t do: something else (track, traffic, drivers) is in it.')) +
			(f.b !== w.b ? ' The projections use ' + f.b.toFixed(3) + '.' : '');
	}

	var chartKey = null;
	var hovering = false;

	function renderChart(inp) {
		var node = $('sp-chart');
		var f = inp.fit;
		var key = inp.green.length + ':' + (inp.green.length ? inp.green[inp.green.length - 1].index : '') + ':' + f.a.toFixed(5);
		if (key === chartKey || hovering) { return; }
		chartKey = key;
		node.textContent = '';
		var series = M.stints(inp.green, f.a).filter(function (st) { return st.points.length >= 3; });
		if (!series.length) { empty(node, 'Needs green laps (3 or more in a stint) to draw.'); return; }
		var colourOf = {};
		var nameOf = {};
		inp.drivers.forEach(function (d) { colourOf[d.id] = d.colour; nameOf[d.id] = d.name; });
		var setName = {};
		((window.RWSheet && window.RWSheet.tireSets) || []).forEach(function (t) { setName[t.id] = t.name; });

		node.appendChild(el('p', 'sp-lead', wearText(f)));
		if (!inp.confound.ok) { node.appendChild(el('p', 'sp-warn', inp.confound.note + '.')); }

		var W = 780, H = 300, L = 58, R = 200, T = 10, B = 34;
		var xs = [], ys = [];
		series.forEach(function (st) { st.points.forEach(function (p) { xs.push(p.x); }); st.median.forEach(function (m) { ys.push(m.y); }); });
		var xMin = Math.max(Math.min.apply(null, xs) - 1, 0), xMax = Math.max.apply(null, xs) + 1;
		// The y range follows the medians (with room): a lap far off them is pinned to the edge, never stretching the axis.
		var yMin = Math.floor(Math.min.apply(null, ys) - 1.5), yMax = Math.ceil(Math.max.apply(null, ys) + 1.5);
		var x = function (v) { return L + (v - xMin) / Math.max(xMax - xMin, 1) * (W - L - R); };
		var y = function (v) { return T + (1 - (Math.min(Math.max(v, yMin), yMax) - yMin) / (yMax - yMin)) * (H - T - B); };
		var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'sp-svg', role: 'img', 'aria-label': 'Green lap times with the fuel effect taken out, against laps on the tires, one line per stint' });
		var stepY = (yMax - yMin) > 8 ? 2 : 1;
		for (var v = yMin; v <= yMax; v += stepY) {
			svg.appendChild(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'sp-grid' }));
			var tl = svgEl('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'sp-tick' }); tl.textContent = lapText(v); svg.appendChild(tl);
		}
		var stepX = (xMax - xMin) > 60 ? 10 : 5;
		for (var a = Math.ceil(xMin / stepX) * stepX; a <= xMax; a += stepX) {
			var tx = svgEl('text', { x: x(a), y: H - B + 16, 'text-anchor': 'middle', class: 'sp-tick' }); tx.textContent = a; svg.appendChild(tx);
		}
		svg.appendChild(svgEl('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'sp-axis' }));
		var xl = svgEl('text', { x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle', class: 'sp-tick' }); xl.textContent = 'Laps on the tires'; svg.appendChild(xl);

		var tip = el('div', 'sp-tip');
		tip.hidden = true;
		var dots = svgEl('g', {});
		var lines = svgEl('g', {});
		var hits = svgEl('g', {});
		var labels = [];
		series.forEach(function (st, n) {
			var colour = colourOf[st.driverId] || '#9c9c9c';
			var who = (nameOf[st.driverId] || 'Driver').split(' ')[0];
			// Tire age runs per set: two stints can share ages on different sets, so the set is named.
			var title = who + ', ' + (setName[st.tireSetId] ? setName[st.tireSetId] + ' ' : 'tires ') + st.from + '→' + st.to;
			st.points.forEach(function (p) {
				var c = svgEl('circle', { cx: x(p.x), cy: y(p.y), r: 2.5, fill: colour, class: 'sp-dot' });
				dots.appendChild(c);
				var hit = svgEl('circle', { cx: x(p.x), cy: y(p.y), r: 7, fill: 'transparent' });
				hit.addEventListener('mouseenter', function (e) {
					hovering = true;
					tip.textContent = 'Lap ' + p.label + ' · ' + (nameOf[p.driverId] || 'Driver') + ' · stint ' + (n + 1) + ' (' + title + ') · ' + p.x + '-lap tires · ' +
						lapText(p.rawS) + ' raw, ' + lapText(p.y) + ' fuel-corrected (' + p.fuelLaps + ' laps since the fill)';
					tip.hidden = false;
					var r = node.getBoundingClientRect();
					tip.style.left = Math.max(Math.min(e.clientX - r.left + 10, r.width - 420), 0) + 'px';
					tip.style.top = (e.clientY - r.top - 36) + 'px';
					c.setAttribute('r', 4.5);
				});
				hit.addEventListener('mouseleave', function () { hovering = false; tip.hidden = true; c.setAttribute('r', 2.5); });
				hits.appendChild(hit);
			});
			var d = st.median.map(function (m, i) { return (i ? 'L' : 'M') + x(m.x).toFixed(1) + ' ' + y(m.y).toFixed(1); }).join(' ');
			lines.appendChild(svgEl('path', { d: d, stroke: colour, class: 'sp-fit' }));
			var lastM = st.median[st.median.length - 1];
			labels.push({ x: x(lastM.x), y: y(lastM.y), text: title, colour: colour });
		});
		// Direct labels in the right margin at each stint's last median, nudged apart so none overlap.
		// Down from the top keeping 13 px apart, then back up from the bottom if the stack ran off the plot;
		// a label that still can't fit is left to the legend and the hover text.
		var GAP = 13;
		labels.sort(function (p, q) { return p.y - q.y; });
		var prev = -Infinity;
		labels.forEach(function (lb) { lb.ly = Math.max(lb.y, prev + GAP); prev = lb.ly; });
		var floor = H - B;
		for (var li = labels.length - 1; li >= 0; li--) {
			labels[li].ly = Math.min(labels[li].ly, floor);
			floor = labels[li].ly - GAP;
		}
		labels.filter(function (lb) { return lb.ly >= T; }).forEach(function (lb) {
			var ly = lb.ly;
			lines.appendChild(svgEl('line', { x1: W - R + 6, x2: W - R + 18, y1: ly, y2: ly, stroke: lb.colour, 'stroke-width': 2 }));
			var t = svgEl('text', { x: W - R + 22, y: ly + 4, class: 'sp-label' });
			t.textContent = lb.text;
			lines.appendChild(t);
		});
		svg.appendChild(dots);
		svg.appendChild(lines);
		svg.appendChild(hits);

		var legend = el('div', 'sp-legend');
		inp.drivers.forEach(function (d) {
			if (!series.some(function (st) { return st.driverId === d.id; })) { return; }
			var li = el('span', 'sp-key');
			var sw = el('i');
			sw.style.background = d.colour;
			li.appendChild(sw);
			li.appendChild(document.createTextNode(d.name));
			legend.appendChild(li);
		});
		legend.appendChild(el('span', 'muted', 'dots: green laps · line: 3-lap median, one per stint'));
		node.appendChild(legend);
		node.appendChild(svg);
		node.appendChild(tip);
		node.appendChild(el('p', 'hint', 'Each line is one stint, drawn against the age of the tires on the car (a stint on tires kept from the last stint starts further right). Lap times have the fuel effect taken out (' + f.a.toFixed(4) + ' s per lap since the fill, ' + f.source.fuel + '), so a line that rises means the car got slower as the tires aged. Green laps only: no in-, out-, yellow or excluded laps, nor laps over 5 s off the driver’s average.'));
	}

	// ── Tires now? / Fuel save? ─────────────────────────────────────────────

	/** A setting input, built once: redraws never touch it. */
	function setting(key, label, step) {
		var wrap = el('label', 'sp-setting', label + ' ');
		var i = el('input');
		i.type = 'number'; i.step = step; i.min = '0'; i.value = settings[key];
		i.addEventListener('change', function () {
			var v = parseFloat(i.value);
			if (isFinite(v) && v >= 0) { settings[key] = v; try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* private mode */ } refresh(); }
		});
		wrap.appendChild(i);
		return wrap;
	}
	function outBox(sectionId, key, label, step) {
		var sec = $(sectionId);
		sec.appendChild(setting(key, label, step));
		var out = el('div');
		sec.appendChild(out);
		return out;
	}
	var tiresOut = outBox('sp-tires-now', 'tireChangeS', 'Tire change adds (s):', '1');
	var fuelOut = outBox('sp-fuel-save', 'saveCostS', 'Lap time per 0.1 L/lap saved (s):', '0.1');

	function renderTiresNow(inp, lapsToGo) {
		var node = tiresOut;
		node.textContent = '';
		var age = inp.s.lapsOnTires || 0;
		var toStop = inp.s.stopsLeft > 0 && inp.s.lapsToReserve !== null ? Math.max(Math.floor(inp.s.lapsToReserve), 0) : 0;
		var after = lapsToGo !== null ? lapsToGo - toStop : null;
		var t = M.tiresNow(inp.fit, age + toStop, after, settings.tireChangeS);
		if (!t || after < 1) { node.appendChild(el('p', 'empty', 'Needs laps on the tires and laps after the next stop.')); return; }
		node.appendChild(el('p', 'sp-lead ' + (t.worth ? 'sp-up' : 'sp-down'),
			(t.worth ? 'Worth it: ' + signed(t.netS) + ' s' : 'Not worth it: ' + signed(-t.netS) + ' s lost') +
			' (tires ' + (age + toStop) + ' laps old at the next stop, ' + after.toFixed(0) + ' laps after it: gain ' + fmtS(t.gainS) + ' vs ' + fmtS(t.costS) + ' in the pits).'));
		node.appendChild(el('p', 'hint', 'Uses wear ' + t.b.toFixed(3) + ' s per lap of tire age (' + (inp.fit.wear ? 'fitted ' + signed(inp.fit.wear.b, 3) + (inp.fit.wear.se !== null ? ' ± ' + (2 * inp.fit.wear.se).toFixed(3) : '') + ', never below 0' : t.source) + '). New tires pay at ' + t.breakEvenB.toFixed(3) + ' s/lap of wear or more.' + (inp.confound.ok ? '' : ' ' + inp.confound.note + '.')));
	}

	function renderFuelSave(inp, lapsToGo) {
		var node = fuelOut;
		node.textContent = '';
		var rate = S.ratesFor({ flag: 'G', driver_person_id: inp.current }, inp.np).racing;
		var r = M.fuelSave({ lapsToGo: lapsToGo, fuelLeftL: inp.s.fuelLeft, reserveL: inp.np.reserve, capacityL: inp.np.capacity, rateL: rate,
			stopsLeft: inp.s.stopsLeft, stopS: (inp.np.stopCostMs || 0) / 1000, costPerTenthS: settings.saveCostS });
		if (r.why) { node.appendChild(el('p', 'empty', r.why)); return; }
		if (r.saveL <= 0) { node.appendChild(el('p', 'sp-lead', 'No saving needed: the fuel aboard and ' + (inp.s.stopsLeft - 1) + ' more fill' + (inp.s.stopsLeft - 1 === 1 ? '' : 's') + ' reach the flag at ' + rate.toFixed(2) + ' L/lap (' + lapsToGo.toFixed(0) + ' laps to go).')); return; }
		node.appendChild(el('p', 'sp-lead ' + (r.worth ? 'sp-up' : 'sp-down'),
			'Save ' + r.saveL.toFixed(2) + ' L/lap (' + r.pct.toFixed(0) + '%, ' + rate.toFixed(2) + ' → ' + r.newRateL.toFixed(2) + ') for ' + lapsToGo.toFixed(0) + ' laps to make ' + (inp.s.stopsLeft - 1) + ' stop' + (inp.s.stopsLeft - 1 === 1 ? '' : 's') + ' instead of ' + inp.s.stopsLeft +
			': costs ' + fmtS(r.costS, 0) + ' on track, saves ' + fmtS(r.gainS, 0) + ' in the pits → ' + (r.worth ? 'gain ' + fmtS(r.netS, 0) : 'lose ' + fmtS(-r.netS, 0)) + '.' + (r.pct > 15 ? ' A save that big is probably not drivable.' : '')));
		node.appendChild(el('p', 'hint', 'From the fuel forecast: fuel left ' + inp.s.fuelLeft.toFixed(1) + ' L, ' + inp.np.reserve + ' L reserve, ' + (inp.np.capacity - inp.np.reserve).toFixed(0) + ' L per fill, stop cost (pit loss) ' + fmtS((inp.np.stopCostMs || 0) / 1000, 0) + '. The lap-time cost per 0.1 L/lap is the setting above, not measured.'));
	}

	// ── Refresh ─────────────────────────────────────────────────────────────
	// The sheet (rw:sheet, opening the panel, a setting) recomputes everything;
	// timing (rw:field, every half second while live) only the driver choice,
	// at most every 2 s. Nothing runs while the panel is closed.

	var inp = null;

	function lapsToGoFor(field) {
		var leftMs = field.why ? inp.s.timeLeftMs : field.toFlagS * 1000;
		return leftMs > 0 && inp.s.avgGreenMs ? leftMs / inp.s.avgGreenMs : null;
	}
	function readField() {
		try { return fieldInputs(inp.s.stopsLeft || 0, (inp.s.timeLeftMs || 0) / 1000); } catch (e) { return { why: 'no live timing (' + e.message + ')' }; }
	}
	function section(id, fn) {
		try { fn(); } catch (e) { empty($(id), 'Couldn’t work this out (' + e.message + ').'); }
	}
	function drawLive(field) {
		section('sp-drivers', function () { renderDrivers(inp, field); });
		$('sp-status').textContent = field.why ? field.why : 'Live: ' + (field.className ? field.className + ', ' : '') + 'P' + field.position + ' in class now';
		// The Rivals section is the rivals module's (strategy-rivals.js).
		var mount = $('strategy-rivals');
		if (mount && window.RWRivals && typeof window.RWRivals.render === 'function') {
			var ctx = {};
			if (!field.why) {
				ctx = { session: field.session, ourCarNo: field.car, nowMs: Date.now(), raceEndMs: Date.now() + (field.toFlagS - ((Date.now() - field.session.startedAt) / 1000 - field.us.totalMs / 1000)) * 1000 };
			}
			try { window.RWRivals.render(mount, ctx); } catch (e) { empty(mount, 'Rivals couldn’t be drawn (' + e.message + ').'); }
		}
	}
	function draw() {
		if (!box.open) { return; }
		try { inp = sheetInputs(); } catch (e) { inp = { why: 'couldn’t read the run sheet (' + e.message + ')' }; }
		if (inp.why) {
			[$('sp-drivers'), $('sp-chart'), tiresOut, fuelOut].forEach(function (n) { empty(n, inp.why); });
			chartKey = null;
			inp = null;
			return;
		}
		var field = readField();
		var lapsToGo = lapsToGoFor(field);
		drawLive(field);
		section('sp-chart', function () { renderChart(inp); });
		try { renderTiresNow(inp, lapsToGo); } catch (e) { empty(tiresOut, 'Couldn’t work this out (' + e.message + ').'); }
		try { renderFuelSave(inp, lapsToGo); } catch (e) { empty(fuelOut, 'Couldn’t work this out (' + e.message + ').'); }
	}

	var pending = false;
	function refresh() {
		if (pending) { return; }
		pending = true;
		setTimeout(function () { pending = false; draw(); }, 300);
	}
	var lastLive = 0;
	var liveQueued = false;
	function refreshField() {
		if (!box.open || !inp || liveQueued) { return; }
		var wait = Math.max(2000 - (Date.now() - lastLive), 0);
		liveQueued = true;
		setTimeout(function () {
			liveQueued = false;
			if (!box.open || !inp) { return; }
			lastLive = Date.now();
			drawLive(readField());
		}, wait);
	}

	document.addEventListener('rw:sheet', refresh);
	document.addEventListener('rw:field', refreshField);
	box.addEventListener('toggle', refresh);
	setInterval(refreshField, 10000);
	refresh();
})();
