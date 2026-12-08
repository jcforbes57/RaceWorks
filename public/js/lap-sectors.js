/*
 * The run sheet's lap timeline split into the track's sectors (the sums are
 * in public/js/lap-sectors-core.js, tested on their own).
 *
 * The track's sector boundaries, its outline and our car's newest GPS fix come
 * from /strategy/{id}/map.json (src/TrackMap.php), shared with the track map
 * panel through public/js/map-feed.js (one request a second), wanted while the
 * "Lap timeline sectors" layout choice is on and the lap clock shows.
 * strategy.js asks apply() on every tick of the lap clock: when the bar can be
 * drawn by distance (a fresh fix on the track, boundaries, an outline) apply()
 * draws the sectors and the dot at the car's place and answers true. Otherwise
 * it takes its drawing away and answers false, and the time-based bar is
 * drawn as it always was.
 */
(function () {
	'use strict';
	var box = document.getElementById('lap-clock');
	var T = window.TrackMapCore, LS = window.LapSectors;
	if (!box || !T || !LS) { window.RWLapSectors = { pred: function () { return null; }, apply: function () { return false; }, release: function () {} }; return; }
	var url = box.getAttribute('data-map-url');
	/** A segment narrower than this share of the lap shows only its number. */
	var LABEL_MIN_SHARE = 0.09;

	var skewMs = 0;
	var track = null, trackKey = '';
	var fracs = [], fracsKey = '';
	var tracker = null;
	var lastFixUtc = 0;
	var fix = null;
	// Our stored fixes, fetched once and replayed into the tracker, so a reload has the green laps (usual and best
	// sector times) an open page would have learned. Live fixes wait for that: they must follow the stored ones in time.
	var HISTORY_WAIT_MS = 5000;   // how long to wait for the sheet's laps (their flags) before replaying without them
	var history = null, historyState = '', historyAt = 0;
	var drawn = '';       // the structure on screen: sector fractions
	var segs = [];        // the segment elements
	var corners = [];     // the track's corners from map.json: { number, name, frac, confirmed, predicted }
	var cornersDrawn = '';
	/** Width one corner label needs, px (a "T12"). */
	var CORNER_LABEL_PX = 26;

	function layoutOn() {
		var L = window.RWLayout && window.RWLayout.current ? window.RWLayout.current() : null;
		return !L || L.lapSectors !== false;
	}

	/** The lap clock line is on screen (the layout can hide it) and the tab is visible. */
	function shown() { return !document.hidden && box.offsetParent !== null; }

	// Wanted whenever the lap clock shows: the sector bar and the pace fill (the car's predicted lap) both read the answer.
	function want() { return shown(); }

	function fetchHistory() {
		historyState = 'loading';
		fetch(url.replace(/map\.json(\?.*)?$/, 'fixes.json'), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
			.then(function (r) { if (!r.ok) { throw new Error(r.status); } return r.json(); })
			.then(function (d) { history = d.fixes || []; historyState = 'ready'; historyAt = Date.now(); replayHistory(); })
			.catch(function () { historyState = 'done'; });
	}

	/** Once the fixes are in and the sheet has drawn (its laps say which were green), feed them to the tracker. */
	function replayHistory() {
		if (historyState !== 'ready' || !track || !fracs.length || !tracker) { return; }
		var spec = window.RWLapClockMarks ? window.RWLapClockMarks() : null;
		if (!spec && Date.now() - historyAt < HISTORY_WAIT_MS) { return; }
		historyState = 'done';
		var frames = history.map(function (f) {
			var xy = T.toXY(track, f[1], f[2]);
			return { frac: T.project(track, xy[0], xy[1]).frac, utc: f[0] };
		});
		LS.replay(tracker, frames, spec);
		if (frames.length) { lastFixUtc = Math.max(lastFixUtc, frames[frames.length - 1].utc); }
	}

	function onData(d, skew) {
		if (skew !== null) { skewMs = skew; }
		var key = (d.outline || []).length ? d.outline.length + ':' + d.outline[0].join(',') : '';
		if (key !== trackKey) { trackKey = key; track = key ? T.build(d.outline) : null; fracsKey = ''; }
		var f = LS.cleanFracs(((d.sectors && d.sectors.boundaries) || []).map(function (b) { return b.frac; }));
		if (f.join(',') !== fracsKey || !tracker) {
			fracsKey = f.join(',');
			fracs = f;
			tracker = LS.createTracker(f);
			lastFixUtc = 0;
			if (history) { historyState = 'ready'; historyAt = Date.now(); }
		}
		corners = d.corners || [];
		fix = d.car || null;
		if (track && fracs.length && !historyState) { fetchHistory(); }
		replayHistory();
		if (track && fracs.length && historyState === 'done' && fix && fix.utc > lastFixUtc) {
			lastFixUtc = fix.utc;
			var xy = T.toXY(track, fix.lat, fix.lon);
			tracker.feed(T.project(track, xy[0], xy[1]).frac, fix.utc);
		}
	}

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}

	function setCls(e, c) { if (e.className !== c) { e.className = c; } }
	function setText(e, t) { if (e.textContent !== t) { e.textContent = t; } }

	function build(line, edges) {
		line.querySelectorAll('.lc-seg, .lc-tick').forEach(function (n) { n.remove(); });
		var dot = line.querySelector('.lap-clock-dot');
		segs = edges.map(function (e) {
			var s = el('div', 'lc-seg');
			s.style.left = e.start * 100 + '%';
			s.style.width = (e.end - e.start) * 100 + '%';
			s.appendChild(el('span', 'lc-n', 'S' + e.n));
			s.appendChild(el('span', 'lc-t'));
			line.insertBefore(s, dot);
			if (e.start > 0) {
				var tick = el('div', 'lc-tick');
				tick.style.left = e.start * 100 + '%';
				line.insertBefore(tick, dot);
			}
			return s;
		});
		drawn = edges.map(function (e) { return e.start; }).join(',');
	}

	/** Draw the corner ticks and numbers under the bar; redrawn only when the corners or the bar's width change. */
	function drawCorners(line) {
		var width = line.clientWidth || 600;
		var ticks = LS.cornerTicks(corners, CORNER_LABEL_PX / width);
		var key = ticks.map(function (t) { return t.number + ':' + t.frac + ':' + (t.confirmed ? 1 : 0) + (t.predicted ? 1 : 0) + (t.label ? 1 : 0) + (t.name || ''); }).join('|');
		var layer = line.querySelector('.lc-corners');
		if (key === cornersDrawn && (layer || !ticks.length)) { return; }
		cornersDrawn = key;
		if (layer) { layer.remove(); }
		box.classList.toggle('lc-has-corners', ticks.length > 0);
		if (!ticks.length) { return; }
		layer = el('div', 'lc-corners');
		ticks.forEach(function (t) {
			var c = el('div', 'lc-corner' + (t.confirmed ? ' lc-confirmed' : ' lc-suggested'));
			c.style.left = t.frac * 100 + '%';
			c.title = t.title;
			if (t.label) { c.appendChild(el('span', 'lc-cn', 'T' + t.number)); }
			layer.appendChild(c);
		});
		line.insertBefore(layer, line.querySelector('.lap-clock-dot'));
	}

	function removeCorners(line) {
		cornersDrawn = '';
		box.classList.remove('lc-has-corners');
		var cl = line.querySelector('.lc-corners');
		if (cl) { cl.remove(); }
	}

	/** Take the sector bar away (the time-based bar shows again); the corner ticks stay. */
	function releaseSectors(line) {
		box.classList.remove('lc-sectors');
		if (drawn) {
			line.querySelectorAll('.lc-seg, .lc-tick').forEach(function (n) { n.remove(); });
			var chips = box.querySelector('.lc-chips');
			if (chips) { chips.remove(); }
			drawn = '';
			segs = [];
			var text = box.querySelector('.lap-clock-text');
			if (text) { text.hidden = false; }
		}
	}

	/** Take everything away. */
	function release(line) {
		releaseSectors(line);
		removeCorners(line);
	}

	/**
	 * Draw the sectors on the lap clock's line and put the dot where the car is,
	 * or take them away. ctx: { nowMs, group (the flag now: green|yellow|red|black|pace), pit (an out-lap) }. Returns true when the sector
	 * bar is showing (strategy.js then leaves the dot and the text alone).
	 */
	function apply(ctx) {
		var line = box.querySelector('.lap-clock-line');
		var text = box.querySelector('.lap-clock-text');
		var dot = box.querySelector('.lap-clock-dot');
		if (!line || !dot) { return false; }
		// Whatever bar shows, the lap in progress is told what it is running under, so a caution never sets a best.
		if (tracker) { tracker.mark(ctx.group, ctx.pit); }
		var prog = track && fix ? LS.progress(T, track, fix, ctx.nowMs) : null;
		var m = LS.mode({ on: layoutOn(), boundaries: fracs.length, hasOutline: !!track, fix: fix, nowMs: ctx.nowMs, offsetM: prog ? prog.offsetM : 0 });
		// The corner ticks are drawn under the bar whichever bar shows, while the layout choice is on.
		if (layoutOn() && corners.length) { drawCorners(line); } else { removeCorners(line); }
		if (m.mode !== 'sectors' || !tracker) { releaseSectors(line); return false; }
		var v = tracker.view(ctx.nowMs);
		var edges = LS.sectorEdges(fracs);
		if (drawn !== edges.map(function (e) { return e.start; }).join(',')) { build(line, edges); }
		box.classList.add('lc-sectors');
		dot.style.left = prog.frac * 100 + '%';

		var chips = box.querySelector('.lc-chips');
		if (!chips) { chips = el('div', 'lc-chips'); box.appendChild(chips); }
		if (text) { text.hidden = true; }
		// The chips are kept between ticks and only changed where something differs, so a tooltip stays up while it is hovered.
		while (chips.children.length < v.sectors.length + 1) { chips.appendChild(el('span', 'lc-chip')); }
		while (chips.children.length > v.sectors.length + 1) { chips.lastChild.remove(); }
		v.sectors.forEach(function (s, i) {
			var seg = segs[i];
			var share = s.end - s.start;
			setCls(seg, 'lc-seg lc-' + s.state + (s.cls ? ' lc-' + s.cls : ''));
			setText(seg.querySelector('.lc-t'), s.state === 'done' && share >= LABEL_MIN_SHARE ? LS.fmtSplit(s.splitMs) : '');
			var chip = chips.children[i], title = '', tail = ' –', delta = '';
			if (s.state === 'done') {
				tail = ' ' + LS.fmtSplit(s.splitMs);
				if (s.deltaMs !== null) { delta = ' ' + LS.fmtDelta(s.deltaMs); }
				title = 'Sector ' + s.n + (s.deltaMs !== null && v.usual ? ': ' + LS.fmtDelta(s.deltaMs) + ' to our usual (' + LS.fmtSplit(v.usual.medians[i]) + '), our best ' + LS.fmtSplit(v.usual.bests[i]) : !v.green ? ': not coloured, this lap is not green' : ': too few green laps this race to compare with');
			} else if (s.state === 'current') {
				tail = ' ' + (s.elapsedMs === null ? '–' : LS.fmtSplit(s.elapsedMs));
				title = 'Sector ' + s.n + ' so far';
			}
			setCls(chip, 'lc-chip lc-' + s.state + (s.cls ? ' lc-' + s.cls : ''));
			if (chip.title !== title) { chip.title = title; }
			var key = 'S' + s.n + '|' + tail + '|' + delta;
			if (chip.getAttribute('data-k') !== key) {
				chip.setAttribute('data-k', key);
				chip.textContent = '';
				chip.appendChild(el('b', '', 'S' + s.n));
				chip.appendChild(document.createTextNode(tail));
				if (delta) { chip.appendChild(el('i', '', delta)); }
			}
		});
		var tailChip = chips.lastChild;
		setCls(tailChip, 'lc-chip lc-tail');
		setText(tailChip, (v.lapMs === null ? 'joining the lap' : 'lap ' + LS.fmtSplit(v.lapMs)) + (v.lastLap && v.sectors[0].state !== 'done' ? ' \u00b7 last ' + LS.fmtSplit(v.lastLap.totalMs) : ''));
		return true;
	}

	/** The car's predicted lap from the newest answer: { predictedMs, utc } or null. */
	function pred() { return fix && fix.predicted_ms > 0 ? { predictedMs: fix.predicted_ms, utc: fix.predicted_utc || fix.utc } : null; }

	window.RWLapSectors = { pred: pred, apply: function (ctx) { return apply(ctx); }, release: function () { var l = box.querySelector('.lap-clock-line'); if (l) { release(l); } } };
	document.addEventListener('rw:layout', function () { if (window.RWMapFeed) { window.RWMapFeed.poll(); } });
	if (window.RWMapFeed) { window.RWMapFeed.subscribe(url, { want: want, onData: onData, onError: function () {} }); }
}());
