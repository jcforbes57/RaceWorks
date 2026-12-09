/*
 * sheet-inline.js: editing a lap in its cell (inline-edit.js holds the rules): opening the editor, saving a cell or a
 * planned note, the dash hint, and keeping the editor through a redraw. A part of the run sheet (strategy.js builds it
 * with the page context P; tests/lint/sheet-parts.test.js).
 */
window.RWSheetParts = window.RWSheetParts || {};
window.RWSheetParts.inline = function (P) {
	'use strict';
	var S = P.S;
	var IE = P.IE;
	var boot = P.boot;
	var planId = P.planId;
	var U = P.U;
	var clientId = P.clientId;
	var typing = P.typing;
	var sheetPost = P.sheetPost;
	var numOrNull = P.numOrNull;
	var toLitres = P.toLitres;
	var fmt = P.fmt;
	var fuel = P.fuel;
	var cell = P.cell;
	var $ = P.$;
	var state = P.state;
	var view = P.view;
	var adoptRevision = P.adoptRevision;
	var find = P.find;
	var render = P.render;
	var focusIn = P.focusIn;
	function poll() { return P.poll.apply(null, arguments); }
	var COL = P.COL;
	function openedSeen() { return P.openedSeen.apply(null, arguments); }
	function queue() { return P.queue.apply(null, arguments); }
	function startEdit() { return P.startEdit.apply(null, arguments); }

	// ── Inline editing ──────────────────────────────────────────────────────
	// Clicking a cell of the lap table edits that cell where it is. Saving goes
	// through queue(), the same outbox the lap entry form feeds, and the rules
	// (checks, messages, which fields a change touches) are in inline-edit.js.

	var FLAG_CHOICES = [['G', 'Green'], ['Y', 'Yellow'], ['GY', 'Green, then yellow'], ['YG', 'Yellow, then green'], ['R', 'Red flag'], ['B', 'Black flag'], ['P', 'Pace lap']];
	// open: the editor's cell {id, key, kind, seen, el, pop, error}. flash: the cell just saved.
	var inline = { open: null, flash: null, rendering: false };
	// Used dash as the editor opens it: the row's reading as the car's dash shows
	// it (anchored to typed readings, counted from the driver's reset), which is
	// what anybody types there. The cell itself shows it from the line.
	function shownDash(lap) {
		var r = sheetRow(lap.id);
		return r && r.dashReading !== null && r.dashReading !== undefined ? r.dashReading : null;
	}
	var inlineCtx = { parseMs: function (t) { return S.parseMs(t); }, toLitres: toLitres, numOrNull: numOrNull, fuel: fuel, shownDash: shownDash };
	var inlineText = { fmtMs: function (ms) { return fmt(ms); }, fuel: fuel, shownDash: shownDash };

	function colKey(c) {
		for (var k in COL) { if (COL[k] === c) { return k; } }
		return null;
	}
	function sheetRow(id) {
		for (var i = 0; i < view.sheetRows.length; i++) { if (view.sheetRows[i].id === id) { return view.sheetRows[i]; } }
		return null;
	}
	function cellEl(id, key) {
		var trs = $('sheet-body').querySelectorAll('tr[data-lap-id]');
		for (var i = 0; i < trs.length; i++) {
			if (trs[i].dataset.lapId === id) { return trs[i].querySelector('td[data-col="' + key + '"]'); }
		}
		return null;
	}

	// Applies one cell's new value to its lap and queues it: {error} when the
	// value is refused, else {saved} (false when nothing changed). `seen` is
	// what the browser had for the flag and pit tick when the editor opened.
	// `before` runs just ahead of the save, whose redraw must not see the editor.
	function saveCell(id, key, value, seen, before, opening) {
		var lap = find(id);
		if (!lap) {
			var ahead = sheetRow(id);
			return ahead && ahead.predicted && key === 'notes' ? savePlannedNote(ahead.seq, value, before, id) : { saved: false };
		}
		var res = IE.applyEdit(lap, key, value, inlineCtx, opening);
		if (res.error) { return { error: res.error }; }
		if (!res.changed) { return { saved: false }; }
		if (before) { before(); }
		inline.flash = { id: id, key: key };
		var sent = IE.withSeen(res.lap, seen || IE.seenOf(lap));
		if (seen && seen.base) { sent.opened = seen.base; }
		queue(sent);
		return { saved: true };
	}

	// A note on a lap with no row yet is saved at once, by lap number; it is not queued with the laps.
	// replaces (a moved editor, IE.movedNoteSave): the lap's row is there, and the
	// server merges the text into its notes in place of that planned text.
	function savePlannedNote(seq, value, before, id, replaces) {
		var text = String(value || '').trim().slice(0, 255);
		var onRow = replaces !== undefined;
		var was = onRow ? replaces : (state.planned[seq] || '');
		if (text === was) { return { saved: false }; }
		if (before) { before(); }
		inline.flash = { id: id, key: 'notes' };
		if (!onRow) {
			if (text) { state.planned[seq] = text; } else { delete state.planned[seq]; }
		}
		render();
		var undo = function () {
			if (!onRow) {
				if (was) { state.planned[seq] = was; } else { delete state.planned[seq]; }
			}
		};
		// base.note: the note as this page had it, so someone else's newer note is asked about, not overwritten.
		var body = onRow ? { seq: seq, note: text, replaces: replaces } : { seq: seq, note: text, base: { note: was || null } };
		body.client = clientId;
		typing.saved();
		RWConflictUI.save(sheetPost, 'laps', '/strategy/' + planId + '/planned-note', body, {
			held: function () { undo(); render(); },
			theirs: function (c) {
				if (c.current && c.current.note) { state.planned[seq] = c.current.note; } else { delete state.planned[seq]; }
				render();
			},
			done: function (res) {
				state.planned = res.planned_notes;
				adoptRevision(res.revision, !!res.appended);
				render();
			},
			fail: function () {
				undo();
				state.problem = 'Offline. That note was not saved.';
				render();
				poll();
			}
		});
		return { saved: true };
	}

	function dropInline() {
		var o = inline.open;
		inline.open = null;
		if (o && o.pop) { o.pop.remove(); }
	}

	// Closes the editor, saving a typed value first. Stays open, showing why, when the value is refused.
	function closeInline(save) {
		var o = inline.open;
		if (!o) { return true; }
		var moved = save && o.el && boot.canEdit && o.moved ? IE.movedNoteSave(o.moved, o.el.value) : null;
		var res = moved ? savePlannedNote(moved.seq, moved.note, dropInline, o.id, moved.replaces)
			: (save && o.el && boot.canEdit ? saveCell(o.id, o.key, o.el.value, o.seen, dropInline, o.opening) : { saved: false });
		if (res.error) {
			o.error = res.error;
			paintInlineError();
			return false;
		}
		if (!res.saved) {
			dropInline();
			render();
		}
		return true;
	}

	function paintInlineError() {
		var o = inline.open;
		var td = o && cellEl(o.id, o.key);
		if (!td) { return; }
		td.classList.toggle('ie-error', !!o.error);
		var msg = td.querySelector('.ie-msg');
		if (msg) { msg.remove(); }
		if (o.error) {
			msg = cell('div', o.error, 'ie-msg');
			msg.setAttribute('role', 'alert');
			td.appendChild(msg);
		}
	}

	function openInline(id, key, kind) {
		if (!closeInline(true)) { return; }
		var lap = find(id) || sheetRow(id);
		if (!lap) { return; }
		inline.open = { id: id, key: key, kind: kind, seen: openedSeen(lap), el: null, pop: null, error: '' };
		render();
		focusInline(true);
	}

	function editNext(dir) {
		var o = inline.open;
		var row = o && sheetRow(o.id);
		var to = row ? IE.nextCell(window.RWLayout ? RWLayout.keysShown(view.cols.map(colKey)) : view.cols.map(colKey), view.sheetRows, o.id, o.key, dir) : null;
		if (!closeInline(true)) { return; }
		if (to) { openInline(to.id, to.key, IE.kindOf(to.key, sheetRow(to.id))); }
	}

	function onEditorKey(e) {
		if (e.key === 'Escape') {
			e.preventDefault();
			dropInline();
			render();
		} else if (e.key === 'Tab') {
			e.preventDefault();
			editNext(e.shiftKey ? -1 : 1);
		} else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
			e.preventDefault();
			closeInline(true);
		}
	}

	// Builds the editor into the cell the redraw just made. The input element is
	// kept across redraws, so a half-typed value survives a live update.
	var DASH_EDIT_HINT = 'Dash used (' + U.fuel + '): as the dash shows, since the driver\u2019s reset';
	function mountInline(td, r) {
		var o = inline.open;
		var lap = find(r.id) || r;
		td.classList.add('ie-active');
		if (o.kind === 'flag' || o.kind === 'pit') {
			if (!o.pop) { o.pop = buildPopover(o, lap); }
			placePopover(o, td);
			if (o.kind === 'pit') { syncPitBoxes(o, lap); }
		} else {
			if (!o.el) { o.el = buildInput(o, lap); o.opening = o.el.value; }
			td.textContent = '';
			td.appendChild(o.el);
			if (o.key === 'usedDash') {
				// The cell shows Used dash from the line; the editor takes the dash's own number.
				td.appendChild(cell('div', DASH_EDIT_HINT, 'ie-hint'));
			}
			if (o.count) { td.appendChild(o.count); paintNoteCount(o); }
			fitTextarea(o.el);
		}
		if (o.error) { paintInlineError(); }
	}

	// The Used dash editor's hint, once the table is in the page: kept inside
	// the box that clips it (the scrolling lap list, or the page), a cell near
	// its right edge pulling the hint left.
	function placeDashHint(root) {
		var hint = root.querySelector('.ie-hint');
		if (!hint) { return; }
		var td = hint.parentNode;
		var clip = td.parentNode;
		while (clip && clip !== document.body) {
			var st = getComputedStyle(clip);
			if (st.overflowX !== 'visible' || st.overflowY !== 'visible') { break; }
			clip = clip.parentNode;
		}
		var box = clip && clip !== document.body ? clip.getBoundingClientRect() : { left: 0, right: document.documentElement.clientWidth };
		hint.style.left = '';
		var over = hint.getBoundingClientRect().right - (box.right - 4);
		if (over > 0) { hint.style.left = -Math.max(0, Math.min(over, td.getBoundingClientRect().left - box.left - 4)) + 'px'; }
	}

	// Near the notes limit, how many characters are left to type (IE.noteLeft).
	function paintNoteCount(o) {
		if (!o.count || !o.el) { return; }
		var row = sheetRow(o.id);
		var left = IE.noteLeft(o.el.value, o.moved, !!(row && row.predicted));
		o.count.hidden = left > 30;
		o.count.textContent = left > 0 ? left + ' left' : 'Limit reached';
	}

	function fitTextarea(el) {
		if (el.tagName !== 'TEXTAREA') { return; }
		el.style.height = 'auto';
		el.style.height = el.scrollHeight + 'px';
	}

	function buildInput(o, lap) {
		var el;
		if (o.kind === 'driver') {
			el = document.createElement('select');
			el.appendChild(cell('option', '—'));
			el.lastChild.value = '';
			boot.drivers.forEach(function (d) {
				var opt = cell('option', d.name + (d.roster ? '' : ' (not on roster)'));
				opt.value = d.id;
				el.appendChild(opt);
			});
			el.value = IE.initialText(lap, 'driver', inlineText);
			// A pick with the mouse or a finger is the whole edit. Arrow keys on a closed
			// select also fire change on every step; those wait for Enter, Tab or leaving.
			el.addEventListener('keydown', function () { el.dataset.keyed = '1'; });
			el.addEventListener('pointerdown', function () { delete el.dataset.keyed; });
			el.addEventListener('change', function () { if (!el.dataset.keyed) { closeInline(true); } });
		} else {
			// Notes wrap onto further lines, so the editor grows in height, never in width.
			el = document.createElement(o.key === 'notes' ? 'textarea' : 'input');
			if (o.key === 'notes') {
				el.rows = 1;
				// A real lap's cell is the whole notes; a forecast lap's note is one typed piece.
				el.maxLength = lap.predicted ? IE.NOTE_TYPED_MAX : IE.NOTE_ROW_MAX;
				o.count = cell('div', '', 'ie-count');
				o.count.hidden = true;
			} else { el.type = 'text'; }
			el.value = IE.initialText(lap, o.key, inlineText);
			if (o.kind === 'fuel') { el.inputMode = 'decimal'; }
			el.setAttribute('enterkeyhint', 'done');
			el.autocomplete = 'off';
			el.spellcheck = false;
			el.addEventListener('input', function () {
				if (o.error) { o.error = ''; paintInlineError(); }
				fitTextarea(el);
				paintNoteCount(o);
			});
		}
		el.className = 'ie-input ie-' + o.key;
		el.setAttribute('aria-label', o.key === 'usedDash' ? DASH_EDIT_HINT : o.key);
		el.addEventListener('keydown', onEditorKey);
		el.addEventListener('blur', function () {
			// A redraw takes the element out and puts it back; only a real move away saves.
			setTimeout(function () {
				if (inline.open && inline.open.el === el && !inline.rendering && !focusIn(el)) { closeInline(true); }
			}, 0);
		});
		return el;
	}

	// Flag buttons and the pit/full-tank ticks sit in a small popover under the cell.
	function buildPopover(o, lap) {
		var pop = document.createElement('div');
		pop.className = 'ie-pop';
		pop.setAttribute('role', 'group');
		if (o.kind === 'flag') {
			FLAG_CHOICES.forEach(function (c) {
				var b = cell('button', c[0], 'ie-flag-btn');
				b.type = 'button';
				b.title = c[1];
				b.setAttribute('aria-pressed', lap.flag === c[0] ? 'true' : 'false');
				b.addEventListener('click', function () {
					if (!saveCell(o.id, 'flag', c[0], o.seen, dropInline).saved) {
						dropInline();
						render();
					}
				});
				pop.appendChild(b);
			});
		} else {
			[['is_pit', 'Pit stop'], ['full_tank', 'Full tank']].forEach(function (c) {
				var label = document.createElement('label');
				var box = document.createElement('input');
				box.type = 'checkbox';
				box.dataset.field = c[0];
				box.addEventListener('change', function () {
					var on = pop.querySelector('[data-field=is_pit]').checked;
					var full = pop.querySelector('[data-field=full_tank]').checked;
					saveCell(o.id, 'pit', { is_pit: on, full_tank: full }, o.seen);
				});
				label.appendChild(box);
				label.appendChild(document.createTextNode(' ' + c[1]));
				pop.appendChild(label);
			});
		}
		pop.addEventListener('keydown', onEditorKey);
		pop.addEventListener('focusout', function () {
			setTimeout(function () {
				if (inline.open && inline.open.pop === pop && !inline.rendering && !focusIn(pop)) { dropInline(); render(); }
			}, 0);
		});
		return pop;
	}
	function syncPitBoxes(o, lap) {
		var on = !!Number(lap.is_pit);
		o.pop.querySelector('[data-field=is_pit]').checked = on;
		var full = o.pop.querySelector('[data-field=full_tank]');
		full.checked = !!Number(lap.full_tank);
		full.disabled = !on;
	}
	// Placed in the cell's own document and window (a popped-out lap list is in another).
	function placePopover(o, td) {
		var pop = o.pop;
		var doc = td.ownerDocument, win = doc.defaultView || window;
		if (pop.parentNode !== doc.body) { doc.body.appendChild(pop); }
		var box = td.getBoundingClientRect();
		pop.style.left = Math.max(4, Math.min(box.left, win.innerWidth - pop.offsetWidth - 4)) + 'px';
		var below = box.bottom + 2;
		pop.style.top = (below + pop.offsetHeight > win.innerHeight && box.top > pop.offsetHeight ? box.top - pop.offsetHeight - 2 : below) + 'px';
	}

	function inlineCaret() {
		var o = inline.open;
		var el = o && o.el;
		if (!el || !focusIn(el)) { return null; }
		return { start: el.selectionStart, end: el.selectionEnd };
	}
	// After a redraw: focus is back where it was, with the same part of the text selected.
	function restoreInline(caret) {
		var o = inline.open;
		if (!o) { return; }
		// The cell was built off the page, where a textarea has no height to fit to: fit it now it is placed.
		if (o.el && o.el.isConnected) { fitTextarea(o.el); }
		var td = o.pop && cellEl(o.id, o.key);
		if (td) { placePopover(o, td); }
		if (caret && o.el && o.el.isConnected) {
			o.el.focus();
			if (caret.start !== undefined && caret.start !== null) {
				try { o.el.setSelectionRange(caret.start, caret.end); } catch (e) { /* select has no caret */ }
			}
		}
	}
	function focusInline(select) {
		var o = inline.open;
		if (!o) { return; }
		if (o.el) {
			o.el.focus();
			if (select && o.el.select) { o.el.select(); }
		} else if (o.pop) {
			var first = o.pop.querySelector('[aria-pressed=true]') || o.pop.querySelector('button, input');
			if (first) { first.focus(); }
		}
	}

	$('sheet-body').addEventListener('click', function (e) {
		var td = e.target.closest ? e.target.closest('td[data-col]') : null;
		var id = td && td.parentNode.dataset.lapId;
		if (!id || !boot.canEdit) { return; }
		var key = td.dataset.col;
		var row = sheetRow(id);
		var kind = row && IE.kindOf(key, row);
		if (!kind) { return; }
		// The tick saves itself on change; a click beside it toggles it.
		if (kind === 'toggle') {
			if (e.target.type !== 'checkbox') { saveCell(id, 'incl', !!row.excluded); }
			return;
		}
		if (inline.open && inline.open.id === id && inline.open.key === key) { return; }
		if (kind === 'form') {
			if (closeInline(true)) { startEdit(id); }
			return;
		}
		openInline(id, key, kind);
	});
	['sheet-body'].forEach(function (id) {
		var wrap = $(id).closest('.sheet-wrap');
		if (wrap) { wrap.addEventListener('scroll', function () {
			var o = inline.open;
			if (o && o.pop) { var td = cellEl(o.id, o.key); if (td) { placePopover(o, td); } }
		}); }
	});

	return {
		inline: inline,
		inlineText: inlineText,
		colKey: colKey,
		saveCell: saveCell,
		savePlannedNote: savePlannedNote,
		dropInline: dropInline,
		mountInline: mountInline,
		placeDashHint: placeDashHint,
		paintNoteCount: paintNoteCount,
		inlineCaret: inlineCaret,
		restoreInline: restoreInline
	};
};
