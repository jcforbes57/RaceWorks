/*
 * list-core.js — the decisions behind lists.js's touch gestures, as pure
 * functions (tests/list-core.test.js): is a finger scrolling or swiping,
 * what a swipe does when the finger lifts, which bulk actions fit every
 * selected row, where a dragged row lands.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWLists = factory();
	}
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var T = {
		AXIS_PX: 10,          // movement before deciding scroll or swipe
		LONG_PRESS_MS: 500,   // hold this long to start selecting
		SLOP_PX: 10,          // a hold that moves further is a scroll
		REVEAL: 0.25,         // share of the row's width that shows its actions
		FULL: 0.6,            // ... that runs an action that can be undone
		FLING: 0.8,           // px/ms: a quick flick counts as a full swipe ...
		FLING_MIN: 0.45,      // ... once it has covered this share of the row
		EDGE_PX: 24           // the screen edges belong to the browser's own Back swipe
	};

	/** null until the finger has moved enough to tell; then 'x' (swipe) or 'y' (scroll). */
	function axis(dx, dy) {
		var ax = Math.abs(dx), ay = Math.abs(dy);
		if (Math.max(ax, ay) < T.AXIS_PX) { return null; }
		return ax > ay ? 'x' : 'y';
	}

	/** A touch that starts this close to the screen's side edge is the browser's. */
	function atEdge(x, viewportWidth) {
		return x < T.EDGE_PX || x > viewportWidth - T.EDGE_PX;
	}

	/**
	 * What a swipe does when the finger lifts.
	 * s: {dx, width, ms, right, left} where right/left describe that side's
	 *   actions: {count, undo} (undo: its first action can run without asking).
	 * Returns {kind: 'none' | 'reveal' | 'run', side: 'right' | 'left'}.
	 * Right is a swipe to the right (the finger moves right).
	 */
	function swipeOutcome(s) {
		var side = s.dx > 0 ? 'right' : 'left';
		var acts = s[side];
		if (!acts || !acts.count || !s.width) { return { kind: 'none', side: side }; }
		var share = Math.abs(s.dx) / s.width;
		var fling = s.ms > 0 && Math.abs(s.dx) / s.ms >= T.FLING;
		if (share < T.REVEAL) { return { kind: 'none', side: side }; }
		if ((share >= T.FULL || (fling && share >= T.FLING_MIN)) && acts.undo) { return { kind: 'run', side: side }; }
		return { kind: 'reveal', side: side };
	}

	/**
	 * The bulk actions select mode offers: those of the list's (in its
	 * order) that every selected row allows. rows: each row's action names.
	 */
	function bulkOffer(listActions, rows) {
		if (!rows.length) { return []; }
		return listActions.filter(function (a) {
			return rows.every(function (r) { return r.indexOf(a) !== -1; });
		});
	}

	/**
	 * Where a dragged row goes: before the first other row whose middle is
	 * below the finger (its index in mids), or -1 for after the last.
	 */
	function dropBefore(mids, y) {
		for (var i = 0; i < mids.length; i++) {
			if (y < mids[i]) { return i; }
		}
		return -1;
	}

	return { T: T, axis: axis, atEdge: atEdge, swipeOutcome: swipeOutcome, bulkOffer: bulkOffer, dropBefore: dropBefore };
}));
