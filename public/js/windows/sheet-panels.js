/*
 * The run sheet's panels below the lap list, as windows (public/js/sheet-windows.js):
 * Stops, Flags & incidents, Stats, Plan numbers and the suggested rates in
 * Driver fuel rates.
 *
 * Each draws from the hub's "sheet" topic, the view strategy.js publishes
 * after every redraw:
 *   { boot, kit, plan, mode, rows, summary, stats, runs, telemetry, clockOffset }
 * kit is RWSheetKit (formatting in the team's units); rows and summary are
 * the forecast (race) or the laps run (practice, qualifying).
 */
(function () {
	'use strict';
	var W = window.RWWindows;
	var S = window.RWStrategy;
	if (!W || !S) { return; }

	/** A window that redraws from the sheet view: draw(el, view) on every publish. */
	function sheetWindow(def, draw) {
		var offs = {};
		def.render = function (el, hub) {
			// Rendered again without a dispose: stop the first start's work before starting again.
			if (offs[def.id]) { offs[def.id](); if (def.stop) { def.stop(el); } }
			offs[def.id] = hub.on('sheet', function (view) {
				// Through the page's safely(): a panel that fails says so in the sheet's error line.
				if (view.safely) { view.safely(def.title.toLowerCase(), function () { draw(el, view, hub); }); } else { draw(el, view, hub); }
			});
			if (def.start) { def.start(el, hub); }
		};
		def.dispose = function (el) {
			if (offs[def.id]) { offs[def.id](); delete offs[def.id]; }
			if (def.stop) { def.stop(el); }
		};
		return W.register(def);
	}

	// ── Stops ───────────────────────────────────────────────────────────────
	// One row per completed stop, newest first (StopRecords.stopRecords), and
	// the end of the session when it has readings. A row opens to its readings,
	// setup changes and notes. Readings live on the run's record (view.runs),
	// as typed in the Tire pressures panel or the run panel.

	var openStops = {};   // lap id -> true for the rows left open across redraws

	/** Seconds as s.d under a minute, else m:ss.d. */
	function stopClock(s) {
		if (s < 60) { return s.toFixed(1); }
		var m = Math.floor(s / 60);
		var rest = s - m * 60;
		return m + ':' + (rest < 10 ? '0' : '') + rest.toFixed(1);
	}

	var NUM_HEADS = ['Total', 'Stationary', 'Fuel'];
	var FUEL_TIPS = { typed: 'Typed or weighed', reading: 'From the fuel in the car', plugged: 'Estimated from seconds plugged in', assumed: 'Full tank assumed' };

	// Red Mist's pit report for our car (the sheet's pit-stops.json), for each stop's total time. Read again when a
	// stop is added and every PIT_REFRESH_MS after while the session is live; a failure or no report leaves "—".
	var PIT_REFRESH_MS = 60000;
	var pitReport = { stops: [], count: -1, at: 0, live: false, busy: false };

	function loadPitReport(el, v, hub) {
		var url = v.boot && v.boot.links ? v.boot.links.pitStops : null;
		if (!url || pitReport.busy) { return; }
		var count = v.rows.filter(function (r) { return r.isPit && !r.predicted; }).length;
		var now = Date.now();
		if (count === pitReport.count && !(pitReport.live && now - pitReport.at > PIT_REFRESH_MS)) { return; }
		pitReport.busy = true;
		pitReport.count = count;
		window.fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
			.then(function (res) { return res.ok ? res.json() : null; })
			.catch(function () { return null; })
			.then(function (data) {
				pitReport.busy = false;
				pitReport.at = Date.now();
				pitReport.live = !!(data && data.live);
				pitReport.stops = data && Array.isArray(data.stops) ? data.stops : [];
				if (el.isConnected) { drawStops(el, v, hub, true); }
			});
	}

	function drawStops(el, v, hub, fetched) {
		var box = el.querySelector('#stops-list');
		if (!box) { return; }
		var K = v.kit;
		var recs = window.StopRecords.stopRecords(v.rows, (v.summary && v.summary.runs) || [], { records: v.runs || [], positions: K.TI.positions, official: pitReport.stops });
		if (!fetched) { loadPitReport(el, v, hub); }
		box.textContent = '';
		el.hidden = !recs.length;
		if (!recs.length) { return; }
		var table = document.createElement('table');
		table.className = 'grid stops-table';
		var head = document.createElement('tr');
		[['#', ''], ['Lap', ''], ['Driver', 'Driver in → out'], ['Flag', 'Flag on the pit lap'], ['Total', 'Pit lane in to out (m:ss.d)'],
			['Stationary', 'Time stood still (m:ss.d)'], ['Fuel', 'Fuel added (' + K.U.fuel + ')'], ['Tires', 'Tires fitted']].forEach(function (c) {
			var th = K.cell('th', c[0], NUM_HEADS.indexOf(c[0]) >= 0 ? 'num' : '');
			if (c[1]) { th.title = c[1]; }
			head.appendChild(th);
		});
		table.appendChild(head);
		recs.forEach(function (rec) { stopRows(K, rec, hub).forEach(function (tr) { table.appendChild(tr); }); });
		var wrap = document.createElement('div');
		wrap.className = 'table-scroll';
		wrap.appendChild(table);
		box.appendChild(wrap);
	}

	/** The rows of one record: the summary row, then its detail row when it has any. */
	function stopRows(K, rec, hub) {
		var cell = K.cell;
		var tr = document.createElement('tr');
		tr.className = 'stops-row';
		if (rec.kind === 'end') {
			var t = cell('td', 'End of session' + (rec.lap ? ' · lap ' + rec.lap + ' so far' : ''));
			t.colSpan = 8;
			tr.appendChild(t);
			tr.className += ' stops-end';
			var d0 = detailRow(K, rec, hub, 'end');
			d0.hidden = false;
			return [tr, d0];
		}
		var detail = detailRow(K, rec, hub, rec.lapId);
		var no = cell('td', '');
		if (detail) {
			var b = cell('button', openStops[rec.lapId] ? '▾' : '▸');
			b.type = 'button';
			b.className = 'stops-toggle';
			b.setAttribute('aria-expanded', openStops[rec.lapId] ? 'true' : 'false');
			b.title = 'Show readings and notes';
			b.addEventListener('click', function () { toggle(tr, detail, b, rec.lapId); });
			no.appendChild(b);
			tr.addEventListener('click', function (e) { if (!e.target.closest('a, button')) { toggle(tr, detail, b, rec.lapId); } });
			tr.classList.add('stops-openable');
		}
		no.appendChild(document.createTextNode(String(rec.no)));
		tr.appendChild(no);

		var lapTd = cell('td', '');
		lapTd.appendChild(window.RWGoto.link(hub, rec.lap, 'Show lap ' + rec.lap + ' in the Lap list', { window: 'laps', lap: rec.lapId }));
		tr.appendChild(lapTd);

		var dTd = cell('td', '');
		var inN = K.driverNames[rec.driverIn] || '';
		var outN = K.driverNames[rec.driverOut] || '';
		var driverLink = function (name) { return window.RWGoto.link(hub, name, 'Open ' + name + ' in the Driver report', { window: 'driver-report' }); };
		if (inN) { dTd.appendChild(driverLink(inN)); }
		if (outN && outN !== inN) { dTd.appendChild(document.createTextNode(inN ? ' → ' : '')); dTd.appendChild(driverLink(outN)); }
		if (!inN && !outN) { dTd.textContent = '—'; }
		tr.appendChild(dTd);

		var flag = cell('td', rec.flag.caution ? 'Caution' : 'Green', rec.flag.caution ? 'stops-caution' : '');
		flag.title = 'Flag code ' + rec.flag.raw;
		tr.appendChild(flag);

		tr.appendChild(timeCell(K, rec.totalS, rec.totalWhy));
		tr.appendChild(timeCell(K, rec.stationaryS, rec.stationaryWhy));

		var fuel = cell('td', '—', 'num');
		if (rec.fuel) {
			var approx = rec.fuel.basis === 'assumed' || rec.fuel.basis === 'plugged';
			fuel.textContent = (approx ? '~' : '') + K.fuel(rec.fuel.litres) + ' ' + K.U.fuel;
			fuel.title = FUEL_TIPS[rec.fuel.basis];
		} else {
			fuel.title = 'No fuel figure for this stop';
		}
		tr.appendChild(fuel);

		var tires = cell('td', '');
		if (rec.tires) {
			var set = K.setLabel(rec.tires.setId, Object.assign({}, rec.tires.before, rec.tires.fitted));
			tires.appendChild(document.createTextNode(rec.tires.all ? '4 new' : rec.tires.corners.join(' ') + ' new'));
			if (set) {
				tires.appendChild(document.createTextNode(' · '));
				tires.appendChild(window.RWGoto.link(hub, set, 'Show ' + set + ' in Tire pressures', { window: 'pressures', set: rec.tires.setId }));
			}
		} else {
			tires.textContent = '—';
			tires.title = 'No tires changed at this stop';
		}
		tr.appendChild(tires);
		return detail ? [tr, detail] : [tr];
	}

	function timeCell(K, s, why) {
		var td = K.cell('td', s === null ? '—' : stopClock(s), 'num');
		if (s === null) { td.title = why; }
		return td;
	}

	function toggle(tr, detail, b, key) {
		var on = detail.hidden;
		detail.hidden = !on;
		openStops[key] = on;
		b.textContent = on ? '▾' : '▸';
		b.setAttribute('aria-expanded', on ? 'true' : 'false');
	}

	/** The expanded part of a stop: end-of-run readings, the fitted set's cold readings, setup changes, notes. Null when none. */
	function detailRow(K, rec, hub, key) {
		var parts = [];
		if (rec.end) {
			var h = document.createElement('div');
			h.className = 'stops-readings';
			h.appendChild(endReadingsTable(K, rec.end));
			h.appendChild(window.RWGoto.link(hub, 'Tire pressures', 'Open the Tire pressures window', { window: 'pressures' }));
			parts.push(h);
		}
		if (rec.cold) { parts.push(coldReadingsTable(K, rec.cold)); }
		var lines = (rec.setup ? String(rec.setup).split('\n') : []).map(function (x) { return x.trim(); }).filter(Boolean);
		if (lines.length) {
			var ul = document.createElement('ul');
			ul.className = 'stops-setup';
			lines.forEach(function (line) { ul.appendChild(K.cell('li', line)); });
			parts.push(ul);
		}
		(rec.notes || []).forEach(function (n) { parts.push(K.cell('p', n, 'stops-note')); });
		if (!parts.length) { return null; }
		var tr = document.createElement('tr');
		tr.className = 'stops-detail';
		tr.hidden = !openStops[key];
		var td = K.cell('td', '');
		td.colSpan = 8;
		parts.forEach(function (p) { td.appendChild(p); });
		tr.appendChild(td);
		return tr;
	}

	/** Cold readings of the fitted set (kept on the pit lap by older sheets and the stop form). */
	function coldReadingsTable(K, readings) {
		var cell = K.cell, U = K.U;
		var t = document.createElement('table');
		t.className = 'grid readings-view';
		var h = document.createElement('tr');
		['', U.pressure, 'In °' + U.temp, 'Mid °' + U.temp, 'Out °' + U.temp].forEach(function (x) { h.appendChild(cell('th', x)); });
		t.appendChild(h);
		K.TI.positions.forEach(function (pos) {
			var x = readings[pos];
			if (!x) { return; }
			var tr = document.createElement('tr');
			[pos, K.pOut(x.kpa), K.tOut(x.in_c), K.tOut(x.mid_c), K.tOut(x.out_c)].forEach(function (val, i) { tr.appendChild(cell('td', val, i ? 'num' : '')); });
			t.appendChild(tr);
		});
		return t;
	}

	/** End-of-run readings per corner: only the columns something was typed in. */
	function endReadingsTable(K, end) {
		var cell = K.cell, U = K.U, pOut = K.pOut, tOut = K.tOut, TI = K.TI;
		var hot = end.hot || {}, bled = end.bled || {}, br = end.brakes || {};
		var avg = function (x) {
			if (x.avg_c !== undefined && x.avg_c !== null) { return x.avg_c; }
			var v = [x.in_c, x.mid_c, x.out_c].filter(function (y) { return y !== undefined && y !== null; });
			return v.length ? v.reduce(function (a, b) { return a + b; }, 0) / v.length : null;
		};
		var cols = [
			['Hot ' + U.pressure, function (pos) { return hot[pos] && hot[pos].kpa !== undefined ? pOut(hot[pos].kpa) : ''; }],
			['Bled to', function (pos) { return bled[pos] !== undefined ? pOut(bled[pos]) : ''; }],
			['In / Mid / Out °' + U.temp, function (pos) { var x = hot[pos] || {}; return [x.in_c, x.mid_c, x.out_c].some(function (y) { return y !== undefined && y !== null; }) ? [x.in_c, x.mid_c, x.out_c].map(function (y) { return y === undefined || y === null ? '–' : tOut(y); }).join(' / ') : ''; }],
			['Avg °' + U.temp, function (pos) { var a = hot[pos] ? avg(hot[pos]) : null; return a === null ? '' : tOut(a); }],
			['Disc / Caliper °' + U.temp, function (pos) { var b = br[pos] || {}; return b.disc_c !== undefined || b.caliper_c !== undefined ? [b.disc_c, b.caliper_c].map(function (y) { return y === undefined || y === null ? '–' : tOut(y); }).join(' / ') : ''; }]
		].filter(function (c) { return TI.positions.some(function (pos) { return c[1](pos) !== ''; }); });
		var t = document.createElement('table');
		t.className = 'grid readings-view';
		var h = document.createElement('tr');
		h.appendChild(cell('th', ''));
		cols.forEach(function (c) { h.appendChild(cell('th', c[0], 'num')); });
		t.appendChild(h);
		TI.positions.forEach(function (pos) {
			var vals = cols.map(function (c) { return c[1](pos); });
			if (vals.every(function (v) { return v === ''; })) { return; }
			var tr = document.createElement('tr');
			tr.appendChild(cell('td', pos));
			vals.forEach(function (v) { tr.appendChild(cell('td', v, 'num')); });
			t.appendChild(tr);
		});
		var wrap = document.createElement('div');
		wrap.className = 'table-scroll';
		wrap.appendChild(t);
		return wrap;
	}

	sheetWindow({ id: 'stops', title: 'Stops', start: function (el, hub) { window.RWGoto.attach(hub); } }, drawStops);

	// ── Flags & incidents (race control's flags, via telemetry) ─────────────

	var timeFmts = {};
	function flagTimeFmt(zone) {
		if (timeFmts[zone]) { return timeFmts[zone]; }
		var opts = { hour: 'numeric', minute: '2-digit', second: '2-digit' };
		try {
			timeFmts[zone] = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: zone || undefined }, opts));
		} catch (e) {
			timeFmts[zone] = new Intl.DateTimeFormat('en-US', opts);   // a zone this browser doesn't know: its own
		}
		return timeFmts[zone];
	}

	function flagsUntil(v) { return v.kit.flagsUntil(v.telemetry, Date.now() + (v.clockOffset || 0)); }

	function drawFlags(el, v) {
		var K = v.kit, cell = K.cell, clockLen = K.clockLen;
		var incidents = (v.telemetry && v.telemetry.incidents) || [];
		el.hidden = !incidents.length;
		if (!incidents.length) { return; }
		var now = flagsUntil(v);
		// Totals per kind of caution, for the line above the table.
		var totals = {};
		var order = [];
		incidents.forEach(function (i) {
			if (i.scope !== 'track') { return; }
			var key = i.label;
			if (!totals[key]) { totals[key] = { n: 0, ms: 0, level: i.level }; order.push(key); }
			totals[key].n += 1;
			totals[key].ms += (i.end_ms || now) - i.start_ms;
		});
		var sum = el.querySelector('#flag-summary');
		sum.textContent = '';
		order.forEach(function (k) {
			var chip = cell('span', null, 'fchip fchip-' + totals[k].level);
			chip.appendChild(cell('b', totals[k].n + '×'));
			chip.appendChild(document.createTextNode(' ' + k + ' · ' + clockLen(totals[k].ms)));
			sum.appendChild(chip);
		});
		var body = el.querySelector('#flag-rows');
		body.textContent = '';
		var fmt = flagTimeFmt(v.boot.zone);
		incidents.forEach(function (i) {
			var tr = document.createElement('tr');
			if (i.end_ms === null) { tr.className = 'ongoing'; }
			tr.appendChild(cell('td', fmt.format(new Date(i.start_ms)), 'num'));
			var what = cell('td');
			what.appendChild(cell('span', i.label, 'fchip fchip-' + i.level));
			if (i.scope !== 'track') { what.appendChild(cell('span', i.scope === 'car' || /speeding/.test(i.state) ? ' our car' : (i.scope === 'local' ? ' flag station' : ' flag receiver'), 'muted')); }
			tr.appendChild(what);
			var len = cell('td', i.end_ms ? clockLen(i.end_ms - i.start_ms) : clockLen(now - Number(i.start_ms)), 'num');
			if (i.end_ms === null) { len.setAttribute('data-since', i.start_ms); }
			tr.appendChild(len);
			tr.appendChild(cell('td', i.laps ? (i.laps[0] === i.laps[1] ? 'lap ' + i.laps[0] : 'laps ' + i.laps[0] + '–' + i.laps[1]) : '', 'num'));
			body.appendChild(tr);
		});
	}

	// Ongoing flags count up every second between polls.
	var flagTimer = null;
	sheetWindow({
		id: 'flags', title: 'Flags & incidents',
		start: function (el, hub) {
			flagTimer = setInterval(function () {
				var v = hub.get('sheet');
				if (!v) { return; }
				var until = flagsUntil(v);
				Array.prototype.forEach.call(el.querySelectorAll('[data-since]'), function (x) {
					x.textContent = v.kit.clockLen(until - Number(x.getAttribute('data-since')));
				});
			}, 1000);
		},
		stop: function () { clearInterval(flagTimer); flagTimer = null; }
	}, drawFlags);

	// ── Stats: per driver and overall, from laps actually run ───────────────

	function drawStats(el, v) {
		var K = v.kit, cell = K.cell, U = K.U, st = v.stats;
		var body = el.querySelector('#stats-body');
		if (!body || !st) { return; }
		body.textContent = '';
		var line = function (name, d, cls) {
			var tr = document.createElement('tr');
			if (cls) { tr.className = cls; }
			[
				[name, ''],
				[d.laps, 'num'],
				[K.fmtClock(d.driveMs), 'num'],
				[K.fmtClock(d.longestMs), 'num'],
				[K.fmtClock(d.currentMs), 'num'],
				[K.fmt(d.bestMs), 'num'],
				[K.fmt(d.avgGreenMs), 'num'],
				[d.fuelPerLap === null ? '' : (d.fuelPerLap / U.litresPerUnit).toFixed(2), 'num'],
				[d.fuelLaps || '', 'num']
			].forEach(function (c) { tr.appendChild(cell('td', c[0], c[1])); });
			body.appendChild(tr);
		};
		st.drivers.forEach(function (d) { line(d.driverId ? (K.driverNames[d.driverId] || 'Driver') : 'No driver', d); });
		if (st.drivers.length) {
			line('All drivers', st.overall, 'total');
		}
		el.querySelector('#stats-empty').hidden = st.drivers.length > 0;
	}

	sheetWindow({ id: 'stats', title: 'Stats' }, drawStats);

	// ── Plan numbers (before the race) ──────────────────────────────────────

	/**
	 * One figure of the plan: the value (an optional small note after it), its label, and under them the plan
	 * settings that decide it as links to where each is edited (PlanInputs.linksFor).
	 */
	function planFigure(box, K, figure, label, value, note, plan, links0) {
		var div = document.createElement('div');
		div.className = 'plan-fig';
		var val = K.cell('span', value === '' || value === null || value === undefined ? '—' : value, 'val');
		if (note) { val.appendChild(K.cell('small', note)); }
		div.appendChild(val);
		div.appendChild(K.cell('span', label, 'lbl'));
		var links = window.PlanInputs.linksFor(figure, plan, links0);
		if (links.length) {
			var by = document.createElement('span');
			by.className = 'plan-setby';
			by.appendChild(document.createTextNode('set by: '));
			links.forEach(function (l, k) {
				if (k) { by.appendChild(document.createTextNode(' · ')); }
				var name = l.key === 'rate' ? l.label.replace('fuel/lap', K.U.fuel + '/lap') : l.label;
				by.appendChild(window.RWGoto.page(l.href, name, 'Change ' + name + ' in its settings'));
			});
			div.appendChild(by);
		}
		box.appendChild(div);
	}

	function drawPlan(el, v) {
		var box = el.querySelector('#plan-summary');
		if (!box || !v.summary) { return; }
		var K = v.kit, U = K.U, n1 = K.n1, p = v.summary.plan;
		var links = v.boot && v.boot.links ? v.boot.links : null;
		var add = function (figure, label, value, note) { planFigure(box, K, figure, label, value, note, v.plan, links); };
		box.textContent = '';
		box.classList.add('plan-figures');
		add('lapsPerTank', 'Laps per tank', n1(p.lapsPerTank));
		add('timePerTank', 'Time per tank', K.fmtClock(p.timePerTankMs));
		add('totalLaps', 'Est. total laps', n1(p.totalLaps));
		add('totalFuel', 'Est. total fuel ' + U.fuel, K.fuel(p.totalFuel));
		add('distance', 'Est. distance ' + U.distance, p.totalKm === null ? '' : (p.totalKm / U.kmPerUnit).toFixed(1));
		add('refuelRate', 'Refuel ' + U.fuel + '/s', p.refuelRate === null ? '' : (p.refuelRate / U.litresPerUnit).toFixed(3));
		add('fuelStops', 'Fuel stops', p.fuelStops === null ? '' : String(p.fuelStops), p.fuelStops === null ? '' : '(' + n1(p.extraTanks) + ' tanks)');
		add('plannedStops', 'Planned stops', p.plannedStops);
		add('fullFill', 'Full fill', p.fullFillMs === null ? '' : n1(p.fullFillMs / 1000) + 's');
		if (v.plan.fueling === 'jugs') {
			var src = { plan: 'plan setting', measured: 'measured at the latest stop', 'default': 'default, until a stop is weighed' }[v.summary.jugFillSource];
			add('jug', 'Fuel per jug ' + U.fuel + ' · ' + src, K.fuel(v.summary.jugFill));
		}
	}

	sheetWindow({ id: 'plan-numbers', title: 'Plan numbers', modes: ['race'] }, drawPlan);

	// ── Driver fuel rates: the suggested L/lap from dash readings ──────────
	// Marked as a suggestion; "use" fills the driver's box in the rates form
	// (saved only when the crew saves it).

	function droppedNote(s) {
		return s.dropped ? ' (' + s.dropped + ' sample' + (s.dropped === 1 ? '' : 's') + ' over 6 laps left out)' : '';
	}
	function suggestCell(el, K, who, d, cond, rateKey) {
		var cell = K.cell, U = K.U;
		var td = cell('td', '', 'num suggest');
		var s = d.suggest && d.suggest[cond];
		if (!s || s.rate === null) {
			td.textContent = '—';
			td.title = s ? 'No suggestion yet: ' + s.missing + droppedNote(s) : '';
			return td;
		}
		td.title = 'Suggested from dash readings, not applied: ' + s.samples.map(function (x) {
			return 'laps ' + x.from + '–' + x.to + ': ' + K.fuel(x.litres) + ' ' + U.fuel + ' over ' + x.laps + ' lap' + (x.laps === 1 ? '' : 's');
		}).join('; ') + droppedNote(s);
		td.appendChild(cell('span', (s.rate / U.litresPerUnit).toFixed(2)));
		if (s.check) {
			var chk = cell('span', 'check', 'suggest-check');
			chk.title = 'More than 20% from the ' + (cond === 'green' ? 'measured ' + U.fuel + '/lap for this driver' : 'plan’s yellow rate') + ': check the readings before using it.';
			td.appendChild(chk);
		}
		var input = el.querySelector('input[name="rate[' + who.rates_key + '][' + rateKey + ']"]');
		if (input) {
			var use = cell('button', 'use', 'suggest-use');
			use.type = 'button';
			use.title = 'Put this in the driver’s ' + cond + ' rate box (Save rates applies it)';
			use.addEventListener('click', function () {
				input.value = (s.rate / U.litresPerUnit).toFixed(3);
				input.dispatchEvent(new Event('input', { bubbles: true }));
				el.open = true;
				input.focus();
			});
			td.appendChild(use);
		}
		return td;
	}

	function drawSuggestions(el, v) {
		if (!v.stats) { return; }
		v.stats.drivers.forEach(function (d) {
			var who = (v.boot.drivers || []).filter(function (x) { return x.id === d.driverId; })[0];
			var tr = who && who.rates_key ? el.querySelector('tr[data-rates-key="' + who.rates_key + '"]') : null;
			if (!tr) { return; }
			[['green', 'green'], ['yellow', 'caution']].forEach(function (c) {
				var old = tr.querySelector('td[data-suggest="' + c[1] + '"]');
				if (!old) { return; }
				var td = suggestCell(el, v.kit, who, d, c[0], c[1]);
				td.setAttribute('data-suggest', c[1]);
				old.replaceWith(td);
			});
		});
	}

	sheetWindow({ id: 'driver-rates', title: 'Driver fuel rates', entry: true }, drawSuggestions);
})();
