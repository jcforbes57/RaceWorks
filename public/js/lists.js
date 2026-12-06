/*
 * lists.js — editing lists by touch, and the parts of it a mouse uses too.
 * One script for every list; a page only marks its lists and rows up
 * (list_attrs(), row_attrs(), row_action() in src/helpers.php):
 *
 *   [data-list]                  a list (its rows' resource)
 *     data-bulk-action, data-bulk, data-back   select mode's actions and where they return
 *     data-reorder="/path"       rows with data-drag move by their .drag-handle
 *   [data-row="id"]              a row; data-actions: its bulk actions;
 *                                data-open: the page a tap on it opens
 *   form[data-swipe=left|right]  a row action a swipe offers; data-undo: a
 *                                full swipe may run it without asking
 *
 * What people get:
 *   tap a row                    opens it (not when the tap is on a control)
 *   swipe a row (touch)          a sheet with that side's actions; a full
 *                                swipe runs one that can be undone
 *   hold a row (touch), or the list's Select button
 *                                select mode: tap rows, then an action in the bar
 *   Reorder (touch), or drag the handle (mouse), or arrow keys on it
 *
 * Every row action, bulk action and Undo goes through RW.submit (rw.js):
 * no history entry, and a reply that comes back to this page swaps in the
 * new page's content in place instead of reloading (then "rw:updated" fires
 * on document). The decisions (scroll
 * or swipe, what a swipe does, which bulk actions fit) are list-core.js.
 */
