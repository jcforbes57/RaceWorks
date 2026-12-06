/*
 * The run sheet's lap timeline split into the track's sectors (the sums are
 * in public/js/lap-sectors-core.js, tested on their own).
 *
 * The track's sector boundaries, its outline and our car's newest GPS fix come
 * from /strategy/{id}/map.json (src/TrackMap.php), polled every POLL_MS while
 * the "Lap timeline sectors" layout choice is on and the track has boundaries.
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
	if (!box || !T || !LS) { window.RWLapSectors = { apply: function () { return false; }, release: function () {} }; return; }
	var url = box.getAttribute('data-map-url');
	var POLL_MS = 1000;
	var IDLE_POLL_MS = 30000;
	/** A segment narrower than this share of the lap shows only its number. */
	var LABEL_MIN_SHARE = 0.09;

	var on = true;
	var data = null;
	var skewMs = 0;
	var track = null, trackKey = '';
	var fracs = [], fracsKey = '';
	var tracker = null;
	var lastFixUtc = 0;
	var fix = null;
	var drawn = '';       // the structure on screen: sector fractions
	var segs = [];        // the segment elements

	function layoutOn() {
		var L = window.RWLayout && window.RWLayout.current ? window.RWLayout.current() : null;
		return !L || L.lapSectors !== false;
	}

	function poll() {
		on = layoutOn();
		var wait = fracs.length ? POLL_MS : IDLE_POLL_MS;
		if (!on || document.hidden || !url) { setTimeout(poll, wait); return; }
		var asked = Date.now();
		RW.getJSON(url).then(function (d) {
			data = d;
			if (d.now_ms) { skewMs = d.now_ms - Math.round((asked + Date.now()) / 2); }
			var key = (d.outline || []).length ? d.outline.length + ':' + d.outline[0].join(',') : '';
			if (key !== trackKey) { trackKey = key; track = key ? T.build(d.outline) : null; fracsKey = ''; }
			var f = LS.cleanFracs(((d.sectors && d.sectors.boundaries) || []).map(function (b) { return b.frac; }));
			if (f.join(',') !== fracsKey || !tracker) {
				fracsKey = f.join(',');
				fracs = f;
				tracker = LS.createTracker(f);
				lastFixUtc = 0;
			}
			fix = d.car || null;
			if (track && fracs.length && fix && fix.utc > lastFixUtc) {
				lastFixUtc = fix.utc;
				var xy = T.toXY(track, fix.lat, fix.lon);
				tracker.feed(T.project(track, xy[0], xy[1]).frac, fix.utc);
			}
		}).catch(function () { /* the time-based bar stays */ }).then(function () {
			setTimeout(poll, fracs.length ? POLL_MS : IDLE_POLL_MS);
		});
	}

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}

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

	function release(line) {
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

	/**
	 * Draw the sectors on the lap clock's line and put the dot where the car is,
	 * or take them away. ctx: { nowMs, stintKey }. Returns true when the sector
	 * bar is showing (strategy.js then leaves the dot and the text alone).
	 */
	function apply(ctx) {
		var line = box.querySelector('.lap-clock-line');
		var text = box.querySelector('.lap-clock-text');
		var dot = box.querySelector('.lap-clock-dot');
		if (!line || !dot) { return false; }
		var prog = track && fix ? LS.progress(T, track, fix, ctx.nowMs) : null;
		var m = LS.mode({ on: layoutOn(), boundaries: fracs.length, hasOutline: !!track, fix: fix, nowMs: ctx.nowMs, offsetM: prog ? prog.offsetM : 0 });
		if (m.mode !== 'sectors' || !tracker) { release(line); return false; }
		tracker.setStint(ctx.stintKey);
		var v = tracker.view(ctx.nowMs);
		var edges = LS.sectorEdges(fracs);
		if (drawn !== edges.map(function (e) { return e.start; }).join(',')) { build(line, edges); }
		box.classList.add('lc-sectors');
		dot.style.left = prog.frac * 100 + '%';

		var chips = box.querySelector('.lc-chips');
		if (!chips) { chips = el('div', 'lc-chips'); box.appendChild(chips); }
		if (text) { text.hidden = true; }
		chips.textContent = '';
		v.sectors.forEach(function (s, i) {
			var seg = segs[i];
			var share = s.end - s.start;
			seg.className = 'lc-seg lc-' + s.state + (s.cls ? ' lc-' + s.cls : '');
			var t = seg.querySelector('.lc-t');
			t.textContent = s.state === 'done' && share >= LABEL_MIN_SHARE ? LS.fmtSplit(s.splitMs) : '';
			var chip = el('span', 'lc-chip lc-' + s.state + (s.cls ? ' lc-' + s.cls : ''));
			chip.appendChild(el('b', '', 'S' + s.n));
			if (s.state === 'done') {
				chip.appendChild(document.createTextNode(' ' + LS.fmtSplit(s.splitMs)));
				if (s.deltaMs !== null) { chip.appendChild(el('i', '', ' ' + LS.fmtDelta(s.deltaMs))); }
				chip.title = 'Sector ' + s.n + (s.deltaMs !== null && v.best ? ': ' + LS.fmtDelta(s.deltaMs) + ' to the best lap of the stint (' + LS.fmtSplit(v.best.splits[i]) + ')' : ': no earlier lap this stint to compare with');
			} else if (s.state === 'current') {
				chip.appendChild(document.createTextNode(' ' + (s.elapsedMs === null ? '–' : LS.fmtSplit(s.elapsedMs))));
				chip.title = 'Sector ' + s.n + ' so far';
			} else {
				chip.appendChild(document.createTextNode(' –'));
			}
			chips.appendChild(chip);
		});
		var tail = el('span', 'lc-chip lc-tail', v.lapMs === null ? 'joining the lap' : 'lap ' + LS.fmtSplit(v.lapMs));
		if (v.lastLap && v.sectors[0].state !== 'done') { tail.textContent += ' \u00b7 last ' + LS.fmtSplit(v.lastLap.totalMs); }
		chips.appendChild(tail);
		return true;
	}

	window.RWLapSectors = { apply: function (ctx) { return apply(ctx); }, release: function () { var l = box.querySelector('.lap-clock-line'); if (l) { release(l); } } };
	document.addEventListener('rw:layout', function () { on = layoutOn(); });
	poll();
}());
