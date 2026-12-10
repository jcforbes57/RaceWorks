/*
 * The control screen's competitor windows (public/js/sheet-windows.js):
 * Battle, Gap evolution, Head-to-head, Stints, Pit cycle, Cars closing, Pit ghost, Field map, Crossing order and Driver report. The numbers are
 * field-race.js's; this file only draws them.
 *
 * Inputs, from the page and the sheet's hub (public/js/sheet-hub.js):
 *   the live field: window.RWField (field-timing.js) and its "rw:field" events
 *   "focus"  the focus car and comparison set (public/js/screen-focus.js)
 *   "sheet"  the run sheet's view: our finish lap and the sheet's pit loss
 *   "picks"  this person's extra drivers and cars for the Driver report and Stints (public/js/extra-picks.js)
 * A window redraws at most once a second while it is open.
 */
(function () {
	'use strict';
	var W = window.RWWindows;
	var bootEl = document.getElementById('strategy-boot');
	if (!W || !bootEl || !window.RWHub) { return; }
	var boot = JSON.parse(bootEl.textContent);
	var hub = window.RWHub.forSheet(boot.planId);
	var FR = window.RWFieldRace, RV = window.RWRivals, FO = window.RWScreenFocus;
	var K = window.RWKeepView;
	var WV = window.RWWindowVs;
	var XP = window.RWExtraPicks;
	// Pit cycle's From column: what set a rival's close (RWFieldRace.pitCycle closeBy).
	var CLOSE_BY = { tank: 'own tank', 'class': 'class range', caution: 'longest stint', stint: 'this stint' };
	var NS = 'http://www.w3.org/2000/svg';

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined && text !== null) { e.textContent = text; }
		return e;
	}
	function svg(tag, attrs) {
		var e = document.createElementNS(NS, tag);
		Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
		return e;
	}
	function lapText(s) {
		if (s === null || s === undefined || !isFinite(s)) { return ''; }
		var m = Math.floor(s / 60);
		var r = s - m * 60;
		return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
	}
	function signed(s, digits) {
		if (s === null || s === undefined || !isFinite(s)) { return ''; }
		return (s > 0 ? '+' : s < 0 ? '−' : '±') + Math.abs(s).toFixed(digits === undefined ? 1 : digits);
	}
	function note(body, text) { body.textContent = ''; body.appendChild(el('p', 'muted small', text)); }

	// ── What every window reads ─────────────────────────────────────────────

	/** The live session, our car and the focus, or { why } when there is nothing to draw from. */
	function context() {
		if (!FR || !window.RMonitor) { return { why: 'No live timing for this event (no Race Monitor race or Red Mist event set).' }; }
		var f = window.RWField && typeof window.RWField.read === 'function' ? window.RWField.read() : null;
		if (!f || !f.session || !f.session.cars || !Object.keys(f.session.cars).length) { return { why: 'Waiting for live timing.' }; }
		var ours = f.car ? String(f.car) : '';
		var focus = FO ? FO.clean(hub.get('focus')) : { car: '', set: 'near', list: [] };
		var car = FO ? FO.carOf(focus, ours) : ours;
		if (!car || !f.session.byNumber(car)) { return { why: car ? 'Car #' + car + ' isn’t in this session (yet).' : 'No car set for this sheet.' }; }
		var v = hub.get('sheet') || {};
		var plan = RV && v.summary ? RV.planFromForecast(v.summary, v.plan) : {};
		var session = f.session;
		var us = session.byNumber(car);
		// The sheet's finish lap is our car's: another focus car has no laps-to-flag from it.
		var lapsLeft = car === ours && plan.finishLap && us.laps !== null ? Math.max(plan.finishLap - us.laps, 0) : null;
		var nowRace = session.startedAt ? Date.now() - session.startedAt : null;
		var rivals = RV ? RV.analyse(session, car, Date.now(), undefined, plan) : [];
		return { session: session, ours: ours, car: car, focus: focus, plan: plan, lapsLeft: lapsLeft, nowRace: nowRace, rivals: rivals,
			set: FO ? FO.compare(session, focus, ours) : [],
			// A window's own comparison set: its vs choice, else the header's (window-vs.js).
			setFor: function (id) { return WV ? WV.resolve(hub, id, session, car) : this.set; } };
	}

	/** A window's explanation of its figures, opened from the window's "?" (public/js/rw-help.js): a lead line, then bullets. Lines are an array (lead first), a { lead, items } object, or one string. */
	function foot(body, id, text) {
		var all = Array.isArray(text) ? text : text && typeof text === 'object' ? [text.lead].concat(text.items || []) : [text];
		all = all.filter(function (x) { return typeof x === 'string' && x !== ''; });
		if (window.RWHelp) { body.appendChild(window.RWHelp.rich(id, all[0], all.slice(1))); return; }
		body.appendChild(el('p', 'muted small cw-foot', all.join(' ')));
	}

	// ── Pace chips ──────────────────────────────────────────────────────────


	/** A rival's pace as a chip (field-race.js paceCall decides, paceCallText words it); its reasons are the tooltip. */
	function paceChipEl(pc, extra) {
		var text = pc ? FR.paceCallText(pc) : '';
		if (!text) { return null; }
		var e = el('span', 'pace-chip pace-' + pc.level, text);
		e.title = pc.reasons.concat(extra || []).join('\n');
		return e;
	}

	// ── Battle ──────────────────────────────────────────────────────────────

	/** Our next stop window from the run sheet ({ earliest, latest } in laps), or null. */
	function ourWindow() {
		var sum = (hub.get('sheet') || {}).summary || {};
		var w = sum.windows && sum.windows.length ? sum.windows[0] : null;
		if (!w) { return null; }
		return { earliest: w.earliest, latest: sum.pitByLap !== null && sum.pitByLap !== undefined ? Math.min(w.latest, sum.pitByLap) : w.latest };
	}

	function drawBattle(body, c) {
		var b = FR.battle(c.session, c.car, c.setFor('battle'), { lapsLeft: c.lapsLeft, raceLaps: c.plan.finishLap || null, ourWindow: c.car === c.ours ? ourWindow() : null, rivals: c.rivals });
		body.textContent = '';
		if (b.rows.length < 2) { note(body, 'No cars to compare with: pick a comparison set in the top bar.'); return; }
		var wrap = el('div', 'table-scroll');
		var t = el('table', 'grid battle-table');
		var head = el('tr');
		[['Car', ''], ['Gap', 'num'], ['Pace', ''], ['Last', 'num'], ['Driver', ''], ['Stops', 'num'], ['Since', 'num'], ['Call', '']]
			.forEach(function (h) { head.appendChild(el('th', h[1], h[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		t.appendChild(thead);
		var tb = el('tbody');
		b.rows.forEach(function (r) {
			var tr = el('tr', r.us ? 'ft-us-row' : '');
			var name = el('td', 'mono', '#' + r.car + (r.cls && !r.us ? ' ' + r.cls : ''));
			name.title = r.name || '';
			tr.appendChild(name);
			tr.appendChild(el('td', 'num mono', r.us ? '' : window.RMonitor.fmtGap(r.gapS, r.gapLaps)));
			var paceCell = el('td', 'pace-cell');
			if (!r.us && r.pace) {
				var chipEl = paceChipEl(r.pace);
				if (chipEl) { paceCell.appendChild(chipEl); }
			}
			tr.appendChild(paceCell);
			tr.appendChild(el('td', 'num mono', lapText(r.lastS)));
			tr.appendChild(el('td', '', r.driver || ''));
			tr.appendChild(el('td', 'num', r.stops === null ? '' : String(r.stops)));
			tr.appendChild(el('td', 'num', r.sinceStop === null ? '' : (r.sinceKnown ? '' : '≥') + r.sinceStop));
			var call = el('td', 'battle-call');
			if (r.callout) {
				call.appendChild(el('span', 'call-chip call-' + r.callout.level, r.callout.label));
				if (r.pace && r.pace.catchLap !== null && (r.callout.kind === 'push' || r.callout.kind === 'defend')) {
					call.appendChild(el('span', 'muted small', (r.gapS < 0 ? ' on their tail by lap ' : ' on our tail by lap ') + r.pace.catchLap));
				}
				call.title = (r.pace && r.pace.call === r.callout.kind ? r.pace.reasons : [r.callout.why]).join('\n');
			}
			tr.appendChild(call);
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		wrap.appendChild(t);
		body.appendChild(wrap);
		foot(body, 'battle-help', b.footnote.concat(c.lapsLeft === null ? 'No finish lap for this car: the window is 10 laps.' : 'Laps to the flag: ' + c.lapsLeft + ', from the sheet.'));
	}

	// ── Gap evolution ───────────────────────────────────────────────────────

	// The car each one-rival window follows (Gap evolution, Head-to-head), by window.
	var rivalOf = {};

	/**
	 * The "#us vs [car]" bar for a window that follows one car of the set:
	 * the car picked there, else the one directly ahead in the set, else the
	 * first. Returns the car, or null (with a note) when the set is empty.
	 */
	/** An option for a car in our class: "#11 · P12 · +3.4 s", the gap from ours (+ behind us). */
	function classLabel(x) { return '#' + x.car + ' · P' + x.pos + (x.gapMs === null ? '' : ' · ' + signed(x.gapMs / 1000) + ' s'); }

	/**
	 * The bar's car picker. wide: any car in our class, nearest first, each with its place and gap; otherwise the
	 * comparison set. The picker is made once and its options are changed in place; while it has the focus the order
	 * is kept, so a position change cannot move the car under an open list.
	 */
	function rivalBar(body, c, id, wide) {
		var choices = id === 'gap-evolution' ? c.setFor(id) : c.set;
		var labels = {};
		if (wide) {
			var cc = FR.classChoices(c.session, c.car);
			choices = cc.map(function (x) { return x.car; });
			cc.forEach(function (x) { labels[x.car] = classLabel(x); });
		}
		if (!choices.length) { note(body, wide ? 'No other car in our class yet.' : 'No car to follow: pick a comparison set in the top bar.'); return null; }
		if (choices.indexOf(rivalOf[id]) < 0) {
			var us = c.session.byNumber(c.car);
			var ahead = choices.filter(function (n) { var x = c.session.byNumber(n); return x && x.classId === us.classId && (x.position || 999) < (us.position || 999); });
			rivalOf[id] = ahead.length ? ahead[ahead.length - 1] : choices[0];
		}
		body.textContent = '';
		var bar = K.slot(c.top, 'rival', function () {
			var b = el('div', 'cw-bar');
			var sel = el('select');
			sel.setAttribute('aria-label', 'The car to follow');
			sel.addEventListener('change', function () { rivalOf[id] = sel.value; redraw(id); });
			b.appendChild(el('span', 'muted'));
			b.appendChild(sel);
			return b;
		});
		bar.firstChild.textContent = '#' + c.car + ' vs ';
		var sel = bar.lastChild;
		if (wide && sel.ownerDocument.activeElement === sel) {
			choices = K.frozenOrder(Array.prototype.map.call(sel.options, function (o) { return o.value; }), choices);
		}
		K.options(sel, choices.map(function (n) { return { value: n, label: labels[n] || '#' + n }; }), rivalOf[id]);
		return rivalOf[id];
	}

	function drawGap(body, c) {
		var gapRival = rivalBar(body, c, 'gap-evolution');
		if (!gapRival) { return; }
		var g = FR.gapSeries(c.session, c.car, gapRival);
		if (g.points.length < 2) { body.appendChild(el('p', 'muted small', 'Not enough laps in common yet.')); return; }
		var last = g.points[g.points.length - 1];
		var proj = g.projection;
		var ahead10 = proj ? FR.projectGap(g, last.lap + 10) : null;
		var sum = el('p', 'cw-summary');
		sum.appendChild(el('strong', 'mono', signed(last.gapMs / 1000)));
		sum.appendChild(document.createTextNode(' s ' + (last.gapMs < 0 ? 'behind #' + gapRival : 'ahead of #' + gapRival) + ' after lap ' + last.lap));
		if (g.trendMsPerLap !== null) { sum.appendChild(document.createTextNode(' · trend ' + signed(g.trendMsPerLap / 1000, 2) + ' s/lap')); }
		if (ahead10 !== null) { sum.appendChild(document.createTextNode(' · projected ' + signed(ahead10 / 1000) + ' s at lap ' + (last.lap + 10))); }
		if (proj && proj.zeroLap) { sum.appendChild(document.createTextNode(' · the gap closes by lap ' + proj.zeroLap)); }
		body.appendChild(sum);
		body.appendChild(chart(g, last.lap + 10));
		foot(body, 'gap-evolution-help', ['Gap to #' + gapRival + ' over the last 30 laps and the next 10.', 'Gap: #' + gapRival + '’s race time minus ours at each lap count. + means they are behind.', 'Bars: our gain that lap.',
			'Filled dots: laps green for both.', 'Dashed line: the projection, fitted to the last 10 filled dots.', window.RWStrategy.GREEN_LAPS_RULE]);
	}

	function chart(g, toLap) {
		var W0 = 640, H0 = 220, padL = 44, padR = 8, padT = 10, padB = 22, gainH = 46;
		// The last 30 laps and the next 10: a stop or a red flag long ago would flatten the rest.
		var pts = g.points.slice(-30);
		var x0 = pts[0].lap, x1 = Math.max(toLap, pts[pts.length - 1].lap);
		var ys = pts.map(function (p) { return p.gapMs / 1000; });
		var pe = g.projection ? FR.projectGap(g, toLap) / 1000 : null;
		if (pe !== null) { ys.push(pe); }
		var ymin = Math.min.apply(null, ys.concat([0])), ymax = Math.max.apply(null, ys.concat([0]));
		if (ymax - ymin < 1) { ymax += 0.5; ymin -= 0.5; }
		var plotH = H0 - padT - padB - gainH;
		var X = function (lap) { return padL + (lap - x0) / Math.max(x1 - x0, 1) * (W0 - padL - padR); };
		var Y = function (s) { return padT + (ymax - s) / (ymax - ymin) * plotH; };
		var root = svg('svg', { viewBox: '0 0 ' + W0 + ' ' + H0, class: 'gap-chart', role: 'img', 'aria-label': 'Gap by lap' });
		root.appendChild(svg('line', { x1: padL, x2: W0 - padR, y1: Y(0), y2: Y(0), class: 'gc-zero' }));
		[ymin, 0, ymax].forEach(function (v) {
			if (v !== 0 && Math.abs(Y(v) - Y(0)) < 14) { return; }
			var t = svg('text', { x: padL - 4, y: Y(v) + 4, class: 'gc-axis', 'text-anchor': 'end' });
			t.textContent = signed(v, 0);
			root.appendChild(t);
		});
		var d = pts.map(function (p, i) { return (i ? 'L' : 'M') + X(p.lap).toFixed(1) + ' ' + Y(p.gapMs / 1000).toFixed(1); }).join(' ');
		root.appendChild(svg('path', { d: d, class: 'gc-line' }));
		pts.forEach(function (p) {
			root.appendChild(svg('circle', { cx: X(p.lap).toFixed(1), cy: Y(p.gapMs / 1000).toFixed(1), r: 2.2, class: p.green ? 'gc-dot' : 'gc-dot gc-off' }));
		});
		if (g.projection) {
			var la = pts[pts.length - 1].lap;
			root.appendChild(svg('line', { x1: X(la), y1: Y(FR.projectGap(g, la) / 1000), x2: X(toLap), y2: Y(pe), class: 'gc-proj' }));
		}
		// Gain per lap as bars under the chart.
		var gains = pts.filter(function (p) { return p.gainMs !== null; });
		var gmax = Math.max.apply(null, gains.map(function (p) { return Math.min(Math.abs(p.gainMs) / 1000, 10); }).concat([1]));
		var gy = H0 - padB - gainH / 2;
		root.appendChild(svg('line', { x1: padL, x2: W0 - padR, y1: gy, y2: gy, class: 'gc-zero' }));
		var bw = Math.max((W0 - padL - padR) / Math.max(x1 - x0, 1) - 1, 1);
		gains.forEach(function (p) {
			var v = Math.max(Math.min(p.gainMs / 1000, 10), -10);
			var h = Math.abs(v) / gmax * (gainH / 2 - 2);
			root.appendChild(svg('rect', { x: (X(p.lap) - bw / 2).toFixed(1), y: (v >= 0 ? gy - h : gy).toFixed(1), width: bw.toFixed(1), height: Math.max(h, 0.5).toFixed(1),
				class: 'gc-bar ' + (v >= 0 ? 'gc-gain' : 'gc-loss') + (p.green ? '' : ' gc-off') }));
		});
		[x0, Math.round((x0 + x1) / 2), x1].forEach(function (lap, i) {
			var t = svg('text', { x: X(lap), y: H0 - 6, class: 'gc-axis', 'text-anchor': ['start', 'middle', 'end'][i] });
			t.textContent = 'lap ' + lap;
			root.appendChild(t);
		});
		return root;
	}

	// ── Head-to-head ────────────────────────────────────────────────────────

	function lapCell(x) {
		var td = el('td', 'num mono' + (x.green ? '' : ' h2h-off'), lapText(x.lapMs / 1000));
		var why = x.pit ? 'pit lap' : x.green ? '' : 'not a green racing lap (' + (x.flag || '') + ')';
		if (why) { td.title = why; }
		if (x.pit) { td.appendChild(el('span', 'h2h-pit', ' P')); }
		return td;
	}
	function whoCell(x) { return el('td', 'muted small', 'S' + x.stint + (x.driver ? ' · ' + x.driver : '')); }

	function drawHeadToHead(body, c) {
		var rival = rivalBar(body, c, 'head-to-head', true);
		if (!rival) { return; }
		var h = FR.headToHead(c.session, c.car, rival);
		if (!h.rows.length) { body.appendChild(el('p', 'muted small', 'No laps in common yet.')); return; }
		var last = h.rows[h.rows.length - 1];
		var sum = el('p', 'cw-summary');
		if (last.gapMs !== null) {
			sum.appendChild(el('strong', 'mono', signed(last.gapMs / 1000)));
			sum.appendChild(document.createTextNode(' s ' + (last.gapMs < 0 ? 'behind #' + rival : 'ahead of #' + rival) + ' after lap ' + last.lap));
		}
		if (h.meanGreenDeltaMs !== null) {
			sum.appendChild(document.createTextNode(' · ' + signed(h.meanGreenDeltaMs / 1000, 2) + ' s/lap on ' + h.greenLaps + ' laps green for both (' + (h.meanGreenDeltaMs >= 0 ? 'we are quicker' : 'they are quicker') + ')'));
		}
		body.appendChild(sum);
		var wrap = el('div', 'table-scroll');
		var t = el('table', 'grid h2h-table');
		var head = el('tr');
		[['Lap', 'num'], ['#' + c.car, 'num'], ['', ''], ['#' + rival, 'num'], ['', ''], ['Δ lap', 'num'], ['Gap', 'num']].forEach(function (x) { head.appendChild(el('th', x[1], x[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		t.appendChild(thead);
		var tb = el('tbody');
		// Newest first; a line where either car starts a new stint.
		h.rows.slice().reverse().forEach(function (r, i, all) {
			var older = all[i + 1];
			var tr = el('tr', older && (older.us.stint !== r.us.stint || older.them.stint !== r.them.stint) ? 'h2h-stint' : '');
			tr.appendChild(el('td', 'num', String(r.lap)));
			tr.appendChild(lapCell(r.us));
			tr.appendChild(whoCell(r.us));
			tr.appendChild(lapCell(r.them));
			tr.appendChild(whoCell(r.them));
			var both = r.us.green && r.them.green;
			tr.appendChild(el('td', 'num mono' + (!both ? ' h2h-off' : r.deltaMs > 50 ? ' good' : r.deltaMs < -50 ? ' bad' : ''), signed(r.deltaMs / 1000, 2)));
			tr.appendChild(el('td', 'num mono', r.gapMs === null ? '' : signed(r.gapMs / 1000)));
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		wrap.appendChild(t);
		body.appendChild(wrap);
		foot(body, 'head-to-head-help', ['Each lap, us against one rival.', 'Pick any car in our class, nearest first.', 'Δ lap: their lap time minus ours. + means we were quicker that lap.', 'Gap: their race time minus ours after that lap. + means they are behind.',
			'S: the stint, then the driver. A stint ends on the lap its stop is in.', 'Grey: not a green racing lap for that car.', 'P: a pit lap.', window.RWStrategy.GREEN_LAPS_RULE].concat(FR.sourceItems(h.source)));
	}

	// ── Stints ──────────────────────────────────────────────────────────────

	function drawStints(body, c) {
		var extra = picks().cars;
		var set = c.setFor('stints');
		var shown = [String(c.car)].concat(set.map(String));
		var byClass = {};
		var classOrder = [];
		c.session.order().forEach(function (k) {
			var n = String(k.number);
			if (shown.indexOf(n) >= 0) { return; }
			var cls = c.session.classes[k.classId] || '';
			if (!byClass[cls]) { byClass[cls] = []; classOrder.push(cls); }
			byClass[cls].push({ value: n, label: '#' + n + (cls ? ' ' + cls : '') });
		});
		pickBar(c.top, 'cars', { label: 'Add car', empty: 'No other cars in the timing.',
			groups: classOrder.map(function (cls) { return { label: cls || 'No class', items: byClass[cls] }; }),
			picked: extra.map(function (n) { return { value: n, label: '#' + n }; }) });
		var t = FR.stintTable(c.session, c.car, set.concat(extra.filter(function (n) { return shown.indexOf(n) < 0; })));
		var missing = extra.filter(function (n) { return !t.some(function (row) { return row.car === n; }); });
		body.textContent = '';
		if (!t.length) { note(body, 'No stints yet.'); return; }
		var wrap = el('div', 'table-scroll');
		var table = el('table', 'grid stints-table');
		var head = el('tr');
		[['Car', ''], ['Stint', 'num'], ['Laps', 'num'], ['', ''], ['Driver', ''], ['Green pace', 'num'], ['Fall-off', 'num']].forEach(function (x) { head.appendChild(el('th', x[1], x[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		table.appendChild(thead);
		var tb = el('tbody');
		var source = 'inferred';
		t.forEach(function (row) {
			if (row.source === 'redmist') { source = 'redmist'; }
			row.stints.forEach(function (st, i) {
				var tr = el('tr', (row.us ? 'ft-us-row' : '') + (i === 0 ? ' st-first' : ''));
				tr.appendChild(el('td', 'mono', i === 0 ? '#' + row.car + (row.cls && !row.us ? ' ' + row.cls : '') : ''));
				tr.appendChild(el('td', 'num', 'S' + st.n + (st.complete ? '' : ' •')));
				tr.appendChild(el('td', 'num', String(st.laps)));
				tr.appendChild(el('td', 'muted small', 'L' + st.from + '–' + st.to));
				tr.appendChild(el('td', '', st.driver || ''));
				var pace = el('td', 'num mono', st.greenMs === null ? '' : lapText(st.greenMs / 1000));
				pace.title = st.greenLaps + ' green racing laps';
				tr.appendChild(pace);
				var f = st.falloffMsPerLap;
				tr.appendChild(el('td', 'num mono' + (f === null ? '' : f > 100 ? ' bad' : f < -100 ? ' good' : ''), f === null ? '' : signed(f / 1000, 2)));
				tb.appendChild(tr);
			});
		});
		missing.forEach(function (n) { tb.appendChild(noDataRow('#' + n, 7)); });
		table.appendChild(tb);
		wrap.appendChild(table);
		body.appendChild(wrap);
		foot(body, 'stints-help', ['Our car, then the comparison set, one row per stint.', 'A stint ends on the lap its stop is in. • means still running.', 'Driver: who drove most of it.', 'Green pace: the median green racing lap.',
			'Fall-off: seconds slower per lap, the median slope. + means slowing.', 'Fall-off is blank under 5 green laps.', 'Add car: any other car in the timing. “no data” means it is not in the timing now.', window.RWStrategy.GREEN_LAPS_RULE].concat(FR.sourceItems(source)));
	}

	// ── Extra picks: the Driver report's drivers from other cars, Stints' cars ──

	/** This person's extra picks for this event: { drivers: ["car|name"], cars: ["number"] } (screen.js saves them). */
	function picks() {
		var p = hub.get('picks');
		return { drivers: p && Array.isArray(p.drivers) ? p.drivers : [], cars: p && Array.isArray(p.cars) ? p.cars : [] };
	}
	function setPicks(kind, list) {
		var p = picks();
		p[kind] = list;
		hub.publish('picks', p);
	}
	/** A window's Add picker for one kind of pick (extra-picks.js), adding and removing through the hub. */
	function pickBar(top, kind, o) {
		if (!XP) { return; }
		XP.bar(K, top, kind + '-picks', Object.assign(o, {
			onAdd: function (v) { var l = picks()[kind]; if (l.indexOf(v) < 0 && l.length < XP.MAX_PICKS) { setPicks(kind, l.concat([v])); } },
			onRemove: function (v) { setPicks(kind, picks()[kind].filter(function (x) { return x !== v; })); }
		}));
	}
	function pickedDriverLabel(v) {
		var cut = v.indexOf('|');
		return v.slice(cut + 1) + ' (#' + v.slice(0, cut) + ')';
	}
	/** A picked car or driver the timing has nothing for now (gone from the session, or before its laps). */
	function noDataRow(label, cols) {
		var tr = el('tr', 'xp-nodata');
		tr.appendChild(el('td', '', label));
		var td = el('td', 'muted small', 'no data');
		td.colSpan = cols - 1;
		tr.appendChild(td);
		return tr;
	}

	// ── Driver report ───────────────────────────────────────────────────────

	function paceText(ms) {
		if (ms === null || ms === undefined || !isFinite(ms)) { return ''; }
		var s = ms / 1000;
		var m = Math.floor(s / 60);
		var r = s - m * 60;
		return m + ':' + (r < 10 ? '0' : '') + r.toFixed(2);
	}
	function driveText(ms) {
		if (!ms) { return ''; }
		var min = Math.round(ms / 60000);
		return Math.floor(min / 60) + ':' + ('0' + (min % 60)).slice(-2);
	}
	var DRIVER_NAMES = {};
	(boot.drivers || []).forEach(function (d) { DRIVER_NAMES[d.id] = d.name; });

	/** Our car's drivers from the sheet's own laps; the class row from live timing when there is any. c may be { why } (no field). */
	function drawDriverReport(body, c) {
		var v = hub.get('sheet') || {};
		var L = FR.sheetLaps(v.rows || []);
		var field = c.why ? null : c.session;
		var r = FR.driverReport(L, field, c.why ? '' : c.ours);
		var extra = picks().drivers;
		pickBar(c.top, 'drivers', { label: 'Add driver', empty: 'No other car’s drivers in the timing.',
			groups: FR.driverChoices(field, c.ours).map(function (k) {
				return { label: '#' + k.car + (k.cls ? ' ' + k.cls : ''), items: k.drivers.map(function (d) { return { value: k.car + '|' + d, label: d }; }) };
			}),
			picked: extra.map(function (v) { return { value: v, label: pickedDriverLabel(v) }; }) });
		body.textContent = '';
		if (!r.drivers.length && !extra.length) { note(body, 'No laps with a driver on the sheet yet.'); return; }
		var wrap = el('div', 'table-scroll');
		var table = el('table', 'grid driver-report');
		var cols = [['Driver', ''], ['Stints', 'num'], ['Laps', 'num'], ['Drive', 'num'], ['Green', 'num'], ['Best 5', 'num'], ['IQR', 'num'], ['Fall-off', 'num'], ['Pit in', 'num'], ['Pit out', 'num']];
		var head = el('tr');
		cols.forEach(function (x) { head.appendChild(el('th', x[1], x[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		table.appendChild(thead);
		var tb = el('tbody');
		var ref = r.classRef;
		function row(label, f, cls, title) {
			var tr = el('tr', cls);
			var name = el('td', '', label);
			if (title) { name.title = title; }
			tr.appendChild(name);
			tr.appendChild(el('td', 'num', f.stints === null ? '' : String(Math.round(f.stints))));
			tr.appendChild(el('td', 'num', f.laps === null ? '' : String(Math.round(f.laps))));
			tr.appendChild(el('td', 'num mono', driveText(f.driveMs)));
			[['greenMs', 'green racing laps', 'greenLaps'], ['best5Ms', '', null]].forEach(function (k) {
				var td = el('td', 'num mono', paceText(f[k[0]]));
				var bits = [];
				if (k[2] && f[k[2]] !== null) { bits.push(Math.round(f[k[2]]) + ' ' + k[1]); }
				if (ref && f !== ref && f[k[0]] !== null && ref[k[0]] !== null) { bits.push(signed((f[k[0]] - ref[k[0]]) / 1000, 2) + ' s to the class reference'); }
				td.title = bits.join('; ');
				tr.appendChild(td);
			});
			tr.appendChild(el('td', 'num mono', f.iqrMs === null ? '' : (f.iqrMs / 1000).toFixed(2)));
			var fo = f.falloffMsPerLap;
			tr.appendChild(el('td', 'num mono' + (fo === null ? '' : fo > 100 ? ' bad' : fo < -100 ? ' good' : ''), fo === null ? '' : signed(fo / 1000, 2)));
			[['inLossMs', 'inLaps', 'inLapMs', 'in-lap'], ['outLossMs', 'outLaps', 'outLapMs', 'out-lap']].forEach(function (k) {
				var none = f[k[0]] === null;
				var td = el('td', 'num mono', none ? '—' : signed(f[k[0]] / 1000, 1));
				var n = Math.round(f[k[1]]);
				td.title = none ? 'No green-flag stops' : n + (n === 1 ? ' green-flag stop' : ' green-flag stops') + '; median ' + k[3] + ' ' + paceText(f[k[2]]);
				tr.appendChild(td);
			});
			tb.appendChild(tr);
		}
		r.drivers.forEach(function (d) { row(DRIVER_NAMES[d.driver] || 'Unknown driver', d, ''); });
		row('Car', r.car, 'dr-car');
		if (ref) { row(ref.cls + ' top ' + ref.cars.length, ref, 'dr-class muted', 'Median of #' + ref.cars.join(', #')); }
		extra.forEach(function (v, i) {
			var cut = v.indexOf('|');
			var f = FR.otherDriver(field, v.slice(0, cut), v.slice(cut + 1));
			if (f) { row(pickedDriverLabel(v), f, 'dr-pick' + (i === 0 ? ' dr-pick-first' : '')); } else { tb.appendChild(noDataRow(pickedDriverLabel(v), cols.length)); }
		});
		table.appendChild(tb);
		wrap.appendChild(table);
		body.appendChild(wrap);
		foot(body, 'driver-report-help', ['Our car’s drivers from this run sheet, one row each, with the class reference below.'].concat(r.footnote, ['Add driver: another car’s driver, from live timing. “no data”: not in the timing now.'], ref ? [] : ['No class row: ' + (c.why || 'no class timing.')]));
	}

	// ── Pit cycle ───────────────────────────────────────────────────────────

	function drawPitCycle(body, c) {
		var rows = FR.pitCycle(c.session, c.car, c.setFor('pit-cycle'), c.car === c.ours ? ourWindow() : null);
		body.textContent = '';
		if (!rows.length) { note(body, 'No cars to show.'); return; }
		var us = rows[0].us ? rows[0] : null;
		var wrap = el('div', 'table-scroll');
		var t = el('table', 'grid cycle-table');
		var head = el('tr');
		[['Car', ''], ['Since stop', 'num'], ['Window', ''], ['From now', ''], ['From', '']].forEach(function (x) { head.appendChild(el('th', x[1], x[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		t.appendChild(thead);
		var tb = el('tbody');
		rows.forEach(function (r) {
			var tr = el('tr', r.us ? 'ft-us-row' : '');
			tr.appendChild(el('td', 'mono', '#' + r.car + (r.cls && !r.us ? ' ' + r.cls : '')));
			tr.appendChild(el('td', 'num', r.sinceStop === null ? '' : (r.sinceKnown ? '' : '≥') + r.sinceStop));
			tr.appendChild(el('td', 'mono', r.close === null ? '' : 'L' + r.open + (r.close !== r.open ? '–' + r.close : '')));
			tr.appendChild(el('td', r.close === null ? 'muted small' : '', r.close === null ? r.why : r.close <= r.laps ? 'due now' : 'in ' + Math.max(r.open - r.laps, 0) + (r.close !== r.open ? '–' + (r.close - r.laps) : '') + ' laps'));
			tr.appendChild(el('td', 'muted small', r.basis === 'fuel' ? 'our fuel model' : r.closeBy ? CLOSE_BY[r.closeBy] + ', ' + r.tankLaps + ' laps' : ''));
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		wrap.appendChild(t);
		body.appendChild(wrap);
		var ourCar = c.session.byNumber(c.car);
		var ourPace = FR.laps(c.session, c.car) ? FR.laps(c.session, c.car).greenMs : null;
		if (ourCar && ourCar.totalMs !== null && ourPace) { body.appendChild(cycleChart(rows, ourCar, ourPace)); }
		foot(body, 'pit-cycle-help', ['When each car’s next stop should fall, if it stays green.', 'Window: the laps, in each car’s own count, its next stop should fall in.', 'Ours: the run sheet’s next stop window. With none yet, worked out as theirs.',
			'Theirs: from their shortest to their longest full tank so far, in laps.', 'A caution can cut a tank short.', 'So a window never closes before the class’s usual longest tank.',
			'Timeline: every window at each car’s green pace, in our laps from now.', 'Shaded: where a rival’s window overlaps ours.'].concat(FR.sourceItems(FR.laps(c.session, c.car) ? FR.laps(c.session, c.car).source : 'inferred')));
	}

	function cycleChart(rows, ourCar, ourPace) {
		var drawn = rows.filter(function (r) { return r.startMs !== null; });
		var W0 = 640, padL = 70, padR = 10, rowH = 18, top = 6, H0 = top + drawn.length * rowH + 24;
		var now = ourCar.totalMs;
		var end = Math.max.apply(null, drawn.map(function (r) { return r.endMs; }).concat([now + 10 * ourPace]));
		var lapsAcross = Math.ceil((end - now) / ourPace);
		var X = function (ms) { return padL + Math.max(ms - now, 0) / (lapsAcross * ourPace) * (W0 - padL - padR); };
		var root = svg('svg', { viewBox: '0 0 ' + W0 + ' ' + H0, class: 'cycle-chart', role: 'img', 'aria-label': 'Pit windows on one timeline' });
		var ours = drawn.filter(function (r) { return r.us; })[0];
		drawn.forEach(function (r, i) {
			var y = top + i * rowH;
			var label = svg('text', { x: padL - 6, y: y + rowH - 6, class: 'gc-axis', 'text-anchor': 'end' });
			label.textContent = '#' + r.car;
			root.appendChild(label);
			root.appendChild(svg('rect', { x: X(r.startMs).toFixed(1), y: y + 3, width: Math.max(X(r.endMs) - X(r.startMs), 3).toFixed(1), height: rowH - 6, class: r.us ? 'cy-bar cy-us' : 'cy-bar' }));
			if (ours && !r.us) {
				var a = Math.max(ours.startMs, r.startMs), b = Math.min(ours.endMs, r.endMs);
				if (b > a) { root.appendChild(svg('rect', { x: X(a).toFixed(1), y: y + 3, width: Math.max(X(b) - X(a), 2).toFixed(1), height: rowH - 6, class: 'cy-overlap' })); }
			}
		});
		var axisY = top + drawn.length * rowH + 14;
		var step = lapsAcross > 40 ? 10 : 5;
		for (var k = 0; k <= lapsAcross; k += step) {
			var tx = svg('text', { x: X(now + k * ourPace), y: axisY, class: 'gc-axis', 'text-anchor': k === 0 ? 'start' : 'middle' });
			tx.textContent = k === 0 ? 'now' : '+' + k;
			root.appendChild(tx);
			root.appendChild(svg('line', { x1: X(now + k * ourPace), x2: X(now + k * ourPace), y1: top, y2: axisY - 10, class: 'cy-grid' }));
		}
		return root;
	}

	// ── Cars closing ────────────────────────────────────────────────────────

	function drawClosing(body, c) {
		var r = FR.closing(c.session, c.car, c.nowRace, { lapsLeft: c.lapsLeft, raceLaps: c.plan.finishLap || null });
		body.textContent = '';
		if (r.hidden) { body.appendChild(el('p', 'muted small', r.why)); return; }
		if (r.why) { body.appendChild(el('p', 'muted small', r.why)); return; }
		if (!r.cars.length) {
			body.appendChild(el('p', 'cw-calm', 'No one catches #' + c.car + ' within a lap.'));
		} else {
			var list = el('ul', 'closing-list');
			var vsSet = c.setFor('cars-closing');
			// The comparison set's cars first, each group still soonest first.
			(WV ? WV.first(r.cars, vsSet, function (x) { return x.car; }) : r.cars).forEach(function (x) {
				var inVs = vsSet.indexOf(x.car) >= 0;
				var li = el('li', 'closing-row' + (x.level ? ' closing-' + x.level : '') + (inVs ? ' closing-vs' : ''));
				var num = el('strong', 'mono', '#' + x.car);
				if (inVs) { num.title = 'In this window’s vs set'; }
				li.appendChild(num);
				li.appendChild(el('span', 'muted', x.cls));
				li.appendChild(el('span', 'mono', Math.max(Math.round(x.contactS), 0) + ' s'));
				var chipBox = el('span', 'closing-chip');
				chipBox.appendChild(paceChipEl(x.chip, [x.roadS.toFixed(1) + ' s back on the road', 'Contact in ' + Math.max(Math.round(x.contactS), 0) + ' s at our pace']));
				li.appendChild(chipBox);
				list.appendChild(li);
			});
			body.appendChild(list);
		}
		foot(body, 'cars-closing-help', ['Cars about to catch us, and the seconds to contact on the road.', 'Worked out from the latest line crossings and each car’s green pace.', 'Red: under 10 s. Amber: under 30 s.', 'Cars in this window’s vs set are listed first.', 'Hidden under a caution.'].concat(r.footnote || []));
	}

	// ── Pit ghost ───────────────────────────────────────────────────────────

	var PG = window.RWPitGhost;
	var trails = {};   // car number → our GPS fractions over the last minutes (pit-ghost-core.js pushTrail)

	/** The pit loss the Pit ghost and the map ghost use, in ms, and how it is worded. */
	function pitLoss(c) {
		var lossS = c.plan.stopCostS || null;
		return { ms: (lossS || RV.DEFAULTS.greenPitLossS) * 1000,
			note: lossS ? 'the sheet’s pit loss, ' + Math.round(lossS) + ' s' : 'a default pit loss of ' + RV.DEFAULTS.greenPitLossS + ' s (the sheet has none set)' };
	}

	/** Our car's fraction of the lap from its GPS fix on the outline, or null (no outline, no fix, in the pit lane). */
	function ourFraction(session, car) {
		var T = window.TrackMapCore, us = session.byNumber(car);
		if (!mapTrack || !T || !T.hasFix(us) || T.pitOf(us)) { return null; }
		var xy = T.toXY(mapTrack, us.lat, us.lon);
		return T.fractionAt(mapTrack, xy[0], xy[1]);
	}

	/** Note where the focus car is on the lap now, at most once a second, so the ghost can read back what it really did. */
	var lastTrail = 0;
	function noteTrail() {
		var now = Date.now();
		if (now - lastTrail < 1000 || !mapTrack || !PG) { return; }
		var f = window.RWField && typeof window.RWField.read === 'function' ? window.RWField.read() : null;
		if (!f || !f.session || !f.car) { return; }
		var focus = FO ? FO.clean(hub.get('focus')) : null;
		var car = focus ? FO.carOf(focus, String(f.car)) : String(f.car);
		if (!car || !f.session.byNumber(car)) { return; }
		var frac = ourFraction(f.session, car);
		if (frac === null) { return; }
		lastTrail = now;
		trails[car] = PG.pushTrail(trails[car], now, frac);
	}

	/**
	 * Where our car would be on track now had it stopped: { why } when it can't
	 * be said, else { ourFrac, g: { frac, laps, method }, between: [cars
	 * that would pass us], pts: the arc's points, at: the ghost's point }.
	 */
	function ghostTrack(c, lossMs) {
		var T = window.TrackMapCore;
		if (!PG || !T) { return { why: 'The ghost drawing didn’t load.' }; }
		if (!mapTrack) { return { why: 'No track outline for this event yet.' }; }
		var us = c.session.byNumber(c.car);
		if (!T.hasFix(us)) { return { why: 'No GPS fix for #' + c.car + ' (Red Mist sends one; Race Monitor doesn’t).' }; }
		if (T.pitOf(us)) { return { why: '#' + c.car + ' is in the pit lane.' }; }
		var ourFrac = ourFraction(c.session, c.car);
		var L = FR.laps(c.session, c.car);
		var g = PG.ghostFrac({ ourFrac: ourFrac, nowMs: Date.now(), lossMs: lossMs, paceMs: L && L.greenMs, trail: trails[c.car] });
		if (!g) { return { why: 'Needs #' + c.car + '’s green pace (a few green racing laps) to place the ghost.' }; }
		// Only cars that are behind us in the race and would be ahead of the ghost take our place: a car a lap up that happens to be behind us on the road is already ahead, one a lap down stays behind.
		var behind = {};
		var pg = window.RMonitor.pitGhost(c.session, c.car, lossMs);
		(pg ? pg.rel : []).forEach(function (r) { if (r.gapMs >= 0 && r.gapMs <= lossMs) { behind[r.car] = true; } });
		var others = [];
		c.session.order(us.classId).forEach(function (o) {
			if (o === us || !behind[String(o.number)] || !T.hasFix(o) || T.pitOf(o)) { return; }
			var xy = T.toXY(mapTrack, o.lat, o.lon);
			others.push({ car: String(o.number), frac: T.fractionAt(mapTrack, xy[0], xy[1]) });
		});
		return { ourFrac: ourFrac, g: g, between: PG.carsBetween(ourFrac, g.frac, others, g.dir),
			pts: ghostArc(g.frac, ourFrac, g, null),
			at: T.lineAt(mapTrack, g.frac) };
	}

	/**
	 * The arc a stop would cost, from the ghost at ghostFrac to our car at ourFrac, along the
	 * racing line (TrackMapCore.lineStretch: on the road, the inside of each corner). g: the ghost
	 * (its dir and laps). head: where our car's dot is drawn now, so the arc meets it, or null.
	 */
	function ghostArc(ghostFrac, ourFrac, g, head) {
		var e = PG.arcEnds(ghostFrac, ourFrac, g.dir, g.laps);
		var pts = window.TrackMapCore.lineStretch(mapTrack, e.from, e.to, e.whole);
		if (head) { pts[e.usLast ? pts.length - 1 : 0] = head; }
		return pts;
	}

	/**
	 * Keep the ghost's arc and dot on our car as it glides: the ghost stays the lap distance
	 * behind it that the ghost was worked out at (map-anim.js calls this each frame).
	 */
	function followGhost(anim, car, gt, arc, dot, name) {
		var T = window.TrackMapCore, back = gt.g.frac - gt.ourFrac, last = '';
		anim.follow(name || 'ghost', function () {
			var us = anim.frac(car);
			if (us === null || !dot.isConnected) { return; }
			var gf = us + back;
			var d = '';
			if (arc) {
				var pts = ghostArc(gf, us, gt.g, anim.xy(car));
				d = 'M' + pts.map(function (p) { return p[0].toFixed(1) + ' ' + (-p[1]).toFixed(1); }).join('L');
			} else {
				d = String(Math.round(gf * 4000));
			}
			if (d === last) { return; }
			last = d;
			if (arc) { arc.setAttribute('d', d); }
			var at = T.lineAt(mapTrack, gf);
			dot.setAttribute('transform', 'translate(' + at[0].toFixed(1) + ' ' + (-at[1]).toFixed(1) + ')');
		});
	}

	/**
	 * The ghost on a map svg: a faint arc back from our car to where it would be, the
	 * hollow ghost dot there, and a ring and number on each car in between. r: the map's dot radius.
	 * a: the action it stands for (actionGhosts): its label, colour and tooltip; with a.dotOnly it is
	 * the dot and its label alone (the arc and rings are drawn once, for the first action).
	 */
	function drawGhostLayer(root, gt, r, car, anim, a) {
		a = a || {};
		var arc = null;
		if (!a.dotOnly) {
			var path = 'M' + gt.pts.map(function (p) { return p[0].toFixed(1) + ' ' + (-p[1]).toFixed(1); }).join('L');
			arc = svg('path', { 'class': 'pg-arc' + (a.best ? ' pg-best' : '') + (a.dim ? ' pg-dim' : ''), d: path, 'stroke-width': (r * 0.9).toFixed(1) });
			if (a.colour) { arc.style.setProperty('--pgc', a.colour); }
			root.appendChild(arc);
			gt.between.forEach(function (n) {
				var g = root.querySelector('[data-car="' + n + '"]');
				if (!g) { return; }
				g.classList.add('pg-between');
				g.insertBefore(svg('circle', { 'class': 'pg-ring', r: (r * 1.9).toFixed(1), 'stroke-width': (r * 0.4).toFixed(1) }), g.firstChild);
				if (!g.querySelector('text')) {
					var t = svg('text', { y: (-r * 3).toFixed(1), 'font-size': (r * 2.1).toFixed(1), 'stroke-width': (r * 0.5).toFixed(1) });
					t.textContent = '#' + n;
					g.appendChild(t);
				}
			});
		}
		var gg = svg('g', { 'class': 'pg-ghost' + (a.best ? ' pg-best' : '') + (a.dim ? ' pg-dim' : ''), transform: 'translate(' + gt.at[0].toFixed(1) + ' ' + (-gt.at[1]).toFixed(1) + ')' });
		if (a.colour) { gg.style.setProperty('--pgc', a.colour); }
		var title = svg('title');
		title.textContent = (a.name ? a.name + '\n' : '') + 'Where #' + car + ' would be now had it stopped.\n' +
			(gt.g.method === 'trail' ? 'Read back from its GPS trail.' : 'Lap fraction less the loss, at its green pace.') +
			(gt.between.length ? '\nOn the way: ' + gt.between.map(function (n) { return '#' + n; }).join(', ') : '') + (a.source ? '\n' + a.source : '');
		gg.appendChild(title);
		gg.appendChild(svg('circle', { r: (r * 1.7).toFixed(1), 'stroke-width': (r * 0.55).toFixed(1) }));
		var label = svg('text', { y: (r * (4.3 + 2.4 * (a.stack || 0))).toFixed(1), 'font-size': (r * 2.2).toFixed(1), 'stroke-width': (r * 0.5).toFixed(1) });
		label.textContent = a.mapLabel || '#' + car + ' ghost';
		gg.appendChild(label);
		root.appendChild(gg);
		if (anim) { followGhost(anim, car, gt, arc, gg, a.id ? 'ghost:' + a.id : 'ghost'); }
	}

	/** Stop moving the ghosts a map had (a redraw is about to replace them). */
	function dropGhostFollowers(anim) {
		if (!anim) { return; }
		anim.follow('ghost', null);
		PG.ACTIONS.forEach(function (x) { anim.follow('ghost:' + x.id, null); });
	}

	/** Draw every shown action's ghost on a map: the first with its arc and rings, the rest as dots. */
	function drawGhostLayers(root, set, r, car, anim) {
		dropGhostFollowers(anim);
		set.shown.forEach(function (a, i) {
			if (a.gt && !a.gt.why) { drawGhostLayer(root, a.gt, r, car, anim, Object.assign({}, a, { dotOnly: i > 0, stack: i })); }
		});
	}

	var PICK_KEY = 'rw.screen.pitghost';
	var PICK_LAPS = [2, 3, 5, 8, 10, 15, 20];
	var ACTION_COLOUR = { now: '#2fbf71', yellow: '#f2c418', laps: '#4dd0e1', fuel: '#c77dff', full: '#ff6b6b' };

	/** Which actions the Pit ghost shows, and N for "box in N laps" (remembered in this browser, as the other windows' settings are). */
	function ghostPick() {
		var saved = null;
		try { saved = JSON.parse(window.localStorage.getItem(PICK_KEY)); } catch (e) { /* private mode, or not saved yet */ }
		return PG.readPick(saved);
	}
	function saveGhostPick(pick) {
		try { window.localStorage.setItem(PICK_KEY, JSON.stringify(pick)); } catch (e) { /* private mode */ }
	}

	/**
	 * Every Pit ghost action for the focus car, from the plan and the live timing (pit-ghost-core.js does the sums):
	 * { pick, all: [action], shown: [action to draw, with place, rel, gt (its map ghost), colour, mapLabel], held }.
	 * An action carries lossMs (null with `why` when the plan gives it no figure) and its `source`.
	 */
	function actionGhosts(c, loss) {
		var pick = ghostPick(), pl = c.plan || {};
		var all = PG.actions({
			greenLossMs: loss.ms, greenNote: pl.stopCostS ? 'the plan’s stop cost (pit lane + stop)' : 'a default green pit loss (the plan sets none)',
			cautionFactor: pl.cautionLapFactor, cautionFromPlan: pl.cautionFromPlan, pitLaneMs: pl.pitLaneMs, minStopMs: pl.minStopMs,
			secsToFull: pl.secsToFull, secsToAdd: pl.secsToAdd, laps: pick.laps
		});
		var base = window.RMonitor.pitGhost(c.session, c.car, loss.ms);
		var rel0 = base ? base.rel : [];
		var ourPaceMs = null, paceMs = {}, due = {};
		(c.rivals || []).forEach(function (r) {
			if (r.us) { ourPaceMs = r.paceS ? r.paceS * 1000 : null; return; }
			if (r.paceS > 0) { paceMs[String(r.car)] = r.paceS * 1000; }
			if (r.stopsLeftEst > 0 && r.stintLapsTypical > 0 && r.stopLossS > 0) { due[String(r.car)] = { inLaps: r.stintLapsTypical - r.lapsSinceStop, lossMs: r.stopLossS * 1000 }; }
		});
		if (ourPaceMs === null && pl.ourPaceS > 0) { ourPaceMs = pl.ourPaceS * 1000; }
		var proj = PG.project(rel0, { laps: pick.laps, ourPaceMs: ourPaceMs, paceMs: paceMs, due: due });
		all.forEach(function (a) {
			a.colour = ACTION_COLOUR[a.id];
			a.on = pick.on.indexOf(a.id) >= 0;
			if (a.lossMs === null) { return; }
			var rel = a.id === 'laps' ? proj.rel : rel0;
			a.rel = rel;
			a.place = PG.placeFor(rel, a.lossMs);
			a.mapLabel = PG.compareItem(a);
			if (a.id === 'laps') {
				a.source += (proj.held ? '\n' + proj.held + ' car' + (proj.held === 1 ? '' : 's') + ' with no pace seen held at today’s gap.' : '') + '\nPlace is from the projected field; the dot sits on today’s gaps, as Box now.';
			}
		});
		var shown = all.filter(function (a) { return a.on && a.lossMs !== null; });
		shown.forEach(function (a) { a.gt = ghostTrack(c, a.offsetMs); });
		var verdict = PG.verdict(shown);
		shown.forEach(function (a) {
			a.best = verdict.kind === 'best' && verdict.best.indexOf(a.id) >= 0;
			a.dim = verdict.kind === 'best' && !a.best;
		});
		return { pick: pick, all: all, shown: shown, held: proj.held, verdict: verdict };
	}

	/**
	 * The picker: which actions the ghost shows, N for "box in N laps", and why one is missing. It sits in the window's
	 * top bar and is built again only when the actions on offer change; otherwise the ticks and the list are set in place.
	 */
	function drawPicker(c, set) {
		var laps = PICK_LAPS.concat(PICK_LAPS.indexOf(set.pick.laps) < 0 ? [set.pick.laps] : []).sort(function (x, y) { return x - y; });
		var sig = JSON.stringify([set.all.map(function (a) { return [a.id, a.name, a.colour, a.source, a.lossMs === null ? a.why : null]; }), laps]);
		var wrap = K.slot(c.top, 'pick', function () { return el('div', 'pg-pick'); });
		wrap.__set = set;
		if (wrap.__sig !== sig) {
			wrap.__sig = sig;
			wrap.textContent = '';
			// Actions missing the same figure share one line: "Fuel only, Full fill: set the stop time in the plan."
			var missing = [];
			set.all.forEach(function (a) {
				if (a.lossMs !== null) { return; }
				var at = a.why.indexOf(': '), reason = at < 0 ? a.why : a.why.slice(at + 2);
				var hit = missing.filter(function (m) { return m.reason === reason; })[0];
				if (hit) { hit.names.push(at < 0 ? a.name : a.why.slice(0, at)); } else { missing.push({ reason: reason, names: [at < 0 ? a.name : a.why.slice(0, at)] }); }
			});
			set.all.forEach(function (a) {
				if (a.lossMs === null) { return; }
				var lab = el('label');
				lab.style.setProperty('--pgc', a.colour);
				lab.title = a.source;
				var box = el('input');
				box.type = 'checkbox';
				box.setAttribute('data-action', a.id);
				box.addEventListener('change', function () {
					var now = wrap.__set.pick;
					var on = now.on.filter(function (id) { return id !== a.id; });
					if (box.checked) { on.push(a.id); }
					saveGhostPick({ on: on, laps: now.laps });
					redraw('pit-ghost');
				});
				lab.appendChild(box);
				lab.appendChild(document.createTextNode(a.name));
				wrap.appendChild(lab);
				if (a.id === 'laps') {
					var sel = el('select');
					sel.setAttribute('aria-label', 'Laps until the stop');
					sel.addEventListener('change', function () { saveGhostPick({ on: wrap.__set.pick.on, laps: Number(sel.value) }); redraw('pit-ghost'); });
					wrap.appendChild(sel);
				}
			});
			missing.forEach(function (m) { wrap.appendChild(el('span', 'pg-off', m.names.join(', ') + ': ' + m.reason)); });
		}
		set.all.forEach(function (a) {
			var box = wrap.querySelector('input[data-action="' + a.id + '"]');
			if (box && box.checked !== a.on) { box.checked = a.on; }
		});
		var lapsSel = wrap.querySelector('select');
		if (lapsSel) { K.options(lapsSel, laps.map(function (n) { return { value: String(n), label: String(n) }; }), String(set.pick.laps)); }
		return wrap;
	}

	/** The Field map help's bullet for the ghost. */
	function ghostMapNote(gt, car, loss) {
		return 'Hollow dot: where #' + car + ' would be had it stopped ' + Math.round(loss.ms / 1000) + ' s ago, ' + (gt.g.method === 'trail' ? 'from its GPS trail' : 'from its green pace') +
			(gt.g.dirKnown ? '' : ' (direction of travel not seen yet)') + '. Ringed cars on the arc would pass us' + (gt.between.length ? ': ' + gt.between.map(function (n) { return '#' + n; }).join(', ') : ' (none now)') + '.';
	}

	/**
	 * The strip: the class on one time axis (PG.layout), our filled dot, a hollow ghost for each action shown
	 * with its place under the axis, and a ringed P on each car due to stop soon (hover it for where its stop
	 * drops it back to). Only the cars that matter wear a number: those ahead, those a stop drops us behind,
	 * and the ones due to stop. set: actionGhosts(); lay: PG.layout(); cur: our place now.
	 */
	function drawStrip(set, lay, cur, car) {
		var W_ = 400, PAD = 26, LY = 46, ROW = 12, H_ = LY + 22 + ROW * set.shown.length;
		var gx = function (x) { return PAD + x * (W_ - 2 * PAD); };
		var root = svg('svg', { 'class': 'pg-strip', viewBox: '0 0 ' + W_ + ' ' + H_, role: 'img', preserveAspectRatio: 'xMidYMid meet',
			'aria-label': 'The class in time order with where we would rejoin' });
		root.appendChild(svg('line', { 'class': 'pg-axis', x1: PAD - 12, x2: W_ - PAD + 12, y1: LY, y2: LY }));
		var named = {};
		set.shown.forEach(function (a) { PG.dropsBehind(a.rel, a.lossMs, 99).cars.forEach(function (n) { named[n] = true; }); });
		var us = lay.items.filter(function (it) { return it.kind === 'us'; })[0];
		var far = lay.items.filter(function (it) { return it.kind === 'ghost'; }).pop();
		if (far) { root.appendChild(svg('line', { 'class': 'pg-span', x1: gx(us.x).toFixed(1), x2: gx(far.x).toFixed(1), y1: LY, y2: LY })); }
		var row = 0;
		lay.items.forEach(function (it) {
			var x = gx(it.x), g = svg('g', { 'class': 'pg-item pg-' + it.kind + (it.due !== null && it.kind === 'car' ? ' pg-due' : ''), transform: 'translate(' + x.toFixed(1) + ' ' + LY + ')' });
			var ttl = svg('title');
			if (it.kind === 'us') {
				ttl.textContent = '#' + car + ' now' + (cur ? ', P' + cur : '');
				g.appendChild(ttl);
				g.appendChild(svg('circle', { 'class': 'pg-dot', r: 8 }));
				var lab = svg('text', { 'class': 'pg-num', y: -32 });
				lab.textContent = '#' + car;
				g.appendChild(lab);
			} else if (it.kind === 'car') {
				ttl.textContent = '#' + it.car + (it.t < 0 ? ', ' + (-it.t).toFixed(1) + ' s ahead' : ', ' + it.t.toFixed(1) + ' s behind') +
					(it.due !== null ? '\nDue to stop within ' + FR.DEFAULTS.dueWithinLaps + ' laps.\nA ' + Math.round(it.due) + ' s stop drops it to the dotted ring.' : '');
				g.appendChild(ttl);
				if (it.due !== null) {
					g.appendChild(svg('circle', { 'class': 'pg-hit', r: 12 }));
					g.appendChild(svg('circle', { 'class': 'pg-duering', r: 9 }));
					g.appendChild(svg('circle', { 'class': 'pg-dot pg-dot-due', r: 6 }));
					var badge = svg('text', { 'class': 'pg-pit', y: 3 });
					badge.textContent = 'P';
					g.appendChild(badge);
					var after = svg('g', { 'class': 'pg-after' });
					var dx = (it.afterX - it.x) * (W_ - 2 * PAD);
					after.appendChild(svg('line', { 'class': 'pg-afterline', x1: 0, x2: dx.toFixed(1), y1: 0, y2: 0 }));
					after.appendChild(svg('circle', { 'class': 'pg-afterdot', cx: dx.toFixed(1), cy: 0, r: 6 }));
					var at = svg('text', { 'class': 'pg-num pg-afterlabel', x: dx.toFixed(1), y: 20 });
					at.textContent = '#' + it.car + ' after its stop';
					after.appendChild(at);
					g.appendChild(after);
				} else {
					g.appendChild(svg('circle', { 'class': 'pg-dot', r: 5 }));
				}
				if (it.t < 0 || named[it.car] || it.due !== null) {
					var l2 = svg('text', { 'class': 'pg-num', y: -12 - (row++ % 2) * 10 });
					l2.textContent = it.car;
					g.appendChild(l2);
				}
			} else {
				var a = set.shown.filter(function (q) { return q.id === it.id; })[0];
				var k = set.shown.indexOf(a), lx = Math.min(Math.max(x, 56), W_ - 56) - x;
				g.setAttribute('style', '--pgc: ' + a.colour);
				g.setAttribute('class', 'pg-item pg-ghost' + (a.best ? ' pg-best' : '') + (a.dim ? ' pg-dim' : ''));
				ttl.textContent = a.name + ': rejoin P' + a.place + '\n' + a.source;
				g.appendChild(ttl);
				g.appendChild(svg('circle', { 'class': 'pg-dot', r: 8 }));
				g.appendChild(svg('line', { 'class': 'pg-leader', x1: 0, x2: lx.toFixed(1), y1: 8, y2: 14 + k * ROW }));
				var gl = svg('text', { 'class': 'pg-num pg-glabel', x: lx.toFixed(1), y: 22 + k * ROW });
				gl.textContent = a.label + ' P' + a.place;
				g.appendChild(gl);
			}
			root.appendChild(g);
		});
		if (lay.hiddenAhead || lay.hiddenBehind) {
			var more = svg('text', { x: W_ - 2, y: 10, 'class': 'pg-more pg-more-end' });
			more.textContent = [lay.hiddenAhead ? lay.hiddenAhead + ' more ahead' : '', lay.hiddenBehind ? lay.hiddenBehind + ' more behind' : ''].filter(Boolean).join(', ');
			root.appendChild(more);
		}
		return root;
	}

	/** The table: a row for each action shown, best ones marked, and the figures that are the same all down hushed. */
	function drawGhostTable(set, cur) {
		var v = set.verdict, wash = v.kind === 'wash';
		var t = el('table', 'grid pg-table');
		var head = el('tr');
		[['Action', ''], ['Rejoin', 'num'], ['vs now', 'num'], ['Loses to', '']].forEach(function (h) { head.appendChild(el('th', h[1], h[0])); });
		var th = el('thead');
		th.appendChild(head);
		t.appendChild(th);
		var tb = el('tbody');
		set.shown.forEach(function (a) {
			var tr = el('tr', 'pg-row' + (a.best ? ' pg-best' : '') + (a.dim ? ' pg-dim' : ''));
			tr.style.setProperty('--pgc', a.colour);
			var name = el('td', 'pg-name');
			name.title = a.source;
			name.appendChild(el('span', 'pg-swatch'));
			name.appendChild(document.createTextNode(a.name));
			if (a.best) { name.appendChild(el('span', 'pg-tag', 'BEST')); }
			name.appendChild(el('span', 'muted small pg-loss', ' ' + Math.round(a.lossMs / 1000) + ' s'));
			tr.appendChild(name);
			tr.appendChild(el('td', 'num pg-place' + (wash ? ' pg-same' : ''), 'P' + a.place));
			var d = a.place - cur;
			tr.appendChild(el('td', 'num mono ' + (wash ? 'pg-same' : a.best ? 'good' : ''), d === 0 ? 'no change' : d > 0 ? '▼' + d : '▲' + (-d)));
			var lose = PG.dropsBehind(a.rel, a.lossMs, 3);
			tr.appendChild(el('td', 'mono pg-loses' + (lose.cars.length ? '' : ' muted'), lose.cars.length ? lose.cars.map(function (n) { return '#' + n; }).join(', ') + (lose.more ? ' +' + lose.more : '') : 'nobody'));
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		return t;
	}

	function drawGhost(body, c) {
		var loss = pitLoss(c);
		var g = FR.ghost(c.session, c.car, loss.ms, c.rivals);
		body.textContent = '';
		if (!g.now) { note(body, 'Needs #' + c.car + '’s race time in the live timing.'); return; }
		var us = c.session.byNumber(c.car);
		var cls = c.session.order(us.classId);
		var cur = cls.indexOf(us) + 1;
		var set = PG ? actionGhosts(c, loss) : null;
		var due = g.afterDue && g.afterDue.lossMs ? g.afterDue.lossMs : null;

		if (set && set.shown.length) {
			var vtext = el('p', 'pg-verdict pg-v-' + set.verdict.kind, PG.verdictText(set.verdict));
			vtext.appendChild(el('span', 'muted pg-now', ' · now P' + cur + ' of ' + cls.length));
			body.appendChild(vtext);
			body.appendChild(el('div', 'table-scroll')).appendChild(drawGhostTable(set, cur));
		} else if (set) {
			body.appendChild(el('p', 'muted small', 'Tick an action below to see where it would put #' + c.car + '.'));
		}

		var pics = el('div', 'pg-pics');
		if (set && set.shown.length) {
			var lay = PG.layout(g.now.rel, set.shown.map(function (a) { return { id: a.id, lossMs: a.lossMs }; }), due);
			var stripBox = el('div', 'pg-stripbox');
			stripBox.appendChild(drawStrip(set, lay, cur, c.car));
			pics.appendChild(stripBox);
		}
		var mapBox = el('div', 'pg-mapbox');
		var gt = set && set.shown.length ? set.shown[0].gt : ghostTrack(c, loss.ms);
		if (gt.why) {
			mapBox.appendChild(el('p', 'muted small', gt.why));
		} else {
			var T = window.TrackMapCore, D = window.TrackMapDraw;
			var root = svg('svg', { 'class': 'pg-map', role: 'img', 'aria-label': 'Where we would be on track had we stopped' });
			var size = D.drawRoad(root, mapTrack).size, r = size * 0.011;
			if (!ghostAnim && window.MapAnim) { ghostAnim = window.MapAnim.create(); ghostAnim.setProfile(speedProfile); }
			if (ghostAnim) { ghostAnim.setTrack(mapTrack); }
			cls.forEach(function (o) {
				if (!T.hasFix(o)) { return; }
				var isUs = o === us;
				var gEl = D.drawCar(root, { xy: ghostAnim ? ghostAnim.place(String(o.number), mapSpec(o)) : T.toXY(mapTrack, o.lat, o.lon), size: isUs ? 1.6 : 1, square: !!T.pitOf(o), label: isUs ? '#' + o.number : null, below: true,
					cls: 'fm-car ' + (isUs ? 'fm-us' : 'fm-set'), title: '#' + o.number }, r);
				gEl.setAttribute('data-car', String(o.number));
				if (ghostAnim) { ghostAnim.bind(String(o.number), gEl); }
			});
			if (ghostAnim) { ghostAnim.sweep(); }
			if (set) { drawGhostLayers(root, set, r, c.car, ghostAnim); }
			mapBox.appendChild(root);
		}
		pics.appendChild(mapBox);
		body.appendChild(pics);

		if (set) { drawPicker(c, set); }
		foot(body, 'pit-ghost-help', { lead: 'Where we would rejoin the class if we pitted now, for each way of stopping.', items: [
			'Rejoin: our class place after the stop.',
			'vs now: places lost against our place now.',
			'Loses to: the cars that get ahead while we are in the pits.',
			'Best: the highest rejoin place. If all match, it says no difference.',
			'Strip: time runs left to right. Filled dot is us, hollow dots are the stops.',
			'Ringed P: due to stop within ' + FR.DEFAULTS.dueWithinLaps + ' laps.', 'Hover it to see where its stop drops it.',
			'Stop time: ' + loss.note + '.',
			'Box in N laps: place is from the projected field.', 'Its dot sits on today’s gaps.',
			'Under yellow: the stop costs less, since the field is slow.',
			'Fuel only, Full fill: pit lane plus the longer of minimum stop and fuel time.',
			'An action the plan has no figure for is left out, and says what to set.'
		].concat(FR.laps(c.session, c.car) ? FR.sourceItems(FR.laps(c.session, c.car).source) : []) });
	}

	// ── Crossing order ──────────────────────────────────────────────────────

	var CROSSINGS_KEY = 'rw.screen.crossings';
	var CROSSINGS_N = [10, 20, 40];

	function crossingsN() {
		var n = 20;
		try { n = Number(window.localStorage.getItem(CROSSINGS_KEY)) || 20; } catch (e) { /* private mode */ }
		return CROSSINGS_N.indexOf(n) >= 0 ? n : 20;
	}

	/** A place change as "▲2", "▼1" or "–" (none), with its class for colour. */
	function changeCell(d) {
		var td = el('td', 'num mono' + (d > 0 ? ' good' : d < 0 ? ' bad' : ' muted'));
		td.textContent = d === null ? '' : d > 0 ? '▲' + d : d < 0 ? '▼' + (-d) : '–';
		return td;
	}

	function drawCrossings(body, c) {
		var n = crossingsN();
		var o = FR.crossingOrder(c.session, c.car, c.setFor('crossing-order'), n);
		body.textContent = '';
		var bar = K.slot(c.top, 'count', function () {
			var b = el('div', 'cw-bar');
			b.appendChild(el('span', 'muted', 'Last'));
			var sel = el('select');
			sel.setAttribute('aria-label', 'How many crossings');
			CROSSINGS_N.forEach(function (k) { var op = el('option', '', String(k)); op.value = String(k); sel.appendChild(op); });
			sel.addEventListener('change', function () {
				try { window.localStorage.setItem(CROSSINGS_KEY, sel.value); } catch (e) { /* private mode */ }
				redraw('crossing-order');
			});
			b.appendChild(sel);
			b.appendChild(el('span', 'muted', 'line crossings'));
			return b;
		});
		K.options(bar.querySelector('select'), CROSSINGS_N.map(function (k) { return { value: String(k), label: String(k) }; }), String(n));
		if (!o.rows.length) { body.appendChild(el('p', 'muted small', 'No line crossings yet.')); return; }
		var wrap = el('div', 'table-scroll');
		var t = el('table', 'grid crossings-table');
		var head = el('tr');
		[['Race time', 'num'], ['Car', ''], ['Class', ''], ['Lap', 'num'], ['Lap time', 'num'], ['Pos', 'num'], ['', 'num'], ['In class', 'num'], ['', 'num'], ['', '']]
			.forEach(function (h) { head.appendChild(el('th', h[1], h[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		t.appendChild(thead);
		var tb = el('tbody');
		o.rows.forEach(function (r) {
			var tr = el('tr', 'xo-' + r.role);
			tr.appendChild(el('td', 'num mono', window.RWStrategy.fmtMs(r.totalMs, true, 0)));
			tr.appendChild(el('td', 'mono', '#' + r.car));
			tr.appendChild(el('td', 'muted', r.cls));
			tr.appendChild(el('td', 'num', String(r.lap)));
			tr.appendChild(el('td', 'num mono', window.RWStrategy.fmtMs(r.lapMs)));
			tr.appendChild(el('td', 'num', 'P' + r.position));
			tr.appendChild(changeCell(r.change));
			tr.appendChild(el('td', 'num', 'P' + r.classPosition));
			tr.appendChild(changeCell(r.classChange));
			tr.appendChild(el('td', 'muted small', r.pit ? 'pit' : ''));
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		wrap.appendChild(t);
		body.appendChild(wrap);
		foot(body, 'crossings-help', ['Each car’s line crossings, newest first.', 'Pos: the car’s place as it crossed, overall and in class.', 'Place: one more than the cars that finished that lap first.', 'Arrow: the places it gained or lost on that lap.',
			'#' + c.car + ' is orange. The comparison set is bold.'].concat(o.source ? FR.sourceItems(o.source) : []));
	}

	// ── Field map ───────────────────────────────────────────────────────────

	// The track outline, from the sheet's map.json (public/js/map-feed.js, shared with the Track map window).
	var mapTrack = null, mapTrackKey = '';
	var fieldPitSince = {};   // car number → when this page first saw it in the pit lane (the Field map's column)
	var ghostAnim = null;   // the same, for the Pit ghost window's map
	var fieldAnim = null;   // moves the field map's marks between fixes (map-anim.js)
	var speedProfile = null;   // our logged speeds round the lap, for both maps' dots (RWMapFeed.speedProfile)
	var MAP_CLASSES = 6;   // class colours fm-c0 … fm-c5 (screen.css); more classes reuse them

	function onMapData(d) {
		var key = (d.outline || []).length ? d.outline_source + ':' + d.outline.length + ':' + d.outline[0].join(',') : '';
		if (key === mapTrackKey) { return; }
		mapTrackKey = key;
		mapTrack = key && window.TrackMapCore ? window.TrackMapCore.build(d.outline) : null;
		if (fieldAnim) { fieldAnim.setTrack(mapTrack); }
		if (ghostAnim) { ghostAnim.setTrack(mapTrack); }
		soon();
	}

	/** A flat plane for cars alone (no outline): centred on their fixes, as TrackMapCore lays one. */
	function carPlane(cars) {
		var lat0 = cars.reduce(function (a, c) { return a + c.lat; }, 0) / cars.length;
		var lon0 = cars.reduce(function (a, c) { return a + c.lon; }, 0) / cars.length;
		return { lat0: lat0, lon0: lon0, k: Math.cos(lat0 * Math.PI / 180), pts: null };
	}

	/**
	 * Cars closing, drawn where each reaches us on the lap (FR.catchPoints): a
	 * ring and "#n · s" in its level's colour. Returns the note for the foot, or ''.
	 */
	function catchMarks(root, m, c, r) {
		if (!mapTrack || c.nowRace === null) { return ''; }
		var T = window.TrackMapCore;
		var us = m.cars.filter(function (x) { return x.role === 'us'; })[0];
		var uxy = us && !us.pit ? T.toXY(mapTrack, us.lat, us.lon) : null;
		var ourFrac = uxy ? T.fractionAt(mapTrack, uxy[0], uxy[1]) : null;
		var p = FR.catchPoints(c.session, c.car, c.nowRace, ourFrac);
		if (p.hidden) { return p.why; }
		p.points.forEach(function (x) {
			var at = T.pointAt(mapTrack, x.frac);
			var g = svg('g', { 'class': 'fm-catch' + (x.level ? ' fm-catch-' + x.level : ''), transform: 'translate(' + at[0].toFixed(1) + ' ' + (-at[1]).toFixed(1) + ')' });
			var t = svg('title');
			t.textContent = '#' + x.car + ' reaches #' + c.car + ' here in ' + Math.round(x.contactS) + ' s at current rates';
			g.appendChild(t);
			g.appendChild(svg('circle', { r: (r * 2.2).toFixed(1), 'stroke-width': (r * 0.5).toFixed(1) }));
			var label = svg('text', { x: (r * 3).toFixed(1), y: (r * 0.8).toFixed(1), 'font-size': (r * 2.1).toFixed(1), 'stroke-width': (r * 0.5).toFixed(1) });
			label.textContent = '#' + x.car + ' · ' + Math.max(Math.round(x.contactS), 0) + ' s';
			g.appendChild(label);
			root.appendChild(g);
		});
		return p.points.length ? 'Rings: where each closing car reaches #' + c.car + ', from ' + (p.from === 'gps' ? 'our GPS fix' : 'our last line crossing') + ' at green pace.' : '';
	}

	var GHOST_PREF = 'rw.screen.fieldmap.ghost';
	/** Whether the Field map shows the pit ghost (remembered in this browser). */
	function ghostPref() {
		try { return window.localStorage.getItem(GHOST_PREF) === '1'; } catch (e) { return false; }
	}

	/** A car record's fix, as map-anim.js takes it. */
	function mapSpec(o) {
		var T = window.TrackMapCore;
		return { lat: o.lat, lon: o.lon, pit: !!T.pitOf(o), stale: !!o.stale, speedMph: typeof o.speedMph === 'number' ? o.speedMph : undefined };
	}

	function drawFieldMap(body, c) {
		var m = FR.fieldMap(c.session, c.car, c.setFor('field-map'));
		body.textContent = '';
		if (m.hidden) { body.appendChild(el('p', 'muted small', m.why)); return; }
		if (!window.TrackMapDraw) { body.appendChild(el('p', 'muted small', 'The map drawing didn\u2019t load.')); return; }
		var T = window.TrackMapCore, D = window.TrackMapDraw;
		var plane = mapTrack || carPlane(m.cars);
		if (!fieldAnim && window.MapAnim) { fieldAnim = window.MapAnim.create(); fieldAnim.setProfile(speedProfile); }
		if (fieldAnim) { fieldAnim.setTrack(mapTrack); fieldAnim.setPlane(plane); }
		var xy = m.cars.map(function (x) { return T.toXY(plane, x.lat, x.lon); });
		var root = svg('svg', { 'class': 'field-map', role: 'img', 'aria-label': 'The field on track from GPS' });
		var size;
		if (mapTrack) {
			size = D.drawRoad(root, mapTrack).size;
		} else {
			var xs = xy.map(function (p) { return p[0]; }), ys = xy.map(function (p) { return -p[1]; });
			var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs), minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
			size = Math.max(maxX - minX, maxY - minY, 200);
			var pad = size * 0.08;
			root.setAttribute('viewBox', [minX - pad, minY - pad, maxX - minX + 2 * pad, maxY - minY + 2 * pad].map(function (v) { return v.toFixed(1); }).join(' '));
		}
		var r = size * 0.011;
		var focusClassId = c.session.byNumber(c.car).classId;
		var classSetting = T.classSettingFor(D.classSetting(), m.classes.map(function (k) { return k.id; }));
		var labelled = [];   // the cars wearing a number, for keeping close ones readable
		m.cars.forEach(function (x, i) {
			if (x.pit) { return; }
			var at = fieldAnim ? fieldAnim.place(x.car, { lat: x.lat, lon: x.lon, pit: !!x.pit, stale: x.stale, speedMph: x.speedMph === null ? undefined : x.speedMph }) : xy[i];
			if (x.role !== 'other') { labelled.push({ key: x.car, x: at[0], y: at[1], us: x.role === 'us' }); }
			var mark = D.drawCar(root, {
				xy: at, size: x.role === 'us' ? 1.6 : x.role === 'set' ? 1.2 : 1, square: !!x.pit,
				cls: 'fm-car fm-' + x.role + ' fm-c' + (x.classIndex % MAP_CLASSES) + (x.role !== 'us' && T.classTreatment(x.classId, focusClassId, classSetting).muted ? ' fm-dim' : '') + (x.pit ? ' fm-pit' : '') + (x.stale ? ' fm-stale' : ''),
				title: '#' + x.car + ' (' + x.cls + ')' + (x.pit ? ' · pit lane: ' + x.pit : '') + (x.speedMph !== null ? ' · ' + Math.round(x.speedMph) + ' mph' : '') + (x.stale ? ' · no recent update' : ''),
				label: x.role === 'other' ? null : '#' + x.car, below: x.role === 'us'
			}, r);
			mark.setAttribute('data-car', x.car);
			if (fieldAnim) { fieldAnim.bind(x.car, mark); }
		});
		if (fieldAnim) { fieldAnim.sweep(); }
		// Of two labels that would overlap, the car nearer ours keeps its number.
		var ours = labelled.filter(function (l) { return l.us; })[0];
		if (ours) {
			var order = [ours].concat(labelled.filter(function (l) { return !l.us; }).sort(function (a, b) { return Math.hypot(a.x - ours.x, a.y - ours.y) - Math.hypot(b.x - ours.x, b.y - ours.y); }));
			var keep = T.labelsKept(order, r * 6);
			labelled.forEach(function (l) {
				var t = keep.indexOf(l.key) < 0 ? root.querySelector('[data-car="' + l.key + '"] text') : null;
				if (t) { t.remove(); }
			});
		}
		var pointerOn = D.pointerPref();
		if (fieldAnim) { fieldAnim.follow('pointer', null); }
		if (pointerOn && mapTrack) {
			var pi = -1;
			m.cars.forEach(function (x, i) { if (x.car === c.car) { pi = i; } });
			if (pi >= 0) {
				var pcar = m.cars[pi];
				D.drawPointer(root, mapTrack, pcar.car, fieldAnim && fieldAnim.xy(pcar.car) || xy[pi], 'fm-c' + (pcar.classIndex % MAP_CLASSES), size, fieldAnim);
			}
		}
		var caught = catchMarks(root, m, c, r);
		dropGhostFollowers(fieldAnim);
		var ghostOn = ghostPref();
		var gt = null, loss = null;
		if (ghostOn) {
			loss = pitLoss(c);
			var gset = actionGhosts(c, loss);
			gt = gset.shown.length ? gset.shown[0].gt : ghostTrack(c, loss.ms);
			if (!gt.why) { drawGhostLayers(root, gset, r, c.car, fieldAnim); }
		}
		// The legend (class chips and the two ticks) is in the top bar: the chips are built again only when the classes or
		// the focus change, and the ticks are set in place.
		var legend = K.slot(c.top, 'legend', function () {
			var l = el('div', 'fm-legend');
			l.appendChild(el('span', 'fm-classes'));
			var tog = el('label', 'fm-chip fm-ghost-toggle');
			var box = el('input');
			box.type = 'checkbox';
			box.addEventListener('change', function () {
				try { window.localStorage.setItem(GHOST_PREF, box.checked ? '1' : '0'); } catch (e) { /* private mode */ }
				redraw('field-map');
			});
			tog.appendChild(box);
			tog.appendChild(document.createTextNode('Show pit ghost'));
			l.appendChild(tog);
			var ptog = el('label', 'fm-chip fm-pointer-toggle');
			var pbox = el('input');
			pbox.type = 'checkbox';
			pbox.addEventListener('change', function () { D.setPointerPref(pbox.checked); redraw('field-map'); });
			ptog.appendChild(pbox);
			ptog.appendChild(document.createTextNode('Car pointer'));
			l.appendChild(ptog);
			return l;
		});
		var classBox = legend.querySelector('.fm-classes');
		var chipsSig = JSON.stringify([m.classes.map(function (k) { return [k.id, k.name, k.count]; }), focusClassId, classSetting]);
		if (classBox.__sig !== chipsSig) {
			classBox.__sig = chipsSig;
			D.drawClassChips(classBox, m.classes, focusClassId, function () { redraw('field-map'); });
		}
		legend.querySelector('.fm-ghost-toggle input').checked = ghostOn;
		legend.querySelector('.fm-pointer-toggle input').checked = pointerOn;
		var stage = el('div', 'fm-stage');
		var pitCol = el('div', 'pit-col fm-pitcol');
		stage.appendChild(root);
		stage.appendChild(pitCol);
		body.appendChild(stage);
		var inPit = m.pitLane.map(function (p) { var k = c.session.byNumber(p.car); return { number: p.car, classId: k ? k.classId : null, phase: p.phase }; });
		fieldPitSince = T.pitSince(fieldPitSince, inPit.map(function (p) { return p.number; }), Date.now());
		var ourNo = window.RWField && window.RWField.read ? window.RWField.read().car : null;
		D.drawPitColumn(pitCol, T.pitColumn(inPit, { since: fieldPitSince, nowMs: Date.now(), ourNo: ourNo, focusNo: c.car, focusClassId: focusClassId, setting: classSetting, max: 8 }),
			function (id) { var k = m.classes.filter(function (q) { return String(q.id) === String(id); })[0]; return k ? k.index : 0; });
		D.placePitColumn(stage, root);
		var notes = [];
		if (!mapTrack) { notes.push('No track outline for this event yet: cars only, at their GPS fixes, and no catch points.'); }
		if (caught) { notes.push(caught); }
		if (gt) { notes.push(gt.why ? 'Pit ghost: ' + gt.why : ghostMapNote(gt, c.car, loss)); }
		if (m.noGps.length) { notes.push('No GPS: ' + m.noGps.slice(0, 12).map(function (n) { return '#' + n; }).join(', ') + (m.noGps.length > 12 ? ' and ' + (m.noGps.length - 12) + ' more' : '') + '.'); }
		// The explanation opens from the window's "?", like every window's.
		foot(body, 'field-map-key', ['Every car at its live timing GPS fix, on the track outline.', '#' + c.car + ' is large. The comparison set is labelled. The rest are faded.', 'Colour is class. The chips above show one class or all.',
			'Dashed outline: Red Mist marks the fix stale.', 'Pit-lane cars are listed beside the map, with state and time in the pit.', 'Car pointer: a line from the track’s centre to our car.'].concat(notes));
	}

	// ── Windows ─────────────────────────────────────────────────────────────

	var DRAW = { battle: drawBattle, 'gap-evolution': drawGap, 'head-to-head': drawHeadToHead, stints: drawStints, 'pit-cycle': drawPitCycle, 'cars-closing': drawClosing, 'pit-ghost': drawGhost, 'field-map': drawFieldMap, 'crossing-order': drawCrossings, 'driver-report': drawDriverReport };
	var TITLES = { battle: 'Battle', 'gap-evolution': 'Gap evolution', 'head-to-head': 'Head-to-head', stints: 'Stints', 'pit-cycle': 'Pit cycle', 'cars-closing': 'Cars closing', 'pit-ghost': 'Pit ghost', 'field-map': 'Field map', 'crossing-order': 'Crossing order', 'driver-report': 'Driver report' };
	// Windows that draw without live timing (from the sheet), given { why } in its place.
	var NO_FIELD = { 'driver-report': true };
	var open = {};
	var lastAt = {};
	// The windows that compare with the vs set: each has a vs select in its top bar.
	var VS_WINDOWS = ['battle', 'gap-evolution', 'stints', 'pit-cycle', 'crossing-order', 'field-map', 'cars-closing'];
	var timers = {};

	/**
	 * Draw a window. Its controls live in a bar above the view (c.top), built once and updated in
	 * place; only the view between them is rebuilt, and the scroll positions are put back.
	 */
	function redraw(id) {
		var host = W.byId(id + '-body');
		if (!host || !open[id]) { return; }
		lastAt[id] = Date.now();
		var p = K.parts(host);
		try {
			var c = context();
			c.top = p.top;
			K.begin(p.top);
			if (WV && VS_WINDOWS.indexOf(id) >= 0) { WV.bar(p.top, hub, id, K); }
			K.run(host, function () {
				if (c.why && !NO_FIELD[id]) { note(p.view, c.why); return; }
				var ended = FR.afterEnd(id, (hub.get('sheet') || {}).session);
				if (ended) { note(p.view, ended); return; }
				DRAW[id](p.view, c);
			});
		} catch (e) {
			if (window.console) { console.warn(new Date().toISOString() + ' ' + TITLES[id] + ' window: ' + e.message); }
			note(p.view, TITLES[id] + ' couldn’t be worked out from this timing (' + e.message + ').');
		}
		K.settle(p.top);
	}
	function soon() {
		Object.keys(open).forEach(function (id) {
			if (!open[id] || timers[id]) { return; }
			timers[id] = setTimeout(function () { timers[id] = null; redraw(id); }, Math.max(0, (lastAt[id] || 0) + 1000 - Date.now()));
		});
	}

	Object.keys(DRAW).forEach(function (id) {
		W.register({
			id: id, title: TITLES[id], modes: ['race'],
			render: function () { open[id] = true; redraw(id); },
			dispose: function () { open[id] = false; }
		});
	});
	if (window.RWMapFeed) {
		window.RWMapFeed.subscribe('/strategy/' + boot.planId + '/map.json', { want: function () { return (!!open['field-map'] || !!open['pit-ghost']) && !mapTrack; }, onData: onMapData });
		window.RWMapFeed.speedProfile('/strategy/' + boot.planId + '/map.json', function (speeds) {
			speedProfile = speeds;
			if (fieldAnim) { fieldAnim.setProfile(speeds); }
			if (ghostAnim) { ghostAnim.setProfile(speeds); }
		});
	}
	/**
	 * The comparison set's cars as the alert strip needs them (screen-alerts.js vsAlerts): pit lane phase (track-map-core.js
	 * pitOf), laps, stops and the pace call (field-race.js paceCall, through battle). The set is the header's choice.
	 */
	window.RWVsWatch = function () {
		var c = context();
		var T = window.TrackMapCore;
		if (c.why || !c.set.length) { return []; }
		var b = FR.battle(c.session, c.car, c.set, { lapsLeft: c.lapsLeft, raceLaps: c.plan.finishLap || null, ourWindow: c.car === c.ours ? ourWindow() : null, rivals: c.rivals });
		return b.rows.filter(function (r) { return !r.us; }).map(function (r) {
			var car = c.session.byNumber(r.car);
			return { car: r.car, pit: car && T ? T.pitOf(car) : null, laps: car ? car.laps : null, stops: r.stops, pace: r.pace };
		});
	};

	hub.on('focus', soon);
	hub.on('vs', soon);
	hub.on('sheet', soon);
	hub.on('picks', function () { ['driver-report', 'stints'].forEach(function (id) { if (open[id]) { redraw(id); } }); });
	document.addEventListener('rw:field', function () { noteTrail(); soon(); });
	// Seconds to contact count down between crossings.
	setInterval(function () { if (open['cars-closing']) { redraw('cars-closing'); } }, 2000);
})();
