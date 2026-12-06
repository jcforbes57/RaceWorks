/*
 * The Strategy panel on the run sheet (collapsed until opened; nothing is computed while closed): who should drive the rest of the
 * race, tire wear, tires-or-not at a stop, fuel save to skip a stop, and a
 * mount for the rivals module (#strategy-rivals, filled by rivals code).
 *
 * Numbers come from public/js/strategy-model.js. Inputs:
 *   window.RWSheet  the plan, laps and drivers, set by strategy.js on every
 *                   render (event "rw:sheet")
 *   window.RWField  the live Race Monitor session from field-timing.js
 *                   (event "rw:timing"); absent when live timing is off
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
		var current = stretches.length ? stretches[stretches.length - 1].driverId : null;
		var driven = {};
		S.stats(plan, laps).drivers.forEach(function (d) { if (d.driverId) { driven[d.driverId] = d.driveMs / 1000; } });
		var drivers = (sh.drivers || []).map(function (d, i) {
			return { id: d.id, name: d.name, drivenS: driven[d.id] || 0, colour: COLOURS[i % COLOURS.length] };
		});
		var green = M.greenLaps(comp.rows, driverAt);
		var fit = M.fit(green, drivers);
		return { plan: plan, np: np, comp: comp, s: comp.summary, drivers: drivers, current: current, fit: fit, green: green };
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
		var F = window.RWField;
		var session = F && (typeof F.session === 'function' ? F.session() : F.session);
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
		return { us: us, rivals: rivals, toFlagS: flagRaceS - us.totalMs / 1000, source: source, clock: clock, position: session.order(us.classId).indexOf(us) + 1, className: session.classes[us.classId] || '' };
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
			maxDriveS: inp.np.maxDriveMs ? inp.np.maxDriveMs / 1000 : null,
			timeLeftS: live ? field.toFlagS : (s.timeLeftMs || 0) / 1000,
			car: { lapsDone: live ? field.us.laps : s.lap, fuelLaps: lastFuelLaps(inp), tireAge: s.lapsOnTires || 0 },
			pit: { toStop: s.stopsLeft > 0 && s.lapsToReserve !== null ? Math.max(Math.floor(s.lapsToReserve), 0) : null,
				stintLaps: stintLaps ? Math.floor(stintLaps) : null, stopS: (inp.np.stopCostMs || 0) / 1000, tiresAtStop: false },
			rivals: live ? field.rivals : []
		};
		var p = M.project(input);
		if (!p.rows.length) { empty(node, p.why); return; }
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
		['Driver to the flag', 'Class pos', 'vs now', 'Pace', 'Laps at flag', 'Car ahead', 'Car behind', 'Confidence'].forEach(function (h, i) { hr.appendChild(el('th', i ? 'num' : '', h)); });
		t.appendChild(el('thead')).appendChild(hr);
		var tb = el('tbody');
		p.rows.forEach(function (r) {
			var tr = el('tr', r === p.baseline ? 'sp-base' : '');
			tr.appendChild(el('td', '', r.label + (r === p.baseline ? ' (in the car)' : '')));
			if (r.position === null) {
				var td = el('td', 'muted', r.note || '');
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
			'Confidence: likely = margin over twice the pace uncertainty, lean = over once, toss-up = less.' + (f.note ? ' Note: ' + f.note + '.' : '')));
	}

	function lastFuelLaps(inp) {
		var n = 0;
		inp.comp.rows.forEach(function (r) { if (!r.isPace) { n += 1; } if (r.isPit) { n = 0; } });
		return n;
	}

	// ── Tire degradation chart ──────────────────────────────────────────────

	function renderChart(inp) {
		var node = $('sp-chart');
		node.textContent = '';
		var f = inp.fit;
		var pts = inp.green.filter(function (l) { return f.drivers[l.driverId] && f.drivers[l.driverId].source === 'fit'; });
		if (pts.length < 5) { empty(node, 'Needs 5 green laps per driver to draw pace against tire age.'); return; }
		var W = 640, H = 260, L = 56, R = 90, T = 12, B = 34;
		var ys = pts.map(function (l) { return l.lapS - f.a * l.fuelLaps; });
		var xMax = Math.max.apply(null, pts.map(function (l) { return l.tireAge; }));
		var yMin = Math.floor(Math.min.apply(null, ys) - 0.5), yMax = Math.ceil(Math.max.apply(null, ys) + 0.5);
		var x = function (v) { return L + (v / Math.max(xMax, 1)) * (W - L - R); };
		var y = function (v) { return T + (1 - (v - yMin) / (yMax - yMin)) * (H - T - B); };
		var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'sp-svg', role: 'img', 'aria-label': 'Lap time with the fuel effect removed, against laps on the tires, per driver' });
		var stepY = (yMax - yMin) > 8 ? 2 : 1;
		for (var v = yMin; v <= yMax; v += stepY) {
			svg.appendChild(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'sp-grid' }));
			var tl = svgEl('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'sp-tick' }); tl.textContent = lapText(v); svg.appendChild(tl);
		}
		var stepX = xMax > 40 ? 10 : 5;
		for (var a = 0; a <= xMax; a += stepX) {
			var tx = svgEl('text', { x: x(a), y: H - B + 16, 'text-anchor': 'middle', class: 'sp-tick' }); tx.textContent = a; svg.appendChild(tx);
		}
		svg.appendChild(svgEl('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'sp-axis' }));
		var xl = svgEl('text', { x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle', class: 'sp-tick' }); xl.textContent = 'Laps on the tires'; svg.appendChild(xl);
		var tip = el('div', 'sp-tip');
		tip.hidden = true;
		var legend = el('div', 'sp-legend');
		inp.drivers.forEach(function (d) {
			var dr = f.drivers[d.id];
			if (!dr || dr.source !== 'fit') { return; }
			var mine = pts.filter(function (l) { return l.driverId === d.id; });
			mine.forEach(function (l) {
				var c = svgEl('circle', { cx: x(l.tireAge), cy: y(l.lapS - f.a * l.fuelLaps), r: 2.5, fill: d.colour, class: 'sp-dot' });
				var hit = svgEl('circle', { cx: x(l.tireAge), cy: y(l.lapS - f.a * l.fuelLaps), r: 7, fill: 'transparent' });
				hit.addEventListener('mouseenter', function (e) {
					tip.textContent = d.name + ': ' + lapText(l.lapS) + ' on ' + l.tireAge + '-lap tires, ' + l.fuelLaps + ' laps since the fill → ' + lapText(l.lapS - f.a * l.fuelLaps) + ' fuel-corrected';
					tip.hidden = false;
					var r = node.getBoundingClientRect();
					tip.style.left = Math.min(e.clientX - r.left + 10, r.width - 260) + 'px';
					tip.style.top = (e.clientY - r.top - 34) + 'px';
					c.setAttribute('r', 4.5);
				});
				hit.addEventListener('mouseleave', function () { tip.hidden = true; c.setAttribute('r', 2.5); });
				svg.appendChild(c);
				svg.appendChild(hit);
			});
			var y0 = dr.offset, y1 = dr.offset + f.b * xMax;
			svg.appendChild(svgEl('line', { x1: x(0), x2: x(xMax), y1: y(y0), y2: y(y1), stroke: d.colour, class: 'sp-fit' }));
			var lab = svgEl('text', { x: x(xMax) + 6, y: y(y1) + 4, class: 'sp-label' });
			lab.textContent = d.name.split(' ')[0] + ' ' + lapText(dr.offset);
			svg.appendChild(lab);
			var li = el('span', 'sp-key');
			var sw = el('i');
			sw.style.background = d.colour;
			li.appendChild(sw);
			li.appendChild(document.createTextNode(d.name + ' (' + dr.laps + ' laps)'));
			legend.appendChild(li);
		});
		node.appendChild(legend);
		node.appendChild(svg);
		node.appendChild(tip);
		node.appendChild(el('p', 'hint', 'Each dot is a green lap with the fuel effect taken out (' + f.a.toFixed(4) + ' s per lap since the fill); lines are each driver’s fit, sloped by the tire term (' + signed(f.b, 4) + ' s per lap of tire age, ' + f.source.tire + '). A flat line means no measurable wear.'));
	}

	// ── Tires now? / Fuel save? ─────────────────────────────────────────────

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

	function renderTiresNow(inp, lapsToGo) {
		var node = $('sp-tires-now');
		node.textContent = '';
		var age = inp.s.lapsOnTires || 0;
		var toStop = inp.s.stopsLeft > 0 && inp.s.lapsToReserve !== null ? Math.max(Math.floor(inp.s.lapsToReserve), 0) : 0;
		var after = lapsToGo !== null ? lapsToGo - toStop : null;
		var t = M.tiresNow(inp.fit, age + toStop, after, settings.tireChangeS);
		node.appendChild(setting('tireChangeS', 'Tire change adds (s):', '1'));
		if (!t) { node.appendChild(el('p', 'empty', 'Needs laps on the tires and laps after the next stop.')); return; }
		node.appendChild(el('p', 'sp-lead ' + (t.worth ? 'sp-up' : 'sp-down'),
			(t.worth ? 'Worth it: ' + signed(t.netS) + ' s' : 'Not worth it: ' + signed(-t.netS) + ' s lost') +
			' (tires ' + (age + toStop) + ' laps old at the next stop, ' + after.toFixed(0) + ' laps after it: gain ' + fmtS(t.gainS) + ' vs ' + fmtS(t.costS) + ' in the pits).'));
		node.appendChild(el('p', 'hint', 'Wear term ' + signed(t.b, 4) + ' s per lap of tire age (' + t.source + '). New tires pay at ' + t.breakEvenB.toFixed(4) + ' s/lap of wear or more.'));
	}

	function renderFuelSave(inp, lapsToGo) {
		var node = $('sp-fuel-save');
		node.textContent = '';
		node.appendChild(setting('saveCostS', 'Lap time per 0.1 L/lap saved (s):', '0.1'));
		var rate = S.ratesFor({ flag: 'G', driver_person_id: inp.current }, inp.np).racing;
		var r = M.fuelSave({ lapsToGo: lapsToGo, fuelLeftL: inp.s.fuelLeft, reserveL: inp.np.reserve, capacityL: inp.np.capacity, rateL: rate,
			stopsLeft: inp.s.stopsLeft, stopS: (inp.np.stopCostMs || 0) / 1000, costPerTenthS: settings.saveCostS });
		if (r.why) { node.appendChild(el('p', 'empty', r.why)); return; }
		if (r.saveL <= 0) { node.appendChild(el('p', 'sp-lead', 'No saving needed: the fuel aboard and ' + (inp.s.stopsLeft - 1) + ' more fill' + (inp.s.stopsLeft - 1 === 1 ? '' : 's') + ' reach the flag at ' + rate.toFixed(2) + ' L/lap (' + lapsToGo.toFixed(0) + ' laps to go).')); return; }
		node.appendChild(el('p', 'sp-lead ' + (r.worth ? 'sp-up' : 'sp-down'),
			'Save ' + r.saveL.toFixed(2) + ' L/lap (' + r.pct.toFixed(0) + '%, ' + rate.toFixed(2) + ' → ' + r.newRateL.toFixed(2) + ') for ' + lapsToGo.toFixed(0) + ' laps to make ' + (inp.s.stopsLeft - 1) + ' stop' + (inp.s.stopsLeft - 1 === 1 ? '' : 's') + ' instead of ' + inp.s.stopsLeft +
			': costs ' + fmtS(r.costS, 0) + ' on track, saves ' + fmtS(r.gainS, 0) + ' in the pits → ' + (r.worth ? 'gain ' + fmtS(r.netS, 0) : 'lose ' + fmtS(-r.netS, 0)) + '.' + (r.pct > 15 ? ' A save that big is probably not drivable.' : '')));
		node.appendChild(el('p', 'hint', 'From the fuel forecast: fuel left ' + inp.s.fuelLeft.toFixed(1) + ' L, ' + inp.np.reserve + ' L reserve, ' + (inp.np.capacity - inp.np.reserve).toFixed(0) + ' L per fill, stop cost (pit loss) ' + fmtS((inp.np.stopCostMs || 0) / 1000, 0) + '.'));
	}

	// ── Refresh ─────────────────────────────────────────────────────────────

	var pending = false;
	function refresh() {
		if (pending) { return; }
		pending = true;
		setTimeout(function () { pending = false; draw(); }, 300);
	}
	function draw() {
		if (!box.open) { return; }
		var inp;
		try { inp = sheetInputs(); } catch (e) { inp = { why: 'couldn’t read the run sheet (' + e.message + ')' }; }
		if (inp.why) { ['sp-drivers', 'sp-chart', 'sp-tires-now', 'sp-fuel-save'].forEach(function (id) { empty($(id), inp.why); }); return; }
		var field;
		try { field = fieldInputs(inp.s.stopsLeft || 0, (inp.s.timeLeftMs || 0) / 1000); } catch (e) { field = { why: 'no live timing (' + e.message + ')' }; }
		// Laps to go at the average green lap, on the official clock when it's live.
		var leftMs = field.why ? inp.s.timeLeftMs : field.toFlagS * 1000;
		var lapsToGo = leftMs > 0 && inp.s.avgGreenMs ? leftMs / inp.s.avgGreenMs : null;
		[['sp-drivers', function () { renderDrivers(inp, field); }], ['sp-chart', function () { renderChart(inp); }],
			['sp-tires-now', function () { renderTiresNow(inp, lapsToGo); }], ['sp-fuel-save', function () { renderFuelSave(inp, lapsToGo); }]].forEach(function (p) {
			try { p[1](); } catch (e) { empty($(p[0]), 'Couldn’t work this out (' + e.message + ').'); }
		});
		$('sp-status').textContent = field.why ? field.why : 'Live: ' + (field.className ? field.className + ', ' : '') + 'P' + field.position + ' in class now';
		// The Rivals section is the rivals module's (strategy-rivals.js): it finds the session and forecast itself.
		var mount = $('strategy-rivals');
		if (mount && window.RWRivals && typeof window.RWRivals.render === 'function') {
			var F = window.RWField;
			var ctx = {};
			if (!field.why) {
				var ses = typeof F.session === 'function' ? F.session() : F.session;
				ctx = { session: ses, ourCarNo: F.car, nowMs: Date.now(), raceEndMs: Date.now() + (field.toFlagS - ((Date.now() - ses.startedAt) / 1000 - field.us.totalMs / 1000)) * 1000 };
			}
			try { window.RWRivals.render(mount, ctx); } catch (e) { empty(mount, 'Rivals couldn’t be drawn (' + e.message + ').'); }
		}
	}

	document.addEventListener('rw:sheet', refresh);
	document.addEventListener('rw:timing', refresh);
	box.addEventListener('toggle', refresh);
	setInterval(refresh, 10000);
	refresh();
})();
