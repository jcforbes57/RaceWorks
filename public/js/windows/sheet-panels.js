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
				if (view.safely) { view.safely(def.title.toLowerCase(), function () { draw(el, view); }); } else { draw(el, view); }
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
	// Every stop with something recorded, and the end of the session once it
	// has readings. A stop shows what was done on the pit lap (tires fitted,
	// setup changes, and readings from before runs had their own records) and
	// the end-of-run readings of the run that stop ended: hot pressure, bled
	// to, tire and brake temperatures, as typed in the Tire pressures panel or
	// the run panel. Those live on the run's record (view.runs), not on the
	// lap, so they're looked up by the run.

	function runRecord(runs, run) {
		var key = run.afterLapId || null;
		for (var i = 0; i < runs.length; i++) {
			if ((runs[i].after_lap_id || null) === key) { return runs[i].data || {}; }
		}
		return null;
	}

	function drawStops(el, v) {
		var box = el.querySelector('#stops-list');
		if (!box) { return; }
		var K = v.kit;
		box.textContent = '';
		var runs = (v.summary && v.summary.runs) || [];
		var runEndingAt = {};
		var openRun = null;
		runs.forEach(function (run) { if (run.endLapId) { runEndingAt[run.endLapId] = run; } else { openRun = run; } });
		v.rows.forEach(function (r) {
			if (!r.isPit || r.predicted) { return; }
			var run = runEndingAt[r.id];
			var end = run ? ((runRecord(v.runs, run) || {}).end || {}) : {};
			var item = stopItem(K, 'Stop ' + r.stopNo + ' · lap ' + r.label + (K.driverNames[r.driver_person_id] ? ' · ' + K.driverNames[r.driver_person_id] : ''), r.stop_data, end, r.tires);
			if (item) { box.appendChild(item); }
		});
		if (openRun) {
			var end = (runRecord(v.runs, openRun) || {}).end || {};
			var item = stopItem(K, 'End of session' + (openRun.lastLabel ? ' · lap ' + openRun.lastLabel + ' so far' : ''), null, end, null);
			if (item) { box.appendChild(item); }
		}
		el.hidden = !box.childElementCount;
	}

	/** One entry of the stops log, or null when nothing was recorded. */
	function stopItem(K, title, st, end, tiresBefore) {
		var cell = K.cell, U = K.U;
		st = st || {};
		var hasEnd = ['hot', 'bled', 'brakes'].some(function (k) { return end[k] && Object.keys(end[k]).length; });
		if (!st.tires && !st.readings && !st.setup && !hasEnd) { return null; }
		var item = document.createElement('div');
		item.className = 'stop-item';
		item.appendChild(cell('h3', title));
		if (st.tires) {
			item.appendChild(cell('p', 'Fitted ' + K.setLabel(st.tire_set_id, Object.assign({}, tiresBefore, st.tires)) + ': ' + K.tiresTitle(Object.assign({}, tiresBefore, st.tires))));
		}
		if (hasEnd) { item.appendChild(endReadingsTable(K, end)); }
		if (st.readings) {
			// Readings kept on the pit lap by older sheets.
			var t = document.createElement('table');
			t.className = 'grid readings-view';
			var h = document.createElement('tr');
			['', U.pressure, 'In °' + U.temp, 'Mid °' + U.temp, 'Out °' + U.temp].forEach(function (x) { h.appendChild(cell('th', x)); });
			t.appendChild(h);
			K.TI.positions.forEach(function (pos) {
				var x = st.readings[pos];
				if (!x) { return; }
				var tr = document.createElement('tr');
				[pos, K.pOut(x.kpa), K.tOut(x.in_c), K.tOut(x.mid_c), K.tOut(x.out_c)].forEach(function (val, i) { tr.appendChild(cell('td', val, i ? 'num' : '')); });
				t.appendChild(tr);
			});
			item.appendChild(t);
		}
		if (st.setup) {
			var ul = document.createElement('ul');
			ul.className = 'setup-changes';
			st.setup.split('\n').forEach(function (line) { if (line.trim()) { ul.appendChild(cell('li', line.trim())); } });
			item.appendChild(ul);
		}
		return item;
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

	sheetWindow({ id: 'stops', title: 'Stops' }, drawStops);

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

	function drawPlan(el, v) {
		var box = el.querySelector('#plan-summary');
		if (!box || !v.summary) { return; }
		var K = v.kit, U = K.U, n1 = K.n1, p = v.summary.plan, cellOf = K.readoutCell;
		box.textContent = '';
		cellOf(box, 'Laps per tank', n1(p.lapsPerTank));
		cellOf(box, 'Time per tank', K.fmtClock(p.timePerTankMs));
		cellOf(box, 'Est. total laps', n1(p.totalLaps));
		cellOf(box, 'Est. total fuel ' + U.fuel, K.fuel(p.totalFuel));
		cellOf(box, 'Est. distance ' + U.distance, p.totalKm === null ? '' : (p.totalKm / U.kmPerUnit).toFixed(1));
		cellOf(box, 'Refuel ' + U.fuel + '/s', p.refuelRate === null ? '' : (p.refuelRate / U.litresPerUnit).toFixed(3));
		cellOf(box, 'Fuel stops', p.fuelStops === null ? '' : p.fuelStops + ' (' + n1(p.extraTanks) + ' tanks)');
		cellOf(box, 'Planned stops', p.plannedStops);
		cellOf(box, 'Full fill', p.fullFillMs === null ? '' : n1(p.fullFillMs / 1000) + 's');
		if (v.plan.fueling === 'jugs') {
			var src = { plan: 'plan setting', measured: 'measured at the latest stop', 'default': 'default, until a stop is weighed' }[v.summary.jugFillSource];
			cellOf(box, 'Fuel per jug ' + U.fuel + ' · ' + src, K.fuel(v.summary.jugFill));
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
