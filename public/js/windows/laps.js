/*
 * windows/laps.js: the Lap list window, the lap table: its columns for the fueling mode, rows, run headings, the editor
 * kept through a redraw, and following the newest lap. A part of the run sheet (strategy.js builds it with the page
 * context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.laps = function (P) {
	'use strict';
	var S = P.S;
	var IE = P.IE;
	var boot = P.boot;
	var cell = P.cell;
	var $ = P.$;
	var eachDocument = P.eachDocument;
	var state = P.state;
	var view = P.view;
	var mode = P.mode;
	var find = P.find;
	var COL = P.COL;
	var buildCols = P.buildCols;
	var colKey = P.colKey;
	var dropInline = P.dropInline;
	var inline = P.inline;
	var inlineCaret = P.inlineCaret;
	var isOnScreen = P.isOnScreen;
	var mountInline = P.mountInline;
	var paintNoteCount = P.paintNoteCount;
	var placeDashHint = P.placeDashHint;
	var restoreInline = P.restoreInline;
	var runHeadRow = P.runHeadRow;
	var runKey = P.runKey;
	var saveCell = P.saveCell;
	var savePlannedNote = P.savePlannedNote;

	/** What only one fueling mode has (a menu entry, a sentence of a legend) shows with that mode: data-fuel="jugs" or "rig". */
	function applyFuelMode() {
		var mode = state.plan.fueling === 'jugs' ? 'jugs' : 'rig';
		eachDocument(function (doc) {
			Array.prototype.forEach.call(doc.querySelectorAll('[data-fuel]'), function (el) { el.hidden = el.getAttribute('data-fuel') !== mode; });
		});
	}

	function renderTable(rows) {
		applyFuelMode();
		view.cols = buildCols(state.plan.fueling === 'jugs');
		var head = $('sheet-head');
		var sig = view.cols.map(function (c) { return c[0]; }).join('|');
		if (head.childElementCount !== view.cols.length || head.dataset.sig !== sig) {
			head.dataset.sig = sig;
			head.textContent = '';
			view.cols.forEach(function (c) {
				var th = cell('th', c[0], c === COL.notes ? 'l' : '');
				if (colKey(c)) { th.dataset.col = colKey(c); }
				head.appendChild(th);
			});
		}
		if (window.RWLayout) {
			RWLayout.setColumns(view.cols.filter(colKey).map(function (c) { return [colKey(c), c[0].replace(/ (L|gal|lb|kg)$/, '')]; }));
		}
		var body = $('sheet-body');
		var frag = document.createDocumentFragment();
		var editable = !!boot.canEdit;
		// Building the new row moves the editor's element, which drops its focus: note it first.
		var caret = inlineCaret();
		var lastReal = null;
		// An open inline editor follows its lap through the redraw; a lap that is gone takes it with it.
		var arrived = inline.open && inline.open.el && editable && IE.reanchor(rows, inline.open) < 0
			? IE.arrivedNote(rows, inline.open, inline.open.el.value) : null;
		if (arrived && find(arrived.id)) {
			// The lap in progress completed while its note was being typed: the
			// editor moves onto the new row with the text and the caret, and
			// typing carries on; leaving it merges the typing into the row's notes on the server.
			var moving = inline.open;
			moving.id = arrived.id;
			moving.seen = IE.seenOf(find(arrived.id));
			moving.opening = arrived.opening;
			moving.moved = arrived.moved;
			moving.el.value = arrived.value;
			// The cap is on the typing only: the row's notes in front don't use it up.
			moving.el.maxLength = arrived.offset + IE.NOTE_TYPED_MAX;
			paintNoteCount(moving);
			if (caret) { caret = { start: caret.start + arrived.offset, end: caret.end + arrived.offset }; }
		} else if (inline.open && IE.reanchor(rows, inline.open) < 0) {
			// A forecast lap whose row just arrived: what was typed goes to that lap's notes, not away.
			var gone = inline.open;
			var ahead = /^forecast-(\d+)$/.exec(gone.id);
			var typed = ahead && gone.key === 'notes' && gone.el && editable && gone.el.value.trim() !== String(gone.opening || '').trim() ? gone.el.value : null;
			dropInline();
			if (typed !== null) { setTimeout(function () { savePlannedNote(Number(ahead[1]), typed, null, gone.id); }, 0); }
		}
		var colKeyList = view.cols.map(colKey);
		var runsByNo = {};
		if (mode() === 'practice' && view.lastSummary && view.lastSummary.runs) {
			view.lastSummary.runs.forEach(function (run) { runsByNo[run.no] = run; });
		}
		var shownRun = null;
		rows.forEach(function (r) {
			if (runsByNo[r.runNo] && r.runNo !== shownRun) {
				shownRun = r.runNo;
				frag.appendChild(runHeadRow(runsByNo[r.runNo]));
			}
			var tr = document.createElement('tr');
			var classes = [];
			if (r.runNo && state.collapsedRuns[runKey(runsByNo[r.runNo])]) { classes.push('run-collapsed'); }
			if (r.excluded) { classes.push('excluded'); }
			var stopClass = { pit: 'pit', planned: 'planned-stop' }[S.stopKind(r)];
			if (stopClass) { classes.push(stopClass); }
			var band = S.flagBand(r.flag);
			if (band) { classes.push('lap-' + band); }
			if (r.predicted) { classes.push('predicted'); }
			if (state.outbox[r.id]) { classes.push(state.conflicts[r.id] ? 'conflicted' : 'pending'); }
			tr.className = classes.join(' ');
			tr.dataset.lapId = r.id;
			view.cols.forEach(function (c, ci) {
				var key = colKeyList[ci];
				var td = cell('td', c[1](r), c[2] ? c[2](r) : '');
				if (key) { td.dataset.col = key; }
				var tip = c[4] ? c[4](r) : '';
				if (tip) { td.title = tip; }
				var b = c[3] ? c[3](r) : null;
				if (b) {
					// Data-driven colour, so it can't live in rw.css.
					td.style.background = b.bg;
					td.style.color = b.fg;
				}
				if (c === COL.incl && !r.predicted) {
					// Include tick: the one thing that changes straight from the table.
					var box = document.createElement('input');
					box.type = 'checkbox';
					box.checked = !r.excluded;
					box.disabled = !editable;
					box.title = 'Include in best and average lap times';
					box.addEventListener('click', function (e) { e.stopPropagation(); });
					box.addEventListener('change', function () { saveCell(r.id, 'incl', box.checked); });
					td.appendChild(box);
				}
				if (boot.canEdit && key && IE.kindOf(key, r)) { td.className += ' edit-cell'; }
				if (inline.flash && inline.flash.id === r.id && inline.flash.key === key) { td.className += ' ie-flash'; }
				if (inline.open && inline.open.id === r.id && inline.open.key === key && editable) { mountInline(td, r); }
				if (key === 'lap' && boot.canEdit && !r.predicted) { td.dataset.hint = 'Edit the whole lap'; }
				tr.appendChild(td);
			});
			if (!r.predicted) { lastReal = tr; }
			frag.appendChild(tr);
		});
		// Redrawing empties the table for a moment, which would snap the list
		// (or, on a phone, the page) back to the top: keep where the reader is.
		var wrap = body.closest('.sheet-wrap');
		var keepTop = wrap ? wrap.scrollTop : 0;
		var keepY = window.pageYOffset;
		var shownReal = body.querySelectorAll('tr:not(.predicted):not(.run-head)');
		var following = isOnScreen(shownReal.length ? shownReal[shownReal.length - 1] : null, wrap);
		inline.rendering = true;
		body.textContent = '';
		body.appendChild(frag);
		inline.rendering = false;
		placeDashHint(body);
		inline.flash = null;
		if (wrap) { wrap.scrollTop = keepTop; }
		if (window.pageYOffset !== keepY) { window.scrollTo(window.pageXOffset, keepY); }
		// New laps go at the bottom of the real laps; keep that point in view
		// when a lap is added and the reader was watching the latest lap, so
		// someone scrolled back through the stint stays where they are.
		var realCount = rows.filter(function (r) { return !r.predicted; }).length;
		if (realCount !== state.shownRealCount) {
			var first = state.shownRealCount === undefined;
			state.shownRealCount = realCount;
			if (wrap && (following || first)) {
				if (lastReal) {
					var rowBox = lastReal.getBoundingClientRect();
					var wrapBox = wrap.getBoundingClientRect();
					wrap.scrollTop += rowBox.top - wrapBox.top - wrap.clientHeight * 0.6;
				} else {
					wrap.scrollTop = 0;
				}
			}
		}
		restoreInline(caret);
		rows = rows.filter(function (r) { return !r.predicted; });
		if ($('sheet-count')) { $('sheet-count').textContent = rows.length ? rows.length + ' rows.' : 'No laps yet.'; }
	}

	return {
		renderTable: renderTable
	};
};