(function () {
	'use strict';
	var C = window.RWLists;
	if (!C || !window.RW) { return; }
	var T = C.T;
	var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

	function closestList(el) { return el && el.closest ? el.closest('[data-list]') : null; }
	function rowsOf(list) { return Array.prototype.slice.call(list.querySelectorAll('[data-row]')); }
	// A row's own action forms (not those of a sub-job row inside it).
	function formsOf(row, side) {
		return Array.prototype.filter.call(row.querySelectorAll('form[data-swipe]'), function (f) {
			return f.closest('[data-row]') === row && (!side || f.getAttribute('data-swipe') === side);
		});
	}
	function labelOf(form) {
		var b = form.querySelector('button');
		return b ? (b.textContent.trim() || b.getAttribute('aria-label') || '') : '';
	}

	// ── Same-page replies: swap the page's content in place ─────────────────

	// The new page's <main> and flash replace this one's; the rows on screen
	// and the focus stay where they were. A page that needs its scripts run again is reloaded instead.
	function swap(result, focus, anchor) {
		var y = window.scrollY;
		return fetch(result.url, { credentials: 'same-origin', headers: { 'Accept': 'text/html' } })
			.then(function (res) { return res.text().then(function (html) { return { ok: res.ok, html: html }; }); })
			.then(function (r) {
				var doc = new DOMParser().parseFromString(r.html, 'text/html');
				var main = doc.getElementById('main');
				var here = document.getElementById('main');
				if (!r.ok || !main || !here || main.querySelector('script:not([type="application/json"])')) {
					window.RW.follow(result, null, focus);
					return;
				}
				leaveSelect();
				closeSheet();
				here.replaceWith(document.adoptNode(main));
				var old = document.querySelector('.flash');
				if (old) { old.remove(); }
				var flash = doc.querySelector('.flash');
				var bar = document.querySelector('.topbar');
				if (flash && bar) { bar.parentNode.insertBefore(document.adoptNode(flash), bar.nextSibling); }
				document.title = doc.title;
				history.replaceState(history.state, '', result.url);
				setUp();   // before the scroll: it adds the Select / Reorder bar above the list
				window.RW.keepAnchor(anchor, y);
				var el = focus && window.RW.findFocus(focus);
				if (el && el.focus) { el.focus({ preventScroll: true }); }
				document.dispatchEvent(new CustomEvent('rw:updated'));
			})
			.catch(function (err) {
				if (window.console) { console.warn('RaceWorks: the list could not be updated in place; reloading.', err); }
				window.RW.follow(result, null, focus);
			});
	}

	// Row actions, bulk forms, Undo on a page with lists, and forms marked
	// data-list-form go through RW.submit with the swap. After rw.js's own
	// document listener (data-confirm), before its window one.
	document.addEventListener('submit', function (e) {
		var form = e.target;
		if (e.defaultPrevented || !window.fetch || !form.getAttribute) { return; }
		if ((form.getAttribute('method') || '').toLowerCase() !== 'post' || form.hasAttribute('data-rw-native')) { return; }
		var ours = form.hasAttribute('data-list-form') || closestList(form)
			|| (form.closest('.flash') && document.querySelector('[data-list]'));
		if (!ours) { return; }
		e.preventDefault();
		if (form.hasAttribute('aria-busy')) { return; }
		window.RW.submit(form, e.submitter || null, swap);
	});

	// ── Tap a row to open it ──────────────────────────────────────────────

	var swallowClick = null;   // the row whose swipe or long press just ended: its click is not a tap
	document.addEventListener('click', function (e) {
		if (swallowClick && swallowClick.contains(e.target)) {
			swallowClick = null;
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		var row = e.target.closest && e.target.closest('[data-row]');
		var list = closestList(row);
		if (!row || !list) { return; }
		if (list.classList.contains('selecting')) {
			if (e.target.closest('.row-check')) { return; }   // its own change event selects
			e.preventDefault();
			toggleRow(list, row);
			return;
		}
		if (list.classList.contains('reordering')) { return; }
		var open = row.getAttribute('data-open');
		if (!open || e.target.closest('a, button, input, select, textarea, label, summary, form, [data-no-open]')) { return; }
		if (e.target.closest('[data-row]') !== row) { return; }
		if (String(window.getSelection && window.getSelection()).trim() !== '') { return; }   // selecting text
		location.href = open;
	}, true);

	// ── Swipe and long press (touch only) ───────────────────────────────

	var touch = null;   // {row, list, x, y, t, axis, dx, timer, pointerId}

	function scrollsSideways(el) {
		for (var p = el.parentElement; p && p !== document.body; p = p.parentElement) {
			if (p.scrollWidth > p.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(p).overflowX)) { return true; }
		}
		return false;
	}

	document.addEventListener('pointerdown', function (e) {
		if (e.pointerType !== 'touch') { return; }
		var row = e.target.closest && e.target.closest('[data-row]');
		var list = closestList(row);
		if (!row || !list || list.classList.contains('reordering') || e.target.closest('.drag-handle')) { return; }
		if (C.atEdge(e.clientX, window.innerWidth)) { return; }
		touch = { row: row, list: list, x: e.clientX, y: e.clientY, t: e.timeStamp, axis: null, dx: 0, pointerId: e.pointerId,
			canSwipe: !list.classList.contains('selecting') && formsOf(row).length > 0 && !scrollsSideways(row) };
		if (list.hasAttribute('data-bulk-action') && !list.classList.contains('selecting') && row.hasAttribute('data-actions')) {
			touch.timer = setTimeout(function () {
				if (!touch || touch.row !== row) { return; }
				touch.timer = null;
				swallowClick = row;
				if (navigator.vibrate) { navigator.vibrate(15); }
				enterSelect(list, row);
				touch.held = true;
			}, T.LONG_PRESS_MS);
		}
	});

	document.addEventListener('pointermove', function (e) {
		if (!touch || e.pointerId !== touch.pointerId || touch.held) { return; }
		var dx = e.clientX - touch.x, dy = e.clientY - touch.y;
		if (touch.timer && Math.max(Math.abs(dx), Math.abs(dy)) > T.SLOP_PX) {
			clearTimeout(touch.timer);
			touch.timer = null;
		}
		if (!touch.axis) {
			touch.axis = C.axis(dx, dy);
			if (touch.axis === 'y' || (touch.axis === 'x' && !touch.canSwipe)) { touch = null; return; }
		}
		if (touch.axis !== 'x') { return; }
		e.preventDefault();
		touch.dx = dx;
		var side = dx > 0 ? 'right' : 'left';
		var has = formsOf(touch.row, side).length > 0;
		touch.row.classList.add('swiping');
		touch.row.classList.toggle('swipe-right', side === 'right' && has);
		touch.row.classList.toggle('swipe-left', side === 'left' && has);
		// Past the actions on that side it hardly moves: there's nothing more to show.
		touch.row.style.setProperty('--swipe-x', (has ? dx : dx / 6) + 'px');
	}, { passive: false });

	function endTouch(e, cancelled) {
		if (!touch || e.pointerId !== touch.pointerId) { return; }
		var t = touch;
		touch = null;
		if (t.timer) { clearTimeout(t.timer); }
		if (t.held) {
			setTimeout(function () { swallowClick = null; }, 400);
			return;
		}
		if (t.axis !== 'x') { return; }
		swallowClick = t.row;
		setTimeout(function () { swallowClick = null; }, 400);
		t.row.classList.remove('swiping', 'swipe-left', 'swipe-right');
		t.row.style.removeProperty('--swipe-x');
		if (cancelled) { return; }
		var side = function (name) {
			var forms = formsOf(t.row, name);
			return { count: forms.length, undo: forms.length > 0 && forms[0].hasAttribute('data-undo') };
		};
		var out = C.swipeOutcome({ dx: t.dx, width: t.row.getBoundingClientRect().width, ms: e.timeStamp - t.t, right: side('right'), left: side('left') });
		if (out.kind === 'run') {
			runRowAction(t.row, formsOf(t.row, out.side)[0]);
		} else if (out.kind === 'reveal') {
			openSheet(t.row, formsOf(t.row, out.side));
		}
	}
	document.addEventListener('pointerup', function (e) { endTouch(e, false); });
	document.addEventListener('pointercancel', function (e) { endTouch(e, true); });
	// A long press on a phone would otherwise open the browser's own menu.
	document.addEventListener('contextmenu', function (e) {
		var row = e.target.closest && e.target.closest('[data-row]');
		var list = closestList(row);
		if (row && list && list.hasAttribute('data-bulk-action') && coarse) { e.preventDefault(); }
	});

	// ── The sheet a swipe opens: that side's actions, then Cancel ─────────

	// A row action from a swipe: through the list's bulk action when the form
	// names one (data-bulk-run), so the flash offers Undo; else the form itself.
	function runRowAction(row, form) {
		var list = closestList(row);
		var action = form.getAttribute('data-bulk-run');
		var offered = list ? JSON.parse(list.getAttribute('data-bulk') || '{}') : {};
		if (action && offered[action]) {
			runBulk(list, action, offered[action], [row]);
		} else {
			form.requestSubmit();
		}
	}

	// Focus goes back to the row the sheet was for: its first control, or
	// the row itself.
	function focusRow(row) {
		if (!row || !document.body.contains(row)) { return; }
		var el = row.querySelector('a[href], button:not([disabled]), input:not([type=hidden])');
		if (!el || !el.getClientRects().length) {
			row.setAttribute('tabindex', '-1');
			el = row;
		}
		el.focus({ preventScroll: true });
	}

	var sheet = null, sheetRow = null;
	function closeSheet(returnFocus) {
		if (!sheet) { return; }
		sheet.remove();
		sheet = null;
		if (returnFocus) { focusRow(sheetRow); }
		sheetRow = null;
	}
	function openSheet(row, forms) {
		closeSheet(false);
		sheetRow = row;
		sheet = document.createElement('div');
		sheet.className = 'row-sheet';
		sheet.setAttribute('role', 'dialog');
		sheet.setAttribute('aria-label', 'Actions');
		forms.forEach(function (form) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'btn';
			b.setAttribute('data-kind', form.getAttribute('data-kind') || 'normal');
			b.textContent = labelOf(form);
			b.addEventListener('click', function () { closeSheet(true); runRowAction(row, form); });
			sheet.appendChild(b);
		});
		var cancel = document.createElement('button');
		cancel.type = 'button';
		cancel.className = 'btn';
		cancel.textContent = 'Cancel';
		cancel.addEventListener('click', function () { closeSheet(true); });
		sheet.appendChild(cancel);
		document.body.appendChild(sheet);
		sheet.querySelector('button').focus();
	}

	// ── Select mode and the bulk bar ──────────────────────────────────────

	// Each selectable row gets a real checkbox, "Select {title}", so the
	// keyboard and screen readers select the same rows a finger does.
	var bar = null, barCount = null, barActions = null, selecting = null;
	function selected(list) { return rowsOf(list).filter(function (r) { return r.classList.contains('selected'); }); }
	function selectable(list) { return rowsOf(list).filter(function (r) { return r.hasAttribute('data-actions'); }); }
	function checkOf(row) {
		var box = row.querySelector('.row-check');
		return box && box.closest('[data-row]') === row ? box : null;
	}
	function setSelected(row, on) {
		row.classList.toggle('selected', on);
		var box = checkOf(row);
		if (box) { box.checked = on; }
	}

	function enterSelect(list, row) {
		if (selecting && selecting !== list) { leaveSelect(); }
		closeSheet(false);
		selecting = list;
		list.classList.add('selecting');
		selectable(list).forEach(function (r) {
			var box = document.createElement('input');
			box.type = 'checkbox';
			box.className = 'row-check';
			box.setAttribute('aria-label', 'Select ' + (r.getAttribute('data-title') || ''));
			box.addEventListener('change', function () { setSelected(r, box.checked); drawBar(); });
			// In the row's first cell, or its first box (a job's line, not its sub-jobs).
			var host = r.tagName === 'TR' ? r.cells[0] : (r.firstElementChild && r.firstElementChild.tagName === 'DIV' ? r.firstElementChild : r);
			host.insertBefore(box, host.firstChild);
		});
		if (row) {
			toggleRow(list, row);
		} else {
			drawBar();
			var first = selectable(list)[0];
			if (first && checkOf(first)) { checkOf(first).focus(); }
		}
	}

	function leaveSelect() {
		if (!selecting) { return; }
		selecting.classList.remove('selecting');
		rowsOf(selecting).forEach(function (r) {
			r.classList.remove('selected');
			var box = checkOf(r);
			if (box) { box.remove(); }
		});
		selecting = null;
		if (bar) { bar.remove(); bar = barCount = barActions = null; }
	}

	function toggleRow(list, row) {
		if (!row.hasAttribute('data-actions')) { return; }
		setSelected(row, !row.classList.contains('selected'));
		drawBar();
	}

	// The bar is built once per select mode; its count is one live region
	// whose text changes (a new element each time would not be announced).
	function drawBar() {
		var list = selecting;
		if (!list) { return; }
		var offered = JSON.parse(list.getAttribute('data-bulk') || '{}');
		var rows = selected(list);
		var actions = C.bulkOffer(Object.keys(offered), rows.map(function (r) { return (r.getAttribute('data-actions') || '').split(' '); }));
		if (!bar) {
			bar = document.createElement('div');
			bar.className = 'bulk-bar';
			bar.setAttribute('role', 'toolbar');
			bar.setAttribute('aria-label', 'Selected rows');
			bar.setAttribute('data-bottom-bar', '');
			barCount = document.createElement('span');
			barCount.className = 'bulk-count';
			barCount.setAttribute('aria-live', 'polite');
			barActions = document.createElement('span');
			barActions.className = 'bulk-actions';
			bar.appendChild(barCount);
			bar.appendChild(barActions);
			document.body.appendChild(bar);
		}
		barCount.textContent = rows.length + ' selected';
		barActions.textContent = '';
		var add = function (label, fn, kind) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'btn';
			if (kind) { b.setAttribute('data-kind', kind); }   // its look (rw.css [data-kind])
			b.textContent = label;
			b.addEventListener('click', fn);
			barActions.appendChild(b);
		};
		var all = selectable(list);
		if (rows.length < all.length) {
			add('Select all', function () {
				all.forEach(function (r) { setSelected(r, true); });
				drawBar();
			});
		}
		actions.forEach(function (a) {
			add(offered[a].label, function () { runBulk(list, a, offered[a], selected(list)); }, offered[a].kind);
		});
		add('Cancel', leaveSelect);
	}

	function runBulk(list, action, spec, rows) {
		if (!rows.length) { return; }
		if (spec.confirm && !window.confirm(spec.label + ' ' + rows.length + ' selected?')) { return; }
		var form = document.createElement('form');
		form.method = 'post';
		form.action = list.getAttribute('data-bulk-action');
		form.setAttribute('data-list-form', '');
		form.hidden = true;
		var field = function (name, value) {
			var i = document.createElement('input');
			i.type = 'hidden';
			i.name = name;
			i.value = value;
			form.appendChild(i);
		};
		field('_csrf', window.RW.meta('csrf-token'));
		field('action', action);
		field('back', list.getAttribute('data-back') || '');
		rows.forEach(function (r) { field('ids[]', r.getAttribute('data-row')); });
		document.body.appendChild(form);
		// Rows move (done jobs go to the bottom): keep the list itself in place.
		var anchor = { key: { list: Array.prototype.indexOf.call(document.querySelectorAll('[data-list]'), list) }, top: list.getBoundingClientRect().top };
		window.RW.submit(form, null, swap, anchor).then(function () { form.remove(); });
	}

	document.addEventListener('keydown', function (e) {
		if (e.key !== 'Escape') { return; }
		if (sheet) { closeSheet(true); } else if (selecting) { leaveSelect(); }
	});

	// ── Reorder: drag a row by its handle (job lists) ─────────────────────

	// Each [data-sortable] inside a list with data-reorder is one level (a
	// list's top jobs, or one job's sub-jobs); a row moves only within its
	// level. Touch screens drag only in Reorder mode, so scrolling with a
	// finger can't move a row. The level's new order is sent once, on release.
	function levelRows(level) {
		return Array.prototype.filter.call(level.children, function (el) { return el.hasAttribute('data-row'); });
	}
	function movable(level) { return levelRows(level).filter(function (el) { return el.hasAttribute('data-drag'); }); }
	function saveOrder(level) {
		var list = closestList(level);
		var ids = levelRows(level).map(function (el) { return el.getAttribute('data-row'); });
		return window.RW.postJSON(list.getAttribute('data-reorder'), { parent_id: level.getAttribute('data-parent') || null, ids: ids })
			.catch(function (err) { window.alert('The new order could not be saved. ' + window.RW.errorText(err)); });
	}

	var drag = null;   // {row, level, before, pointerId}
	document.addEventListener('pointerdown', function (e) {
		var handle = e.target.closest && e.target.closest('.drag-handle');
		var list = closestList(handle);
		if (!handle || handle.classList.contains('off') || !list || !list.hasAttribute('data-reorder')) { return; }
		if (coarse && e.pointerType !== 'mouse' && !list.classList.contains('reordering')) { return; }
		var row = handle.closest('[data-row]');
		if (!row || !row.hasAttribute('data-drag')) { return; }
		e.preventDefault();
		drag = { row: row, level: row.parentElement, before: levelRows(row.parentElement).indexOf(row), pointerId: e.pointerId };
		handle.setPointerCapture(e.pointerId);
		row.classList.add('dragging');
	});
	document.addEventListener('pointermove', function (e) {
		if (!drag || e.pointerId !== drag.pointerId) { return; }
		e.preventDefault();
		var others = movable(drag.level).filter(function (el) { return el !== drag.row; });
		var i = C.dropBefore(others.map(function (el) { var r = el.getBoundingClientRect(); return r.top + r.height / 2; }), e.clientY);
		if (i >= 0) {
			if (drag.row.nextElementSibling !== others[i]) { drag.level.insertBefore(drag.row, others[i]); }
		} else if (others.length) {
			// Below the last movable row: just after it (done jobs stay below).
			var last = others[others.length - 1];
			if (last.nextElementSibling !== drag.row) { drag.level.insertBefore(drag.row, last.nextElementSibling); }
		}
		// Near the top or bottom of the screen: scroll, for long lists on a phone.
		if (e.clientY < 60) { window.scrollBy(0, -12); } else if (e.clientY > window.innerHeight - 60) { window.scrollBy(0, 12); }
	}, { passive: false });
	function endDrag(e) {
		if (!drag || e.pointerId !== drag.pointerId) { return; }
		var d = drag;
		drag = null;
		d.row.classList.remove('dragging');
		if (levelRows(d.level).indexOf(d.row) !== d.before) { saveOrder(d.level); }
	}
	document.addEventListener('pointerup', endDrag);
	document.addEventListener('pointercancel', endDrag);
	// Keyboard: focus the handle, then arrow up / down.
	document.addEventListener('keydown', function (e) {
		var handle = e.target.closest && e.target.closest('.drag-handle');
		if (!handle || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !closestList(handle)) { return; }
		var row = handle.closest('[data-row]');
		var level = row.parentElement;
		var rows = movable(level);
		var i = rows.indexOf(row);
		var j = e.key === 'ArrowUp' ? i - 1 : i + 1;
		if (i < 0 || j < 0 || j >= rows.length) { return; }
		e.preventDefault();
		level.insertBefore(row, e.key === 'ArrowUp' ? rows[j] : rows[j].nextElementSibling);
		handle.focus();
		saveOrder(level);
	});

	// ── Each list's Select and Reorder buttons ────────────────────────────

	// Put above every list that has bulk actions or reordering, so a mouse,
	// the keyboard and a screen reader reach both without gestures.
	function setUp() {
		Array.prototype.forEach.call(document.querySelectorAll('[data-list]'), function (list) {
			var bulk = list.hasAttribute('data-bulk-action') && list.querySelector('[data-actions]');
			var reorder = list.hasAttribute('data-reorder') && list.querySelector('[data-drag]');
			var anchor = list.tagName === 'TBODY' ? list.closest('table') : list;
			if ((!bulk && !reorder) || !anchor || (anchor.previousElementSibling && anchor.previousElementSibling.classList.contains('list-tools'))) { return; }
			var tools = document.createElement('div');
			tools.className = 'list-tools';
			if (bulk) {
				var sel = document.createElement('button');
				sel.type = 'button';
				sel.className = 'btn btn-small';
				sel.textContent = 'Select';
				sel.addEventListener('click', function () { if (selecting === list) { leaveSelect(); } else { enterSelect(list, null); } });
				tools.appendChild(sel);
			}
			if (reorder) {
				var ro = document.createElement('button');
				ro.type = 'button';
				ro.className = 'btn btn-small reorder-toggle';
				ro.setAttribute('aria-pressed', 'false');
				ro.textContent = 'Reorder';
				ro.addEventListener('click', function () {
					var on = !list.classList.contains('reordering');
					if (on) { leaveSelect(); }
					list.classList.toggle('reordering', on);
					ro.setAttribute('aria-pressed', on ? 'true' : 'false');
					ro.textContent = on ? 'Done' : 'Reorder';
				});
				tools.appendChild(ro);
			}
			anchor.parentNode.insertBefore(tools, anchor);
			Array.prototype.forEach.call(list.querySelectorAll('.drag-handle:not(.off)'), function (h) {
				h.setAttribute('tabindex', '0');
				h.setAttribute('role', 'button');
				h.setAttribute('aria-label', 'Move (arrow keys, or drag)');
				h.removeAttribute('aria-hidden');
			});
		});
	}
	setUp();
})();
