/*
 * sheet-layout.js: which parts of the run sheet this person sees.
 *
 * A layout is a preset (Focused, Dense) or a custom set of show/hide choices
 * for the header boxes, the timeline and lap clock, the panels below the lap
 * table and the lap table's columns. It is saved to the login (GET/POST
 * /me/prefs/sheet-layout, src/UserPrefs.php) so it follows the person across
 * devices. Hiding is CSS only (one generated <style>), so every box, panel and
 * column still draws and updates, and the entry form and the inline editors
 * keep working; strategy.js asks visibleKeys() for the cells Tab may visit.
 *
 * The presets are the PRESETS object below: edit the lists to change them.
 * The Gaps box (class position, gap ahead and behind, trend) reads the live
 * Race Monitor session that field-timing.js keeps (window.RWField): no second
 * socket. The pure parts are tested by `node tests/sheet-layout.test.js`.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWLayout = factory();
	}
})(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	// ── What can be shown or hidden ─────────────────────────────────────────
	// [key, label, CSS selector of what hides]
	var BOXES = [
		['race', 'Race', '#readout > .pn.race'],
		['stops', 'Stops', '#readout > .pn.stops'],
		['fuel', 'Fuel', '#readout > .pn.fuel'],
		['drv', 'Driver', '#readout > .pn.drv'],
		['pace', 'Pace', '#readout > .pn.pace'],
		['gaps', 'Gaps', '#readout > .pn.gaps']
	];
	var TOGGLES = [
		['timeline', 'Timeline', '#race-bar'],
		['lapClock', 'Lap clock line', '#lap-clock']
	];
	// Choices that change how something draws rather than hiding it, so they add no CSS.
	var BEHAVIOURS = [
		['lapSectors', 'Lap timeline sectors']
	];
	var PANELS = [
		['fuelPlan', 'Fuel plan', '#fuel-plan'],
		['pressures', 'Tire pressures', '#tire-pressures'],
		['stopsLog', 'Stops', '#stops-log'],
		['field', 'Field (live timing)', '#field-timing'],
		['raceControl', 'Race control', '#race-control'],
		['flags', 'Flags & incidents', '#flag-log'],
		['stats', 'Stats', '.race-stats'],
		// The other plan-details panels have their own entries.
		['planNumbers', 'Plan numbers', 'details.plan-details:not(#driver-rates):not(.strategy-panel):not(.rivals-panel):not(#track-map)'],
		['driverRates', 'Driver fuel rates', '#driver-rates'],
		['strategy', 'Strategy', '#strategy-panel'],
		// Rivals is its own panel, or a section inside Strategy (#strategy-rivals and its heading) when that panel is on the page.
		['rivals', 'Rivals', '.rivals-panel, #strategy-rivals-h, #strategy-rivals'],
		['trackMap', 'Track map', '#track-map']
	];
	// The keys of strategy.js's COL table, in table order.
	var COLUMNS = [
		['lap', 'Lap'], ['incl', 'Incl.'], ['driver', 'Driver'], ['flag', 'Flag'], ['lapTime', 'Lap time'], ['deltaBest', 'Δ best'],
		['sinceStop', 'Since stop'], ['added', 'Added'], ['fuelLeft', 'Fuel left'], ['usedEst', 'Used est'], ['usedDash', 'Used dash'],
		['lapsToRes', 'Laps to res.'], ['timeToRes', 'Time to res.'], ['jugsToFull', 'Jugs to full'], ['secsToFull', 'Secs to full'],
		['avgGreen', 'Avg green'], ['elapsed', 'Elapsed'], ['timeLeft', 'Time left'], ['lapsToGo', 'Laps to go'], ['maxLaps', 'Max laps'],
		['stopsLeft', 'Stops left'], ['jugsToEnd', 'Jugs to end'], ['stint', 'Stint'], ['tires', 'Tires'], ['stop', 'Stop'], ['notes', 'Notes']
	];

	function keys(list) { return list.map(function (x) { return x[0]; }); }

	// ── The presets: the lists are what is SHOWN ────────────────────────────
	var PRESETS = {
		dense: {
			label: 'Dense',
			boxes: keys(BOXES), timeline: true, lapClock: true, lapSectors: true, panels: keys(PANELS), columns: keys(COLUMNS)
		},
		focused: {
			label: 'Focused',
			boxes: ['race', 'stops', 'fuel', 'drv'], timeline: true, lapClock: true, lapSectors: true, panels: ['strategy'],
			columns: ['lap', 'driver', 'flag', 'lapTime', 'fuelLeft', 'lapsToRes', 'notes']
		}
	};
	var DEFAULT_PRESET = 'dense';

	function mapOf(allKeys, shown) {
		var out = {};
		allKeys.forEach(function (k) { out[k] = shown.indexOf(k) >= 0; });
		return out;
	}
	function expand(p) {
		return {
			boxes: mapOf(keys(BOXES), p.boxes), timeline: !!p.timeline, lapClock: !!p.lapClock, lapSectors: p.lapSectors !== false,
			panels: mapOf(keys(PANELS), p.panels), columns: mapOf(keys(COLUMNS), p.columns)
		};
	}
	function overlay(base, saved) {
		['boxes', 'panels', 'columns'].forEach(function (g) {
			var m = saved && saved[g];
			if (!m || typeof m !== 'object') { return; }
			Object.keys(base[g]).forEach(function (k) { if (typeof m[k] === 'boolean') { base[g][k] = m[k]; } });
		});
		['timeline', 'lapClock', 'lapSectors'].forEach(function (k) { if (saved && typeof saved[k] === 'boolean') { base[k] = saved[k]; } });
		return base;
	}

	/**
	 * What to show for a saved layout (or null: none saved). preset says which
	 * set it is: a named one, or 'custom' (the Dense set with the saved
	 * choices over it). With nothing saved every device gets Dense, the sheet
	 * as it always was.
	 */
	function resolve(saved) {
		var name;
		if (saved && typeof saved === 'object') {
			name = saved.preset === 'custom' || PRESETS[saved.preset] ? saved.preset : DEFAULT_PRESET;
		} else {
			name = DEFAULT_PRESET;
		}
		var vis = expand(PRESETS[name === 'custom' ? DEFAULT_PRESET : name]);
		if (name === 'custom') { overlay(vis, saved); }
		vis.preset = name;
		return vis;
	}

	/** The document to save for a visibility: just the name for a preset, everything for custom. */
	function toSaved(vis) {
		if (vis.preset !== 'custom') { return { preset: vis.preset }; }
		return { preset: 'custom', boxes: vis.boxes, timeline: vis.timeline, lapClock: vis.lapClock, lapSectors: vis.lapSectors, panels: vis.panels, columns: vis.columns };
	}

	/** One choice changed: the result is a custom layout. group is boxes, panels, columns, or 'flag' for timeline/lapClock. */
	function toggle(vis, group, key, on) {
		var out = JSON.parse(JSON.stringify(vis));
		out.preset = 'custom';
		if (group === 'flag') { out[key] = !!on; } else if (out[group] && key in out[group]) { out[group][key] = !!on; }
		return out;
	}

	/** Choosing "Custom" keeps what is on screen now and lets it be edited. */
	function asCustom(vis) {
		var out = JSON.parse(JSON.stringify(vis));
		out.preset = 'custom';
		return out;
	}

	/** A column with a key is hidden when its choice is false; other columns (logger channels) always show. */
	function columnShown(vis, key) { return !key || vis.columns[key] !== false; }

	/** The keys Tab may visit: those whose column is showing. */
	function visibleKeys(vis, columnKeys) {
		return columnKeys.map(function (k) { return k && !columnShown(vis, k) ? null : k; });
	}

	function hiddenSelectors(vis) {
		var out = [];
		BOXES.forEach(function (b) { if (!vis.boxes[b[0]]) { out.push(b[2]); } });
		TOGGLES.forEach(function (t) { if (!vis[t[0]]) { out.push(t[2]); } });
		PANELS.forEach(function (p) { if (!vis.panels[p[0]]) { out.push(p[2]); } });
		COLUMNS.forEach(function (c) {
			if (vis.columns[c[0]] === false) { out.push('#sheet th[data-col="' + c[0] + '"]', '#sheet td[data-col="' + c[0] + '"]'); }
		});
		return out;
	}
	function cssFor(vis) {
		var sel = hiddenSelectors(vis);
		return sel.length ? sel.join(',\n') + ' { display: none !important; }' : '';
	}

	// The readout grid's column weights, per box, so the boxes left share the row as the full set did.
	var WEIGHTS = { race: 1, stops: 1.3, fuel: 1.15, drv: 0.9, gaps: 1.1, pace: 1 };
	/** grid-template-columns for the boxes that are showing, or '' when there are none. */
	function gridFor(vis, present) {
		var cols = present.filter(function (k) { return vis.boxes[k]; }).map(function (k) { return 'minmax(0, ' + (WEIGHTS[k] || 1) + 'fr)'; });
		return cols.join(' ');
	}

	// ── The Gaps box: from the live session ─────────────────────────────────
	var TREND_MIN_MS = 50;   // under this a gap is neither closing nor growing

	function secs(ms) { return (Math.abs(ms) / 1000).toFixed(1); }

	function sideParts(x, isAhead, measured) {
		if (!x || !x.car) { return null; }
		var gapText = x.lapsApart ? Math.abs(x.lapsApart) + (Math.abs(x.lapsApart) === 1 ? ' lap' : ' laps') : (x.gapMs === null || x.gapMs === undefined ? '—' : secs(x.gapMs) + ' s');
		var trend = null;
		if (typeof x.closing === 'number' && !x.lapsApart) {
			var change = -x.closing;   // the gap's change per lap: negative when it is shrinking
			if (Math.abs(x.closing) < TREND_MIN_MS) {
				trend = { dir: 'steady', perLapMs: 0, text: 'steady', tone: '', laps: measured };
			} else {
				var closing = x.closing > 0;
				trend = {
					dir: closing ? 'closing' : 'away',
					perLapMs: Math.round(change),
					text: (closing ? 'closing ' : 'away ') + (change > 0 ? '+' : '−') + secs(change) + ' s/lap',
					// Closing on the car ahead is good; the car behind closing on us is not.
					tone: closing === isAhead ? 'good' : 'bad',
					laps: measured
				};
			}
		}
		return { number: String(x.car.number), name: x.car.name || '', gapText: gapText, lapsApart: x.lapsApart || 0, gapMs: x.gapMs, trend: trend };
	}

	/**
	 * What the Gaps box says, from RMonitor (R), the field-timing read-out
	 * ({ session, car, live, stale }) and nothing else. Never throws: anything
	 * missing or odd is { state: 'none' }.
	 */
	function gapsParts(R, info) {
		try {
			if (!R || !info || !info.live || !info.session || !info.car) { return { state: 'none', text: 'No live timing' }; }
			var a = R.around(info.session, info.car);
			if (!a) { return { state: 'none', text: 'No live timing' }; }
			var measured = function (x) {
				var t = x && x.car ? R.trend(a.us, x.car) : null;
				return t ? t.lapsMeasured : 0;
			};
			return {
				state: 'live', stale: !!info.stale, position: a.classPosition, size: a.classSize,
				ahead: sideParts(a.ahead, true, measured(a.ahead)), behind: sideParts(a.behind, false, measured(a.behind))
			};
		} catch (e) {
			return { state: 'none', text: 'No live timing' };
		}
	}

	var api = {
		BOXES: BOXES, TOGGLES: TOGGLES, BEHAVIOURS: BEHAVIOURS, PANELS: PANELS, COLUMNS: COLUMNS, PRESETS: PRESETS,
		resolve: resolve, toSaved: toSaved, toggle: toggle, asCustom: asCustom, columnShown: columnShown, visibleKeys: visibleKeys,
		hiddenSelectors: hiddenSelectors, cssFor: cssFor, gridFor: gridFor, gapsParts: gapsParts
	};

	// ── In the page ─────────────────────────────────────────────────────────
	if (typeof document === 'undefined' || !document.getElementById) { return api; }

	var SAVE_URL = '/me/prefs/sheet-layout';
	var SAVE_DELAY_MS = 800;
	var RETRY_MS = 10000;
	var bootEl = document.getElementById('strategy-boot');
	var saved = null;
	try { saved = bootEl ? (JSON.parse(bootEl.textContent).layout || null) : null; } catch (e) { saved = null; }
	var vis = resolve(saved);
	var pageColumns = null;   // [[key, label]] the lap table has now (strategy.js)
	var styleEl = null;
	var saveTimer = null;
	var statusText = '';

	function $(id) { return document.getElementById(id); }

	function applyStyle() {
		if (!styleEl) {
			styleEl = document.createElement('style');
			styleEl.id = 'layout-css';
			document.head.appendChild(styleEl);
		}
		styleEl.textContent = cssFor(vis);
		var root = document.documentElement;
		root.classList.remove('lay-focused', 'lay-dense', 'lay-custom');
		root.classList.add('lay-' + vis.preset);
		fit($('readout'));
		pauseHidden();
	}

	// These panels (<details>) work only while open, and display:none doesn't close them: close one while it is hidden,
	// and reopen it when shown again if it was open before. Rivals is drawn later by its own script, so this runs again every few seconds.
	var PAUSABLE = [['trackMap', '#track-map'], ['strategy', '#strategy-panel'], ['rivals', '.rivals-panel']];
	function pauseHidden() {
		PAUSABLE.forEach(function (p) {
			Array.prototype.forEach.call(document.querySelectorAll(p[1]), function (el) {
				if (el.tagName !== 'DETAILS') { return; }
				if (!vis.panels[p[0]]) {
					if (el.open) { el.dataset.layClosed = '1'; el.open = false; }
				} else if (el.dataset.layClosed) {
					delete el.dataset.layClosed;
					el.open = true;
				}
			});
		});
	}
	setInterval(pauseHidden, 3000);

	/** Size the readout's columns to the boxes showing (the CSS reads --lay-cols). */
	function fit(readout) {
		if (!readout) { return; }
		var present = [];
		Array.prototype.forEach.call(readout.children, function (el) {
			BOXES.forEach(function (b) { if (el.classList.contains('pn') && el.classList.contains(b[0])) { present.push(b[0]); } });
		});
		var cols = gridFor(vis, present);
		if (cols) { readout.style.setProperty('--lay-cols', cols); } else { readout.style.removeProperty('--lay-cols'); }
	}

	// The Gaps box.
	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}
	function sideLine(label, s) {
		var ln = el('div', 'ln');
		ln.appendChild(el('span', 'k', label));
		if (!s) {
			ln.appendChild(el('span', '', '—'));
			return ln;
		}
		var who = el('span', 'who', '#' + s.number);
		if (s.name) { who.title = s.name; }
		ln.appendChild(who);
		ln.appendChild(el('span', 'v', s.gapText));
		if (s.trend && s.trend.dir !== 'steady') { ln.appendChild(el('span', s.trend.tone, s.trend.text)); }
		return ln;
	}
	function paintGaps(target) {
		var pn = target && target.nodeType ? target : $('ro-gaps');
		if (!pn) { return; }
		var p;
		try { p = gapsParts(window.RMonitor, window.RWField ? window.RWField.read() : null); } catch (e) { p = { state: 'none', text: 'No live timing' }; }
		pn.textContent = '';
		var lbl = el('div', 'lbl', 'Gaps');
		lbl.appendChild(el('i', '', p.state === 'live' ? 'in class' + (p.stale ? ' (no update)' : '') : 'live timing'));
		pn.appendChild(lbl);
		if (p.state !== 'live') {
			var none = el('div', 'big stale', '—');
			none.appendChild(el('small', '', p.text));
			pn.appendChild(none);
			return;
		}
		var big = el('div', 'big' + (p.stale ? ' stale' : ''), 'P' + p.position);
		big.appendChild(el('small', '', 'of ' + p.size));
		pn.appendChild(big);
		var subs = el('div', 'subs');
		subs.appendChild(sideLine('ahead', p.ahead));
		subs.appendChild(sideLine('behind', p.behind));
		pn.appendChild(subs);
		var t = [p.ahead, p.behind].map(function (s, i) { return s && s.trend ? (i ? 'Behind' : 'Ahead') + ': ' + s.trend.text + ' over the last ' + s.trend.laps + (s.trend.laps === 1 ? ' lap' : ' laps') : ''; }).filter(Boolean);
		pn.title = t.join('\n');
	}
	/** A fresh Gaps box for strategy.js to put in the readout. */
	function gapsPanel() {
		var pn = el('div', 'pn gaps');
		pn.id = 'ro-gaps';
		paintGaps(pn);
		return pn;
	}
	document.addEventListener('rw:field', function () { paintGaps(); });
	setInterval(function () { paintGaps(); }, 5000);   // the age of the data moves on between lines

	// Saving.
	function setStatus(text) {
		statusText = text;
		var s = $('layout-status');
		if (s) { s.textContent = text; }
	}
	function save() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(send, SAVE_DELAY_MS);
		setStatus('Saving…');
	}
	function send() {
		if (!window.RW || !RW.postJSON) { return; }
		RW.postJSON(SAVE_URL, { layout: toSaved(vis) }).then(function () {
			setStatus('Saved to your login');
		}).catch(function () {
			setStatus('Not saved yet (no connection?), will retry');
			clearTimeout(saveTimer);
			saveTimer = setTimeout(send, RETRY_MS);
		});
	}

	function change(next) {
		vis = next;
		document.dispatchEvent(new CustomEvent('rw:layout', { detail: vis }));
		saved = toSaved(vis);
		applyStyle();
		buildMenu();
		save();
	}

	// The menu, in the ⋯ menu (#layout-menu).
	function check(group, key, label, on, flag) {
		var l = el('label', 'lay-check');
		var box = document.createElement('input');
		box.type = 'checkbox';
		box.checked = !!on;
		box.addEventListener('change', function () { change(toggle(vis, flag ? 'flag' : group, key, box.checked)); });
		l.appendChild(box);
		l.appendChild(document.createTextNode(' ' + label));
		return l;
	}
	function section(title, items) {
		var d = el('div', 'lay-group');
		d.appendChild(el('div', 'lay-title', title));
		var wrap = el('div', 'lay-items');
		items.forEach(function (i) { wrap.appendChild(i); });
		d.appendChild(wrap);
		return d;
	}
	function buildMenu() {
		var host = $('layout-menu-body');
		if (!host) { return; }
		host.textContent = '';
		if (!host.dataset.stay) {
			// A click rebuilds the menu, so its target is gone by the time the page's outside-click handler looks.
			host.dataset.stay = '1';
			host.addEventListener('click', function (e) { e.stopPropagation(); });
		}
		var presets = el('div', 'lay-presets');
		['focused', 'dense', 'custom'].forEach(function (name) {
			var b = el('button', 'btn btn-small', name === 'custom' ? 'Custom' : PRESETS[name].label);
			b.type = 'button';
			b.setAttribute('aria-pressed', vis.preset === name ? 'true' : 'false');
			b.addEventListener('click', function () {
				if (vis.preset === name) { return; }
				change(name === 'custom' ? asCustom(vis) : resolve({ preset: name }));
			});
			presets.appendChild(b);
		});
		host.appendChild(presets);
		host.appendChild(section('Header boxes', BOXES.map(function (b) { return check('boxes', b[0], b[1], vis.boxes[b[0]]); })
			.concat(TOGGLES.concat(BEHAVIOURS).map(function (t) { return check(null, t[0], t[1], vis[t[0]], true); }))));
		host.appendChild(section('Panels below the table', PANELS.map(function (p) { return check('panels', p[0], p[1], vis.panels[p[0]]); })));
		var cols = pageColumns || COLUMNS;
		host.appendChild(section('Lap table columns', cols.map(function (c) { return check('columns', c[0], c[1], vis.columns[c[0]] !== false); })));
		host.appendChild(el('div', 'lay-status', statusText)).id = 'layout-status';
	}

	/** strategy.js tells us the columns the table has now (they depend on the mode); the menu lists those. */
	function setColumns(list) {
		var sig = list.map(function (c) { return c[0]; }).join(',');
		if (pageColumns && pageColumns.sig === sig) { return; }
		pageColumns = list;
		pageColumns.sig = sig;
		buildMenu();
	}

	applyStyle();
	buildMenu();

	api.gapsPanel = gapsPanel;
	api.paintGaps = paintGaps;
	api.fit = fit;
	api.setColumns = setColumns;
	api.current = function () { return vis; };
	api.keysShown = function (columnKeys) { return visibleKeys(vis, columnKeys); };
	return api;
});
