/*
 * Drag to reorder jobs (templates/jobs/show.php).
 *
 * Each <ul data-sortable> is one level: the list's top-level jobs, or one
 * job's sub-jobs. A row moves only within its own level, so sub-jobs stay
 * with their job. Pointer events cover mouse, finger and pen alike; the
 * handle is also focusable, and the arrow keys move a row up or down.
 *
 * While dragging, the row itself moves in the page (no copy), so what you
 * see is the order you'll get. On release, the level's new order is sent
 * once: {parent_id, ids}.
 */
(function () {
	'use strict';
	var root = document.querySelector('ul[data-sortable][data-order-path]');
	if (!root) { return; }
	// A path without the app's folder: RW.postJSON adds that itself (giving it
	// a url() as well sent /raceworks/raceworks/… on a site in a folder).
	var path = root.dataset.orderPath;

	function rows(ul) {
		return Array.prototype.filter.call(ul.children, function (li) { return li.matches('li.job-node'); });
	}
	function movable(ul) {
		return rows(ul).filter(function (li) { return li.hasAttribute('data-drag'); });
	}
	function save(ul) {
		var ids = rows(ul).map(function (li) { return li.dataset.id; });
		return RW.postJSON(path, { parent_id: ul.dataset.parent || null, ids: ids })
			.catch(function (err) {
				// Say what happened: no connection, or what the server answered.
				var why = !err.status ? 'Check the connection and try again.'
					: err.status === 419 ? 'The page has expired: reload it and drag again.'
					: (err.data && err.data.error ? err.data.error : 'The server answered ' + err.status + '.') + ' Reload the page and try again.';
				window.alert('The new order could not be saved. ' + why);
			});
	}

	var drag = null;   // { li, ul, before, pointerId }

	// Touch screens drag only in reorder mode (the "Reorder" button), so
	// scrolling the list with a finger can't move a job.
	var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
	var toggle = document.querySelector('.reorder-toggle');
	if (toggle) {
		toggle.addEventListener('click', function () {
			var on = !root.classList.contains('reordering');
			root.classList.toggle('reordering', on);
			toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
			toggle.textContent = on ? 'Done' : 'Reorder';
		});
	}

	function onDown(e) {
		var handle = e.target.closest('.drag-handle');
		if (!handle || handle.classList.contains('off')) { return; }
		if (coarse && e.pointerType !== 'mouse' && !root.classList.contains('reordering')) { return; }
		var li = handle.closest('li.job-node');
		if (!li || !li.hasAttribute('data-drag')) { return; }
		e.preventDefault();
		drag = { li: li, ul: li.parentElement, before: rows(li.parentElement).indexOf(li), pointerId: e.pointerId };
		handle.setPointerCapture(e.pointerId);
		li.classList.add('dragging');
	}

	function onMove(e) {
		if (!drag || e.pointerId !== drag.pointerId) { return; }
		e.preventDefault();
		var y = e.clientY;
		// Put the row before the first other movable row whose middle is below the pointer.
		var others = movable(drag.ul).filter(function (li) { return li !== drag.li; });
		var target = null;
		for (var i = 0; i < others.length; i++) {
			var r = others[i].getBoundingClientRect();
			if (y < r.top + r.height / 2) { target = others[i]; break; }
		}
		if (target) {
			if (drag.li.nextElementSibling !== target) { drag.ul.insertBefore(drag.li, target); }
		} else if (others.length) {
			// Below the last movable row: just after it (done jobs stay below).
			var last = others[others.length - 1];
			if (last.nextElementSibling !== drag.li) { drag.ul.insertBefore(drag.li, last.nextElementSibling); }
		}
		// Near the top or bottom of the screen: scroll, for long lists on a phone.
		if (y < 60) { window.scrollBy(0, -12); } else if (y > window.innerHeight - 60) { window.scrollBy(0, 12); }
	}

	function onUp(e) {
		if (!drag || e.pointerId !== drag.pointerId) { return; }
		var d = drag;
		drag = null;
		d.li.classList.remove('dragging');
		if (rows(d.ul).indexOf(d.li) !== d.before) { save(d.ul); }
	}

	// Keyboard: focus the handle, then arrow up / down.
	function onKey(e) {
		var handle = e.target.closest('.drag-handle');
		if (!handle || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) { return; }
		var li = handle.closest('li.job-node');
		var ul = li.parentElement;
		var list = movable(ul);
		var i = list.indexOf(li);
		var j = e.key === 'ArrowUp' ? i - 1 : i + 1;
		if (i < 0 || j < 0 || j >= list.length) { return; }
		e.preventDefault();
		ul.insertBefore(li, e.key === 'ArrowUp' ? list[j] : list[j].nextElementSibling);
		handle.focus();
		save(ul);
	}

	document.querySelectorAll('.drag-handle:not(.off)').forEach(function (h) {
		h.setAttribute('tabindex', '0');
		h.setAttribute('role', 'button');
		h.setAttribute('aria-label', 'Move (arrow keys, or drag)');
		h.removeAttribute('aria-hidden');
	});
	document.addEventListener('pointerdown', onDown);
	document.addEventListener('pointermove', onMove, { passive: false });
	document.addEventListener('pointerup', onUp);
	document.addEventListener('pointercancel', onUp);
	document.addEventListener('keydown', onKey);
})();
