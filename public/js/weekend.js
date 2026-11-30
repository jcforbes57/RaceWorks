/*
 * Plan the weekend: rows grow as you go. Typing a name into the last row
 * adds a blank row under it, "+ Add session" adds one on demand, and ×
 * removes a row. A new row starts on the same day as the row above it.
 *
 * Rows are posted as s[n][field]; the numbers only need to be unique, not
 * in order, so new rows just take the next unused number.
 */
(function () {
	'use strict';
	var body = document.getElementById('weekend-rows');
	var addBtn = document.getElementById('weekend-add');
	if (!body || !addBtn) { return; }
	var next = body.rows.length;

	// Session name → mode, until someone picks the mode by hand.
	function guessMode(name) {
		var n = name.trim().toLowerCase();
		if (/^q|qual/.test(n)) { return 'qualifying'; }
		if (/^r\d|^race|^r$|enduro|sprint/.test(n)) { return 'race'; }
		return 'practice';
	}

	function blankRow(after) {
		var tr = body.rows[body.rows.length - 1].cloneNode(true);
		var index = next++;
		tr.querySelectorAll('input, select').forEach(function (f) {
			f.name = f.name.replace(/^s\[\d+\]/, 's[' + index + ']');
			if (f.tagName === 'INPUT') { f.value = ''; }
			else if (!/\[date\]$/.test(f.name)) { f.selectedIndex = 0; }
			delete f.dataset.touched;
		});
		// Same day as the row above; mode back to practice.
		if (after) {
			var day = after.querySelector('select[name$="[date]"]');
			tr.querySelector('select[name$="[date]"]').value = day ? day.value : '';
		}
		var mode = tr.querySelector('select[name$="[mode]"]');
		if (mode) { mode.value = 'practice'; }
		body.appendChild(tr);
		return tr;
	}

	function lastIsFilled() {
		var last = body.rows[body.rows.length - 1];
		return last.querySelector('input[name$="[name]"]').value.trim() !== '';
	}

	body.addEventListener('input', function (e) {
		var f = e.target;
		if (!/\[name\]$/.test(f.name)) { return; }
		var tr = f.closest('tr');
		var mode = tr.querySelector('select[name$="[mode]"]');
		if (mode && !mode.dataset.touched) { mode.value = guessMode(f.value); }
		if (tr === body.rows[body.rows.length - 1] && f.value.trim() !== '') { blankRow(tr); }
	});
	body.addEventListener('change', function (e) {
		if (/\[mode\]$/.test(e.target.name)) { e.target.dataset.touched = '1'; }
	});
	body.addEventListener('click', function (e) {
		var btn = e.target.closest('.weekend-remove');
		if (!btn) { return; }
		var tr = btn.closest('tr');
		if (body.rows.length === 1) {
			// Keep one row to type into: clear it instead.
			tr.querySelectorAll('input').forEach(function (f) { f.value = ''; });
			return;
		}
		var focusTo = tr.nextElementSibling || tr.previousElementSibling;
		tr.remove();
		if (lastIsFilled()) { blankRow(body.rows[body.rows.length - 1]); }
		if (focusTo && focusTo.isConnected) { focusTo.querySelector('input').focus(); }
	});
	addBtn.addEventListener('click', function () {
		var tr = blankRow(body.rows[body.rows.length - 1]);
		tr.querySelector('input').focus();
	});

	// After a failed save the filled rows come back; leave a blank one under them.
	if (lastIsFilled()) { blankRow(body.rows[body.rows.length - 1]); }
})();
